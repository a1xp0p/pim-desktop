//! Отдельный локальный прокси. Секрет поступает из stdin, а не из аргументов процесса.
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let port = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "1088".into())
        .parse()?;
    let mut line = String::new();
    std::io::stdin().read_line(&mut line)?;
    let hex = line.trim();
    let raw = if hex.starts_with("ee")
        && hex.len() > 34
        && hex.len() % 2 == 0
        && hex.bytes().all(|b| b.is_ascii_hexdigit())
    {
        // Домен после секрета кодируется клиентом в SNI.
        &hex[2..34]
    } else if hex.len() == 34 {
        hex.strip_prefix("dd").ok_or("Ожидается dd")?
    } else {
        hex
    };
    if raw.len() != 32 || !raw.is_ascii() {
        return Err("Нужен секрет MTProxy из 32 шестнадцатеричных цифр".into());
    }
    let mut secret = [0; 16];
    for (i, b) in secret.iter_mut().enumerate() {
        *b = u8::from_str_radix(&raw[2 * i..2 * i + 2], 16)?
    }
    let mut tasks = tokio::task::JoinSet::new();
    let setting = |k: &str| std::env::var(k).unwrap_or_default();
    let mut routes = pim_telegram::Routes::new(
        &setting("TG_WORKERS"),
        &setting("TG_GATEWAYS"),
        setting("TG_H2") != "0",
        setting("TG_TCP") == "1",
        setting("TG_POOL") != "0",
    )?;
    routes.proxy_protocol = setting("TG_PROXY_PROTOCOL") == "1";
    let mask = setting("TG_MASK_DOMAIN");
    if !mask.is_empty() {
        routes.mask_domain(&mask).await?;
    }
    for pair in setting("TG_DC_IP").split_whitespace() {
        let (dc, ip) = pair.split_once(':').ok_or("Ожидается DC:IP")?;
        routes.redirects.insert(dc.parse()?, ip.parse()?);
    }
    let addr = pim_telegram::start_proxy(0, port, Some(secret), &mut tasks, routes).await?;
    eprintln!("TG WS Proxy · {addr}");
    if let Some(result) = tasks.join_next().await {
        result?
    }
    Err("Прокси остановлен".into())
}
