//! HTTP/2 для совместимых шлюзов Flowseal с обработчиком POST /api.
//! Запросы передаются в исходном MTProto, без заголовка транспорта.
use crate::proxy::{packet, Cipher, Result, MAX};
use bytes::Bytes;
use h2::client::SendRequest;
use std::future::poll_fn;
use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
    task::JoinSet,
    time::{timeout, Duration},
};
pub struct Lane {
    host: String,
    sender: SendRequest<Bytes>,
    _driver: JoinSet<()>,
}
pub async fn open(host: String) -> Result<Lane> {
    let mut cfg = crate::proxy::tls()?;
    cfg.alpn_protocols = vec![b"h2".to_vec()];
    let tcp = TcpStream::connect((host.as_str(), 443)).await?;
    let conn = tokio_rustls::TlsConnector::from(std::sync::Arc::new(cfg))
        .connect(host.clone().try_into()?, tcp)
        .await?;
    if conn.get_ref().1.alpn_protocol() != Some(b"h2") {
        return Err("Нет HTTP/2".into());
    }
    let (mut sender, connection) = h2::client::Builder::new()
        .initial_window_size(MAX as u32)
        .initial_connection_window_size((MAX * 2) as u32)
        .handshake(conn)
        .await?;
    let mut driver = JoinSet::new();
    driver.spawn(async move {
        let _ = connection.await;
    });
    sender = sender.ready().await?;
    let req = http::Request::head(format!("https://{host}/api")).body(())?;
    let (reply, _) = sender.send_request(req, true)?;
    let status = reply.await?.status().as_u16();
    if !matches!(status, 200..=299 | 405 | 501) {
        return Err("Шлюз HTTP/2 недоступен".into());
    }
    Ok(Lane {
        host,
        sender,
        _driver: driver,
    })
}
fn payload(mut data: Vec<u8>, tag: u8) -> Result<Vec<u8>> {
    let prefix = if tag == 0xef && data[0] & 127 != 127 {
        1
    } else {
        4
    };
    data.drain(..prefix);
    if data.len() < 24 {
        return Err("MTProto".into());
    }
    if tag == 0xdd {
        let (n, max) = if data[..8] == [0; 8] {
            (
                20 + u32::from_le_bytes(data[16..20].try_into()?) as usize,
                255,
            )
        } else {
            (24 + (data.len() - 24) / 16 * 16, 15)
        };
        if n < 24 || n > data.len() || data.len() - n > max {
            return Err("Padding".into());
        }
        data.truncate(n)
    }
    if data.len() % 4 != 0 {
        return Err("MTProto".into());
    }
    Ok(data)
}
fn reply(mut data: Vec<u8>, tag: u8) -> Result<Vec<u8>> {
    if data.is_empty() || data.len() > MAX || data.len() % 4 != 0 {
        return Err("Некорректный ответ HTTP/2".into());
    }
    let mut out = if tag == 0xef {
        let n = data.len() / 4;
        if n < 127 {
            vec![n as u8]
        } else {
            ((n as u32) << 8 | 127).to_le_bytes().to_vec()
        }
    } else {
        if tag == 0xdd {
            let mut pad = [0; 4];
            getrandom::fill(&mut pad).map_err(|_| "RNG")?;
            data.extend(&pad[..(pad[3] % 4) as usize])
        }
        (data.len() as u32).to_le_bytes().to_vec()
    };
    out.append(&mut data);
    Ok(out)
}
async fn post(sender: SendRequest<Bytes>, host: String, body: Vec<u8>) -> Result<Vec<u8>> {
    let mut sender = sender.ready().await?;
    let req = http::Request::post(format!("https://{host}/api"))
        .header("content-type", "application/octet-stream")
        .header("accept-encoding", "identity")
        .header("content-length", body.len())
        .body(())?;
    let (response, mut stream) = sender.send_request(req, false)?;
    let mut bytes = Bytes::from(body);
    while !bytes.is_empty() {
        stream.reserve_capacity(bytes.len());
        let cap = poll_fn(|cx| stream.poll_capacity(cx))
            .await
            .ok_or("HTTP/2 закрыт")??;
        let chunk = bytes.split_to(cap.min(bytes.len()));
        stream.send_data(chunk, bytes.is_empty())?;
    }
    let response = response.await?;
    if response.status() != 200
        || response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .starts_with("text/html")
    {
        return Err("HTTP/2 отказ".into());
    }
    let mut recv = response.into_body();
    let mut result = Vec::new();
    while let Some(part) = recv.data().await {
        let part = part?;
        if result.len() + part.len() > MAX {
            return Err("Ответ слишком большой".into());
        }
        result.extend(&part);
        recv.flow_control().release_capacity(part.len())?;
    }
    Ok(result)
}
// Отдельная задача на чтение пакетов исключает потерю частично принятого
// заголовка при одновременном завершении запроса другого потока HTTP/2.
pub async fn relay<S: AsyncRead + AsyncWrite + Unpin>(
    lane: Lane,
    local: S,
    tag: u8,
    mut dec: Option<Cipher>,
    mut enc: Option<Cipher>,
) -> Result<()> {
    use aes::cipher::StreamCipher;
    let (mut r, mut w) = tokio::io::split(local);
    let (tx, mut rx) = tokio::sync::mpsc::channel(2);
    let read = async {
        loop {
            let buf = packet(&mut r, tag, &mut dec).await?;
            if tx.send(payload(buf, tag)?).await.is_err() {
                return Result::Ok(());
            }
        }
    };
    let pump = async {
        let mut jobs = JoinSet::new();
        loop {
            tokio::select! {
            Some(body)=rx.recv(),if jobs.len()<8=>{
            let req=post(lane.sender.clone(),lane.host.clone(),body);
            jobs.spawn(async move{timeout(Duration::from_secs(60),req).await});
            },
            Some(v)=jobs.join_next(),if !jobs.is_empty()=>{
            let mut data=reply(v???,tag)?;if let Some(c)=&mut enc{c.apply_keystream(&mut data)}
            if let Err(e)=w.write_all(&data).await{return Result::<()>::Err(e.into())}
            }
            }
        }
    };
    tokio::select! {v=read=>v,v=pump=>v}
}
#[cfg(test)]
mod tests {
    use super::*;
    // Проверяем настоящий HTTP/2 в оперативной памяти с телом больше окна
    // потока. Никаких внешних серверов и данных аккаунта.
    #[tokio::test]
    async fn local_post() -> Result<()> {
        let (client, server) = tokio::io::duplex(8192);
        let (sender, connection) = h2::client::handshake(client).await?;
        let mut jobs = JoinSet::new();
        jobs.spawn(async move {
            let _ = connection.await;
        });
        jobs.spawn(async move {
            let mut session = h2::server::handshake(server).await.unwrap();
            let mut replies = JoinSet::new();
            while let Some(Ok((mut req, mut respond))) = session.accept().await {
                replies.spawn(async move {
                    assert_eq!(req.uri().path(), "/api");
                    assert_eq!(req.method(), http::Method::POST);
                    let mut received = 0;
                    while let Some(bytes) = req.body_mut().data().await {
                        let bytes = bytes.unwrap();
                        received += bytes.len();
                        req.body_mut()
                            .flow_control()
                            .release_capacity(bytes.len())
                            .unwrap();
                    }
                    let mut tx = respond
                        .send_response(http::Response::new(()), false)
                        .unwrap();
                    tx.send_data(Bytes::from(received.to_le_bytes().to_vec()), true)
                        .unwrap();
                });
            }
        });
        let answer = timeout(
            Duration::from_secs(5),
            post(sender, "example.org".into(), vec![1; 130000]),
        )
        .await??;
        assert_eq!(answer, 130000usize.to_le_bytes());
        Ok(())
    }
    #[test]
    fn roundtrip() {
        for tag in [0xee, 0xdd, 0xef] {
            for n in [40, 1048] {
                let data = vec![42; n];
                assert_eq!(
                    payload(reply(data.clone(), tag).unwrap(), tag).unwrap(),
                    data
                )
            }
        }
    }
}
