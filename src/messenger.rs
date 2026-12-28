use serde_json::{Value, json};
use std::sync::Mutex;
use uuid::Uuid;

// Сеанс привязан к адресу. WebView не получает ключ, пароль после входа не сохраняем.
#[derive(Clone)]
struct Session {
    url: reqwest::Url,
    token: Uuid,
    client: reqwest::Client,
}
#[derive(Default)]
pub struct Messenger(Mutex<Option<Session>>);

async fn post(client: &reqwest::Client, url: reqwest::Url, body: Value) -> Result<Value, String> {
    let mut response = client
        .post(url)
        .json(&body)
        .send()
        .await
        .map_err(|_| "Нет связи с сервером PIM")?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 => "Проверьте логин и пароль или войдите заново",
            400 | 413 | 422 => "Проверьте адресата и размер сообщения",
            _ => "Сервер PIM не принял запрос",
        }
        .into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Соединение прервано")?
    {
        if bytes.len() + chunk.len() > 16 * 1024 * 1024 {
            return Err("Слишком большой ответ сервера".into());
        }
        bytes.extend_from_slice(&chunk)
    }
    serde_json::from_slice(&bytes).map_err(|_| "Неизвестный ответ сервера PIM".into())
}

#[tauri::command]
pub async fn messenger(
    state: tauri::State<'_, Messenger>,
    mut request: Value,
) -> Result<Value, String> {
    let session = || state.0.lock().map_err(|_| "Ошибка сеанса");
    let op = request["op"].as_str().ok_or("Нет команды")?;
    if op == "login" {
        let mut url = reqwest::Url::parse(request["address"].as_str().unwrap_or_default())
            .map_err(|_| "Укажите адрес с http:// или https://")?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("Укажите только протокол, сервер и порт".into());
        }
        url.set_path("/v1");
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|_| "Ошибка HTTP")?;
        let reply = post(
            &client,
            url.clone(),
            json!({"op":"login","user":request["user"],"password":request["password"]}),
        )
        .await?;
        let token =
            serde_json::from_value(reply["token"].clone()).map_err(|_| "Неизвестный сервер PIM")?;
        *session()? = Some(Session { client, url, token });
        return Ok(Value::Null);
    }
    // Выход сразу отключает локальный доступ, в том числе при недоступном сервере.
    let s = if op == "logout" {
        session()?.take()
    } else {
        session()?.clone()
    }
    .ok_or("Войдите на сервер PIM")?;
    request["token"] = json!(s.token);
    post(&s.client, s.url, request).await
}
