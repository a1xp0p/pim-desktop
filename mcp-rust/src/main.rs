use mcp_1c_rust::{Connection, Dump, Server, rpc};
use std::{
    env,
    io::{self, BufRead, Read, Write},
    path::Path,
};
fn main() -> Result<(), String> {
    #[cfg(feature = "project")]
    let mut project = String::new();
    let mut args = env::args().skip(1);
    let mut base = env::var("MCP_1C_BASE_URL").unwrap_or_default();
    let mut user = env::var("MCP_1C_USER").unwrap_or_default();
    let mut dump = env::var("MCP_1C_DUMP").unwrap_or_default();
    while let Some(k) = args.next() {
        let slot = match k.as_str() {
            "--stdio" => continue,
            #[cfg(feature = "project")]
            "--project-root" => &mut project,
            "--base" => &mut base,
            "--user" => &mut user,
            "--dump" => &mut dump,
            "--help" => {
                println!(
                    "mcp-1c-rust --stdio [--base URL --user USER] [--dump DIR] [--project-root DIR (feature project)]  (MCP_1C_PASSWORD)"
                );
                return Ok(());
            }
            _ => return Err("Проверьте параметры --help".into()),
        };
        *slot = args.next().ok_or("Пропущено значение")?;
    }
    let mut server = Server::default();
    if !base.is_empty() {
        server.online = Some(Connection::new(
            &base,
            user,
            env::var("MCP_1C_PASSWORD").unwrap_or_default(),
        )?)
    }
    if !dump.is_empty() {
        server.dump = Some(Dump::open(Path::new(&dump))?)
    }
    #[cfg(feature = "project")]
    if !project.is_empty() {
        server.project = Some(mcp_1c_rust::project::Project::open(Path::new(&project))?)
    }
    let rt = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    loop {
        // Ограничиваем память на один запрос независимо от длины входного потока.
        let mut line = vec![];
        let size = input
            .by_ref()
            .take(2_097_153)
            .read_until(b'\n', &mut line)
            .map_err(|e| e.to_string())?;
        if size == 0 {
            break;
        }
        if size > 2_097_152 {
            return Err("Запрос больше 2 МиБ".into());
        }
        let response = match serde_json::from_slice(&line) {
            Ok(msg) => rt.block_on(rpc::handle(&server, msg)),
            Err(_) => Some(
                serde_json::json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
            ),
        };
        if let Some(v) = response {
            writeln!(out, "{v}")
                .and_then(|_| out.flush())
                .map_err(|e| e.to_string())?
        }
    }
    Ok(())
}
