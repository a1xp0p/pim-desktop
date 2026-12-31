use super::*;
use base64::Engine;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
#[cfg(test)]
use std::io::Cursor;

// Содержимое открываем только по UUID реально прикреплённой части письма этого ящика.
fn bytes(dir: &std::path::Path, part: &Value) -> Result<Vec<u8>> {
    let id = Uuid::parse_str(field(part, "id")).map_err(|_| "Неверный UUID вложения")?;
    let path = crate::mail::part(dir, id);
    if std::fs::metadata(&path).map_err(io)?.len() > 25 * 1024 * 1024 {
        return Err("Вложение больше 25 МиБ".into());
    }
    std::fs::read(path).map_err(io)
}
pub(crate) fn call(
    dir: &std::path::Path,
    mail: &Value,
    account: Uuid,
    tool: &str,
    a: &Value,
) -> Result<Value> {
    let range = extra::period(a)?;
    let key = json!(account);
    let mut items = Vec::new();
    let mut hashes = BTreeMap::<String, Vec<Value>>::new();
    for m in rows(mail, "messages").iter().filter(|m| {
        m["box"] == key
            && !matches!(field(m, "folder"), "trash" | "draft" | "outbox")
            && (a["id"].is_null() || m["id"] == a["id"])
            && extra::matches(m, a, range)
    }) {
        for part in rows(m, "parts") {
            let name = field(part, "name");
            if !name
                .to_lowercase()
                .contains(&field(a, "filename").to_lowercase())
                || !name
                    .to_lowercase()
                    .ends_with(&field(a, "extension").to_lowercase())
                || (!a["part"].is_null() && part["id"] != a["part"])
            {
                continue;
            }
            let info = json!({"id":m["id"],"subject":m["subject"],"part":part["id"],"name":name,"size":part["size"]});
            match tool {
                "mail_read_attachment" => {
                    // Сбой чтения одного вложения не прерывает обработку остальных писем.
                    return Ok(match bytes(dir, part) {
                        Ok(data) => crate::reader::result(name, &data, a),
                        Err(e) => {
                            json!({"error":if e=="Вложение больше 25 МиБ"{e.as_str()}else{"Вложение недоступно"},"hint":"Пропусти вложение и укажи пропуск в итоге."})
                        }
                    });
                }
                "mail_analyze_image" => {
                    let data = bytes(dir, part)?;
                    if data.len() > 5 * 1024 * 1024 {
                        return Err("Изображение больше 5 МиБ".into());
                    }
                    let mime = if data.starts_with(b"\x89PNG\r\n\x1a\n") {
                        "png"
                    } else if data.starts_with(&[255, 216, 255]) {
                        "jpeg"
                    } else {
                        return Err("Нужен PNG или JPEG".into());
                    };
                    return Ok(
                        json!({"image":format!("data:image/{mime};base64,{}",base64::engine::general_purpose::STANDARD.encode(data))}),
                    );
                }
                "mail_find_duplicate_attachments" => hashes
                    .entry(
                        Sha256::digest(bytes(dir, part)?)
                            .iter()
                            .map(|b| format!("{b:02x}"))
                            .collect::<String>(),
                    )
                    .or_default()
                    .push(info),
                _ => items.push(info),
            }
        }
    }
    if !a["part"].is_null() {
        return Err("Вложение недоступно".into());
    }
    items.extend(
        hashes
            .into_values()
            .filter(|v| v.len() > 1)
            .map(Value::Array),
    );
    Ok(extra::page(items, a, 50))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unreadable_attachment_is_a_tool_result() {
        let account = Uuid::new_v4();
        let dir = std::env::temp_dir().join(account.to_string());
        let part = crate::mail::store_part(&dir, b"secret").unwrap();
        let mail = json!({"messages":[{"box":account,"id":"demo","parts":[{"id":part,"name":"private.RAR"}]}]});
        let args = json!({"id":"demo","part":part});
        let result = call(&dir, &mail, account, "mail_read_attachment", &args).unwrap();
        assert!(field(&result, "error").contains("rar"));
        assert!(!result.to_string().contains("private") && !result.to_string().contains("secret"));
        assert!(call(&dir, &mail, Uuid::new_v4(), "mail_read_attachment", &args).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn word_and_text() {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "word/document.xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all("<w:p><w:t>План &amp; факт</w:t></w:p>".as_bytes())
            .unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        assert_eq!(
            crate::reader::text("doc.docx", &bytes).unwrap(),
            "План & факт\n"
        );
        assert!(crate::reader::text("file.exe", &bytes).is_err());
        assert_eq!(crate::reader::text("data.csv", b"1,2").unwrap(), "1,2");
    }
}
