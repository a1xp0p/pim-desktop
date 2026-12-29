// На обеих платформах одинаковые модели, формат PCM и правила сборки слов.
#[path = "../../src/voice.rs"]
mod voice;

#[tauri::command]
fn version() -> String {
    format!(
        "PIM Chat {} · {}",
        env!("CARGO_PKG_VERSION"),
        env!("PIM_DATE")
    )
}

// Только локальное окно вызывает Android-плагин. Ключи VPN в WebView не передаются.
#[cfg(target_os = "android")]
#[tauri::command]
async fn request(
    plugin: tauri::State<'_, tauri::plugin::PluginHandle<tauri::Wry>>,
    action: String,
    data: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if action == "transcribe" {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let recording: serde_json::Value = plugin
            .run_mobile_plugin_async("finishAudio", data)
            .await
            .map_err(|e| e.to_string())?;
        let pcm = STANDARD
            .decode(recording["pcm"].as_str().unwrap_or_default())
            .map_err(|_| "Ошибка чтения аудио".to_string())?;
        // Аудио не передаём в WebView и не отправляем на сервер.
        return tauri::async_runtime::spawn_blocking(move || voice::recognize(&pcm))
            .await
            .map_err(|_| "Ошибка tinyASR".to_string())?
            .map(serde_json::Value::String);
    }
    if !matches!(
        action.as_str(),
        "connect"
            | "disconnect"
            | "post"
            | "probe"
            | "notifications"
            | "restore"
            | "resumeLogin"
            | "forget"
            | "startAudio"
            | "cancelAudio"
            | "pickChat"
            | "saveChat"
            | "showChat"
            | "discardChat"
    ) {
        return Err("Неизвестная команда".into());
    }
    plugin
        .run_mobile_plugin_async(&action, data)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "android")]
#[tauri::mobile_entry_point]
pub fn run() {
    use tauri::Manager;
    tauri::Builder::default()
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("pim")
                .setup(|app, api| {
                    app.manage(api.register_android_plugin("ru.pim.chat", "PimPlugin")?);
                    Ok(())
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![version, request])
        .run(tauri::generate_context!())
        .expect("Ошибка запуска PIM");
}
