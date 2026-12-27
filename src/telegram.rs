//! Личная сессия Telegram. Внешняя Native API DLL работает только в отдельном процессе.
//! Путь и отпечаток разрешённого файла берём из Windows, а не из импортированного профиля.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver},
    time::Duration,
};
const ERROR: &str = "Компонента Telegram не ответила. Проверьте версию x64 и настройки.";
fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn hash(path: &Path) -> Result<String> {
    Ok(files::checksum(
        Sha256::new().chain_update(fs::read(path).map_err(|_| ERROR)?),
    ))
}
fn write_line(w: &mut impl Write, v: &Value) -> Result<()> {
    writeln!(w, "{v}")
        .and_then(|_| w.flush())
        .map_err(|_| ERROR.into())
}

// ABI Native API на Windows x64. Три интерфейса компоненты имеют отдельные таблицы методов.
mod abi {
    use super::*;
    use std::{ffi::c_void, os::windows::ffi::OsStrExt, ptr::null_mut};
    type Ptr = *mut c_void;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LoadLibraryExW(path: *const u16, file: Ptr, flags: u32) -> Ptr;
        fn GetProcAddress(module: Ptr, name: *const u8) -> Ptr;
        fn GetProcessHeap() -> Ptr;
        fn HeapAlloc(heap: Ptr, flags: u32, size: usize) -> Ptr;
        fn HeapFree(heap: Ptr, flags: u32, block: Ptr) -> i32;
    }
    #[repr(C)]
    struct Variant {
        data: [u64; 5],
        elements: u32,
        kind: u16,
        pad: u16,
    }
    #[repr(C)]
    struct Interface {
        table: *const Ptr,
    }
    extern "system" fn no() -> usize {
        0
    }
    extern "system" fn yes() -> usize {
        1
    }
    extern "system" fn depth() -> usize {
        1024
    }
    extern "system" fn alloc(_: Ptr, p: *mut Ptr, n: u32) -> bool {
        // Память выделяет и освобождает одна куча, независимо от CRT библиотеки.
        unsafe {
            *p = HeapAlloc(GetProcessHeap(), 8, n as usize);
            !(*p).is_null()
        }
    }
    extern "system" fn free(_: Ptr, p: *mut Ptr) {
        unsafe {
            if !(*p).is_null() {
                HeapFree(GetProcessHeap(), 0, *p);
                *p = null_mut()
            }
        }
    }
    extern "system" fn event(_: Ptr, _source: Ptr, _name: Ptr, data: *const u16) -> bool {
        if data.is_null() {
            return false;
        }
        // Внешнее событие приходит в потоке компоненты. Скопировать строку нужно до возврата.
        let mut n = 0;
        unsafe {
            while n < 8_000_000 && *data.add(n) != 0 {
                n += 1
            }
            let line = String::from_utf16_lossy(std::slice::from_raw_parts(data, n));
            if let Ok(v) = serde_json::from_str::<Value>(&line)
                && (v.get("@extra").is_some()
                    || matches!(
                        s(&v, "@type"),
                        "updateMessageSendSucceeded" | "updateMessageSendFailed"
                    ))
            {
                let _ = write_line(&mut std::io::stdout().lock(), &v);
            }
        }
        true
    }
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }
    pub struct Component {
        lang: *mut *mut Ptr,
        send: i32,
    }
    impl Component {
        // Никаких путей из PATH. Разрешены каталог доверенной DLL и системные зависимости.
        pub fn open(path: &Path) -> Result<Self> {
            let file: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
            unsafe {
                let module = LoadLibraryExW(file.as_ptr(), null_mut(), 0x900);
                if module.is_null() {
                    return Err(ERROR.into());
                }
                let get = GetProcAddress(module, c"GetClassObject".as_ptr().cast());
                let names = GetProcAddress(module, c"GetClassNames".as_ptr().cast());
                if get.is_null() || names.is_null() {
                    return Err(ERROR.into());
                }
                let names: extern "system" fn() -> *const u16 = std::mem::transmute(names);
                let get: extern "system" fn(*const u16, *mut Ptr) -> i32 = std::mem::transmute(get);
                let mut obj = null_mut();
                get(names(), &mut obj);
                if obj.is_null() {
                    return Err(ERROR.into());
                }
                // Время жизни таблиц и объекта совпадает со временем жизни дочернего процесса.
                let manager = Box::leak(Box::new([no as Ptr, alloc as Ptr, free as Ptr]));
                let connection = Box::leak(Box::new([
                    no as Ptr,
                    yes as Ptr,
                    no as Ptr,
                    no as Ptr,
                    yes as Ptr,
                    yes as Ptr,
                    depth as Ptr,
                    event as Ptr,
                    no as Ptr,
                    yes as Ptr,
                    no as Ptr,
                    no as Ptr,
                ]));
                let table = *obj.cast::<*mut Ptr>();
                let set: extern "system" fn(Ptr, *mut Interface) -> bool =
                    std::mem::transmute(*table.add(2));
                let init: extern "system" fn(Ptr, *mut Interface) -> bool =
                    std::mem::transmute(*table.add(1));
                if !set(
                    obj,
                    Box::into_raw(Box::new(Interface {
                        table: manager.as_ptr(),
                    })),
                ) || !init(
                    obj,
                    Box::into_raw(Box::new(Interface {
                        table: connection.as_ptr(),
                    })),
                ) {
                    return Err(ERROR.into());
                }
                let lang = obj.cast::<*mut Ptr>().add(1);
                let find: extern "system" fn(Ptr, *const u16) -> i32 =
                    std::mem::transmute(*(*lang).add(10));
                let send = find(lang.cast(), wide("Отправить").as_ptr());
                let mode = find(lang.cast(), wide("УстановитьАсинхронныйРежим").as_ptr());
                if send < 0 || mode < 0 {
                    return Err(ERROR.into());
                }
                let component = Self { lang, send };
                component.call(
                    mode,
                    &mut Variant {
                        data: [1, 0, 0, 0, 0],
                        elements: 0,
                        kind: 11,
                        pad: 0,
                    },
                )?;
                Ok(component)
            }
        }
        fn call(&self, index: i32, arg: &mut Variant) -> Result<()> {
            // В таблице ILanguageExtenderBase определяем тип вызова до передачи параметра.
            unsafe {
                let table = *self.lang;
                let has: extern "system" fn(Ptr, i32) -> bool = std::mem::transmute(*table.add(14));
                let ok = if has(self.lang.cast(), index) {
                    let f: extern "system" fn(Ptr, i32, *mut Variant, *mut Variant, i32) -> bool =
                        std::mem::transmute(*table.add(16));
                    let mut out: Variant = std::mem::zeroed();
                    let ok = f(self.lang.cast(), index, &mut out, arg, 1);
                    if matches!(out.kind, 8 | 22 | 23) {
                        free(null_mut(), out.data.as_mut_ptr().cast())
                    }
                    ok
                } else {
                    let f: extern "system" fn(Ptr, i32, *mut Variant, i32) -> bool =
                        std::mem::transmute(*table.add(15));
                    f(self.lang.cast(), index, arg, 1)
                };
                if !ok {
                    return Err(ERROR.into());
                }
            }
            Ok(())
        }
        pub fn send(&self, line: &str) -> Result<()> {
            let buf = wide(line);
            self.call(
                self.send,
                &mut Variant {
                    data: [buf.as_ptr() as u64, (buf.len() - 1) as u64, 0, 0, 0],
                    elements: 0,
                    kind: 22,
                    pad: 0,
                },
            )
        }
    }
}
pub fn host() {
    // Протокол stdio доступен только запустившему процессу. В журналы команды не выводим.
    let mut lines = std::io::stdin().lock().lines();
    let Some(Ok(line)) = lines.next() else { return };
    let Ok(config) = serde_json::from_str::<Value>(&line) else {
        return;
    };
    let path = Path::new(s(&config, "dll"));
    if !path.is_absolute() || hash(path).ok().as_deref() != Some(s(&config, "hash")) {
        return;
    }
    let Ok(component) = abi::Component::open(path) else {
        return;
    };
    for line in lines.map_while(std::result::Result::ok) {
        if component.send(&line).is_err() {
            break;
        }
    }
}
struct Worker {
    child: Child,
    rx: Receiver<Value>,
    id: Uuid,
}
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
static WORKER: Mutex<Option<Worker>> = Mutex::new(None);
impl Worker {
    fn start(id: Uuid, config: &Value) -> Result<Self> {
        let mut child = Command::new(std::env::current_exe().map_err(io)?)
            .arg("--telegram-host")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(io)?;
        let stdout = child.stdout.take().ok_or(ERROR)?;
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Ok(v) = serde_json::from_str::<Value>(&line)
                    && tx.send(v).is_err()
                {
                    break;
                }
            }
        });
        let mut w = Self { child, rx, id };
        write_line(
            w.child.stdin.as_mut().ok_or(ERROR)?,
            &json!({"dll":config["dll"],"hash":config["hash"]}),
        )?;
        Ok(w)
    }
    fn call(&mut self, mut req: Value) -> Result<Value> {
        let token = Uuid::new_v4().to_string();
        req["@extra"] = json!(token);
        write_line(self.child.stdin.as_mut().ok_or(ERROR)?, &req)?;
        let end = std::time::Instant::now() + Duration::from_secs(30);
        let mut pending = None;
        loop {
            let v = self
                .rx
                .recv_timeout(end.saturating_duration_since(std::time::Instant::now()))
                .map_err(|_| ERROR)?;
            if pending.is_some() && v["old_message_id"].as_i64() == pending {
                if v["@type"] == "updateMessageSendSucceeded" {
                    return Ok(v["message"].clone());
                }
                return Err("Telegram не подтвердил отправку".into());
            }
            if v["@extra"] != token {
                continue;
            }
            if v["@type"] == "error" {
                return Err(format!(
                    "Telegram отклонил запрос ({}). Проверьте параметры и состояние входа.",
                    v["code"]
                ));
            }
            if v["@type"] == "message" && !v["sending_state"].is_null() {
                pending = v["id"].as_i64();
                continue;
            }
            return Ok(v);
        }
    }
}
fn state(w: &mut Worker, cfg: &Value, dir: &Path) -> Result<String> {
    let auth = w.call(json!({"@type":"getAuthorizationState"}))?;
    let kind = s(&auth, "@type");
    if kind == "authorizationStateWaitTdlibParameters" {
        let db = dir.join("telegram-session").join(w.id.to_string());
        fs::create_dir_all(&db).map_err(io)?;
        w.call(json!({"@type":"setTdlibParameters","database_directory":db,"files_directory":db.join("files"),"database_encryption_key":cfg["key"],"use_message_database":true,"use_chat_info_database":true,"api_id":cfg["apiId"],"api_hash":cfg["apiHash"],"system_language_code":"ru","device_model":"PIM Desktop","application_version":env!("CARGO_PKG_VERSION"),"system_version":"Windows"}))?;
        return Ok(s(&w.call(json!({"@type":"getAuthorizationState"}))?, "@type").to_string());
    }
    Ok(kind.to_string())
}
pub fn request(dir: &Path, r: Value) -> Result<Value> {
    let id = Uuid::parse_str(s(&r, "account")).map_err(|_| ERROR)?;
    let key = keyring::Entry::new("PIM/TelegramNative", &id.to_string()).map_err(|_| ERROR)?;
    let mut worker = WORKER.lock().map_err(|_| ERROR)?;
    let op = s(&r, "op");
    if op == "forget" {
        if let Some(w) = worker.as_mut().filter(|w| w.id == id) {
            if w.call(json!({"@type":"getAuthorizationState"}))?["@type"]
                == "authorizationStateReady"
            {
                w.call(json!({"@type":"logOut"}))?;
            }
            *worker = None;
        }
        crate::connectors::forget_key(&key)?;
        return Ok(Value::Null);
    }
    let mut cfg: Value = key
        .get_password()
        .ok()
        .and_then(|x| serde_json::from_str(&x).ok())
        .unwrap_or_default();
    if op == "check" && !s(&r, "dll").is_empty() {
        let dll = PathBuf::from(s(&r, "dll"));
        if !dll.is_absolute()
            || !dll
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("dll"))
            || !r["trusted"].as_bool().unwrap_or(false)
        {
            return Err(
                "Укажите полный путь к доверенной DLL x64 и подтвердите её источник".into(),
            );
        }
        let api_id = s(&r, "apiId")
            .parse::<u32>()
            .map_err(|_| "Введите api_id")?;
        if s(&r, "apiHash").is_empty() {
            return Err("Введите api_hash".into());
        }
        let secret = cfg["key"].as_str().map(str::to_owned).unwrap_or_else(|| {
            STANDARD.encode(
                [
                    Uuid::new_v4().as_bytes().as_slice(),
                    Uuid::new_v4().as_bytes().as_slice(),
                ]
                .concat(),
            )
        });
        cfg = json!({"dll":dll,"hash":hash(&dll)?,"apiId":api_id,"apiHash":r["apiHash"],"key":secret});
        key.set_password(&cfg.to_string()).map_err(|_| ERROR)?;
        *worker = None;
    }
    if cfg.is_null() {
        return Err("Настройте Telegram Native на этом компьютере".into());
    }
    if worker
        .as_mut()
        .is_none_or(|w| w.id != id || w.child.try_wait().ok().flatten().is_some())
    {
        *worker = Some(Worker::start(id, &cfg)?)
    }
    let w = worker.as_mut().ok_or(ERROR)?;
    let mut stage = state(w, &cfg, dir)?;
    if op == "auth" {
        let value = s(&r, "value");
        let req = match stage.as_str() {
            "authorizationStateWaitPhoneNumber" => {
                json!({"@type":"setAuthenticationPhoneNumber","phone_number":value})
            }
            "authorizationStateWaitCode" => json!({"@type":"checkAuthenticationCode","code":value}),
            "authorizationStateWaitPassword" => {
                json!({"@type":"checkAuthenticationPassword","password":value})
            }
            _ => return Ok(json!({"stage":stage})),
        };
        w.call(req)?;
        stage = state(w, &cfg, dir)?
    }
    if stage != "authorizationStateReady" {
        return Ok(json!({"stage":stage}));
    }
    if op == "check" || op == "auth" {
        let me = w.call(json!({"@type":"getMe"}))?;
        return Ok(json!({"stage":stage,"owner":me["id"].to_string(),"name":me["first_name"]}));
    }
    // Справочник чатов читаем только по запросу пользователя. История загружается после привязки.
    if op == "dialogs" {
        let list =
            w.call(json!({"@type":"getChats","chat_list":{"@type":"chatListMain"},"limit":40}))?;
        let mut dialogs = Vec::new();
        for chat in list["chat_ids"].as_array().into_iter().flatten() {
            if let Ok(v) = w.call(json!({"@type":"getChat","chat_id":chat})) {
                dialogs.push(json!({"peer":chat.to_string(),"name":v["title"]}));
            }
        }
        return Ok(json!({"dialogs":dialogs}));
    }
    let peer = s(&r, "peer")
        .parse::<i64>()
        .map_err(|_| "Укажите числовой chat_id Telegram")?;
    if op == "poll" {
        let data=w.call(json!({"@type":"getChatHistory","chat_id":peer,"from_message_id":0,"offset":0,"limit":50,"only_local":false}))?;
        let mut rows = vec![];
        for m in data["messages"].as_array().into_iter().flatten() {
            let content = &m["content"];
            let body = content["text"]["text"]
                .as_str()
                .or_else(|| content["caption"]["text"].as_str())
                .unwrap_or("[Вложение Telegram]");
            rows.push(json!({"remote":m["id"].to_string(),"peer":peer.to_string(),"at":m["date"],"incoming":m["is_outgoing"]!=true,"body":body}))
        }
        return Ok(json!({"rows":rows}));
    }
    if op != "send" {
        return Err(ERROR.into());
    }
    let mut ids = vec![];
    // TDLib берёт имя документа из пути. Даём файлу исходное имя только на время отправки.
    // Отдельный каталог исключает конфликт тёзок и перезапись файлов профиля.
    struct Upload(PathBuf);
    impl Drop for Upload {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
            if let Some(parent) = self.0.parent() {
                let _ = fs::remove_dir(parent);
            }
        }
    }
    let mut uploads = Vec::new();
    let mut parts = vec![];
    for f in r["parts"].as_array().into_iter().flatten() {
        let id = Uuid::parse_str(s(f, "id")).map_err(|_| ERROR)?;
        let name = s(f, "name");
        if !files::valid(name) {
            return Err("Проверьте имя вложения Telegram".into());
        }
        let tmp = dir.join(format!("telegram-upload-{}", Uuid::new_v4()));
        fs::create_dir(&tmp).map_err(io)?;
        let upload = Upload(tmp.join(name));
        fs::copy(mail::part(dir, id), &upload.0).map_err(io)?;
        parts.push(json!({"@type":"inputMessageDocument","document":{"@type":"inputFileLocal","path":upload.0}}));
        uploads.push(upload);
    }
    if !s(&r, "body").trim().is_empty() {
        parts.push(json!({"@type":"inputMessageText","text":{"@type":"formattedText","text":r["body"],"entities":[]}}))
    }
    for content in parts {
        let sent =
            w.call(json!({"@type":"sendMessage","chat_id":peer,"input_message_content":content}))?;
        ids.push(sent["id"].to_string())
    }
    Ok(json!({"ids":ids}))
}
