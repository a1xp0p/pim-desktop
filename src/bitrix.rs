//! Чтение данных Bitrix24 через защищённый канал PIM.
use super::*;
pub(super) fn bitrix_messages(v: &Value, peer: &str, owner: &str) -> Value {
    let mut rows = vec![];
    for m in v["messages"].as_array().into_iter().flatten() {
        let at = time::OffsetDateTime::parse(
            text(m, "date"),
            &time::format_description::well_known::Rfc3339,
        )
        .map(|d| d.unix_timestamp())
        .unwrap_or_else(|_| now());
        let author = ident(&m["author_id"]);
        let body = text(m, "text");
        rows.push(json!({"remote":ident(&m["id"]),"peer":peer,"author":author,"incoming":author!=owner,"at":at,"body":if body.is_empty(){"[Вложение в Bitrix24]"}else{body}}))
    }
    json!({"rows":rows})
}

// Интерфейс выбирает только вид данных. Имя REST-метода и поля задаёт модуль.
fn request(kind: &str, start: u64) -> Result<(&'static str, Value)> {
    let (entity, select) = match kind {
        "task" => {
            return Ok((
                "tasks.task.list.json",
                json!({"order":{"ID":"ASC"},"start":start,
            "select":["ID","TITLE","DESCRIPTION","STATUS","PRIORITY","DEADLINE","STAGE_ID","GROUP_ID","CREATED_BY","RESPONSIBLE_ID"]}),
            ));
        }
        "deal" => (
            2,
            json!([
                "id",
                "title",
                "stageId",
                "categoryId",
                "comments",
                "opportunity",
                "currencyId",
                "assignedById",
                "closed",
                "closeDate"
            ]),
        ),
        "contact" => (
            3,
            json!(["id", "name", "lastName", "secondName", "comments", "fm"]),
        ),
        "company" => (4, json!(["id", "title", "comments", "fm"])),
        "lead" => (
            1,
            json!(["id", "title", "name", "lastName", "comments", "fm"]),
        ),
        _ => return Err("Неизвестный вид данных Bitrix24".into()),
    };
    Ok((
        "crm.item.list.json",
        json!({"entityTypeId":entity,"select":select,"order":{"id":"ASC"},"start":start}),
    ))
}

// В ключе источника остаётся только адрес портала без пути с паролем.
fn unpack(v: Value, kind: &str, start: u64, root: &str) -> Result<Value> {
    let rows = &v["result"][if kind == "task" { "tasks" } else { "items" }];
    if !rows
        .as_array()
        .is_some_and(|a| a.iter().all(|r| numeric(&ident(&r["id"]))))
    {
        return Err("Не удалось разобрать список Bitrix24".into());
    }
    let next = match v.get("next") {
        None | Some(Value::Null) => None,
        Some(n) => Some(
            ident(n)
                .parse::<u64>()
                .ok()
                .filter(|x| *x > start)
                .ok_or("Некорректная страница Bitrix24")?,
        ),
    };
    let portal = Url::parse(root)
        .map_err(|_| AUTH)?
        .origin()
        .ascii_serialization();
    Ok(json!({"rows":rows,"next":next,"portal":portal}))
}

pub(super) async fn page(client: &Client, root: &str, req: &Value) -> Result<Value> {
    let kind = text(req, "kind");
    let start = req["start"].as_u64().ok_or("Укажите начало страницы")?;
    let (name, args) = request(kind, start)?;
    let response = client
        .post(format!("{root}{name}"))
        .json(&args)
        .send()
        .await
        .map_err(|_| "Нет соединения с Bitrix24")?;
    unpack(envelope(response).await?, kind, start, root)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pages_and_secret() {
        let root = "https://example.invalid/rest/1/private/";
        assert!(request("crm.deal.delete", 0).is_err());
        assert_eq!(request("deal", 50).unwrap().1["entityTypeId"], 2);
        let v = json!({"result":{"tasks":[{"id":"42"}]},"next":50});
        let p = unpack(v.clone(), "task", 0, root).unwrap();
        assert_eq!(p["next"], 50);
        assert!(!p.to_string().contains("private"));
        assert!(unpack(v, "task", 50, root).is_err());
        assert!(unpack(json!({"result":{}}), "deal", 0, root).is_err());
        assert!(
            unpack(json!({"result":{"items":[{"id":42}]}}), "deal", 0, root).unwrap()["next"]
                .is_null()
        );
    }
}
