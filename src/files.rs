//! Файлы лежат в обычных папках, а их карточки ссылаются на категорию по UUID.
//! Поэтому переименование ветки не требует переписывать все карточки.
use super::*;
use sha2::{Digest, Sha256};
use std::io::{BufReader, Read};
use tauri::ipc::{InvokeBody, Request, Response};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub(super) struct Entry {
    #[serde(default)]
    in_root: bool,
    id: Uuid,
    cat: Uuid,
    // На диске остаётся title. Метка меняется без перемещения файла.
    #[serde(default)]
    label: String,
    title: String,
    created: i64,
    modified: i64,
    size: u64,
    hash: String,
    trash: bool,
    #[serde(default, skip_deserializing)]
    missing: bool,
    #[serde(default, skip_deserializing)]
    changed: bool,
    #[serde(default, skip_deserializing)]
    path: String,
}
#[derive(Default, Serialize, Deserialize, Clone)]
pub(super) struct Storage {
    pub(super) root: PathBuf,
    files: Vec<Entry>,
    #[serde(default, skip_deserializing)]
    pub(super) error: String,
}
pub(super) struct Upload {
    token: Uuid,
    cat: Uuid,
    name: String,
    size: u64,
    written: u64,
    temp: PathBuf,
    file: Option<File>,
    digest: Sha256,
}
impl Drop for Upload {
    fn drop(&mut self) {
        // Незавершённая передача не должна оставлять файл под окончательным именем.
        self.file.take();
        let _ = fs::remove_file(&self.temp);
    }
}

// Не даём имени файла превратиться в путь, поток NTFS или имя устройства Windows.
pub(super) fn valid(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim().to_uppercase();
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !["COM", "LPT"].iter().any(|x| {
            stem.strip_prefix(x)
                .is_some_and(|s| s.chars().count() == 1 && "0123456789¹²³".contains(s))
        })
        && name.encode_utf16().count() <= 255
}
fn directory(root: &Path, cats: &[Category], id: Uuid) -> Result<PathBuf> {
    let mut parts = vec![];
    let mut parent = Some(id);
    while let Some(key) = parent {
        let cat = cats
            .iter()
            .find(|c| c.id == key)
            .ok_or("Категория не найдена")?;
        // Ранее категории могли содержать двоеточие и другие запрещённые символы.
        // Для них используем однозначный каталог, сохраняя исходное название в интерфейсе.
        parts.push(if valid(&cat.name) && !cat.name.starts_with("~pim-") {
            cat.name.clone()
        } else {
            format!("~pim-{}", cat.id)
        });
        parent = cat.parent;
        if parts.len() > cats.len() {
            return Err("Проверьте дерево категорий".into());
        }
    }
    Ok(parts
        .into_iter()
        .rev()
        .fold(root.to_owned(), |p, c| p.join(c)))
}
pub(super) fn normal(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !meta.file_type().is_symlink()
}
// Проверяем каждую папку до создания следующей. Ссылки и точки соединения
// могли бы незаметно перенаправить запись за пределы хранилища.
pub(super) fn check_dir(path: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if !meta.is_dir() || !normal(&meta) {
        return Err(format!("Недопустимый каталог: {}", path.display()));
    }
    Ok(())
}
fn ensure(root: &Path, dir: &Path) -> Result<()> {
    check_dir(root)?;
    let mut here = root.to_path_buf();
    for component in dir
        .strip_prefix(root)
        .map_err(|_| "Путь вне хранилища")?
        .components()
    {
        if !matches!(component, std::path::Component::Normal(_)) {
            return Err("Недопустимый путь".into());
        }
        here.push(component);
        if !here.try_exists().map_err(io)? {
            fs::create_dir(&here).map_err(io)?
        }
        check_dir(&here)?;
    }
    Ok(())
}
fn sync_tree(root: &Path, cats: &[Category]) -> Result<()> {
    check_dir(root)?;
    for c in cats {
        ensure(root, &directory(root, cats, c.id)?)?
    }
    Ok(())
}
fn regular(path: &Path) -> Result<fs::Metadata> {
    let m = fs::symlink_metadata(path).map_err(io)?;
    if !normal(&m) || !m.is_file() {
        return Err("Нужен обычный файл без перенаправления".into());
    }
    Ok(m)
}
fn modified(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|v| v.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |v| v.as_millis() as i64)
}
// Между проверкой имени и переносом Проводник может создать одноимённый файл.
// MoveFileW проверяет занятость имени в момент самого переноса.
#[cfg(windows)]
fn move_new(from: &Path, to: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileW;
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let src = wide(from);
    let dst = wide(to);
    // Оба буфера завершаются нулём и живут до возврата из WinAPI.
    if unsafe { MoveFileW(src.as_ptr(), dst.as_ptr()) } == 0 {
        return Err(io(std::io::Error::last_os_error()));
    }
    Ok(())
}
#[cfg(not(windows))]
fn move_new(from: &Path, to: &Path) -> Result<()> {
    free(to)?;
    fs::rename(from, to).map_err(io)
}
fn free(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io(e)),
        Ok(_) => Err("Имя уже занято. Выберите другое имя.".into()),
    }
}
fn file_path(root: &Path, cats: &[Category], cat: Uuid, name: &str) -> Result<PathBuf> {
    if !valid(name) {
        return Err("Недопустимое имя файла Windows".into());
    }
    let dir = directory(root, cats, cat)?;
    ensure(root, &dir)?;
    Ok(dir.join(name))
}

// Журнал содержит только относительные пути. После сбоя ориентируемся на
// последнюю сохранённую карточку или категорию, а не на время изменения файлов.
#[derive(Serialize, Deserialize)]
struct Movement {
    id: Uuid,
    is_file: bool,
    from: PathBuf,
    to: PathBuf,
}
impl Profile {
    fn storage_path(&self) -> PathBuf {
        self.path.join("storage.json")
    }
    fn journal(&self) -> PathBuf {
        self.path.join("storage-move.json")
    }
    fn locate(&self, item: &Entry) -> Result<PathBuf> {
        if item.in_root && valid(&item.title) {
            check_dir(&self.storage.root)?;
            return Ok(self.storage.root.join(&item.title));
        }
        file_path(&self.storage.root, &self.categories, item.cat, &item.title)
    }
    pub(super) fn init_storage(&mut self) {
        if let Err(e) = self.open_storage() {
            self.storage.error = e
        }
    }
    fn open_storage(&mut self) -> Result<()> {
        let index = self.storage_path();
        if index.try_exists().map_err(io)? {
            self.storage = read(&index, &mut self.recovered)?;
        } else {
            let root = self.path.join("Файлы");
            if !root.try_exists().map_err(io)? {
                fs::create_dir(&root).map_err(io)?
            }
            self.storage.root = root;
            save(&index, &self.storage)?;
        }
        check_dir(&self.storage.root)?;
        self.recover_move()?;
        sync_tree(&self.storage.root, &self.categories)?;
        self.storage.error.clear();
        Ok(())
    }
    fn recover_move(&self) -> Result<()> {
        let log = self.journal();
        if !log.try_exists().map_err(io)? {
            return Ok(());
        }
        let m: Movement =
            serde_json::from_slice(&fs::read(&log).map_err(io)?).map_err(|e| e.to_string())?;
        let root = &self.storage.root;
        let expected = if m.is_file {
            self.locate(
                self.storage
                    .files
                    .iter()
                    .find(|x| x.id == m.id)
                    .ok_or("Файл не найден в журнале")?,
            )?
        } else {
            directory(root, &self.categories, m.id)?
        };
        for path in [&m.from, &m.to] {
            if path.as_os_str().is_empty() || !path.components().all(|c| matches!(c, std::path::Component::Normal(s) if s.to_str().is_some_and(valid))) {
                return Err("Недопустимый путь в журнале перемещения".into());
            }
        }
        let a = root.join(m.from);
        let b = root.join(m.to);
        if a != expected && b != expected {
            return Err("Проверьте журнал перемещения".into());
        }
        let other = if a == expected { b } else { a };
        if !expected.try_exists().map_err(io)? {
            ensure(root, other.parent().ok_or("Нет папки")?)?;
            ensure(root, expected.parent().ok_or("Нет папки")?)?;
            if m.is_file {
                regular(&other)?;
            } else {
                check_dir(&other)?;
            }
            free(&expected)?;
            move_new(&other, &expected)?;
        }
        fs::remove_file(log).map_err(io)
    }
    fn available(&self) -> Result<()> {
        if !self.storage.error.is_empty() {
            return Err(self.storage.error.clone());
        }
        if self.upload.is_some() {
            return Err("Дождитесь окончания загрузки".into());
        }
        self.recover_move()?;
        check_dir(&self.storage.root)
    }
    fn relocate(
        &self,
        id: Uuid,
        is_file: bool,
        from: &Path,
        to: &Path,
        commit: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        if from == to {
            return commit();
        }
        free(to)?;
        let relative = |p: &Path| {
            p.strip_prefix(&self.storage.root)
                .map(Path::to_path_buf)
                .map_err(|_| "Путь вне каталога")
        };
        let op = Movement {
            id,
            is_file,
            from: relative(from)?,
            to: relative(to)?,
        };
        let log = self.journal();
        save(&log, &op)?;
        let outcome = move_new(from, to).and_then(|_| commit());
        if let Err(e) = outcome {
            self.recover_move()?;
            return Err(e);
        }
        // Если удалить журнал сразу не удалось, следующий запуск завершит операцию.
        let _ = fs::remove_file(log);
        Ok(())
    }
    // В настройках проверяем всю ветку до первого переноса. Неизвестный файл,
    // ссылка или посторонняя подпапка требуют отдельного решения пользователя.
    pub(super) fn check_branch(
        &self,
        ids: &std::collections::HashSet<Uuid>,
    ) -> Result<Vec<PathBuf>> {
        self.available()?;
        let root = &self.storage.root;
        let mut dirs = ids
            .iter()
            .map(|id| directory(root, &self.categories, *id))
            .collect::<Result<Vec<_>>>()?;
        // Сопоставляем пути один раз, иначе для каждой строки каталога пришлось
        // бы повторно просматривать весь индекс и проверять папки на диске.
        let known = self
            .storage
            .files
            .iter()
            .filter(|e| ids.contains(&e.cat))
            .map(|e| self.locate(e))
            .collect::<Result<std::collections::HashSet<_>>>()?;
        for dir in &dirs {
            ensure(root, dir)?;
            for entry in fs::read_dir(dir).map_err(io)? {
                let path = entry.map_err(io)?.path();
                if dirs.contains(&path) {
                    check_dir(&path)?;
                    continue;
                }
                if !known.contains(&path) {
                    return Err(format!(
                        "Вне индекса: {}. Проверьте папку в Проводнике или выполните индексацию.",
                        path.display()
                    ));
                }
                regular(&path)?;
            }
        }
        dirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
        Ok(dirs)
    }
    // Удалённые карточки остаются восстанавливаемыми. Каждый перенос выполняем
    // через журнал: после прерывания можно повторно запросить удаление категории.
    pub(super) fn release_category(&mut self, id: Uuid, branch: bool) -> Result<()> {
        self.available()?;
        let dir = directory(&self.storage.root, &self.categories, id)?;
        ensure(&self.storage.root, &dir)?;
        let entries: Vec<_> = self
            .storage
            .files
            .iter()
            .filter(|e| e.cat == id)
            .cloned()
            .collect();
        if !branch {
            for item in fs::read_dir(&dir).map_err(io)? {
                let path = item.map_err(io)?.path();
                let entry = entries.iter().find(|e| dir.join(&e.title) == path).ok_or(
                "На диске остались неучтённые файлы или подпапки. Проверьте папку в Проводнике.",
            )?;
                if !entry.trash {
                    return Err("Категория содержит активные файлы".into());
                }
                regular(&path)?;
            }
        }
        for e in entries {
            let old = self.locate(&e)?;
            let mut title = e.title.clone();
            if self.destination(Uuid::nil(), &title, Some(e.id)).is_err() {
                let ext = old
                    .extension()
                    .and_then(|v| v.to_str())
                    .filter(|v| v.len() < 32)
                    .unwrap_or("bin");
                title = format!("{}.{ext}", e.id);
                self.destination(Uuid::nil(), &title, Some(e.id))?;
            }
            if old.try_exists().map_err(io)? {
                if !branch && !e.trash {
                    return Err("Файл снова появился на диске".into());
                }
                self.change_entry(e.id, Uuid::nil(), title, e.trash)?;
            } else {
                // Проводник уже удалил файл. Сохраняем индекс и хеш в корзине,
                // не создаём фиктивный пустой файл взамен отсутствующего.
                let mut next = self.storage.clone();
                let x = next
                    .files
                    .iter_mut()
                    .find(|x| x.id == e.id)
                    .ok_or("Запись не найдена")?;
                x.cat = Uuid::nil();
                x.title = title;
                x.trash = !branch || e.trash;
                save(&self.storage_path(), &next)?;
                self.storage = next;
            }
        }
        Ok(())
    }
    pub(super) fn sync_categories(&mut self, next: &[Category], id: Uuid) -> Result<()> {
        self.available()?;
        if !next.iter().any(|c| c.id == id) {
            self.release_category(id, false)?
        }
        let root = &self.storage.root;
        let persist = || save(&self.path.join("categories.json"), &next);
        let old = self.categories.iter().find(|c| c.id == id);
        let new = next.iter().find(|c| c.id == id);
        if new.is_some_and(|c| !valid(&c.name) || c.name.starts_with("~pim-")) {
            return Err("Для категории нужно допустимое имя папки Windows".into());
        }
        match (old, new) {
            (None, Some(_)) => {
                let dir = directory(root, next, id)?;
                free(&dir)?;
                ensure(root, &dir)?;
                if let Err(e) = persist() {
                    let _ = fs::remove_dir(dir);
                    return Err(e);
                }
                Ok(())
            }
            (Some(_), None) => {
                let dir = directory(root, &self.categories, id)?;
                ensure(root, &dir)?;
                // remove_dir удаляет исключительно пустую папку, включая проверку скрытых файлов.
                fs::remove_dir(&dir)
                    .map_err(|e| format!("Нельзя удалить папку. Проверьте её содержимое: {e}"))?;
                if let Err(e) = persist() {
                    let _ = fs::create_dir(dir);
                    return Err(e);
                }
                Ok(())
            }
            (Some(_), Some(_)) => {
                let old = directory(root, &self.categories, id)?;
                let new = directory(root, next, id)?;
                ensure(root, &old)?;
                ensure(root, new.parent().ok_or("Нет родительской папки")?)?;
                self.relocate(id, false, &old, &new, persist)
            }
            _ => Err("Категория не найдена".into()),
        }
    }
    // Для ИИ путь всегда выводится из UUID хранилища. Не принимаем путь от модели.
    pub(super) fn library_bytes(&self, id: Uuid) -> Result<(String, Vec<u8>)> {
        let f = self
            .storage
            .files
            .iter()
            .find(|f| f.id == id && !f.trash)
            .ok_or("Нет файла")?;
        let path = self.locate(f)?;
        if regular(&path)?.len() > 25 * 1024 * 1024 {
            return Err("Файл больше 25 МиБ".into());
        }
        Ok((f.title.clone(), fs::read(path).map_err(io)?))
    }
    fn list_files(&mut self) -> Storage {
        if !self.storage.error.is_empty() {
            self.init_storage()
        }
        let mut view = self.storage.clone();
        if !view.error.is_empty() {
            return view;
        }
        if let Err(e) = self
            .recover_move()
            .and_then(|_| sync_tree(&view.root, &self.categories))
        {
            view.error = e;
            return view;
        }
        for entry in &mut view.files {
            entry.missing = true;
            if let Ok(path) = self.locate(entry) {
                entry.path = path.display().to_string();
                if let Ok(meta) = regular(&path) {
                    entry.missing = false;
                    entry.changed = modified(&meta) != entry.modified || entry.size != meta.len();
                    entry.size = meta.len();
                    entry.modified = modified(&meta);
                }
            }
        }
        view
    }
    fn destination(&self, cat: Uuid, name: &str, except: Option<Uuid>) -> Result<PathBuf> {
        if self.storage.files.iter().any(|f| {
            Some(f.id) != except && f.cat == cat && f.title.to_lowercase() == name.to_lowercase()
        }) {
            return Err("Имя уже занято. Выберите другое имя.".into());
        }
        let target = file_path(&self.storage.root, &self.categories, cat, name)?;
        free(&target)?;
        Ok(target)
    }
    fn begin(&mut self, cat: Uuid, name: String, size: u64) -> Result<Uuid> {
        self.available()?;
        let target = self.destination(cat, &name, None)?;
        let token = Uuid::new_v4();
        let temp = target.with_file_name(format!(".pim-{token}.part"));
        let file = File::create_new(&temp).map_err(io)?;
        self.upload = Some(Upload {
            token,
            cat,
            name,
            size,
            temp,
            file: Some(file),
            written: 0,
            digest: Sha256::new(),
        });
        Ok(token)
    }
    fn append(&mut self, token: Uuid, bytes: &[u8]) -> Result<()> {
        let u = self
            .upload
            .as_mut()
            .filter(|u| u.token == token)
            .ok_or("Загрузка не найдена")?;
        if u.written + bytes.len() as u64 > u.size {
            return Err("Превышен размер файла".into());
        }
        u.file
            .as_mut()
            .ok_or("Файл закрыт")?
            .write_all(bytes)
            .map_err(io)?;
        u.digest.update(bytes);
        u.written += bytes.len() as u64;
        Ok(())
    }
    fn finish_file(&mut self, token: Uuid) -> Result<Uuid> {
        let mut u = self
            .upload
            .take_if(|u| u.token == token)
            .ok_or("Загрузка не найдена")?;
        if u.written != u.size {
            return Err("Файл получен не полностью".into());
        }
        let f = u.file.take().ok_or("Файл закрыт")?;
        f.sync_all().map_err(io)?;
        drop(f);
        let dest = self.destination(u.cat, &u.name, None)?;
        let id = Uuid::new_v4();
        let entry = Entry {
            in_root: false,
            id,
            cat: u.cat,
            label: String::new(),
            title: u.name.clone(),
            created: now(),
            modified: modified(&regular(&u.temp)?),
            size: u.size,
            hash: checksum(u.digest.clone()),
            trash: false,
            missing: false,
            changed: false,
            path: String::new(),
        };
        move_new(&u.temp, &dest)?;
        let mut next = self.storage.clone();
        next.files.push(entry);
        if let Err(e) = save(&self.storage_path(), &next) {
            // Не удаляем файл, который пользователь мог уже открыть в Проводнике.
            return Err(format!(
                "Копия сохранена в {}, карточка не записана: {e}",
                dest.display()
            ));
        }
        self.storage = next;
        Ok(id)
    }
}

// При выборе нового корня создаём копию в пустой папке. Прежний каталог
// остаётся нетронутым до тех пор, пока пользователь сам его не проверит.
impl Profile {
    fn switch_root(&mut self, root: PathBuf) -> Result<()> {
        self.available()?;
        if !root.is_absolute()
            || root
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return Err("Укажите полный путь к существующей пустой папке".into());
        }
        #[cfg(windows)]
        if !matches!(root.components().next(),Some(std::path::Component::Prefix(prefix)) if matches!(prefix.kind(),std::path::Prefix::Disk(_)))
        {
            return Err("Укажите локальный диск Windows".into());
        }
        for part in root.ancestors() {
            check_dir(part)?
        }
        if root == self.storage.root {
            return Ok(());
        }
        let canonical = fs::canonicalize(&root).map_err(io)?;
        let old = fs::canonicalize(&self.storage.root).map_err(io)?;
        if canonical.starts_with(&old)
            || canonical.starts_with(fs::canonicalize(&self.path).map_err(io)?)
        {
            return Err("Выберите отдельную папку вне профиля и текущего хранилища".into());
        }
        if fs::read_dir(&root).map_err(io)?.next().is_some() {
            return Err("Новая папка должна быть пустой".into());
        }
        let mut next = self.storage.clone();
        next.root = root.clone();
        sync_tree(&root, &self.categories)?;
        for e in &mut next.files {
            let old = self.locate(e)?;
            regular(&old)?;
            let target = if e.in_root && valid(&e.title) {
                root.join(&e.title)
            } else {
                file_path(&root, &self.categories, e.cat, &e.title)?
            };
            let mut src = BufReader::new(File::open(&old).map_err(io)?);
            let mut dest = File::create_new(&target).map_err(io)?;
            std::io::copy(&mut src, &mut dest).map_err(io)?;
            dest.sync_all().map_err(io)?;
            drop(dest);
            let hash = |path: &Path| -> Result<String> {
                let mut digest = Sha256::new();
                let mut file = File::open(path).map_err(io)?;
                let mut buf = vec![0; 128 * 1024];
                loop {
                    let n = file.read(&mut buf).map_err(io)?;
                    if n == 0 {
                        break;
                    }
                    digest.update(&buf[..n]);
                }
                Ok(checksum(digest))
            };
            if hash(&old)? != hash(&target)? {
                return Err("Проверка скопированного файла не прошла".into());
            }
            e.modified = modified(&regular(&target)?);
        }
        save(&self.storage_path(), &next)?;
        self.storage = next;
        Ok(())
    }
    // Проверяем весь набор, включая конфликты имён внутри самого выделения.
    // Обычное перемещение не переименовывает и не заменяет файлы молча.
    pub(super) fn selected_files(
        &mut self,
        ids: &mut std::collections::HashSet<Uuid>,
        target: Option<Uuid>,
    ) -> Result<()> {
        let batch: Vec<_> = self
            .storage
            .files
            .iter()
            .filter(|e| ids.remove(&e.id))
            .cloned()
            .collect();
        if !ids.is_empty() || batch.iter().any(|e| e.trash) {
            return Err("Выделение устарело. Обновите список.".into());
        }
        if batch.is_empty() {
            return Ok(());
        }
        self.available()?;
        if let Some(cat) = target {
            let mut names = std::collections::HashSet::new();
            for e in &batch {
                if e.cat == cat {
                    continue;
                }
                if !names.insert(e.title.to_lowercase()) {
                    return Err(format!(
                        "Два файла с именем «{}». Сначала переименуйте один из них.",
                        e.title
                    ));
                }
                regular(&self.locate(e)?).map_err(|err| format!("{} · {err}", e.title))?;
                self.destination(cat, &e.title, Some(e.id))
                    .map_err(|err| format!("{} · {err}", e.title))?;
            }
            for e in batch {
                if e.cat != cat {
                    self.change_entry(e.id, cat, e.title, false)?
                }
            }
        } else {
            let mut next = self.storage.clone();
            let selected: std::collections::HashSet<_> = batch.iter().map(|e| e.id).collect();
            for e in &mut next.files {
                if selected.contains(&e.id) {
                    e.trash = true
                }
            }
            save(&self.storage_path(), &next)?;
            self.storage = next;
        }
        Ok(())
    }
    fn change_entry(&mut self, id: Uuid, cat: Uuid, name: String, trash: bool) -> Result<()> {
        self.edit_entry(id, cat, name, trash, None)
    }
    pub(super) fn edit_entry(
        &mut self,
        id: Uuid,
        cat: Uuid,
        name: String,
        trash: bool,
        label: Option<String>,
    ) -> Result<()> {
        self.available()?;
        let mut next = self.storage.clone();
        let item = next
            .files
            .iter_mut()
            .find(|f| f.id == id)
            .ok_or("Карточка не найдена")?;
        let old = self.locate(item)?;
        if let Some(label) = label {
            item.label = label;
        }
        item.trash = trash;
        if item.cat != cat || item.title != name {
            let target = self.destination(cat, &name, Some(id))?;
            regular(&old)?;
            item.in_root = false;
            item.title = name;
            item.cat = cat;
            self.relocate(id, true, &old, &target, || {
                save(&self.storage_path(), &next)
            })?;
        } else {
            // Удаление обратимо: файл остаётся на диске и сохраняет своё имя.
            save(&self.storage_path(), &next)?;
        }
        self.storage = next;
        Ok(())
    }
}
// Индексируем только по команде. Ничего не перемещаем, не удаляем и не переходим по ссылкам.
// Категории сохраняем первыми: после сбоя повторный проход безопасно подхватит пропущенные файлы.
impl Profile {
    pub(super) fn index_disk(&mut self) -> Result<(usize, usize, usize)> {
        self.available()?;
        let mut cats = self.categories.clone();
        let mut next = self.storage.clone();
        let mut dirs = vec![(next.root.clone(), None, 0)];
        let mut skipped = 0;
        while let Some((dir, parent, depth)) = dirs.pop() {
            check_dir(&dir)?;
            for entry in fs::read_dir(dir).map_err(io)? {
                let entry = entry.map_err(io)?;
                let path = entry.path();
                let meta = fs::symlink_metadata(&path).map_err(io)?;
                let Ok(name) = entry.file_name().into_string() else {
                    skipped += 1;
                    continue;
                };
                if !normal(&meta)
                    || !valid(&name)
                    || name.starts_with("~$")
                    || name.ends_with(".part")
                {
                    skipped += 1;
                    continue;
                }
                if meta.is_dir() {
                    let id = if let Some(c) = cats.iter().find(|c| {
                        c.parent == parent
                            && (c.name.to_lowercase() == name.to_lowercase()
                                || name == format!("~pim-{}", c.id) && !valid(&c.name))
                    }) {
                        c.id
                    } else {
                        if depth >= 5
                            || name.chars().count() > 80
                            || name.starts_with("~pim-")
                            || name.trim() != name
                        {
                            skipped += 1;
                            continue;
                        }
                        let id = Uuid::new_v4();
                        cats.push(Category { id, name, parent });
                        validate_categories(&cats, Some(id))?;
                        id
                    };
                    dirs.push((path, Some(id), depth + 1));
                    continue;
                }
                let cat = parent.unwrap_or_default();
                if !meta.is_file()
                    || next.files.iter().any(|e| {
                        e.cat == cat
                            && e.in_root == parent.is_none()
                            && e.title.to_lowercase() == name.to_lowercase()
                    })
                {
                    continue;
                }
                let mut hash = Sha256::new();
                let Ok(mut input) = File::open(&path) else {
                    skipped += 1;
                    continue;
                };
                let mut buf = [0; 65536];
                loop {
                    let n = input.read(&mut buf).map_err(io)?;
                    if n == 0 {
                        break;
                    }
                    hash.update(&buf[..n]);
                }
                next.files.push(Entry {
                    id: Uuid::new_v4(),
                    in_root: parent.is_none(),
                    cat,
                    label: String::new(),
                    title: name,
                    created: now(),
                    modified: modified(&meta),
                    size: meta.len(),
                    hash: checksum(hash),
                    trash: false,
                    missing: false,
                    changed: false,
                    path: String::new(),
                });
            }
        }
        let counts = (
            next.files.len() - self.storage.files.len(),
            cats.len() - self.categories.len(),
            skipped,
        );
        if counts.1 > 0 {
            save(&self.path.join("categories.json"), &cats)?;
            self.categories = cats;
        }
        if counts.0 > 0 {
            save(&self.storage_path(), &next)?;
            self.storage = next;
        }
        Ok(counts)
    }
}
#[tauri::command]
pub(super) async fn index_files(app: tauri::AppHandle) -> Result<(usize, usize, usize)> {
    tauri::async_runtime::spawn_blocking(move || using(app.state(), Profile::index_disk))
        .await
        .map_err(|_| "Ошибка индексации")?
}
#[tauri::command]
pub(super) fn file_list(store: State<Store>) -> Result<Storage> {
    using(store, |p| Ok(p.list_files()))
}
#[tauri::command]
pub(super) fn begin_upload(
    store: State<Store>,
    cat: Uuid,
    name: String,
    size: u64,
) -> Result<Uuid> {
    using(store, |p| p.begin(cat, name, size))
}
#[tauri::command]
pub(super) fn append_chunk(store: State<Store>, request: Request<'_>) -> Result<()> {
    let token = request
        .headers()
        .get("x-upload")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| Uuid::parse_str(v).ok())
        .ok_or("Нет номера загрузки")?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Нет данных".into());
    };
    using(store, |p| p.append(token, bytes))
}
#[tauri::command]
pub(super) fn finish_upload(store: State<Store>, token: Uuid) -> Result<Uuid> {
    using(store, |p| p.finish_file(token))
}
#[tauri::command]
pub(super) fn abort_upload(store: State<Store>, token: Uuid) -> Result<()> {
    using(store, |p| {
        p.upload.take_if(|u| u.token == token);
        Ok(())
    })
}
#[tauri::command]
pub(super) fn change_file(
    store: State<Store>,
    id: Uuid,
    cat: Uuid,
    name: String,
    trash: bool,
    label: Option<String>,
) -> Result<()> {
    using(store, |p| p.edit_entry(id, cat, name, trash, label))
}
#[tauri::command]
pub(super) async fn set_storage(app: tauri::AppHandle, root: PathBuf) -> Result<()> {
    // Копирование и проверка контрольных сумм выполняются вне потока интерфейса.
    tauri::async_runtime::spawn_blocking(move || using(app.state(), |p| p.switch_root(root)))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(super) fn show_file(store: State<Store>, id: Option<Uuid>, cat: Option<Uuid>) -> Result<()> {
    using(store, |p| {
        let root = &p.storage.root;
        let mut cmd = std::process::Command::new("explorer.exe");
        if let Some(id) = id {
            let f = p
                .storage
                .files
                .iter()
                .find(|f| f.id == id)
                .ok_or("Нет файла")?;
            let path = p.locate(f)?;
            regular(&path)?;
            cmd.arg("/select,").arg(path);
        } else {
            let dir = if let Some(cat) = cat {
                directory(root, &p.categories, cat)?
            } else {
                root.clone()
            };
            ensure(root, &dir)?;
            cmd.arg(dir);
        }
        cmd.spawn().map_err(io)?;
        Ok(())
    })
}
#[tauri::command]
pub(super) fn preview_file(store: State<Store>, id: Uuid) -> Result<Response> {
    using(store, |p| {
        let f = p
            .storage
            .files
            .iter()
            .find(|f| f.id == id)
            .ok_or("Нет файла")?;
        let path = p.locate(f)?;
        let m = regular(&path)?;
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_lowercase();
        let limit = match ext.as_str() {
            "png" | "jpg" | "jpeg" | "gif" | "webp" => 24 * 1024 * 1024,
            "txt" | "md" | "log" | "json" | "csv" => 1024 * 1024,
            _ => return Err("Откройте файл через Проводник".into()),
        };
        if m.len() > limit {
            return Err("Для просмотра большого файла используйте Проводник".into());
        }
        fs::read(path).map(Response::new).map_err(io)
    })
}
pub(super) fn checksum(hash: Sha256) -> String {
    use std::fmt::Write;
    hash.finalize()
        .iter()
        .fold(String::with_capacity(64), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}
// Прикрепление к черновику копирует байты из проверенного хранилища. Путь модель не передаёт.
#[tauri::command]
pub(super) fn file_to_mail(store: State<Store>, id: Uuid) -> Result<serde_json::Value> {
    using(store, |p| {
        let f = p
            .storage
            .files
            .iter()
            .find(|f| f.id == id && !f.trash)
            .ok_or("Нет файла")?;
        let path = p.locate(f)?;
        if regular(&path)?.len() > 25 * 1024 * 1024 {
            return Err("Файл больше 25 МиБ".into());
        }
        let bytes = fs::read(path).map_err(io)?;
        let key = crate::mail::store_part(&p.path, &bytes)?;
        Ok(serde_json::json!({"id":key,"name":f.title,"size":bytes.len(),"inline":false}))
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> Profile {
        Profile::open(std::env::temp_dir().join(format!("pim-files-{}", Uuid::new_v4()))).unwrap()
    }
    fn cleanup(p: Profile) {
        let path = p.path.clone();
        drop(p);
        fs::remove_dir_all(path).unwrap()
    }
    #[test]
    fn explorer_removed_file_no_longer_blocks_category() {
        let mut p = setup();
        let cat = p.edit_category(None, "Архив".into(), None, false).unwrap()[1].id;
        let path = directory(&p.storage.root, &p.categories, cat)
            .unwrap()
            .join("пример.txt");
        fs::write(&path, b"test").unwrap();
        p.index_disk().unwrap();
        fs::remove_file(path).unwrap();
        p.edit_category(Some(cat), String::new(), None, true)
            .unwrap();
        let entry = p.list_files().files.remove(0);
        assert!(entry.trash && entry.missing && entry.cat.is_nil());
        cleanup(p)
    }
    #[test]
    fn deleted_files_release_category_without_overwriting() {
        let mut p = setup();
        let cat = p.edit_category(None, "Старая".into(), None, false).unwrap()[1].id;
        for folder in [Uuid::nil(), cat] {
            let token = p.begin(folder, "Тест.txt".into(), 1).unwrap();
            p.append(token, &[u8::from(folder == cat)]).unwrap();
            let id = p.finish_file(token).unwrap();
            if folder == cat {
                p.change_entry(id, cat, "Тест.txt".into(), true).unwrap()
            }
        }
        let extra = directory(&p.storage.root, &p.categories, cat)
            .unwrap()
            .join("вне индекса");
        fs::write(&extra, b"x").unwrap();
        assert!(
            p.edit_category(Some(cat), String::new(), None, true)
                .is_err()
        );
        fs::remove_file(extra).unwrap();
        p.edit_category(Some(cat), String::new(), None, true)
            .unwrap();
        for item in p.list_files().files {
            assert!(item.cat.is_nil());
            assert_eq!(fs::read(item.path).unwrap(), [u8::from(item.trash)]);
        }
        cleanup(p)
    }
    #[test]
    fn index_new_folders_without_moving_or_duplicating_files() {
        let mut p = setup();
        let root = p.storage.root.clone();
        let nested = root.join("Отдел").join("Проект");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("План.txt"), b"plan").unwrap();
        fs::write(root.join("Входящие.txt"), b"root").unwrap();
        assert_eq!(p.index_disk().unwrap(), (2, 2, 0));
        assert_eq!(p.index_disk().unwrap(), (0, 0, 0));
        let path = p.path.clone();
        drop(p);
        let mut p = Profile::open(path).unwrap();
        assert!(p.list_files().files.iter().all(|f| !f.missing));
        let item = p.storage.files.iter().find(|f| f.in_root).unwrap();
        assert_eq!(p.locate(item).unwrap(), root.join("Входящие.txt"));
        let project = p.categories.iter().find(|c| c.name == "Проект").unwrap().id;
        assert!(p.storage.files.iter().any(|f| f.cat == project));
        assert_eq!(fs::read(nested.join("План.txt")).unwrap(), b"plan");
        cleanup(p)
    }
    #[test]
    fn occupied_destination_keeps_both_files() {
        let p = setup();
        let src = p.storage.root.join("Исходный.txt");
        let dst = p.storage.root.join("Занятый.txt");
        fs::write(&src, b"a").unwrap();
        fs::write(&dst, b"b").unwrap();
        assert!(move_new(&src, &dst).is_err());
        assert_eq!(fs::read(src).unwrap(), b"a");
        assert_eq!(fs::read(dst).unwrap(), b"b");
        cleanup(p);
    }
    #[test]
    fn import_and_relocate() {
        let mut p = setup();
        let cat = p
            .edit_category(None, "Отчёты".into(), Some(Uuid::nil()), false)
            .unwrap()[1]
            .id;
        let token = p.begin(cat, "Тест.txt".into(), 3).unwrap();
        p.append(token, b"a").unwrap();
        p.append(token, b"bc").unwrap();
        let id = p.finish_file(token).unwrap();
        assert_eq!(
            p.storage.files[0].hash,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(p.begin(cat, "Тест.txt".into(), 0).is_err());
        p.edit_category(Some(Uuid::nil()), "Данные".into(), None, false)
            .unwrap();
        assert_eq!(
            fs::read(p.storage.root.join("Данные/Отчёты/Тест.txt")).unwrap(),
            b"abc"
        );
        assert!(p.edit_category(Some(cat), "".into(), None, true).is_err());
        p.change_entry(id, Uuid::nil(), "Документ.txt".into(), false)
            .unwrap();
        p.edit_category(Some(cat), "".into(), None, true).unwrap();
        let path = p.path.clone();
        drop(p);
        let mut p = Profile::open(path).unwrap();
        let item = p.list_files().files.remove(0);
        assert_eq!(item.id, id);
        assert!(!item.missing);
        fs::write(&item.path, b"abcd").unwrap();
        assert!(p.list_files().files[0].changed);
        fs::remove_file(item.path).unwrap();
        assert!(p.list_files().files[0].missing);
        cleanup(p)
    }
    #[test]
    fn reject_unsafe_names_and_partial_uploads() {
        let mut p = setup();
        for name in ["..", "..\\test", "D:tmp", "con.txt", "a/b", "nul", "file."] {
            assert!(p.begin(Uuid::nil(), name.into(), 1).is_err())
        }
        let token = p.begin(Uuid::nil(), "short".into(), 10).unwrap();
        assert!(p.finish_file(token).is_err());
        assert_eq!(
            fs::read_dir(p.storage.root.join("Разобрать"))
                .unwrap()
                .count(),
            0
        );
        cleanup(p);
    }
    #[test]
    fn interrupted_category_move() {
        let p = setup();
        let base = p.path.clone();
        let log = Movement {
            id: Uuid::nil(),
            is_file: false,
            from: "Разобрать".into(),
            to: "Новое".into(),
        };
        save(&p.journal(), &log).unwrap();
        let root = p.storage.root.clone();
        fs::write(root.join("Разобрать/test"), "test").unwrap();
        fs::rename(root.join(&log.from), root.join(&log.to)).unwrap();
        drop(p);
        let p = Profile::open(base).unwrap();
        assert!(root.join("Разобрать/test").exists());
        assert!(!p.journal().exists());
        cleanup(p)
    }
    #[test]
    fn change_root_preserves_original() {
        let mut p = setup();
        let token = p.begin(Uuid::nil(), "пустой.txt".into(), 0).unwrap();
        p.finish_file(token).unwrap();
        let previous = p.storage.root.clone();
        let new = std::env::temp_dir().join(format!("pim-new-{}", Uuid::new_v4()));
        fs::create_dir(&new).unwrap();
        p.switch_root(new.clone()).unwrap();
        assert!(new.join("Разобрать/пустой.txt").exists());
        assert!(previous.join("Разобрать/пустой.txt").exists());
        cleanup(p);
        fs::remove_dir_all(new).unwrap()
    }
}
