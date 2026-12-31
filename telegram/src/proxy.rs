//! Порт прямого WS-маршрута Flowseal/tg-ws-proxy (MIT, см. LICENSE-Flowseal).
//! Встроенный клиент уже знает DC, поэтому локальный вход принимает Intermediate.
use aes::cipher::{KeyIvInit, StreamCipher};
use futures_util::{SinkExt, StreamExt};
use std::{io, net::SocketAddrV4};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinSet,
    time::{timeout, Duration},
};
use tokio_tungstenite::{
    client_async_tls_with_config,
    tungstenite::{client::IntoClientRequest, Message},
};
pub(crate) type Cipher = ctr::Ctr128BE<aes::Aes256>;
pub(crate) type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

// Как в _generate_relay_init, первые 56 байт остаются открытыми,
// но счётчик исходящего потока должен пройти все 64 байта.
fn relay_init(dc: i16, tag: u8) -> io::Result<([u8; 64], Cipher, Cipher)> {
    let mut h = [0; 64];
    loop {
        getrandom::fill(&mut h).map_err(|_| io::Error::other("Нет энтропии"))?;
        if h[0] != 0xef
            && h[4..8] != [0; 4]
            && ![
                b"HEAD",
                b"POST",
                b"GET ",
                b"OPTI",
                &[0xee; 4],
                &[0xdd; 4],
                &[22, 3, 1, 2],
            ]
            .contains(&h[..4].try_into().unwrap())
        {
            break;
        }
    }
    let mut rev = h;
    rev[8..56].reverse();
    let mut tx = Cipher::new((&h[8..40]).into(), (&h[40..56]).into());
    let rx = Cipher::new((&rev[8..40]).into(), (&rev[40..56]).into());
    h[56..60].fill(tag);
    h[60..62].copy_from_slice(&dc.to_le_bytes());
    tx.apply_keystream(&mut [0; 56]);
    tx.apply_keystream(&mut h[56..]);
    Ok((h, tx, rx))
}

// IP перенаправления меняет только адрес сокета. Сертификат проверяем
// по имени нужного DC, без перехода на прямой MTProto при ошибке TLS.
use crate::routes::{Route, Routes};
use tokio::io::{AsyncRead, AsyncWrite};
pub type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>;
pub fn tls() -> Result<rustls::ClientConfig> {
    // В сборках без системного TLS библиотеке WebSocket нужен явный провайдер.
    // ring собирается и с Android NDK. Не меняем провайдер других клиентов PIM.
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    let roots = rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let tls = rustls::ClientConfig::builder_with_provider(provider.into())
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(tls)
}
fn upgrade(host: &str, path: &str) -> Result<http::Request<()>> {
    let mut req = format!("wss://{host}{path}").into_client_request()?;
    // Worker из CfWorker.md не возвращает подпротокол. Запрос binary
    // допустим для Telegram, но приведёт к отказу проверки ответа Worker.
    if !path.starts_with("/apiws?dst=") {
        req.headers_mut()
            .insert("Sec-WebSocket-Protocol", "binary".parse()?);
    }
    Ok(req)
}
pub async fn websocket(host: &str, target: &str, path: &str) -> Result<Socket> {
    let connector = tokio_tungstenite::Connector::Rustls(std::sync::Arc::new(tls()?));
    let req = upgrade(host, path)?;
    let tcp = TcpStream::connect((target, 443)).await?;
    tcp.set_nodelay(true)?;
    Ok(
        client_async_tls_with_config(req, tcp, None, Some(connector))
            .await?
            .0,
    )
}
pub const MAX: usize = 4 * 1024 * 1024;
// Внешний клиент MTProxy использует секрет в обеих половинах рукопожатия.
// Направление к клиенту начинается с нулевой позиции счётчика.
fn client_cipher(key: &[u8], secret: &[u8; 16]) -> Cipher {
    use sha2::{Digest, Sha256};
    let hash = Sha256::new()
        .chain_update(&key[..32])
        .chain_update(secret)
        .finalize();
    Cipher::new(&hash, (&key[32..]).into())
}
fn handshake(mut h: [u8; 64], secret: &[u8; 16]) -> Result<(i16, u8, Cipher, Cipher)> {
    let mut rev = h;
    rev[8..56].reverse();
    let mut input = client_cipher(&h[8..56], secret);
    let output = client_cipher(&rev[8..56], secret);
    input.apply_keystream(&mut h);
    let tag = h[56];
    let dc = i16::from_le_bytes([h[60], h[61]]);
    if !matches!(tag, 0xef | 0xee | 0xdd)
        || h[56..60] != [tag; 4]
        || !matches!(dc.unsigned_abs(), 1..=5 | 203 | 10001..=10003)
    {
        return Err("Неверное рукопожатие".into());
    }
    Ok((dc, tag, input, output))
}
pub async fn packet<R: tokio::io::AsyncRead + Unpin>(
    input: &mut R,
    tag: u8,
    cipher: &mut Option<Cipher>,
) -> Result<Vec<u8>> {
    let mut frame = vec![0; if tag == 0xef { 1 } else { 4 }];
    input.read_exact(&mut frame).await?;
    if let Some(c) = cipher {
        c.apply_keystream(&mut frame)
    }
    let size = if tag == 0xef {
        if frame[0] & 127 == 127 {
            frame.resize(4, 0);
            input.read_exact(&mut frame[1..]).await?;
            if let Some(c) = cipher {
                c.apply_keystream(&mut frame[1..])
            }
            (u32::from_le_bytes([frame[1], frame[2], frame[3], 0]) as usize) * 4
        } else {
            (frame[0] & 127) as usize * 4
        }
    } else {
        (u32::from_le_bytes(frame[..].try_into().unwrap()) & 0x7fffffff) as usize
    };
    if size == 0 || size > MAX || (tag == 0xee && size % 4 != 0) {
        return Err("Размер MTProto".into());
    }
    let start = frame.len();
    frame.resize(start + size, 0);
    input.read_exact(&mut frame[start..]).await?;
    if let Some(c) = cipher {
        c.apply_keystream(&mut frame[start..])
    }
    Ok(frame)
}
async fn serve(
    mut local: TcpStream,
    dc: i16,
    secret: Option<[u8; 16]>,
    routes: Routes,
) -> Result<()> {
    if let Some(key) = secret {
        if routes.proxy_protocol {
            // Не доверяем адресу из PROXY v1 для авторизации и не пишем его в журнал.
            timeout(Duration::from_secs(10), async {
                let mut line = Vec::new();
                while line.len() < 108 {
                    line.push(local.read_u8().await?);
                    if line.ends_with(b"\r\n") && line.starts_with(b"PROXY ") {
                        return Result::Ok(());
                    }
                }
                Err("PROXY v1".into())
            })
            .await??;
        }
        // Первый байт обычного MTProxy случаен. Проверяем также версию
        // записи и тип ClientHello, включая случай дробления заголовка.
        let mut first = [0; 6];
        timeout(Duration::from_secs(10), async {
            loop {
                let n = local.peek(&mut first).await?;
                if n == 0 {
                    return Result::Err("Соединение закрыто".into());
                }
                if n == first.len() || first[0] != 22 {
                    return Ok(());
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await??;
        if first[0] == 22 && first[1] == 3 && (1..=3).contains(&first[2]) && first[5] == 1 {
            let unknown = timeout(
                Duration::from_secs(10),
                crate::fake_tls::accept(&mut local, &key, routes.profile),
            )
            .await??;
            if let Some(hello) = unknown {
                // Только назначенный владельцем домен. SNI из запроса не задаёт цель.
                let host = routes.mask.as_deref().ok_or("Неверный ClientHello")?;
                timeout(Duration::from_secs(60), async {
                    let mut remote = TcpStream::connect((host, 443)).await?;
                    remote.write_all(&hello).await?;
                    tokio::io::copy_bidirectional(&mut local, &mut remote).await
                })
                .await??;
                return Ok(());
            }
            let (tls, raw) = tokio::io::duplex(65536);
            return tokio::select! {v=crate::fake_tls::records(local,tls)=>v,v=bridge(raw,dc,secret,routes)=>v};
        }
    }
    bridge(local, dc, secret, routes).await
}
async fn bridge<S: AsyncRead + AsyncWrite + Unpin>(
    mut local: S,
    dc: i16,
    secret: Option<[u8; 16]>,
    routes: Routes,
) -> Result<()> {
    let (dc, tag, dec, enc) = if let Some(key) = secret {
        let mut h = [0; 64];
        timeout(Duration::from_secs(10), local.read_exact(&mut h)).await??;
        let (dc, tag, d, e) = handshake(h, &key)?;
        (dc, tag, Some(d), Some(e))
    } else {
        if timeout(Duration::from_secs(10), local.read_u32_le()).await?? != 0xeeeeeeee {
            return Err("Intermediate".into());
        }
        (dc, 0xee, None, None)
    };
    let (route, label) = routes.connect(dc).await?;
    // Запасной сокет не считается рабочим. Снимаем отметку и при отмене задачи.
    let _guard = routes.active.enter(dc, label);
    relay(local, dc, tag, dec, enc, route).await
}
pub(crate) async fn relay<S: AsyncRead + AsyncWrite + Unpin>(
    local: S,
    dc: i16,
    tag: u8,
    mut dec: Option<Cipher>,
    mut enc: Option<Cipher>,
    route: Route,
) -> Result<()> {
    // Признак тестовой сети нужен маршрутизатору, сервер принимает номер DC.
    let relay_dc = if dc.unsigned_abs() > 10000 {
        dc - dc.signum() * 10000
    } else {
        dc
    };
    let (header, mut tx, mut rx) = relay_init(relay_dc, tag)?;
    let mut ws = match route {
        Route::H2(lane) => return crate::http2::relay(lane, local, tag, dec, enc).await,
        Route::Ws(ws) => ws,
        Route::Tcp(mut tcp) => {
            tcp.write_all(&header).await?;
            let (mut lr, mut lw) = tokio::io::split(local);
            let (mut tr, mut tw) = tcp.split();
            return tokio::select! {
            v=copy_cipher(&mut lr,&mut tw,dec,Some(tx))=>v,
            v=copy_cipher(&mut tr,&mut lw,Some(rx),enc)=>v
            };
        }
    };
    ws.send(Message::binary(header.to_vec())).await?;
    let (mut sink, mut stream) = ws.split();
    let (mut input, mut output) = tokio::io::split(local);
    // Независимые циклы не прерывают read_exact при встречном сообщении.
    let up = async {
        loop {
            let mut frame = packet(&mut input, tag, &mut dec).await?;
            tx.apply_keystream(&mut frame);
            if let Err(e) = sink.send(Message::binary(frame)).await {
                return Result::<()>::Err(e.into());
            }
        }
    };
    let down = async {
        while let Some(msg) = stream.next().await {
            match msg? {
                Message::Binary(bytes) => {
                    let mut buf = bytes.to_vec();
                    rx.apply_keystream(&mut buf);
                    if let Some(c) = &mut enc {
                        c.apply_keystream(&mut buf)
                    }
                    output.write_all(&buf).await?
                }
                Message::Close(_) => break,
                Message::Text(_) => return Err("Ожидался двоичный кадр".into()),
                _ => (),
            }
        }
        Result::Ok(())
    };
    tokio::select! {r=up=>r,r=down=>r}
}

// Слушатели доступны только на устройстве и завершаются вместе с сессией.
async fn copy_cipher(
    r: &mut (impl AsyncRead + Unpin),
    w: &mut (impl AsyncWrite + Unpin),
    mut a: Option<Cipher>,
    mut b: Option<Cipher>,
) -> Result<()> {
    let mut buf = vec![0; 65536];
    loop {
        let n = r.read(&mut buf).await?;
        if n == 0 {
            return Ok(());
        }
        for c in [&mut a, &mut b].into_iter().flatten() {
            c.apply_keystream(&mut buf[..n])
        }
        w.write_all(&buf[..n]).await?
    }
}
pub async fn listen(dc: i16, tasks: &mut JoinSet<()>, routes: Routes) -> io::Result<SocketAddrV4> {
    start(dc, 0, None, tasks, routes).await
}
/// Отдельный локальный MTProxy для клиентов с обычным или dd-секретом.
pub async fn mtproxy(
    port: u16,
    secret: [u8; 16],
    tasks: &mut JoinSet<()>,
) -> io::Result<SocketAddrV4> {
    start(0, port, Some(secret), tasks, Routes::default()).await
}
pub async fn start(
    dc: i16,
    port: u16,
    secret: Option<[u8; 16]>,
    tasks: &mut JoinSet<()>,
    routes: Routes,
) -> io::Result<SocketAddrV4> {
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    let std::net::SocketAddr::V4(addr) = listener.local_addr()? else {
        unreachable!()
    };
    tasks.spawn(async move {
        let mut workers = JoinSet::new();
        loop {
            tokio::select! {
            accepted=listener.accept()=>{let Ok((tcp,_))=accepted else{break};
            if workers.len()<64{workers.spawn(serve(tcp,dc,secret,routes.clone()));}},
            _=workers.join_next(),if !workers.is_empty()=>{}
            }
        }
    });
    Ok(addr)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn worker_websocket() -> Result<()> {
        let (client, server) = tokio::io::duplex(8192);
        let worker = async move {
            let mut socket = tokio_tungstenite::accept_hdr_async(
                server,
                |r: &http::Request<()>, resp: http::Response<()>| {
                    assert_eq!(r.uri().query(), Some("dst=149.154.167.51&dc=2"));
                    assert!(!r.headers().contains_key("Sec-WebSocket-Protocol"));
                    Ok(resp)
                },
            )
            .await?;
            let msg = socket.next().await.unwrap()?;
            socket.send(msg).await?;
            Result::Ok(())
        };
        let client = async move {
            let req = upgrade("worker.example.org", "/apiws?dst=149.154.167.51&dc=2")?;
            let (mut socket, _) = tokio_tungstenite::client_async(req, client).await?;
            let msg = Message::binary(vec![42; 64]);
            socket.send(msg.clone()).await?;
            assert_eq!(socket.next().await.unwrap()?, msg);
            Result::Ok(())
        };
        tokio::try_join!(worker, client)?;
        Ok(())
    }
    #[test]
    fn secret_handshake() {
        let mut h = [13; 64];
        h[56..60].fill(0xdd);
        h[60..62].copy_from_slice(&(-2i16).to_le_bytes());
        let mut c = client_cipher(&h[8..56], &[7; 16]);
        c.apply_keystream(&mut [0; 56]);
        c.apply_keystream(&mut h[56..]);
        assert!(handshake(h, &[0; 16]).is_err());
        let (dc, tag, _, _) = handshake(h, &[7; 16]).unwrap();
        assert_eq!((dc, tag), (-2, 0xdd));
    }
    #[tokio::test]
    async fn packet_boundaries() {
        for (tag, bytes) in [
            (0xef, vec![1, 1, 2, 3, 4]),
            (0xef, vec![127, 1, 0, 0, 1, 2, 3, 4]),
            (0xdd, vec![3, 0, 0, 0, 1, 2, 3]),
            (0xee, vec![4, 0, 0, 0, 1, 2, 3, 4]),
        ] {
            let pair = bytes.repeat(2);
            let mut stream = pair.as_slice();
            for _ in 0..2 {
                assert_eq!(packet(&mut stream, tag, &mut None).await.unwrap(), bytes);
            }
        }
        assert!(packet(&mut &[255u8; 4][..], 0xee, &mut None).await.is_err());
    }
    // Сетевой тест по явному запуску. Сверяем ответ на первый служебный
    // пакет MTProto без авторизации, сохранения сессии или отправки сообщений.
    #[tokio::test]
    #[ignore]
    async fn live_dc2() -> Result<()> {
        let mut tasks = JoinSet::new();
        let addr = listen(2, &mut tasks, Routes::default()).await?;
        let mut socket = TcpStream::connect(addr).await?;
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce).unwrap();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?;
        let msg_id = ((now.as_secs() << 32) | u64::from(now.subsec_nanos())) & !3;
        socket.write_u32_le(0xeeeeeeee).await?;
        socket.write_u32_le(40).await?;
        socket.write_u64_le(0).await?;
        socket.write_u64_le(msg_id).await?;
        socket.write_u32_le(20).await?;
        socket.write_u32_le(0xbe7e8ef1).await?;
        socket.write_all(&nonce).await?;
        let reply = timeout(
            Duration::from_secs(18),
            packet(&mut socket, 0xee, &mut None),
        )
        .await??;
        assert_eq!(reply.get(28..44), Some(nonce.as_slice()));
        Ok(())
    }
    // Отдельный клиент проходит ee → dd → WSS → DC2. Ключ и nonce одноразовые.
    #[tokio::test]
    #[ignore]
    async fn live_fake_tls() -> Result<()> {
        use ring::hmac;
        let mut secret = [0; 16];
        getrandom::fill(&mut secret).unwrap();
        let key = hmac::Key::new(hmac::HMAC_SHA256, &secret);
        let mut tasks = JoinSet::new();
        let addr = mtproxy(0, secret, &mut tasks).await?;
        let mut stream = TcpStream::connect(addr).await?;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?;
        let mut hello = vec![22, 3, 1, 0, 79, 1, 0, 0, 75, 3, 3];
        hello.extend([0; 32]);
        hello.push(32);
        hello.extend([7; 32]);
        hello.extend([0, 2, 19, 1, 1, 0, 0, 0]);
        let mac = hmac::sign(&key, &hello);
        hello[11..43].copy_from_slice(mac.as_ref());
        for (i, b) in (now.as_secs() as u32).to_le_bytes().iter().enumerate() {
            hello[39 + i] ^= b
        }
        stream.write_all(&hello).await?;
        let mut response = vec![];
        for kind in [22, 20, 23] {
            let mut head = [0; 5];
            timeout(Duration::from_secs(8), stream.read_exact(&mut head)).await??;
            assert_eq!(head[0], kind);
            let mut part = vec![0; u16::from_be_bytes([head[3], head[4]]) as usize];
            stream.read_exact(&mut part).await?;
            response.extend(head);
            response.extend(part)
        }
        let signed = response[11..43].to_vec();
        response[11..43].fill(0);
        assert_eq!(
            signed,
            hmac::sign(&key, &[&hello[11..43], &response].concat()).as_ref()
        );
        let (mut client, pipe) = tokio::io::duplex(8192);
        tasks.spawn(async move {
            let _ = crate::fake_tls::records(stream, pipe).await;
        });
        let mut init = [0u8; 64];
        getrandom::fill(&mut init).unwrap();
        let mut rev = init;
        rev[8..56].reverse();
        let mut tx = client_cipher(&init[8..56], &secret);
        let rx = client_cipher(&rev[8..56], &secret);
        init[56..60].fill(0xdd);
        init[60..62].copy_from_slice(&2i16.to_le_bytes());
        tx.apply_keystream(&mut [0; 56]);
        tx.apply_keystream(&mut init[56..]);
        client.write_all(&init).await?;
        let mut msg = vec![];
        msg.extend(40u32.to_le_bytes());
        msg.extend([0; 8]);
        msg.extend(((now.as_secs() << 32 | u64::from(now.subsec_nanos())) & !3).to_le_bytes());
        msg.extend(20u32.to_le_bytes());
        msg.extend(0xbe7e8ef1u32.to_le_bytes());
        let mut nonce = [0; 16];
        getrandom::fill(&mut nonce).unwrap();
        msg.extend(nonce);
        tx.apply_keystream(&mut msg);
        client.write_all(&msg).await?;
        let reply = timeout(
            Duration::from_secs(20),
            packet(&mut client, 0xdd, &mut Some(rx)),
        )
        .await??;
        assert_eq!(reply.get(28..44), Some(nonce.as_slice()));
        Ok(())
    }
    #[test]
    fn relay_compatible() {
        for dc in [1, -2, 4, 203] {
            let (h, mut tx, mut rx) = relay_init(dc, 0xee).unwrap();
            let mut decoder = Cipher::new((&h[8..40]).into(), (&h[40..56]).into());
            let mut plain = h;
            decoder.apply_keystream(&mut plain);
            assert_eq!(&plain[56..60], &[0xee; 4]);
            assert_eq!(plain[60..62], dc.to_le_bytes());
            let mut x = [42; 99];
            tx.apply_keystream(&mut x);
            decoder.apply_keystream(&mut x);
            assert_eq!(x, [42; 99]);
            let reversed: Vec<_> = h[8..56].iter().rev().copied().collect();
            Cipher::new((&reversed[..32]).into(), (&reversed[32..]).into()).apply_keystream(&mut x);
            rx.apply_keystream(&mut x);
            assert_eq!(x, [42; 99]);
        }
    }
}
