use super::*;
use grammers_client::{
    media::{Attribute, InputMedia, Media},
    message::InputMessage,
};
const LIMIT: usize = 25 * 1024 * 1024;
const SEND: &str = "Telegram не подтвердил отправку. Перед повтором проверьте историю.";
// Имя от собеседника используется только как подпись в системном диалоге.
fn clean(name: &str) -> String {
    let s: String = name
        .chars()
        .filter(|c| {
            !c.is_control()
                && !"/\\:*?\"<>|".contains(*c)
                && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
        .take(150)
        .collect();
    let s = s.trim_matches([' ', '.']);
    if s.is_empty() {
        "file".into()
    } else {
        s.into()
    }
}
pub fn info(media: Option<&Media>) -> Value {
    match media {
        Some(Media::Photo(p)) => json!({"name":"photo.jpg","size":p.size()}),
        Some(Media::Document(d)) => {
            let fallback = match d.mime_type() {
                Some("audio/ogg") => "voice.ogg",
                Some("video/mp4") => "video.mp4",
                Some("audio/mpeg") => "audio.mp3",
                _ => "file",
            };
            json!({"name":clean(d.name().unwrap_or(fallback)),"size":d.size()})
        }
        _ => Value::Null,
    }
}
impl Account {
    // Обновляем file_reference непосредственно перед скачиванием. Для личных
    // чатов Telegram ищет по общему пространству ID, поэтому сверяем диалог.
    pub async fn message_action(&self, peer: PeerRef, r: &Value) -> Result<Value> {
        let id = field(r, "remote")
            .parse::<i32>()
            .ok()
            .filter(|i| *i > 0)
            .ok_or("Нет номера сообщения")?;
        let msg = self
            .client
            .get_messages_by_id(peer, &[id])
            .await
            .map_err(|_| NET)?
            .into_iter()
            .flatten()
            .find(|m| m.peer_id() == peer.id && m.id() == id)
            .ok_or("Сообщение удалено или недоступно")?;
        if r["op"] == "read" {
            msg.mark_as_read().await.map_err(|_| NET)?;
            return Ok(json!({}));
        }
        let media = msg.media().ok_or("Вложение недоступно")?;
        let mut part = info(Some(&media));
        if part.is_null() {
            return Err("Этот тип вложения не поддерживается".into());
        }
        let limit = if r["mobile"] == true {
            8 * 1024 * 1024
        } else {
            LIMIT
        };
        let error = format!("Вложение больше {} МБ", limit / 1024 / 1024);
        if part["size"].as_u64().unwrap_or(0) > limit as u64 {
            return Err(error);
        }
        let mut data = vec![];
        let mut it = self.client.iter_download(&media);
        while let Some(chunk) = it.next().await.map_err(|_| NET)? {
            if data.len() + chunk.len() > limit {
                return Err(error);
            }
            data.extend(chunk)
        }
        if data.is_empty()
            || part["size"]
                .as_u64()
                .is_some_and(|n| n != data.len() as u64)
        {
            return Err("Получен неполный файл".into());
        }
        part["size"] = json!(data.len());
        part["bytes"] = json!(STANDARD.encode(data));
        Ok(part)
    }
    // Сначала загружаем файлы. Группа документов отправляется одним вызовом,
    // чтобы при ошибке загрузки не оставить часть переписки у получателя.
    pub async fn send(&self, peer: PeerRef, r: &Value) -> Result<Value> {
        let body = field(r, "body");
        let files = r["parts"].as_array().map(Vec::as_slice).unwrap_or_default();
        if files.is_empty() {
            if body.trim().is_empty() || body.chars().count() > 4096 {
                return Err("Введите до 4096 символов".into());
            }
            let msg = self
                .client
                .send_message(peer, body)
                .await
                .map_err(|_| SEND)?;
            return Ok(json!({"ids":[msg.id().to_string()]}));
        }
        if files.len() > 10 || body.chars().count() > 1024 {
            return Err("До 10 файлов и 1024 символов подписи".into());
        }
        let mut total = 0;
        let mut album = vec![];
        for f in files {
            let name = clean(field(f, "name"));
            let bytes = STANDARD
                .decode(field(f, "bytes"))
                .map_err(|_| "Ошибка чтения файла")?;
            total += bytes.len();
            if bytes.is_empty() || total > LIMIT {
                return Err("Выберите непустые файлы общим размером до 25 МБ".into());
            }
            let upload = self
                .client
                .upload_stream(&mut bytes.as_slice(), bytes.len(), name)
                .await
                .map_err(|_| "Не удалось загрузить файл в Telegram")?;
            let photo =
                bytes.starts_with(&[255, 216, 255]) || bytes.starts_with(b"\x89PNG\r\n\x1a\n");
            if files.len() == 1 {
                let message = InputMessage::new().text(body);
                let message = if photo {
                    message.photo(upload)
                } else if bytes.starts_with(b"OggS")
                    && bytes.windows(8).take(100).any(|s| s == b"OpusHead")
                {
                    let duration = bytes
                        .windows(4)
                        .rposition(|w| w == b"OggS")
                        .and_then(|i| bytes.get(i + 6..i + 14))
                        .map(|g| u64::from_le_bytes(g.try_into().unwrap()) / 48000)
                        .unwrap_or(0)
                        .clamp(1, 86400);
                    message
                        .mime_type("audio/ogg")
                        .document(upload)
                        .attribute(Attribute::Voice {
                            duration: Duration::from_secs(duration),
                            waveform: None,
                        })
                } else {
                    message.file(upload)
                };
                let msg = self
                    .client
                    .send_message(peer, message)
                    .await
                    .map_err(|_| SEND)?;
                return Ok(json!({"ids":[msg.id().to_string()]}));
            }
            let caption = if album.is_empty() { body } else { "" };
            album.push(InputMedia::new().caption(caption).file(upload))
        }
        let ids: Vec<_> = self
            .client
            .send_album(peer, album)
            .await
            .map_err(|_| SEND)?
            .into_iter()
            .flatten()
            .map(|m| m.id().to_string())
            .collect();
        if ids.len() != files.len() {
            return Err(SEND.into());
        }
        Ok(json!({"ids":ids}))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_names() {
        assert_eq!(clean("../a\\b:cd"), "abcd");
        assert_eq!(clean(".."), "file");
        assert_eq!(clean("Фото.jpg"), "Фото.jpg")
    }
}
