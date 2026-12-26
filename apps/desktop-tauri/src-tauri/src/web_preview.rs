use std::{
    collections::{hash_map::DefaultHasher, BTreeMap},
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::{
    webview::NewWindowResponse, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use wincmux_runtime::terminal::hidden_command;

pub const WINDOW_PREFIX: &str = "vite-preview-";
static OPENING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static ACTIVE: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

pub fn project_dir(file: &Path) -> Option<PathBuf> {
    if file.file_name()?.to_str()? != "index.html" {
        return None;
    }
    let directory = file.parent()?;
    let manifest = directory.join("package.json");
    if manifest.metadata().ok()?.len() > 1024 * 1024 {
        return None;
    }
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(manifest).ok()?).ok()?;
    ["dependencies", "devDependencies"]
        .iter()
        .any(|field| manifest[field]["vite"].is_string())
        .then(|| directory.to_path_buf())
}

fn preview_project(
    window: &tauri::WebviewWindow,
    root: &str,
    relative_path: &str,
) -> Result<(PathBuf, String), String> {
    if window.label() != "main" && !window.label().starts_with("desk-") {
        return Err("Web preview is available from the local workspace.".into());
    }
    let file = crate::workspace_viewer::file_path(Path::new(root), relative_path)
        .map_err(|e| e.to_string())?;
    let directory = project_dir(&file).ok_or("Select the index.html of a local Vite project.")?;
    let mut hash = DefaultHasher::new();
    directory.hash(&mut hash);
    Ok((directory, format!("{WINDOW_PREFIX}{:016x}", hash.finish())))
}

fn active_url(label: &str) -> Option<String> {
    ACTIVE.lock().ok()?.get(label).cloned()
}

#[tauri::command]
pub async fn vite_preview_status(
    window: tauri::WebviewWindow,
    root: String,
    relative_path: String,
) -> Result<Option<String>, String> {
    let (_, label) = preview_project(&window, &root, &relative_path)?;
    Ok(active_url(&label))
}

const START_VITE: &str = r#"
import { writeFileSync } from 'node:fs';
import { createServer } from 'vite';
const parent = Number(process.env.WINCMUX_PREVIEW_PARENT);
setInterval(() => {
    try { process.kill(parent, 0); }
    catch { process.exit(0); }
}, 3000).unref();
// Vite 6 maps port 0 to 5173. Allow the next loopback port for concurrent previews.
const server = await createServer({
    plugins: [{
        name: 'wincmux-local-preview',
        configResolved(config) {
            Object.assign(config.server, {
                host: '127.0.0.1', port: 0, strictPort: false, open: false,
                https: undefined, hmr: config.server.hmr === false ? false : {},
                ws: config.server.ws === false ? false : {}
            });
        }
    }],
    server: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
    clearScreen: false
});
await server.listen();
const address = server.httpServer?.address();
if (!address || address.address !== '127.0.0.1') throw new Error('Invalid preview listener');
writeFileSync(process.env.WINCMUX_PREVIEW_READY, String(address.port));
"#;

#[tauri::command]
pub async fn open_vite_preview(
    window: tauri::WebviewWindow,
    root: String,
    relative_path: String,
) -> Result<String, String> {
    let (directory, label) = preview_project(&window, &root, &relative_path)?;
    let app = window.app_handle();
    let _opening = OPENING.lock().await;
    let hidden = crate::hidden_benchmark();
    if let Some(preview) = app.get_webview_window(&label) {
        if !hidden {
            preview
                .unminimize()
                .and_then(|()| preview.set_focus())
                .map_err(|e| e.to_string())?;
        }
        return active_url(&label).ok_or_else(|| "The preview window is closing.".into());
    }

    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let ready = temp.path().join("port");
    let mut command = hidden_command("node");
    command
        .args(["--input-type=module", "--eval", START_VITE])
        .current_dir(&directory)
        .env("WINCMUX_PREVIEW_READY", &ready)
        .env("WINCMUX_PREVIEW_PARENT", std::process::id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = tokio::process::Command::from(command)
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Could not start Node.js. {e}"))?;
    let port = tokio::time::timeout(Duration::from_secs(25), async {
        loop {
            if child.try_wait().map_err(|e| e.to_string())?.is_some() {
                return Err(
                    "Vite did not start. Check the project dependencies and Vite configuration."
                        .to_string(),
                );
            }
            if let Ok(value) = std::fs::read_to_string(&ready) {
                if let Ok(port) = value.parse::<u16>() {
                    if port != 0 {
                        return Ok(port);
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .map_err(|_| "The Vite preview did not start within 25 seconds.")??;
    let url = tauri::Url::parse(&format!("http://127.0.0.1:{port}/")).map_err(|e| e.to_string())?;
    let origin = url.origin();
    let name = directory
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Vite");
    let address = url.to_string();
    let preview = WebviewWindowBuilder::new(app, label.clone(), WebviewUrl::External(url))
        .title(format!("WinCMux · {name} · {port}"))
        .visible(!hidden)
        .focused(!hidden)
        .inner_size(1100.0, 760.0)
        .incognito(true)
        .on_navigation(move |url| url.origin() == origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()
        .map_err(|e| e.to_string())?;
    let process = Mutex::new(Some(child));
    if let Ok(mut active) = ACTIVE.lock() {
        active.insert(label.clone(), address.clone());
    }
    let app = app.clone();
    preview.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            if let Ok(mut child) = process.lock() {
                child.take();
            }
            if let Ok(mut active) = ACTIVE.lock() {
                active.remove(&label);
            }
            let _ = app.emit_to("main", "wincmux-vite-preview-closed", ());
        }
    });
    Ok(address)
}
