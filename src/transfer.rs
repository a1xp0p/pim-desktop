//! Перенос профиля. Рабочая папка не входит в обход, даже когда лежит внутри профиля.
use super::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::Read;

const ROOT: &[&str] = &[
    "categories.json",
    "people.json",
    "storage.json",
    "layout.json",
    "library.json",
    "records.json",
    "calendar.json",
    "services.json",
    "mail.json",
    "talk.json",
    "preferences.json",
    "ai.json",
    "links.json",
];
const DIRS: &[(&str, &str)] = &[
    ("tasks", ".json"),
    ("documents", ".json"),
    ("versions", ".json"),
    ("images", ".png"),
    ("mail-parts", ""),
];

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: u32,
    version: String,
    files: BTreeMap<String, String>,
}

// Только известные имена и канонические UUID. Путь из манифеста нельзя
// использовать для доступа к родительской папке или потоку NTFS.
fn allowed(key: &str) -> bool {
    if ROOT.contains(&key) {
        return true;
    }
    DIRS.iter().any(|(dir, ext)| {
        key.strip_prefix(&format!("{dir}/"))
            .and_then(|s| s.strip_suffix(ext))
            .is_some_and(|s| Uuid::parse_str(s).is_ok_and(|id| id.to_string() == s))
    })
}
fn local(dir: &Path) -> Result<()> {
    if !dir.is_absolute()
        || dir
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Укажите полный путь к существующей локальной папке".into());
    }
    #[cfg(windows)]
    if !matches!(dir.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
    {
        return Err("Нужна папка на локальном диске Windows".into());
    }
    for path in dir.ancestors() {
        files::check_dir(path)?
    }
    Ok(())
}
fn input(path: &Path) -> Result<File> {
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if !meta.is_file() || !files::normal(&meta) {
        return Err("Ссылки в профиле не поддерживаются".into());
    }
    File::open(path).map_err(io)
}
fn parse<T: DeserializeOwned>(path: &Path) -> Result<T> {
    serde_json::from_reader(input(path)?).map_err(|e| format!("Ошибка в {}: {e}", path.display()))
}
// Вложения читаем частями. Сверяем запись повторным чтением с диска.
fn digest(mut src: File, mut dst: Option<File>) -> Result<String> {
    let mut hash = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    loop {
        let n = src.read(&mut buf).map_err(io)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        if let Some(file) = &mut dst {
            file.write_all(&buf[..n]).map_err(io)?
        }
    }
    if let Some(file) = dst {
        file.sync_all().map_err(io)?
    }
    Ok(files::checksum(hash))
}
fn copy(src: &Path, dst: &Path, key: &str) -> Result<String> {
    if !allowed(key) {
        return Err(format!("Недопустимый элемент профиля: {key}"));
    }
    if let Some((dir, _)) = key.split_once('/') {
        files::check_dir(&src.join(dir))?;
        let folder = dst.join(dir);
        if !folder.exists() {
            fs::create_dir(&folder).map_err(io)?
        }
        files::check_dir(&folder)?;
    }
    let target = dst.join(key);
    let hash = digest(
        input(&src.join(key))?,
        Some(File::create_new(&target).map_err(io)?),
    )?;
    if digest(input(&target)?, None)? != hash {
        return Err(format!("Ошибка копирования {key}"));
    }
    if key.ends_with(".json") {
        parse::<Value>(&target)?;
    }
    Ok(hash)
}
// Синхронная команда выполняется в потоке окна, где WebView2 уже инициализировал COM.
#[tauri::command]
pub(super) fn choose_profile_folder(
    window: tauri::WebviewWindow,
    field: String,
) -> Result<Option<String>> {
    #[cfg(windows)]
    {
        use windows::Win32::{
            Foundation::{ERROR_CANCELLED, HWND},
            System::Com::*,
            UI::Shell::*,
        };
        use windows::core::HSTRING;
        let title = match field.as_str() {
            "exportDir" => "Куда сохранить копию профиля",
            "importDir" => "Выберите папку с pim-profile.json",
            "workDir" => "Выберите рабочую папку с файлами",
            _ => return Err("Неизвестное поле".into()),
        };
        let owner = window.hwnd().map_err(|e| e.to_string())?;
        // Диалог принадлежит окну PIM. Отмена сохраняет прежнее значение поля.
        let choose = || unsafe {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetTitle(&HSTRING::from(title))?;
            dialog.SetOptions(
                dialog.GetOptions()?
                    | FOS_PICKFOLDERS
                    | FOS_FORCEFILESYSTEM
                    | FOS_PATHMUSTEXIST
                    | FOS_DONTADDTORECENT,
            )?;
            if let Err(e) = dialog.Show(Some(HWND(owner.0))) {
                if e.code() == ERROR_CANCELLED.to_hresult() {
                    return Ok(None);
                }
                return Err(e);
            }
            let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let value = path.to_string();
            CoTaskMemFree(Some(path.0.cast()));
            Ok(Some(value?))
        };
        choose().map_err(|e| format!("Не удалось выбрать папку: {e}"))
    }
    #[cfg(not(windows))]
    Err("Введите путь вручную".into())
}

type Progress<'a> = dyn FnMut(&'static str, usize, usize) + 'a;

fn export(p: &Profile, parent: &Path, progress: &mut Progress<'_>) -> Result<PathBuf> {
    progress("Подготовка списка файлов", 0, 0);
    local(parent)?;
    let dest = fs::canonicalize(parent).map_err(io)?;
    for forbidden in [&p.path, &p.storage.root] {
        if forbidden.exists() && dest.starts_with(fs::canonicalize(forbidden).map_err(io)?) {
            return Err("Выберите каталог вне профиля и рабочей папки".into());
        }
    }
    if p.upload.is_some() || p.path.join("storage-move.json").exists() {
        return Err("Завершите операции с файлами перед экспортом".into());
    }
    let dir = parent.join(format!("PIM-{}-{}", now(), Uuid::new_v4().simple()));
    fs::create_dir(&dir).map_err(io)?;
    let mut keys = Vec::new();
    for &name in ROOT {
        if p.path.join(name).try_exists().map_err(io)? {
            keys.push(name.to_owned());
        }
    }
    for &(name, ext) in DIRS {
        let folder = p.path.join(name);
        if !folder.try_exists().map_err(io)? {
            continue;
        }
        files::check_dir(&folder)?;
        for entry in fs::read_dir(folder).map_err(io)? {
            let leaf = entry
                .map_err(io)?
                .file_name()
                .into_string()
                .map_err(|_| "Неверное имя")?;
            if !leaf.ends_with(ext) {
                continue;
            }
            let key = format!("{name}/{leaf}");
            if allowed(&key) {
                keys.push(key);
            }
        }
    }
    let mut files = BTreeMap::new();
    // У нового профиля единственный контакт «Я» ещё может быть только в памяти.
    let new_people = !keys.iter().any(|k| k == "people.json");
    let total = keys.len() + usize::from(new_people);
    progress(COPY_STAGE, 0, total);
    if new_people {
        let path = dir.join("people.json");
        save(&path, &p.people)?;
        files.insert("people.json".into(), digest(input(&path)?, None)?);
        progress(COPY_STAGE, files.len(), total);
    }
    for key in keys {
        let hash = copy(&p.path, &dir, &key)?;
        files.insert(key, hash);
        progress(COPY_STAGE, files.len(), total);
    }
    progress("Сохранение описания копии", total, total);
    // Незаконченный экспорт без манифеста нельзя принять за готовую копию.
    let manifest = Manifest {
        format: 1,
        version: env!("CARGO_PKG_VERSION").into(),
        files,
    };
    save(&dir.join("pim-profile.json"), &manifest)?;
    Ok(dir)
}
fn folder(base: &Path, id: Uuid) -> PathBuf {
    if id.is_nil() {
        base.join("profile")
    } else {
        base.join(format!("profile-{id}"))
    }
}
fn selection(base: &Path) -> Result<(Uuid, Option<Uuid>)> {
    let path = base.join("active-profile.json");
    if path.try_exists().map_err(io)? {
        parse(&path)
    } else {
        Ok((Uuid::nil(), None))
    }
}
pub(super) fn active(base: &Path) -> Result<PathBuf> {
    let (id, previous) = selection(base)?;
    let dir = folder(base, id);
    if previous.is_some() && !dir.join("categories.json").exists() {
        return Err("Не найден выбранный профиль. Проверьте active-profile.json".into());
    }
    Ok(dir)
}
// Проверяем независимую копию до переключения. Путь хранилища из чужого
// storage.json никогда не используем: берём каталог, выбранный на этом ПК.
fn import(p: &Profile, src: &Path, work: &Path, progress: &mut Progress<'_>) -> Result<Uuid> {
    progress("Чтение описания копии", 0, 0);
    local(src)?;
    let m: Manifest = parse(&src.join("pim-profile.json"))?;
    if m.format != 1 || ROOT[..3].iter().any(|k| !m.files.contains_key(*k)) {
        return Err("Неполный или несовместимый профиль PIM".into());
    }
    let id = Uuid::new_v4();
    let dir = folder(p.path.parent().ok_or("Нет папки профиля")?, id);
    fs::create_dir(&dir).map_err(io)?;
    let total = m.files.len();
    progress(COPY_STAGE, 0, total);
    for (i, (key, expected)) in m.files.into_iter().enumerate() {
        if copy(src, &dir, &key)? != expected {
            return Err(format!(
                "Не совпадает SHA-256: {key}. Профиль не переключён"
            ));
        }
        progress(COPY_STAGE, i + 1, total);
    }
    progress("Проверка настроек и данных профиля", total, total);
    let index = dir.join("storage.json");
    let mut storage: files::Storage = parse(&index)?;
    storage.root = if work.as_os_str().is_empty() {
        let root = dir.join("Файлы");
        fs::create_dir(&root).map_err(io)?;
        root
    } else {
        local(work)?;
        let root = fs::canonicalize(work).map_err(io)?;
        if root.starts_with(fs::canonicalize(src).map_err(io)?)
            || fs::canonicalize(src).map_err(io)?.starts_with(&root)
        {
            return Err("Папка экспорта не должна пересекаться с рабочей папкой".into());
        }
        work.to_owned()
    };
    replace(
        &index,
        &serde_json::to_vec_pretty(&storage).map_err(|e| e.to_string())?,
    )?;
    for (name, fields) in [
        ("mail", &["accounts", "messages", "rules"][..]),
        ("talk", &["messages"]),
        ("records", &["types", "items"]),
        ("library", &[]),
        ("preferences", &[]),
        ("ai", &[]),
    ] {
        let path = dir.join(format!("{name}.json"));
        if path.exists() {
            let data: Value = parse(&path)?;
            if !data.is_object() || fields.iter().any(|k| !data[*k].is_array()) {
                return Err(format!("Проверьте {name}.json"));
            }
        }
    }
    for name in ["services", "calendar", "links"] {
        let path = dir.join(format!("{name}.json"));
        if path.exists() {
            parse::<Vec<Value>>(&path)?;
        }
    }
    let check = Profile::open(dir)?;
    if !check.storage.error.is_empty() {
        return Err(check.storage.error);
    }
    Ok(id)
}
const COPY_STAGE: &str = "Копирование и проверка файлов";

#[tauri::command]
pub(super) async fn profile_transfer(
    app: tauri::AppHandle,
    action: String,
    path: String,
    work: String,
    layout: Value,
    progress: tauri::ipc::Channel<(&'static str, usize, usize)>,
) -> Result<Value> {
    // Дисковые операции и ожидание блокировки профиля не занимают поток интерфейса.
    tauri::async_runtime::spawn_blocking(move || {
        let mut last = std::time::Instant::now();
        let mut report = |stage, done, total| {
            // Для тысяч мелких файлов ограничиваем частоту сообщений, сохраняя границы этапов.
            if done == 0 || done == total || last.elapsed().as_millis() >= 100 {
                let _ = progress.send((stage, done, total));
                last = std::time::Instant::now();
            }
        };
        let restart = action == "import" || action == "previous";
        let result = using(app.state(), |p| {
            let base = p.path.parent().ok_or("Нет каталога приложения")?;
            let (current, previous) = selection(base)?;
            if p.self_test || folder(base, current) != p.path {
                return Err("Профиль изменён. Перезапустите PIM".into());
            }
            if restart || action == "export" {
                save(&p.path.join("layout.json"), &layout)?;
            }
            match action.as_str() {
                "info" => Ok(
                    json!({"path":p.path,"work":p.storage.root,"previous":previous.map(|id|folder(base,id))}),
                ),
                "export" => Ok(json!(export(p, Path::new(&path), &mut report)?)),
                "import" | "previous" => {
                    let id = if action == "import" {
                        import(p, Path::new(&path), Path::new(&work), &mut report)?
                    } else {
                        let id = previous.ok_or("Нет предыдущего профиля")?;
                        let dir = folder(base, id);
                        files::check_dir(&dir)?;
                        input(&dir.join("categories.json"))?;
                        Profile::open(dir)?;
                        id
                    };
                    report("Переключение профиля и перезапуск PIM", 0, 0);
                    save(&base.join("active-profile.json"), &(id, Some(current)))?;
                    Ok(Value::Null)
                }
                _ => Err("Неизвестная операция".into()),
            }
        })?;
        if restart {
            app.restart()
        }
        Ok(result)
    }).await.map_err(|e| e.to_string())?
}
// Геометрия применяется один раз при смене профиля, а не при каждом запуске.
pub(super) fn with_layout(p: &Profile) -> Result<Value> {
    let mut profile = serde_json::to_value(p).map_err(|e| e.to_string())?;
    let path = p.path.join("layout.json");
    if !p.self_test && path.exists() {
        profile["layout"] = parse(&path)?;
        profile["layoutId"] = json!(p.path.file_name().and_then(|s| s.to_str()));
    }
    Ok(profile)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn profile_roundtrip_and_integrity() {
        let base = std::env::temp_dir().join(format!("pim-transfer-{}", Uuid::new_v4()));
        let mut p = Profile::open(active(&base).unwrap()).unwrap();
        let note = p
            .save_note(notes::Edit {
                id: None,
                revision: 0,
                title: "Таблица".into(),
                cat: Uuid::nil(),
                body: vec![notes::Part::Block {
                    tag: "table".into(),
                    children: vec![],
                }],
                trash: false,
            })
            .unwrap();
        p.save_note(notes::Edit {
            id: Some(note.id),
            revision: 1,
            title: "Изменено".into(),
            cat: Uuid::nil(),
            body: vec![],
            trash: false,
        })
        .unwrap();
        let versions = format!("versions/{}.json", note.id);
        save(&p.path.join("library.json"),&json!({"templates":[{"name":"Форма","body":note.body}],"tags":{note.id.to_string():["Шаг"]},"reports":[{"schedule":"weekly"}],"operations":[{"kind":"backup"}]})).unwrap();
        let sentinel = p.storage.root.join("не копировать.txt");
        fs::write(&sentinel, b"private").unwrap();
        assert_eq!(p.index_disk().unwrap().0, 1);
        fs::write(p.path.join("records.json"), br#"{"types":[],"items":[]}"#).unwrap();
        let img = format!("images/{}.png", Uuid::new_v4());
        fs::write(p.path.join(&img), b"png").unwrap();
        // Проверяем содержимое новых реквизитов и общих двоичных вложений,
        // оставляя оригинал рабочего файла только в исходном каталоге.
        let storage: Value = parse(&p.path.join("storage.json")).unwrap();
        let file: Uuid = serde_json::from_value(storage["files"][0]["id"].clone()).unwrap();
        p.edit_entry(
            file,
            Uuid::nil(),
            "не копировать.txt".into(),
            false,
            Some("Метка".into()),
        )
        .unwrap();
        let part = Uuid::new_v4();
        fs::create_dir_all(p.path.join("mail-parts")).unwrap();
        let key = format!("mail-parts/{part}");
        fs::write(p.path.join(&key), b"abc").unwrap();
        let task = p
            .upsert(
                None,
                0,
                Fields {
                    name: "Тест".into(),
                    deal: true,
                    crm_stage: "Согласование".into(),
                    bitrix_id: "example.invalid/deal/42".into(),
                    work:json!({"estimate":75,"checklist":[{"text":"Шаг","done":true}],"time":[{"minutes":5}],"repeat":{"interval":2}}),
                    shared:Some(json!({"server":"https://team.invalid","revision":2,"queue":[{"comment":"Тест"}]})),
                    notify: vec![Uuid::nil()],
                    methods: [(Uuid::nil(), "local".into())].into(),
                    attachments: vec![Attachment {
                        id: part,
                        name: "a.txt".into(),
                        size: 3,
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
        for (file, value) in [
            (
                "calendar.json",
                json!([{"weekdays":[1,3],"taskId":task.id,"alerts":[{"alarm":30,"seen":0}],"methods":{"me":"local"},"until":"2027-01-31"}]),
            ),
            (
                "mail.json",
                json!({"accounts":[{"id":"demo","imapFolders":[{"raw":"Group/Test","name":"Group / Test","enabled":true,"id":"imap-demo"}]}],"messages":[{"remote":"imap:42:1","hash":"sample","sources":[{"remote":"folder:Group/Test:42:3","folder":"imap-demo"}],"flag":true,"category":Uuid::nil(),"recipients":["a@example.invalid"],"trackUntil":"2027-01-02","parts":[{"id":part,"name":"Пример.txt"}]}],"templates":[{"name":"Ответ","subject":"Тема","text":"Да"}],"rules":[{"enabled":false,"useFrom":true,"useSubject":false},{"markRead":true,"destination":"archive","task":false}]}),
            ),
            (
                "layout.json",
                json!({"pim.categoryOrder":"{}","pim.taskSize":"[700,600]"}),
            ),
        ] {
            save(&p.path.join(file), &value).unwrap();
        }
        p.edit_contact(
            Some(Uuid::nil()),
            "Я".into(),
            false,
            None,
            Some("Тест импорта".into()),
            Some(Uuid::nil()),
            Some(vec![ContactField {
                id: Uuid::new_v4(),
                label: "Вторая почта".into(),
                kind: "email".into(),
                channel: "email".into(),
                archived: false,
                value: "box@example.invalid".into(),
            }]),
        )
        .unwrap();
        save(
            &p.path.join("links.json"),
            &json!([{"a":task.id,"b":file,"relation":"Основание"}]),
        )
        .unwrap();
        save(
            &p.path.join("ai.json"),
            &json!({"messageToolsConfigured":true,"jobs":[{"id":"demo","mode":"daily","prompt":"Сводка","time":"09:00"}],"scenarios":["mail-onec-1"],"allowed":["mail_plan","mail_search_advanced"],"templates":[{"title":"Ответ","algorithm":"Кратко"}],"chats":[{"messages":[]},{"assignment":{"plan":{"sections":["Задачи"],"steps":["Сверить"],"checks":["task_statistics"],"facts":{"tasks":{"total":3}},"checked":["Задачи"],"pages":[{"name":"task_search","total":45,"next":10}]},"round":2,"clarifications":["За неделю"],"interrupted":{"tokens":70,"spend":0.001,"priced":true},"log":["Приостановлено"],"cancelled":false,"goal":"Разбери почту","start":0,"phase":"Ошибка","source":"demo","model":"test","scope":[],"category":"demo","allowed":["mail_search"],"files":0,"direct":false,"actions":[{"tool":"mail_create_folder","key":"demo","done":true,"receipt":"Создана папка"}]},"access":{"planned":true,"thread":{"key":"demo","title":"Тест","session":"local"},"messages":"local","work":true,"direct":false,"category":"demo","scope":["example"],"mailbox":{"id":"test","email":"a@example.invalid"}},"messages":[{"role":"user","content":"Старый вопрос"},{"role":"assistant","content":"Ответ"},{"role":"user","content":"Изменить","source":"demo","auto":true},{"role":"assistant","content":"Проверить","source":"demo","skills":["mcp-1c-data"],"local":[{"reason":"Тест"}],"trace":{"rows":["Пример"],"issues":0,"dropped":0},"outcome":"Отклонено","meter":{"spend":0.012,"steps":[{"input":120,"output":35,"inputCost":0.00018,"outputCost":0.00014,"parts":{"history":10}}]}}]}],"models":[{"steps":64,"context":32768,"economy":{"mode":"deep","tokens":50000,"priced":true,"input":1.5,"cached":0.2,"output":4,"money":0.5}}]}),
        )
        .unwrap();
        // Настройки MCP лежат рядом с профилем. Импорт не должен выдавать доступ к этим базам.
        let local_mcp = p.path.with_file_name(format!(
            "{}-mcp.json",
            p.path.file_name().unwrap().to_string_lossy()
        ));
        fs::write(&local_mcp, br#"{"bases":[{"name":"PrivateDemo"}]}"#).unwrap();
        let local_log = local_mcp.with_extension("log");
        fs::write(&local_log, b"legacy").unwrap();
        assert!(local_log.is_file());
        // Переносится публичная пара адреса и логина, без данных авторизации.
        let routes = [
            ("pimServer".to_string(), "https://team.invalid".to_string()),
            ("pimLogin".to_string(), "two".to_string()),
        ];
        p.contact(None, "Коллега".into(), false, Some(routes.clone().into()))
            .unwrap();
        assert!(
            p.contact(None, "Дубль".into(), false, Some(routes.clone().into()))
                .is_err()
        );
        // Настройки календаря, почты и сервера по-прежнему переносятся с профилем.
        save(
            &p.path.join("preferences.json"),
            &json!({"first":9,"last":20,"period":10,"pollSeconds":17,"channels":[{"method":"gram","receive":["-1001234567890"],"proxy":true},{"method":"queue"},{"method":"bitrix","account":"test","enabled":false}],"planning":{"week":[1,2],"buffer":12}}),
        )
        .unwrap();
        // Проверяем перенос как уже скачанного файла, так и отложенной загрузки Telegram.
        let discussion = json!({"messages":[
            {"channel":"telegram","remoteIds":["31"],"unread":true,"parts":[{"id":part,"name":"a.txt","size":3}]},
            {"channel":"telegram","remoteIds":["32"],"telegramFile":{"name":"photo.jpg","size":123},"parts":[]}
        ],"links":[{"task":task.id,"key":"test"}],"assistants":{"test":[{"role":"user","content":"Вопрос"}]},"drafts":{"test":{"text":"Текст","parts":[{"id":part,"name":"a.txt","size":3}]}}});
        save(&p.path.join("talk.json"), &discussion).unwrap();
        let mut exported = Vec::new();
        let snapshot = export(&p, &base, &mut |stage, done, total| {
            if stage == COPY_STAGE {
                exported.push((done, total))
            }
        })
        .unwrap();
        let manifest: Manifest = parse(&snapshot.join("pim-profile.json")).unwrap();
        let count = manifest.files.len();
        assert_eq!(
            exported,
            (0..=count).map(|i| (i, count)).collect::<Vec<_>>()
        );
        assert!(!snapshot.join(local_log.file_name().unwrap()).exists());
        assert!(!snapshot.join(local_mcp.file_name().unwrap()).exists());
        assert!(!snapshot.join("Файлы").exists());
        assert!(!snapshot.join("profile.lock").exists());
        let mut imported = Vec::new();
        let id = import(&p, &snapshot, Path::new(""), &mut |stage, done, total| {
            if stage == COPY_STAGE {
                imported.push((done, total))
            }
        })
        .unwrap();
        assert_eq!(imported, exported);
        let restored = folder(&base, id);
        let contacts: Vec<Person> = parse(&restored.join("people.json")).unwrap();
        assert_eq!(contacts[0].fields[0].value, "box@example.invalid");
        assert_eq!(
            parse::<Value>(&restored.join("talk.json")).unwrap(),
            discussion
        );
        let old: Person = serde_json::from_value(json!({"id":Uuid::nil(),"name":"Я"})).unwrap();
        assert!(old.fields.is_empty());
        assert_eq!(
            contacts
                .iter()
                .find(|c| c.name == "Коллега")
                .unwrap()
                .routes,
            routes.into()
        );
        assert!(local_mcp.exists());
        assert!(
            !restored
                .with_file_name(format!(
                    "{}-mcp.log",
                    restored.file_name().unwrap().to_string_lossy()
                ))
                .exists()
        );
        assert!(
            !restored
                .with_file_name(format!(
                    "{}-mcp.json",
                    restored.file_name().unwrap().to_string_lossy()
                ))
                .exists()
        );
        let prefs: Value = parse(&restored.join("preferences.json")).unwrap();
        assert_eq!(
            prefs,
            json!({"first":9,"last":20,"period":10,"pollSeconds":17,"channels":[{"method":"gram","receive":["-1001234567890"],"proxy":true},{"method":"queue"},{"method":"bitrix","account":"test","enabled":false}],"planning":{"week":[1,2],"buffer":12}})
        );
        assert_eq!(fs::read(restored.join(&img)).unwrap(), b"png");
        assert!(!restored.join("Файлы/не копировать.txt").exists());
        assert!(restored.join("records.json").exists());
        assert_eq!(
            parse::<Value>(&restored.join(versions)).unwrap()[0]["title"],
            "Таблица"
        );
        assert_eq!(
            fs::read(p.path.join("library.json")).unwrap(),
            fs::read(restored.join("library.json")).unwrap()
        );
        assert_eq!(fs::read(restored.join(&key)).unwrap(), b"abc");
        let copy: Task = parse(&restored.join(format!("tasks/{}.json", task.id))).unwrap();
        assert!(copy.fields.deal);
        assert_eq!(copy.fields.crm_stage, "Согласование");
        assert_eq!(copy.fields.bitrix_id, task.fields.bitrix_id);
        assert_eq!(copy.fields.attachments[0].id, part);
        assert_eq!(copy.fields.shared, task.fields.shared);
        assert_eq!(copy.fields.work, task.fields.work);
        assert_eq!(
            parse::<Value>(&restored.join("preferences.json")).unwrap()["pollSeconds"],
            17
        );
        assert_eq!(copy.fields.methods[&Uuid::nil()], "local");
        for name in [
            "calendar.json",
            "mail.json",
            "layout.json",
            "links.json",
            "ai.json",
            "people.json",
        ] {
            assert_eq!(
                fs::read(p.path.join(name)).unwrap(),
                fs::read(restored.join(name)).unwrap()
            );
        }
        let original: Value = parse(&p.path.join("storage.json")).unwrap();
        let blank: Value = parse(&restored.join("storage.json")).unwrap();
        assert_eq!(blank["files"], original["files"]);
        assert_eq!(blank["files"][0]["label"], "Метка");
        let connected = import(&p, &snapshot, &p.storage.root, &mut |_, _, _| {}).unwrap();
        let attached: Value = parse(&folder(&base, connected).join("storage.json")).unwrap();
        assert_eq!(attached, original);
        save(
            &base.join("active-profile.json"),
            &(connected, Some(Uuid::nil())),
        )
        .unwrap();
        assert_eq!(active(&base).unwrap(), folder(&base, connected));
        save(
            &base.join("active-profile.json"),
            &(Uuid::nil(), Some(connected)),
        )
        .unwrap();
        fs::write(snapshot.join("records.json"), b"{}").unwrap();
        assert!(import(&p, &snapshot, Path::new(""), &mut |_, _, _| {}).is_err());
        assert_eq!(active(&base).unwrap(), p.path);
        assert_eq!(fs::read(sentinel).unwrap(), b"private");
        assert!(!allowed("tasks/../../people.json"));
        drop(p);
        fs::remove_dir_all(base).unwrap()
    }
}
