use super::*;
#[path = "ai_mail_files.rs"]
pub(super) mod attachments;
#[path = "ai_mail_extra.rs"]
mod extra;

// Схемы общие для настроек PIM и обоих форматов API. Ящик задаёт только человек.
pub(super) fn tools() -> Vec<Value> {
    let s = json!({"type":"string"});
    let id = json!({"type":"string","description":"UUID письма из mail_search или подборки"});
    let flag = json!({"type":"boolean"});
    let folder =
        json!({"type":"string","description":"Название папки этого ящика, например Архив"});
    let spec = |name: &str, description: &str, properties: Value, required: Vec<&str>| json!({"name":name,"description":description,"parameters":{"type":"object","properties":properties,"required":required,"additionalProperties":false}});
    let mut list = vec![
        spec(
            "mail_search",
            "Поиск по локальной почте выбранного ящика без черновиков, исходящих и удалённых. query ищет подстроку в теме, адресах и тексте. Фильтры действуют вместе. total — число всех совпадений, до 20 карточек за страницу. Для следующей страницы того же поиска передай только after из next. Для групповой операции все страницы уже учтены. Без фильтров вернёт первые письма и список папок.",
            json!({"query":s,"from":s,"subject":s,"folder":folder,"unread":flag,"after":id}),
            vec![],
        ),
        spec(
            "mail_move_found",
            "Переместить все письма последнего mail_search в Архив или существующую папку. Все страницы сразу, одно подтверждение. Требует mail_search.",
            json!({"folder":folder}),
            vec!["folder"],
        ),
        spec(
            "mail_mark_found_read",
            "Пометить прочитанными все непрочитанные письма последнего mail_search на всех страницах. Одно подтверждение. Требует mail_search.",
            json!({}),
            vec![],
        ),
        spec(
            "mail_read",
            "Прочитать текст письма без изменения статуса. До 12000 символов, без вложений.",
            json!({"id":id}),
            vec!["id"],
        ),
        spec(
            "mail_move",
            "Переместить одно письмо в Архив или существующую пользовательскую папку выбранного ящика.",
            json!({"id":id,"folder":folder}),
            vec!["id", "folder"],
        ),
        spec(
            "mail_mark_read",
            "Пометить одно письмо прочитанным.",
            json!({"id":id}),
            vec!["id"],
        ),
        spec(
            "mail_task",
            "Создать связанную задачу по письму в выбранной категории. title — название, text — описание, due — срок ГГГГ-ММ-ДД. Без text используется текст письма.",
            json!({"id":id,"title":s,"text":s,"due":s}),
            vec!["id", "title"],
        ),
        spec(
            "mail_rule",
            "Создать правило для будущих входящих. from и subject — подстроки, вместе действуют через И. Нужно хотя бы одно условие и действие. folder — Архив или своя папка, markRead — прочитать, task — создать задачу.",
            json!({"from":s,"subject":s,"folder":folder,"markRead":flag,"task":flag}),
            vec![],
        ),
        spec(
            "mail_compose",
            "Подготовить новое письмо одному адресату to (email), subject — тема, text — обычный текст. Решение об отправке принимает пользователь.",
            json!({"to":s,"subject":s,"text":s}),
            vec!["to", "subject", "text"],
        ),
        spec(
            "mail_reply",
            "Подготовить ответ отправителю полученного письма в той же цепочке. Адрес определяется оригиналом. Отправку выбирает пользователь.",
            json!({"id":id,"text":s}),
            vec!["id", "text"],
        ),
    ];
    list.extend(extra::tools());
    list
}
fn rows<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map(Vec::as_slice).unwrap_or_default()
}

// Снимок хранится только в памяти. Смена диалога или ящика меняет ключ сессии.
// На следующих страницах новые поступления не сдвигают состав группы.
pub(super) struct Found {
    pub session: Uuid,
    pub account: Uuid,
    pub items: Vec<Value>,
    filters: Value,
}
pub(super) fn group(tool: &str) -> bool {
    matches!(tool, "mail_move_found" | "mail_mark_found_read")
}
// В ответ модели не копируем структуру аккаунта, HTML, пути файлов и служебные поля.
pub(super) fn run(
    mail: &Value,
    account: Uuid,
    category: Uuid,
    tool: &str,
    mut a: Value,
    session: Option<Uuid>,
    found: &mut Option<Found>,
) -> Result<Action> {
    let key = json!(account);
    let acc = rows(mail, "accounts")
        .iter()
        .find(|x| x["id"] == key)
        .ok_or("Ящик недоступен")?;
    let mut folders = vec![
        ("Входящие", "inbox"),
        ("Отправленные", "sent"),
        ("Архив", "archive"),
    ];
    folders.extend(
        rows(mail, "folders")
            .iter()
            .filter(|x| x["box"] == key)
            .map(|x| (field(x, "name"), field(x, "id"))),
    );
    let messages = rows(mail, "messages")
        .iter()
        .filter(|m| m["box"] == key && folders.iter().any(|(_, id)| m["folder"] == *id));
    let label = |m: &Value| {
        folders
            .iter()
            .find(|(_, id)| m["folder"] == *id)
            .map(|p| p.0)
            .unwrap_or_default()
    };
    let card = |m: &Value| json!({"id":m["id"],"subject":m["subject"],"from":m["from"],"to":m["to"],"folder":label(m),"read":m["read"]==true,"unix":m["at"],"linkedTask":m["task"],"flag":m["flag"],"category":m["category"],"trackUntil":m["trackUntil"]});
    if matches!(
        tool,
        "mail_list_accounts"
            | "mail_list_folders"
            | "mail_read_many"
            | "mail_get_thread"
            | "mail_top_senders"
            | "mail_get_statistics"
            | "mail_find_unanswered"
            | "mail_find_duplicates"
    ) {
        return extra::analyze(tool, &a, acc, &folders, messages.collect(), card).map(Action::Data);
    }
    if matches!(tool, "mail_search" | "mail_search_advanced") {
        let period = extra::period(&a)?;
        let query = field(&a, "query").trim().to_lowercase();
        let after = a.get("after").cloned();
        if after.is_none() {
            let mut items = Vec::new();
            for m in messages {
                if tool == "mail_search_advanced" && !extra::matches(m, &a, period) {
                    continue;
                }
                if a["unread"]
                    .as_bool()
                    .is_some_and(|u| u == (m["read"] == true))
                    || !field(&a, "folder").is_empty()
                        && field(&a, "folder").to_lowercase() != label(m).to_lowercase()
                    || ["from", "subject"].iter().any(|k| {
                        !field(m, k)
                            .to_lowercase()
                            .contains(&field(&a, k).trim().to_lowercase())
                    })
                    || !query.is_empty()
                        && !["from", "sender", "to", "subject", "body"]
                            .iter()
                            .any(|k| field(m, k).to_lowercase().contains(&query))
                {
                    continue;
                }
                items.push(card(m));
            }
            *found = Some(Found {
                session: session.unwrap_or_default(),
                account,
                items,
                filters: a,
            });
        }
        let snapshot = found
            .as_ref()
            .filter(|f| f.account == account && f.session == session.unwrap_or_default())
            .ok_or("Повторите поиск")?;
        let start = if let Some(cursor) = after {
            snapshot
                .items
                .iter()
                .position(|v| v["id"] == cursor)
                .ok_or("Позиция поиска недоступна")?
                + 1
        } else {
            0
        };
        let total = snapshot.items.len();
        let items = &snapshot.items[start..total.min(start + 20)];
        let next = if start + items.len() < total {
            items[19]["id"].clone()
        } else {
            Value::Null
        };
        return Ok(Action::Data(
            json!({"total":total,"items":items,"next":next,"folders":folders.iter().map(|p|p.0).collect::<Vec<_>>()}),
        ));
    }
    if tool == "mail_find_overdue_replies" {
        let today = time::OffsetDateTime::now_utc().date().to_string();
        let items = messages
            .clone()
            .filter(|m| {
                m["trackUntil"].as_str().is_some_and(|s| s < today.as_str())
                    && !messages
                        .clone()
                        .any(|r| r["remote"].is_string() && r["parent"] == m["mid"])
            })
            .map(|m| json!({"message":card(m),"due":m["trackUntil"]}))
            .collect();
        return Ok(Action::Data(extra::page(items, &a, 50)));
    }
    if tool.ends_with("_rule") || matches!(tool, "mail_list_rules" | "mail_find_rule_conflicts") {
        let rules: Vec<_> = rows(mail, "rules")
            .iter()
            .filter(|r| r["box"] == key)
            .collect();
        let inbox: Vec<_> = messages
            .clone()
            .filter(|m| m["folder"] == "inbox")
            .collect();
        if tool == "mail_list_rules" {
            return Ok(Action::Data(json!(rules)));
        }
        if tool == "mail_find_rule_conflicts" {
            return Ok(Action::Data(extra::conflicts(&rules, &inbox, &a)));
        }
        let rule = if a["ruleId"].is_string() {
            (*rules
                .iter()
                .find(|r| r["id"] == a["ruleId"])
                .ok_or("Правило не найдено")?)
            .clone()
        } else {
            a.clone()
        };
        if matches!(tool, "mail_test_rule" | "mail_apply_rule") {
            if field(&rule, "from").trim().is_empty() && field(&rule, "subject").trim().is_empty() {
                return Err("Укажите условие правила".into());
            }
            let hits = inbox
                .iter()
                .filter(|m| extra::rule_matches(&rule, m))
                .map(|m| card(m))
                .collect::<Vec<_>>();
            if tool == "mail_test_rule" {
                return Ok(Action::Data(extra::page(hits, &a, 50)));
            }
            a["hits"] = json!(hits);
        }
        a["prior"] = rule;
    }
    if tool == "mail_list_drafts" {
        let drafts=rows(mail,"messages").iter().filter(|m|m["box"]==key&&m["folder"]=="draft").map(|m|json!({"id":m["id"],"to":m["to"],"subject":m["subject"],"attachments":rows(m,"parts").len()})).collect();
        let mut result = extra::page(drafts, &a, 50);
        result["templates"] = json!(
            rows(mail, "templates")
                .iter()
                .filter(|t| t["box"] == key)
                .map(|t| &t["name"])
                .collect::<Vec<_>>()
        );
        return Ok(Action::Data(result));
    }
    if tool == "mail_apply_template" {
        let t = rows(mail, "templates")
            .iter()
            .find(|t| t["box"] == key && t["name"] == a["name"])
            .ok_or("Нет такого шаблона")?;
        a["subject"] = t["subject"].clone();
        a["text"] = t["text"].clone()
    }
    // Для дополнительных операций фиксируем доступные цели и состояние до подтверждения.
    if extra::tools()
        .iter()
        .any(|s| s["name"] == tool && s["reading"] == false)
    {
        let mut targets = Vec::new();
        let single = [a["id"].clone()];
        let many = rows(&a, "ids").to_vec();
        let ids = if a["id"].is_string() {
            &single[..]
        } else {
            &many[..]
        };
        for id in ids {
            let m = rows(mail, "messages")
                .iter()
                .find(|m| {
                    m["id"] == *id
                        && m["box"] == key
                        && if tool == "mail_restore" {
                            m["folder"] == "trash"
                        } else if matches!(
                            tool,
                            "mail_edit_draft" | "mail_schedule_send" | "mail_add_attachment"
                        ) {
                            m["folder"] == "draft"
                        } else {
                            folders.iter().any(|(_, f)| m["folder"] == *f)
                        }
                })
                .ok_or("Письмо недоступно для операции")?;
            if tool == "mail_reply_all" {
                if !m["remote"].is_string() || !m["recipients"].is_array() {
                    return Err("Нет сохранённых адресатов для ответа всем".into());
                }
                let mut addresses = vec![];
                for addr in std::iter::once(&m["from"]).chain(rows(m, "recipients")) {
                    let s = addr.as_str().unwrap_or("").trim().to_lowercase();
                    if s != field(acc, "email").to_lowercase()
                        && !addresses.contains(&s)
                        && s.parse::<lettre::Address>().is_ok()
                    {
                        addresses.push(s)
                    }
                }
                if addresses.is_empty() {
                    return Err("Нет адресатов".into());
                }
                a["to"] = json!(addresses.join(", "));
                a["subject"] = json!(format!("Re: {}", field(m, "subject")));
            }
            if tool == "mail_forward" {
                a["subject"] = json!(format!("Fwd: {}", field(m, "subject")))
            }
            if matches!(
                tool,
                "mail_forward" | "mail_schedule_send" | "mail_edit_draft" | "mail_add_attachment"
            ) {
                a["draft"] = json!({"to":m["to"],"body":m["body"],"parts":rows(m,"parts").iter().map(|p|json!({"name":p["name"],"id":p["id"]})).collect::<Vec<_>>()})
            }
            if a["part"].is_string() {
                let part = rows(m, "parts")
                    .iter()
                    .find(|p| p["id"] == a["part"])
                    .ok_or("Вложение не найдено")?;
                a["attachment"] = part["name"].clone();
            }
            targets.push(json!({"id":id,"subject":m["subject"],"from":m["from"],"folder":m["folder"],"read":m["read"]}));
        }
        a["targets"] = json!(targets);
        a["box"] = key;
        a["account"] = acc["email"].clone();
        return Ok(Action::Write(Proposal {
            onec: None,
            source: None,
            token: Uuid::new_v4(),
            category,
            tool: tool.into(),
            args: a,
        }));
    }
    if !group(tool) && !matches!(tool, "mail_compose" | "mail_rule") {
        let m = messages
            .clone()
            .find(|m| m["id"] == a["id"])
            .ok_or("Письмо недоступно в выбранном ящике")?;
        if tool == "mail_read" {
            let mut result = card(m);
            let mut chars = field(m, "body").chars();
            result["text"] = json!(chars.by_ref().take(12000).collect::<String>());
            result["truncated"] = json!(chars.next().is_some());
            return Ok(Action::Data(result));
        }
        if tool == "mail_task" && m["task"].is_string() {
            return Err("У письма уже есть задача".into());
        }
        a["original"] = card(m);
        if tool == "mail_reply" {
            if !m["remote"].is_string() {
                return Err("Ответ доступен только для полученного письма".into());
            }
            a["to"] = m["from"].clone();
            a["subject"] = json!(format!("Re: {}", field(m, "subject")));
        }
    }
    if matches!(tool, "mail_reply" | "mail_compose")
        && (field(&a, "to").parse::<lettre::Address>().is_err()
            || field(&a, "subject").contains(['\r', '\n']))
    {
        return Err("Проверьте адрес и тему".into());
    }
    if a.get("folder").is_some() {
        let target = folders
            .iter()
            .skip(2)
            .find(|(name, _)| name.to_lowercase() == field(&a, "folder").trim().to_lowercase())
            .ok_or("Выберите архив или папку этого ящика")?;
        a["destination"] = json!(target.1);
        a["folder"] = json!(target.0);
    }
    if tool == "mail_rule"
        && (field(&a, "from").trim().is_empty() && field(&a, "subject").trim().is_empty()
            || a["markRead"] != true && a["task"] != true && a["destination"].is_null())
    {
        return Err("Для правила нужны условие и действие".into());
    }
    if group(tool) {
        let Some(f) = found
            .as_ref()
            .filter(|f| Some(f.session) == session && f.account == account)
        else {
            return Ok(Action::Data(
                json!({"error":"Сначала вызови mail_search с условиями пользователя"}),
            ));
        };
        // Не предлагаем менять письма, уже находящиеся в нужном состоянии.
        // После первого действия можно обработать ту же группу повторно.
        // Состав фиксирован, но статус и папку для просмотра берём из текущей почты.
        let ids: std::collections::HashSet<_> = f.items.iter().map(|m| field(m, "id")).collect();
        let current: Vec<_> = messages
            .filter(|m| ids.contains(field(m, "id")))
            .map(card)
            .collect();
        if current.len() != f.items.len() {
            return Err("Состав почты изменился. Повторите поиск".into());
        }
        let batch: Vec<_> = current
            .into_iter()
            .filter(|v| {
                if tool == "mail_move_found" {
                    v["folder"] != a["folder"]
                } else {
                    v["read"] != true
                }
            })
            .collect();
        if batch.is_empty() {
            return Ok(Action::Data(
                json!({"total":f.items.len(),"changed":0,"message":"Нет писем для изменения"}),
            ));
        }
        a["batch"] = json!(batch);
        a["total"] = json!(f.items.len());
        a["filters"] = f.filters.clone();
    }
    a["box"] = key;
    a["account"] = acc["email"].clone();
    Ok(Action::Write(Proposal {
        onec: None,
        source: None,
        token: Uuid::new_v4(),
        category,
        tool: tool.into(),
        args: a,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_pages_share_a_fixed_group() {
        let id = Uuid::new_v4();
        let session = Uuid::new_v4();
        let messages:Vec<_>=(0..45).map(|i|json!({"box":id,"id":Uuid::new_v4(),"folder":"inbox","read":i==1,"subject":if i==0{"другое"}else{"План"}})).collect();
        let mut mail = json!({"accounts":[{"id":id}],"messages":messages});
        let mut snapshot = None;
        let Action::Data(first) = run(
            &mail,
            id,
            id,
            "mail_search",
            json!({"subject":"план"}),
            Some(session),
            &mut snapshot,
        )
        .unwrap() else {
            panic!()
        };
        assert_eq!(first["total"], 44);
        assert_eq!(rows(&first, "items").len(), 20);
        mail["messages"]
            .as_array_mut()
            .unwrap()
            .push(json!({"box":id,"id":Uuid::new_v4(),"folder":"inbox","subject":"План"}));
        let Action::Data(next) = run(
            &mail,
            id,
            id,
            "mail_search",
            json!({"after":first["next"]}),
            Some(session),
            &mut snapshot,
        )
        .unwrap() else {
            panic!()
        };
        assert_eq!(next["total"], 44);
        for (name, args, count) in [
            ("mail_move_found", json!({"folder":"Архив"}), 44),
            ("mail_mark_found_read", json!({}), 43),
        ] {
            let Action::Write(op) = run(
                &mail,
                id,
                id,
                name,
                args.clone(),
                Some(session),
                &mut snapshot,
            )
            .unwrap() else {
                panic!()
            };
            assert_eq!(rows(&op.args, "batch").len(), count);
            assert!(matches!(
                run(
                    &mail,
                    id,
                    id,
                    name,
                    args,
                    Some(Uuid::new_v4()),
                    &mut snapshot
                ),
                Ok(Action::Data(_))
            ));
        }
        mail["messages"][2]["folder"] = json!("trash");
        assert!(
            run(
                &mail,
                id,
                id,
                "mail_mark_found_read",
                json!({}),
                Some(session),
                &mut snapshot
            )
            .is_err()
        );
    }
    #[test]
    fn mailbox_scope_and_actions() {
        let id = Uuid::new_v4();
        let account = Uuid::new_v4();
        let mail = json!({"accounts":[{"id":account,"email":"test@example.invalid","login":"hidden"}],"folders":[{"id":"other","box":"another","name":"Чужая"}],"messages":[
 {"id":id,"box":account,"from":"test@example.invalid","subject":"Встреча","body":"План","remote":"uid","folder":"inbox"},
 {"id":"secret","box":"another","folder":"inbox"},{"id":"deleted","box":account,"folder":"trash"}]});
        let call = |name, args| run(&mail, account, account, name, args, None, &mut None);
        let Action::Data(data) =
            call("mail_search", json!({"query":"пЛАН","unread":true})).unwrap()
        else {
            panic!()
        };
        assert_eq!(data["items"][0]["id"], json!(id));
        assert!(!data.to_string().contains("План"));
        let Action::Data(all) = call("mail_search", json!({})).unwrap() else {
            panic!()
        };
        assert_eq!(rows(&all, "items").len(), 1);
        assert!(!all.to_string().contains("hidden"));
        let Action::Data(top) = call("mail_top_senders", json!({})).unwrap() else {
            panic!()
        };
        assert_eq!(top["items"][0]["total"], 1);
        assert_eq!(top["items"][0]["unread"], 1);
        assert!(!top.to_string().contains("План"));
        for denied in ["secret", "deleted"] {
            assert!(call("mail_read", json!({"id":denied})).is_err())
        }
        assert!(call("mail_move", json!({"id":id,"folder":"Чужая"})).is_err());
        assert!(call("mail_rule", json!({"markRead":true})).is_err());
        assert!(call("mail_rule", json!({"from":"test"})).is_err());
        assert!(call("mail_compose", json!({"to":"bad"})).is_err());
        let Action::Write(reply) = call("mail_reply", json!({"id":id,"text":"Да"})).unwrap()
        else {
            panic!()
        };
        assert_eq!(reply.args["to"], "test@example.invalid");
        assert_eq!(reply.args["subject"], "Re: Встреча");
    }
}
