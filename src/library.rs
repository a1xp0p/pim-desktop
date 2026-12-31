//! Чтение документов рабочего каталога с проверкой реального пути в files.
use super::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
#[tauri::command]
pub(super) async fn library_read(app: tauri::AppHandle, id: Uuid, mode: String) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let (name, bytes) = using(app.state(), |p| p.library_bytes(id))?;
        match mode.as_str() {
            #[cfg(windows)]
            key if key.starts_with("ocr:") => ocr(
                &bytes,
                name.to_lowercase().ends_with(".pdf"),
                key[4..].parse().unwrap_or(1),
            )
            .map(Value::String)
            .map_err(|e| format!("Проверьте страницу и языковой пакет OCR Windows · {e}")),
            key if key.starts_with("read:") => {
                let args: Value =
                    serde_json::from_str(&key[5..]).map_err(|_| "Проверьте параметры чтения")?;
                Ok(reader::result(&name, &bytes, &args))
            }
            "sheet" => {
                use calamine::Reader;
                // Сначала проверяем лимит распаковки, общий с просмотром вложений.
                reader::text(&name, &bytes)?;
                let mut book = calamine::open_workbook_auto_from_rs(std::io::Cursor::new(bytes))
                    .map_err(|e| e.to_string())?;
                let sheet = book
                    .worksheet_range_at(0)
                    .ok_or("Нет листа")?
                    .map_err(|e| e.to_string())?;
                let rows: Vec<Vec<_>> = sheet
                    .rows()
                    .map(|r| r.iter().map(ToString::to_string).collect())
                    .collect();
                Ok(json!(rows))
            }
            "text" => Ok(json!(reader::text(&name, &bytes)?)),
            key if key.starts_with("media:") => {
                use base64::Engine;
                use std::io::{Cursor, Read};
                let mut zip =
                    zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
                let names: Vec<_> = zip
                    .file_names()
                    .flatten()
                    .filter(|n| n.starts_with("word/media/") || n.starts_with("xl/media/"))
                    .map(|n| n.into_owned())
                    .collect();
                if key == "media:" {
                    return Ok(json!(names));
                }
                let path = names
                    .get(key[6..].parse::<usize>().map_err(|e| e.to_string())?)
                    .ok_or("Нет изображения")?;
                let part = zip.by_name(path).map_err(|e| e.to_string())?;
                let mut image = vec![];
                part.take(8 * 1024 * 1024 + 1)
                    .read_to_end(&mut image)
                    .map_err(|e| e.to_string())?;
                if image.len() > 8 * 1024 * 1024 {
                    return Err("Изображение больше 8 МиБ".into());
                }
                Ok(json!(
                    base64::engine::general_purpose::STANDARD.encode(image)
                ))
            }
            "hash" => Ok(json!(files::checksum(Sha256::new().chain_update(&bytes)))),
            "copy" => {
                use base64::Engine;
                Ok(json!(
                    base64::engine::general_purpose::STANDARD.encode(bytes)
                ))
            }
            _ => Err(format!("Нет операции для {name}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

// Для снимков из заметок WebView передаёт байты выбранного изображения без пути.
#[tauri::command]
pub(super) async fn read_image(request: tauri::ipc::Request<'_>) -> Result<Value> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Нет изображения".into());
    };
    let offset = request
        .headers()
        .get("x-offset")
        .and_then(|v| v.to_str().ok()?.parse::<usize>().ok())
        .unwrap_or_default();
    let data = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        reader::result("image.png", &data, &json!({"offset":offset}))
    })
    .await
    .map_err(|_| "Ошибка чтения изображения".into())
}

#[cfg(windows)]
pub(crate) fn pdf_count(bytes: &[u8]) -> Option<usize> {
    use windows::{
        Data::Pdf::PdfDocument,
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
    };
    let input = InMemoryRandomAccessStream::new().ok()?;
    let writer = DataWriter::CreateDataWriter(&input).ok()?;
    writer.WriteBytes(bytes).ok()?;
    writer.StoreAsync().ok()?.join().ok()?;
    writer.DetachStream().ok()?;
    input.Seek(0).ok()?;
    Some(
        PdfDocument::LoadFromStreamAsync(&input)
            .ok()?
            .join()
            .ok()?
            .PageCount()
            .ok()? as usize,
    )
}

// Распознаём в памяти средствами Windows. Документ не передаётся по сети.
// Для PDF декодируем только запрошенную страницу, а не весь скан.
#[cfg(windows)]
pub(crate) fn ocr(bytes: &[u8], pdf: bool, index: u32) -> windows::core::Result<String> {
    use windows::{
        Data::Pdf::PdfDocument,
        Graphics::Imaging::{
            BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform,
            ColorManagementMode, ExifOrientationMode,
        },
        Media::Ocr::OcrEngine,
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
    };
    let input = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&input)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.join()?;
    writer.DetachStream()?;
    input.Seek(0)?;
    let image = if pdf {
        let doc = PdfDocument::LoadFromStreamAsync(&input)?.join()?;
        let page = doc.GetPage(index.saturating_sub(1))?;
        let out = InMemoryRandomAccessStream::new()?;
        // Ограничиваем размер ещё до рендеринга. Для A4 увеличиваем разрешение мелкого текста.
        let size = page.Size()?;
        let scale = (OcrEngine::MaxImageDimension()?.min(2600) as f32
            / size.Width.max(size.Height))
        .min(2.0);
        let options = windows::Data::Pdf::PdfPageRenderOptions::new()?;
        options.SetDestinationWidth(((size.Width * scale) as u32).max(1))?;
        options.SetDestinationHeight(((size.Height * scale) as u32).max(1))?;
        page.RenderWithOptionsToStreamAsync(&out, &options)?
            .join()?;
        out.Seek(0)?;
        out
    } else {
        input
    };
    let decoder = BitmapDecoder::CreateAsync(&image)?.join()?;
    // Не декодируем огромные битовые карты из небольшого сжатого файла.
    let max = OcrEngine::MaxImageDimension()?;
    let (w, h) = (decoder.PixelWidth()?, decoder.PixelHeight()?);
    if u64::from(w) * u64::from(h) > 80_000_000 {
        return Err(windows::core::Error::from_hresult(windows::core::HRESULT(
            0x80070057u32 as i32,
        )));
    }
    let transform = BitmapTransform::new()?;
    if w.max(h) > max {
        let scale = max as f64 / w.max(h) as f64;
        transform.SetScaledWidth(((w as f64 * scale) as u32).max(1))?;
        transform.SetScaledHeight(((h as f64 * scale) as u32).max(1))?;
    }
    let bitmap = decoder
        .GetSoftwareBitmapTransformedAsync(
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Ignore,
            &transform,
            ExifOrientationMode::RespectExifOrientation,
            ColorManagementMode::DoNotColorManage,
        )?
        .join()?;
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
    Ok(engine.RecognizeAsync(&bitmap)?.join()?.Text()?.to_string())
}

// Десятичные итоги вычисляет PIM. Ошибка в сумме прерывает отчёт с номером строки.
#[tauri::command]
pub(super) fn library_totals(rows: Vec<Value>) -> Result<Value> {
    use rust_decimal::Decimal;
    use std::collections::BTreeMap;
    let mut groups = BTreeMap::<(String, String), (Decimal, usize, Decimal, Decimal)>::new();
    for (i, row) in rows.iter().enumerate() {
        let key = (
            row["group"].as_str().unwrap_or("").to_owned(),
            row["column"].as_str().unwrap_or("").to_owned(),
        );
        let v = &row["value"];
        let value = v
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| v.to_string())
            .trim()
            .replace(',', ".")
            .parse::<Decimal>()
            .map_err(|_| format!("Строка {} · требуется число", i + 1))?;
        let g = groups
            .entry(key)
            .or_insert((Decimal::ZERO, 0, value, value));
        g.0 = g.0.checked_add(value).ok_or("Слишком большая сумма")?;
        g.1 += 1;
        g.2 = g.2.min(value);
        g.3 = g.3.max(value);
    }
    let items=groups.into_iter().map(|((group,column),(sum,count,min,max))|{
        json!({"group":group,"column":column,"count":count,"sum":sum.to_string(),"min":min.to_string(),"max":max.to_string(),"average":(sum/Decimal::from(count as u64)).to_string()})
    }).collect::<Vec<_>>();
    Ok(json!(items))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_totals_and_bad_input() {
        let data = vec![
            json!({"group":"A","value":"0,1"}),
            json!({"group":"A","value":0.2}),
            json!({"group":"Б","value":-5}),
        ];
        let r = library_totals(data).unwrap();
        assert_eq!(r[0]["sum"], "0.3");
        assert_eq!(r[1]["count"], 1);
        assert!(library_totals(vec![json!({"value":"пропуск"})]).is_err());
    }
}
