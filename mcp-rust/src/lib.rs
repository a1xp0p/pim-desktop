//! Общее ядро для stdio и встраивания. Никаких зависимостей от PIM или Tauri.
mod dump;
mod http;
#[cfg(feature = "project")]
pub mod project;
mod reference;
pub mod rpc;
pub use dump::Dump;
pub use http::Connection;
use serde_json::{Value, json};
pub type Result<T> = std::result::Result<T, String>;

#[derive(Default)]
pub struct Server {
    pub online: Option<Connection>,
    pub dump: Option<Dump>,
    #[cfg(feature = "project")]
    pub project: Option<project::Project>,
}

// Один реестр задаёт имена, доступность и проверку входа для обоих клиентов.
impl Server {
    pub fn tools(&self) -> Vec<Value> {
        let tools = Self::catalog(self.online.is_some(), self.dump.is_some());
        #[cfg(feature = "project")]
        if self.project.is_some() {
            return tools.into_iter().chain(project::tools()).collect();
        }
        tools
    }
    pub fn catalog(online: bool, dump: bool) -> Vec<Value> {
        let mut list = vec![];
        let mut add = |name: &str, description: &str, fields: &str| {
            let mut props = json!({});
            let mut required = vec![];
            for field in fields.split_whitespace() {
                let k = field.trim_end_matches('?');
                if field == k {
                    required.push(k)
                }
                props[k] = match k {
                    "limit" => json!({"type":"integer","minimum":1,"maximum":1000}),
                    "offset" => json!({"type":"integer","minimum":0}),
                    "parameters" | "organization" | "period" => json!({"type":"object"}),
                    "event" | "terms" => json!({"type":"array","items":{"type":"string"}}),
                    _ => json!({"type":"string"}),
                };
            }
            list.push(json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":props,"required":required,"additionalProperties":false}}))
        };
        add(
            "form_patterns",
            "Компоновка форм: document, catalog, list, processing, wizard, all",
            "selection?",
        );
        add(
            "bsl_syntax_help",
            "Справка BSL по русскому или английскому названию",
            "query",
        );
        if online || dump {
            add("get_configuration_info", "Сведения о конфигурации 1С", "");
            add(
                "get_metadata_tree",
                "Число объектов по видам или список по точному ключу filter",
                "filter?",
            );
            add(
                "get_object_structure",
                "Структура объекта 1С. Например Catalog или Document",
                "object_type object_name",
            );
            add(
                "get_form_structure",
                "Структура формы 1С. Имя формы доступно для XML",
                "object_type object_name form_name?",
            );
            add(
                "environment_passport",
                "Сведения об источниках и конфигурации",
                "",
            );
            add(
                "analyze_subsystems",
                "Состав подсистем. action: containing, intersections или orphans",
                "action object? object_type?",
            );
        }
        if online {
            add(
                "get_storage_structure",
                "Таблицы и индексы объекта 1С",
                "object_type object_name",
            );
            add(
                "count_records",
                "Число записей Catalog или Document с фильтрами",
                "object_type object_name period? organization?",
            );
            add(
                "execute_query",
                "Чтение 1С. Один запрос ВЫБРАТЬ или SELECT",
                "query parameters? limit?",
            );
            add(
                "validate_query",
                "Проверить синтаксис без выполнения",
                "query",
            );
            add(
                "get_event_log",
                "Журнал регистрации 1С",
                "start_date? end_date? level? event? user? limit?",
            );
        }
        if dump {
            add(
                "metadata_summary",
                "Сводка XML. Укажите kind (configuration, object, subsystem), object_type и name",
                "kind? object_type? name?",
            );
            add(
                "find_event_subscriptions",
                "Подписки на события объекта XML",
                "name object_type?",
            );
            add(
                "search_code",
                "Поиск в BSL. mode: exact, regex, smart или all_of (terms)",
                "query? mode? terms? path? limit? offset?",
            );
            add("reload_dump", "Повторно проверить каталог выгрузки", "");
        }
        list
    }
    pub async fn call(&self, name: &str, mut args: Value) -> Result<Value> {
        let tool = self
            .tools()
            .into_iter()
            .find(|t| t["name"] == name)
            .ok_or("Инструмент недоступен")?;
        let schema = &tool["inputSchema"];
        for key in schema["required"].as_array().unwrap() {
            let item = &args[key.as_str().unwrap()];
            if item.is_null() || item.as_str().is_some_and(|s| s.trim().is_empty()) {
                return Err(format!("Укажите {key}"));
            }
        }
        for (k, v) in args.as_object().ok_or("Ожидается объект параметров")?
        {
            let valid = match schema["properties"][k]["type"].as_str() {
                Some("integer") => v.as_u64().is_some_and(|n| match k.as_str() {
                    "offset" => true,
                    "spacing" => (16..=8192).contains(&n),
                    _ => (1..=1000).contains(&n),
                }),
                Some("string") => v.is_string(),
                Some("object") => v.is_object(),
                Some("array") => v
                    .as_array()
                    .is_some_and(|a| !a.is_empty() && a.iter().all(Value::is_string)),
                _ => false,
            };
            if !valid {
                return Err("Неизвестный параметр или неверный тип".into());
            }
        }
        if matches!(name, "form_patterns" | "bsl_syntax_help") {
            return reference::lookup(name, &args);
        }
        #[cfg(feature = "project")]
        if matches!(name, "help_add" | "register_schema" | "image_grid") {
            return self
                .project
                .as_ref()
                .ok_or("Нет проекта")?
                .call(name, &args);
        }
        if name == "environment_passport" {
            let config = Box::pin(self.call("get_configuration_info", json!({}))).await?;
            return Ok(
                json!({"configuration":config,"http":self.online.is_some(),"dump":self.dump.is_some()}),
            );
        }
        let local = matches!(
            name,
            "metadata_summary" | "find_event_subscriptions" | "search_code" | "reload_dump"
        ) || name == "get_form_structure" && self.dump.is_some();
        let value = if let Some(c) = &self.online
            && !local
        {
            c.call(name, &mut args).await?
        } else {
            self.dump
                .as_ref()
                .ok_or("Нет выгрузки")?
                .call(name, &args)?
        };
        match name {
            "get_metadata_tree" => tree(value, args["filter"].as_str().unwrap_or("")),
            "analyze_subsystems" => subsystems(&value, &args),
            _ => Ok(value),
        }
    }
}
fn tree(mut v: Value, filter: &str) -> Result<Value> {
    let map = v.as_object_mut().ok_or("Нет дерева метаданных")?;
    if !filter.is_empty() {
        return map.remove(filter).ok_or("Категория не найдена".into());
    }
    for items in map.values_mut() {
        if let Some(a) = items.as_array() {
            *items = json!(a.len())
        }
    }
    Ok(v)
}

// Сопоставляем полные имена, чтобы одноимённые документы и справочники не смешивались.
fn subsystems(v: &Value, args: &Value) -> Result<Value> {
    use std::collections::BTreeMap;
    fn walk(v: &Value, index: &mut BTreeMap<String, Vec<String>>) {
        for s in v["subsystems"].as_array().into_iter().flatten() {
            for x in s["content"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                index.entry(x.into()).or_default().push(
                    s["fullName"]
                        .as_str()
                        .or(s["name"].as_str())
                        .unwrap_or_default()
                        .into(),
                )
            }
            walk(s, index)
        }
    }
    let mut index = BTreeMap::new();
    for x in v["allObjects"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        index.insert(x.to_owned(), vec![]);
    }
    walk(v, &mut index);
    let kind = args["object_type"].as_str().unwrap_or("");
    index.retain(|k, _| kind.is_empty() || k.split('.').next() == Some(kind));
    match args["action"].as_str() {
        Some("containing") => Ok(json!(
            index
                .remove(args["object"].as_str().ok_or("Укажите object")?)
                .unwrap_or_default()
        )),
        Some("orphans") => {
            index.retain(|_, a| a.is_empty());
            Ok(json!(index.keys().collect::<Vec<_>>()))
        }
        Some("intersections") => {
            index.retain(|_, a| a.len() > 1);
            Ok(json!(index))
        }
        _ => Err("Неизвестное действие".into()),
    }
}
