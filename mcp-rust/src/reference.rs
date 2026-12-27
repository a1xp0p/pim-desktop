use super::*;
// Имена и описания из MIT-справочника feenlace/mcp-1c. Примеры программ в поставку не входят.
pub fn lookup(name: &str, a: &Value) -> Result<Value> {
    if name == "bsl_syntax_help" {
        let entries: Vec<Value> =
            serde_json::from_str(include_str!("bsl.json")).map_err(|_| "Ошибка справочника")?;
        let q = a["query"].as_str().unwrap().trim().to_lowercase();
        let mut matches = vec![];
        for item in entries {
            let names =
                ["Name", "NameEn"].map(|k| item[k].as_str().unwrap_or_default().to_lowercase());
            if names.contains(&q) {
                return Ok(json!([item]));
            }
            if names.iter().any(|s| s.contains(&q)) {
                matches.push(item)
            }
        }
        return Ok(json!(matches));
    }
    let mut patterns = json!({
    "document":"Сверху разместите номер, дату и основные поля. Табличные части разделите по вкладкам, внизу покажите итоги.",
    "catalog":"Начните с наименования и кода. Сгруппируйте свойства, редко используемые поля вынесите на вкладку.",
    "list":"Отборы расположите над таблицей. Покажите активные условия и итоги выборки.",
    "processing":"Разделите параметры, команду запуска и область результата. Покажите состояние выполнения.",
    "wizard":"Один шаг на задачу. Сохраняйте ввод при возврате и покажите сводку перед завершением."
    });
    match a["selection"].as_str().unwrap_or("all") {
        "all" => Ok(patterns),
        s => patterns
            .as_object_mut()
            .unwrap()
            .remove(s)
            .ok_or("Нет такого шаблона".into()),
    }
}
