//! Публичные стабильные выпуски. Интерфейс не передаёт пути, команды или URL.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
type Result<T> = std::result::Result<T, &'static str>;
const API: &str = "https://api.github.com/repos/a1xp0p/pim-desktop/releases/latest";
const ROOT: &str = "https://github.com/a1xp0p/pim-desktop/releases/download";
const CURRENT: &str = env!("CARGO_PKG_VERSION");
const NETWORK: &str = "Не удалось загрузить обновление с GitHub";
const INVALID: &str = "Проверка пакета не пройдена. Установка отменена";
const WRITE: &str = "Не удалось обновить приложение. Проверьте права на папку PIM";
#[derive(Deserialize)]
struct Release {
    tag_name: String,
    body: Option<String>,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}
#[derive(Deserialize)]
struct Asset {
    name: String,
    size: usize,
    digest: Option<String>,
}
#[derive(Serialize)]
pub struct Update {
    version: String,
    notes: String,
    #[serde(skip)]
    size: usize,
    #[serde(skip)]
    digest: String,
}

// Сравнение числовое, без суффиксов предварительных выпусков.
fn number(s: &str) -> Option<[u32; 3]> {
    let mut v = [0; 3];
    let mut parts = s.split('.');
    for n in &mut v {
        let p = parts.next()?;
        *n = p.parse().ok()?;
        if p != n.to_string() {
            return None;
        }
    }
    parts.next().is_none().then_some(v)
}
fn select(r: Release, current: &str) -> Result<Option<Update>> {
    let Some(v) = r.tag_name.strip_prefix('v') else {
        return Ok(None);
    };
    if r.draft
        || r.prerelease
        || number(v) <= number(current)
        || !cfg!(all(windows, target_arch = "x86_64"))
    {
        return Ok(None);
    }
    let asset = r
        .assets
        .iter()
        .find(|a| a.name == "pim.exe" && (1..=128 * 1024 * 1024).contains(&a.size))
        .ok_or(INVALID)?;
    if !r
        .assets
        .iter()
        .any(|a| a.name == "pim.exe.sig" && a.size == 64)
    {
        return Err(INVALID);
    }
    Ok(Some(Update {
        version: v.into(),
        notes: r.body.unwrap_or_default(),
        size: asset.size,
        digest: asset.digest.clone().ok_or(INVALID)?,
    }))
}
fn client(seconds: u64) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("PIM/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(|_| NETWORK)
}
#[tauri::command]
pub async fn latest_release() -> Result<Option<Update>> {
    let res = client(10)?.get(API).send().await.map_err(|_| NETWORK)?;
    if res.status() == 404 {
        return Ok(None);
    }
    select(
        res.error_for_status()
            .map_err(|_| NETWORK)?
            .json()
            .await
            .map_err(|_| INVALID)?,
        CURRENT,
    )
}
async fn download(v: &str, name: &str, size: usize) -> Result<Vec<u8>> {
    let mut r = client(120)?
        .get(format!("{ROOT}/v{v}/{name}"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| NETWORK)?;
    let mut data = Vec::new();
    while let Some(b) = r.chunk().await.map_err(|_| NETWORK)? {
        if data.len() + b.len() > size {
            return Err(INVALID);
        }
        data.extend_from_slice(&b)
    }
    if data.len() != size {
        return Err(INVALID);
    }
    Ok(data)
}
// Подпись связывает версию, платформу, размер и SHA-256. Закрытого ключа в программе нет.
#[cfg(windows)]
fn signed(v: &str, data: &[u8], sig: &[u8]) -> bool {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Security::Cryptography::*;
    const PUBLIC: [u8; 72] = [
        69, 67, 83, 49, 32, 0, 0, 0, 234, 94, 220, 42, 50, 156, 66, 115, 247, 126, 186, 250, 208,
        110, 112, 92, 42, 176, 62, 42, 41, 251, 103, 97, 147, 252, 29, 50, 103, 202, 98, 169, 159,
        52, 116, 190, 42, 64, 166, 173, 55, 162, 188, 145, 71, 129, 234, 59, 83, 20, 112, 73, 230,
        95, 45, 223, 232, 163, 224, 124, 7, 2, 178, 175,
    ];
    if sig.len() != 64 {
        return false;
    }
    let hash = Sha256::digest(format!(
        "PIM windows-x64 {v} {} {}",
        data.len(),
        crate::files::checksum(Sha256::new().chain_update(data))
    ));
    // Буферы живут до конца вызова CNG. Оба дескриптора освобождаются и при неверной подписи.
    unsafe {
        let mut alg = null_mut();
        let mut key = null_mut();
        if BCryptOpenAlgorithmProvider(&mut alg, BCRYPT_ECDSA_P256_ALGORITHM, null(), 0) != 0 {
            return false;
        }
        let ok = if BCryptImportKeyPair(
            alg,
            null_mut(),
            BCRYPT_ECCPUBLIC_BLOB,
            &mut key,
            PUBLIC.as_ptr(),
            72,
            0,
        ) == 0
        {
            let valid =
                BCryptVerifySignature(key, null(), hash.as_ptr(), 32, sig.as_ptr(), 64, 0) == 0;
            BCryptDestroyKey(key);
            valid
        } else {
            false
        };
        BCryptCloseAlgorithmProvider(alg, 0);
        ok
    }
}
#[cfg(not(windows))]
fn signed(_v: &str, _data: &[u8], _sig: &[u8]) -> bool {
    false
}
fn exe() -> Result<PathBuf> {
    let path = std::env::current_exe().map_err(|_| WRITE)?;
    if !path.ends_with("pim.exe") {
        return Err(WRITE);
    }
    Ok(path)
}
fn stage(v: &str) -> Result<PathBuf> {
    if number(v) <= number(CURRENT) {
        return Err(INVALID);
    }
    Ok(exe()?.with_file_name(format!(".pim-update-{v}")))
}
fn verify(v: &str, path: &Path) -> Result<Vec<u8>> {
    let data = fs::read(path.join("pim.exe")).map_err(|_| INVALID)?;
    let sig = fs::read(path.join("pim.exe.sig")).map_err(|_| INVALID)?;
    if !signed(v, &data, &sig) {
        return Err(INVALID);
    }
    Ok(data)
}
#[tauri::command]
pub async fn prepare_update(version: String) -> Result<()> {
    let u = latest_release()
        .await?
        .filter(|u| u.version == version)
        .ok_or(INVALID)?;
    let path = stage(&version)?;
    let sig = download(&version, "pim.exe.sig", 64).await?;
    let data = download(&version, "pim.exe", u.size).await?;
    if format!(
        "sha256:{}",
        crate::files::checksum(Sha256::new().chain_update(&data))
    ) != u.digest
        || !signed(&version, &data, &sig)
    {
        return Err(INVALID);
    }
    if !path.exists() {
        fs::create_dir(&path).map_err(|_| WRITE)?
    }
    if path.canonicalize().map_err(|_| WRITE)?.parent()
        != exe()?.canonicalize().map_err(|_| WRITE)?.parent()
    {
        return Err(WRITE);
    }
    for (name, bytes) in [("pim.exe", data), ("pim.exe.sig", sig)] {
        let file = path.join(name);
        if file.exists() {
            fs::remove_file(&file).map_err(|_| WRITE)?
        }
        use std::io::Write;
        fs::File::create_new(file)
            .and_then(|mut f| f.write_all(&bytes))
            .map_err(|_| WRITE)?;
    }
    Ok(())
}
#[tauri::command]
pub fn install_update(app: tauri::AppHandle, version: String) -> Result<()> {
    let path = stage(&version)?;
    verify(&version, &path)?;
    Command::new(path.join("pim.exe"))
        .arg("--apply-update")
        .spawn()
        .map_err(|_| WRITE)?;
    app.exit(0);
    Ok(())
}
// Помощник запускается из подписанной новой копии. Пока Windows держит старый
// exe открытым, переименование невозможно. Исходный файл не удаляем вручную.
pub fn replace() -> Result<()> {
    let path = exe()?;
    let dir = path.parent().ok_or(WRITE)?;
    if !dir.ends_with(format!(".pim-update-{CURRENT}")) {
        return Err(INVALID);
    }
    let data = verify(CURRENT, dir)?;
    let root = dir.parent().ok_or(WRITE)?;
    let dest = root.join("pim.exe");
    let backup = root.join(".pim-backup");
    fs::create_dir_all(&backup).map_err(|_| WRITE)?;
    if backup.canonicalize().map_err(|_| WRITE)?.parent()
        != Some(root.canonicalize().map_err(|_| WRITE)?.as_path())
    {
        return Err(WRITE);
    }
    let old = backup.join("pim.exe");
    if old.exists() {
        fs::remove_file(&old).map_err(|_| WRITE)?
    }
    fs::copy(&dest, &old).map_err(|_| WRITE)?;
    let next = dir.join("verified.tmp");
    use std::io::Write;
    fs::File::create_new(&next)
        .and_then(|mut f| f.write_all(&data))
        .map_err(|_| WRITE)?;
    for _ in 0..120 {
        std::thread::sleep(Duration::from_millis(250));
        if fs::rename(&next, &dest).is_ok() {
            // Путь не меняется. Просим Проводник перечитать значок после замены EXE.
            #[cfg(windows)]
            {
                use std::os::windows::ffi::OsStrExt;
                use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_UPDATEITEM, SHCNF_PATHW};
                let path: Vec<u16> = dest.as_os_str().encode_wide().chain([0]).collect();
                // Буфер с завершающим нулём живёт до возврата из SHChangeNotify.
                unsafe {
                    SHChangeNotify(SHCNE_UPDATEITEM as i32, SHCNF_PATHW, path.as_ptr().cast(), std::ptr::null());
                }
            }
            if Command::new(&dest).spawn().is_err() {
                fs::rename(old, &dest).map_err(|_| WRITE)?;
                Command::new(dest).spawn().map_err(|_| WRITE)?;
            }
            return Ok(());
        }
    }
    let _ = fs::remove_file(next);
    Err(WRITE)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn package_selection() {
        let sample = || Release {
            tag_name: "v0.4.0".into(),
            body: Some("PIM".into()),
            draft: false,
            prerelease: false,
            assets: vec![
                Asset {
                    name: "pim.exe".into(),
                    size: 3,
                    digest: Some(format!("sha256:{}", "a".repeat(64))),
                },
                Asset {
                    name: "pim.exe.sig".into(),
                    size: 64,
                    digest: None,
                },
            ],
        };
        assert_eq!(select(sample(), "0.3.3").unwrap().unwrap().version, "0.4.0");
        let mut missing = sample();
        missing.assets.pop();
        assert!(select(missing, "0.3.3").is_err());
        let mut draft = sample();
        draft.draft = true;
        assert!(select(draft, "0.3.3").unwrap().is_none());
    }
    #[test]
    fn stable() {
        assert!(number("0.10.0") > number("0.9.9"));
        for v in ["0.4.0-beta", "0.4", "../0.4.0", "0.4.00"] {
            assert_eq!(number(v), None)
        }
        for flag in [true, false] {
            let r = Release {
                tag_name: if flag { "v1.0.0" } else { "v0.4.0" }.into(),
                body: None,
                draft: false,
                prerelease: flag,
                assets: vec![],
            };
            assert!(select(r, "0.4.0").unwrap().is_none())
        }
    }
    #[cfg(windows)]
    #[test]
    fn signature() {
        let sig = [
            179, 79, 232, 142, 152, 205, 202, 95, 52, 134, 126, 122, 55, 98, 35, 178, 201, 196, 44,
            126, 123, 78, 207, 240, 129, 83, 170, 32, 186, 19, 164, 143, 82, 97, 127, 201, 229,
            154, 30, 131, 165, 217, 236, 126, 70, 223, 195, 86, 158, 215, 211, 40, 124, 178, 39,
            14, 91, 146, 229, 198, 207, 130, 122, 102,
        ];
        assert!(signed("0.4.0", b"abc", &sig));
        assert!(!signed("0.4.0", b"abd", &sig));
        assert!(!signed("0.4.1", b"abc", &sig));
    }
}
