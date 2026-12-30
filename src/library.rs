//! Чтение документов рабочего каталога с проверкой реального пути в files.
use super::*;
use sha2::{Digest,Sha256};
use serde_json::{Value,json};
#[tauri::command]
pub(super) async fn library_read(app:tauri::AppHandle,id:Uuid,mode:String)->Result<Value>{
    tauri::async_runtime::spawn_blocking(move||{
        let (name,bytes)=using(app.state(),|p|p.library_bytes(id))?;
        match mode.as_str(){
            "hash"=>Ok(json!(files::checksum(Sha256::new().chain_update(&bytes)))),
            "copy"=>{use base64::Engine;Ok(json!(base64::engine::general_purpose::STANDARD.encode(bytes)))}
            _=>Err(format!("Нет операции для {name}"))
        }
    }).await.map_err(|e|e.to_string())?
}
