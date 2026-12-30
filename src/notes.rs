use super::*;
use tauri::ipc::{InvokeBody, Request, Response};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub(super) struct Note {
    pub(super) id: Uuid,
    pub(super) schema: u8,
    pub(super) revision: u32,
    pub(super) created: i64,
    pub(super) modified: i64,
    pub(super) title: String,
    pub(super) cat: Uuid,
    pub(super) body: Vec<Part>,
    pub(super) trash: bool,
}

// Store only structured rich text. No raw HTML, filesystem paths or network URLs.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(untagged)]
pub(super) enum Part {
    Text(String),
    Image { image: Uuid },
    Block { tag: String, children: Vec<Part> },
}
#[derive(Deserialize)]
pub(super) struct Edit {
    pub(super) id: Option<Uuid>,
    pub(super) revision: u32,
    pub(super) title: String,
    pub(super) cat: Uuid,
    pub(super) body: Vec<Part>,
    pub(super) trash: bool,
}
fn history(p: &Profile, id: Uuid) -> Result<Vec<Note>> {
    let file = p.path.join("versions").join(format!("{id}.json"));
    if !file.try_exists().map_err(io)? {
        return Ok(vec![]);
    }
    serde_json::from_slice(&fs::read(file).map_err(io)?)
        .map_err(|_| "Повреждена история заметки".into())
}
#[tauri::command]
pub(super) fn note_versions(store: State<Store>, id: Uuid) -> Result<Vec<Note>> {
    using(store, |p| history(p, id))
}

fn validate(parts: &[Part], depth: u8) -> Result<()> {
    if depth > 32 {
        return Err("Слишком много уровней форматирования".into());
    }
    for part in parts {
        if let Part::Block { tag, children } = part {
            if !matches!(
                tag.as_str(),
                "p" | "div"
                    | "br"
                    | "b"
                    | "strong"
                    | "i"
                    | "em"
                    | "u"
                    | "s"
                    | "strike"
                    | "h2"
                    | "h3"
                    | "ul"
                    | "ol"
                    | "li"
                    | "pre"
                    | "code"
                    | "blockquote"
                    | "mark"
                    | "table"
                    | "tbody"
                    | "thead"
                    | "th"
                    | "tr"
                    | "td"
            ) {
                return Err("Неизвестный формат текста".into());
            }
            validate(children, depth + 1)?;
        }
    }
    Ok(())
}

impl Profile {
    pub(super) fn load_notes(&mut self) -> Result<()> {
        let path = self.path.join("documents");
        fs::create_dir_all(&path).map_err(io)?;
        fs::create_dir_all(self.path.join("images")).map_err(io)?;
        for entry in fs::read_dir(path).map_err(io)? {
            let path = entry.map_err(io)?.path();
            if !path.extension().is_some_and(|s| s == "json") {
                continue;
            }
            let n: Note = read(&path, &mut self.recovered)?;
            if n.schema != 1
                || self.note_path(n.id) != path
                || !self.categories.iter().any(|c| c.id == n.cat)
            {
                return Err(format!("Проверьте версию и категорию заметки {}", n.id));
            }
            validate(&n.body, 0)?;
            self.notes.push(n);
        }
        Ok(())
    }
    fn note_path(&self, id: Uuid) -> PathBuf {
        self.path.join("documents").join(format!("{id}.json"))
    }
    fn image_path(&self, id: Uuid) -> PathBuf {
        self.path.join("images").join(format!("{id}.png"))
    }
    pub(super) fn save_note(&mut self, edit: Edit) -> Result<Note> {
        let title = edit.title.trim().to_string();
        if title.is_empty() || title.chars().count() > 200 {
            return Err("Укажите название до 200 символов".into());
        }
        if !self.categories.iter().any(|c| c.id == edit.cat) {
            return Err("Категория не найдена".into());
        }
        validate(&edit.body, 0)?;
        let at = now();
        let (id, created) = if let Some(id) = edit.id {
            let n = self
                .notes
                .iter()
                .find(|n| n.id == id)
                .ok_or("Заметка не найдена")?;
            if n.revision != edit.revision {
                return Err("Заметка уже изменена".into());
            }
            (id, n.created)
        } else {
            (Uuid::new_v4(), at)
        };
        let note = Note {
            id,
            created,
            modified: at,
            schema: 1,
            revision: edit.revision.checked_add(1).ok_or("Неверная ревизия")?,
            cat: edit.cat,
            title,
            body: edit.body,
            trash: edit.trash,
        };
        // Сначала устойчиво сохраняем предыдущую редакцию. При неудаче текущую не трогаем.
        if let Some(old) = self.notes.iter().find(|x| x.id == id) {
            let mut versions = history(self, id)?;
            if versions.last().is_none_or(|v| v.revision != old.revision) {
                versions.push(old.clone());
                let dir = self.path.join("versions");
                fs::create_dir_all(&dir).map_err(io)?;
                files::check_dir(&dir)?;
                save(&dir.join(format!("{id}.json")), &versions)?;
            }
        }
        save(&self.note_path(id), &note)?;
        if let Some(old) = self.notes.iter_mut().find(|n| n.id == id) {
            *old = note.clone()
        } else {
            self.notes.push(note.clone())
        }
        Ok(note)
    }
    pub(super) fn add_image(&self, bytes: &[u8]) -> Result<Uuid> {
        if bytes.len() > 64 * 1024 * 1024
            || bytes.len() < 24
            || !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        {
            return Err("Нужен снимок PNG до 64 МБ".into());
        }
        let id = Uuid::new_v4();
        replace(&self.image_path(id), bytes)?;
        Ok(id)
    }
}

#[tauri::command]
pub(super) fn write_note(store: State<Store>, edit: Edit) -> Result<Note> {
    using(store, |p| p.save_note(edit))
}
#[tauri::command]
pub(super) fn store_image(store: State<Store>, request: Request<'_>) -> Result<Uuid> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Нет данных изображения".into());
    };
    using(store, |p| p.add_image(bytes))
}
#[tauri::command]
pub(super) fn load_image(store: State<Store>, id: Uuid) -> Result<Response> {
    using(store, |p| {
        fs::read(p.image_path(id)).map(Response::new).map_err(io)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rich_text_storage() {
        let path = std::env::temp_dir().join(format!("pim-notes-{}", Uuid::new_v4()));
        let mut p = Profile::open(path.clone()).unwrap();
        let cat = p
            .edit_category(None, "Заметки".into(), None, false)
            .unwrap()[1]
            .id;
        let edit = |id, revision| Edit {
            id,
            revision,
            title: "Инструкция".into(),
            cat,
            trash: false,
            body: vec![Part::Block {
                tag: "b".into(),
                children: vec![Part::Text("Текст".into())],
            }],
        };
        let n = p.save_note(edit(None, 0)).unwrap();
        assert!(p.save_note(edit(Some(n.id), 0)).is_err());
        assert!(p.edit_category(Some(cat), "".into(), None, true).is_err());
        assert!(p.add_image(b"not an image").is_err());
        assert!(
            validate(
                &[Part::Block {
                    tag: "script".into(),
                    children: vec![]
                }],
                0
            )
            .is_err()
        );
        let n = p.save_note(edit(Some(n.id), 1)).unwrap();
        let file = p.note_path(n.id);
        drop(p);
        let p = Profile::open(path.clone()).unwrap();
        assert_eq!(
            serde_json::to_value(&p.notes[0]).unwrap(),
            serde_json::to_value(n).unwrap()
        );
        drop(p);
        fs::write(file, "{").unwrap();
        let p = Profile::open(path.clone()).unwrap();
        assert_eq!(p.notes[0].revision, 1);
        drop(p);
        fs::remove_dir_all(path).unwrap();
    }
}
