//! Локальная настройка PIM. Экспорт профиля не переносит доступ к базам и каталогам машины.
use super::*;
use mcp_1c_rust::{Connection, Dump, Server};
use serde_json::{Value, json};

// Сеанс EPF существует только до отключения обработки или завершения PIM.
static EPF: Mutex<Option<mcp_1c_rust::epf::Bridge>> = Mutex::new(None);
#[tauri::command]
pub fn mcp_epf(start: bool) -> Result<Value> {
    let mut slot = EPF.lock().map_err(|_| "Ошибка EPF")?;
    if let Some(old) = slot.take() {
        old.close()
    }
    if !start {
        return Ok(Value::Null);
    }
    let (bridge, port, code) = mcp_1c_rust::epf::Bridge::start(0)?;
    *slot = Some(bridge);
    Ok(json!({"port":port,"code":code}))
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    id: Uuid,
    name: String,
    url: String,
    user: String,
    dump: String,
    epf: bool,
    reference: bool,
    secret: bool,
    timeout: u64,
    max_mib: usize,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            id: Uuid::nil(),
            name: String::new(),
            url: String::new(),
            user: String::new(),
            dump: String::new(),
            epf: false,
            reference: false,
            secret: false,
            timeout: 30,
            max_mib: 16,
        }
    }
}
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    revision: Uuid,
    active: Uuid,
    bases: Vec<Settings>,
    allowed: Vec<String>,
}
#[derive(Clone, Copy, Deserialize)]
pub struct Selection {
    revision: Uuid,
    id: Uuid,
}
impl Config {
    fn path(p: &Profile) -> PathBuf {
        p.path.with_file_name(format!(
            "{}-mcp.json",
            p.path.file_name().unwrap().to_string_lossy()
        ))
    }
    fn load(p: &Profile) -> Result<Self> {
        let path = Self::path(p);
        if !path.try_exists().map_err(io)? {
            return Ok(Self::default());
        }
        Self::decode(&fs::read(path).map_err(io)?).map_err(|_| "Ошибка чтения настроек MCP".into())
    }
    fn decode(bytes: &[u8]) -> serde_json::Result<Self> {
        let mut data: Value = serde_json::from_slice(bytes)?;
        if data.get("bases").is_some() {
            return serde_json::from_value(data);
        }
        // Для старого формата сохраняем UUID, иначе потеряется связанный ключ Windows.
        let allowed = serde_json::from_value(
            data.as_object_mut()
                .and_then(|v| v.remove("allowed"))
                .unwrap_or(Value::Null),
        )?;
        let mut old: Settings = serde_json::from_value(data)?;
        old.name = if old.reference {
            "Справка BSL"
        } else if old.epf {
            "Открытая база"
        } else {
            "Основная база"
        }
        .into();
        Ok(Self {
            active: old.id,
            revision: old.id,
            bases: vec![old],
            allowed,
        })
    }
    fn index(&self, choice: Selection) -> Result<usize> {
        if choice.revision != self.revision {
            return Err("Подключения изменились. Откройте настройки заново".into());
        }
        self.bases
            .iter()
            .position(|b| b.id == choice.id)
            .ok_or("База не найдена".into())
    }
    fn old(&self, revision: Uuid, id: Uuid) -> Result<Settings> {
        if revision != self.revision {
            return Err("Подключения изменились. Откройте настройки заново".into());
        }
        if id.is_nil() {
            return Ok(Settings::default());
        }
        Ok(self.bases[self.index(Selection { revision, id })?].clone())
    }
    fn put(&mut self, old: Uuid, s: Settings, mut allowed: Vec<String>) -> Result<()> {
        if s.name.trim().is_empty()
            || self
                .bases
                .iter()
                .any(|b| b.id != old && b.name.to_lowercase() == s.name.trim().to_lowercase())
        {
            return Err("Введите уникальное название базы".into());
        }
        if s.epf && self.bases.iter().any(|b| b.id != old && b.epf) {
            return Err("Уже есть подключение к открытой базе".into());
        }
        let catalog = Server::catalog(true, true);
        allowed.retain(|n| catalog.iter().any(|t| t["name"] == *n));
        self.allowed = allowed;
        self.active = s.id;
        if let Some(item) = self.bases.iter_mut().find(|b| b.id == old) {
            *item = s
        } else {
            self.bases.push(s)
        }
        self.revision = Uuid::new_v4();
        Ok(())
    }
    fn write(&self, p: &Profile) -> Result<()> {
        replace(
            &Self::path(p),
            &serde_json::to_vec_pretty(self).map_err(|_| "Ошибка данных MCP")?,
        )
    }
}
impl Settings {
    #[cfg(windows)]
    fn vault(&self) -> Result<keyring::Entry> {
        use sha2::{Digest, Sha256};
        let hash = Sha256::digest(serde_json::to_vec(&(self.id, &self.url, &self.user)).unwrap());
        keyring::Entry::new(
            "PIM Desktop MCP",
            &hash.iter().map(|b| format!("{b:02x}")).collect::<String>(),
        )
        .map_err(|_| "Хранилище недоступно".into())
    }
    fn password(&self) -> Result<String> {
        if !self.secret {
            return Ok(String::new());
        }
        #[cfg(windows)]
        return self
            .vault()?
            .get_password()
            .map_err(|_| "Введите пароль заново".into());
        #[cfg(not(windows))]
        Err("Нет защищённого хранилища".into())
    }
    fn server(&self, password: String) -> Result<Server> {
        let mut server = Server::default();
        if self.reference {
            return Ok(server);
        }
        if self.epf {
            let bridge = EPF
                .lock()
                .map_err(|_| "Ошибка EPF")?
                .clone()
                .filter(|b| b.paired())
                .ok_or("Сначала подключите MCPConnector.epf по порту и коду")?;
            server.online = Some(Connection::local(bridge)?);
            return Ok(server);
        }
        // Оба источника доступны одной модели. Независимо проверяем, что их можно открыть.
        if !self.dump.is_empty() {
            if !Path::new(&self.dump).is_absolute() {
                return Err("Укажите абсолютный путь к выгрузке".into());
            }
            server.dump = Some(Dump::open(Path::new(&self.dump))?);
        }
        if !self.url.is_empty() {
            if !password.is_empty() && self.user.is_empty() {
                return Err("Введите пользователя".into());
            }
            server.online = Some(Connection::with_limits(
                &self.url,
                self.user.clone(),
                password,
                self.timeout,
                self.max_mib,
            )?);
        }
        if server.online.is_none() && server.dump.is_none() {
            return Err("Укажите HTTP-сервис или XML-выгрузку".into());
        }
        Ok(server)
    }
    fn prepare(&self, old: &Self, password: Option<String>) -> Result<String> {
        if self.id != old.id {
            return Err("Подключение изменилось".into());
        }
        if self.epf || self.reference || self.url.is_empty() {
            return Ok(String::new());
        }
        if let Some(p) = password {
            return Ok(p);
        }
        // Добавление XML не меняет адрес сервиса и не требует повторного ввода пароля.
        if old.url == self.url && old.user == self.user {
            old.password()
        } else {
            Ok(String::new())
        }
    }
    fn forget(&self) -> Result<()> {
        #[cfg(windows)]
        if self.secret {
            match self.vault()?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => (),
                Err(_) => {
                    return Err(
                        "Проверьте удаление старого пароля в диспетчере учётных данных Windows"
                            .into(),
                    );
                }
            }
        }
        Ok(())
    }
}
#[tauri::command]
pub fn mcp_settings(store: State<Store>) -> Result<Value> {
    using(store, |p| {
        Ok(
            json!({"license":mcp_1c_rust::LICENSE,"settings":Config::load(p)?,"both":Server::catalog(true,true),"http":Server::catalog(true,false),"offline":Server::catalog(false,true),"reference":Server::catalog(false,false)}),
        )
    })
}
#[tauri::command]
pub async fn mcp_check(
    store: State<'_, Store>,
    revision: Uuid,
    settings: Settings,
    password: Option<String>,
) -> Result<String> {
    let pass = using(store, |p| {
        settings.prepare(&Config::load(p)?.old(revision, settings.id)?, password)
    })?;
    let server = settings.server(pass)?;
    if settings.reference {
        return Ok("Локальная справка BSL и шаблоны форм доступны".into());
    }
    let mut parts = vec![];
    if server.dump.is_some() {
        parts.push("XML открыт".to_owned())
    }
    if server.online.is_some() {
        let info = server.call("get_configuration_info", json!({})).await?;
        parts.push(format!(
            "{} · {}",
            if settings.epf { "EPF" } else { "HTTP" },
            info["name"].as_str().ok_or("Нет имени конфигурации")?
        ))
    }
    Ok(parts.join(" · "))
}
#[tauri::command]
pub fn mcp_save(
    store: State<Store>,
    revision: Uuid,
    mut settings: Settings,
    password: Option<String>,
    allowed: Vec<String>,
) -> Result<()> {
    using(store, |p| {
        let mut config = Config::load(p)?;
        let old = config.old(revision, settings.id)?;
        let pass = settings.prepare(&old, password)?;
        settings.server(pass.clone())?;
        settings.name = settings.name.trim().into();
        settings.id = Uuid::new_v4();
        settings.secret = !pass.is_empty();
        config.put(old.id, settings.clone(), allowed)?;
        // Новое имя ключа позволяет сохранить старую запись при сбое замены JSON.
        if settings.secret {
            #[cfg(windows)]
            settings
                .vault()?
                .set_password(&pass)
                .map_err(|_| "Не удалось сохранить пароль")?;
            #[cfg(not(windows))]
            return Err("Нет защищённого хранилища".into());
        }
        if let Err(e) = config.write(p) {
            settings.forget()?;
            return Err(e);
        }
        if old.epf && !settings.epf {
            mcp_epf(false)?;
        }
        old.forget()
    })
}
#[tauri::command]
pub fn mcp_remove(store: State<Store>, choice: Selection) -> Result<()> {
    using(store, |p| {
        let mut config = Config::load(p)?;
        let old = config.bases.remove(config.index(choice)?);
        if config.active == old.id {
            config.active = config.bases.first().map(|b| b.id).unwrap_or_default()
        }
        if config.bases.is_empty() {
            config.allowed.clear()
        }
        config.revision = Uuid::new_v4();
        config.write(p)?;
        if old.epf {
            mcp_epf(false)?;
        }
        old.forget()
    })
}
pub(super) struct Bridge {
    pub(super) server: Server,
    pub(super) allowed: Vec<String>,
}
pub(super) fn connect(store: State<Store>, choice: Selection) -> Result<Bridge> {
    let config = using(store, |p| Config::load(p))?;
    let s = &config.bases[config.index(choice)?];
    if config.allowed.is_empty() {
        return Err("Проверьте общий список инструментов MCP".into());
    }
    Ok(Bridge {
        server: s.server(s.password()?)?,
        allowed: config.allowed,
    })
}
impl Bridge {
    pub fn tools(&self) -> Vec<Value> {
        self.server
            .tools()
            .into_iter()
            .filter(|t| self.allowed.iter().any(|n| t["name"] == *n))
            .map(|t| {
                let name = format!("onec_{}", t["name"].as_str().unwrap());
                json!({"name":name,"description":t["description"],"parameters":t["inputSchema"]})
            })
            .collect()
    }
    pub async fn call(&self, name: &str, args: Value) -> Result<Value> {
        if !self.allowed.iter().any(|n| n == name) {
            return Err("Инструмент 1С запрещён".into());
        }
        let result = self.server.call(name, args).await?;
        if result.to_string().len() > 64000 {
            return Err("Ответ 1С больше 64 КБ. Уточните отбор".into());
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrate_and_switch_bases() {
        let id = Uuid::new_v4();
        let old = json!({"id":id,"secret":true,"url":"https://example.org/demo","user":"reader","allowed":["bsl_syntax_help"]});
        let mut cfg = Config::decode(&serde_json::to_vec(&old).unwrap()).unwrap();
        let choice = Selection {
            revision: cfg.revision,
            id,
        };
        assert_eq!(cfg.active, id);
        assert_eq!(cfg.bases[0].timeout, 30);
        let new = Settings {
            id: Uuid::new_v4(),
            name: "Архив".into(),
            reference: true,
            ..Default::default()
        };
        cfg.put(Uuid::nil(), new.clone(), cfg.allowed.clone())
            .unwrap();
        assert!(cfg.index(choice).is_err());
        assert!(cfg.put(Uuid::nil(), new.clone(), vec![]).is_err());
        let saved = serde_json::to_vec(&cfg).unwrap();
        let restored = Config::decode(&saved).unwrap();
        assert_eq!(restored.active, new.id);
        assert_eq!(restored.allowed, ["bsl_syntax_help"]);
        let first = restored.old(restored.revision, id).unwrap();
        assert!(first.secret);
        assert_eq!(first.user, "reader");
        assert_eq!(first.url, "https://example.org/demo");
        assert!(Config::decode(b"null").is_err());
    }
    #[test]
    fn connection_change_never_reuses_password() {
        let old = Settings {
            id: Uuid::new_v4(),
            secret: true,
            url: "https://example.org/a".into(),
            ..Default::default()
        };
        let mut new = Settings {
            id: old.id,
            url: "https://example.org/b".into(),
            ..Default::default()
        };
        assert_eq!(new.prepare(&old, None).unwrap(), "");
        // Даже на том же сервере не отправляем пароль от HTTPS по HTTP автоматически.
        new.url = "http://example.org/a".into();
        assert_eq!(new.prepare(&old, None).unwrap(), "");
        assert!(new.server(String::new()).is_ok());
        new.id = Uuid::new_v4();
        assert!(new.prepare(&old, Some("demo".into())).is_err());
    }
    #[test]
    fn only_allowed_tools_are_visible_and_callable() {
        let b = Bridge {
            server: Server::default(),
            allowed: vec!["form_patterns".into()],
        };
        assert_eq!(b.tools().len(), 1);
        assert_eq!(b.tools()[0]["name"], "onec_form_patterns");
        tauri::async_runtime::block_on(async {
            assert!(b.call("form_patterns", json!({})).await.is_ok());
            assert!(
                b.call("bsl_syntax_help", json!({"query":"StrLen"}))
                    .await
                    .is_err()
            );
        });
    }
}
