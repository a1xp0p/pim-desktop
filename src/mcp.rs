//! Локальная настройка PIM. Экспорт профиля не переносит доступ к базам и каталогам машины.
use super::*;
#[path = "onec_stdio.rs"]
mod stdio;
use mcp_1c_rust::diagnostics::{Filter, Journal};
use mcp_1c_rust::{Connection, Dump, Server};
use serde_json::{Value, json};

// Модель не получает доступ к списку запуска, установщику и реквизитам администратора.
#[tauri::command]
pub fn mcp_installed() -> Result<Value> {
    #[cfg(windows)]
    return Ok(mcp_1c_rust::launcher::list());
    #[cfg(not(windows))]
    Err("Доступно в Windows".into())
}
#[tauri::command]
pub async fn mcp_install(request: Value) -> Result<Value> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || mcp_1c_rust::launcher::install(&request))
        .await
        .map_err(|_| "Ошибка запуска установщика")?;
    #[cfg(not(windows))]
    {
        let _ = request;
        Err("Доступно в Windows".into())
    }
}
#[tauri::command]
pub fn mcp_editor() -> Result<()> {
    #[cfg(windows)]
    {
        std::process::Command::new(std::env::current_exe().map_err(|_| "Нет пути PIM")?)
            .args(["--mcp-1c", "-gui"])
            .spawn()
            .map_err(|_| "Не удалось открыть редактор")?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("Доступно в Windows".into())
}
// Проверяем весь список до единственной записи. Старые пароли и выбор инструментов сохраняются.
#[tauri::command]
pub fn mcp_import(store: State<Store>, revision: Uuid, rows: Vec<Settings>) -> Result<()> {
    using(store, |p| {
        let mut config = Config::load(p)?;
        config.old(revision, Uuid::nil())?;
        for row in rows {
            let item = Settings {
                id: Uuid::new_v4(),
                name: row.name.trim().into(),
                url: row.url,
                external: row.external,
                user: row.user,
                timeout: row.timeout,
                max_mib: row.max_mib,
                full_access: row.full_access,
                dump: row.dump,
                ..Settings::default()
            };
            item.server(String::new())?;
            config.put(Uuid::nil(), item, vec![])?;
        }
        config.write(p)
    })
}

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
    full_access: bool,
    external: bool,
    hidden: bool,
    grants: Option<Vec<String>>,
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
            full_access: false,
            external: false,
            hidden: false,
            grants: None,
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
    fn put(&mut self, old: Uuid, mut s: Settings, mut allowed: Vec<String>) -> Result<()> {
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
        // Старое общее разрешение остаётся только для ещё не редактированных подключений.
        if !s.external {
            let catalog = Server::catalog_access(true, true, true);
            allowed.retain(|n| catalog.iter().any(|t| t["name"] == *n));
        }
        s.grants = Some(allowed);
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
        if self.full_access && (self.reference || self.epf || self.url.is_empty()) {
            return Err("Полный доступ поддерживается только для HTTP".into());
        }
        let mut server = Server {
            label: self.name.clone(),
            ..Server::default()
        };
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
            server.online = Some(
                Connection::with_limits(
                    &self.url,
                    self.user.clone(),
                    password,
                    self.timeout,
                    self.max_mib,
                )?
                .with_access(if self.full_access {
                    "full"
                } else {
                    "read_only"
                })?,
            );
        }
        if server.online.is_none() && server.dump.is_none() {
            return Err("Укажите HTTP-сервис или XML-выгрузку".into());
        }
        Ok(server)
    }
    // Состояние журнала общее для проверки соединения и вызовов из ИИ.
    fn logged(&self, pass: Result<String>, journal: &Journal) -> Result<Server> {
        let mut server = pass
            .and_then(|secret| self.server(secret))
            .inspect_err(|e| journal.failed(&self.name, "connect", e))?;
        server.journal = journal.clone();
        server.label = self.name.clone();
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

// Только настройки сеанса. В JSON профиля или в экспорт не записываем ни режим, ни журнал.
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct LogRequest {
    action: String,
    enabled: bool,
    bodies: bool,
    base: String,
    tool: String,
    level: String,
    search: String,
    offset: usize,
}
#[tauri::command]
pub async fn mcp_log(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    request: LogRequest,
) -> Result<Value> {
    let (journal, test) = using(store, |p| Ok((p.mcp_log.clone(), p.self_test)))?;
    // Чтение архивов и экспорт не держат блокировку профиля и окна.
    tauri::async_runtime::spawn_blocking(move || {
        let filter = Filter {
            base: request.base,
            tool: request.tool,
            level: request.level,
            search: request.search,
        };
        match request.action.as_str() {
            "configure" => journal.configure(request.enabled, request.bodies, false, true)?,
            "clear" => journal.clear()?,
            "list" => {}
            "export" => {
                let folder = if test {
                    std::env::temp_dir()
                } else {
                    app.path()
                        .download_dir()
                        .map_err(|_| "Не найдена папка загрузок")?
                };
                let path = folder.join(format!("mcp-1c-{}.json", Uuid::new_v4()));
                let count = journal.export(&filter, &path)?;
                if test {
                    // Самопроверка читает только что созданный временный файл и убирает его.
                    let bytes = fs::read(&path).map_err(io)?;
                    fs::remove_file(&path).map_err(io)?;
                    let saved: Vec<Value> =
                        serde_json::from_slice(&bytes).map_err(|_| "Неверный экспорт журнала")?;
                    if saved.len() != count
                        || saved
                            .iter()
                            .any(|r| r["level"] != "INFO" || r["response"][0]["Name"] != "СтрДлина")
                    {
                        return Err("Ошибка отбора журнала".into());
                    }
                }
                return Ok(json!({"path":path,"count":count}));
            }
            _ => return Err("Неизвестная команда журнала".into()),
        }
        let mut page = journal.page(&filter, request.offset)?;
        // Передаём тела как форматированный текст, чтобы JavaScript не округлял числа 1С.
        for row in page["rows"]
            .as_array_mut()
            .ok_or("Ошибка формата журнала")?
        {
            for key in ["request", "response", "http_request", "http_response"] {
                if let Some(data) = row.get_mut(key) {
                    *data = Value::String(
                        serde_json::to_string_pretty(data).map_err(|_| "Ошибка JSON журнала")?,
                    );
                }
            }
        }
        page["status"] = journal.status();
        Ok(page)
    })
    .await
    .map_err(|_| "Ошибка чтения журнала MCP".to_string())?
}

#[tauri::command]
pub fn mcp_settings(store: State<Store>) -> Result<Value> {
    using(store, |p| {
        Ok(
            json!({"hasExternal":std::env::current_exe().is_ok_and(|p|p.with_file_name("mcp-1c-rust.exe").is_file()),"diagnostics":p.mcp_log.status(),"license":mcp_1c_rust::LICENSE,"settings":Config::load(p)?,"both":Server::catalog_access(true,true,true),"http":Server::catalog_access(true,false,true),"epf":Server::catalog(true,false).into_iter().filter(|v|!matches!(v["name"].as_str(),Some("service_info"|"extension_inventory"|"read_record"|"compare_records"|"query_package"|"live_extensions"))).collect::<Vec<_>>(),"offline":Server::catalog(false,true),"reference":Server::catalog(false,false)}),
        )
    })
}
#[tauri::command]
pub async fn mcp_discover(settings: Settings) -> Result<Value> {
    // Для списка команд пароль и запрос к данным 1С не нужны.
    settings.server(String::new())?;
    let client = stdio::Client::start(&settings, String::new()).await?;
    Ok(json!({"tools":client.catalog,"skills":client.skills}))
}
#[tauri::command]
pub async fn mcp_check(
    store: State<'_, Store>,
    revision: Uuid,
    settings: Settings,
    password: Option<String>,
) -> Result<String> {
    let (pass, journal) = using(store, |p| {
        Ok((
            settings.prepare(&Config::load(p)?.old(revision, settings.id)?, password)?,
            p.mcp_log.clone(),
        ))
    })?;
    let server = settings.logged(Ok(pass.clone()), &journal)?;
    let external = if settings.external {
        Some(stdio::Client::start(&settings, pass).await?)
    } else {
        None
    };
    let check = Bridge {
        server,
        external,
        allowed: vec![],
    };
    if settings.reference {
        check
            .execute("bsl_syntax_help", json!({"query":"StrLen"}))
            .await?;
        return Ok("Локальная справка BSL и шаблоны форм доступны".into());
    }
    let mut parts = vec![];
    if check.server.dump.is_some() {
        if check.external.is_none() {
            check.execute("reload_dump", json!({})).await?;
        }
        parts.push("XML открыт".to_owned())
    }
    if check.server.online.is_some() {
        let info = check.execute("get_configuration_info", json!({})).await?;
        parts.push(format!(
            "{} · {}",
            if settings.epf { "EPF" } else { "HTTP" },
            info["name"].as_str().ok_or("Нет имени конфигурации")?
        ))
    }
    if settings.full_access {
        let v = check.execute("service_info", json!({})).await?;
        if v["can_write"] != true {
            return Err("Чтение работает. Для записи нужны MCP_HTTPService с поддержкой records-1 и роль MCP_Запись".into());
        }
        parts.push("Доступна запись с подтверждением".into());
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
    pub(super) external: Option<stdio::Client>,
    pub(super) allowed: Vec<String>,
}
pub(super) async fn connect(store: State<'_, Store>, choice: Selection) -> Result<Bridge> {
    let (config, journal) = using(store, |p| Ok((Config::load(p)?, p.mcp_log.clone())))?;
    let s = &config.bases[config.index(choice)?];
    if s.hidden {
        return Err("База отключена для ИИ".into());
    }
    let mut allowed = s.grants.clone().unwrap_or(config.allowed);
    let pass = s.password()?;
    let server = s.logged(Ok(pass.clone()), &journal)?;
    let external = if s.external {
        Some(stdio::Client::start(s, pass).await?)
    } else {
        None
    };
    let tools = external
        .as_ref()
        .map(|c| c.catalog.clone())
        .unwrap_or_else(|| server.tools());
    allowed.retain(|n| tools.iter().any(|t| t["name"] == *n));
    if allowed.is_empty() {
        return Err("Проверьте инструменты выбранной базы MCP".into());
    }
    Ok(Bridge {
        server,
        external,
        allowed,
    })
}
impl Bridge {
    pub fn tools(&self) -> Vec<Value> {
        self.external
            .as_ref()
            .map(|c| c.catalog.clone())
            .unwrap_or_else(|| self.server.tools())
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
        if mcp_1c_rust::is_mutation(name) {
            return Err("Для записи требуется подтверждённое предложение".into());
        }
        self.execute(name, args).await
    }
    // Большее окно доступно только для локального анализа чтения. Запись проходит через approved.
    pub async fn snapshot(&self, name: &str, args: Value) -> Result<Value> {
        if !self.allowed.iter().any(|k| k == name) || mcp_1c_rust::is_mutation(name) {
            return Err("Команда запрещена для снимка".into());
        }
        if let Some(client) = &self.external {
            return client.call(name, args).await;
        }
        self.server
            .call_limited(name, args, Some(3 * 1024 * 1024))
            .await
    }
    async fn execute(&self, name: &str, args: Value) -> Result<Value> {
        if let Some(client) = &self.external {
            let data = client.call(name, args).await?;
            if data.to_string().len() > 64000 {
                return Err("Ответ 1С больше 64 КБ. Уточните отбор или уменьшите страницу".into());
            }
            return Ok(data);
        }
        self.server.call_limited(name, args, Some(64000)).await
    }

    // Пользователь видит полные исходные значения, в том числе числа без округления JS.
    pub fn preview(&self, name: &str, args: &Value) -> Result<String> {
        if !self
            .server
            .online
            .as_ref()
            .is_some_and(Connection::full_access)
            || !self.allowed.iter().any(|a| a == name)
            || !mcp_1c_rust::is_mutation(name)
            || args["confirm"] != true
        {
            return Err("Нет разрешения на изменение данных 1С".into());
        }
        // Не показываем устаревшую команду как безобидную пометку.
        if args.get("permanent").is_some() {
            return Err("Доступна только пометка на удаление без параметра permanent".into());
        }
        let text = serde_json::to_string_pretty(args).map_err(|_| "Ошибка параметров")?;
        if text.len() > 262144
            || text
                .chars()
                .any(|c| matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        {
            return Err("Недопустимый размер или символы направления текста".into());
        }
        Ok(text)
    }
}

// Повторно разрешаем выбор по UUID и ревизии настроек только после решения человека.
// Сменившаяся база или отозванный режим не позволяют применить старое предложение.
pub async fn approved(
    store: State<'_, Store>,
    choice: Selection,
    name: &str,
    args: Value,
) -> Result<Value> {
    let bridge = connect(store, choice).await?;
    bridge.preview(name, &args)?;
    let result = bridge.execute(name, args).await?;
    Ok(
        json!({"kind":"onec","uuid":result["uuid"],"marked":result["marked"],"deleted":result["deleted"]}),
    )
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
        assert!(first.grants.is_none() && !first.hidden && !first.external);
        assert_eq!(
            restored.bases[1].grants.as_deref().unwrap(),
            ["bsl_syntax_help"]
        );
        assert_eq!(first.user, "reader");
        assert_eq!(first.url, "https://example.org/demo");
        assert!(Config::decode(b"null").is_err());
    }
    #[test]
    fn database_mode_is_local_and_defaults_to_read_only() {
        let mut s: Settings =
            serde_json::from_value(json!({"name":"Демо","url":"https://example.org/demo"}))
                .unwrap();
        let allows = |s: &Settings| {
            s.server(String::new())
                .unwrap()
                .tools()
                .iter()
                .any(|t| t["name"] == "delete_record")
        };
        assert!(!allows(&s));
        s.full_access = true;
        let restored: Settings = serde_json::from_slice(&serde_json::to_vec(&s).unwrap()).unwrap();
        assert!(allows(&restored));
        s.reference = true;
        assert!(s.server(String::new()).is_err());
        let bridge = Bridge {
            external: None,
            server: restored.server(String::new()).unwrap(),
            allowed: vec!["delete_record".into()],
        };
        let legacy = json!({"confirm":true,"permanent":true,"uuid":"x"});
        assert!(bridge.preview("delete_record", &legacy).is_err());
        let args = json!({"confirm":true,"uuid":"x"});
        assert!(bridge.preview("delete_record", &args).is_ok());
        assert!(bridge.preview("create_record", &args).is_err());
        assert!(
            tauri::async_runtime::block_on(bridge.call("delete_record", args))
                .unwrap_err()
                .contains("предложение")
        );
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
            external: None,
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
#[cfg(test)]
pub(crate) fn test_client() -> stdio::Client {
    tauri::async_runtime::block_on(stdio::Client::start(
        &Settings {
            reference: true,
            ..Default::default()
        },
        String::new(),
    ))
    .unwrap()
}
// Контрольная серия работает только со встроенным в отдельный процесс справочником.
// Адрес, выгрузка и пароль пользовательской базы здесь никогда не используются.
pub(super) async fn control_reference() -> Result<Bridge> {
    let external = stdio::Client::start(
        &Settings {
            reference: true,
            ..Default::default()
        },
        String::new(),
    )
    .await?;
    Ok(Bridge {
        external: Some(external),
        server: Server {
            label: "Учебная справка".into(),
            ..Default::default()
        },
        allowed: vec!["bsl_syntax_help".into()],
    })
}
