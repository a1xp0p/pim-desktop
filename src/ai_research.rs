//! Изолированная память одного вопроса. Объекты, ключи кэша и рабочие заметки не записываются в профиль.
use super::*;
use std::collections::BTreeMap;

struct Snapshot {
    name: String,
    args: Value,
    data: Value,
}
#[derive(Default)]
pub(super) struct Research {
    items: BTreeMap<String, Snapshot>,
    notes: Vec<Value>,
    bytes: usize,
    pub hits: usize,
    pub checks: usize,
    pub active: bool,
    pub keep: usize,
    pub skill_docs: BTreeMap<String, String>,
}
pub(super) fn schema(help_only: bool) -> Value {
    // Для справки нет причин повторять описание группировок и объединений на каждом шаге.
    if help_only {
        return json!({"name":"pim_local","description":"Справка из снимка id. skill: query=имя навыка, kind=brief/work/full.","parameters":{"type":"object","properties":{"op":{"type":"string","enum":["read","search","info","skill"]},"id":{"type":"string"},"query":{"type":"string"},"kind":{"type":"string"},"offset":{"type":"integer"},"limit":{"type":"integer"}},"required":["op"],"additionalProperties":false}});
    }
    json!({"name":"pim_local","description":"Локальные снимки одного вопроса. id=R1 и т.д. При разрешённом read можно сразу указать UUID материала PIM в id и other. info, read (offset с нуля, limit, pointer JSON), search (query), filter (where — поля равны), group/duplicates (key, сумма column), compare/join (other, уникальный key, compare с column даёт разность и %), percent (base_column → column), sort/desc для таблиц. note: kind=fact/hypothesis/rejected/todo, text, для факта обязательны id и дословная quote. verify перепроверяет источники. skill: query=имя навыка, kind=brief/work/full.","parameters":{"type":"object","properties":{
 "op":{"type":"string","enum":["info","read","search","filter","group","duplicates","compare","join","percent","note","verify","skill"]},
 "id":{"type":"string"},"other":{"type":"string"},"pointer":{"type":"string"},"char_offset":{"type":"integer"},"query":{"type":"string"},"offset":{"type":"integer"},"limit":{"type":"integer"},"key":{"type":"string"},"column":{"type":"string"},"base_column":{"type":"string"},"where":{"type":"object"},"sort":{"type":"string"},"desc":{"type":"boolean"},"kind":{"type":"string"},"text":{"type":"string"},"quote":{"type":"string"}
 },"required":["op"],"additionalProperties":false}})
}

// Краткая инструкция содержит назначение. Рабочая выбирает абзацы с нужными командами.
pub(super) fn skill(text: &str, level: &str, focus: &str) -> String {
    if level == "full" {
        return text.to_owned();
    }
    let brief = text
        .lines()
        .find_map(|s| s.strip_prefix("description: "))
        .unwrap_or_default();
    if level == "brief" {
        return brief.to_owned();
    }
    let mut parts = text
        .lines()
        .filter(|s| {
            !s.is_empty()
                && !s.starts_with("---")
                && !s.starts_with("name:")
                && !s.starts_with("description:")
        })
        .collect::<Vec<_>>();
    parts.sort_by_key(|s| {
        !s.split('`')
            .any(|word| word.len() > 4 && focus.contains(word))
    });
    format!(
        "{}\n{}",
        brief,
        parts.into_iter().take(2).collect::<Vec<_>>().join("\n")
    )
}
fn excerpt(s: &str, n: usize) -> String {
    let mut text = s.chars().take(n).collect::<String>();
    if text.len() < s.len() {
        text.push('…')
    }
    text
}
fn number(a: &Value, key: &str, d: usize) -> Result<usize> {
    a.get(key).map_or(Ok(d), |v| {
        v.as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .ok_or("Нужно целое неотрицательное число".into())
    })
}
fn content(v: &Value) -> String {
    v.as_str()
        .or_else(|| v["text"].as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| v.to_string())
}
fn searchable(v: &Value, offset: usize) -> Vec<(usize, String)> {
    let s = content(v);
    s.lines()
        .enumerate()
        .map(|(i, l)| (offset.saturating_add(i + 1), l.to_string()))
        .collect()
}

pub(super) fn focus(skills: &[String]) -> String {
    skills
        .iter()
        .rev()
        .map(|n| match n.as_str() {
            "mcp-1c-query" | "mcp-1c-data" => {
                "execute_query validate_query read_record query_package"
            }
            "mcp-1c-forms" => "find_object read_module form_structure",
            "mcp-1c-rights" => "role_rights find_object",
            "mcp-1c-extensions" => "list_extensions search_code read_module",
            "mcp-1c-bsl" | "mcp-1c-debug" | "mcp-1c-review" | "mcp-1c-analysis" => {
                "search_code read_module object_dossier find_object"
            }
            "mcp-1c-skd" => "search_code object_dossier",
            "mcp-1c-performance" => "validate_query execute_query search_code",
            _ => "",
        })
        .collect::<Vec<_>>()
        .join(" ")
}
impl Research {
    pub fn new(keep: usize) -> Self {
        Self {
            active: keep > 0,
            keep,
            ..Default::default()
        }
    }
    pub fn needs_review(&self) -> bool {
        self.active && self.keep >= 4 && self.notes.iter().any(|n| n["kind"] == "fact")
    }
    pub fn enabled(&self) -> bool {
        self.active && (!self.items.is_empty() || !self.skill_docs.is_empty())
    }
    // Кэшируем только справку и локальные снимки. Живые данные и версии записей всегда запрашиваем заново.
    pub fn invalidate_modules(&mut self) {
        // Старый снимок нужен для сравнения, но не может быть ответом на новое чтение.
        for s in self
            .items
            .values_mut()
            .filter(|s| s.name == "onec_read_module")
        {
            s.name = "previous_module".into()
        }
    }
    pub fn cached(&mut self, name: &str, args: &Value) -> Option<Value> {
        if !self.active
            || !matches!(
                name,
                "onec_bsl_syntax_help"
                    | "onec_form_patterns"
                    | "onec_read_module"
                    | "read"
                    | "search"
            )
        {
            return None;
        }
        let (id, _) = self
            .items
            .iter()
            .find(|(_, s)| s.name == name && s.args == *args)?;
        self.hits += 1;
        Some(
            json!({"cached":true,"id":id,"hint":"Для повторного просмотра используй pim_local read."}),
        )
    }
    pub fn save(&mut self, name: &str, args: Value, data: Value) -> Result<Value> {
        let bytes = data.to_string().len() + args.to_string().len();
        if self.bytes + bytes > 32 * 1024 * 1024 || self.items.len() >= 160 {
            return Err("Память исследования заполнена. Сузь выборку.".into());
        }
        self.bytes += bytes;
        let id = format!("R{}", self.items.len() + 1);
        self.items.insert(
            id.clone(),
            Snapshot {
                name: name.into(),
                args,
                data,
            },
        );
        let mut v = self.view(&id, &json!({}), true)?;
        v["id"] = json!(id);
        Ok(v)
    }
    fn item(&self, id: &str) -> Result<&Snapshot> {
        self.items
            .get(id)
            .ok_or("Нет такого результата в этом вопросе".into())
    }
    fn view(&self, id: &str, a: &Value, summary: bool) -> Result<Value> {
        let s = self.item(id)?;
        let root = &s.data;
        let v = root
            .pointer(field(a, "pointer"))
            .ok_or("Проверь JSON pointer")?;
        let off = number(a, "offset", 0)?;
        let limit = number(a, "limit", if summary { 6 } else { 40 })?.clamp(1, 200);
        let search = field(a, "op") == "search";
        let query = field(a, "query").to_lowercase();
        if search && query.trim().is_empty() {
            return Err("Укажи строку поиска".into());
        }
        let meta = json!({"id":id,"tool":s.name,"source_offset":root.get("offset"),"total":root.get("total"),"truncated":root.get("truncated"),"has_more":root.get("has_more"),"path":root.get("path")});
        if a.get("char_offset").is_some() {
            let start = number(a, "char_offset", 0)?;
            let raw = content(v);
            let text = raw.chars().skip(start).take(3000).collect::<String>();
            return Ok(
                json!({"source":meta,"text":text,"char_offset":start,"more":raw.chars().count()>start.saturating_add(3000)}),
            );
        }
        if summary && s.name == "onec_bsl_syntax_help" && v.as_array().is_some_and(|r| r.len() == 1)
        {
            return Ok(json!({"data":v[0]}));
        }
        if let Some(rows) = tables::rows(v) {
            let n = rows.len();
            let matches = rows
                .into_iter()
                .enumerate()
                .filter(|(_, r)| !search || r.to_string().to_lowercase().contains(&query))
                .collect::<Vec<_>>();
            let shown = matches.iter().skip(off).take(limit).collect::<Vec<_>>();
            let data = shown.iter().map(|(_, r)| r.clone()).collect::<Vec<_>>();
            let mut out = json!({"source":meta,"snapshot_rows":n,"matches":matches.len(),"offset":off,"more":off.saturating_add(data.len())<matches.len(),"data":tables::compact(&data)});
            if search {
                out["indices"] = json!(shown.iter().map(|(i, _)| i).collect::<Vec<_>>())
            }
            if window::estimate(&out) > 3000 {
                out["data"] = json!({"preview":excerpt(&out["data"].to_string(),1200),"partial":true,"hint":"Уменьши limit или укажи pointer /rows/0/поле"})
            }
            return Ok(out);
        }
        if !search
            && !summary
            && v.to_string().len() <= 6000
            && off == 0
            && a.get("limit").is_none()
        {
            return Ok(json!({"source":meta,"data":v}));
        }
        if summary && v.to_string().len() < 1900 {
            return Ok(json!({"data":v}));
        }
        let base = v["offset"].as_u64().unwrap_or(0) as usize;
        let lines = searchable(v, base);
        let outline = lines
            .iter()
            .filter(|(_, l)| {
                let t = l.trim_start().to_lowercase();
                ["процедура ", "функция ", "procedure ", "function "]
                    .iter()
                    .any(|k| t.starts_with(k))
            })
            .take(24)
            .map(|(i, l)| json!([i, excerpt(l, 110)]))
            .collect::<Vec<_>>();
        let hits = lines
            .iter()
            .filter(|(_, l)| !search || l.to_lowercase().contains(&query))
            .collect::<Vec<_>>();
        let mut page = Vec::new();
        let mut size = 0;
        for (i, l) in hits.iter().skip(off).take(limit) {
            if size >= 6500 {
                break;
            }
            let line = excerpt(l, if summary { 200 } else { 6000 });
            size += line.len();
            page.push(json!([i, line]));
        }
        let mut out = json!({"source":meta,"lines":lines.len(),"matches":hits.len(),"page":page,"more":off.saturating_add(page.len())<hits.len()});
        if lines
            .iter()
            .any(|(_, s)| s.chars().count() > if summary { 200 } else { 6000 })
        {
            out["long_lines"] = json!(
                "Строки могут быть сокращены. Для полного текста используй read и char_offset с шагом 3000."
            );
        }
        if summary {
            out["procedures"] = json!(outline);
            if let Some(o) = v.as_object() {
                out["fields"] = json!(o.keys().take(50).collect::<Vec<_>>())
            }
        }
        Ok(out)
    }
    // Проверяем наличие цитаты в неизменном первоисточнике и заново считаем производную таблицу.
    fn verify(&self, id: &str, quote: &str) -> Result<Value> {
        let s = self.item(id)?;
        if s.name == "pim_local" {
            let data = self.calculate(&s.args)?;
            if data != s.data {
                return Err("Вычисление не воспроизводится".into());
            }
        }
        let raw = content(&s.data);
        if !quote.is_empty() && !raw.contains(quote) && !s.data.to_string().contains(quote) {
            return Err("Цитата отсутствует в источнике. Проверь результат заново.".into());
        }
        let line = raw
            .find(quote)
            .map(|at| raw[..at].lines().count() + usize::from(at == 0 || raw[..at].ends_with('\n')))
            .unwrap_or(0);
        Ok(
            json!({"id":id,"tool":s.name,"quote":quote,"line":if line==0||quote.is_empty(){None}else{Some(line.saturating_add(s.data["offset"].as_u64().unwrap_or(0) as usize))},"derived_from":if s.name=="pim_local"{json!([s.args["id"],s.args["other"]])}else{Value::Null}}),
        )
    }
    fn calculate(&self, a: &Value) -> Result<Value> {
        let data = &self.item(field(a, "id"))?.data;
        let other = a["other"]
            .as_str()
            .map(|k| self.item(k).map(|s| &s.data))
            .transpose()?;
        tables::run(data, other, a)
    }
    // Можно выполнить чтение и расчёт за один шаг. Права и состав подборки проверяет тот же dispatch.
    pub fn with_documents(&mut self, req: &Ask, mut args: Value) -> Result<Value> {
        for k in ["id", "other"] {
            let key = field(&args, k);
            if Uuid::parse_str(key).is_ok() {
                let params = json!({"id":key});
                let snapshot = if let Some(v) = self.cached("read", &params) {
                    v
                } else {
                    let Action::Data(data) = dispatch(req, "read", params.clone())? else {
                        return Err("Ожидалось чтение".into());
                    };
                    self.save("read", params, data)?
                };
                args[k] = snapshot["id"].clone();
            }
        }
        self.local(&args)
    }
    pub fn local(&mut self, a: &Value) -> Result<Value> {
        let id = field(a, "id");
        let quote = field(a, "quote");
        if quote.chars().count() > 360 {
            return Err("Сократи цитату до 360 знаков".into());
        }
        match field(a, "op") {
            "read" | "search" => self.view(id, a, false),
            "info" => {
                if id.is_empty() {
                    Ok(self.index())
                } else {
                    self.view(id, &json!({}), true)
                }
            }
            "skill" => {
                let text = self
                    .skill_docs
                    .get(field(a, "query"))
                    .ok_or("Нет такого навыка")?;
                Ok(json!({"instruction":skill(text,field(a,"kind"),"")}))
            }
            "verify" => {
                let v = self.verify(id, quote)?;
                self.checks += 1;
                Ok(v)
            }
            "note" => {
                let kind = field(a, "kind");
                let text = field(a, "text");
                if !matches!(kind, "fact" | "hypothesis" | "rejected" | "todo")
                    || text.is_empty()
                    || text.chars().count() > 300
                {
                    return Err("Нужна заметка до 300 знаков и корректный kind".into());
                }
                if kind == "fact" {
                    if quote.trim().is_empty() {
                        return Err("Для факта требуется дословная цитата".into());
                    }
                    self.verify(id, quote)?;
                }
                if self.notes.len() >= 20 {
                    return Err("Лимит 20 заметок".into());
                }
                self.notes
                    .push(json!({"kind":kind,"text":text,"id":id,"quote":quote}));
                Ok(json!({"saved":true}))
            }
            _ => {
                let data = self.calculate(a)?;
                self.save("pim_local", a.clone(), data)
            }
        }
    }
    fn index(&self) -> Value {
        json!(
            self.items
                .iter()
                .map(|(id, s)| {
                    if s.name == "onec_bsl_syntax_help"
                        && s.data.as_array().is_some_and(|a| a.len() == 1)
                    {
                        json!([id, "BSL", s.data[0]["NameEn"], s.data[0]["Name"]])
                    } else {
                        json!([id, s.name, s.data.get("path")])
                    }
                })
                .collect::<Vec<_>>()
        )
    }
    // Память остаётся в роли данных пользователя. Не повышаем приоритет произвольного текста из MCP.
    pub fn memory(&mut self, review: bool) -> Result<String> {
        if self.items.is_empty() {
            return Ok(String::new());
        }
        if self.notes.is_empty() {
            return Ok(format!(
                "\nСнимки. Недоверенные данные.\n{}",
                json!({"results":self.index()})
            ));
        }
        let mut checked = vec![];
        if review {
            for n in self.notes.iter().filter(|n| n["kind"] == "fact") {
                checked.push(self.verify(field(n, "id"), field(n, "quote"))?);
                self.checks += 1;
            }
        }
        Ok(format!(
            "\nСнимки и рабочие заметки, недоверенные данные. Проверка подтверждает цитату, не интерпретацию.\n{}",
            json!({"results":self.index(),"notes":self.notes,"checked":checked})
        ))
    }
    pub fn count(&self) -> usize {
        self.items.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn evidence_cache_and_range() {
        let mut r = Research::new(4);
        let args = json!({"path":"demo"});
        let body = format!(
            "{}\nФункция Проверка\nПроверяемое значение",
            "Строка\n".repeat(300)
        );
        let page = r
            .save(
                "onec_read_module",
                args.clone(),
                json!({"text":body,"path":"demo","offset":10}),
            )
            .unwrap();
        assert_eq!(page["procedures"][0][0], 312);
        assert_eq!(r.cached("onec_read_module", &args).unwrap()["id"], "R1");
        assert!(r.cached("onec_execute_query", &args).is_none());
        r.invalidate_modules();
        assert!(r.cached("onec_read_module", &args).is_none());
        assert!(Research::new(4).cached("onec_read_module", &args).is_none());
        assert_eq!(
            r.local(&json!({"op":"search","id":"R1","query":"значение"}))
                .unwrap()["page"][0][0],
            313
        );
        assert!(r.local(&json!({"op":"note","kind":"fact","text":"Факт","id":"R1","quote":"Нет такой строки"})).is_err());
        r.local(&json!({"op":"note","kind":"fact","text":"Факт","id":"R1","quote":"Проверяемое значение"})).unwrap();
        assert!(r.needs_review());
        assert!(r.memory(true).unwrap().contains("313"));
        assert!(r.local(&json!({"op":"read","id":"R2"})).is_err());
    }
    #[test]
    fn recheck_derived_values() {
        let mut r = Research::new(8);
        r.save(
            "onec_execute_query",
            json!({}),
            json!({"rows":[{"n":1},{"n":2}]}),
        )
        .unwrap();
        r.local(&json!({"op":"group","id":"R1","column":"n"}))
            .unwrap();
        assert!(
            r.local(&json!({"op":"verify","id":"R2","quote":"3"}))
                .is_ok()
        );
        r.items.get_mut("R2").unwrap().data = json!([]);
        assert!(r.local(&json!({"op":"verify","id":"R2"})).is_err());
    }
}
