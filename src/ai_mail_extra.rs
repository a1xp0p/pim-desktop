use super::*;
use std::collections::{BTreeMap, HashSet};

// Типы и обязательность параметров задаём в одном месте для API, настроек и проверки вызовов.
fn spec(name: &str, description: &str, section: &str, read: bool, fields: &str) -> Value {
    let mut props = json!({});
    let mut required = vec![];
    for param in fields.split_whitespace() {
        let key = param.trim_end_matches('?');
        if key == param {
            required.push(key)
        }
        props[key] = match key {
            "ids" => {
                json!({"type":"array","items":{"type":"string"},"minItems":1,"maxItems":100,"description":"UUID писем из выбранного ящика"})
            }
            "unread" | "attachments" | "flag" | "task" | "markRead" | "enabled" => {
                json!({"type":"boolean"})
            }
            "sheets" => json!({"type":"boolean"}),
            "page" | "member" | "minBytes" | "maxBytes" | "duration" | "offset" => {
                json!({"type":"integer","minimum":0})
            }
            _ => json!({"type":"string"}),
        };
    }
    json!({"name":name,"description":description,"section":section,"reading":read,"parameters":{"type":"object","properties":props,"required":required,"additionalProperties":false}})
}
pub(super) fn tools() -> Vec<Value> {
    let read = |n, d, p| spec(n, d, "Поиск и анализ", true, p);
    vec![
        spec(
            "mail_reply_all",
            "Подготовить черновик ответа отправителю и адресатам To/Cc кроме себя. Для старых писем без сохранённых адресатов используй mail_reply.",
            "Черновики и шаблоны",
            false,
            "id text",
        ),
        spec(
            "mail_forward",
            "Подготовить пересылку письма с вложениями адресату to.",
            "Черновики и шаблоны",
            false,
            "id to text?",
        ),
        spec(
            "mail_list_drafts",
            "Список локальных черновиков с темами и адресатами и список названий шаблонов.",
            "Черновики и шаблоны",
            true,
            "offset?",
        ),
        spec(
            "mail_edit_draft",
            "Изменить получателя, тему или текст черновика. Новый текст заменит форматирование.",
            "Черновики и шаблоны",
            false,
            "id to? subject? text?",
        ),
        spec(
            "mail_add_attachment",
            "Прикрепить к черновику id файл fileId из выбранных материалов Данных.",
            "Черновики и шаблоны",
            false,
            "id fileId",
        ),
        spec(
            "mail_schedule_send",
            "Запланировать отправку черновика id по SMTP в местное время when ГГГГ-ММ-ДДTЧЧ:ММ. Отдельное подтверждение, только пока PIM открыт.",
            "Черновики и шаблоны",
            false,
            "id when",
        ),
        spec(
            "mail_create_template",
            "Сохранить почтовый шаблон name с темой и текстом.",
            "Черновики и шаблоны",
            false,
            "name subject text",
        ),
        spec(
            "mail_apply_template",
            "Создать черновик адресату to по шаблону name.",
            "Черновики и шаблоны",
            false,
            "name to",
        ),
        spec(
            "mail_list_rules",
            "Список правил выбранного ящика в порядке применения.",
            "Правила",
            true,
            "",
        ),
        spec(
            "mail_update_rule",
            "Изменить правило ruleId. Передай только изменённые поля, пустая строка снимает условие или папку.",
            "Правила",
            false,
            "ruleId from? subject? folder? task? markRead? enabled?",
        ),
        spec(
            "mail_disable_rule",
            "Отключить правило ruleId без удаления.",
            "Правила",
            false,
            "ruleId",
        ),
        spec(
            "mail_delete_rule",
            "Удалить правило ruleId без изменения писем.",
            "Правила",
            false,
            "ruleId",
        ),
        spec(
            "mail_test_rule",
            "Проверить правило ruleId либо условия from и subject на входящих без записи.",
            "Правила",
            true,
            "ruleId? from? subject? offset?",
        ),
        spec(
            "mail_apply_rule",
            "Применить правило ruleId к текущим входящим. Проверить список перед подтверждением.",
            "Правила",
            false,
            "ruleId",
        ),
        spec(
            "mail_find_rule_conflicts",
            "Найти пересечения активных правил на текущих входящих и совпадающие условия.",
            "Правила",
            true,
            "offset?",
        ),
        spec(
            "mail_create_tasks",
            "Создать отдельные задачи по письмам без связи с задачей, due — ГГГГ-ММ-ДД.",
            "Задачи, календарь и контроль",
            false,
            "ids due?",
        ),
        spec(
            "mail_link_task",
            "Связать письмо id с выбранной локальной задачей taskId.",
            "Задачи, календарь и контроль",
            false,
            "id taskId",
        ),
        spec(
            "mail_update_task",
            "Дополнить описание выбранной локальной задачи taskId по письму id, можно изменить срок due.",
            "Задачи, календарь и контроль",
            false,
            "id taskId text due?",
        ),
        spec(
            "mail_create_event",
            "Создать событие по письму. day ГГГГ-ММ-ДД, time ЧЧ:ММ местное, duration в минутах.",
            "Задачи, календарь и контроль",
            false,
            "id title day time duration? text?",
        ),
        spec(
            "mail_create_reminder",
            "Создать напоминание по письму на day ГГГГ-ММ-ДД, time ЧЧ:ММ местное.",
            "Задачи, календарь и контроль",
            false,
            "id title day time text?",
        ),
        spec(
            "mail_track_reply",
            "Контролировать ответ на отправленное письмо до даты due ГГГГ-ММ-ДД.",
            "Задачи, календарь и контроль",
            false,
            "id due",
        ),
        spec(
            "mail_find_overdue_replies",
            "Отправленные письма с истекшим сроком контроля, на которые ещё не найден ответ.",
            "Задачи, календарь и контроль",
            true,
            "offset?",
        ),
        spec(
            "mail_create_note",
            "Создать заметку по письму id в выбранной категории.",
            "Задачи, календарь и контроль",
            false,
            "id title text",
        ),
        spec(
            "mail_list_attachments",
            "Список вложений письма id и их UUID.",
            "Вложения",
            true,
            "id",
        ),
        spec(
            "mail_search_attachments",
            "Поиск вложений по части имени, расширению и датам UTC. До 50, затем offset.",
            "Вложения",
            true,
            "filename? extension? since? until? offset?",
        ),
        spec(
            "mail_read_attachment",
            "Локальное чтение Office, текста, PDF и снимков с OCR. offset по 12000 знаков. page — страница PDF с 1. ZIP сначала список, затем member по номеру с 1. Для Excel/ODS sheets=true — листы, sheet — имя, range — A1:D20 до 2000 ячеек.",
            "Вложения",
            true,
            "id part offset? page? member? sheets? sheet? range?",
        ),
        spec(
            "mail_analyze_image",
            "Передать модели изображение PNG или JPEG из письма для визуального анализа. Нужна поддержка изображений.",
            "Вложения",
            true,
            "id part",
        ),
        spec(
            "mail_find_duplicate_attachments",
            "Найти совпадающие по SHA-256 вложения в выбранном ящике.",
            "Вложения",
            true,
            "offset?",
        ),
        spec(
            "mail_save_attachment",
            "Сохранить вложение part из письма id в выбранную категорию Данных.",
            "Вложения",
            false,
            "id part name?",
        ),
        spec(
            "mail_attach_to_task",
            "Добавить вложение part из письма id к выбранной локальной задаче taskId.",
            "Вложения",
            false,
            "id part taskId",
        ),
        spec(
            "mail_create_folder",
            "Создать папку с названием name.",
            "Организация",
            false,
            "name",
        ),
        spec(
            "mail_rename_folder",
            "Переименовать свою папку folder в name.",
            "Организация",
            false,
            "folder name",
        ),
        spec(
            "mail_mark_unread",
            "Отметить письма непрочитанными.",
            "Организация",
            false,
            "ids",
        ),
        spec(
            "mail_set_flag",
            "Установить или убрать флаг важности.",
            "Организация",
            false,
            "ids flag",
        ),
        spec(
            "mail_set_category",
            "Задать цветовую метку по названию категории PIM. Пустое значение снимает метку.",
            "Организация",
            false,
            "ids category?",
        ),
        spec(
            "mail_trash",
            "Переместить письма в Удалённые без физического удаления.",
            "Организация",
            false,
            "ids",
        ),
        spec(
            "mail_restore",
            "Восстановить письма из Удалённых по известным UUID.",
            "Организация",
            false,
            "ids",
        ),
        spec(
            "mail_undo",
            "Отменить последнее изменение статуса, метки, папки или переноса ИИ в текущем сеансе.",
            "Организация",
            false,
            "",
        ),
        read(
            "mail_list_accounts",
            "Показать доступный для текущего диалога ящик. Другие подключаются пользователем.",
            "",
        ),
        read(
            "mail_list_folders",
            "Папки выбранного ящика с количеством писем и непрочитанных.",
            "",
        ),
        read(
            "mail_search_advanced",
            "Поиск с условиями И. since и until — включительно ГГГГ-ММ-ДД UTC, to — адресат, attachments — наличие вложений, filename — подстрока имени, minBytes/maxBytes — размер текста и вложений в байтах. Сохраняет всю группу. Для следующей страницы передай только after из next.",
            "query? from? subject? folder? unread? after? since? until? to? attachments? filename? minBytes? maxBytes?",
        ),
        read(
            "mail_read_many",
            "Текст нескольких писем по ids. До 12 000 знаков суммарно, без смены статуса.",
            "ids",
        ),
        read(
            "mail_get_thread",
            "Цепочка переписки по заголовкам Message-ID и In-Reply-To с текстом. До 20 писем со сдвигом offset.",
            "id offset?",
        ),
        read(
            "mail_top_senders",
            "Частые отправители входящих писем за период UTC по числу писем, с непрочитанными, по 10.",
            "since? until? offset?",
        ),
        read(
            "mail_get_statistics",
            "Статистика по папкам, отправителям и месяцам за период since–until включительно (ГГГГ-ММ-ДД UTC).",
            "since? until?",
        ),
        read(
            "mail_find_unanswered",
            "Полученные письма без локального исходящего ответа по In-Reply-To. Возможны ответы вне PIM. До 50 со сдвигом offset.",
            "offset?",
        ),
        read(
            "mail_find_duplicates",
            "Группы совпадающих Message-ID или отправителя, темы, даты и текста. До 50 групп со сдвигом offset.",
            "offset?",
        ),
    ]
}
fn day(a: &Value, key: &str) -> Result<Option<i64>> {
    if a.get(key).is_none() {
        return Ok(None);
    }
    let d = time::Date::parse(
        field(a, key),
        time::macros::format_description!("[year]-[month]-[day]"),
    )
    .map_err(|_| "Дата должна быть ГГГГ-ММ-ДД")?;
    Ok(Some(d.midnight().assume_utc().unix_timestamp()))
}
pub(super) fn period(a: &Value) -> Result<(i64, i64)> {
    let start = day(a, "since")?.unwrap_or(i64::MIN);
    let end = day(a, "until")?.map_or(i64::MAX, |d| d + 86399);
    if start > end
        || a["minBytes"].as_u64().unwrap_or(0) > a["maxBytes"].as_u64().unwrap_or(u64::MAX)
    {
        return Err("Проверьте границы отбора".into());
    }
    Ok((start, end))
}
pub(super) fn matches(m: &Value, a: &Value, (start, end): (i64, i64)) -> bool {
    let parts = rows(m, "parts");
    let bytes = field(m, "body").len() as u64
        + parts
            .iter()
            .map(|p| p["size"].as_u64().unwrap_or(0))
            .sum::<u64>();
    (start..=end).contains(&m["at"].as_i64().unwrap_or(0))
        && field(m, "to")
            .to_lowercase()
            .contains(&field(a, "to").to_lowercase())
        && a["attachments"]
            .as_bool()
            .is_none_or(|v| v != parts.is_empty())
        && (field(a, "filename").is_empty()
            || parts.iter().any(|p| {
                field(p, "name")
                    .to_lowercase()
                    .contains(&field(a, "filename").to_lowercase())
            }))
        && bytes >= a["minBytes"].as_u64().unwrap_or(0)
        && bytes <= a["maxBytes"].as_u64().unwrap_or(u64::MAX)
}
pub(super) fn page(items: Vec<Value>, a: &Value, n: usize) -> Value {
    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
    json!({"total":items.len(),"items":items.iter().skip(offset).take(n).collect::<Vec<_>>()})
}
pub(super) fn analyze(
    tool: &str,
    a: &Value,
    acc: &Value,
    folders: &[(&str, &str)],
    mut ms: Vec<&Value>,
    card: impl Fn(&Value) -> Value,
) -> Result<Value> {
    let data=match tool{
 "mail_list_accounts"=>json!([{"email":acc["email"]}]),
 "mail_list_folders"=>json!(folders.iter().map(|(name,id)|{let items=ms.iter().filter(|m|m["folder"]==*id);json!({"name":name,"total":items.clone().count(),"unread":items.filter(|m|m["read"]!=true).count()})}).collect::<Vec<_>>()),
 // Передаём счётчики вместо содержимого почты. При равных частотах сохраняем порядок адресов.
 "mail_top_senders"=>{
 let range=period(a)?;
 let mut senders=BTreeMap::new();
 for m in ms.iter().filter(|m|m["folder"]=="inbox"&&matches(m,a,range)){
 let entry=senders.entry(field(m,"from").trim().to_lowercase()).or_insert((0usize,0usize));
 entry.0+=1;
 entry.1+=usize::from(m["read"]!=true);
 }
 let mut rows:Vec<_>=senders.into_iter().collect();
 rows.sort_by_key(|(_, (total,_))|std::cmp::Reverse(*total));
 let pos=a["offset"].as_u64().unwrap_or_default() as usize;
 let next=pos.saturating_add(10);
 json!({"total":rows.len(),"next":(next<rows.len()).then_some(next),"items":rows.iter().skip(pos).take(10).map(|(from,(total,unread))|json!({"from":from,"total":total,"unread":unread})).collect::<Vec<_>>()})
 }
 "mail_get_statistics"=>{
 let range=period(a)?;
 let mut counts=BTreeMap::new();
 for m in ms.iter().filter(|m|matches(m,a,range)){
 let month=time::OffsetDateTime::from_unix_timestamp(m["at"].as_i64().unwrap_or(0)).map(|d|format!("{}-{:02}",d.year(),u8::from(d.month()))).unwrap_or_default();
 for k in ["total".into(),format!("month/{month}"),format!("from/{}",field(m,"from")),format!("folder/{}",card(m)["folder"])]{*counts.entry(k).or_insert(0usize)+=1}
 }
 json!(counts)
 },
 "mail_find_unanswered"=>page(ms.iter().filter(|m|m["remote"].is_string()&&!ms.iter().any(|r|!r["remote"].is_string()&&!field(m,"mid").is_empty()&&r["parent"]==m["mid"])).map(|m|card(m)).collect(),a,50),
 "mail_find_duplicates"=>{
 let mut groups=BTreeMap::new();
 for m in ms{let mid=field(m,"mid");let key=if mid.is_empty(){json!([m["from"],m["subject"],m["at"],m["body"]]).to_string()}else{mid.into()};groups.entry(key).or_insert_with(Vec::new).push(card(m))}
 page(groups.into_values().filter(|v|v.len()>1).map(Value::Array).collect(),a,50)
 },
 "mail_read_many"|"mail_get_thread"=>{
 if tool=="mail_get_thread"{
 let first=ms.iter().find(|m|m["id"]==a["id"]).ok_or("Письмо недоступно")?;
 // Связь двусторонняя, включая ответ на ответ. Пустые идентификаторы не связывают разные темы.
 let mut keys=HashSet::new();
 let pair=|m:&Value|[field(m,"mid").to_owned(),field(m,"parent").to_owned()];
 keys.extend(pair(first).into_iter().filter(|s|!s.is_empty()));
 loop{let n=keys.len();for m in &ms{let p=pair(m);if p.iter().any(|s|keys.contains(s)){keys.extend(p.into_iter().filter(|s|!s.is_empty()))}}if n==keys.len(){break}}
 ms.retain(|m|m["id"]==a["id"]||pair(m).iter().any(|s|keys.contains(s)));
 ms.sort_by_key(|m|m["at"].as_i64());
 }else{ms.retain(|m|rows(a,"ids").contains(&m["id"]));if ms.len()!=rows(a,"ids").len(){return Err("Проверьте список писем".into())}}
 let limit=if tool=="mail_get_thread"{20}else{100};
 let cap=12000/ms.len().clamp(1,limit);
 let total=ms.len();
 let items=ms.into_iter().skip(a["offset"].as_u64().unwrap_or(0)as usize).take(limit).map(|m|{let mut result=card(m);let mut chars=field(m,"body").chars();result["text"]=json!(chars.by_ref().take(cap).collect::<String>());result["truncated"]=json!(chars.next().is_some());result}).collect::<Vec<_>>();
 json!({"total":total,"items":items})
 }
 _=>return Err("Неизвестный анализ".into())
 };
    Ok(data)
}

// Проверка правила не изменяет письма. Условия совпадают с обработчиком получения в Почте.
fn pattern<'a>(r: &'a Value, k: &str) -> &'a str {
    if r[if k == "from" { "useFrom" } else { "useSubject" }] == false {
        ""
    } else {
        field(r, k).trim()
    }
}
pub(super) fn rule_matches(rule: &Value, m: &Value) -> bool {
    ["from", "subject"].iter().all(|k| {
        field(m, k)
            .to_lowercase()
            .contains(&pattern(rule, k).to_lowercase())
    })
}
pub(super) fn conflicts(rules: &[&Value], inbox: &[&Value], a: &Value) -> Value {
    let mut result = Vec::new();
    for (i, r) in rules.iter().enumerate() {
        if r["enabled"] == false {
            continue;
        }
        for other in rules.iter().skip(i + 1).filter(|x| x["enabled"] != false) {
            let same = ["from", "subject"]
                .iter()
                .all(|k| pattern(r, k).to_lowercase() == pattern(other, k).to_lowercase());
            let count = inbox
                .iter()
                .filter(|m| rule_matches(r, m) && rule_matches(other, m))
                .count();
            if same || count > 0 {
                result.push(json!({"first":r["id"],"second":other["id"],"sameConditions":same,"overlap":count}))
            }
        }
    }
    page(result, a, 50)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_and_rules() {
        let a = json!({"since":"2026-01-01","until":"2026-01-02","attachments":true,"minBytes":10});
        let m = json!({"from":"test@example.invalid","subject":"Отчёт","at":1767225600,"parts":[{"size":12}]});
        assert!(matches(&m, &a, period(&a).unwrap()));
        let r = json!({"id":"a","from":"TEST","subject":"другое","useSubject":false});
        let other = json!({"id":"b","subject":"отч"});
        assert_eq!(conflicts(&[&r, &other], &[&m], &json!({}))["total"], 1);
        assert!(!rule_matches(&json!({"from":"другое"}), &m));
    }
}
