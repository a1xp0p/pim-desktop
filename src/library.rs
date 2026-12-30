//! Чтение документов рабочего каталога с проверкой реального пути в files.
use super::*;
use sha2::{Digest,Sha256};
use serde_json::{Value,json};
#[tauri::command]
pub(super) async fn library_read(app:tauri::AppHandle,id:Uuid,mode:String)->Result<Value>{
    tauri::async_runtime::spawn_blocking(move||{
        let (name,bytes)=using(app.state(),|p|p.library_bytes(id))?;
        match mode.as_str(){
            "text"=>Ok(json!(ai::document_text(&name,&bytes)?)),
            key if key.starts_with("media:")=>{
                use std::io::{Cursor,Read};
                use base64::Engine;
                let mut zip=zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e|e.to_string())?;
                let names:Vec<_>=zip.file_names().flatten().filter(|n|n.starts_with("word/media/")||n.starts_with("xl/media/")).map(|n|n.into_owned()).collect();
                if key=="media:"{return Ok(json!(names))}
                let path=names.get(key[6..].parse::<usize>().map_err(|e|e.to_string())?).ok_or("Нет изображения")?;
                let part=zip.by_name(path).map_err(|e|e.to_string())?;
                let mut image=vec![];
                part.take(8*1024*1024+1).read_to_end(&mut image).map_err(|e|e.to_string())?;
                if image.len()>8*1024*1024 {return Err("Изображение больше 8 МиБ".into())}
                Ok(json!(base64::engine::general_purpose::STANDARD.encode(image)))
            }
            "hash"=>Ok(json!(files::checksum(Sha256::new().chain_update(&bytes)))),
            "copy"=>{use base64::Engine;Ok(json!(base64::engine::general_purpose::STANDARD.encode(bytes)))}
            _=>Err(format!("Нет операции для {name}"))
        }
    }).await.map_err(|e|e.to_string())?
}
