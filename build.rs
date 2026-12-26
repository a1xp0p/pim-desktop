fn main() {
    println!("cargo:rerun-if-changed=ui");
    println!("cargo:rerun-if-changed=src");
    let date = time::OffsetDateTime::now_utc().date();
    println!(
        "cargo:rustc-env=PIM_DATE={:02}.{:02}.{}",
        date.day(),
        date.month() as u8,
        date.year()
    );
    tauri_build::build()
}
