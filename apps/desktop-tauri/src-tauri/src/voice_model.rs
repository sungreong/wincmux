use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{ipc::Response, AppHandle, Manager};
use tokio::sync::{Mutex, RwLock};

const TEMP_PREFIX: &str = ".download-";
const NOT_INSTALLED: &str = "Voice model is not installed or is damaged. Install it again.";

struct Asset {
    op: &'static str,
    file: &'static str,
    url: &'static str,
    sha256: &'static str,
    /// Exact size of the pinned file; also the download and read limit.
    size: usize,
}

static ASSETS: [Asset; 3] = [
    Asset {
        op: "wasm",
        file: "tinyasr.wasm",
        url: "https://raw.githubusercontent.com/dkaraush/tinyasr/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/web/tinyasr.wasm",
        sha256: "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7",
        size: 885_977,
    },
    Asset {
        op: "model",
        file: "ko.tzf.gz",
        url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/fd84d0d9d53869464859e521b7e783ddae89f056/models/ko.tzf.gz",
        sha256: "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0",
        size: 37_771_646,
    },
    Asset {
        op: "vad",
        file: "silero_vad.onnx.gz",
        url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/fd84d0d9d53869464859e521b7e783ddae89f056/models/silero_vad.onnx.gz",
        sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
        size: 1_936_861,
    },
];

/// Serializes install and delete for their whole duration, downloads included.
static CHANGES: Mutex<()> = Mutex::const_new(());
/// Held only while files are read or replaced, so status stays responsive during a download.
static FILES: RwLock<()> = RwLock::const_new(());

fn verified(asset: &Asset, data: &[u8]) -> bool {
    let hash: String = Sha256::digest(data)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    data.len() == asset.size && hash == asset.sha256
}

/// Returns `None` when the file is missing or does not match the pinned hash.
fn read(dir: &Path, asset: &Asset) -> io::Result<Option<Vec<u8>>> {
    let file = match fs::File::open(dir.join(asset.file)) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if file.metadata()?.len() != asset.size as u64 {
        return Ok(None);
    }
    let mut data = Vec::with_capacity(asset.size);
    file.take(asset.size as u64 + 1).read_to_end(&mut data)?;
    Ok(verified(asset, &data).then_some(data))
}

fn installed(dir: &Path, assets: &[Asset]) -> io::Result<bool> {
    for asset in assets {
        if read(dir, asset)?.is_none() {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Writes a verified download to a temporary file, then replaces the target atomically.
fn store(dir: &Path, asset: &Asset, data: &[u8]) -> io::Result<()> {
    if !verified(asset, data) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{} failed SHA-256 verification.", asset.file),
        ));
    }
    let mut temp = tempfile::Builder::new()
        .prefix(TEMP_PREFIX)
        .tempfile_in(dir)?;
    temp.write_all(data)?;
    temp.as_file().sync_all()?;
    temp.persist(dir.join(asset.file))
        .map_err(|error| error.error)?;
    Ok(())
}

/// Removes temporary files left behind by an interrupted process.
fn clean_temp(dir: &Path) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with(TEMP_PREFIX)
            && entry.file_type()?.is_file()
        {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

fn prepare(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    clean_temp(dir)
}

fn delete(dir: &Path, assets: &[Asset]) -> io::Result<()> {
    if !dir.try_exists()? {
        return Ok(());
    }
    clean_temp(dir)?;
    for asset in assets {
        match fs::remove_file(dir.join(asset.file)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    // Keep the folder if it holds anything this module did not create.
    let _ = fs::remove_dir(dir);
    Ok(())
}

fn append(data: &mut Vec<u8>, chunk: &[u8], limit: usize) -> Result<(), String> {
    if chunk.len() > limit.saturating_sub(data.len()) {
        return Err("Voice model download is larger than expected.".into());
    }
    data.extend_from_slice(chunk);
    Ok(())
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("WinCMux-Voice-Model")
        .https_only(true)
        // Hugging Face redirects to its CDN; the pinned hash covers the final content.
        .redirect(reqwest::redirect::Policy::limited(5))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(15 * 60))
        .build()
        .map_err(|error| format!("Voice model download failed: {error}"))
}

async fn download(client: &reqwest::Client, asset: &Asset) -> Result<Vec<u8>, String> {
    // Drop the URL: redirected CDN addresses contain signed query strings.
    let failed =
        |error: reqwest::Error| format!("{} download failed: {}", asset.file, error.without_url());
    let mut response = client
        .get(asset.url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(failed)?;
    if response
        .content_length()
        .is_some_and(|length| length > asset.size as u64)
    {
        return Err("Voice model download is larger than expected.".into());
    }
    let mut data = Vec::with_capacity(asset.size);
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        append(&mut data, &chunk, asset.size)?;
    }
    Ok(data)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("Voice model task failed: {error}"))?
        .map_err(|error| format!("Voice model file error: {error}"))
}

async fn load(dir: &Path, asset: &'static Asset) -> Result<Option<Vec<u8>>, String> {
    let _files = FILES.read().await;
    let dir = dir.to_path_buf();
    blocking(move || read(&dir, asset)).await
}

async fn install(dir: &Path) -> Result<(), String> {
    let _change = CHANGES.lock().await;
    let target = dir.to_path_buf();
    blocking(move || prepare(&target)).await?;
    let client = client()?;
    for asset in &ASSETS {
        // Files that already verify are kept, so a failed install resumes where it stopped.
        if load(dir, asset).await?.is_some() {
            continue;
        }
        let data = download(&client, asset).await?;
        let _files = FILES.write().await;
        let target = dir.to_path_buf();
        blocking(move || store(&target, asset, &data)).await?;
    }
    Ok(())
}

async fn status(dir: PathBuf) -> Result<Response, String> {
    let _files = FILES.read().await;
    let installed = blocking(move || installed(&dir, &ASSETS)).await?;
    Ok(status_response(installed))
}

fn status_response(installed: bool) -> Response {
    Response::new(serde_json::json!({ "installed": installed }).to_string())
}

/// `status`, `install` and `delete` return `{installed}`; `wasm`, `model` and `vad` return
/// the verified file as an ArrayBuffer, with gzip files left compressed.
#[tauri::command]
pub async fn voice_model(
    app: AppHandle,
    window: tauri::WebviewWindow,
    op: String,
) -> Result<Response, String> {
    if window.label() == crate::floating_input::LABEL
        && !matches!(op.as_str(), "model" | "vad" | "wasm")
    {
        return Err("Manage voice models in workspace settings.".into());
    }
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?
        .join("voice-model");
    match op.as_str() {
        "status" => status(dir).await,
        "install" => {
            install(&dir).await?;
            status(dir).await
        }
        "delete" => {
            let _change = CHANGES.lock().await;
            let _files = FILES.write().await;
            blocking(move || delete(&dir, &ASSETS)).await?;
            Ok(status_response(false))
        }
        _ => {
            let asset = ASSETS
                .iter()
                .find(|asset| asset.op == op)
                .ok_or("Unknown voice model operation.")?;
            let data = load(&dir, asset).await?.ok_or(NOT_INSTALLED)?;
            Ok(Response::new(data))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "downloads the pinned TinyASR assets into a temporary directory"]
    async fn live_install_and_delete() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("voice-model");
        install(&dir).await.unwrap();
        assert!(installed(&dir, &ASSETS).unwrap());
        for asset in &ASSETS {
            assert!(load(&dir, asset).await.unwrap().is_some());
        }
        delete(&dir, &ASSETS).unwrap();
        assert!(!dir.exists());
    }

    const ABC: Asset = Asset {
        op: "abc",
        file: "abc.bin",
        url: "https://example.com/abc.bin",
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        size: 3,
    };

    #[test]
    fn assets_are_pinned() {
        for asset in &ASSETS {
            assert!(asset.url.starts_with("https://"));
            assert!(asset.url.ends_with(asset.file));
            assert_eq!(asset.sha256.len(), 64);
            assert!(asset
                .sha256
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
            assert!(asset.size > 0);
        }
    }

    #[test]
    fn verified_files_round_trip_and_delete() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("voice-model");
        assert!(!installed(&dir, &[ABC]).unwrap());
        delete(&dir, &[ABC]).unwrap();
        prepare(&dir).unwrap();
        store(&dir, &ABC, b"abc").unwrap();
        assert!(installed(&dir, &[ABC]).unwrap());
        assert_eq!(read(&dir, &ABC).unwrap().unwrap(), b"abc");
        delete(&dir, &[ABC]).unwrap();
        assert!(!dir.exists());
    }

    #[test]
    fn bad_download_keeps_the_installed_file() {
        let dir = tempfile::tempdir().unwrap();
        store(dir.path(), &ABC, b"abc").unwrap();
        for bad in [&b"abd"[..], b"ab", b"abcd", b""] {
            assert!(store(dir.path(), &ABC, bad).is_err());
        }
        assert_eq!(read(dir.path(), &ABC).unwrap().unwrap(), b"abc");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn every_read_detects_damage_and_store_repairs_it() {
        let dir = tempfile::tempdir().unwrap();
        store(dir.path(), &ABC, b"abc").unwrap();
        for bad in [&b"abd"[..], b"ab", b"abcd"] {
            fs::write(dir.path().join(ABC.file), bad).unwrap();
            assert!(read(dir.path(), &ABC).unwrap().is_none());
            assert!(!installed(dir.path(), &[ABC]).unwrap());
        }
        store(dir.path(), &ABC, b"abc").unwrap();
        assert!(installed(dir.path(), &[ABC]).unwrap());
    }

    #[test]
    fn cleanup_removes_only_own_files() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(".download-old"), b"partial").unwrap();
        fs::write(dir.path().join("other.txt"), b"keep").unwrap();
        prepare(dir.path()).unwrap();
        assert!(!dir.path().join(".download-old").exists());
        delete(dir.path(), &[ABC]).unwrap();
        assert!(dir.path().join("other.txt").exists());
    }

    #[test]
    fn download_limit_is_enforced() {
        let mut data = Vec::new();
        append(&mut data, b"ab", 3).unwrap();
        append(&mut data, b"c", 3).unwrap();
        assert!(append(&mut data, b"d", 3).is_err());
        assert_eq!(data, b"abc");
    }
}
