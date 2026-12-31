//! Вход MTProxy с префиксом ee. Проверка выполняется до соединения с DC.
use crate::proxy::Result;
use ring::{agreement, hmac, rand::SystemRandom};
use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, DuplexStream},
    net::TcpStream,
};
static SEEN: Mutex<VecDeque<(u64, [u8; 32])>> = Mutex::new(VecDeque::new());
fn verify(hello: &[u8], key: &hmac::Key, now: u64) -> Result<[u8; 32]> {
    if hello.len() < 44 || hello[0] != 22 || hello[5] != 1 {
        return Err("ClientHello".into());
    }
    let random: [u8; 32] = hello[11..43].try_into()?;
    let mut zero = hello.to_vec();
    zero[11..43].fill(0);
    let mac = hmac::sign(key, &zero);
    if !bool::from(random[..28].ct_eq(&mac.as_ref()[..28])) {
        return Err("HMAC".into());
    }
    let ts = u32::from_le_bytes(random[28..].try_into()?)
        ^ u32::from_le_bytes(mac.as_ref()[28..].try_into()?);
    if now.abs_diff(ts as u64) > 120 {
        return Err("Время ClientHello".into());
    }
    let mut seen = SEEN.lock().map_err(|_| "Replay")?;
    while seen
        .front()
        .is_some_and(|(t, _)| t.saturating_add(241) < now)
    {
        seen.pop_front();
    }
    if seen.len() >= 65536 || seen.iter().any(|(_, v)| v == &random) {
        return Err("Повтор ClientHello".into());
    }
    seen.push_back((now, random));
    Ok(random)
}
fn take<'a>(data: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (a, b) = data.split_at_checked(n).ok_or("Длина ClientHello")?;
    *data = b;
    Ok(a)
}
fn vector<'a>(data: &mut &'a [u8]) -> Result<&'a [u8]> {
    let len = u16::from_be_bytes(take(data, 2)?.try_into()?);
    take(data, len as usize)
}
// Выбираем только предложенный набор. Гибридную группу повторяем при
// наличии соответствующего предложения клиента, как в исходном Fake TLS.
fn parameters(mut data: &[u8]) -> Result<(u16, bool)> {
    let suites = vector(&mut data)?;
    let suite = [0x1301u16, 0x1303, 0x1302]
        .into_iter()
        .find(|x| suites.chunks_exact(2).any(|s| s == x.to_be_bytes()))
        .unwrap_or(0x1301);
    let n = take(&mut data, 1)?[0];
    take(&mut data, n as usize)?;
    let mut ext = vector(&mut data)?;
    while !ext.is_empty() {
        let kind = take(&mut ext, 2)?;
        let mut value = vector(&mut ext)?;
        if kind == [0, 51] {
            let mut shares = vector(&mut value)?;
            while !shares.is_empty() {
                let group = take(&mut shares, 2)?;
                let share = vector(&mut shares)?;
                if group == [0x11, 0xec] && share.len() == 1216 {
                    return Ok((suite, true));
                }
            }
        }
    }
    Ok((suite, false))
}
fn frame(kind: u8, data: &[u8]) -> Vec<u8> {
    let mut out = vec![kind, 3, 3];
    out.extend((data.len() as u16).to_be_bytes());
    out.extend(data);
    out
}
fn response(
    hello: &[u8],
    random: [u8; 32],
    key: &hmac::Key,
    profile: Option<usize>,
) -> Result<Vec<u8>> {
    let sid = hello.get(44..44 + hello[43] as usize).ok_or("Session ID")?;
    let (suite, hybrid) = parameters(&hello[44 + sid.len()..])?;
    let pair = agreement::EphemeralPrivateKey::generate(&agreement::X25519, &SystemRandom::new())
        .map_err(|_| "X25519")?;
    let public = pair.compute_public_key().map_err(|_| "X25519")?;
    let mut share = vec![0; if hybrid { 1088 } else { 0 }];
    if hybrid {
        getrandom::fill(&mut share).map_err(|_| "RNG")?;
    }
    share.extend(public.as_ref());
    let mut ext = vec![0, 43, 0, 2, 3, 4, 0, 51];
    ext.extend(((share.len() + 4) as u16).to_be_bytes());
    ext.extend(if hybrid { [0x11, 0xec] } else { [0, 29] });
    ext.extend((share.len() as u16).to_be_bytes());
    ext.extend(share);
    let mut body = vec![3, 3];
    body.extend([0; 32]);
    body.push(32);
    body.extend(if sid.len() == 32 { sid } else { &[0; 32] });
    body.extend(suite.to_be_bytes());
    body.push(0);
    body.extend((ext.len() as u16).to_be_bytes());
    body.extend(ext);
    let mut hs = vec![2, 0];
    hs.extend((body.len() as u16).to_be_bytes());
    hs.extend(body);
    let mut reply = frame(22, &hs);
    reply.extend(frame(20, &[1]));
    let mut salt = [0];
    getrandom::fill(&mut salt).map_err(|_| "RNG")?;
    let mut extra = vec![
        0;
        profile
            .unwrap_or(64 + salt[0] as usize % 97)
            .clamp(64, 16384)
    ];
    getrandom::fill(&mut extra).map_err(|_| "RNG")?;
    reply.extend(frame(23, &extra));
    let mut mac = hmac::Context::with_key(key);
    mac.update(&random);
    mac.update(&reply);
    reply[11..43].copy_from_slice(mac.sign().as_ref());
    Ok(reply)
}
async fn record<R: AsyncRead + Unpin>(s: &mut R) -> Result<(u8, Vec<u8>)> {
    let kind = s.read_u8().await?;
    let version = s.read_u16().await?;
    let len = s.read_u16().await?;
    if !(0x301..=0x303).contains(&version) || len == 0 || len > 16640 {
        return Err("TLS record".into());
    }
    let mut data = vec![0; len as usize];
    s.read_exact(&mut data).await?;
    Ok((kind, data))
}
// Для явно заданного домена запоминаем только длину первого зашифрованного
// блока. При недоступности сайта сохраняется случайная длина Flowseal.
pub async fn profile(domain: &str) -> Result<usize> {
    let mut cfg = crate::proxy::tls()?;
    cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    let mut client =
        rustls::ClientConnection::new(std::sync::Arc::new(cfg), domain.to_owned().try_into()?)?;
    let mut hello = Vec::new();
    client.write_tls(&mut hello)?;
    let mut stream = TcpStream::connect((domain, 443)).await?;
    stream.write_all(&hello).await?;
    for _ in 0..8 {
        let (kind, data) = record(&mut stream).await?;
        match kind {
            23 => return Ok(data.len()),
            20 | 22 => (),
            _ => break,
        }
    }
    Err("Нет профиля TLS".into())
}
pub async fn accept(
    s: &mut TcpStream,
    secret: &[u8; 16],
    profile: Option<usize>,
) -> Result<Option<Vec<u8>>> {
    let mut hdr = [0; 5];
    s.read_exact(&mut hdr).await?;
    let len = u16::from_be_bytes([hdr[3], hdr[4]]) as usize;
    if len > 16384 {
        return Err("ClientHello".into());
    }
    let mut hello = hdr.to_vec();
    hello.resize(5 + len, 0);
    s.read_exact(&mut hello[5..]).await?;
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret);
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let random = match verify(&hello, &key, now) {
        Ok(r) => r,
        // Подписанные, но просроченные или повторные запросы наружу не пересылаются.
        Err(e) if e.to_string() == "HMAC" => return Ok(Some(hello)),
        Err(e) => return Err(e),
    };
    let reply = response(&hello, random, &key, profile)?;
    tokio::time::sleep(std::time::Duration::from_millis(8 + random[0] as u64 % 17)).await;
    s.write_all(&reply).await?;
    Ok(None)
}
// Один сеанс владеет обоими направлениями. Закрытие любой стороны
// завершает вторую, не оставляя фоновых задач с ключом клиента.
pub async fn records(s: TcpStream, pipe: DuplexStream) -> Result<()> {
    let (mut r, mut w) = s.into_split();
    let (mut a, mut b) = tokio::io::split(pipe);
    tokio::select! {v=decode(&mut r,&mut b)=>v,v=encode(&mut a,&mut w)=>v}
}
async fn decode(r: &mut (impl AsyncRead + Unpin), w: &mut (impl AsyncWrite + Unpin)) -> Result<()> {
    loop {
        let (k, data) = record(r).await?;
        match k {
            20 if data == [1] => continue,
            23 => w.write_all(&data).await?,
            _ => return Err("TLS type".into()),
        }
    }
}
async fn encode(r: &mut (impl AsyncRead + Unpin), w: &mut (impl AsyncWrite + Unpin)) -> Result<()> {
    let mut data = [0; 16384];
    loop {
        let n = r.read(&mut data).await?;
        if n == 0 {
            return Ok(());
        }
        w.write_all(&frame(23, &data[..n])).await?;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authenticates_once() {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &[4; 16]);
        let mut h = vec![0; 76];
        h[0] = 22;
        h[5] = 1;
        h[43] = 32;
        h.extend([0, 2, 19, 3, 1, 0, 0, 0]);
        let mac = hmac::sign(&key, &h);
        h[11..43].copy_from_slice(mac.as_ref());
        h[39] ^= 100;
        assert!(verify(&h, &key, 500).is_err());
        let r = verify(&h, &key, 100).unwrap();
        assert!(verify(&h, &key, 100).is_err());
        let mut reply = response(&h, r, &key, None).unwrap();
        let signed = reply[11..43].to_vec();
        reply[11..43].fill(0);
        assert_eq!(
            signed,
            hmac::sign(&key, &[r.as_slice(), &reply].concat()).as_ref()
        );
    }
}
