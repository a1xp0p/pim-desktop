use super::*;
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("pim-test-{}", Uuid::new_v4())))
    }
    fn open(&self) -> Profile {
        Profile::open(self.0.clone()).unwrap()
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn sample() -> Fields {
    Fields {
        name: "Дело".into(),
        priority: 1,
        ..Default::default()
    }
}
#[test]
fn requester_and_formatted_description_survive_restart() {
    let dir = Temp::new();
    let mut p = dir.open();
    p.person(None, "Автор".into(), false).unwrap();
    let requester = p.people[1].id;
    let fields = Fields {
        requester,
        rich: "<b>Текст</b>".into(),
        description: "Текст".into(),
        ..sample()
    };
    p.upsert(None, 0, fields).unwrap();
    drop(p);
    let mut p = dir.open();
    assert_eq!(p.tasks[0].fields.requester, requester);
    assert_eq!(p.tasks[0].fields.rich, "<b>Текст</b>");
    assert!(p.person(Some(requester), String::new(), true).is_err());
    assert!(open_web_link("file:///example".into()).is_err());
}
#[test]
fn persistence_and_lock() {
    let dir = Temp::new();
    let mut p = dir.open();
    assert!(Profile::open(dir.0.clone()).is_err());
    let t = p.upsert(None, 0, sample()).unwrap();
    drop(p);
    let mut p = dir.open();
    assert_eq!(p.tasks[0].id, t.id);
    assert_eq!(p.upsert(None, 0, sample()).unwrap().number, 2);
    assert!(p.upsert(Some(t.id), 0, sample()).is_err());
}
#[test]
fn history_and_restore() {
    let dir = Temp::new();
    let mut p = dir.open();
    let mut t = p.upsert(None, 0, sample()).unwrap();
    for (state, trash) in [(2, false), (5, false), (5, true), (5, false), (1, false)] {
        let mut f = t.fields;
        f.state = state;
        f.trash = trash;
        t = p.upsert(Some(t.id), t.revision, f).unwrap();
        assert_eq!(t.closed.is_some(), state >= 5);
        assert_eq!(t.deleted.is_some(), trash)
    }
    assert_eq!(t.history.len(), 6)
}
#[test]
fn categories() {
    let dir = Temp::new();
    let mut p = dir.open();
    let cat = p.edit_category(None, "Дом".into(), None, false).unwrap()[1].id;
    let sub = p
        .edit_category(None, "Ремонт".into(), Some(cat), false)
        .unwrap()[2]
        .id;
    assert!(
        p.edit_category(Some(cat), "Дом".into(), Some(sub), false)
            .is_err()
    );
    assert!(p.edit_category(Some(cat), "".into(), None, true).is_err());
    p.upsert(
        None,
        0,
        Fields {
            cat: sub,
            trash: true,
            ..sample()
        },
    )
    .unwrap();
    assert!(p.edit_category(Some(sub), "".into(), None, true).is_err());
    p.edit_category(Some(sub), "Кухня".into(), None, false)
        .unwrap();
    p.edit_category(Some(cat), "".into(), None, true).unwrap();
    drop(p);
    assert_eq!(dir.open().tasks[0].fields.cat, sub)
}
#[test]
fn recovery() {
    let dir = Temp::new();
    let mut p = dir.open();
    let t = p.upsert(None, 0, sample()).unwrap();
    p.upsert(
        Some(t.id),
        1,
        Fields {
            state: 3,
            ..sample()
        },
    )
    .unwrap();
    let path = p.task_path(t.id);
    drop(p);
    fs::write(&path, "{").unwrap();
    let p = dir.open();
    assert_eq!(p.tasks[0].revision, 1);
    assert_eq!(p.recovered.len(), 1);
    drop(p);
    assert!(dir.open().recovered.is_empty())
}
#[test]
fn invalid_data() {
    let dir = Temp::new();
    let mut p = dir.open();
    assert!(p.upsert(None, 0, Fields::default()).is_err());
    assert!(
        p.upsert(
            None,
            0,
            Fields {
                due: "2026-02-29".into(),
                ..sample()
            }
        )
        .is_err()
    );
    assert!(
        p.upsert(
            None,
            0,
            Fields {
                state: 8,
                ..sample()
            }
        )
        .is_err()
    );
    assert!(p.tasks.is_empty())
}
#[test]
fn failed_write_keeps_previous() {
    let dir = Temp::new();
    let mut p = dir.open();
    let t = p.upsert(None, 0, sample()).unwrap();
    fs::create_dir(p.task_path(t.id).with_extension("tmp")).unwrap();
    assert!(
        p.upsert(
            Some(t.id),
            1,
            Fields {
                state: 3,
                ..sample()
            }
        )
        .is_err()
    );
    assert_eq!(p.tasks[0].revision, 1);
    drop(p);
    assert_eq!(dir.open().tasks[0].revision, 1);
}
#[test]
fn legacy_statuses() {
    let dir = Temp::new();
    let mut p = dir.open();
    for state in 0..5 {
        let t = p.upsert(None, 0, Fields { state, ..sample() }).unwrap();
        let mut old = serde_json::to_value(&t).unwrap();
        old["schema"] = 1.into();
        old["scope"] = 1.into();
        old.as_object_mut().unwrap().remove("assignee");
        save(&p.task_path(t.id), &old).unwrap();
    }
    drop(p);
    let p = dir.open();
    for t in p.tasks {
        assert_eq!(t.fields.state, [0, 2, 4, 5, 6][t.number as usize - 1]);
        assert_eq!(t.history[0].state, t.fields.state);
        assert!(t.fields.assignee.is_nil());
        assert!(serde_json::to_value(&t).unwrap().get("scope").is_none());
    }
}
#[test]
fn people_and_assignments() {
    let dir = Temp::new();
    let mut p = dir.open();
    let id = p.person(None, "Алексей".into(), false).unwrap()[1].id;
    assert!(p.person(None, "алексей".into(), false).is_err());
    assert!(p.person(Some(Uuid::nil()), "".into(), true).is_err());
    let t = p
        .upsert(
            None,
            0,
            Fields {
                assignee: id,
                state: 3,
                ..sample()
            },
        )
        .unwrap();
    assert!(t.closed.is_none());
    assert!(p.person(Some(id), "".into(), true).is_err());
    p.person(Some(id), "Александр".into(), false).unwrap();
    drop(p);
    let mut p = dir.open();
    assert_eq!(p.people[1].name, "Александр");
    assert_eq!(p.tasks[0].fields.assignee, id);
    p.upsert(Some(t.id), 1, sample()).unwrap();
    assert_eq!(p.person(Some(id), "".into(), true).unwrap().len(), 1);
}
#[test]
fn category_depth_limit_covers_descendants() {
    let dir = Temp::new();
    let mut p = dir.open();
    let mut path = vec![];
    for i in 1..=5 {
        let item = p
            .edit_category(None, format!("Уровень {i}"), path.last().copied(), false)
            .unwrap();
        path.push(item.last().unwrap().id);
    }
    assert!(
        p.edit_category(None, "Шестой".into(), Some(path[4]), false)
            .is_err()
    );
    assert!(
        p.edit_category(Some(path[0]), "Ветка".into(), Some(Uuid::nil()), false)
            .is_err()
    );
    drop(p);
    let p = dir.open();
    assert_eq!(p.categories.len(), 6);
    assert_eq!(p.categories[1].parent, None);
}
#[test]
fn legacy_people_keep_links_and_notifications() {
    let dir = Temp::new();
    let mut p = dir.open();
    let id = Uuid::new_v4();
    save(
        &p.path.join("people.json"),
        &serde_json::json!([{"id":Uuid::nil(),"name":"Я"},{"id":id,"name":"Контакт"}]),
    )
    .unwrap();
    let mut fields = sample();
    fields.assignee = Uuid::nil();
    p.upsert(None, 0, fields).unwrap();
    drop(p);
    let mut p = dir.open();
    assert!(p.people[1].routes.is_empty());
    p.contact(
        Some(id),
        "Коллега".into(),
        false,
        Some([("email".to_string(), "test@example.invalid".to_string())].into()),
    )
    .unwrap();
    let t = p
        .upsert(
            None,
            0,
            Fields {
                notify: vec![id],
                ..sample()
            },
        )
        .unwrap();
    assert!(p.person(Some(id), String::new(), true).is_err());
    drop(p);
    let p = dir.open();
    assert_eq!(p.people[1].routes["email"], "test@example.invalid");
    assert_eq!(
        p.tasks.iter().find(|x| x.id == t.id).unwrap().fields.notify,
        [id]
    );
}

#[test]
fn viewed_contact_can_be_removed_but_draft_is_protected() {
    let dir = Temp::new();
    let mut p = dir.open();
    let id = p.person(None, "Тестовый контакт".into(), false).unwrap()[1].id;
    let key = serde_json::json!({"contact":id}).to_string();
    for text in ["Неотправленное сообщение", ""] {
        save(&p.path.join("talk.json"),&serde_json::json!({"messages":[],"drafts":{(key.clone()):{"text":text,"parts":[]}},"assistants":{(key.clone()):[]},"last":{(id.to_string()):"email"}})).unwrap();
        assert_eq!(
            p.person(Some(id), String::new(), true).is_ok(),
            text.is_empty()
        );
    }
}

#[test]
fn task_graph_rejects_cycles() {
    let dir = Temp::new();
    let mut p = dir.open();
    let a = p.upsert(None, 0, sample()).unwrap();
    let mut fields = sample();
    fields.work = serde_json::json!({"parent":a.id,"deps":[a.id]});
    let b = p.upsert(None, 0, fields).unwrap();
    for w in [
        serde_json::json!({"deps":[b.id]}),
        serde_json::json!({"parent":b.id}),
    ] {
        let mut changed = a.fields.clone();
        changed.work = w;
        assert!(p.upsert(Some(a.id), a.revision, changed).is_err());
    }
    drop(p);
    assert_eq!(
        dir.open()
            .tasks
            .iter()
            .find(|x| x.id == a.id)
            .unwrap()
            .revision,
        1
    );
}

#[test]
fn legacy_and_bitrix_cards() {
    let dir = Temp::new();
    let mut p = dir.open();
    let mut old = serde_json::to_value(sample()).unwrap();
    for key in ["deal", "crmStage", "bitrixId"] {
        old.as_object_mut().unwrap().remove(key);
    }
    let mut fields: Fields = serde_json::from_value(old).unwrap();
    assert!(!fields.deal && fields.crm_stage.is_empty());
    fields.bitrix_id = "example.invalid/task/12".into();
    let t = p.upsert(None, 0, fields.clone()).unwrap();
    let changed = p
        .upsert(
            Some(t.id),
            t.revision,
            Fields {
                trash: true,
                ..sample()
            },
        )
        .unwrap();
    assert_eq!(changed.fields.bitrix_id, fields.bitrix_id);
    assert!(p.upsert(None, 0, fields).is_err());
}
