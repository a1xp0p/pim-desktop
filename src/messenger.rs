use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::sync::Mutex;
use uuid::Uuid;

// Пароль и адрес храним одной записью. Изменение настроек профиля или
// подмена адреса в WebView не должны перенаправить сохранённый пароль.
#[derive(serde::Serialize, serde::Deserialize, PartialEq)]
struct Login {
    address: String,
    user: String,
    password: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    ca: String,
}

#[cfg(windows)]
fn vault(profile: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("PIM Messenger", profile)
        .map_err(|_| "Недоступен диспетчер учётных данных Windows".into())
}
fn read_login(profile: &str) -> Result<Option<Login>, String> {
    #[cfg(windows)]
    match vault(profile)?.get_password() {
        Ok(secret) => serde_json::from_str(&secret)
            .map(Some)
            .map_err(|_| "Повреждена запись входа PIM".into()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Не удалось прочитать данные входа PIM".into()),
    }
    #[cfg(not(windows))]
    {
        let _ = profile;
        Ok(None)
    }
}
fn write_login(profile: &str, login: Option<&Login>) -> Result<(), String> {
    #[cfg(windows)]
    {
        let entry = vault(profile)?;
        if let Some(login) = login {
            entry
                .set_password(&serde_json::to_string(login).map_err(|_| "Ошибка данных входа")?)
                .map_err(|_| "Не удалось сохранить данные входа в Windows".into())
        } else {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(_) => Err("Не удалось удалить данные входа в Windows".into()),
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = profile;
        if login.is_some() {
            Err("Для запоминания требуется Windows".into())
        } else {
            Ok(())
        }
    }
}

// Номер попытки не позволяет завершившемуся после выхода входу вернуть сеанс.
#[derive(Default)]
struct Current {
    generation: u64,
    session: Option<Session>,
}
#[derive(Clone)]
struct Session {
    url: reqwest::Url,
    token: Uuid,
    client: reqwest::Client,
}
#[derive(Default)]
pub struct Messenger(Mutex<Current>);

async fn post(client: &reqwest::Client, url: reqwest::Url, body: Value) -> Result<Value, String> {
    let file = url.path() == "/v1/files";
    let chat_file = matches!(body["op"].as_str(), Some("sendfile" | "chatfile"));
    let secure = url.scheme() == "https";
    let mut response = client
        .post(url)
        .timeout(std::time::Duration::from_secs(if file { 120 } else { 10 }))
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            if secure && e.is_connect() {
                "Не удалось установить HTTPS. Проверьте сеть, имя, срок и центр сертификата."
            } else {
                "Нет связи с сервером PIM"
            }
        })?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 => "AUTH",
            403 => "REVOKED",
            409 => "Участник занят или конференция заполнена",
            503 => "Медиасервер недоступен. Проверьте UDP-порт PIM",
            429 => "Слишком много попыток. Подождите минуту.",
            422 | 404 if chat_file => "Для файлов чата обновите pim-server до 0.8.12",
            400 | 413 | 422 => "Проверьте адресата и размер сообщения",
            _ => "Сервер PIM не принял запрос",
        }
        .into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Соединение прервано")?
    {
        if bytes.len() + chunk.len() > (if file { 90 } else { 16 }) * 1024 * 1024 {
            return Err("Слишком большой ответ сервера".into());
        }
        bytes.extend_from_slice(&chunk)
    }
    serde_json::from_slice(&bytes).map_err(|_| "Неизвестный ответ сервера PIM".into())
}

#[tauri::command]
pub async fn messenger(
    state: tauri::State<'_, Messenger>,
    store: tauri::State<'_, super::Store>,
    mut request: Value,
) -> Result<Value, String> {
    let session = || state.0.lock().map_err(|_| "Ошибка сеанса");
    let op = request["op"].as_str().ok_or("Нет команды")?;
    let profile = super::using(store.clone(), |p| {
        Ok(p.path
            .file_name()
            .ok_or("Нет имени профиля")?
            .to_string_lossy()
            .into_owned())
    })?;
    if op == "saved" {
        return Ok(read_login(&profile)?
            .map(|x| json!({"address":x.address,"user":x.user,"ca":x.ca}))
            .unwrap_or(Value::Null));
    }
    if op == "forget" {
        write_login(&profile, None)?;
        return Ok(Value::Null);
    }
    if op == "login" || op == "resume" {
        let attempt = {
            let mut current = session()?;
            current.generation += 1;
            current.generation
        };
        let login: Login = if op == "resume" {
            let saved = read_login(&profile)?.ok_or("Данные входа удалены")?;
            if saved.address != request["address"] || saved.user != request["user"] {
                return Err("Данные входа изменены".into());
            }
            saved
        } else {
            serde_json::from_value(request.clone()).map_err(|_| "Проверьте данные входа")?
        };
        let mut url = reqwest::Url::parse(&login.address)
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
        // Доверие ограничено этим клиентом. Адрес и корень читаются вместе из хранилища Windows.
        let mut builder = reqwest::Client::builder();
        if !login.ca.is_empty() {
            if url.scheme() != "https" || login.ca.len() > 8192 {
                return Err("Профиль PIM требует HTTPS".into());
            }
            let der = STANDARD
                .decode(&login.ca)
                .map_err(|_| "Неверный формат центра PIM")?;
            let root =
                reqwest::Certificate::from_der(&der).map_err(|_| "Повреждён сертификат PIM")?;
            builder = builder.tls_certs_only([root]).https_only(true);
        }
        let client = builder
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|_| "Ошибка HTTP")?;
        let reply = post(
            &client,
            url.clone(),
            json!({"op":"login","user":login.user,"password":login.password}),
        )
        .await?;
        let token =
            serde_json::from_value(reply["token"].clone()).map_err(|_| "Неизвестный сервер PIM")?;
        let mut current = session()?;
        if current.generation != attempt {
            return Err("Вход отменён".into());
        }
        // Не записываем неподтверждённый пароль при ошибке сервера.
        if op == "login" && request["remember"] == true {
            write_login(&profile, Some(&login))?
        } else if op == "login" && request["remember"] == false && read_login(&profile)?.is_some() {
            write_login(&profile, None)?
        }
        current.session = Some(Session { client, url, token });
        return Ok(Value::Null);
    }
    // Выход сразу отключает локальный доступ, в том числе при недоступном сервере.
    let s = if op == "logout" {
        let mut current = session()?;
        current.generation += 1;
        current.session.take()
    } else {
        session()?.session.clone()
    };
    if op == "logout" {
        if let Some(s) = s {
            tauri::async_runtime::spawn(async move {
                let _ = post(&s.client, s.url, json!({"op":"logout","token":s.token})).await;
            });
        }
        return Ok(Value::Null);
    }
    let mut s = s.ok_or("AUTH")?;
    if op == "assistant" && s.url.scheme() != "https" {
        return Err("Для мобильного ИИ нужен HTTPS".into());
    }
    // Адрес берём из текущего сеанса, код выдаём только по защищённому каналу.
    if matches!(op, "itpair" | "ithistory") {
        if s.url.scheme() != "https" {
            return Err("Для ИТ-агента требуется HTTPS".into());
        }
        let mut reply = post(
            &s.client,
            s.url.clone(),
            json!({"op":op,"id":request["id"],"token":s.token}),
        )
        .await?;
        if op == "itpair" {
            reply["address"] = json!(s.url.origin().ascii_serialization());
        }
        return Ok(reply);
    }
    // Клиент обращается к файлам только по локальным UUID. Серверное имя
    // не становится путём на диске и не заменяет существующее вложение.
    if matches!(op, "upload" | "download") {
        s.url.set_path("/v1/files");
        let image = request["image"] == true;
        if op == "upload" {
            let local: Uuid =
                serde_json::from_value(request["local"].clone()).map_err(|_| "Нет файла")?;
            let path = super::using(store, |p| {
                Ok(if image {
                    p.path.join("images").join(format!("{local}.png"))
                } else {
                    super::mail::part(&p.path, local)
                })
            })?;
            let bytes = std::fs::read(path).map_err(super::io)?;
            return post(&s.client,s.url,json!({"op":"upload","token":s.token,"id":request["id"],"bytes":STANDARD.encode(&bytes)})).await.map(|file|json!({"file":file,"size":bytes.len()}));
        }
        request["token"] = json!(s.token);
        let reply = post(&s.client, s.url, request).await?;
        let bytes = STANDARD
            .decode(reply["bytes"].as_str().ok_or("Нет вложения")?)
            .map_err(|_| "Повреждено вложение")?;
        let local = super::using(store, |p| {
            if image {
                p.add_image(&bytes)
            } else {
                super::mail::store_part(&p.path, &bytes)
            }
        })?;
        return Ok(json!(local));
    }
    if matches!(op, "sendfile" | "chatfile") {
        s.url.set_path("/v1/files");
    }
    request["token"] = json!(s.token);
    post(&s.client, s.url, request).await
}
