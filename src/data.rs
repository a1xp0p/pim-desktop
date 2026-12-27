//! Групповые операции с материалами. Используем блокировку профиля и штатные
//! способы сохранения, чтобы не потерять ревизии, снимки и ссылки на секреты.
use super::*;
use serde_json::{Value, json};
use std::collections::HashSet;

enum Scope {
    Selection(HashSet<Uuid>),
    Branch(HashSet<Uuid>),
}
impl Scope {
    fn includes(&mut self, id: Uuid, cat: Uuid) -> bool {
        match self {
            Self::Selection(ids) => ids.remove(&id),
            Self::Branch(ids) => ids.contains(&cat),
        }
    }
}

impl Profile {
    fn change_materials(&mut self, mut scope: Scope, target: Option<Uuid>) -> Result<()> {
        if target.is_some_and(|id| !self.categories.iter().any(|c| c.id == id)) {
            return Err("Категория не найдена".into());
        }
        let branch = matches!(scope, Scope::Branch(_));
        let mut edits = vec![];
        for n in &self.notes {
            if !scope.includes(n.id, n.cat) {
                continue;
            }
            if n.trash && !branch {
                return Err("Заметка уже удалена".into());
            }
            if target == Some(n.cat) {
                continue;
            }
            edits.push(notes::Edit {
                id: Some(n.id),
                revision: n.revision,
                title: n.title.clone(),
                cat: target.unwrap_or(n.cat),
                body: n.body.clone(),
                trash: n.trash || target.is_none(),
            });
        }
        // Готовим один снимок каждого справочника. Для удаления ветки переносим
        // также связи событий и правил, оставляя исходные идентификаторы записей.
        let mut snapshots = vec![];
        for area in ["services", "records", "calendar", "mail"] {
            if !branch && matches!(area, "calendar" | "mail") {
                continue;
            }
            let path = self.path.join(format!("{area}.json"));
            if !path.try_exists().map_err(io)? {
                continue;
            }
            let mut data: Value = read(&path, &mut self.recovered)?;
            let rows = match area {
                "mail" => &mut data["rules"],
                "records" => &mut data["items"],
                _ => &mut data,
            };
            let mut changed = false;
            for x in rows
                .as_array_mut()
                .ok_or_else(|| format!("Проверьте {area}.json"))?
            {
                let Some(cat) = x["cat"].as_str().and_then(|v| Uuid::parse_str(v).ok()) else {
                    continue;
                };
                let id = x["id"]
                    .as_str()
                    .and_then(|s| Uuid::parse_str(s).ok())
                    .unwrap_or_default();
                if !scope.includes(id, cat) || target == Some(cat) {
                    continue;
                }
                if !branch && x["trash"] == true {
                    return Err("Карточка уже удалена".into());
                }
                if let Some(dest) = target {
                    x["cat"] = json!(dest)
                } else {
                    x["trash"] = json!(true)
                }
                if matches!(area, "services" | "records") {
                    x["modified"] = json!(now())
                }
                changed = true
            }
            if changed {
                snapshots.push((path, data))
            }
        }
        match scope {
            Scope::Selection(mut pending) => self.selected_files(&mut pending, target)?,
            Scope::Branch(ids) => {
                for id in &ids {
                    self.release_category(*id, true)?
                }
                let tasks: Vec<_> = self
                    .tasks
                    .iter()
                    .filter(|t| ids.contains(&t.fields.cat))
                    .cloned()
                    .collect();
                for mut t in tasks {
                    t.fields.cat = Uuid::nil();
                    self.upsert(Some(t.id), t.revision, t.fields)?;
                }
            }
        }
        for edit in edits {
            self.save_note(edit)?;
        }
        for (path, data) in snapshots {
            save(&path, &data)?;
        }
        Ok(())
    }
    fn delete_branch(&mut self, id: Uuid) -> Result<()> {
        if id.is_nil() || !self.categories.iter().any(|c| c.id == id) {
            return Err("Основную или отсутствующую категорию удалить нельзя".into());
        }
        let mut ids = HashSet::from([id]);
        loop {
            let before = ids.len();
            for c in &self.categories {
                if c.parent.is_some_and(|p| ids.contains(&p)) {
                    ids.insert(c.id);
                }
            }
            if ids.len() == before {
                break;
            }
        }
        let keep: Vec<_> = self
            .categories
            .iter()
            .filter(|c| !ids.contains(&c.id))
            .cloned()
            .collect();
        validate_categories(&keep, None)?;
        let dirs = self.check_branch(&ids)?;
        // Сначала переназначаем контакты, чтобы при прерывании удаления не осталось битых ссылок.
        if self.people.iter().any(|p| ids.contains(&p.cat)) {
            let mut people = self.people.clone();
            for p in &mut people {
                if ids.contains(&p.cat) {
                    p.cat = Uuid::nil()
                }
            }
            save(&self.path.join("people.json"), &people)?;
            self.people = people;
        }
        self.change_materials(Scope::Branch(ids), Some(Uuid::nil()))?;
        // Дерево меняем последним. До этого момента даже при сбое все ссылки
        // разрешаются. Удаляем исключительно пустые каталоги, от листьев к корню.
        for dir in dirs {
            fs::remove_dir(&dir)
                .map_err(|e| format!("Не удалось удалить пустую папку {}: {e}", dir.display()))?;
        }
        save(&self.path.join("categories.json"), &keep)?;
        self.categories = keep;
        Ok(())
    }
}
#[tauri::command]
pub(super) fn change_selection(
    store: State<Store>,
    ids: Vec<Uuid>,
    target: Option<Uuid>,
) -> Result<()> {
    if ids.is_empty() {
        return Err("Выберите материалы".into());
    }
    using(store, |p| {
        p.change_materials(Scope::Selection(ids.into_iter().collect()), target)
    })
}
#[tauri::command]
pub(super) fn remove_branch(store: State<Store>, id: Uuid) -> Result<()> {
    using(store, |p| p.delete_branch(id))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn name_collision_keeps_the_whole_selection_in_place() {
        let path = std::env::temp_dir().join(format!("pim-collision-{}", Uuid::new_v4()));
        let mut p = Profile::open(path.clone()).unwrap();
        let mut sources = vec![];
        for name in ["Левая", "Правая"] {
            p.edit_category(None, name.into(), None, false).unwrap();
            let file = p.storage.root.join(name).join("документ.txt");
            fs::write(&file, name).unwrap();
            sources.push((file, name));
        }
        p.index_disk().unwrap();
        let index = parse(&path, "storage");
        let ids = index["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| Uuid::parse_str(e["id"].as_str().unwrap()).unwrap())
            .collect();
        assert!(
            p.change_materials(Scope::Selection(ids), Some(Uuid::nil()))
                .is_err()
        );
        assert_eq!(parse(&path, "storage"), index);
        for (file, name) in sources {
            assert_eq!(fs::read_to_string(file).unwrap(), name)
        }
        drop(p);
        fs::remove_dir_all(path).unwrap()
    }
    #[test]
    fn mixed_selection_and_nested_categories() {
        let path = std::env::temp_dir().join(format!("pim-batch-{}", Uuid::new_v4()));
        let mut p = Profile::open(path.clone()).unwrap();
        let top = p.edit_category(None, "Ветка".into(), None, false).unwrap()[1].id;
        let sub = p
            .edit_category(None, "Лист".into(), Some(top), false)
            .unwrap()[2]
            .id;
        let dir = p.storage.root.join("Ветка/Лист");
        fs::write(dir.join("Образец.txt"), b"abc").unwrap();
        p.index_disk().unwrap();
        let storage: Value = parse(&path, "storage");
        let file = Uuid::parse_str(storage["files"][0]["id"].as_str().unwrap()).unwrap();
        let note = p
            .save_note(notes::Edit {
                id: None,
                revision: 0,
                cat: top,
                title: "Запись".into(),
                body: vec![],
                trash: false,
            })
            .unwrap();
        let service = Uuid::new_v4();
        let custom = Uuid::new_v4();
        save(
            &path.join("services.json"),
            &json!([{"id":service,"cat":top,"accounts":[{"label":"Тест"}]}]),
        )
        .unwrap();
        save(
            &path.join("records.json"),
            &json!({"items":[{"id":custom,"cat":top,"values":{"x":7}}]}),
        )
        .unwrap();
        let batch = || Scope::Selection(HashSet::from([file, note.id, service, custom]));
        p.change_materials(batch(), Some(top)).unwrap();
        assert_eq!(
            fs::read(dir.parent().unwrap().join("Образец.txt")).unwrap(),
            b"abc"
        );
        p.change_materials(batch(), Some(sub)).unwrap();
        assert_eq!(p.notes[0].cat, sub);
        assert_eq!(parse(&path, "services")[0]["cat"], json!(sub));
        assert_eq!(parse(&path, "records")["items"][0]["cat"], json!(sub));
        p.change_materials(batch(), None).unwrap();
        assert!(p.notes[0].trash);
        assert_eq!(parse(&path, "storage")["files"][0]["trash"], true);
        assert_eq!(parse(&path, "services")[0]["trash"], true);
        assert_eq!(parse(&path, "records")["items"][0]["trash"], true);
        p.upsert(
            None,
            0,
            Fields {
                name: "Дело".into(),
                cat: sub,
                ..Default::default()
            },
        )
        .unwrap();
        save(&path.join("mail.json"), &json!({"rules":[{"cat":sub}]})).unwrap();
        fs::write(dir.join("Не учтён"), b"x").unwrap();
        assert!(p.delete_branch(top).is_err());
        assert_eq!(p.notes[0].cat, sub);
        fs::remove_file(dir.join("Не учтён")).unwrap();
        p.delete_branch(top).unwrap();
        assert!(!dir.exists());
        assert!(p.delete_branch(Uuid::nil()).is_err());
        drop(p);
        let p = Profile::open(path.clone()).unwrap();
        assert!(p.tasks[0].fields.cat.is_nil() && p.notes[0].cat.is_nil() && p.notes[0].trash);
        assert_eq!(p.categories.len(), 1);
        assert_eq!(parse(&path, "mail")["rules"][0]["cat"], json!(Uuid::nil()));
        assert_eq!(parse(&path, "records")["items"][0]["values"]["x"], 7);
        assert_eq!(parse(&path, "services")[0]["accounts"][0]["label"], "Тест");
        assert_eq!(
            fs::read(
                p.storage
                    .root
                    .join(&p.categories[0].name)
                    .join("Образец.txt")
            )
            .unwrap(),
            b"abc"
        );
        drop(p);
        fs::remove_dir_all(path).unwrap()
    }
    fn parse(path: &Path, name: &str) -> Value {
        serde_json::from_slice(&fs::read(path.join(format!("{name}.json"))).unwrap()).unwrap()
    }
}
