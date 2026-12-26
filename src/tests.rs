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
    for (state, trash) in [(2, false), (3, false), (3, true), (3, false), (1, false)] {
        let mut f = t.fields;
        f.state = state;
        f.trash = trash;
        t = p.upsert(Some(t.id), t.revision, f).unwrap();
        assert_eq!(t.closed.is_some(), state >= 3);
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
