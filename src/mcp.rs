//! PIM только читает сохранённое состояние редактора MCP. Разрешение живёт до смены чата.
use super::*;
#[path = "onec_stdio.rs"]
mod stdio;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
pub struct Selection {
    id: Uuid,
    revision: Uuid,
}

pub fn is_mutation(name: &str) -> bool {
    matches!(name, "create_record" | "update_record" | "delete_record")
}

// Порядок полей совпадает с форматом снимка редактора 2.9.2. Отчёты в режиме списка он исключает.
#[derive(Deserialize, Serialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Row {
    name: String,
    base: String,
    user: String,
    dump: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    memory_id: String,
    #[serde(skip_serializing)]
    sarif: String,
    #[serde(skip_serializing)]
    junit: String,
    password_env: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    credential: String,
    timeout: u64,
    max_mib: u64,
    #[serde(skip_serializing_if = "String::is_empty")]
    access: String,
}
struct Plan {
    args: Vec<String>,
    env: Vec<String>,
    label: String,
    timeout: u64,
    full_access: bool,
}
impl Plan {
    fn reference() -> Self {
        Self {
            args: vec!["--no-mcp-env".into()],
            env: vec![],
            label: "Справка 1С".into(),
            timeout: 30,
            full_access: false,
        }
    }
    fn pair(&mut self, key: &str, v: &str) -> Result<()> {
        if v.starts_with('-') || v.contains('\0') {
            return Err("Проверьте параметры в редакторе MCP".into());
        }
        if !v.is_empty() {
            self.args.extend([key.into(), v.into()])
        }
        Ok(())
    }
    fn parse(cfg: Value, dir: &Path) -> Result<Self> {
        let mut plan = Self::reference();
        let mode = cfg["mode"].as_str().unwrap_or_default();
        if mode == "reference" {
            return Ok(plan);
        }
        let rows: Vec<Row> = serde_json::from_value(cfg["bases"].clone())
            .map_err(|_| "Пересохраните подключения в pim-1c-mcp 2.9.2")?;
        let selected = match mode {
            "single" => rows
                .get(
                    cfg["active"]
                        .as_u64()
                        .ok_or("Выберите базу в редакторе MCP")? as usize,
                )
                .map(std::slice::from_ref)
                .ok_or("База не выбрана в редакторе MCP")?,
            "multi" if !rows.is_empty() => &rows[..],
            _ => return Err("В редакторе MCP выберите одну базу, все базы или справку".into()),
        };
        for r in selected {
            if r.name.trim().is_empty()
                || (r.base.is_empty() && r.dump.is_empty())
                || !matches!(r.access.as_str(), "" | "read_only" | "full")
            {
                return Err("Проверьте источник и режим доступа в редакторе MCP".into());
            }
            plan.full_access |= !r.base.is_empty() && r.access == "full";
            plan.timeout = plan.timeout.max(r.timeout);
            // Передаём только явно выбранные переменные. Глобальные адреса и пароли не подмешиваем.
            if !r.password_env.is_empty() {
                if cfg["clean"] != false
                    || !r.password_env.starts_with("MCP_1C_PASSWORD_")
                    || !r
                        .password_env
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'_')
                {
                    return Err("Проверьте переменную пароля MCP".into());
                }
                plan.env.push(r.password_env.clone());
                plan.args.retain(|v| v != "--no-mcp-env");
            }
        }
        let b = &selected[0];
        if mode == "multi" {
            let bytes = serde_json::to_vec_pretty(selected).map_err(|e| e.to_string())?;
            let file = dir.join(format!(
                "bases-{}.json",
                files::checksum(Sha256::new().chain_update(&bytes))
            ));
            if fs::read(&file).ok().as_deref() != Some(&bytes) {
                return Err("Снимок списка баз отсутствует или изменён. Сохраните настройки в pim-1c-mcp заново".into());
            }
            plan.pair("--bases", &file.to_string_lossy())?;
            plan.label = selected
                .iter()
                .map(|r| r.name.as_str())
                .collect::<Vec<_>>()
                .join(", ");
        } else {
            plan.label = b.name.clone();
            if !b.base.is_empty() {
                plan.pair("--base", &b.base)?;
                plan.pair("--user", &b.user)?;
                plan.pair("--credential", &b.credential)?;
                plan.pair("--password-env", &b.password_env)?;
                if plan.full_access {
                    plan.pair("--access", "full")?
                }
                if b.timeout > 0 {
                    plan.pair("--request-timeout", &b.timeout.to_string())?
                }
                if b.max_mib > 0 {
                    plan.pair("--max-response-size", &b.max_mib.to_string())?
                }
            }
            plan.pair("--dump", &b.dump)?;
            if !b.dump.is_empty() {
                plan.pair("--sarif", &b.sarif)?;
                plan.pair("--junit", &b.junit)?;
            }
        }
        // Не выдаём модели права редактирования локальных проектов и общей памяти из чата PIM.
        if selected.iter().any(|r| !r.dump.is_empty()) {
            plan.pair("--index-dir", cfg["index_dir"].as_str().unwrap_or_default())?;
        }
        if let Some(mem) = cfg["memory_dir"].as_str().filter(|v| !v.is_empty()) {
            plan.pair("--memory-dir", mem)?;
            if mode == "single" {
                plan.pair(
                    "--memory-id",
                    if b.memory_id.is_empty() {
                        &b.name
                    } else {
                        &b.memory_id
                    },
                )?;
            }
        }
        if cfg["debug"] == true {
            plan.args.push("--debug".into());
            if cfg["bodies"] == true {
                plan.args.push("--debug-json".into());
            }
            plan.pair("--log-file", cfg["log"].as_str().unwrap_or_default())?;
        }
        Ok(plan)
    }
    fn load(test: bool) -> Result<(Uuid, Self)> {
        if test {
            return Ok((Uuid::nil(), Self::reference()));
        }
        let dir =
            PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Нет каталога LocalAppData")?)
                .join("pim-1c-mcp");
        // Как и редактор, используем прежний профиль вместе со снимками баз.
        let old = dir.with_file_name("mcp-1c-rust");
        let dir = if !dir
            .join("editor.json")
            .try_exists()
            .map_err(|_| "Нет доступа к профилю")?
            && old.join("editor.json").is_file()
        {
            old
        } else {
            dir
        };
        let bytes = fs::read(dir.join("editor.json")).map_err(
            |_| "Откройте «Настройки 1С» в меню Пуск или pim-1c-mcp.exe -gui и сохраните настройки",
        )?;
        let cfg =
            serde_json::from_slice(&bytes).map_err(|_| "Не удалось прочитать настройки MCP")?;
        let id = Uuid::from_bytes(Sha256::digest(&bytes)[..16].try_into().unwrap());
        Ok((id, Self::parse(cfg, &dir)?))
    }
}
#[tauri::command]
pub fn mcp_access(store: State<Store>, enabled: bool) -> Result<Value> {
    using(store, |p| {
        p.mcp_access = None;
        if !enabled {
            return Ok(Value::Null);
        }
        let (id, plan) = Plan::load(p.self_test)?;
        let choice = Selection {
            id,
            revision: Uuid::new_v4(),
        };
        p.mcp_access = Some(choice);
        Ok(json!({"choice":choice,"label":plan.label,"write":plan.full_access}))
    })
}
fn authorize(p: &mut Profile, choice: Selection) -> Result<Plan> {
    if p.mcp_access != Some(choice) {
        return Err("Доступ к 1С выключен".into());
    }
    let loaded = Plan::load(p.self_test);
    if !matches!(&loaded,Ok((id,_)) if *id==choice.id) {
        p.mcp_access = None;
        return Err("Настройки MCP изменились. Включите доступ к 1С заново".into());
    }
    loaded.map(|(_, plan)| plan)
}
pub(super) struct Bridge {
    pub(super) label: String,
    pub(super) external: stdio::Client,
    pub(super) allowed: Vec<String>,
}
pub(super) async fn connect(
    store: State<'_, Store>,
    choice: Selection,
    reference: bool,
) -> Result<Bridge> {
    let plan = using(store, |p| authorize(p, choice))?;
    if reference {
        return control_reference().await;
    }
    let external = stdio::Client::start(&plan).await?;
    let allowed = external
        .catalog
        .iter()
        .filter_map(|v| v["name"].as_str().map(str::to_owned))
        .collect();
    Ok(Bridge {
        label: plan.label,
        external,
        allowed,
    })
}
impl Bridge {
    pub fn tools(&self) -> Vec<Value> {
        self.external
            .catalog
            .iter()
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
        if is_mutation(name) {
            return Err("Для записи требуется подтверждённое предложение".into());
        }
        self.execute(name, args).await
    }
    // Большее окно доступно только для локального анализа чтения. Запись проходит через approved.
    pub async fn snapshot(&self, name: &str, args: Value) -> Result<Value> {
        if !self.allowed.iter().any(|k| k == name) || is_mutation(name) {
            return Err("Команда запрещена для снимка".into());
        }
        self.external.call(name, args).await
    }
    async fn execute(&self, name: &str, args: Value) -> Result<Value> {
        let data = self.external.call(name, args).await?;
        if data.to_string().len() > 64000 {
            return Err("Ответ 1С больше 64 КБ. Уточните отбор".into());
        }
        Ok(data)
    }

    // Пользователь видит полные исходные значения, в том числе числа без округления JS.
    pub fn preview(&self, name: &str, args: &Value) -> Result<String> {
        if !self.allowed.iter().any(|a| a == name) || !is_mutation(name) || args["confirm"] != true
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
    let bridge = connect(store, choice, false).await?;
    bridge.preview(name, &args)?;
    let result = bridge.execute(name, args).await?;
    Ok(
        json!({"kind":"onec","uuid":result["uuid"],"marked":result["marked"],"deleted":result["deleted"]}),
    )
}

#[cfg(test)]
pub(crate) fn test_client() -> stdio::Client {
    tauri::async_runtime::block_on(stdio::Client::start(&Plan::reference())).unwrap()
}
// В контрольном задании даже при наличии разрешения используем только справочник.
pub(super) async fn control_reference() -> Result<Bridge> {
    Ok(Bridge {
        external: stdio::Client::start(&Plan::reference()).await?,
        label: "Учебная справка".into(),
        allowed: vec!["bsl_syntax_help".into()],
    })
}
#[test]
fn editor_selection_is_explicit() {
    let mut cfg = json!({"mode":"single","active":1,"bases":[{"name":"А","dump":"C:/a"},{"name":"Б","dump":"C:/b"}]});
    let p = Plan::parse(cfg.clone(), Path::new(".")).unwrap();
    assert_eq!(p.args, ["--no-mcp-env", "--dump", "C:/b"]);
    cfg["mode"] = json!("multi");
    assert!(Plan::parse(cfg.clone(), Path::new(".")).is_err());
    cfg["mode"] = json!("epf");
    assert!(Plan::parse(cfg, Path::new(".")).is_err());
}

// Снимок сформирован в порядке полей внешнего редактора. Проверяем, что процесс
// видит обе базы, а подмена списка после сохранения блокирует повторный запуск.
#[test]
#[ignore = "Требуется официальный MCP 2.9.2 из dist текущей версии"]
fn editor_multi_stdio() {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let mut list = Vec::new();
    for name in ["Alpha", "Beta"] {
        let path = dir.join(name);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("Configuration.xml"),format!("<MetaDataObject><Configuration><Properties><Name>{name}</Name></Properties></Configuration></MetaDataObject>")).unwrap();
        list.push(json!({"name":name,"base":"","user":"","dump":path,"password_env":"","timeout":30,"max_mib":16}));
    }
    let cfg = json!({"mode":"multi","bases":list});
    let rows: Vec<Row> = serde_json::from_value(cfg["bases"].clone()).unwrap();
    let data = serde_json::to_vec_pretty(&rows).unwrap();
    let file = dir.join(format!(
        "bases-{}.json",
        files::checksum(Sha256::new().chain_update(&data))
    ));
    fs::write(&file, data).unwrap();
    let plan = Plan::parse(cfg.clone(), &dir).unwrap();
    tauri::async_runtime::block_on(async {
        let client = stdio::Client::start(&plan).await.unwrap();
        for base in ["Alpha", "Beta"] {
            let info = client
                .call("index_status", json!({"base":base}))
                .await
                .unwrap();
            assert_eq!(info["errors"]["total"], 0);
        }
    });
    fs::write(&file, b"[]").unwrap();
    assert!(Plan::parse(cfg, &dir).is_err());
    fs::remove_dir_all(dir).unwrap();
}
