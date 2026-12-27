//! Обработчик JSON-RPC. Уведомления не создают строк в stdout.
use super::*;
pub async fn handle(server: &Server, msg: Value) -> Option<Value> {
    let id = &msg["id"];
    let error = |code: i32, message: &str| {
        Some(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}))
    };
    if msg["jsonrpc"] != "2.0" || !msg["method"].is_string() {
        return error(-32600, "Invalid Request");
    }
    msg.get("id")?;
    let p = &msg["params"];
    let result = match msg["method"].as_str()? {
        "initialize" => {
            let version = p["protocolVersion"]
                .as_str()
                .filter(|v| {
                    matches!(
                        *v,
                        "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25"
                    )
                })
                .unwrap_or("2025-11-25");
            json!({"protocolVersion":version,"capabilities":{"tools":{}},"serverInfo":{"name":"mcp-1c-rust","version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools":server.tools()}),
        "tools/call" => {
            let Some(name) = p["name"].as_str() else {
                return error(-32602, "Missing tool name");
            };
            let args = p.get("arguments").cloned().unwrap_or(json!({}));
            let (text, failed) = match server.call(name, args).await {
                Ok(v) => (v.to_string(), false),
                Err(e) => (e, true),
            };
            json!({"isError":failed,"content":[{"type":"text","text":text}]})
        }
        _ => return error(-32601, "Method not found"),
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}
