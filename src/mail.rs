use super::*;
use lettre::{
    Message, SmtpTransport, Transport,
    message::{Attachment, MultiPart, SinglePart, header::ContentType},
    transport::smtp::authentication::Credentials,
};
use mail_parser::{MessageParser, MimeHeaders};
use native_tls::{TlsConnector, TlsStream};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader, Read},
    net::{TcpStream, ToSocketAddrs},
    time::Duration,
};

const LIMIT: usize = 25 * 1024 * 1024;

// Сигнализируем на панели задач, не переводя фокус с другого приложения.
#[tauri::command]
pub fn alarm_attention(window: tauri::WebviewWindow, sound: Option<bool>) {
    // Соблюдаем настройки системного звука, громкость не меняем.
    #[cfg(windows)]
    if sound.unwrap_or(false) {
        unsafe {
            windows_sys::Win32::System::Diagnostics::Debug::MessageBeep(0x40);
        }
    }
    let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
}

// Проверка нужна только при удалении. Содержимое писем не загружаем в основной профиль задач.
pub(super) fn check_category(p: &mut Profile, key: Uuid) -> Result<()> {
    for area in ["calendar", "mail", "services", "records"] {
        let path = area_path(p, area)?;
        if !path.try_exists().map_err(io)? {
            continue;
        }
        let data: Value = read(&path, &mut p.recovered)?;
        if area == "mail"
            && data["messages"]
                .as_array()
                .is_some_and(|ms| ms.iter().any(|m| m["category"] == key.to_string()))
        {
            return Err("Категория назначена письму. Сначала снимите метку.".into());
        }
        let rows = if area == "records" {
            &data["items"]
        } else if area != "mail" {
            &data
        } else {
            &data["rules"]
        };
        if rows
            .as_array()
            .is_some_and(|v| v.iter().any(|r| r["cat"] == key.to_string()))
        {
            return Err("Категория используется событием, правилом почты или карточкой данных. Проверьте также удалённые записи.".into());
        }
    }
    Ok(())
}

// Один файл на раздел. Запись проходит через общую блокировку профиля и резервное копирование.
fn area_path(p: &Profile, area: &str) -> Result<PathBuf> {
    if !matches!(
        area,
        "calendar" | "mail" | "services" | "talk" | "preferences" | "library" | "records" | "links"
    ) {
        return Err("Неизвестный раздел".into());
    }
    Ok(p.path.join(format!("{area}.json")))
}
#[tauri::command]
pub fn agenda_load(store: State<Store>, area: String) -> Result<Value> {
    using(store, |p| {
        let path = area_path(p, &area)?;
        if path.try_exists().map_err(io)? {
            read(&path, &mut p.recovered)
        } else {
            Ok(Value::Null)
        }
    })
}
#[tauri::command]
pub fn agenda_save(store: State<Store>, area: String, data: Value) -> Result<()> {
    using(store, |p| save(&area_path(p, &area)?, &data))
}
#[derive(Deserialize)]
pub struct Account {
    id: Uuid,
    email: String,
    login: String,
    protocol: String,
    incoming: String,
    port: u16,
    smtp: String,
    outport: u16,
    starttls: bool,
}
impl Account {
    fn validate(&self) -> Result<()> {
        if !matches!(self.protocol.as_str(), "IMAP" | "POP3")
            || self.email.parse::<lettre::Address>().is_err()
            || self.login.is_empty()
            || self.login.chars().any(char::is_control)
            || self.port == 0
            || self.outport == 0
            || [&self.incoming, &self.smtp].iter().any(|h| {
                h.is_empty()
                    || !h
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
            })
        {
            return Err("Проверьте адрес, логин и имена серверов без схемы и порта".into());
        }
        Ok(())
    }
    // Секрет привязан к обоим адресам серверов. Смена узла требует нового ввода пароля.
    #[cfg(windows)]
    fn vault(&self) -> Result<keyring::Entry> {
        self.validate()?;
        let key = format!(
            "{:x?}",
            Sha256::digest(format!(
                "{}|{}|{}|{}|{}|{}|{}|{}|{}",
                self.id,
                self.login,
                self.email,
                self.incoming,
                self.port,
                self.protocol,
                self.smtp,
                self.outport,
                self.starttls
            ))
            .as_slice()
        );
        keyring::Entry::new("PIM Desktop Mail", &key)
            .map_err(|_| "Недоступно хранилище Windows".into())
    }
    fn secret(&self) -> Result<String> {
        #[cfg(windows)]
        {
            self.vault()?
                .get_password()
                .map_err(|_| "Введите пароль приложения в настройках ящика".into())
        }
        #[cfg(not(windows))]
        Err("Требуется хранилище Windows".into())
    }
}
#[tauri::command]
pub fn mail_secret(account: Account, password: Option<String>) -> Result<()> {
    account.validate()?;
    #[cfg(windows)]
    {
        let entry = account.vault()?;
        match password {
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                _ => Err("Не удалось удалить пароль".into()),
            },
            Some(s) if s.is_empty() => account.secret().map(|_| ()),
            Some(s) if s.chars().any(char::is_control) => Err("Проверьте пароль".into()),
            Some(s) => entry
                .set_password(&s)
                .map_err(|_| "Не удалось сохранить пароль в Windows".into()),
        }
    }
    #[cfg(not(windows))]
    Err("Требуется хранилище Windows".into())
}
// Имена вложений из писем недоверенные. На диске используем только собственные UUID.
pub(super) fn part(dir: &Path, id: Uuid) -> PathBuf {
    dir.join("mail-parts").join(id.to_string())
}
pub(super) fn store_part(dir: &Path, bytes: &[u8]) -> Result<Uuid> {
    if bytes.len() > LIMIT {
        return Err("Вложение больше 25 МБ".into());
    }
    let id = Uuid::new_v4();
    fs::create_dir_all(dir.join("mail-parts")).map_err(io)?;
    replace(&part(dir, id), bytes)?;
    Ok(id)
}
#[tauri::command]
pub fn mail_part(store: State<Store>, request: tauri::ipc::Request<'_>) -> Result<Uuid> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => using(store, |p| store_part(&p.path, bytes)),
        _ => Err("Нет данных вложения".into()),
    }
}
#[tauri::command]
pub fn get_part(store: State<Store>, id: Uuid) -> Result<tauri::ipc::Response> {
    using(store, |p| {
        fs::read(part(&p.path, id))
            .map(tauri::ipc::Response::new)
            .map_err(io)
    })
}
// Открываем изолированную копию. Не передаём имена из писем командной оболочке
// и не запускаем исполняемые вложения или ярлыки из импортированного профиля.
#[tauri::command]
pub fn open_part(store: State<Store>, id: Uuid, name: String) -> Result<()> {
    let ext = std::path::Path::new(&name)
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        ext.as_str(),
        "pdf"
            | "docx"
            | "doc"
            | "xlsx"
            | "xls"
            | "pptx"
            | "ppt"
            | "odt"
            | "ods"
            | "rtf"
            | "txt"
            | "md"
            | "log"
            | "json"
            | "csv"
            | "jpg"
            | "jpeg"
            | "bmp"
            | "png"
            | "webp"
            | "gif"
            | "mp3"
            | "mp4"
            | "wav"
            | "zip"
            | "7z"
    ) {
        return Err("Для безопасности прямое открытие этого типа отключено".into());
    }
    let file = using(store, |p| {
        let folder = p.path.join("preview");
        fs::create_dir_all(&folder).map_err(io)?;
        let file = folder.join(format!("{}.{ext}", Uuid::new_v4()));
        fs::copy(part(&p.path, id), &file).map_err(io)?;
        Ok(file)
    })?;
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<_> = file.as_os_str().encode_wide().chain([0]).collect();
        // Windows получает полный путь к копии, без аргументов запуска.
        let code = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                std::ptr::null(),
                wide.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if code as usize > 32 {
            return Ok(());
        }
    }
    Err("Не удалось открыть вложение".into())
}
fn parse(dir: &Path, key: String, raw: &[u8]) -> Result<Value> {
    let msg = MessageParser::default()
        .parse(raw)
        .ok_or("Не удалось разобрать письмо")?;
    let sender = msg.from().and_then(|a| a.first());
    // Для ответа всем сохраняем только явно указанных адресатов, без скрытых копий.
    let recipients = msg
        .to()
        .into_iter()
        .chain(msg.cc())
        .flat_map(|x| x.iter())
        .filter_map(|x| x.address())
        .collect::<Vec<_>>();
    let mut parts = vec![];
    for item in msg.attachments() {
        let bytes = item.contents();
        let id = store_part(dir, bytes)?;
        parts.push(
            json!({"id":id,"cid":item.content_id(),"name":item.attachment_name().unwrap_or("Вложение"),"size":bytes.len()}),
        );
    }
    // HTML переводится в обычный текст. WebView не загружает пиксели и внешние ресурсы.
    Ok(
        json!({"id":Uuid::new_v4(),"remote":key,"mid":msg.message_id().unwrap_or_default(),"parent":msg.in_reply_to().as_text().unwrap_or_default(),
 "recipients":recipients,"from":sender.and_then(|s|s.address()).unwrap_or_default(),"sender":sender.and_then(|s|s.name()).unwrap_or_default(),
 "html":msg.body_html(0).unwrap_or_default(),"subject":msg.subject().unwrap_or_default(),"body":msg.body_text(0).unwrap_or_default(),"at":msg.date().map_or_else(now,|d|d.to_timestamp()),"parts":parts,"folder":"inbox"}),
    )
}
type Wire = TlsStream<TcpStream>;
fn connect(a: &Account) -> Result<Wire> {
    let timeout = Duration::from_secs(30);
    let tcp = (a.incoming.as_str(), a.port)
        .to_socket_addrs()
        .map_err(io)?
        .find_map(|s| TcpStream::connect_timeout(&s, Duration::from_secs(10)).ok())
        .ok_or("Не удалось подключиться к почтовому серверу")?;
    tcp.set_read_timeout(Some(timeout)).map_err(io)?;
    tcp.set_write_timeout(Some(timeout)).map_err(io)?;
    TlsConnector::new()
        .map_err(|_| "Ошибка TLS")?
        .connect(&a.incoming, tcp)
        .map_err(|_| "Проверьте порт TLS и сертификат сервера".into())
}
struct Batch<'a> {
    dir: &'a Path,
    known: std::collections::HashSet<String>,
    messages: Vec<Value>,
    size: usize,
    skipped: usize,
}
impl Batch<'_> {
    fn full(&self) -> bool {
        self.messages.len() >= 30 || self.size >= LIMIT
    }
    fn add(&mut self, key: String, bytes: &[u8]) -> Result<()> {
        self.size += bytes.len();
        self.messages.push(parse(self.dir, key, bytes)?);
        Ok(())
    }
}
// LIST возвращает имена в модифицированном UTF-7. Для EXAMINE сохраняем
// исходную строку, чтобы даже нестандартное имя можно было открыть без потерь.
fn folder_title(raw: &str) -> String {
    use base64::{Engine, engine::general_purpose::STANDARD_NO_PAD};
    let mut rest = raw;
    let mut title = String::new();
    while let Some((head, tail)) = rest.split_once('&') {
        let Some((encoded, next)) = tail.split_once('-') else {
            break;
        };
        title.push_str(head);
        if encoded.is_empty() {
            title.push('&');
        } else {
            let Ok(bytes) = STANDARD_NO_PAD.decode(encoded.replace(',', "/")) else {
                return raw.into();
            };
            let mut chunks = bytes.chunks_exact(2);
            let units: Vec<_> = chunks
                .by_ref()
                .map(|p| u16::from_be_bytes([p[0], p[1]]))
                .collect();
            let Ok(decoded) = String::from_utf16(&units) else {
                return raw.into();
            };
            if !chunks.remainder().is_empty() {
                return raw.into();
            }
            title.push_str(&decoded);
        }
        rest = next;
    }
    title.push_str(rest);
    title
}

fn imap_login<T: Read + Write>(a: &Account, pw: &str, wire: T) -> Result<imap::Session<T>> {
    let mut client = imap::Client::new(wire);
    client.read_greeting().map_err(|_| "Нет приветствия IMAP")?;
    client
        .login(&a.login, pw)
        .map_err(|_| "IMAP не принял логин или пароль приложения".into())
}

// Контейнеры без писем остаются видны в пути дочерних папок.
fn list_folders(a: &Account, pw: &str, wire: impl Read + Write) -> Result<Vec<Value>> {
    let mut s = imap_login(a, pw, wire)?;
    let names = s
        .list(Some(""), Some("*"))
        .map_err(|_| "Не удалось получить список папок IMAP")?;
    let mut result = vec![json!({"raw":"INBOX","name":"Входящие","depth":0})];
    for entry in names.iter() {
        let raw = entry.name();
        if raw.eq_ignore_ascii_case("INBOX")
            || raw.is_empty()
            || raw.chars().any(char::is_control)
            || entry
                .attributes()
                .contains(&imap::types::NameAttribute::NoSelect)
        {
            continue;
        }
        let path: Vec<_> = raw
            .split(entry.delimiter().filter(|d| !d.is_empty()).unwrap_or("\0"))
            .map(folder_title)
            .collect();
        result.push(json!({"raw":raw,"name":path.join(" / "),"depth":path.len()-1}));
    }
    let _ = s.logout();
    Ok(result)
}

#[tauri::command]
pub async fn imap_folders(account: Account) -> Result<Vec<Value>> {
    tauri::async_runtime::spawn_blocking(move || {
        if account.protocol != "IMAP" {
            return Err("Для выбора папок нужен IMAP".into());
        }
        list_folders(&account, &account.secret()?, connect(&account)?)
    })
    .await
    .map_err(|_| "Ошибка чтения папок")?
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct ImapPage {
    raw: String,
    before: Option<u32>,
    validity: Option<u32>,
    hashes: std::collections::HashSet<String>,
}

// EXAMINE и PEEK оставляют флаги сервера без изменений. Ключ INBOX совместим
// с прежними профилями. В остальных папках UID может совпадать даже при одном UIDVALIDITY.
fn imap_in(
    a: &Account,
    pw: &str,
    wire: impl Read + Write,
    b: &mut Batch,
    mut page: ImapPage,
) -> Result<Value> {
    let raw = if page.raw.is_empty() {
        "INBOX"
    } else {
        &page.raw
    };
    let mut s = imap_login(a, pw, wire)?;
    let mailbox = s
        .examine(raw)
        .map_err(|_| "Не открыта папка IMAP. Обновите список папок")?;
    let validity = mailbox.uid_validity.unwrap_or_default();
    if page.validity.is_some_and(|v| v != validity) {
        return Err("Папка изменилась. Запустите загрузку истории повторно".into());
    }
    let prefix = if raw == "INBOX" {
        format!("imap:{validity}:")
    } else {
        format!("folder:{raw}:{validity}:")
    };
    let search = match page.before {
        Some(n) if n > 1 => format!("UID 1:{}", n - 1),
        Some(_) => return Err("Неверная граница загрузки".into()),
        None => "ALL".into(),
    };
    let mut ids: Vec<_> = s
        .uid_search(search)
        .map_err(|_| "Ошибка поиска IMAP")?
        .into_iter()
        .filter(|id| !b.known.contains(&format!("{prefix}{id}")))
        .collect();
    ids.sort_unstable();
    let mut links = vec![];
    let mut before = None;
    // Размеры и тела запрашиваем группами. Сервер вправе вернуть строки
    // в любом порядке, поэтому связываем ответы по UID, а не по позиции.
    let mut group = vec![];
    if !ids.is_empty() {
        let set = ids
            .iter()
            .rev()
            .take(30)
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let sizes = s
            .uid_fetch(set, "RFC822.SIZE")
            .map_err(|_| "Ошибка размера IMAP")?;
        let mut planned = b.size;
        for _ in 0..30 {
            let Some(&id) = ids.last() else { break };
            if planned >= LIMIT {
                break;
            }
            let size = sizes
                .iter()
                .find(|f| f.uid == Some(id))
                .and_then(|f| f.size)
                .map(|n| n as usize);
            if let Some(size) = size.filter(|&n| n <= LIMIT) {
                if !group.is_empty() && planned + size > LIMIT {
                    break;
                }
                planned += size;
                group.push(id);
            } else {
                b.skipped += 1;
            }
            before = ids.pop();
        }
    }
    if !group.is_empty() {
        let set = group
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let row = s
            .uid_fetch(set, "(FLAGS BODY.PEEK[])")
            .map_err(|_| "Ошибка чтения IMAP")?;
        for id in group {
            let key = format!("{prefix}{id}");
            let Some((f, bytes)) = row
                .iter()
                .find(|f| f.uid == Some(id))
                .and_then(|f| Some((f, f.body()?)))
            else {
                b.skipped += 1;
                continue;
            };
            // Одинаковое письмо под разными ярлыками хранится с одним комплектом вложений.
            use base64::Engine;
            let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(bytes));
            b.size += bytes.len();
            if !page.hashes.insert(hash.clone()) {
                links.push(json!({"remote":key,"hash":hash}));
                continue;
            }
            let mut m = match parse(b.dir, key, bytes) {
                Ok(m) => m,
                Err(e) if e == "Не удалось разобрать письмо" => {
                    page.hashes.remove(&hash);
                    b.skipped += 1;
                    continue;
                }
                Err(e) => return Err(e),
            };
            m["hash"] = json!(hash);
            m["read"] = json!(f.flags().contains(&imap::types::Flag::Seen));
            b.messages.push(m);
        }
    }
    let _ = s.logout();
    Ok(json!({"links":links,"before":before,"remaining":ids.len(),"validity":validity}))
}
// POP3 завершает многострочный ответ отдельной точкой. Удвоенная точка принадлежит письму.
fn lines(reader: &mut impl BufRead, limit: usize) -> Result<Vec<u8>> {
    let mut data = vec![];
    let mut line = vec![];
    loop {
        line.clear();
        let n = reader
            .take((limit - data.len() + 4) as u64)
            .read_until(b'\n', &mut line)
            .map_err(io)?;
        if n == 0 {
            return Err("Ответ POP3 прерван".into());
        }
        if line == b".\r\n" {
            return Ok(data);
        }
        data.extend_from_slice(if line.starts_with(b"..") {
            &line[1..]
        } else {
            &line
        });
        if data.len() > limit {
            return Err("Превышен размер ответа POP3".into());
        }
    }
}
fn pop_in(a: &Account, pw: &str, wire: impl Read + Write, b: &mut Batch) -> Result<()> {
    let mut r = BufReader::new(wire);
    fn cmd(r: &mut BufReader<impl Read + Write>, text: &str) -> Result<String> {
        if !text.is_empty() {
            write!(r.get_mut(), "{text}\r\n").map_err(io)?
        }
        let mut reply = String::new();
        r.take(4096).read_line(&mut reply).map_err(io)?;
        if !reply.starts_with("+OK") {
            return Err("Ошибка POP3. Проверьте пароль приложения и поддержку UIDL".into());
        }
        Ok(reply)
    }
    cmd(&mut r, "")?;
    cmd(&mut r, &format!("USER {}", a.login))?;
    cmd(&mut r, &format!("PASS {pw}"))?;
    cmd(&mut r, "UIDL")?;
    let list = lines(&mut r, LIMIT)?;
    for line in String::from_utf8_lossy(&list).lines().rev() {
        if b.full() {
            break;
        }
        let Some((num, uid)) = line.split_once(' ') else {
            continue;
        };
        let num = num.parse::<u32>().map_err(|_| "Неверный номер POP3")?;
        let key = format!("pop:{uid}");
        if b.known.contains(&key) {
            continue;
        }
        let info = cmd(&mut r, &format!("LIST {num}"))?;
        if info
            .split_whitespace()
            .nth(2)
            .and_then(|v| v.parse::<usize>().ok())
            .is_none_or(|n| n > LIMIT)
        {
            b.skipped += 1;
            continue;
        }
        cmd(&mut r, &format!("RETR {num}"))?;
        b.add(key, &lines(&mut r, LIMIT)?)?;
    }
    let _ = cmd(&mut r, "QUIT");
    Ok(())
}
#[tauri::command]
pub async fn receive_mail(
    app: tauri::AppHandle,
    account: Account,
    known: Vec<String>,
    page: Option<ImapPage>,
) -> Result<Value> {
    let dir = using(app.state(), |p| Ok(p.path.clone()))?;
    tauri::async_runtime::spawn_blocking(move || {
        let pw = account.secret()?;
        let wire = connect(&account)?;
        let mut b = Batch {
            dir: &dir,
            known: known.into_iter().collect(),
            messages: vec![],
            size: 0,
            skipped: 0,
        };
        let progress = if account.protocol == "IMAP" {
            imap_in(&account, &pw, wire, &mut b, page.unwrap_or_default())?
        } else {
            pop_in(&account, &pw, wire, &mut b)?;
            Value::Null
        };
        Ok(json!({"progress":progress,"messages":b.messages,"skipped":b.skipped}))
    })
    .await
    .map_err(|_| "Ошибка приёма")?
}
#[derive(Deserialize)]
struct Part {
    #[serde(default)]
    inline: bool,
    id: Uuid,
    name: String,
}
#[derive(Deserialize)]
pub struct Letter {
    #[serde(default)]
    html: String,
    to: String,
    subject: String,
    body: String,
    parts: Vec<Part>,
    mid: String,
    parent: String,
}
fn compose(dir: &Path, a: &Account, m: Letter) -> Result<Message> {
    // Не допускаем переносов строк в полях заголовка, даже при пересылке внешнего письма.
    if [&m.subject, &m.mid, &m.to]
        .iter()
        .any(|v| v.chars().any(char::is_control))
        || m.parts.iter().any(|f| f.name.chars().any(char::is_control))
    {
        return Err("Проверьте адрес, тему и имена вложений".into());
    }
    let mut builder = Message::builder()
        .from(a.email.parse().map_err(|_| "Проверьте отправителя")?)
        .subject(m.subject)
        .message_id(Some(format!("<{}>", m.mid)));
    if !m.parent.is_empty()
        && !m
            .parent
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>'))
    {
        builder = builder.in_reply_to(format!("<{}>", m.parent))
    }
    for addr in m.to.split([',', ';']) {
        builder = builder.to(addr
            .trim()
            .parse()
            .map_err(|_| "Проверьте адрес получателя")?)
    }
    // Для клиентов без HTML сохраняем текстовую альтернативу. Картинки находятся внутри MIME-письма.
    let mut related = MultiPart::related().singlepart(SinglePart::html(m.html.clone()));
    let mut files = vec![];
    let mut total = 0;
    for f in m.parts {
        let path = part(dir, f.id);
        total += fs::metadata(&path).map_err(io)?.len();
        if total > LIMIT as u64 {
            return Err("Суммарный размер вложений больше 25 МБ".into());
        }
        if f.inline && !m.html.is_empty() {
            related = related.singlepart(Attachment::new_inline(f.id.to_string()).body(
                fs::read(path).map_err(io)?,
                ContentType::parse("image/png").unwrap(),
            ));
            continue;
        }
        files.push(Attachment::new(f.name).body(
            fs::read(path).map_err(io)?,
            ContentType::parse("application/octet-stream").unwrap(),
        ));
    }
    let mut multi = if m.html.is_empty() {
        MultiPart::mixed().singlepart(SinglePart::plain(m.body))
    } else {
        MultiPart::mixed().multipart(
            MultiPart::alternative()
                .singlepart(SinglePart::plain(m.body))
                .multipart(related),
        )
    };
    for file in files {
        multi = multi.singlepart(file)
    }
    builder
        .multipart(multi)
        .map_err(|_| "Проверьте поля письма".into())
}
#[tauri::command]
pub async fn send_mail(app: tauri::AppHandle, account: Account, letter: Letter) -> Result<()> {
    let dir = using(app.state(), |p| Ok(p.path.clone()))?;
    tauri::async_runtime::spawn_blocking(move || {
        let pw = account.secret()?;
        let msg = compose(&dir, &account, letter)?;
        let transport = if account.starttls {
            SmtpTransport::starttls_relay(&account.smtp)
        } else {
            SmtpTransport::relay(&account.smtp)
        };
        let smtp = transport
            .map_err(|_| "Ошибка TLS для SMTP")?
            .port(account.outport)
            .credentials(Credentials::new(account.login, pw))
            .timeout(Some(Duration::from_secs(30)))
            .build();
        smtp.send(&msg)
            .map_err(|_| "Нет подтверждения SMTP. Проверьте отправку на сервере перед повтором.")?;
        Ok(())
    })
    .await
    .map_err(|_| "Ошибка отправки")?
}

#[cfg(test)]
mod tests {
    use super::*;
    // Вместо сети подаём эталонный диалог и проверяем фактически записанные команды.
    struct Server {
        reply: std::io::Cursor<Vec<u8>>,
        sent: Vec<u8>,
    }
    impl Server {
        fn new(s: &str) -> Self {
            Self {
                reply: std::io::Cursor::new(s.as_bytes().to_vec()),
                sent: vec![],
            }
        }
        fn requests(&self) -> String {
            String::from_utf8_lossy(&self.sent).to_string()
        }
    }
    impl Read for Server {
        fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
            self.reply.read(&mut out[..1])
        }
    }
    impl Write for Server {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.sent.write(b)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    fn account() -> Account {
        Account {
            id: Uuid::new_v4(),
            email: "demo@example.invalid".into(),
            login: "demo".into(),
            protocol: "IMAP".into(),
            incoming: "imap.example.invalid".into(),
            smtp: "smtp.example.invalid".into(),
            port: 993,
            outport: 465,
            starttls: false,
        }
    }
    fn batch() -> Batch<'static> {
        Batch {
            dir: Path::new("."),
            messages: vec![],
            known: ["pop:old".into(), "imap:42:1".into()].into(),
            skipped: 0,
            size: 0,
        }
    }
    #[test]
    fn pop_keeps_originals_and_skips_known_ids() {
        let mut s = Server::new(
            "+OK\r\n+OK\r\n+OK\r\n+OK\r\n1 old\r\n2 new\r\n.\r\n+OK 2 50\r\n+OK\r\nSubject: Test\r\n\r\n..text\r\n.\r\n+OK\r\n",
        );
        let mut b = batch();
        pop_in(&account(), "sample", &mut s, &mut b).unwrap();
        assert_eq!(b.messages.len(), 1);
        assert_eq!(b.messages[0]["body"].as_str().unwrap().trim(), ".text");
        assert!(!s.requests().contains("DELE") && !s.requests().contains("RETR 1"));
        assert!(lines(&mut &b"test"[..], 2).is_err());
    }
    #[test]
    fn imap_folder_names_and_containers() {
        let mut s = Server::new(
            "* OK Ready\r\na1 OK Welcome\r\n* LIST (\\Noselect) \"/\" \"Group\"\r\n* LIST () \"/\" \"Group/&BB8EQAQ4BDIENQRC- &- Co\"\r\na2 OK Done\r\n* BYE End\r\na3 OK Done\r\n",
        );
        let rows = list_folders(&account(), "sample", &mut s).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1]["name"], "Group / Привет & Co");
        assert_eq!(rows[1]["depth"], 1);
        assert_eq!(rows[1]["raw"], "Group/&BB8EQAQ4BDIENQRC- &- Co");
    }
    #[test]
    fn imap_history_preserves_labels_and_cursor() {
        let raw = "Subject: Test\r\n\r\nsample";
        let reply = format!(
            "* OK Ready\r\na1 OK Welcome\r\n* 2 EXISTS\r\n* OK [UIDVALIDITY 42] UIDs\r\na2 OK Done\r\n* SEARCH 1 2\r\na3 OK Done\r\n* 2 FETCH (UID 2 RFC822.SIZE {})\r\na4 OK Done\r\n* 2 FETCH (UID 2 FLAGS (\\Seen) BODY[] {{{}}}\r\n{})\r\na5 OK Done\r\n* BYE End\r\na6 OK Done\r\n",
            raw.len(),
            raw.len(),
            raw
        );
        let mut b = batch();
        b.size = LIMIT - 1;
        let mut s = Server::new(&reply);
        let mut page = ImapPage {
            raw: "Group/Test".into(),
            ..Default::default()
        };
        let result = imap_in(&account(), "sample", &mut s, &mut b, page).unwrap();
        assert_eq!(result["remaining"], 1);
        assert_eq!(result["before"], 2);
        assert_eq!(b.messages[0]["read"], true);
        assert_eq!(b.messages[0]["remote"], "folder:Group/Test:42:2");
        page = ImapPage {
            raw: "Other".into(),
            before: Some(3),
            validity: Some(42),
            ..Default::default()
        };
        page.hashes
            .insert(b.messages[0]["hash"].as_str().unwrap().into());
        let mut s = Server::new(&reply);
        b.size = LIMIT - 1;
        let result = imap_in(&account(), "sample", &mut s, &mut b, page).unwrap();
        assert_eq!(result["links"][0]["remote"], "folder:Other:42:2");
        assert_eq!(b.messages.len(), 1);
        assert!(s.requests().contains("UID SEARCH UID 1:2"));
    }
    // Первый UID слишком большой, оставшиеся сервер возвращает в обратном порядке.
    #[test]
    fn imap_group_matches_uids_after_skip() {
        let raw = "Subject: Test\r\n\r\nsample";
        let reply = format!(
            "* OK Ready\r\na1 OK Welcome\r\n* 3 EXISTS\r\n* OK [UIDVALIDITY 13] UIDs\r\na2 OK Done\r\n* SEARCH 1 2 3\r\na3 OK Done\r\n* 1 FETCH (UID 1 RFC822.SIZE {0})\r\n* 2 FETCH (UID 2 RFC822.SIZE {0})\r\n* 3 FETCH (UID 3 RFC822.SIZE 30000000)\r\na4 OK Done\r\n* 1 FETCH (UID 1 BODY[] {{{0}}}\r\n{raw})\r\n* 2 FETCH (UID 2 BODY[] {{{0}}}\r\n{raw})\r\na5 OK Done\r\n* BYE End\r\na6 OK Done\r\n",
            raw.len()
        );
        let mut b = batch();
        let mut s = Server::new(&reply);
        let result = imap_in(&account(), "sample", &mut s, &mut b, ImapPage::default()).unwrap();
        assert_eq!(b.skipped, 1);
        assert_eq!(b.messages.len(), 1);
        assert_eq!(b.messages[0]["remote"], "imap:13:2");
        assert_eq!(result["links"][0]["remote"], "imap:13:1");
        assert_eq!(result["remaining"], 0);
        assert!(s.requests().contains("UID FETCH 2,1 (FLAGS BODY.PEEK[])"));
    }
    #[test]
    fn imap_reads_without_changing_flags() {
        let raw = "Subject: Test\r\n\r\nsample";
        let reply = format!(
            "* OK Ready\r\na1 OK Welcome\r\n* 2 EXISTS\r\n* OK [UIDVALIDITY 42] UIDs\r\na2 OK [READ-ONLY] Done\r\n* SEARCH 1 2\r\na3 OK Done\r\n* 2 FETCH (UID 2 RFC822.SIZE {})\r\na4 OK Done\r\n* 2 FETCH (UID 2 BODY[] {{{}}}\r\n{})\r\na5 OK Done\r\n* BYE End\r\na6 OK Done\r\n",
            raw.len(),
            raw.len(),
            raw
        );
        let mut s = Server::new(&reply);
        let mut b = batch();
        imap_in(&account(), "sample", &mut s, &mut b, ImapPage::default()).unwrap();
        assert_eq!(b.messages[0]["remote"], "imap:42:2");
        assert!(s.requests().contains("BODY.PEEK[]") && !s.requests().contains("FETCH 1 "));
    }
    #[test]
    fn smtp_mime_roundtrip() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let id = store_part(&dir, b"pim").unwrap();
        let msg = compose(
            &dir,
            &account(),
            Letter {
                html: String::new(),
                to: "recipient@example.invalid".into(),
                subject: "Тема письма".into(),
                body: "Содержимое".into(),
                parts: vec![Part {
                    inline: false,
                    id,
                    name: "Пример.txt".into(),
                }],
                mid: "id@example.invalid".into(),
                parent: "prev@example.invalid".into(),
            },
        )
        .unwrap();
        let result = parse(&dir, "key".into(), &msg.formatted()).unwrap();
        assert_eq!(result["subject"], "Тема письма");
        assert_eq!(result["parent"], "prev@example.invalid");
        assert_eq!(result["parts"][0]["name"], "Пример.txt");
        let saved = Uuid::parse_str(result["parts"][0]["id"].as_str().unwrap()).unwrap();
        assert_eq!(fs::read(part(&dir, saved)).unwrap(), b"pim");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn html_and_inline_image_roundtrip() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let id = store_part(&dir, b"image").unwrap();
        let letter = Letter {
            to: "contact@example.invalid".into(),
            subject: "Тест".into(),
            body: "Текст".into(),
            html: format!("<b>Текст</b><img src=\"cid:{id}\">"),
            parts: vec![Part {
                inline: true,
                id,
                name: "image.png".into(),
            }],
            mid: "id@example.invalid".into(),
            parent: String::new(),
        };
        let raw = compose(&dir, &account(), letter).unwrap().formatted();
        let message = parse(&dir, "test".into(), &raw).unwrap();
        assert!(message["html"].as_str().unwrap().contains("<b>Текст</b>"));
        assert_eq!(message["parts"][0]["cid"], id.to_string());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn invalid_settings_rejected() {
        let mut a = account();
        a.validate().unwrap();
        a.login.push('\n');
        assert!(a.validate().is_err());
    }
}
