//! Небольшой набор схем для текущего шага. Каталог для поиска остаётся на компьютере.
use super::*;

pub(super) fn messages() -> Value {
    json!({"name":"message_search","description":"Доступная локальная переписка, новые сначала. Без отправки. Даты включительно. query — текст или собеседник, id — одно сообщение, offset из next, position — продолжение длинного текста.","parameters":{"type":"object","properties":{"awaiting":{"type":"boolean","description":"Только последние входящие без последующего отправленного ответа в канале"},"query":{"type":"string"},"since":{"type":"string"},"until":{"type":"string"},"id":{"type":"string"},"offset":{"type":"integer"},"position":{"type":"integer"}},"additionalProperties":false}})
}

// Переключение страницы не даёт прав ни на работу с профилем, ни на почту.
fn available(req: &Ask) -> Vec<Value> {
    let mut list = catalog()
        .into_iter()
        .filter(|s| relevant(req, field(s, "name")))
        .collect::<Vec<_>>();
    if req.work_access {
        list.extend_from_slice(work::catalog())
    }
    list.retain(|t| req.allowed.iter().any(|k| t["name"] == *k));
    if req.message_access {
        list.push(messages())
    }
    list
}
pub(super) fn page(req: &Ask, focus: &[String]) -> Vec<Value> {
    let list = available(req);
    let mut out = vec![];
    for name in focus.iter().chain(&req.route) {
        if out.len() >= 8 {
            break;
        }
        if let Some(t) = list.iter().find(|t| t["name"] == *name)
            && !out.contains(t)
        {
            out.push(t.clone())
        }
    }
    if list.len() > out.len() {
        out.push(json!({"name":"pim_select","description":"Подключить команды на следующий шаг. names — до 8 имён или query — часть имени/описания (task_, calendar_, mail_, data_, note_, file_, service_, record_, planner_, meeting_, link_, report_, import_, export_, quality_, knowledge_, control_, reminder_, category_, tag_, journal_).","parameters":{"type":"object","properties":{"names":{"type":"array","items":{"type":"string"}},"query":{"type":"string"},"offset":{"type":"integer"}},"additionalProperties":false}}));
    }
    out
}
pub(super) fn select(req: &Ask, args: &Value, focus: &mut Vec<String>) -> Value {
    let q = field(args, "query").trim().to_lowercase();
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    let list = available(req);
    let mut names = Vec::new();
    if let Some(requested) = args["names"].as_array().filter(|v| !v.is_empty()) {
        for n in requested.iter().take(8) {
            if let Some(s) = n.as_str()
                && list.iter().any(|t| t["name"] == s)
            {
                names.push(s.to_owned())
            }
        }
    } else {
        names.extend(
            list.iter()
                .filter(|t| {
                    field(t, "name").contains(&q)
                        || field(t, "description").to_lowercase().contains(&q)
                })
                .map(|t| field(t, "name").to_owned())
                .skip(offset)
                .take(25),
        );
    }
    if names.is_empty() {
        return json!({"error":"Нет доступных совпадений. Уточни query или сообщи о нехватке доступа."});
    }
    let next = (names.len() > 24).then_some(offset.saturating_add(24));
    names.truncate(24);
    *focus = names.iter().take(8).cloned().collect();
    json!({"available":names,"connected":focus,"next":next})
}

// Не отрезаем JSON посередине и не теряем смещение следующей страницы.
pub(super) fn compact(name: &str, args: &Value, data: &mut Value) {
    if !matches!(
        name,
        "task_search"
            | "task_find_overdue"
            | "task_find_stalled"
            | "task_find_without_deadline"
            | "calendar_search"
            | "data_search"
            | "data_search_advanced"
            | "mail_search"
    ) {
        return;
    }
    let Some(items) = data["items"].as_array_mut() else {
        return;
    };
    let more = items.len() > 10;
    items.truncate(10);
    for row in items.iter_mut() {
        if let Some(o) = row.as_object_mut() {
            o.retain(|k, v| {
                !v.is_null()
                    && matches!(
                        k.as_str(),
                        "id" | "title"
                            | "name"
                            | "kind"
                            | "day"
                            | "time"
                            | "duration"
                            | "due"
                            | "state"
                            | "priority"
                            | "cat"
                            | "assignee"
                            | "from"
                            | "subject"
                            | "folder"
                            | "linkedTask"
                            | "read"
                    )
            });
            for v in o.values_mut() {
                if let Some(s) = v.as_str()
                    && s.chars().count() > 140
                {
                    *v = json!(format!("{}…", s.chars().take(140).collect::<String>()))
                }
            }
        }
    }
    if more {
        data["next"] = if name == "mail_search" {
            data["items"][9]["id"].clone()
        } else {
            json!(args["offset"].as_u64().unwrap_or(0).saturating_add(10))
        };
    }
}
