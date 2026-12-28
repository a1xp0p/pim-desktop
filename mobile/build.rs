fn main() {
    // На новых ARM64-устройствах размер страницы памяти может составлять 16 КБ.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-link-arg-cdylib=-Wl,-z,max-page-size=16384");
    }
    // Дату фиксируем при сборке, чтобы заголовок не менялся при запуске.
    let d = time::OffsetDateTime::now_utc();
    println!(
        "cargo:rustc-env=PIM_DATE={:02}.{:02}.{}",
        d.day(),
        d.month() as u8,
        d.year()
    );
    tauri_build::build();
}
