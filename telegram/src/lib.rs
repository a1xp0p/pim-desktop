mod diagnostics;
pub use diagnostics::diagnose;
mod fake_tls;
mod http2;
mod routes;
pub use proxy::start as start_proxy;
pub use routes::Routes;
mod files;
mod proxy;
pub use proxy::mtproxy;
mod session;
use base64::{engine::general_purpose::STANDARD, Engine};
use grammers_client::{
    client::{LoginToken, PasswordToken, SignInError},
    peer::Peer,
    Client,
};
use grammers_mtsender::{ConnectionParams, SenderPool};
use grammers_session::{types::PeerRef, Session, SessionData};
use serde_json::{json, Value};
use session::Routed;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
};
use tokio::{
    sync::Mutex,
    task::JoinSet,
    time::{timeout, Duration},
};
type Result<T> = std::result::Result<T, String>;
const PHONE: &str = "authorizationStateWaitPhoneNumber";
const CODE: &str = "authorizationStateWaitCode";
const PASSWORD: &str = "authorizationStateWaitPassword";
const READY: &str = "authorizationStateReady";
const NET: &str =
    "Telegram не ответил или отклонил запрос. Проверьте подключение и настройки прокси.";
const KEY: &str = "Не удалось прочитать сессию Telegram";
fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
struct Account {
    _monitor: diagnostics::Monitor,
    client: Client,
    session: Arc<Routed>,
    _tasks: JoinSet<()>,
    code: Option<LoginToken>,
    password: Option<PasswordToken>,
    owner: String,
    read: HashMap<String, i32>,
    peers: HashMap<String, PeerRef>,
}
static ACCOUNTS: LazyLock<Mutex<HashMap<String, Account>>> = LazyLock::new(Default::default);
// Защищаем весь цикл чтение → запрос → запись, включая хранилище платформы.
pub static VAULT: Mutex<()> = Mutex::const_new(());
impl Account {
    async fn open(id: &str, cfg: &Value) -> Result<Self> {
        let api = cfg["api"]
            .as_i64()
            .and_then(|i| i32::try_from(i).ok())
            .filter(|i| *i > 0)
            .ok_or("Введите api_id и api_hash с my.telegram.org")?;
        let mut data = SessionData::default();
        if let Some(dc) = cfg["dc"].as_i64() {
            data.home_dc = dc as i32;
            data.dc_options.get_mut(&data.home_dc).ok_or(KEY)?.auth_key = Some(
                STANDARD
                    .decode(field(cfg, "key"))
                    .map_err(|_| KEY)?
                    .try_into()
                    .map_err(|_| KEY)?,
            );
        }
        let mut tasks = JoinSet::new();
        let mut routes = HashMap::new();
        let mut params = ConnectionParams {
            device_model: "PIM".into(),
            ..Default::default()
        };
        let active = diagnostics::Active::default();
        let mut current = None;
        if cfg["proxy"] != false {
            let mut pool = Routes::new(
                field(cfg, "workers"),
                field(cfg, "gateways"),
                cfg["h2"] != false,
                cfg["tcp"] == true,
                cfg["warm"] == true,
            )
            .map_err(|e| e.to_string())?;
            pool.active = active.clone();
            current = Some(pool.clone());
            for id in 1..=5 {
                routes.insert(
                    id,
                    proxy::listen(
                        if id == data.home_dc {
                            id as i16
                        } else {
                            -(id as i16)
                        },
                        &mut tasks,
                        pool.clone(),
                    )
                    .await
                    .map_err(|_| "Не удалось запустить TG WS Proxy")?,
                );
            }
            params.transport =
                Box::new(|| Box::new(grammers_mtproto::transport::Intermediate::new()));
        } else {
            let state = active.clone();
            params.transport = Box::new(move || Box::new(diagnostics::Direct::new(state.clone())));
        }
        let session = Arc::new(Routed(data.into(), routes));
        let SenderPool { runner, handle, .. } =
            SenderPool::with_configuration(session.clone(), api, params);
        tasks.spawn(async move {
            runner.run().await;
        });
        Ok(Self {
            _monitor: diagnostics::Monitor::register(id, &session, active, current),
            client: Client::new(handle),
            session,
            _tasks: tasks,
            code: None,
            password: None,
            owner: String::new(),
            read: HashMap::new(),
            peers: HashMap::new(),
        })
    }
    // Получаем только каталог. Чтение истории требует отдельного запроса для выбранного peer.
    async fn dialogs(&mut self) -> Result<Value> {
        let mut it = self.client.iter_dialogs();
        let mut rows = vec![];
        let mut peers = HashMap::new();
        while let Some(d) = it.next().await.map_err(|_| NET)? {
            let p = d.peer();
            let Some(reference) = p.to_ref().await.map_err(|_| NET)? else {
                continue;
            };
            let id = p.id().to_string();
            let kind = match p {
                Peer::User(_) => "Личные",
                Peer::Channel(_) => "Новости",
                _ => "Группы",
            };
            let (unread, read, top) = match &d.raw {
                grammers_client::tl::enums::Dialog::Dialog(x) => {
                    (x.unread_count, x.read_inbox_max_id, x.top_message)
                }
                _ => (0, 0, 0),
            };
            self.read.insert(id.clone(), read);
            rows.push(json!({"peer":id,"name":p.name().unwrap_or(&id),"kind":kind,"unread":unread,"read":read,"top":top,"incoming":d.last_message.as_ref().is_some_and(|m|!m.outgoing())}));
            peers.insert(id, reference);
        }
        self.peers = peers;
        Ok(json!({"dialogs":rows}))
    }
    async fn run(&mut self, r: &Value, cfg: &mut Value) -> Result<Value> {
        let op = field(r, "op");
        let value = field(r, "value");
        if op == "forget" {
            if self.client.is_authorized().await.map_err(|_| NET)? {
                self.client.sign_out().await.map_err(|_| NET)?;
            }
            *cfg = Value::Null;
            return Ok(Value::Null);
        }
        if self.owner.is_empty() {
            if op == "auth" {
                let result = if let Some(token) = self.password.take() {
                    self.client.check_password(token, value).await
                } else if let Some(token) = &self.code {
                    self.client.sign_in(token, value.trim()).await
                } else {
                    if !value.starts_with('+') {
                        return Ok(json!({"stage":PHONE}));
                    }
                    let token = self
                        .client
                        .request_login_code(value.trim(), field(cfg, "hash"))
                        .await
                        .map_err(|_| {
                            "Не удалось запросить код. Проверьте телефон, api_id, api_hash и сеть."
                        })?;
                    self.code = Some(token);
                    return Ok(json!({"stage":CODE}));
                };
                match result {
                    Ok(_) => self.code = None,
                    Err(SignInError::PasswordRequired(t)) => {
                        self.code = None;
                        self.password = Some(t);
                        return Ok(json!({"stage":PASSWORD}));
                    }
                    Err(SignInError::InvalidPassword(t)) => {
                        self.password = Some(t);
                        return Err("Неверный пароль".into());
                    }
                    Err(SignInError::InvalidCode) => return Err("Неверный код".into()),
                    Err(_) => {
                        self.code = None;
                        return Err("Вход не выполнен. Запросите новый код.".into());
                    }
                }
            } else if self.password.is_some() {
                return Ok(json!({"stage":PASSWORD}));
            } else if self.code.is_some() {
                return Ok(json!({"stage":CODE}));
            } else if cfg["key"].is_null() || !self.client.is_authorized().await.map_err(|_| NET)? {
                return Ok(json!({"stage":PHONE}));
            }
            self.owner = self
                .client
                .get_me()
                .await
                .map_err(|_| NET)?
                .id()
                .to_string();
        }
        for expected in [field(cfg, "owner"), field(r, "owner")] {
            if !expected.is_empty() && self.owner != expected {
                return Err("Аккаунт Telegram изменился. Создайте новый канал.".into());
            }
        }
        if op == "check" || op == "auth" {
            let dc = self.session.home_dc_id().map_err(|_| KEY)?;
            let key = self
                .session
                .dc_option(dc)
                .map_err(|_| KEY)?
                .and_then(|d| d.auth_key)
                .ok_or(KEY)?;
            cfg["dc"] = json!(dc);
            cfg["key"] = json!(STANDARD.encode(key));
            cfg["owner"] = json!(self.owner);
            return Ok(json!({"stage":READY,"owner":self.owner,"proxy":cfg["proxy"]}));
        }
        if op == "dialogs" {
            return self.dialogs().await;
        }
        let id = field(r, "peer");
        if !self.peers.contains_key(id) {
            self.dialogs().await?;
        }
        let peer = *self
            .peers
            .get(id)
            .ok_or("Выберите доступный чат Telegram")?;
        match op {
            "poll" => {
                // Первый просмотр ограничен последними сообщениями. При повторном
                // опросе дочитываем до сохранённой границы, включая периоды простоя.
                let offset = r["offset"].as_i64().unwrap_or(0);
                let mut it =
                    self.client
                        .iter_messages(peer)
                        .limit(if offset > 0 { 5001 } else { 50 });
                let mut rows = vec![];
                while let Some(m) = it.next().await.map_err(|_| NET)? {
                    if i64::from(m.id()) <= offset {
                        break;
                    }
                    if rows.len() == 5000 {
                        return Err(
                            "Более 5000 новых сообщений. Граница чтения оставлена без изменений."
                                .into(),
                        );
                    }
                    let body = if m.text().is_empty() {
                        "[Вложение или событие Telegram]"
                    } else {
                        m.text()
                    };
                    rows.push(json!({"peer":id,"remote":m.id().to_string(),"body":body,"incoming":!m.outgoing(),"unread":!m.outgoing()&&m.id()>self.read.get(id).copied().unwrap_or_default(),"file":files::info(m.media().as_ref()),"at":m.date().as_second()}))
                }
                rows.reverse();
                Ok(json!({"rows":rows}))
            }
            "send" => self.send(peer, r).await,
            "download" | "read" => {
                let result = self.message_action(peer, r).await?;
                if op == "read" {
                    if let Ok(last) = field(r, "remote").parse::<i32>() {
                        let read = self.read.entry(id.to_owned()).or_default();
                        *read = (*read).max(last);
                    }
                }
                Ok(result)
            }
            _ => Err("Неизвестная команда Telegram".into()),
        }
    }
}

// cfg передаётся только между Rust и системным хранилищем. Код, телефон
// и пароль второго фактора никогда не включаем в сохраняемую запись.
pub async fn request(id: &str, r: &Value, cfg: &mut Value) -> Result<Value> {
    let mut accounts = ACCOUNTS.lock().await;
    let op = field(r, "op");
    if op == "forget" && cfg["key"].is_null() {
        accounts.remove(id);
        *cfg = Value::Null;
        return Ok(Value::Null);
    }
    if op == "check" {
        let api = field(r, "apiId").trim();
        let hash = field(r, "apiHash").trim();
        if !api.is_empty() || !hash.is_empty() {
            let n = api
                .parse::<i32>()
                .ok()
                .filter(|x| *x > 0)
                .ok_or("Укажите api_id")?;
            if hash.len() != 32 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("Проверьте api_hash".into());
            }
            cfg["api"] = json!(n);
            cfg["hash"] = json!(hash);
            accounts.remove(id);
        }
        for k in ["workers", "gateways", "tcp", "warm", "h2"] {
            if !r[k].is_null() && r[k] != cfg[k] {
                if matches!(k, "workers" | "gateways")
                    && !(k == "gateways"
                        && matches!(field(r, k).trim(), "@flowseal" | "@flowseal-live"))
                {
                    routes::domains(field(r, k)).map_err(|e| e.to_string())?;
                }
                cfg[k] = r[k].clone();
                accounts.remove(id);
            }
        }
        if let Some(enabled) = r["proxy"].as_bool() {
            if cfg["proxy"] != enabled {
                cfg["proxy"] = json!(enabled);
                accounts.remove(id);
            }
        }
    }
    if !accounts.contains_key(id) {
        accounts.insert(id.into(), Account::open(id, cfg).await?);
    }
    let result = timeout(
        Duration::from_secs(if matches!(op, "download" | "send") {
            240
        } else {
            45
        }),
        accounts.get_mut(id).unwrap().run(r, cfg),
    )
    .await;
    if op == "forget" || result.is_err() || matches!(result, Ok(Err(_))) && op == "check" {
        accounts.remove(id);
    }
    result.map_err(|_| "Истекло время ожидания Telegram. Перед повтором проверьте историю чата.")?
}
// Службе достаточно счётчика и идентификаторов последних входящих.
// Не передаём имена, адреса серверов, ключи и текст сообщений.
pub fn notification_summary(cfg: &Value, reply: &Value) -> Option<String> {
    let selected = cfg["receive"].as_array()?;
    let mut count = 0i64;
    let mut stamp = Vec::new();
    for chat in reply["dialogs"].as_array()? {
        if !selected.contains(&chat["peer"]) {
            continue;
        }
        let n = chat["unread"].as_i64().unwrap_or_default().max(0);
        count += n;
        if n > 0 && chat["incoming"] == true {
            stamp.push(format!("{}-{}", chat["peer"], chat["top"]))
        }
    }
    stamp.sort();
    Some(json!({"count":count,"stamp":stamp.join(",")}).to_string())
}

#[cfg(test)]
mod notification_tests {
    use super::*;
    #[test]
    fn selected_only() {
        let reply = json!({"dialogs":[
            {"peer":"1","name":"private","unread":2,"incoming":true,"top":44},
            {"peer":"-2","unread":8,"incoming":true,"top":1},
            {"peer":"3","unread":1,"incoming":false,"top":2}
        ]});
        let cfg = json!({"receive":["1","3"]});
        let raw = notification_summary(&cfg, &reply).unwrap();
        assert!(!raw.contains("private"));
        let summary: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(summary["count"], 3);
        assert_eq!(summary["stamp"], "\"1\"-44");
        let blank = notification_summary(&json!({"receive":[]}), &reply).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&blank).unwrap()["count"], 0);
        assert!(notification_summary(&cfg, &Value::Null).is_none());
    }
}
