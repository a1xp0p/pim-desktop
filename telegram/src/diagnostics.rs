//! Рабочие соединения и независимая проверка одного выбранного транспорта.
use crate::{
    field,
    proxy::{self, Result},
    routes::{Endpoint, Routes},
    Routed,
};
use grammers_mtproto::{
    transport::{Error, Full, Transport, UnpackedOffset},
    DequeBuffer,
};
use grammers_session::{Session, SessionData};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

// Ссылки принадлежат именно живым соединениям. Два одновременных
// подключения одного DC не снимают индикацию друг друга при закрытии.
#[derive(Clone, Default)]
pub(crate) struct Active(Arc<Mutex<Vec<Arc<String>>>>);
pub(crate) struct Guard(Active, Arc<String>);
impl Active {
    pub fn enter(&self, dc: i16, label: String) -> Guard {
        let text = Arc::new(if dc == 0 {
            label
        } else {
            let mode = if dc < 0 {
                "медиа"
            } else {
                "сообщения"
            };
            format!("DC{} · {mode} · {label}", dc.unsigned_abs())
        });
        self.0.lock().unwrap().push(text.clone());
        Guard(self.clone(), text)
    }
    fn labels(&self) -> Vec<String> {
        let mut v: Vec<_> = self
            .0
            .lock()
            .unwrap()
            .iter()
            .map(|s| s.to_string())
            .collect();
        v.sort();
        v.dedup();
        v
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        let Guard(active, label) = self;
        active.0.lock().unwrap().retain(|v| !Arc::ptr_eq(v, label))
    }
}

// При отключённом прокси сохраняем штатный Full и отмечаем соединение
// только после получения корректного кадра от сервера.
pub(crate) struct Direct(Full, Active, Option<Guard>);
impl Direct {
    pub fn new(active: Active) -> Self {
        Self(Full::new(), active, None)
    }
}
impl Transport for Direct {
    fn pack(&mut self, b: &mut DequeBuffer<u8>) {
        self.0.pack(b)
    }
    fn unpack(&mut self, b: &mut [u8]) -> std::result::Result<UnpackedOffset, Error> {
        let v = self.0.unpack(b)?;
        self.2
            .get_or_insert_with(|| self.1.enter(0, Endpoint::Direct.label()));
        Ok(v)
    }
}

// Контрольный req_pq_multi не использует API-ключи, телефон и данные сессии.
async fn probe(endpoint: &Endpoint, dc: i16) -> Result<()> {
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| "Нет случайных данных")?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?;
    let id = ((now.as_secs() << 32) | u64::from(now.subsec_nanos())) & !3;
    let mut body = vec![0; 8];
    body.extend(id.to_le_bytes());
    body.extend(20u32.to_le_bytes());
    body.extend(0xbe7e8ef1u32.to_le_bytes());
    body.extend(nonce);
    let reply = if matches!(endpoint, Endpoint::Direct) {
        let addr = SessionData::default()
            .dc_options
            .get(&i32::from(dc.abs()))
            .ok_or("DC")?
            .ipv4;
        let mut tcp = TcpStream::connect(addr).await?;
        let mut full = Full::new();
        let mut frame = DequeBuffer::with_capacity(64, 8);
        frame.extend_back(&body);
        full.pack(&mut frame);
        tcp.write_all(frame.as_ref()).await?;
        let n = tcp.read_u32_le().await?;
        if !(12..=4096).contains(&n) {
            return Err("Размер".into());
        }
        let mut buf = vec![0; n as usize];
        buf[..4].copy_from_slice(&n.to_le_bytes());
        tcp.read_exact(&mut buf[4..]).await?;
        let range = full.unpack(&mut buf)?.data_range;
        buf[range].to_vec()
    } else {
        // Та же передача, что у клиента, но без перебора, пула и учёта в индикаторе.
        let route = endpoint.open().await?;
        let (mut client, server) = tokio::io::duplex(8192);
        let exchange = async {
            client.write_u32_le(40).await?;
            client.write_all(&body).await?;
            let n = client.read_u32_le().await?;
            if !(44..=4096).contains(&n) {
                return Result::<Vec<u8>>::Err("Размер".into());
            }
            let mut buf = vec![0; n as usize];
            client.read_exact(&mut buf).await?;
            Ok(buf)
        };
        tokio::select! {
            r=exchange=>r?,
            r=proxy::relay(server,dc,0xee,None,None,route)=>{r?;return Err("Закрыто".into())}
        }
    };
    validate(&reply, &nonce)
}
fn validate(reply: &[u8], nonce: &[u8; 16]) -> Result<()> {
    if reply.len() < 56
        || reply[..8] != [0; 8]
        || reply[16..20] != ((reply.len() - 20) as u32).to_le_bytes()
        || reply[20..24] != 0x05162463u32.to_le_bytes()
        || reply[24..40] != *nonce
    {
        return Err("Ответ MTProto".into());
    }
    Ok(())
}

// Сетевые запросы и передача файлов удерживают блокировку аккаунтов.
// Индикатор читает отдельный реестр и не продлевает жизнь сессии.
use std::{
    collections::HashMap,
    sync::{LazyLock, Weak},
};
struct State {
    session: Weak<Routed>,
    active: Active,
    pool: Option<Routes>,
}
static STATES: LazyLock<Mutex<HashMap<String, State>>> = LazyLock::new(Default::default);
pub(crate) struct Monitor(String);
impl Monitor {
    pub fn register(id: &str, session: &Arc<Routed>, active: Active, pool: Option<Routes>) -> Self {
        STATES.lock().unwrap().insert(
            id.into(),
            State {
                session: Arc::downgrade(session),
                active,
                pool,
            },
        );
        Self(id.into())
    }
}
impl Drop for Monitor {
    fn drop(&mut self) {
        STATES.lock().unwrap().remove(&self.0);
    }
}
pub async fn diagnose(id: &str, r: &Value) -> crate::Result<Value> {
    let op = field(r, "op");
    let (home, current) = {
        let accounts = STATES.lock().unwrap();
        let account = accounts.get(id);
        let home = account
            .and_then(|a| a.session.upgrade()?.home_dc_id().ok())
            .unwrap_or(2);
        if op == "routeStatus" {
            return Ok(
                json!({"active":account.map(|a|a.active.labels()).unwrap_or_default(),"dc":home}),
            );
        }
        (home, account.and_then(|a| a.pool.clone()))
    };
    let dc = r["dc"].as_i64().unwrap_or(home.into());
    if !(1..=5).contains(&dc) {
        return Err("Выберите DC 1–5".into());
    }
    let dc = if r["media"] == true {
        -(dc as i16)
    } else {
        dc as i16
    };
    let mut choices = vec![];
    if r["proxy"] == false {
        choices.push(Endpoint::Direct)
    } else {
        let gateways = field(r, "gateways");
        let routes = Routes::new(
            field(r, "workers"),
            gateways,
            r["h2"] != false,
            r["tcp"] == true,
            false,
        )
        .map_err(|e| e.to_string())?;
        choices = routes.primary(dc).map_err(|_| "DC")?;
        let tcp = if routes.tcp { choices.pop() } else { None };
        let bases = if gateways.trim() == "@flowseal-live" {
            current
                .filter(|p| p.live())
                .unwrap_or(routes.clone())
                .snapshot()
        } else {
            routes.gateways.clone()
        };
        for base in bases {
            choices.extend(routes.gateway(dc, &base))
        }
        choices.extend(tcp);
    }
    if op == "routeList" {
        return Ok(
            json!({"routes":choices.iter().map(Endpoint::label).collect::<Vec<_>>(),"dc":dc.abs()}),
        );
    }
    if op != "routeTest" {
        return Err("Неизвестная проверка".into());
    }
    let endpoint = choices
        .iter()
        .find(|e| e.label() == field(r, "route"))
        .ok_or("Обновите список маршрутов")?;
    let start = Instant::now();
    let result = timeout(Duration::from_secs(12), probe(endpoint, dc)).await;
    let error = match result {
        Ok(Ok(())) => "",
        Err(_) => "Время ожидания истекло",
        Ok(Err(e)) if e.is::<std::io::Error>() => "Ошибка сети или соединение закрыто",
        Ok(Err(e)) if e.is::<tokio_tungstenite::tungstenite::Error>() => "Ошибка WebSocket или TLS",
        Ok(Err(e)) if e.is::<h2::Error>() => "Ошибка HTTP/2",
        Ok(Err(_)) => "Нет корректного ответа Telegram",
    };
    Ok(json!({"ms":start.elapsed().as_millis(),"error":error}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn concurrent_routes() {
        let a = Active::default();
        let one = a.enter(2, "A".into());
        let two = a.enter(2, "A".into());
        let other = a.enter(-4, "B".into());
        drop(one);
        assert_eq!(a.labels(), ["DC2 · сообщения · A", "DC4 · медиа · B"]);
        drop((two, other));
        assert!(a.labels().is_empty())
    }
    #[tokio::test]
    async fn direct_only() {
        let r =
            json!({"op":"routeList","dc":4,"proxy":false,"gateways":"g.test","workers":"w.test"});
        assert_eq!(
            diagnose("", &r).await.unwrap()["routes"],
            json!([Endpoint::Direct.label()])
        );
    }
    #[test]
    fn wrong_nonce() {
        let mut reply = [0; 64];
        reply[16..20].copy_from_slice(&44u32.to_le_bytes());
        reply[20..24].copy_from_slice(&0x05162463u32.to_le_bytes());
        assert!(validate(&reply, &[1; 16]).is_err());
    }
    #[tokio::test]
    async fn selection() {
        let mut r =
            json!({"op":"routeList","dc":2,"gateways":"g.test","workers":"w.test","h2":true});
        let list = diagnose("", &r).await.unwrap();
        assert_eq!(list["routes"].as_array().unwrap().len(), 4);
        r["media"] = json!(true);
        r["tcp"] = json!(true);
        let list = diagnose("", &r).await.unwrap();
        assert_eq!(list["routes"][5], "HTTP/2 · kws2.g.test");
        assert_eq!(list["routes"][7], "TCP · 149.154.167.51");
        r["tcp"] = json!(false);
        r["op"] = json!("routeTest");
        r["route"] = list["routes"][7].clone();
        assert!(diagnose("", &r).await.is_err());
    }
    #[tokio::test]
    #[ignore]
    async fn live_probe() -> Result<()> {
        probe(&Routes::default().primary(2)?.remove(0), 2).await
    }
}
