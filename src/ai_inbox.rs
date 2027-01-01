//! Разбор входящих. Модель выбирает группы, но не задаёт состав переноса и UUID папок.
use super::*;

pub(super) struct Inbox {
    mail: Value,
    account: Uuid,
    groups: Vec<(String, Vec<usize>)>,
    shown: std::collections::HashSet<usize>,
}

fn rows<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map(Vec::as_slice).unwrap_or_default()
}

impl Inbox {
    // Индексы действуют только в этом снимке. Перед применением UI сверяет каждое письмо.
    pub fn new(mut mail: Value, account: Uuid) -> Result<Self> {
        if !rows(&mail, "accounts")
            .iter()
            .any(|a| a["id"] == json!(account))
        {
            return Err("Ящик недоступен".into());
        }
        // В памяти разбора оставляем только карточки выбранного ящика, без тел, HTML и вложений.
        let key = json!(account);
        let mut cards = Vec::new();
        if let Some(messages) = mail["messages"].as_array_mut() {
            for mut m in messages.drain(..) {
                if m["box"] == key && m["folder"] == "inbox" {
                    if let Some(obj) = m.as_object_mut() {
                        obj.retain(|k, _| {
                            matches!(
                                k.as_str(),
                                "id" | "box"
                                    | "folder"
                                    | "from"
                                    | "to"
                                    | "subject"
                                    | "read"
                                    | "at"
                                    | "task"
                                    | "flag"
                                    | "category"
                                    | "trackUntil"
                            )
                        });
                    }
                    cards.push(m);
                }
            }
        }
        mail = json!({"accounts":rows(&mail,"accounts").iter().filter(|a|a["id"]==key).map(|a|json!({"id":key,"email":a["email"]})).collect::<Vec<_>>(),
           "folders":rows(&mail,"folders").iter().filter(|f|f["box"]==key).collect::<Vec<_>>(),
           "rules":rows(&mail,"rules").iter().filter(|r|r["box"]==key).collect::<Vec<_>>()});
        mail["messages"] = Value::Array(cards);
        let mut map = std::collections::BTreeMap::<String, Vec<usize>>::new();
        for (i, m) in rows(&mail, "messages").iter().enumerate() {
            map.entry(field(m, "from").trim().to_lowercase())
                .or_default()
                .push(i);
        }
        let mut groups = map.into_iter().collect::<Vec<_>>();
        groups.sort_by_key(|g| std::cmp::Reverse(g.1.len()));
        Ok(Self {
            mail,
            account,
            groups,
            shown: (1..=12).collect(),
        })
    }
    fn own(&self, k: &str) -> impl Iterator<Item = &Value> {
        let id = json!(self.account);
        rows(&self.mail, k).iter().filter(move |r| r["box"] == id)
    }
    fn has_rule(&self, sender: &str) -> bool {
        self.own("rules").any(|r| {
            r["enabled"] != false
                && r["useFrom"] != false
                && !field(r, "from").trim().is_empty()
                && sender.contains(&field(r, "from").trim().to_lowercase())
        })
    }
    pub fn page(&self, start: usize) -> Value {
        let mut items = Vec::new();
        for (i, (sender, ids)) in self.groups.iter().enumerate().skip(start).take(12) {
            let m = &self.mail["messages"][ids[0]];
            // Две дополнительные темы помогают заметить неоднородную переписку.
            let more = ids
                .iter()
                .skip(1)
                .map(|j| field(&self.mail["messages"][*j], "subject"))
                .filter(|s| *s != field(m, "subject"))
                .take(2)
                .map(|s| s.chars().take(50).collect::<String>())
                .collect::<Vec<_>>();
            items.push(json!({"otherSubjects":more,"group":i+1,"from":sender.chars().take(100).collect::<String>(),"count":ids.len(),"rule":self.has_rule(sender),
                "example":{"id":m["id"],"subject":field(m,"subject").chars().take(80).collect::<String>(),"task":m["task"].is_string()}}));
        }
        let end = start.saturating_add(items.len());
        json!({"inbox":self.groups.iter().map(|g|g.1.len()).sum::<usize>(),"groups":self.groups.len(),"items":items,"next":(end<self.groups.len()).then_some(end)})
    }
    pub fn summary(&self) -> Value {
        let mut v = self.page(0);
        v["folders"] = json!(
            self.own("folders")
                .take(40)
                .map(|r| field(r, "name").chars().take(60).collect::<String>())
                .collect::<Vec<_>>()
        );
        v
    }
    // Готовим обычный mail_plan без записи. Каждая операция заново проверяется по разрешениям.
    fn plan(&self, req: &Ask, args: &Value) -> Result<Action> {
        let entries = rows(args, "groups");
        if !(1..=8).contains(&entries.len()) {
            return Err("Укажи от 1 до 8 групп".into());
        }
        let mut seen = std::collections::HashSet::new();
        let mut actions = vec![];
        // Снимок писем общий, новые папки существуют только в локальном проекте плана.
        let mut mail = self.mail.clone();
        if mail["folders"].is_null() {
            mail["folders"] = json!([])
        }
        let mut found = None;
        for entry in entries {
            let n = entry["group"].as_u64().unwrap_or_default() as usize;
            let (sender, ids) = n
                .checked_sub(1)
                .and_then(|i| self.groups.get(i))
                .ok_or("Укажи номер группы из сводки")?;
            if !self.shown.contains(&n) {
                return Err("Сначала получи эту страницу через mail_groups".into());
            }
            if !seen.insert(n) {
                return Err("Группа указана дважды".into());
            }
            let folder = field(entry, "folder").trim();
            if folder.is_empty()
                || folder.chars().count() > 80
                || [
                    "входящие",
                    "отправленные",
                    "корзина",
                    "удалённые",
                    "черновики",
                    "исходящие",
                ]
                .contains(&folder.to_lowercase().as_str())
            {
                return Err("Укажи название целевой папки".into());
            }
            let mut run = |mail: &Value, name: &str, a: Value| {
                if !req.allowed.iter().any(|s| s == name) {
                    return Err(format!("Команда {name} отключена"));
                }
                mailbox::run(
                    mail,
                    self.account,
                    req.category,
                    name,
                    a,
                    req.mail_session,
                    &mut found,
                )
            };
            let exists = folder.to_lowercase() == "архив"
                || rows(&mail, "folders").iter().any(|f| {
                    f["box"] == json!(self.account)
                        && field(f, "name").to_lowercase() == folder.to_lowercase()
                });
            if !exists {
                let Action::Write(mut op) =
                    run(&mail, "mail_create_folder", json!({"name":folder}))?
                else {
                    return Err("Проверь папку".into());
                };
                let id = Uuid::new_v4();
                op.args["newFolder"] = json!(id);
                mail["folders"]
                    .as_array_mut()
                    .ok_or("Проверь папки")?
                    .push(json!({"box":self.account,"id":id,"name":folder}));
                actions.push(json!({"tool":op.tool,"args":op.args,"category":op.category}));
            }
            if entry["rule"] == true {
                // Правила PIM ищут подстроку. Не предлагать правило, если оно захватит другой известный адрес.
                if self
                    .groups
                    .iter()
                    .any(|(s, _)| s != sender && s.contains(sender))
                {
                    return Err("Правило захватит другой адрес. Повтори перенос без правила".into());
                }
                if !sender.contains('@') || self.has_rule(sender) {
                    return Err(
                        "Уже есть правило отправителя или нет адреса. Повтори без нового правила"
                            .into(),
                    );
                }
                let Action::Write(op) =
                    run(&mail, "mail_rule", json!({"from":sender,"folder":folder}))?
                else {
                    return Err("Проверь правило".into());
                };
                actions.push(json!({"tool":op.tool,"args":op.args,"category":op.category}));
            }
            // Обычный поиск работает по подстроке. Для переноса берём строго исходные UUID группы.
            run(
                &mail,
                "mail_search",
                json!({"folder":"Входящие","from":sender}),
            )?;
            let set = ids
                .iter()
                .map(|i| field(&mail["messages"][*i], "id"))
                .collect::<std::collections::HashSet<_>>();
            let snapshot = found.as_mut().ok_or("Повтори поиск")?;
            snapshot.items.retain(|m| set.contains(field(m, "id")));
            if snapshot.items.len() != ids.len() {
                return Err("Проверь состав группы".into());
            }
            if !req.allowed.iter().any(|s| s == "mail_move_found") {
                return Err("Перенос отключён".into());
            }
            let Action::Write(op) = mailbox::run(
                &mail,
                self.account,
                req.category,
                "mail_move_found",
                json!({"folder":folder}),
                req.mail_session,
                &mut found,
            )?
            else {
                return Err("Нет писем для переноса".into());
            };
            actions.push(json!({"tool":op.tool,"args":op.args,"category":op.category}));
        }
        Ok(Action::Write(Proposal {
            token: Uuid::new_v4(),
            onec: None,
            source: None,
            category: req.category,
            tool: "mail_plan".into(),
            args: json!({"actions":actions}),
        }))
    }
    pub fn call(&mut self, req: &Ask, name: &str, args: Value) -> Result<Action> {
        match name {
            "mail_sort" if req.allowed.iter().any(|s| s == "mail_plan") => self.plan(req, &args),
            "mail_groups" => {
                let start = args["offset"].as_u64().ok_or("Передай offset из next")? as usize;
                if start >= self.groups.len() {
                    return Err("Страницы закончились".into());
                }
                self.shown
                    .extend(start + 1..=(start + 12).min(self.groups.len()));
                Ok(Action::Data(self.page(start)))
            }
            _ => Err("Выбери mail_sort, mail_groups или доступную команду чтения и задач".into()),
        }
    }
}

pub fn schemas() -> [Value; 2] {
    [
        json!({"name":"mail_sort","description":"Предложить перенос 1–8 групп во Входящих по номерам из сводки. Папка создаётся при отсутствии. rule=true добавит для будущих писем правило по подстроке адреса отправителя.","parameters":{"type":"object","properties":{"groups":{"type":"array","items":{"type":"object","properties":{"group":{"type":"integer"},"folder":{"type":"string"},"rule":{"type":"boolean"}},"required":["group","folder"]}}},"required":["groups"]}}),
        json!({"name":"mail_groups","description":"Следующие группы, offset из next","parameters":{"type":"object","properties":{"offset":{"type":"integer"}},"required":["offset"]}}),
    ]
}
