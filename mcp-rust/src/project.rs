//! Только для автономного процесса с явно выбранной папкой. Существующие файлы не заменяем.
use super::*;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
pub struct Project(PathBuf);
pub fn tools() -> Vec<Value> {
    let mut out = vec![];
    for (name, desc, options) in [
        (
            "register_schema",
            "Создать новый JSON-манифест локальной XSD",
            "xsd_path manifest_path version source_url? expected_sha256?",
        ),
        (
            "image_grid",
            "Создать новый PNG с сеткой и нумерацией по PNG/JPEG",
            "input_path output_path spacing",
        ),
        (
            "help_add",
            "Создать русскую справку внешней обработки или отчёта. Только patch",
            "manifest_path expected_source_sha256 language mode content",
        ),
    ] {
        let mut props = json!({});
        let mut required = vec![];
        for opt in options.split_whitespace() {
            let k = opt.trim_end_matches('?');
            if opt == k {
                required.push(k)
            }
            props[k] = if k == "spacing" {
                json!({"type":"integer","minimum":16,"maximum":8192})
            } else {
                json!({"type":"string"})
            }
        }
        out.push(json!({"name":name,"description":desc,"inputSchema":{"type":"object","properties":props,"required":required,"additionalProperties":false}}))
    }
    out
}
fn hash(data: &[u8]) -> String {
    Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn read(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    fs::File::open(path)
        .map_err(|_| "Нет файла")?
        .take(16777217)
        .read_to_end(&mut bytes)
        .map_err(|_| "Ошибка чтения")?;
    if bytes.len() > 16777216 {
        return Err("Файл больше 16 МиБ".into());
    }
    Ok(bytes)
}
fn create(path: &Path, data: &[u8]) -> Result<()> {
    let mut file = fs::File::create_new(path).map_err(|_| "Нужен новый файл и доступная папка")?;
    file.write_all(data)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Не удалось завершить запись файла".into())
}
impl Project {
    pub fn open(path: &Path) -> Result<Self> {
        let root = path.canonicalize().map_err(|_| "Нет папки проекта")?;
        if !root.is_dir() || root.parent().is_none() {
            return Err("Выберите отдельную рабочую папку".into());
        }
        Ok(Self(root))
    }
    // Не принимаем абсолютные пути, NTFS-потоки, скрытые папки и ссылки.
    fn path(&self, rel: &str) -> Result<PathBuf> {
        let mut path = self.0.clone();
        for s in rel.split('/') {
            if s.is_empty()
                || s.starts_with('.')
                || s.ends_with(['.', ' '])
                || s.contains([':', '\\'])
            {
                return Err("Недопустимый путь".into());
            }
            path.push(s);
            if path.try_exists().map_err(|_| "Путь недоступен")?
                && path.canonicalize().map_err(|_| "Проверьте путь")? != path
            {
                return Err("Переход по ссылке запрещён".into());
            }
        }
        Ok(path)
    }
    pub fn call(&self, name: &str, a: &Value) -> Result<Value> {
        let get = |k: &str| a[k].as_str().unwrap_or_default();
        let dest = |key: &str, suffix: &str| {
            if get(key).ends_with(suffix) {
                self.path(get(key))
            } else {
                Err("Проверьте расширение".into())
            }
        };
        match name {
            "register_schema" => {
                let bytes = read(&dest("xsd_path", ".xsd")?)?;
                let sha = hash(&bytes);
                if !a["expected_sha256"].is_null() && get("expected_sha256") != sha {
                    return Err("SHA-256 не совпадает".into());
                }
                let schema = json!({"xsd_path":get("xsd_path"),"version":get("version"),"source_url":get("source_url"),"sha256":sha,"size":bytes.len()});
                let data = json!({"format":"mcp-1c-schema-registration-v1","schemas":[schema]});
                create(
                    &dest("manifest_path", ".json")?,
                    &serde_json::to_vec_pretty(&data).unwrap(),
                )?;
                Ok(data)
            }
            "image_grid" => {
                let bytes = read(&self.path(get("input_path"))?)?;
                let spacing = a["spacing"].as_u64().ok_or("Нужен spacing")?;
                if !(16..=8192).contains(&spacing) {
                    return Err("Шаг от 16 до 8192".into());
                }
                let png = grid(&bytes, spacing as u32)?;
                create(&dest("output_path", ".png")?, &png)?;
                Ok(
                    json!({"input_sha256":hash(&bytes),"output_sha256":hash(&png),"origin_x":24,"origin_y":12,"output_path":get("output_path")}),
                )
            }
            "help_add" => {
                if get("language") != "ru" || get("mode") != "patch" {
                    return Err("Поддерживается patch для ru".into());
                }
                let xml = dest("manifest_path", ".xml")?;
                let bytes = read(&xml)?;
                let d = roxmltree::Document::parse(
                    std::str::from_utf8(&bytes).map_err(|_| "Нужен UTF-8")?,
                )
                .map_err(|_| "Ошибка XML")?;
                if !d.root_element().children().any(|n| {
                    n.has_tag_name("ExternalDataProcessor") || n.has_tag_name("ExternalReport")
                }) {
                    return Err("Нужен внешний объект".into());
                }
                let folder = get("manifest_path").trim_end_matches(".xml");
                let mut names = vec![get("manifest_path").to_owned()];
                let mut dirs = vec![folder.to_owned()];
                while let Some(dir) = dirs.pop() {
                    for e in fs::read_dir(self.path(&dir)?).map_err(|_| "Нет каталога объекта")?
                    {
                        let entry = e.map_err(|_| "Ошибка каталога")?;
                        let n = format!(
                            "{dir}/{}",
                            entry.file_name().to_str().ok_or("Неверное имя")?
                        );
                        let t = entry.file_type().map_err(|_| "Ошибка файла")?;
                        if t.is_dir() {
                            dirs.push(n)
                        } else if t.is_file() {
                            names.push(n)
                        } else {
                            return Err("Ссылка внутри объекта".into());
                        }
                    }
                }
                names.sort();
                let mut records = String::new();
                for n in names {
                    records.push_str(&format!("{n}\0{}\n", hash(&read(&self.path(&n)?)?)))
                }
                if hash(records.as_bytes()) != get("expected_source_sha256") {
                    return Err("Проверьте SHA-256 исходников".into());
                }
                let page = self.path(&format!("{folder}/Ext/Help/ru.html"))?;
                let descriptor = self.path(&format!("{folder}/Ext/Help.xml"))?;
                if descriptor.try_exists().map_err(|_| "Ошибка проверки")? {
                    return Err("Справка уже существует".into());
                }
                let content = get("content")
                    .replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;");
                fs::create_dir_all(page.parent().unwrap()).map_err(|_| "Нет доступа к папке")?;
                create(&page,format!("<html><head><meta charset=\"utf-8\"></head><body><pre>{content}</pre></body></html>").as_bytes())?;
                create(&descriptor,br#"<?xml version="1.0" encoding="UTF-8"?><Help xmlns="http://v8.1c.ru/8.3/xcf/extrnprops" version="2.20"><Page>ru</Page></Help>"#).map_err(|_|"Страница ru.html создана, но не удалось записать Help.xml")?;
                Ok(json!({"status":"created"}))
            }
            _ => Err("Инструмент недоступен".into()),
        }
    }
}

// Номера рисуем встроенными цифрами 3×5 без зависимости от системных шрифтов.
fn grid(data: &[u8], step: u32) -> Result<Vec<u8>> {
    use image::{ImageFormat, ImageReader, Rgba, RgbaImage};
    let reader = || {
        ImageReader::new(Cursor::new(data))
            .with_guessed_format()
            .map_err(|_| "Нужен PNG или JPEG")
    };
    let (w, h) = reader()?.into_dimensions().map_err(|_| "Ошибка размера")?;
    if w > 8192 || h > 8192 || w * h > 16000000 {
        return Err("Слишком большое изображение".into());
    }
    let src = reader()?
        .decode()
        .map_err(|_| "Ошибка изображения")?
        .into_rgba8();
    let mut out = RgbaImage::from_pixel(w + 48, h + 24, Rgba([255; 4]));
    image::imageops::replace(&mut out, &src, 24, 12);
    let red = Rgba([210, 30, 30, 255]);
    let number = |out: &mut RgbaImage, n: u32, x: u32, y: u32| {
        for (i, c) in n.to_string().bytes().enumerate() {
            let bits = [
                0x7b6f, 0x2492, 0x73e7, 0x73cf, 0x5bc9, 0x79cf, 0x79ef, 0x7249, 0x7bef, 0x7bcf,
            ][(c - b'0') as usize];
            for j in 0..15 {
                if bits & (1 << (14 - j)) != 0 {
                    out.put_pixel(x + i as u32 * 4 + j % 3, y + j / 3, red)
                }
            }
        }
    };
    for x in (0..w).step_by(step as usize) {
        for y in 0..h {
            out.put_pixel(x + 24, y + 12, red)
        }
        for y in [3, h + 15] {
            number(&mut out, x / step + 1, x + 24, y)
        }
    }
    for y in (0..h).step_by(step as usize) {
        for x in 0..w {
            out.put_pixel(x + 24, y + 12, red)
        }
        for x in [4, w + 28] {
            number(&mut out, y / step + 1, x, y + 12)
        }
    }
    let mut bytes = Cursor::new(Vec::new());
    out.write_to(&mut bytes, ImageFormat::Png)
        .map_err(|_| "Ошибка PNG")?;
    Ok(bytes.into_inner())
}
