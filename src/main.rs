#![windows_subsystem = "windows"]
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Manager, State};
use uuid::Uuid;
mod ai;
mod connectors;
mod data;
mod files;
mod library;
mod reader;
mod mail;
mod mcp;
mod messenger;
mod notes;
#[cfg(all(windows, target_arch = "x86_64"))]
mod telegram;
mod transfer;
mod updates;
mod voice;
use notes::Note;
type Result<T> = std::result::Result<T, String>;
fn now() -> i64 {
    time::OffsetDateTime::now_utc().unix_timestamp()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Change {
    at: i64,
    state: u8,
    trash: bool,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Attachment {
    id: Uuid,
    name: String,
    size: u64,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Fields {
    // Тип и этап независимы от статуса. В старых профилях все карточки — задачи.
    #[serde(default)]
    deal: bool,
    #[serde(default, rename = "crmStage")]
    crm_stage: String,
    // Источник нужен для повторного импорта даже после перемещения в корзину.
    #[serde(default, rename = "bitrixId", skip_serializing_if = "String::is_empty")]
    bitrix_id: String,
    // Расширения карточки локальны. Отсутствие поля допустимо для прежних профилей.
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    work: serde_json::Value,
    // Серверная редакция, история и очередь сохраняются атомарно вместе с карточкой.
    // Личные задачи старых профилей не получают сетевых атрибутов.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shared: Option<serde_json::Value>,
    #[serde(default)]
    notify: Vec<Uuid>,
    // Старые карточки открываются без вложений и с выбором канала по контакту.
    #[serde(default)]
    methods: std::collections::BTreeMap<Uuid, String>,
    #[serde(default)]
    attachments: Vec<Attachment>,
    name: String,
    #[serde(default)]
    assignee: Uuid,
    // В старых задачах постановщик по умолчанию — встроенный контакт «Я».
    #[serde(default)]
    requester: Uuid,
    // Текст остаётся доступен поиску и ИИ. Снимки хранятся отдельно от JSON.
    #[serde(default)]
    rich: String,
    cat: Uuid,
    state: u8,
    priority: u8,
    due: String,
    description: String,
    wait: String,
    result: String,
    star: bool,
    trash: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Task {
    id: Uuid,
    number: u32,
    revision: u32,
    schema: u8,
    created: i64,
    modified: i64,
    closed: Option<i64>,
    deleted: Option<i64>,
    history: Vec<Change>,
    #[serde(flatten)]
    fields: Fields,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Category {
    id: Uuid,
    name: String,
    parent: Option<Uuid>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct ContactField {
    id: Uuid,
    label: String,
    kind: String,
    value: String,
    #[serde(default)]
    channel: String,
    #[serde(default)]
    archived: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Person {
    // Первые адреса остаются в routes для старых уведомлений и назначений задач.
    #[serde(default)]
    fields: Vec<ContactField>,
    #[serde(default)]
    description: String,
    #[serde(default)]
    cat: Uuid,
    #[serde(default)]
    routes: std::collections::BTreeMap<String, String>,
    id: Uuid,
    name: String,
}

impl Task {
    // Read v1 without rewriting the original file until the next edit.
    fn upgrade(&mut self) -> Result<()> {
        if self.schema == 1 {
            let convert = |state: u8| {
                [0, 2, 4, 5, 6]
                    .get(state as usize)
                    .copied()
                    .ok_or("Недопустимый статус задачи")
            };
            self.fields.state = convert(self.fields.state)?;
            for event in &mut self.history {
                event.state = convert(event.state)?;
            }
            self.fields.assignee = Uuid::nil();
            self.schema = 2;
        }
        Ok(())
    }
}
#[derive(Serialize)]
struct Profile {
    self_test: bool,
    #[serde(skip)]
    mcp_access: Option<mcp::Selection>,
    tasks: Vec<Task>,
    notes: Vec<Note>,
    #[serde(skip)]
    storage: files::Storage,
    #[serde(skip)]
    upload: Option<files::Upload>,
    people: Vec<Person>,
    categories: Vec<Category>,
    recovered: Vec<String>,
    #[serde(skip)]
    path: PathBuf,
    #[serde(skip)]
    _lock: File,
}

fn io(e: std::io::Error) -> String {
    e.to_string()
}
fn replace(path: &Path, bytes: &[u8]) -> Result<()> {
    let temp = path.with_extension("tmp");
    let mut f = File::create(&temp).map_err(io)?;
    f.write_all(bytes).map_err(io)?;
    f.sync_all().map_err(io)?;
    drop(f);
    fs::rename(temp, path).map_err(io)
}
fn save<T: Serialize>(path: &Path, item: &T) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(item).map_err(|e| e.to_string())?;
    if path.try_exists().map_err(io)? {
        let old = fs::read(path).map_err(io)?;
        replace(&path.with_extension("bak"), &old)?;
    }
    replace(path, &bytes)
}
fn read<T: DeserializeOwned>(path: &Path, recovered: &mut Vec<String>) -> Result<T> {
    let data = fs::read(path).map_err(io)?;
    if let Ok(value) = serde_json::from_slice(&data) {
        return Ok(value);
    }
    let file = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let backup = fs::read(path.with_extension("bak")).map_err(|_| {
        format!("Повреждён {file}. Нет доступной резервной копии. Оригинал сохранён.")
    })?;
    let item = serde_json::from_slice(&backup)
        .map_err(|_| format!("Проверьте файлы {file} и его копию"))?;
    fs::copy(
        path,
        path.with_extension(format!("{}.damaged", Uuid::new_v4())),
    )
    .map_err(io)?;
    replace(path, &backup)?;
    recovered.push(file);
    Ok(item)
}
fn validate_categories(cats: &[Category], moved: Option<Uuid>) -> Result<()> {
    if cats
        .first()
        .is_none_or(|c| !c.id.is_nil() || c.parent.is_some())
    {
        return Err("Нет основной категории".into());
    }
    let mut ids = std::collections::HashSet::new();
    for c in cats {
        if c.name.trim().is_empty() || c.name.chars().count() > 80 || !ids.insert(c.id) {
            return Err("Проверьте название и уникальность категории".into());
        }
        let mut parent = c.parent;
        let mut seen = std::collections::HashSet::from([c.id]);
        while let Some(p) = parent {
            if !seen.insert(p) {
                return Err("Категория не может быть вложена в себя".into());
            }
            parent = cats
                .iter()
                .find(|x| x.id == p)
                .ok_or("Сначала перенесите вложенные категории")?
                .parent;
        }
        // Existing deep branches from 0.1.2 remain readable. Enforce the limit on the entire moved subtree.
        if seen.len() > 5 && moved.is_some_and(|id| seen.contains(&id)) {
            return Err(
                "Категория вместе с подкатегориями должна помещаться в пять уровней".into(),
            );
        }
    }
    Ok(())
}
impl Profile {
    fn open(path: PathBuf) -> Result<Self> {
        let dir = path.join("tasks");
        fs::create_dir_all(&dir).map_err(io)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path.join("profile.lock"))
            .map_err(io)?;
        lock.try_lock()
            .map_err(|_| "Профиль занят. Закройте другое окно PIM и повторите запуск.")?;
        let mut recovered = vec![];
        let index = path.join("categories.json");
        if !index.try_exists().map_err(io)? {
            if fs::read_dir(&dir).map_err(io)?.next().is_some()
                || index.with_extension("bak").exists()
            {
                return Err(
                    "Отсутствует categories.json. Восстановите справочник из копии.".into(),
                );
            }
            save(
                &index,
                &vec![Category {
                    id: Uuid::nil(),
                    name: "Разобрать".into(),
                    parent: None,
                }],
            )?;
        }
        let categories: Vec<Category> = read(&index, &mut recovered)?;
        validate_categories(&categories, None)?;
        let file = path.join("people.json");
        let people: Vec<Person> = if file.try_exists().map_err(io)? {
            read(&file, &mut recovered)?
        } else {
            vec![Person {
                fields: vec![],
                description: String::new(),
                cat: Uuid::nil(),
                routes: Default::default(),
                id: Uuid::nil(),
                name: "Я".into(),
            }]
        };
        if people
            .first()
            .is_none_or(|p| !p.id.is_nil() || p.name != "Я")
        {
            return Err("Проверьте справочник исполнителей".into());
        }
        let mut profile = Self {
            people,
            self_test: false,
            mcp_access: None,
            path,
            tasks: vec![],
            notes: vec![],
            storage: files::Storage::default(),
            upload: None,
            categories,
            recovered,
            _lock: lock,
        };
        for entry in fs::read_dir(dir).map_err(io)? {
            let path = entry.map_err(io)?.path();
            if !path.extension().is_some_and(|s| s == "json") {
                continue;
            }
            let mut task: Task = read(&path, &mut profile.recovered)?;
            task.upgrade()?;
            if task.schema != 2
                || profile.task_path(task.id) != path
                || task.history.iter().any(|e| e.state > 6)
            {
                return Err(format!(
                    "Неверная версия или идентификатор задачи № {}",
                    task.number
                ));
            }
            profile.validate(&task.fields)?;
            profile.tasks.push(task)
        }
        profile.load_notes()?;
        // Недоступный диск с файлами не должен блокировать заметки и задачи.
        profile.init_storage();
        Ok(profile)
    }
    fn task_path(&self, id: Uuid) -> PathBuf {
        self.path.join("tasks").join(format!("{id}.json"))
    }
    fn validate(&self, f: &Fields) -> Result<()> {
        if f.name.trim().is_empty() || f.name.chars().count() > 200 {
            return Err("Укажите название до 200 символов".into());
        }
        if f.crm_stage.chars().count() > 120 || f.bitrix_id.len() > 256 {
            return Err("Проверьте этап CRM и идентификатор источника".into());
        }
        if f.state > 6
            || !self.people.iter().any(|p| p.id == f.assignee)
            || !self.people.iter().any(|p| p.id == f.requester)
            || f.notify
                .iter()
                .any(|id| !self.people.iter().any(|p| p.id == *id))
            || f.priority > 2
            || !self.categories.iter().any(|c| c.id == f.cat)
        {
            return Err("Проверьте реквизиты задачи".into());
        }
        if !f.due.is_empty() {
            time::Date::parse(
                &f.due,
                time::macros::format_description!("[year]-[month]-[day]"),
            )
            .map_err(|_| "Укажите корректную дату")?;
        }
        Ok(())
    }
    // Проверяем отдельно иерархию и порядок работ. Итеративный обход защищает
    // от зацикливания в том числе при открытии ранее импортированной структуры.
    fn validate_links(&self, id: Uuid, w: &serde_json::Value) -> Result<()> {
        use std::collections::HashSet;
        for key in ["parent", "deps"] {
            let targets = |work: &serde_json::Value| -> Result<Vec<Uuid>> {
                let values = if key == "parent" {
                    work[key]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .into_iter()
                        .collect::<Vec<_>>()
                } else {
                    work[key]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|x| x.as_str())
                        .collect()
                };
                values
                    .into_iter()
                    .map(|s| Uuid::parse_str(s).map_err(|_| "Неверная ссылка задачи".to_string()))
                    .collect()
            };
            let mut queue = targets(w)?;
            let mut seen = HashSet::new();
            while let Some(next) = queue.pop() {
                if next == id {
                    return Err("Циклическая связь задач".into());
                }
                if seen.insert(next) {
                    let t = self
                        .tasks
                        .iter()
                        .find(|t| t.id == next)
                        .ok_or("Связанная задача не найдена")?;
                    queue.extend(targets(&t.fields.work)?);
                }
            }
        }
        Ok(())
    }
    fn upsert(&mut self, id: Option<Uuid>, revision: u32, mut fields: Fields) -> Result<Task> {
        fields.name = fields.name.trim().to_owned();
        fields.crm_stage = fields.crm_stage.trim().to_owned();
        self.validate(&fields)?;
        if id.is_none()
            && !fields.bitrix_id.is_empty()
            && self
                .tasks
                .iter()
                .any(|t| t.fields.bitrix_id == fields.bitrix_id)
        {
            return Err("Карточка Bitrix24 уже импортирована".into());
        }
        let at = now();
        let mut task = if let Some(id) = id {
            let t = self
                .tasks
                .iter()
                .find(|t| t.id == id)
                .ok_or("Задача не найдена")?;
            if revision != t.revision {
                return Err("Задача уже изменена. Проверьте текущую версию.".into());
            }
            fields.bitrix_id.clone_from(&t.fields.bitrix_id);
            t.clone()
        } else {
            let number = self
                .tasks
                .iter()
                .map(|t| t.number)
                .max()
                .unwrap_or(0)
                .checked_add(1)
                .ok_or("Нет свободных номеров")?;
            Task {
                id: Uuid::new_v4(),
                number,
                schema: 2,
                revision: 0,
                created: at,
                modified: at,
                closed: None,
                deleted: None,
                history: vec![],
                fields: Fields::default(),
            }
        };
        if task.revision == 0
            || fields.state != task.fields.state
            || fields.trash != task.fields.trash
        {
            task.history.push(Change {
                at,
                state: fields.state,
                trash: fields.trash,
            });
        }
        task.closed = if fields.state >= 5 {
            Some(task.closed.unwrap_or(at))
        } else {
            None
        };
        task.deleted = if fields.trash {
            Some(task.deleted.unwrap_or(at))
        } else {
            None
        };
        self.validate_links(task.id, &fields.work)?;
        task.modified = at;
        task.fields = fields;
        task.revision += 1;
        save(&self.task_path(task.id), &task)?;
        if let Some(old) = self.tasks.iter_mut().find(|t| t.id == task.id) {
            *old = task.clone()
        } else {
            self.tasks.push(task.clone())
        }
        Ok(task)
    }
    #[cfg(test)]
    fn person(&mut self, id: Option<Uuid>, name: String, remove: bool) -> Result<Vec<Person>> {
        self.contact(id, name, remove, None)
    }
    #[cfg(test)]
    fn contact(
        &mut self,
        id: Option<Uuid>,
        name: String,
        remove: bool,
        routes: Option<std::collections::BTreeMap<String, String>>,
    ) -> Result<Vec<Person>> {
        self.edit_contact(id, name, remove, routes, None, None, None)
    }
    #[allow(clippy::too_many_arguments)]
    fn edit_contact(
        &mut self,
        id: Option<Uuid>,
        name: String,
        remove: bool,
        routes: Option<std::collections::BTreeMap<String, String>>,
        description: Option<String>,
        cat: Option<Uuid>,
        fields: Option<Vec<ContactField>>,
    ) -> Result<Vec<Person>> {
        if cat.is_some_and(|id| !self.categories.iter().any(|c| c.id == id)) {
            return Err("Категория не найдена".into());
        }
        let mut people = self.people.clone();
        // Логин уникален только в пределах сервера. Проверяем до записи всего справочника.
        if !remove && let Some(values) = &routes {
            match (values.get("pimServer"), values.get("pimLogin")) {
                (Some(server), Some(login)) if !server.is_empty() && !login.is_empty() => {
                    if people.iter().any(|other| {
                        Some(other.id) != id
                            && other.routes.get("pimServer") == Some(server)
                            && other.routes.get("pimLogin") == Some(login)
                    }) {
                        return Err("Аккаунт PIM уже привязан к другому контакту".into());
                    }
                }
                (None, None) => {}
                _ => return Err("Для привязки нужны сервер и логин PIM".into()),
            }
        }
        let name_for_routes = name.trim().to_owned();
        let name = name.trim().to_owned();
        if id == Some(Uuid::nil()) && (remove || name != "Я") {
            return Err("Исполнитель «Я» системный".into());
        }
        if remove {
            let id = id.ok_or("Выберите исполнителя")?;
            if self.tasks.iter().any(|t| {
                t.fields.assignee == id || t.fields.requester == id || t.fields.notify.contains(&id)
            }) {
                return Err("У исполнителя есть задачи, в том числе в корзине".into());
            }
            // Не оставляем ссылок на отсутствующего участника встречи или владельца сервиса.
            for file in ["calendar.json", "services.json", "talk.json"] {
                let path = self.path.join(file);
                if !path.try_exists().map_err(io)? {
                    continue;
                }
                let mut content = fs::read_to_string(path).map_err(io)?;
                if file == "talk.json" {
                    // Просмотр карточки запоминает адрес и создаёт пустой редактор.
                    // Это не переписка. Любое содержимое, вложение или связь блокирует удаление.
                    let mut talk: serde_json::Value =
                        serde_json::from_str(&content).map_err(|_| "Проверьте журнал переписки")?;
                    if let Some(obj) = talk.as_object_mut() {
                        obj.remove("last");
                        obj.remove("choices");
                        if let Some(drafts) = obj.get_mut("drafts").and_then(|v| v.as_object_mut())
                        {
                            drafts.retain(|_, v| {
                                v["text"] != ""
                                    || v["parts"].as_array().is_none_or(|a| !a.is_empty())
                                    || v["subject"].as_str().is_some_and(|s| !s.is_empty())
                            });
                        }
                        if let Some(history) =
                            obj.get_mut("assistants").and_then(|v| v.as_object_mut())
                        {
                            history.retain(|_, v| v.as_array().is_none_or(|a| !a.is_empty()));
                        }
                    }
                    content = talk.to_string();
                }
                if content.contains(&id.to_string()) {
                    return Err("Контакт используется в событиях, переписке или ИТ-сервисах".into());
                }
            }
            people.retain(|p| p.id != id);
        } else {
            if name.is_empty()
                || name.chars().count() > 80
                || people
                    .iter()
                    .any(|p| Some(p.id) != id && p.name.to_lowercase() == name.to_lowercase())
            {
                return Err("Введите уникальное имя длиной до 80 символов".into());
            }
            if let Some(id) = id {
                people
                    .iter_mut()
                    .find(|p| p.id == id)
                    .ok_or("Исполнитель не найден")?
                    .name = name;
            } else {
                people.push(Person {
                    fields: vec![],
                    description: String::new(),
                    cat: Uuid::nil(),
                    routes: Default::default(),
                    id: Uuid::new_v4(),
                    name,
                });
            }
        }
        if !remove && let Some(person) = people.iter_mut().find(|p| p.name == name_for_routes) {
            if let Some(v) = fields {
                let mut ids = std::collections::HashSet::new();
                if v.iter().any(|f| {
                    !ids.insert(f.id) || f.label.trim().is_empty() || f.value.trim().is_empty()
                }) {
                    return Err("Проверьте названия и значения полей контакта".into());
                }
                person.fields = v;
            }
            if let Some(v) = routes {
                person.routes = v
            }
            if let Some(v) = cat {
                person.cat = v
            }
            if let Some(v) = description {
                person.description = v
            }
        }
        save(&self.path.join("people.json"), &people)?;
        self.people = people.clone();
        Ok(people)
    }
    fn edit_category(
        &mut self,
        id: Option<Uuid>,
        name: String,
        parent: Option<Uuid>,
        remove: bool,
    ) -> Result<Vec<Category>> {
        let mut cats = self.categories.clone();
        let key = id.unwrap_or_else(Uuid::new_v4);
        let name = name.trim().to_string();
        if remove {
            mail::check_category(self, key)?;
            if self.people.iter().any(|p| p.cat == key) {
                return Err("Категория используется контактами".into());
            }
            if self.notes.iter().any(|note| note.cat == key) {
                return Err("Категория используется заметками, включая удалённые".into());
            }
            if key.is_nil() || self.tasks.iter().any(|t| t.fields.cat == key) {
                return Err(
                    "Категория системная или используется задачами, в том числе в корзине".into(),
                );
            }
            cats.retain(|c| c.id != key)
        } else {
            if cats.iter().any(|c| {
                c.id != key && c.parent == parent && c.name.to_lowercase() == name.to_lowercase()
            }) {
                return Err("Категория уже существует".into());
            }
            let c = Category {
                id: key,
                name,
                parent,
            };
            if id.is_some() {
                *cats
                    .iter_mut()
                    .find(|x| x.id == key)
                    .ok_or("Нет категории")? = c
            } else {
                cats.push(c)
            }
        }
        validate_categories(&cats, Some(key))?;
        // Изменяем дерево на диске и JSON как одну восстанавливаемую операцию.
        self.sync_categories(&cats, key)?;
        self.categories = cats.clone();
        Ok(cats)
    }
}
type Store = Mutex<Result<Profile>>;
fn using<T>(store: State<Store>, f: impl FnOnce(&mut Profile) -> Result<T>) -> Result<T> {
    let mut guard = store.lock().map_err(|_| "Ошибка профиля")?;
    f(guard.as_mut().map_err(|e| e.clone())?)
}
#[tauri::command]
fn load(store: State<Store>) -> Result<serde_json::Value> {
    using(store, |p| {
        let mut data = transfer::with_layout(p)?;
        // Сетевой сценарий самопроверки включается явно и только для localhost.
        if p.self_test
            && let Ok(port) = std::env::var("PIM_TEST_PORT")
                .unwrap_or_default()
                .parse::<u16>()
        {
            data["test_port"] = port.into();
            data["test_phase"] = std::env::var("PIM_TEST_PHASE").unwrap_or_default().into();
        }
        Ok(data)
    })
}
#[tauri::command]
fn write_task(
    store: State<Store>,
    id: Option<Uuid>,
    revision: u32,
    fields: Fields,
) -> Result<Task> {
    using(store, |p| p.upsert(id, revision, fields))
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn person(
    fields: Option<Vec<ContactField>>,
    description: Option<String>,
    cat: Option<Uuid>,
    store: State<Store>,
    routes: Option<std::collections::BTreeMap<String, String>>,
    id: Option<Uuid>,
    name: String,
    remove: bool,
) -> Result<Vec<Person>> {
    using(store, |p| {
        p.edit_contact(id, name, remove, routes, description, cat, fields)
    })
}
// Секрет привязан к случайному идентификатору учётной записи, а не к изменяемому URL.
#[tauri::command]
fn service_secret(id: Uuid, action: String, value: Option<String>) -> Result<String> {
    #[cfg(windows)]
    {
        let entry = keyring::Entry::new("PIM IT Services", &id.to_string())
            .map_err(|_| "Недоступно хранилище Windows")?;
        match action.as_str() {
            "read" => {
                return entry
                    .get_password()
                    .map_err(|_| "Пароль недоступен в этом профиле Windows".into());
            }
            "save" => entry
                .set_password(&value.ok_or("Введите пароль")?)
                .map_err(|_| "Не удалось сохранить пароль")?,
            "remove" => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => (),
                _ => return Err("Не удалось удалить пароль".into()),
            },
            _ => return Err("Неизвестная операция".into()),
        }
        Ok(String::new())
    }
    #[cfg(not(windows))]
    Err("Нужно хранилище Windows".into())
}
#[tauri::command]
fn category(
    store: State<Store>,
    id: Option<Uuid>,
    name: String,
    parent: Option<Uuid>,
    remove: bool,
) -> Result<Vec<Category>> {
    using(store, |p| p.edit_category(id, name, parent, remove))
}
#[tauri::command]
fn test_inventory_code(store: State<Store>, code: Uuid) -> Result<()> {
    // Только изолированный тестовый профиль. Путь задаёт приложение, не WebView.
    using(store, |p| {
        if !p.self_test || !std::env::var("PIM_TEST_PHASE").unwrap_or_default().starts_with("inventory:send:") {
            return Err("Не запущен тест ИТ-агента".into());
        }
        fs::write(p.path.join("inventory-test.code"), code.to_string()).map_err(io)
    })
}
#[tauri::command]
fn finish_test(app: tauri::AppHandle, store: State<Store>, message: String) -> Result<()> {
    using(store, |p| {
        if !p.self_test {
            return Err("Обычный профиль".into());
        }
        fs::write(p.path.join("result.txt"), &message).map_err(io)
    })?;
    app.exit(if message == "OK" { 0 } else { 1 });
    Ok(())
}
// Внешние ссылки открываем в браузере без интерпретатора команд и без доступа к IPC окна PIM.
#[tauri::command]
fn open_web_link(address: String) -> Result<()> {
    let url = reqwest::Url::parse(&address).map_err(|_| "Некорректная ссылка")?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Разрешены только веб-ссылки без учётных данных".into());
    }
    #[cfg(windows)]
    {
        let wide: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
        // Строка завершается нулём и живёт до возврата ShellExecuteW.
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
    Err("Не удалось открыть браузер".into())
}
fn main() {
    #[cfg(all(windows, target_arch = "x86_64"))]
    if std::env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--telegram-host")
    {
        telegram::host();
        return;
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--apply-update")
    {
        if updates::replace().is_err() {
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .setup(|app| {
            let testing = std::env::args_os().any(|arg| arg == "--self-test");
            let base = app.path().app_local_data_dir()?;
            let path = if testing {
                // Два прохода с одним UUID проверяют перезапуск на одних данных.
                // Не принимаем путь извне, чтобы тест не затронул рабочий профиль.
                let mut dir = base.join("self-test");
                if let Some(run) = std::env::var_os("PIM_TEST_RUN") {
                    dir.push(Uuid::parse_str(&run.to_string_lossy())?.to_string());
                }
                Ok(dir)
            } else {
                transfer::active(&base)
            };
            let profile = path.and_then(Profile::open).map(|mut p| {
                p.self_test = testing;
                p
            });
            // Скрытое окно не сможет показать ошибку открытия тестового профиля.
            if testing && profile.is_err() {
                return Err("Не удалось открыть профиль самопроверки".into());
            }
            app.manage(Mutex::new(profile));
            app.manage(ai::Session::default());
            app.manage(messenger::Messenger::default());
            let win = app.get_webview_window("main").unwrap();
            win.set_title(&format!(
                "PIM {}  ·  {}",
                env!("CARGO_PKG_VERSION"),
                env!("PIM_DATE")
            ))?;
            if testing
                && win.title()?
                    != concat!("PIM ", env!("CARGO_PKG_VERSION"), "  ·  ", env!("PIM_DATE"))
            {
                return Err("Заголовок окна не соответствует сборке".into());
            }
            if !testing {
                // Разворачиваем окно перед показом, чтобы сохранить панель задач и кнопку восстановления.
                win.maximize()?;
                win.show()?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            voice::dictate,
            load,
            messenger::messenger,
            ai::mobile::ai_mobile,
            connectors::channel_request,
            data::change_selection,
            data::remove_branch,
            transfer::choose_profile_folder,
            transfer::profile_transfer,
            write_task,
            mcp::mcp_access,
            ai::ai_load,
            ai::ai_save,
            ai::ai_profile,
            ai::ai_tools,
            ai::ai_ask,
            ai::work::ai_work_result,
            ai::ai_preview,
            ai::ai_cases,
            ai::ai_cancel,
            ai::ai_decide,
            mail::alarm_attention,
            mail::agenda_load,
            mail::agenda_save,
            mail::mail_secret,
            mail::mail_part,
            mail::open_part,
            mail::get_part,
            mail::imap_folders,
            mail::receive_mail,
            mail::send_mail,
            files::file_list,
            files::index_files,
            service_secret,
            files::begin_upload,
            files::append_chunk,
            files::finish_upload,
            files::abort_upload,
            files::change_file,
            files::show_file,
            files::preview_file,
            files::file_to_mail,
            files::set_storage,
            library::library_totals,
            library::library_read,
            library::read_image,
            notes::note_versions,
            notes::write_note,
            open_web_link,
            updates::latest_release,
            updates::prepare_update,
            updates::install_update,
            notes::store_image,
            notes::load_image,
            person,
            category,
            test_inventory_code,
            finish_test
        ])
        .run(tauri::generate_context!())
        .expect("PIM");
}

#[cfg(test)]
mod tests;
