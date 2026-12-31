//! Транспорт сообщений. Адреса API и токены не попадают в экспортируемый профиль.
use super::*;
#[path = "bitrix.rs"]
mod bitrix;
use bitrix::bitrix_messages;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, Url};
use serde_json::{json, Value};
use std::time::Duration;
const NET: &str = "Ошибка соединения. Перед повтором отправки проверьте чат.";
const AUTH: &str = "Проверьте параметры подключения и права доступа";
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn ident(v: &Value) -> String {
    v.as_str()
        .map(str::to_owned)
        .or_else(|| v.as_i64().map(|n| n.to_string()))
        .unwrap_or_default()
}
fn numeric(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit())
}
// Вебхук содержит секрет прямо в пути. Не используем перенаправления, не выводим URL в ошибках.
fn base(method: &str, secret: &str) -> Result<String> {
    let secret = secret.trim().trim_end_matches('/');
    let valid = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
    };
    if method == "bot"
        && secret
            .split_once(':')
            .is_some_and(|(a, b)| numeric(a) && valid(b))
    {
        return Ok(format!("https://api.telegram.org/bot{secret}/"));
    }
    if method == "bitrix" {
        let u = Url::parse(secret).map_err(|_| AUTH)?;
        let parts: Vec<_> = u.path().trim_matches('/').split('/').collect();
        if u.scheme() == "https"
            && u.host_str().is_some()
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && matches!(parts.as_slice(),["rest",id,key] if numeric(id)&&valid(key))
        {
            return Ok(format!("{secret}/"));
        }
    }
    Err(AUTH.into())
}
#[cfg(windows)]
fn vault(method: &str, id: Uuid) -> Result<keyring::Entry> {
    keyring::Entry::new("PIM/Communication", &format!("{method}/{id}")).map_err(|_| AUTH.into())
}
// Канал остаётся в настройках, если Windows не смогла удалить секрет.
#[cfg(windows)]
pub(super) fn forget_key(key: &keyring::Entry) -> Result<()> {
    match key.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Не удалось удалить ключ канала из хранилища Windows".into()),
    }
}
async fn parse(r: reqwest::Response) -> Result<Value> {
    Ok(envelope(r).await?["result"].take())
}
// Для постраничной загрузки сохраняем next из корня ответа.
async fn envelope(r: reqwest::Response) -> Result<Value> {
    let mut r = r.error_for_status().map_err(|_| AUTH)?;
    let mut bytes = Vec::new();
    while let Some(b) = r.chunk().await.map_err(|_| NET)? {
        if bytes.len() + b.len() > 16 * 1024 * 1024 {
            return Err("Слишком большой ответ сервиса".into());
        }
        bytes.extend_from_slice(&b)
    }
    let v: Value = serde_json::from_slice(&bytes).map_err(|_| "Некорректный ответ сервиса")?;
    if v.get("error").is_some() || v["ok"] == false || v.get("result").is_none() {
        return Err(AUTH.into());
    }
    Ok(v)
}
async fn api(client: &Client, root: &str, method: &str, data: Value) -> Result<Value> {
    parse(
        client
            .post(format!("{root}{method}"))
            .json(&data)
            .send()
            .await
            .map_err(|_| NET)?,
    )
    .await
}
fn telegram_updates(result: &Value) -> Value {
    let mut rows = vec![];
    let mut offset = 0;
    for u in result.as_array().into_iter().flatten() {
        if let Some(n) = u["update_id"].as_i64() {
            offset = offset.max(n + 1)
        }
        let m = &u["message"];
        let peer = ident(&m["chat"]["id"]);
        if peer.is_empty() {
            continue;
        }
        let name = ["title", "username", "first_name"]
            .into_iter()
            .map(|k| text(&m["chat"], k))
            .find(|x| !x.is_empty())
            .unwrap_or(&peer);
        let body = if let Some(s) = m["text"].as_str() {
            s.to_owned()
        } else {
            format!(
                "[Вложение] {} {}",
                text(&m["document"], "file_name"),
                text(m, "caption")
            )
        };
        rows.push(json!({"peer":peer,"name":name,"remote":ident(&m["message_id"]),"body":body,"at":m["date"],"incoming":true}))
    }
    json!({"rows":rows,"offset":offset})
}
fn attachment(dir: &Path, f: &Value) -> Result<(String, Vec<u8>)> {
    let id = Uuid::parse_str(text(f, "id")).map_err(|_| "Неверное вложение")?;
    let path = mail::part(dir, id);
    if fs::metadata(&path).map_err(io)?.len() > 25 * 1024 * 1024 {
        return Err("Вложение больше 25 МБ".into());
    }
    let name = text(f, "name").replace(['\r', '\n', '"', '/', '\\'], "_");
    Ok((name, fs::read(path).map_err(io)?))
}
// Поля multipart строим только из проверенного ID чата, имени и байтов из профиля.
async fn send_file(
    c: &Client,
    root: &str,
    method: &str,
    peer: &str,
    dir: &Path,
    f: &Value,
) -> Result<Value> {
    let (name, bytes) = attachment(dir, f)?;
    if method == "bot" {
        let b = Uuid::new_v4().simple().to_string();
        let mut data=format!("--{b}\r\nContent-Disposition: form-data; name=\"chat_id\"\r\n\r\n{peer}\r\n--{b}\r\nContent-Disposition: form-data; name=\"document\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").into_bytes();
        data.extend(bytes);
        data.extend(format!("\r\n--{b}--\r\n").bytes());
        return parse(
            c.post(format!("{root}sendDocument"))
                .header("Content-Type", format!("multipart/form-data; boundary={b}"))
                .body(data)
                .send()
                .await
                .map_err(|_| NET)?,
        )
        .await;
    }
    let folder = api(
        c,
        root,
        "im.disk.folder.get.json",
        json!({"DIALOG_ID":peer}),
    )
    .await?;
    let folder_id = folder.get("ID").or_else(|| folder.get("id")).ok_or(AUTH)?;
    let upload=api(c,root,"disk.folder.uploadfile.json",json!({"id":folder_id,"data":{"NAME":name},"fileContent":[name,STANDARD.encode(bytes)],"generateUniqueName":true})).await?;
    let id = upload.get("ID").ok_or(AUTH)?;
    api(
        c,
        root,
        "im.disk.file.commit.json",
        json!({"DIALOG_ID":peer,"FILE_ID":id}),
    )
    .await
}
async fn remote(method: &str, secret: &str, req: &Value, dir: &Path) -> Result<Value> {
    let bot = method == "bot";
    let root = base(method, secret)?;
    let client = Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| NET)?;
    let peer = text(req, "peer");
    if !peer.is_empty()
        && !numeric(if bot {
            peer.strip_prefix('-').unwrap_or(peer)
        } else {
            peer.strip_prefix("chat").unwrap_or(peer)
        })
    {
        return Err("Проверьте ID чата".into());
    }
    let call = |name: &'static str, data: Value| api(&client, &root, name, data);
    match text(req, "op") {
        "check" => {
            let me = call(if bot { "getMe" } else { "profile.json" }, json!({})).await?;
            let owner = ident(if bot { &me["id"] } else { &me["ID"] });
            if owner.is_empty() {
                return Err(AUTH.into());
            }
            Ok(json!({"owner":owner,"name":if bot{text(&me,"username")}else{text(&me,"NAME")}}))
        }
        "stages" if method == "bitrix" => {
            let category = req["category"].as_u64().ok_or("Не указана воронка")?;
            let entity = if category == 0 { "DEAL_STAGE".into() } else { format!("DEAL_STAGE_{category}") };
            call("crm.status.list.json",json!({"filter":{"ENTITY_ID":entity}})).await
        }
        "import" if method == "bitrix" => bitrix::page(&client, &root, req).await,
        "dialogs" if !bot => {
            let recent = call("im.recent.list.json", json!({})).await?;
            let mut dialogs = Vec::new();
            for chat in recent["items"].as_array().into_iter().flatten() {
                let id = ident(&chat["id"]);
                if numeric(id.strip_prefix("chat").unwrap_or(&id)) {
                    let name = [
                        text(chat, "title"),
                        text(&chat["user"], "name"),
                        text(&chat["chat"], "name"),
                    ]
                    .into_iter()
                    .find(|n| !n.is_empty())
                    .unwrap_or(&id);
                    dialogs.push(json!({"peer":id,"name":name}));
                }
            }
            Ok(json!({"dialogs":dialogs}))
        }
        "poll" if bot => {
            let v=call("getUpdates",json!({"offset":req["offset"].as_i64().unwrap_or_default(),"limit":100,"timeout":0,"allowed_updates":["message"]})).await?;
            Ok(telegram_updates(&v))
        }
        "poll" if !peer.is_empty() => {
            let mut args = json!({"DIALOG_ID":peer,"LIMIT":50});
            if let Some(n) = req["offset"].as_i64().filter(|n| *n > 0) {
                args["FIRST_ID"] = json!(n)
            }
            if let Some(n) = req["before"].as_u64().filter(|n| *n > 0) {
                args["LAST_ID"] = json!(n)
            }
            let v = call("im.dialog.messages.get.json", args).await?;
            Ok(bitrix_messages(&v, peer, text(req, "owner")))
        }
        "send" if !peer.is_empty() => {
            let mut ids = Vec::new();
            for f in req["parts"].as_array().into_iter().flatten() {
                let result = send_file(&client, &root, method, peer, dir, f).await?;
                if bot {
                    ids.push(ident(&result["message_id"]))
                } else if let Some(id) = result.get("MESSAGE_ID") {
                    ids.push(ident(id))
                }
            }
            let body = text(req, "body");
            if !body.trim().is_empty() {
                if bot {
                    let m = call("sendMessage", json!({"chat_id":peer,"text":body})).await?;
                    ids.push(ident(&m["message_id"]))
                } else {
                    let m = call(
                        "im.message.add.json",
                        json!({"DIALOG_ID":peer,"MESSAGE":body}),
                    )
                    .await?;
                    ids.push(ident(&m))
                }
            }
            Ok(json!({"ids":ids}))
        }
        _ => Err("Выберите контакт с адресом канала".into()),
    }
}

#[tauri::command]
pub async fn channel_request(app: tauri::AppHandle, request: Value) -> Result<Value> {
    let dir = using(app.state(), |p| {
        if p.self_test {
            Err("Сеть отключена в тестовом профиле".into())
        } else {
            Ok(p.path.clone())
        }
    })?;
    #[cfg(all(windows, target_arch = "x86_64"))]
    if text(&request, "method") == "native" {
        return tauri::async_runtime::spawn_blocking(move || {
            crate::telegram::request(&dir, request)
        })
        .await
        .map_err(|_| "Ошибка Telegram")?;
    }
    let method = text(&request, "method");
    // Диагностика не читает ключи и доступна до первой авторизации.
    if method == "gram"
        && matches!(
            text(&request, "op"),
            "routeStatus" | "routeList" | "routeTest"
        )
    {
        return pim_telegram::diagnose(text(&request, "account"), &request).await;
    }
    let id = Uuid::parse_str(text(&request, "account")).map_err(|_| AUTH)?;
    #[cfg(windows)]
    {
        let key = vault(method, id)?;
        if method == "gram" {
            // В экспорт попадают только настройки отбора. Ключ MTProto хранится в Windows.
            let _guard = pim_telegram::VAULT.lock().await;
            let mut cfg: Value = match key.get_password() {
                Ok(raw) => serde_json::from_str(&raw).map_err(|_| AUTH)?,
                Err(keyring::Error::NoEntry) => Value::Null,
                Err(_) => return Err(AUTH.into()),
            };
            let mut request = request;
            // Пути от WebView не принимаем. Загружать можно только вложения профиля.
            if request["op"] == "send" {
                let mut size = 0;
                if let Some(parts) = request["parts"].as_array_mut() {
                    for f in parts {
                        let part = Uuid::parse_str(text(f, "id")).map_err(|_| "Нет файла")?;
                        let bytes = fs::read(crate::mail::part(&dir, part))
                            .map_err(|_| "Вложение не найдено")?;
                        size += bytes.len();
                        if size > 25 * 1024 * 1024 {
                            return Err("Вложения до 25 МБ".into());
                        }
                        f["bytes"] = json!(STANDARD.encode(bytes));
                    }
                }
            }
            // Просмотр в ленте не добавляет файл в профиль и его резервные копии.
            let preview = request["op"] == "preview";
            if preview {
                request["op"] = json!("download");
            }
            let op = text(&request, "op");
            let mut reply = pim_telegram::request(&id.to_string(), &request, &mut cfg).await?;
            if op == "download" && !preview {
                let bytes = STANDARD
                    .decode(text(&reply, "bytes"))
                    .map_err(|_| "Не удалось прочитать файл")?;
                let part = crate::mail::store_part(&dir, &bytes)?;
                reply = json!({"name":reply["name"],"size":bytes.len(),"id":part});
            }
            match op {
                "forget" => forget_key(&key)?,
                "check" | "auth" => key.set_password(&cfg.to_string()).map_err(|_| AUTH)?,
                _ => (),
            }
            return Ok(reply);
        }
        if text(&request, "op") == "forget" {
            forget_key(&key)?;
            return Ok(Value::Null);
        }
        let supplied = text(&request, "secret").trim();
        let secret = if supplied.is_empty() {
            key.get_password()
                .map_err(|_| "Укажите ключ в настройках канала")?
        } else {
            supplied.to_string()
        };
        let result = remote(method, &secret, &request, &dir).await?;
        if !supplied.is_empty() && text(&request, "op") == "check" {
            key.set_password(&secret)
                .map_err(|_| "Не удалось сохранить ключ Windows")?
        }
        Ok(result)
    }
    #[cfg(not(windows))]
    {
        let _ = (dir, id, method);
        Err("Требуется Windows".into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_and_messages() {
        assert!(base("bitrix", "http://example.invalid/rest/1/test").is_err());
        assert!(base("bitrix", "https://example.invalid/rest/1/test/?extra").is_err());
        assert!(base("bitrix", "https://example.invalid/rest/1/test/").is_ok());
        assert!(base("bot", "1:a/b").is_err());
        let result = telegram_updates(
            &json!([{"update_id":4,"message":{"message_id":2,"chat":{"id":-13},"date":20,"text":"тест"}}]),
        );
        assert_eq!(result["offset"], 5);
        assert_eq!(result["rows"][0]["peer"], "-13");
        let dialog = bitrix_messages(
            &json!({"messages":[{"id":33,"author_id":12,"text":"ok"}]}),
            "chat1",
            "12",
        );
        assert_eq!(dialog["rows"][0]["incoming"], false)
    }
}
