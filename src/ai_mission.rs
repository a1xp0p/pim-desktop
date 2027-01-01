//! Небольшой набор схем для текущего шага. Каталог для поиска остаётся на компьютере.
use super::*;

// Переключение страницы не даёт прав ни на работу с профилем, ни на почту.
fn available(req: &Ask) -> Vec<Value> {
    let mut list = catalog()
        .into_iter()
        .filter(|s| relevant(req, field(s, "name")))
        .collect::<Vec<_>>();
    list.retain(|t| req.allowed.iter().any(|k| t["name"] == *k));
    list.extend(
        work::catalog()
            .iter()
            .filter(|t| work::permitted(req, field(t, "name")))
            .cloned(),
    );
    list
}
// Спецрежим разбора входящих имеет собственный минимальный набор команд.
pub(super) fn paged(req: &Ask) -> bool {
    !req.route.is_empty()
        || req.inbox_category.is_none()
            && (req.work_access || req.mailbox.is_some() && req.allowed.len() > 8)
}
pub(super) fn page(req: &Ask, focus: &[String]) -> Vec<Value> {
    let list = available(req);
    // Для небольшого обычного диалога лишний запрос выбора схем не нужен.
    if req.route.is_empty() && list.len() <= 8 {
        return list;
    }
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
    if req.route.is_empty() {
        for n in [
            "mail_search",
            "mail_read",
            "mail_plan",
            "task_search",
            "calendar_search",
            "data_search",
            "pim_plan",
            "task_create",
        ] {
            if out.len() >= 8 {
                break;
            }
            if let Some(t) = list.iter().find(|t| t["name"] == n)
                && !out.contains(t)
            {
                out.push(t.clone())
            }
        }
        for t in &list {
            if out.len() >= 8 {
                break;
            }
            if !out.contains(t) {
                out.push(t.clone())
            }
        }
    }
    if list.len() > out.len() {
        out.push(json!({"name":"pim_select","description":"Подключить команды на следующий шаг. names — до 8 имён или query — часть имени/описания (task_, deal_, calendar_, mail_, contact_, message_, settings_, library_, data_, note_, file_, service_, record_, planner_, meeting_, link_, report_, import_, export_, quality_, knowledge_, control_, reminder_, category_, tag_, journal_).","parameters":{"type":"object","properties":{"names":{"type":"array","items":{"type":"string"}},"query":{"type":"string"},"offset":{"type":"integer"}},"additionalProperties":false}}));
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
                        || field(t, "section").to_lowercase().contains(&q)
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
    json!({"connected":focus,"more":names.iter().skip(8).collect::<Vec<_>>(),"next":next})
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
