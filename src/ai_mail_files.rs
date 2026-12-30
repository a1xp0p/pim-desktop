use super::*;
use base64::Engine;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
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
pub(crate) fn extract(name: &str, data: &[u8]) -> Result<String> {
    let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
    let bad = "Не удалось извлечь текст. Проверьте формат и защиту документа.";
    if matches!(ext.as_str(), "xlsx" | "docx" | "ods") {
        let zip = zip::ZipArchive::new(Cursor::new(data)).map_err(|_| bad)?;
        if zip.decompressed_size().is_none_or(|n| n > 64 * 1024 * 1024) {
            return Err("Слишком большой документ".into());
        }
    }
    match ext.as_str() {
        "pdf" => pdf_extract::extract_text_from_mem(data).map_err(|_| bad.into()),
        "docx" => {
            use quick_xml::events::Event;
            let mut zip = zip::ZipArchive::new(Cursor::new(data)).map_err(|_| bad)?;
            let xml = zip.by_name("word/document.xml").map_err(|_| bad)?;
            let mut reader = quick_xml::Reader::from_reader(std::io::BufReader::new(xml));
            let mut buf = Vec::new();
            let mut out = String::new();
            loop {
                match reader.read_event_into(&mut buf).map_err(|_| bad)? {
                    Event::Eof => break,
                    Event::Text(t) => out.push_str(&t),
                    Event::End(t) if t.local_name().as_ref() == "p" => out.push('\n'),
                    Event::GeneralRef(r) => out.push_str(
                        &quick_xml::escape::unescape(&format!("&{};", &*r)).map_err(|_| bad)?,
                    ),
                    _ => (),
                }
                buf.clear()
            }
            Ok(out)
        }
        "xls" | "xlsx" | "ods" | "xlsb" => {
            use calamine::Reader;
            let mut book =
                calamine::open_workbook_auto_from_rs(Cursor::new(data)).map_err(|_| bad)?;
            let mut out = String::new();
            for sheet in book.sheet_names() {
                out.push_str(&format!("\n{sheet}\n"));
                for row in book.worksheet_range(&sheet).map_err(|_| bad)?.rows() {
                    for cell in row {
                        out.push_str(&cell.to_string());
                        out.push('\t')
                    }
                    out.push('\n');
                    if out.len() > 4000000 {
                        return Err("Слишком большая таблица".into());
                    }
                }
            }
            Ok(out)
        }
        "txt" | "csv" | "md" | "log" | "json" | "xml" | "tsv" => {
            String::from_utf8(data.to_vec()).map_err(|_| bad.into())
        }
        _ => Err("Этот формат не поддерживается".into()),
    }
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
                    let data = bytes(dir, part)?;
                    let text = std::panic::catch_unwind(|| extract(name, &data))
                        .map_err(|_| "Ошибка чтения документа")??;
                    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
                    return Ok(
                        json!({"text":text.chars().skip(offset).take(12000).collect::<String>(),"length":text.chars().count()}),
                    );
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
        assert_eq!(extract("doc.docx", &bytes).unwrap(), "План & факт\n");
        assert!(extract("file.exe", &bytes).is_err());
        assert_eq!(extract("data.csv", b"1,2").unwrap(), "1,2");
    }
}
