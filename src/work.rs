//! Реестр инструментов рабочего профиля. Выбор команды и разрешения остаются в Rust.
//! WebView выполняет чтение и предварительный расчёт в активном профиле без записи.
use super::*;
use std::sync::OnceLock;
use tauri::Emitter;
use tokio::sync::oneshot;

#[derive(Default)]
pub(super) struct Pending(Mutex<Option<Response>>);
type Response = (Uuid, oneshot::Sender<Value>);

fn property(name: &str) -> Value {
    match name {
        "tags" | "columns" | "ids" | "notify" | "participants" | "weekdays" | "items"
        | "minutesList" | "names" | "available" => {
            json!({"type":"array","maxItems":100,"items":{"type":if matches!(name,"weekdays"|"minutesList"){"integer"}else{"string"}}})
        }
        "values" | "filter" | "options" | "mapping" | "schema" => json!({"type":"object"}),
        "sheets" | "unique" | "required" | "recursive" => json!({"type":"boolean"}),
        "methods" => json!({"type":"object","description":"Канал по UUID участника"}),
        "actions" | "records" => json!({"type":"array","maxItems":40,"items":{"type":"object"}}),
        "incoming" | "unread" | "attachments" | "awaiting" | "star" | "trash" | "done"
        | "allDay" | "split" | "share" | "workdays" | "enabled" => {
            json!({"type":"boolean"})
        }
        "state" => {
            json!({"type":"integer","description":"0 новая, 1 неразобрано, 2 в работе, 3 поручено, 4 на контроле, 5 завершено, 6 отменено"})
        }
        "priority" => json!({"type":"integer","description":"0 низкий, 1 обычный, 2 высокий"}),
        "position" | "page" | "member" | "days" | "minutes" | "offset" | "duration"
        | "progress" | "estimate" | "remaining" | "minimum" | "interval" | "index" | "alarm"
        | "weeks" => {
            json!({"type":"integer"})
        }
        "day" | "due" | "since" | "until" | "source" | "start" => {
            json!({"type":"string","description":"Дата ГГГГ-ММ-ДД"})
        }
        "time" => json!({"type":"string","description":"ЧЧ:ММ"}),
        _ => json!({"type":"string"}),
    }
}
pub(super) fn catalog() -> &'static [Value] {
    static SPECS: OnceLock<Vec<Value>> = OnceLock::new();
    SPECS.get_or_init(||include_str!("work_tools.txt").lines().filter(|l|!l.trim().is_empty()).map(|l|{
 let f:Vec<_>=l.split('|').collect();
 let mut required=vec![];let mut props=json!({});
 for arg in f[3].split_whitespace(){let key=arg.trim_end_matches('?');if key==arg{required.push(key)}props[key]=property(key)}
 json!({"section":f[0],"name":f[1],"reading":f[2]=="r","description":f[4],"parameters":{"type":"object","properties":props,"required":required,"additionalProperties":false}})
 }).collect())
}
pub(super) fn spec(name: &str) -> Option<&'static Value> {
    catalog().iter().find(|t| t["name"] == name)
}
// Доступ к рабочему профилю сам по себе не открывает переписку, даже внутри плана.
pub(super) fn permitted(req: &Ask, name: &str) -> bool {
    let scope = if name.starts_with("message_") {
        req.message_access && !req.route.is_empty() && !req.background && req.mcp.is_none()
    } else {
        req.work_access
    };
    scope
        && req.allowed.iter().any(|k| k == name)
        && (name != "message_link_task"
            || req.work_access && req.allowed.iter().any(|k| k == "task_read"))
}
fn enabled(req: &Ask) -> Vec<&'static Value> {
    catalog()
        .iter()
        .filter(|t| permitted(req, field(t, "name")))
        .collect()
}
// Передаём только часть каталога. Список имён оставляет доступ к остальным разрешённым схемам.
pub(super) fn page(req: &Ask, focus: &[String]) -> Vec<Value> {
    let mut list = enabled(req);
    let mut out = vec![];
    if list.len() > 18 {
        let names = list.iter().map(|t| field(t, "name")).collect::<Vec<_>>();
        out.push(json!({"name":"pim_select","description":"Выбери до 16 имён для получения схем на следующем шаге. Доступны только перечисленные команды.","parameters":{"type":"object","properties":{"names":{"type":"array","items":{"type":"string","enum":names},"maxItems":16}},"required":["names"],"additionalProperties":false}}));
        list.sort_by_key(|t| {
            if focus.iter().any(|k| t["name"] == *k) {
                0
            } else if matches!(
                field(t, "name"),
                "task_search"
                    | "task_read"
                    | "task_create"
                    | "calendar_search"
                    | "calendar_create"
                    | "data_search"
                    | "record_get_schema"
                    | "planner_plan_day"
                    | "pim_plan"
                    | "task_list_assignees"
                    | "task_list_categories"
            ) {
                1
            } else {
                2
            }
        });
    }
    out.extend(list.into_iter().take(18).cloned());
    out
}
pub(super) fn validate(req: &Ask, name: &str, a: &Value) -> Result<bool> {
    let t = spec(name)
        .filter(|_| permitted(req, name))
        .ok_or("Команда не разрешена")?;
    let p = &t["parameters"];
    let invalid = "Проверьте параметры команды";
    for (k, v) in a.as_object().ok_or(invalid)? {
        let prop = &p["properties"][k];
        let ok = match field(prop, "type") {
            "object" if k != "methods" => v.is_object(),
            "object" => v
                .as_object()
                .is_some_and(|o| o.values().all(Value::is_string)),
            "boolean" => v.is_boolean(),
            "integer" => v
                .as_i64()
                .is_some_and(|n| (-1000000..=1000000).contains(&n)),
            "string" => v.as_str().is_some_and(|s| s.len() <= 64000),
            "array" => v.as_array().is_some_and(|l| {
                l.len() <= prop["maxItems"].as_u64().unwrap_or(100) as usize
                    && l.iter().all(|item| match field(&prop["items"], "type") {
                        "integer" => item.is_i64(),
                        "object" => item.is_object(),
                        _ => item.is_string(),
                    })
            }),
            _ => false,
        };
        if !ok {
            return Err(format!("{invalid}: {k}"));
        }
    }
    for k in p["required"].as_array().unwrap() {
        let key = k.as_str().unwrap();
        let v = &a[key];
        if v.is_null()
            || v.as_str().is_some_and(|s| s.trim().is_empty())
            || v.as_array().is_some_and(Vec::is_empty)
        {
            return Err(format!("Укажите {key}"));
        }
    }
    Ok(t["reading"] == true)
}
pub(super) fn message_part(talk: &Value, args: &Value, thread: Option<&Value>) -> Result<Value> {
    let msg = talk["messages"]
        .as_array()
        .and_then(|ms| ms.iter().find(|m| m["id"] == args["id"]))
        .ok_or("Сообщение недоступно")?;
    // Для поручения из открытого диалога нельзя прочитать файл из другого адреса по угаданным UUID.
    if thread.is_some_and(|r| {
        r.get("room").is_some()
            || ["contact", "channel", "address"]
                .iter()
                .any(|k| !r[*k].is_string() || r[*k] != msg[*k])
    }) {
        return Err("Вложение из другого диалога".into());
    }
    let part = msg["parts"]
        .as_array()
        .and_then(|parts| parts.iter().find(|p| p["id"] == args["part"]))
        .ok_or("Нет локального вложения у сообщения")?;
    Ok(json!({"messages":[{"id":msg["id"],"box":Uuid::nil(),"parts":[part]}]}))
}
#[tauri::command]
pub fn ai_work_result(session: State<Session>, id: Uuid, result: Value) -> Result<()> {
    let mut guard = session.4.0.lock().map_err(|_| "Ошибка чтения")?;
    if let Some((_, tx)) = guard.take_if(|(key, _)| *key == id) {
        let _ = tx.send(result);
    }
    Ok(())
}
pub(super) async fn call(
    app: &tauri::AppHandle,
    session: &Session,
    req: &Ask,
    name: &str,
    args: Value,
) -> Result<Action> {
    let reading = validate(req, name, &args)?;
    let mut args = args;
    // Даже при разрешённом плане проверяем права и схему каждого вложенного вызова.
    if matches!(name, "pim_plan" | "message_plan") {
        let mut steps = vec![];
        for item in args["actions"].as_array().ok_or("Нет шагов")? {
            let tool = field(item, "tool");
            if matches!(tool, "message_plan" | "pim_plan")
                || (name == "message_plan" && !tool.starts_with("message_"))
            {
                return Err(
                    "План переписки принимает только действия с сообщениями без вложенных планов"
                        .into(),
                );
            }
            let mut params = item["args"].clone();
            let mail = tool.starts_with("mail_");
            if mail {
                if matches!(
                    tool,
                    "mail_plan" | "mail_schedule_send" | "mail_search" | "mail_read"
                ) || !catalog()
                    .iter()
                    .any(|t| t["name"] == tool && t["reading"] != true)
                {
                    return Err("Недопустимый почтовый шаг".into());
                }
                let Action::Write(write) =
                    dispatch_with_mail(req, tool, params, Some(app), session, &[])?
                else {
                    return Err("Ожидалось изменение".into());
                };
                params = write.args;
            } else if validate(req, tool, &params)? {
                return Err("План принимает только изменения без вложенных планов".into());
            }
            steps.push(json!({"tool":tool,"args":params,"mail":mail,"ref":item["ref"],"depends":item["depends"]}));
        }
        args = json!({"actions":steps});
    }
    // Для внешних каналов разрешён только файл, прикреплённый к данному сообщению.
    // Содержимое открывает общий локальный обработчик, сетевой загрузки нет.
    if name == "message_read_attachment" {
        let (dir, mail) = using(app.state(), |p| {
            let talk = read::<Value>(&p.path.join("talk.json"), &mut p.recovered)?;
            Ok((
                p.path.clone(),
                message_part(&talk, &args, req.message_thread.as_ref())?,
            ))
        })?;
        return mailbox::attachments::call(&dir, &mail, Uuid::nil(), "mail_read_attachment", &args)
            .map(Action::Data);
    }
    if matches!(name, "task_read_attachment" | "task_analyze_image") {
        // Файлы задач и почты находятся в едином хранилище. Доступ даёт только связь с задачей.
        let (dir, data, task_id) = using(app.state(), |p| {
            let task = p
                .tasks
                .iter()
                .find(|t| !t.fields.trash && args["id"] == t.id.to_string())
                .ok_or("Задача недоступна")?;
            let part = task
                .fields
                .attachments
                .iter()
                .find(|f| args["part"] == f.id.to_string())
                .ok_or("Вложение недоступно")?;
            let data = json!({"messages":[{"box":task.id,"id":task.id,"parts":[part]}]});
            Ok((p.path.clone(), data, task.id))
        })?;
        // OCR работает без блокировки профиля. Оригинал передаём только при запросе визуального анализа.
        let mode = if name == "task_analyze_image" {
            "mail_analyze_image"
        } else {
            "mail_read_attachment"
        };
        return mailbox::attachments::call(&dir, &data, task_id, mode, &args).map(Action::Data);
    }
    let id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    *session.4.0.lock().map_err(|_| "Ошибка сессии")? = Some((id, tx));
    app.emit("pim-work",json!({"id":id,"name":name,"args":args,"reading":reading,"category":req.category,"box":req.mailbox,"scope":req.scope.iter().map(|d|d.id).collect::<Vec<_>>()})).map_err(|_|"Ошибка запроса профиля")?;
    let result = tokio::time::timeout(Duration::from_secs(30), rx)
        .await
        .map_err(|_| "Истекло время расчёта")?
        .map_err(|_| "Расчёт остановлен")?;
    if reading || result.get("error").is_some() {
        return Ok(Action::Data(result));
    }
    if result["steps"].as_array().is_none_or(Vec::is_empty) {
        return Ok(Action::Data(result));
    }
    Ok(Action::Write(Proposal {
        token: Uuid::new_v4(),
        onec: None,
        source: None,
        category: req.category,
        tool: name.into(),
        args: result,
    }))
}

// Проверяем, что карточка появляется лишь после успешного чтения активного профиля.
pub(super) fn test_response(step: usize, body: &Value) -> Result<Value> {
    // Только изолированная самопроверка. Ответ идёт по штатному каналу Tauri.
    if body["model"] == "talk-test" {
        return Ok(
            json!({"choices":[{"message":{"role":"assistant","content":"Уточню время доставки."}}]}),
        );
    }
    // Сквозной тест рабочего плана с повторным чтением после фактического подтверждения.
    let verify = body["model"] == "mission-test"
        && body["messages"]
            .to_string()
            .contains("Продолжи исходное поручение");
    let (name, args) = match step {
        0 if body["model"] == "message-test" => {
            let tools = body["tools"].as_array().ok_or("Нет схем")?;
            if !tools
                .iter()
                .any(|t| t["function"]["name"] == "message_search")
                || tools.len() > 9
            {
                return Err("Проверьте схемы переписки".into());
            }
            ("message_search", json!({"query":"Тест входящего"}))
        }
        1 if body["model"] == "message-test" => {
            let last = body["messages"].as_array().unwrap().last().unwrap();
            let found: Value =
                serde_json::from_str(field(last, "content")).map_err(|_| "Нет ответа переписки")?;
            if found["total"] != 1
                || !found["items"][0]["id"].is_string()
                || !found["items"][0]["thread"].is_null()
            {
                return Err("Нарушена изоляция диалога".into());
            }
            let id = &found["items"][0]["id"];
            (
                "message_plan",
                json!({"actions":[
                  {"tool":"message_draft_reply","args":{"id":id,"text":"Проверка черновика"}},
                  {"tool":"message_task","args":{"id":id,"name":"Задача по сообщению"}},
                  {"tool":"message_mark_unread","args":{"ids":[id]}}
                ]}),
            )
        }
        0 if verify => (
            "task_search",
            json!({"query":"Проверка поручения по переписке"}),
        ),
        1 if verify => {
            let last = body["messages"].as_array().unwrap().last().unwrap();
            let data: Value =
                serde_json::from_str(field(last, "content")).map_err(|_| "Нет ответа проверки")?;
            if data["total"].as_u64().unwrap_or_default() == 0 {
                return Err("Задача не сохранилась".into());
            }
            return Ok(
                json!({"choices":[{"message":{"role":"assistant","content":"Задача проверена повторным чтением."}}]}),
            );
        }
        0 if body["model"] == "mission-test" => {
            let tools = body["tools"].as_array().ok_or("Нет схем")?;
            if tools.len() > 9
                || !tools
                    .iter()
                    .any(|t| t["function"]["name"] == "message_search")
                || tools.iter().any(|t| t["function"]["name"] == "task_trash")
            {
                return Err("Проверьте права поручения".into());
            }
            ("message_search", json!({}))
        }
        1 if body["model"] == "mission-test" => (
            "pim_select",
            json!({"names":["calendar_search","task_create","data_search","mail_search"]}),
        ),
        2 if body["model"] == "mission-test" => ("calendar_search", json!({})),
        3 if body["model"] == "mission-test" => ("data_search", json!({})),
        4 if body["model"] == "mission-test" => ("mail_search", json!({"folder":"Входящие"})),
        5 if body["model"] == "mission-test" => ("task_create", json!({})),
        6 if body["model"] == "mission-test" => {
            if !body["messages"].as_array().unwrap().last().unwrap()["content"]
                .as_str()
                .unwrap_or_default()
                .contains("error")
            {
                return Err("Нет исправления".into());
            }
            (
                "task_create",
                json!({"name":"Проверка поручения по переписке"}),
            )
        }
        // Три реальных обращения из интерфейса. Перед каждым предложением
        // имитатор проверяет уже сохранённое состояние тестового ящика.
        0 | 1 if body["model"] == "inbox-test" => {
            let tools = body["tools"].as_array().ok_or("Нет схем")?;
            if !tools.iter().any(|t| t["function"]["name"] == "mail_sort")
                || tools.len() > 5
                || !body["messages"]
                    .to_string()
                    .contains("batch@example.invalid")
                || (step == 1 && !body["messages"].to_string().contains("номер группы"))
            {
                return Err("Не совпала сводка или исправление".into());
            }
            (
                "mail_sort",
                json!({"groups":[{"group":if step==0{999}else{1},"folder":"Проверка","rule":true}]}),
            )
        }
        0 if body["model"] == "mail-flow-test" => (
            "mail_search",
            json!({"folder":"Входящие","from":"batch@example.invalid"}),
        ),
        1 if body["model"] == "mail-flow-test" => {
            let messages = body["messages"].as_array().ok_or("Нет истории почты")?;
            let found: Value = serde_json::from_str(field(messages.last().unwrap(), "content"))
                .map_err(|_| "Нет результата поиска")?;
            let question = messages
                .iter()
                .rev()
                .find(|m| m["role"] == "user")
                .ok_or("Нет вопроса")?;
            if !field(question, "content").contains("Ничего не удаляй") {
                return Err("Потеряно исходное ограничение".into());
            }
            match found["total"].as_u64() {
                Some(400)
                    if !found["folders"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|f| f == "Разбор") =>
                {
                    ("mail_create_folder", json!({"name":"Разбор"}))
                }
                Some(400)
                    if messages
                        .iter()
                        .any(|m| field(m, "content").contains("Создана папка «Разбор»")) =>
                {
                    (
                        "mail_plan",
                        json!({"actions":[
                    {"tool":"mail_rule","args":{"from":"batch@example.invalid","folder":"Разбор"}},
                    {"tool":"mail_move_found","args":{"folder":"Разбор"}}]}),
                    )
                }
                Some(0) if field(question, "content").contains("перемещено писем — 400") =>
                {
                    return Ok(
                        json!({"choices":[{"message":{"role":"assistant","content":"Проверено 400 писем. Остаток 0."}}]}),
                    );
                }
                _ => return Err("Не совпал итог разбора почты".into()),
            }
        }
        0 if body["model"] == "data-test" => ("data_search", json!({})),
        0 => ("task_search", json!({})),
        1 => {
            let last = body["messages"]
                .as_array()
                .and_then(|a| a.last())
                .ok_or("Нет данных")?;
            let result: Value =
                serde_json::from_str(field(last, "content")).map_err(|_| "Нет ответа профиля")?;
            if result["items"].as_array().is_none_or(Vec::is_empty) {
                return Err("Пустой ответ task_search".into());
            }
            if body["model"] == "data-test" {
                (
                    "pim_plan",
                    json!({"actions":[{"tool":"note_create","args":{"title":"Проверка данных","text":"Контракт"},"ref":"note"},{"tool":"note_append","args":{"id":"$note","text":"Срок оплаты"}}]}),
                )
            } else {
                (
                    "pim_plan",
                    json!({"actions":[{"tool":"task_create","args":{"name":"Тест плана"},"ref":"parent"},{"tool":"task_create_subtask","args":{"id":"$parent","name":"Шаг"}}]}),
                )
            }
        }
        _ => return Err("Не получено предложение по составному плану".into()),
    };
    Ok(
        json!({"choices":[{"message":{"role":"assistant","content":"","tool_calls":[{"id":format!("call_{step}"),"type":"function","function":{"name":name,"arguments":args.to_string()}}]}}]}),
    )
}
