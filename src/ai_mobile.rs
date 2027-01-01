use super::*;

// Сервер передаёт только текст. Модель, правила, роли и права определяются на ПК.
fn build(db: &Value, model: Uuid, category: Uuid, day: String, job: &Value) -> Result<Ask> {
    let selected = db["models"]
        .as_array()
        .and_then(|a| a.iter().find(|m| m["id"] == json!(model)))
        .ok_or("Настройте модель ИИ")?;
    let mut history = vec![];
    let pairs = job["history"]
        .as_array()
        .filter(|a| a.len() <= 8)
        .ok_or("Неверная история")?;
    for pair in pairs {
        history.push(json!({"role":"user","content":pair["prompt"]}));
        history.push(json!({"role":"assistant","content":pair["answer"]}));
    }
    history.push(json!({"role":"user","content":job["prompt"]}));
    let allowed: Vec<_> = db["allowed"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|n| {
            ["task_", "calendar_", "data_", "note_"]
                .iter()
                .any(|prefix| n.starts_with(prefix))
                && work::spec(n).is_some_and(|s| s["reading"] == true)
        })
        .collect();
    serde_json::from_value(json!({"model":selected,"category":category,"day":day,"history":history,
 "background":true,"work_access":true,"scope":[],"direct":false,"allowed":allowed,
 "rules":format!("{}\nМобильный диалог PIM. Доступно только чтение. Не утверждай, что изменил данные. Если нет нужного доступа, сообщи об этом.",field(db,"rules"))}))
 .map_err(|_|"Проверьте настройки ИИ".into())
}

#[tauri::command]
pub async fn ai_mobile(
    app: tauri::AppHandle,
    model: Uuid,
    category: Uuid,
    day: String,
    job: Value,
) -> Result<String> {
    let db = ai_load(app.state())?;
    let req = build(&db, model, category, day, &job)?;
    let reply = ai_ask(app, req, None).await?;
    let text = field(&reply, "text").trim();
    if text.is_empty() || reply.get("proposal").is_some() {
        return Err("Нет текстового ответа".into());
    }
    let mut answer = if reply["partial"] == true {
        format!("Неполный ответ\n{text}")
    } else {
        text.into()
    };
    // Оставляем запас под экранирование JSON и не разрываем UTF-8.
    if answer.len() > 60000 {
        answer.truncate(answer.floor_char_boundary(60000));
        answer.push_str("\n… Ответ сокращён.");
    }
    Ok(answer)
}

#[test]
fn mobile_scope() {
    let id = Uuid::new_v4();
    let db = json!({"models":[{"id":id,"model":"test","url":"https://example.invalid/chat/completions"}],
 "allowed":["task_create","task_read","calendar_search","data_search","mail_read","message_search","pim_plan"]});
    let job = json!({"history":[{"prompt":"1","answer":"2"}],"prompt":"3","direct":true,"allowed":["task_create"],"model":{}});
    let req = build(&db, id, id, "2027-01-01".into(), &job).unwrap();
    assert_eq!(req.allowed, ["task_read", "calendar_search", "data_search"]);
    assert_eq!(req.history[1].role, "assistant");
    assert_eq!(req.history[2].content, "3");
    assert!(req.background && !req.direct && req.mailbox.is_none() && req.mcp.is_none());
}
