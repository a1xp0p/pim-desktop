use super::*;

// Схемы общие для настроек PIM и обоих форматов API. Ящик задаёт только человек.
pub(super) fn tools() -> Vec<Value> {
    let s = json!({"type":"string"});
    let id = json!({"type":"string","description":"UUID письма из mail_search или подборки"});
    let flag = json!({"type":"boolean"});
    let folder =
        json!({"type":"string","description":"Название папки этого ящика, например Архив"});
    let spec = |name: &str, description: &str, properties: Value, required: Vec<&str>| json!({"name":name,"description":description,"parameters":{"type":"object","properties":properties,"required":required,"additionalProperties":false}});
    vec![
        spec(
            "mail_search",
            "Поиск по локальной почте выбранного ящика без черновиков, исходящих и удалённых. query ищет подстроку в теме, адресах и тексте. Фильтры действуют вместе. До 20 карточек, next передай в after. Без фильтров вернёт первые письма и список папок.",
            json!({"query":s,"from":s,"subject":s,"folder":folder,"unread":flag,"after":id}),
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
    ]
}
fn rows<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map(Vec::as_slice).unwrap_or_default()
}

// В ответ модели не копируем структуру аккаунта, HTML, пути файлов и служебные поля.
pub(super) fn run(
    mail: &Value,
    account: Uuid,
    category: Uuid,
    tool: &str,
    mut a: Value,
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
    let card = |m: &Value| json!({"id":m["id"],"subject":m["subject"],"from":m["from"],"to":m["to"],"folder":label(m),"read":m["read"]==true,"unix":m["at"],"linkedTask":m["task"]});
    if tool == "mail_search" {
        let query = field(&a, "query").trim().to_lowercase();
        let mut after = a["after"].is_string();
        let mut items = Vec::new();
        for m in messages {
            if after {
                after = m["id"] != a["after"];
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
            if items.len() > 20 {
                break;
            }
        }
        if after {
            return Err("Позиция поиска недоступна".into());
        }
        let next = if items.len() > 20 {
            items.pop();
            items[19]["id"].clone()
        } else {
            Value::Null
        };
        return Ok(Action::Data(
            json!({"items":items,"next":next,"folders":folders.iter().map(|p|p.0).collect::<Vec<_>>()}),
        ));
    }
    if !matches!(tool, "mail_compose" | "mail_rule") {
        let m = messages
            .into_iter()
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
    fn mailbox_scope_and_actions() {
        let id = Uuid::new_v4();
        let account = Uuid::new_v4();
        let mail = json!({"accounts":[{"id":account,"email":"test@example.invalid","login":"hidden"}],"folders":[{"id":"other","box":"another","name":"Чужая"}],"messages":[
 {"id":id,"box":account,"from":"test@example.invalid","subject":"Встреча","body":"План","remote":"uid","folder":"inbox"},
 {"id":"secret","box":"another","folder":"inbox"},{"id":"deleted","box":account,"folder":"trash"}]});
        let call = |name, args| run(&mail, account, account, name, args);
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
