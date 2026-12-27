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
#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    id: Uuid,
    url: String,
    user: String,
    dump: String,
    epf: bool,
    reference: bool,
    allowed: Vec<String>,
    secret: bool,
}
impl Settings {
    fn load(p: &Profile) -> Result<Self> {
        let path = p.path.with_file_name(format!(
            "{}-mcp.json",
            p.path.file_name().unwrap().to_string_lossy()
        ));
        if path.try_exists().map_err(io)? {
            serde_json::from_slice(&fs::read(path).map_err(io)?)
                .map_err(|_| "Ошибка настроек MCP".into())
        } else {
            Ok(Self::default())
        }
    }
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
        if self.reference {
            return Ok(Server::default());
        }
        if self.epf {
            let bridge = EPF
                .lock()
                .map_err(|_| "Ошибка EPF")?
                .clone()
                .filter(|b| b.paired())
                .ok_or("Сначала подключите MCPConnector.epf по порту и коду")?;
            return Ok(Server {
                online: Some(Connection::local(bridge)?),
                dump: None,
            });
        }
        if !self.dump.is_empty() {
            if !self.url.is_empty() || !Path::new(&self.dump).is_absolute() {
                return Err("Укажите абсолютный путь к выгрузке".into());
            }
            Ok(Server {
                dump: Some(Dump::open(Path::new(&self.dump))?),
                online: None,
            })
        } else {
            if !password.is_empty() && self.user.is_empty() {
                return Err("Введите пользователя".into());
            }
            Ok(Server {
                online: Some(Connection::new(&self.url, self.user.clone(), password)?),
                dump: None,
            })
        }
    }
    // Старый пароль можно использовать только для неизменённого адреса и логина.
    fn prepare(&self, old: &Self, password: Option<String>) -> Result<String> {
        if self.id != old.id {
            return Err("Настройки изменились. Откройте раздел заново".into());
        }
        if self.epf || self.reference || !self.dump.is_empty() {
            return Ok(String::new());
        }
        if let Some(p) = password {
            return Ok(p);
        }
        if old.url == self.url && old.user == self.user {
            old.password()
        } else {
            Ok(String::new())
        }
    }
}
#[tauri::command]
pub fn mcp_settings(store: State<Store>) -> Result<Value> {
    using(store, |p| {
        Ok(
            json!({"license":mcp_1c_rust::LICENSE,"settings":Settings::load(p)?,"http":Server::catalog(true,false),"offline":Server::catalog(false,true),"reference":Server::catalog(false,false)}),
        )
    })
}
#[tauri::command]
pub async fn mcp_check(
    store: State<'_, Store>,
    settings: Settings,
    password: Option<String>,
) -> Result<String> {
    let pass = using(store, |p| settings.prepare(&Settings::load(p)?, password))?;
    if settings.reference {
        return Ok("Локальная справка BSL и шаблоны форм доступны".into());
    }
    let info = settings
        .server(pass)?
        .call("get_configuration_info", json!({}))
        .await?;
    Ok(format!(
        "Подключено · {} {}",
        info["name"].as_str().ok_or("Нет имени конфигурации")?,
        info["version"].as_str().unwrap_or_default()
    ))
}
#[tauri::command]
pub fn mcp_save(
    store: State<Store>,
    mut settings: Settings,
    password: Option<String>,
) -> Result<()> {
    using(store, |p| {
        let old = Settings::load(p)?;
        let pass = settings.prepare(&old, password)?;
        let server = settings.server(pass.clone())?;
        settings
            .allowed
            .retain(|name| server.tools().iter().any(|t| t["name"] == *name));
        settings.id = Uuid::new_v4();
        settings.secret = !pass.is_empty();
        // Записываем новый секрет отдельно, чтобы при сбое сохранилось прежнее подключение.
        if settings.secret {
            #[cfg(windows)]
            settings
                .vault()?
                .set_password(&pass)
                .map_err(|_| "Не удалось сохранить пароль")?;
            #[cfg(not(windows))]
            return Err("Нет защищённого хранилища".into());
        }
        let path = p.path.with_file_name(format!(
            "{}-mcp.json",
            p.path.file_name().unwrap().to_string_lossy()
        ));
        let result = replace(&path, &serde_json::to_vec_pretty(&settings).unwrap());
        if result.is_ok() && !settings.epf {
            mcp_epf(false)?;
        }
        #[cfg(windows)]
        {
            let obsolete = if result.is_ok() { old } else { settings };
            if obsolete.secret {
                let _ = obsolete.vault()?.delete_credential();
            }
        }
        result
    })
}

pub(super) struct Bridge {
    pub(super) server: Server,
    pub(super) allowed: Vec<String>,
}
pub(super) fn connect(store: State<Store>, id: Uuid) -> Result<Bridge> {
    let s = using(store, |p| Settings::load(p))?;
    if s.id != id || s.allowed.is_empty() {
        return Err("Проверьте разрешения MCP в настройках ИИ".into());
    }
    Ok(Bridge {
        server: s.server(s.password()?)?,
        allowed: s.allowed,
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
