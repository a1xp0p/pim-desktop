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
    if !matches!(action.as_str(), "connect" | "disconnect" | "post" | "probe") {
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
