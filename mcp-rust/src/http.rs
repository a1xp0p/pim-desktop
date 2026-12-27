use super::*;
use reqwest::{Client, Url};
use std::time::Duration;

pub struct Connection {
    url: Url,
    client: Client,
    user: String,
    password: String,
}
impl Connection {
    // Секреты не попадают в URL, перенаправления, журнал или текст ошибки.
    pub fn endpoint(base: &str) -> Result<Url> {
        let u = Url::parse(base).map_err(|_| "Проверьте адрес сервиса")?;
        if !(u.scheme() == "https"
            || u.scheme() == "http"
                && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
            || !u.username().is_empty()
            || u.password().is_some()
            || u.query().is_some()
            || u.fragment().is_some()
        {
            return Err(
                "Укажите HTTPS без реквизитов и параметров. HTTP разрешён только локально".into(),
            );
        }
        Ok(u)
    }
    pub fn new(base: &str, user: String, password: String) -> Result<Self> {
        let url = Self::endpoint(base)?;
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| "Ошибка HTTP-клиента")?;
        Ok(Self {
            url,
            client,
            user,
            password,
        })
    }
    pub(crate) async fn call(&self, name: &str, a: &mut Value) -> Result<Value> {
        let (route, post) = match name {
            "get_configuration_info" => ("configuration", false),
            "get_metadata_tree" => ("metadata", false),
            "get_object_structure" => ("object", false),
            "get_storage_structure" => ("storage", false),
            "get_form_structure" if a["form_name"].is_null() => ("form", false),
            "analyze_subsystems" => ("subsystems", false),
            "count_records" => ("count", true),
            "validate_query" => ("validate-query", true),
            "execute_query" => {
                // Ограничиваем пакет одним чтением. Окончательную проверку прав выполняет сама 1С.
                let mut q = a["query"].as_str().unwrap().trim();
                while q.starts_with("//") {
                    q = q
                        .split_once('\n')
                        .map(|(_, tail)| tail.trim_start())
                        .unwrap_or_default()
                }
                if a["parameters"].as_object().is_some_and(|params| {
                    params
                        .keys()
                        .any(|k| k.is_empty() || k.contains('&') || k.contains(char::is_whitespace))
                }) {
                    return Err("Проверьте имена параметров запроса".into());
                }
                if q.contains(';')
                    || !matches!(
                        q.split_whitespace()
                            .next()
                            .unwrap_or_default()
                            .to_uppercase()
                            .as_str(),
                        "ВЫБРАТЬ" | "SELECT"
                    )
                {
                    return Err("Допускается один запрос ВЫБРАТЬ".into());
                }
                a["query"] = json!(q);
                if a["limit"].is_null() {
                    a["limit"] = json!(100)
                }
                ("query", true)
            }
            "get_event_log" => {
                if a["limit"].is_null() {
                    a["limit"] = json!(100)
                }
                ("eventlog", true)
            }
            _ => return Err("Этот вызов требует XML-выгрузку".into()),
        };
        let mut u = self.url.clone();
        {
            let mut p = u.path_segments_mut().map_err(|_| "Неверный URL")?;
            p.pop_if_empty().push(route);
            if matches!(route, "object" | "storage" | "form") {
                for k in ["object_type", "object_name"] {
                    let s = a[k].as_str().unwrap();
                    if !s.split('.').all(|part| {
                        !part.is_empty() && part.chars().all(|c| c == '_' || c.is_alphanumeric())
                    }) {
                        return Err("Неверное имя объекта".into());
                    }
                    p.push(s);
                }
            }
        }
        let mut r = if post {
            self.client.post(u).json(a)
        } else {
            self.client.get(u)
        };
        if !self.user.is_empty() {
            r = r.basic_auth(&self.user, Some(&self.password))
        }
        let mut resp = r
            .send()
            .await
            .map_err(|_| "Сервис 1С недоступен. Проверьте адрес и сертификат")?;
        if !resp.status().is_success() {
            return Err(format!("1С вернула HTTP {}", resp.status().as_u16()));
        }
        let mut bytes = Vec::new();
        while let Some(b) = resp.chunk().await.map_err(|_| "Ошибка чтения ответа")?
        {
            if bytes.len() + b.len() > 16 * 1024 * 1024 {
                return Err("Ответ 1С больше 16 МиБ".into());
            }
            bytes.extend_from_slice(&b)
        }
        let v: Value =
            serde_json::from_slice(bytes.strip_prefix(&[239, 187, 191]).unwrap_or(&bytes))
                .map_err(|_| "Ожидался JSON от 1С")?;
        if !v.is_object() || !v["error"].is_null() {
            return Err("Сервис 1С отклонил запрос или вернул неверный формат".into());
        }
        Ok(v)
    }
}
