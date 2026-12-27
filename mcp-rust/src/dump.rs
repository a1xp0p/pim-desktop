//! Читаем файлы заново при каждом обращении. Аргументы модели никогда не становятся путями.
use super::*;
use roxmltree::{Document, Node};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};
pub struct Dump(PathBuf);
fn read(path: &Path) -> Result<String> {
    let mut s = String::new();
    fs::File::open(path)
        .map_err(|_| "Файл выгрузки недоступен")?
        .take(16 * 1024 * 1024 + 1)
        .read_to_string(&mut s)
        .map_err(|_| "Ожидался файл UTF-8")?;
    if s.len() > 16 * 1024 * 1024 {
        return Err("Файл выгрузки больше 16 МиБ".into());
    }
    Ok(s)
}
fn parse(s: &str) -> Result<Document<'_>> {
    Document::parse_with_options(
        s,
        roxmltree::ParsingOptions {
            nodes_limit: 500000,
            ..Default::default()
        },
    )
    .map_err(|_| "Ошибка XML выгрузки".into())
}
fn field<'a>(n: Node<'a, '_>, key: &str) -> &'a str {
    n.children()
        .find(|c| c.has_tag_name(key))
        .and_then(|c| c.text())
        .unwrap_or_default()
}
fn info(doc: &Document) -> Result<Value> {
    let p = doc
        .descendants()
        .find(|n| n.has_tag_name("Configuration"))
        .and_then(|c| c.children().find(|n| n.has_tag_name("Properties")))
        .ok_or("Не найдена Configuration в XML")?;
    Ok(json!({"name":field(p,"Name"),"version":field(p,"Version"),"vendor":field(p,"Vendor")}))
}
fn files(root: &Path, ext: &str) -> Result<Vec<PathBuf>> {
    let mut stack = vec![root.to_owned()];
    let mut out = vec![];
    while let Some(dir) = stack.pop() {
        for e in fs::read_dir(dir).map_err(|_| "Каталог недоступен")? {
            let e = e.map_err(|_| "Ошибка каталога")?;
            let t = e.file_type().map_err(|_| "Ошибка файла")?;
            if t.is_symlink() {
                continue;
            }
            let path = e.path();
            if !path.canonicalize().is_ok_and(|p| p == path) {
                continue;
            }
            if t.is_dir() {
                stack.push(path)
            } else if t.is_file()
                && path
                    .extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case(ext))
            {
                out.push(path)
            }
        }
    }
    out.sort();
    Ok(out)
}
impl Dump {
    pub fn open(root: &Path) -> Result<Self> {
        let d = Self(root.canonicalize().map_err(|_| "Проверьте папку XML")?);
        d.call("get_configuration_info", &json!({}))?;
        Ok(d)
    }
    pub(crate) fn call(&self, name: &str, a: &Value) -> Result<Value> {
        if name == "search_code" {
            return self.search(a);
        }
        let config = self
            .0
            .join("Configuration.xml")
            .canonicalize()
            .map_err(|_| "Нет Configuration.xml")?;
        if !config.starts_with(&self.0) {
            return Err("Ссылка за пределы выгрузки".into());
        }
        let data = read(&config)?;
        let doc = parse(&data)?;
        let conf = info(&doc)?;
        if matches!(name, "get_configuration_info" | "reload_dump") {
            return Ok(conf);
        }
        let mut tree = json!({});
        let mut all = vec![];
        for n in doc.descendants().filter(|n| {
            n.is_element() && n.parent().is_some_and(|p| p.has_tag_name("ChildObjects"))
        }) {
            let k = n.tag_name().name();
            if let Some(s) = n.text() {
                tree.as_object_mut()
                    .unwrap()
                    .entry(k)
                    .or_insert(json!([]))
                    .as_array_mut()
                    .unwrap()
                    .push(json!(s));
                all.push(format!("{k}.{s}"))
            }
        }
        if name == "get_metadata_tree" {
            return Ok(tree);
        }
        let target = if name == "metadata_summary" {
            let kind = match a["kind"].as_str().unwrap_or("configuration") {
                "configuration" => {
                    return Ok(json!({"configuration":conf,"object_counts":super::tree(tree,"")?}));
                }
                "object" => a["object_type"].as_str().ok_or("Укажите object_type")?,
                "subsystem" => "Subsystem",
                _ => return Err("Проверьте kind".into()),
            };
            format!("{kind}.{}", a["name"].as_str().ok_or("Укажите name")?)
        } else {
            format!(
                "{}.{}",
                a["object_type"].as_str().unwrap_or_default(),
                a["object_name"].as_str().unwrap_or_default()
            )
        };
        let mut result = vec![];
        for path in files(&self.0, "xml")? {
            let rel = path
                .strip_prefix(&self.0)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let stem = path.file_stem().unwrap_or_default().to_string_lossy();
            match name {
                "get_form_structure" => {
                    let (kind, obj) = target.split_once('.').ok_or("Нужен вид объекта")?;
                    let folder = match kind {
                        "Catalog" => "Catalogs",
                        "Document" => "Documents",
                        "DataProcessor" => "DataProcessors",
                        "Report" => "Reports",
                        "InformationRegister" => "InformationRegisters",
                        _ => return Err("Вид формы не поддерживается".into()),
                    };
                    if !rel.starts_with(&format!("{folder}/{obj}/Forms/"))
                        || !rel.ends_with("/Ext/Form.xml")
                    {
                        continue;
                    }
                    let form = rel.split('/').nth(3).unwrap_or_default();
                    if a["form_name"].as_str().is_some_and(|s| s != form) {
                        continue;
                    }
                    let xml = read(&path)?;
                    let d = parse(&xml)?;
                    let elements:Vec<_>=d.descendants().filter(|n|n.has_attribute("name")||n.has_tag_name("Event")).map(|n|json!({"kind":n.tag_name().name(),"name":n.attribute("name"),"parent":n.ancestors().skip(1).find_map(|p|p.attribute("name")),"handler":n.text().map(str::trim)})).collect();
                    result.push(json!({"form":form,"elements":elements}));
                    continue;
                }
                "find_event_subscriptions" if !rel.starts_with("EventSubscriptions/") => continue,
                "analyze_subsystems" if !rel.starts_with("Subsystems/") => continue,
                "metadata_summary" | "get_object_structure"
                    if target.rsplit('.').next() != Some(stem.as_ref()) =>
                {
                    continue;
                }
                _ => {}
            }
            let xml = read(&path)?;
            let d = parse(&xml)?;
            let Some(obj) = d.root_element().children().find(Node::is_element) else {
                continue;
            };
            let Some(p) = obj.children().find(|n| n.has_tag_name("Properties")) else {
                continue;
            };
            let id = field(p, "Name");
            let kind = obj.tag_name().name();
            if name == "find_event_subscriptions" && kind == "EventSubscription" {
                if p.descendants().filter(|n| n.is_text()).any(|n| {
                    let s = n
                        .text()
                        .unwrap_or_default()
                        .replace("Ref.", ".")
                        .replace("Object.", ".");
                    let value = s.trim().rsplit(':').next().unwrap_or_default();
                    value.split_once('.').is_some_and(|(kind, id)| {
                        a["name"] == id && a["object_type"].as_str().is_none_or(|t| t == kind)
                    })
                }) {
                    result.push(
                        json!({"name":id,"event":field(p,"Event"),"handler":field(p,"Handler")}),
                    )
                }
            } else if name == "analyze_subsystems" && kind == "Subsystem" {
                let content: Vec<_> = p
                    .descendants()
                    .filter(|n| n.has_tag_name("Item"))
                    .filter_map(|n| n.text())
                    .collect();
                result.push(json!({"fullName":rel.trim_end_matches(".xml").replace("Subsystems/","").replace('/',"."),"content":content}))
            } else if matches!(name, "metadata_summary" | "get_object_structure")
                && format!("{kind}.{id}") == target
            {
                let fields:Vec<_>=obj.descendants().filter(|n|n.has_tag_name("Properties")&&*n!=p).map(|n|{
 let types:Vec<_>=n.descendants().filter(|t|t.has_tag_name("Type")).filter_map(|t|t.text()).map(str::trim).filter(|s|!s.is_empty()).collect();
 json!({"kind":n.parent_element().unwrap().tag_name().name(),"name":field(n,"Name"),"types":types})
 }).collect();
                let content: Vec<_> = p
                    .descendants()
                    .filter(|n| n.has_tag_name("Item"))
                    .filter_map(|n| n.text())
                    .collect();
                return Ok(json!({"object":target,"fields":fields,"content":content}));
            }
        }
        match name {
            "analyze_subsystems" => Ok(json!({"subsystems":result,"allObjects":all})),
            "find_event_subscriptions" => Ok(json!(result)),
            "get_form_structure" if !result.is_empty() => Ok(json!(result)),
            _ => Err("Объект не найден в выгрузке".into()),
        }
    }
    fn search(&self, a: &Value) -> Result<Value> {
        let q = a["query"].as_str().unwrap_or_default();
        let mode = a["mode"].as_str().unwrap_or("smart");
        let pattern = match mode {
            "regex" => q.to_owned(),
            "exact" => regex::escape(q),
            "smart" => q
                .split_whitespace()
                .map(regex::escape)
                .collect::<Vec<_>>()
                .join("|"),
            "all_of" => a["terms"]
                .as_array()
                .ok_or("Укажите terms")?
                .iter()
                .map(|x| regex::escape(x.as_str().unwrap()))
                .collect::<Vec<_>>()
                .join("|"),
            _ => return Err("Неизвестный режим поиска".into()),
        };
        if pattern.trim().is_empty() || pattern.len() > 4096 {
            return Err("Проверьте строку поиска".into());
        }
        let re = regex::RegexBuilder::new(&pattern)
            .case_insensitive(true)
            .build()
            .map_err(|_| "Ошибка регулярного выражения")?;
        let mut skip = a["offset"].as_u64().unwrap_or_default();
        let limit = a["limit"].as_u64().unwrap_or(30);
        let mut hits = vec![];
        for path in files(&self.0, "bsl")? {
            let rel = path
                .strip_prefix(&self.0)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if !rel.contains(a["path"].as_str().unwrap_or_default()) {
                continue;
            }
            let data = read(&path)?;
            if mode == "all_of" {
                let folded = data.to_lowercase();
                if !a["terms"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|t| folded.contains(&t.as_str().unwrap().to_lowercase()))
                {
                    continue;
                }
            }
            for (i, line) in data.lines().enumerate() {
                if !re.is_match(line) {
                    continue;
                }
                if skip > 0 {
                    skip -= 1;
                    continue;
                }
                hits.push(json!({"path":rel,"line":i+1,"text":line.chars().take(1000).collect::<String>()}));
                if hits.len() as u64 >= limit {
                    return Ok(json!(hits));
                }
            }
        }
        Ok(json!(hits))
    }
}
