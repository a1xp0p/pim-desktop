use crate::proxy::{websocket, Result, Socket};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::net::TcpStream;
use tokio::{task::JoinSet, time::timeout};
const DEST: [&str; 5] = [
    "149.154.175.50",
    "149.154.167.51",
    "149.154.175.100",
    "149.154.167.91",
    "149.154.171.5",
];
pub fn domains(raw: &str) -> Result<Vec<String>> {
    let mut out = vec![];
    for d in raw
        .split([',', ' ', ';', '\n'])
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        if d.len() > 240
            || !d.contains('.')
            || d.parse::<std::net::IpAddr>().is_ok()
            || !d.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
        {
            return Err("Укажите домены без протокола, пути и порта".into());
        }
        let d = d.to_lowercase();
        if !out.contains(&d) {
            out.push(d)
        }
    }
    if out.len() > 8 {
        return Err("До восьми доменов".into());
    }
    Ok(out)
}
pub enum Route {
    Ws(Box<Socket>),
    H2(crate::http2::Lane),
    Tcp(TcpStream),
}
#[derive(Clone, Default)]
pub struct Routes {
    pub workers: Vec<String>,
    pub gateways: Vec<String>,
    pub tcp: bool,
    pub h2: bool,
    pub warm: bool,
    pub proxy_protocol: bool,
    pub mask: Option<String>,
    pub profile: Option<usize>,
    refresh: bool,
    pub redirects: HashMap<u16, std::net::IpAddr>,
    pub(crate) active: crate::diagnostics::Active,
    cache: Arc<Mutex<Cache>>,
}
#[derive(Default)]
struct Cache {
    idle: HashMap<i16, (Instant, Socket, String)>,
    failed: HashMap<String, Instant>,
    jobs: JoinSet<()>,
    preferred: HashMap<i16, String>,
    rotation: usize,
    last_refresh: Option<Instant>,
    remote: Option<Vec<String>>,
}
// Снимок списка Flowseal из той же ревизии, что и порт. Сторонние
// шлюзы включаются только явным выбором списка в настройках.
fn bundled() -> Vec<String> {
    decode_list(include_str!("../cfproxy-domains.txt"))
}
fn decode_list(data: &str) -> Vec<String> {
    data.lines()
        .filter_map(|line| {
            let label = line.trim().strip_suffix(".com")?;
            if !(1..=63).contains(&label.len()) || !label.bytes().all(|b| b.is_ascii_lowercase()) {
                return None;
            }
            let name: String = label
                .bytes()
                .map(|b| ((b - b'a' + 26 - label.len() as u8 % 26) % 26 + b'a') as char)
                .collect();
            Some(format!("{name}.co.uk"))
        })
        .take(128)
        .collect()
}
// Загружаем только список имён, без исполнения удалённого кода или переходов
// по перенаправлениям. При любой ошибке остаётся предыдущий рабочий список.
async fn download_domains() -> Result<Vec<String>> {
    const HOST: &str = "raw.githubusercontent.com";
    let mut tls = crate::proxy::tls()?;
    tls.alpn_protocols = vec![b"h2".to_vec()];
    let socket = TcpStream::connect((HOST, 443)).await?;
    let socket = tokio_rustls::TlsConnector::from(Arc::new(tls))
        .connect(HOST.try_into()?, socket)
        .await?;
    if socket.get_ref().1.alpn_protocol() != Some(b"h2") {
        return Err("Нет HTTP/2".into());
    }
    let (sender, connection) = h2::client::handshake(socket).await?;
    let mut driver = JoinSet::new();
    driver.spawn(connection);
    let req = http::Request::get(format!(
        "https://{HOST}/Flowseal/tg-ws-proxy/main/.github/cfproxy-domains.txt"
    ))
    .header("user-agent", "PIM TG WS Proxy")
    .header("accept-encoding", "identity")
    .body(())?;
    let (response, _) = sender.ready().await?.send_request(req, true)?;
    let response = response.await?;
    if response.status() != 200 {
        return Err("Список недоступен".into());
    }
    let mut body = response.into_body();
    let mut bytes = Vec::new();
    while let Some(data) = body.data().await {
        let data = data?;
        if bytes.len() + data.len() > 32768 {
            return Err("Размер списка".into());
        }
        bytes.extend(data)
    }
    let list = decode_list(std::str::from_utf8(&bytes)?);
    if list.len() < 3 {
        return Err("Список неполный".into());
    }
    Ok(list)
}
// Описание конечной точки общее для автообхода и одиночной проверки.
// В интерфейс передаётся только название. Адрес назначения строится здесь.
#[derive(Clone)]
pub(crate) enum Endpoint {
    Ws(String, String, String),
    H2(String),
    Tcp(&'static str),
    Direct,
}
impl Endpoint {
    pub fn label(&self) -> String {
        match self {
            Self::Ws(host, _, path) if path.contains('?') => format!("Worker · {host}"),
            Self::Ws(host, target, _) if target != host => format!("WSS · {host} → {target}"),
            Self::Ws(host, _, _) if host.ends_with(".web.telegram.org") => format!("WSS · {host}"),
            Self::Ws(host, _, _) => format!("Шлюз WSS · {host}"),
            Self::H2(host) => format!("HTTP/2 · {host}"),
            Self::Tcp(dst) => format!("TCP · {dst}"),
            Self::Direct => "Прямой TCP · без прокси".into(),
        }
    }
    pub async fn open(&self) -> Result<Route> {
        Ok(match self {
            Self::Ws(host, target, path) => {
                Route::Ws(Box::new(websocket(host, target, path).await?))
            }
            Self::H2(host) => Route::H2(crate::http2::open(host.clone()).await?),
            Self::Tcp(dst) => Route::Tcp(TcpStream::connect((*dst, 443)).await?),
            Self::Direct => return Err("Прямое соединение".into()),
        })
    }
}
impl Routes {
    pub fn new(workers: &str, gateways: &str, h2: bool, tcp: bool, warm: bool) -> Result<Self> {
        Ok(Self {
            workers: domains(workers)?,
            refresh: gateways.trim() == "@flowseal-live",
            gateways: if matches!(gateways.trim(), "@flowseal" | "@flowseal-live") {
                bundled()
            } else {
                domains(gateways)?
            },
            tcp,
            h2,
            warm,
            ..Default::default()
        })
    }
    // Обновление по первому резервному подключению за час. Запрос не задерживает вход.
    fn candidates(&self) -> Vec<String> {
        let Ok(mut state) = self.cache.lock() else {
            return self.gateways.clone();
        };
        if self.refresh
            && state
                .last_refresh
                .is_none_or(|t| t.elapsed() >= Duration::from_secs(3600))
        {
            state.last_refresh = Some(Instant::now());
            let cache = Arc::downgrade(&self.cache);
            while state.jobs.try_join_next().is_some() {}
            state.jobs.spawn(async move {
                if let Ok(Ok(list)) = timeout(Duration::from_secs(10), download_domains()).await {
                    if let Some(cache) = cache.upgrade() {
                        if let Ok(mut state) = cache.lock() {
                            state.remote = Some(list)
                        }
                    }
                }
            });
        }
        state.remote.as_ref().unwrap_or(&self.gateways).clone()
    }
    pub async fn mask_domain(&mut self, domain: &str) -> Result<()> {
        let names = domains(domain)?;
        if names.len() != 1 {
            return Err("Укажите один домен".into());
        }
        self.mask = Some(names[0].clone());
        self.profile = timeout(Duration::from_secs(5), crate::fake_tls::profile(&names[0]))
            .await
            .ok()
            .and_then(Result::ok);
        Ok(())
    }
    // После отказа не повторяем попытку на том же адресе для каждого чата.
    // Сокет из пула используется только раз, до первого пакета MTProto.
    async fn try_ws(
        &self,
        dc: i16,
        label: String,
        host: String,
        target: String,
        path: String,
    ) -> Option<Socket> {
        let key = format!("{target}/{host}");
        if self
            .cache
            .lock()
            .ok()?
            .failed
            .get(&key)
            .is_some_and(|t| t.elapsed() < Duration::from_secs(30))
        {
            return None;
        }
        let open = websocket(&host, &target, &path);
        if let Ok(Ok(socket)) = timeout(Duration::from_secs(5), open).await {
            if self.warm {
                let cache = Arc::downgrade(&self.cache);
                let mut state = self.cache.lock().ok()?;
                while state.jobs.try_join_next().is_some() {}
                state.jobs.spawn(async move {
                    if let Ok(Ok(idle)) =
                        timeout(Duration::from_secs(6), websocket(&host, &target, &path)).await
                    {
                        if let Some(cache) = cache.upgrade() {
                            if let Ok(mut c) = cache.lock() {
                                c.idle.insert(dc, (Instant::now(), idle, label));
                            }
                        }
                    }
                });
            }
            return Some(socket);
        }
        self.cache.lock().ok()?.failed.insert(key, Instant::now());
        None
    }
    pub(crate) fn primary(&self, dc: i16) -> Result<Vec<Endpoint>> {
        let mut list = vec![];
        let raw = dc.unsigned_abs();
        let test = raw > 10000;
        let id = match raw {
            203 => 2,
            1..=5 => raw,
            10001..=10003 => raw - 10000,
            _ => return Err("DC".into()),
        };
        let dst = match raw {
            203 => "91.105.192.100",
            10001 => "149.154.175.10",
            10002 => "149.154.167.40",
            10003 => "149.154.175.117",
            _ => DEST[id as usize - 1],
        };
        let path = if test { "/apiws_test" } else { "/apiws" };
        let mut hosts = vec![format!("kws{id}.web.telegram.org")];
        if dc < 0 {
            hosts.insert(0, format!("kws{id}-1.web.telegram.org"))
        }
        for host in hosts {
            let mut targets = vec![host.clone()];
            if let Some(ip) = self.redirects.get(&raw) {
                targets.insert(0, ip.to_string())
            } else if matches!(id, 2 | 4) && !test {
                targets.insert(0, "149.154.167.220".into())
            }
            for target in targets {
                list.push(Endpoint::Ws(host.clone(), target, path.into()));
            }
        }
        for worker in &self.workers {
            list.push(Endpoint::Ws(
                worker.clone(),
                worker.clone(),
                format!("/apiws?dst={dst}&dc={id}"),
            ));
        }
        if self.tcp {
            list.push(Endpoint::Tcp(dst));
        }
        Ok(list)
    }
    pub(crate) fn gateway(&self, dc: i16, base: &str) -> Vec<Endpoint> {
        let id = match dc.unsigned_abs() {
            203 => 2,
            n => n,
        };
        let host = format!("kws{id}.{base}");
        let mut list = vec![];
        if self.h2 && dc < 0 {
            list.push(Endpoint::H2(host.clone()))
        }
        list.push(Endpoint::Ws(host.clone(), host, "/apiws".into()));
        list
    }
    pub(crate) fn live(&self) -> bool {
        self.refresh
    }
    pub(crate) fn snapshot(&self) -> Vec<String> {
        self.cache
            .lock()
            .ok()
            .and_then(|c| c.remote.clone())
            .unwrap_or_else(|| self.gateways.clone())
    }
    async fn attempt(&self, dc: i16, endpoint: Endpoint) -> Option<(Route, String)> {
        let label = endpoint.label();
        let route = match endpoint {
            Endpoint::Ws(h, t, p) => {
                Route::Ws(Box::new(self.try_ws(dc, label.clone(), h, t, p).await?))
            }
            _ => timeout(Duration::from_secs(6), endpoint.open())
                .await
                .ok()?
                .ok()?,
        };
        Some((route, label))
    }
    pub async fn connect(&self, dc: i16) -> Result<(Route, String)> {
        let mut list = self.primary(dc)?;
        if let Some((t, s, label)) = self.cache.lock().map_err(|_| "Пул")?.idle.remove(&dc) {
            if t.elapsed() < Duration::from_secs(15) {
                return Ok((Route::Ws(Box::new(s)), label));
            }
        }
        // Прямой TCP всегда последний и только с явным разрешением.
        let tcp = if self.tcp { list.pop() } else { None };
        for endpoint in list {
            if let Some(v) = self.attempt(dc, endpoint).await {
                return Ok(v);
            }
        }
        if dc.unsigned_abs() <= 10000 {
            let mut candidates = self.candidates();
            if !candidates.is_empty() {
                let mut cache = self.cache.lock().map_err(|_| "Пул")?;
                let n = cache.rotation % candidates.len();
                candidates.rotate_left(n);
                cache.rotation = cache.rotation.wrapping_add(1);
                if let Some(first) = cache.preferred.get(&dc) {
                    candidates.sort_by_key(|s| s != first)
                }
            }
            for base in candidates {
                for endpoint in self.gateway(dc, &base) {
                    if let Some(v) = self.attempt(dc, endpoint).await {
                        self.cache
                            .lock()
                            .map_err(|_| "Пул")?
                            .preferred
                            .insert(dc, base);
                        return Ok(v);
                    }
                }
            }
        }
        if let Some(tcp) = tcp {
            return Ok((
                timeout(Duration::from_secs(8), tcp.open()).await??,
                tcp.label(),
            ));
        }
        Err("Маршруты Telegram недоступны".into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checked_domains() {
        assert!(bundled().len() >= 3);
        assert!(bundled().iter().all(|s| domains(s).is_ok()));
        assert_eq!(domains("Example.org,example.org").unwrap(), ["example.org"]);
        for s in ["https://a.b", "a.b:80", "a.b/c", "127.0.0.1", "a@b.c"] {
            assert!(domains(s).is_err())
        }
    }
}
