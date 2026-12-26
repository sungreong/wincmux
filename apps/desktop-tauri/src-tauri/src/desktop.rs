use crate::{
    assets, core,
    store::{self, text, Result},
    terminal::hidden_command,
    toast, workspace_viewer,
};
use image::{codecs::png::PngEncoder, ExtendedColorType, ImageEncoder};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{LoadIconW, SendMessageW, ICON_BIG, WM_SETICON},
    },
};

pub fn set_taskbar_icon(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    // Tauri embeds the application icon at resource ID 32512.
    const APP_ICON_RESOURCE_ID: usize = 32512;
    let hwnd = HWND(window.hwnd()?.0);
    unsafe {
        if let Ok(icon) = GetModuleHandleW(PCWSTR::null()).and_then(|module| {
            LoadIconW(
                Some(HINSTANCE(module.0)),
                PCWSTR(APP_ICON_RESOURCE_ID as *const u16),
            )
        }) {
            SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_BIG as usize)),
                Some(LPARAM(icon.0 as isize)),
            );
        }
    }
    Ok(())
}

pub struct Desktop {
    pub root: PathBuf,
    context: Mutex<Value>,
    assets: Mutex<()>,
}

impl Desktop {
    pub(crate) fn skill_library_root(&self) -> PathBuf {
        self.root.join("skill-library")
    }

    pub fn new(root: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            root,
            context: Mutex::default(),
            assets: Mutex::default(),
        })
    }

    pub fn action(&self, app: &AppHandle, action: &str, p: Value) -> Result<Value> {
        let ok = json!({"ok":true});
        match action {
            "workspace-tools" => Ok(json!({
                "vscode": vscode_program().is_some(),
                "git": hidden_command("git").arg("--version").output()
                    .is_ok_and(|out| out.status.success() && out.stdout.starts_with(b"git version "))
            })),
            "clipboard-read" => Ok(json!(app.clipboard().read_text().unwrap_or_default())),
            "clipboard-write" => {
                app.clipboard().write_text(store::string(&p, "text")?)?;
                Ok(ok)
            }
            "clipboard-read-image" => {
                let Ok(image) = app.clipboard().read_image() else {
                    return Ok(json!({"hasImage":false}));
                };
                let mut bytes = Vec::new();
                PngEncoder::new(&mut bytes).write_image(
                    image.rgba(),
                    image.width(),
                    image.height(),
                    ExtendedColorType::Rgba8,
                )?;
                let too_large = bytes.len() as u64 > assets::IMAGE_LIMIT;
                let data = if too_large {
                    String::new()
                } else {
                    assets::image_url(&bytes, "image/png")
                };
                Ok(
                    json!({"hasImage":true,"dataUrl":data,"width":image.width(),"height":image.height(),"size":bytes.len(),"tooLarge":too_large}),
                )
            }
            "git-clone" => crate::git_clone::clone_into(&p),
            "pick-folder" => {
                let Some(path) = app.dialog().file().blocking_pick_folder() else {
                    return Ok(Value::Null);
                };
                Ok(json!(path.into_path()?))
            }
            "set-unread-badge" => {
                let count = p["count"].as_u64().unwrap_or_default();
                if let Some(window) = app.get_webview_window("main") {
                    window.set_overlay_icon((count > 0).then(|| badge(count)))?;
                }
                Ok(ok)
            }
            "dismiss-notifications" => {
                toast::dismiss(app, &p);
                Ok(ok)
            }
            "update-active-context" => {
                let focused = p["app_focused"] == true;
                *self.context.lock().unwrap() = p;
                if focused {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.request_user_attention(None);
                    }
                }
                Ok(ok)
            }
            "perf-log" => {
                let dir = self.root.join("logs");
                fs::create_dir_all(&dir)?;
                let path = dir.join("perf.jsonl");
                if path
                    .metadata()
                    .is_ok_and(|meta| meta.len() > 8 * 1024 * 1024)
                {
                    let _ = fs::rename(&path, dir.join("perf.previous.jsonl"));
                }
                let line = serde_json::to_string(&p["payload"])? + "\n";
                fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(path)?
                    .write_all(line.as_bytes())?;
                Ok(ok)
            }
            _ => {
                let path = store::path(text(&p, "path")?)?;
                match action {
                    "viewer-download" => {
                        let source = workspace_viewer::file_path(&path, text(&p, "relativePath")?)?;
                        let name = source
                            .file_name()
                            .and_then(|value| value.to_str())
                            .ok_or("invalid file name")?;
                        let Some(destination) =
                            app.dialog().file().set_file_name(name).blocking_save_file()
                        else {
                            return Ok(json!({"cancelled":true}));
                        };
                        let destination = destination.into_path()?;
                        if source == destination
                            || destination.exists() && source == destination.canonicalize()?
                        {
                            return Err("source and destination are the same file".into());
                        }
                        let size = fs::copy(source, &destination)?;
                        Ok(json!({"path":destination,"size":size}))
                    }
                    "viewer-save-text" => crate::focus_edit::local(&path, &p),
                    "viewer-list" | "viewer-locate-path" | "viewer-search" | "viewer-preview"
                    | "viewer-copy" | "viewer-git-status" | "viewer-git-diff" | "viewer-probe" => {
                        workspace_viewer::action(action, &path, &p)
                    }
                    "open-in-explorer" => assets::reveal(&path),
                    "open-in-vscode" => open_vscode(&path),
                    "git-info" => Ok(core::git_info(&path)),
                    "scan-long-files" => Ok(assets::scan_long_files(
                        &path,
                        p["minLines"].as_u64().unwrap_or(1000).max(1) as usize,
                    )),
                    "agent-assets-scan" => assets::scan_agents(&path),
                    "agent-asset-read" | "agent-asset-write" | "agent-asset-create"
                    | "agent-asset-reveal" => {
                        let _guard = self.assets.lock().unwrap();
                        assets::agent_action(action, &path, &p)
                    }
                    "input-asset-pick-file" => {
                        let Some(file) = app
                            .dialog()
                            .file()
                            .add_filter("Images", &["png", "jpg", "jpeg", "webp", "gif"])
                            .blocking_pick_file()
                        else {
                            return Ok(Value::Null);
                        };
                        let _guard = self.assets.lock().unwrap();
                        assets::input_action(
                            "input-asset-import-file",
                            &path,
                            &json!({"filePath":file.into_path()?}),
                        )
                    }
                    "input-assets-list"
                    | "input-asset-create-text"
                    | "input-asset-create-image"
                    | "input-asset-import-file"
                    | "input-asset-read"
                    | "input-asset-rename"
                    | "input-asset-delete"
                    | "input-asset-reveal" => {
                        let _guard = self.assets.lock().unwrap();
                        assets::input_action(action, &path, &p)
                    }
                    _ => Err("unsupported desktop action".into()),
                }
            }
        }
    }
}

pub fn terminal_menu(window: &tauri::WebviewWindow, params: &Value) -> tauri::Result<()> {
    let selected = params["has_selection"] == true;
    let labels = if params["language"] == "ko" {
        ["복사", "붙여넣기", "선택 해제"]
    } else {
        ["Copy", "Paste", "Clear Selection"]
    };
    let item = |action: &str, title: &str, enabled| {
        let id = format!("terminal:{}:{action}", window.label());
        MenuItem::with_id(window, id, title, enabled, None::<&str>)
    };
    let copy = item("copy", labels[0], selected)?;
    let paste = item("paste", labels[1], true)?;
    let clear = item("clear-selection", labels[2], selected)?;
    let menu = Menu::with_items(window, &[&copy, &paste, &clear])?;
    window.popup_menu(&menu)
}

fn menu_target(id: &str) -> Option<(&str, &str)> {
    let (label, action) = id.strip_prefix("terminal:")?.rsplit_once(':')?;
    (!label.is_empty() && matches!(action, "copy" | "paste" | "clear-selection"))
        .then_some((label, action))
}

pub fn menu_event(app: &AppHandle, id: &str) {
    if let Some((label, action)) = menu_target(id) {
        let _ = app.emit_to(label, "wincmux-context-action", json!({"action":action}));
    }
}

#[test]
fn terminal_menu_routes_only_to_the_requesting_window() {
    assert_eq!(
        menu_target("terminal:desk-1:paste"),
        Some(("desk-1", "paste"))
    );
    assert_eq!(menu_target("terminal:main:copy"), Some(("main", "copy")));
    assert_eq!(menu_target("terminal::paste"), None);
    assert_eq!(menu_target("terminal:desk-1:unknown"), None);
    assert_eq!(menu_target("paste"), None);
}

pub(crate) fn vscode_program() -> Option<PathBuf> {
    let known = [
        ("LOCALAPPDATA", "Programs/Microsoft VS Code/Code.exe"),
        ("ProgramFiles", "Microsoft VS Code/Code.exe"),
        ("ProgramFiles(x86)", "Microsoft VS Code/Code.exe"),
    ];
    for (key, relative) in known {
        if let Some(base) = std::env::var_os(key) {
            let exe = PathBuf::from(base).join(relative);
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    // Custom installs can register the vscode: protocol outside the standard directories.
    use windows::{
        core::{w, PWSTR},
        Win32::UI::Shell::{AssocQueryStringW, ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE},
    };
    let mut buf = vec![0u16; 32768];
    let mut len = buf.len() as u32;
    let result = unsafe {
        AssocQueryStringW(
            ASSOCF_IS_PROTOCOL,
            ASSOCSTR_EXECUTABLE,
            w!("vscode"),
            PCWSTR::null(),
            Some(PWSTR(buf.as_mut_ptr())),
            &mut len,
        )
    };
    if result.is_ok() && len > 1 && len as usize <= buf.len() {
        let exe = PathBuf::from(String::from_utf16_lossy(&buf[..len as usize - 1]));
        if exe.is_file() && exe.file_name()?.eq_ignore_ascii_case("Code.exe") {
            return Some(exe);
        }
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| {
            let exe =
                if dir.file_name()?.eq_ignore_ascii_case("bin") && dir.join("code.cmd").is_file() {
                    dir.parent()?.join("Code.exe")
                } else {
                    dir.join("Code.exe")
                };
            exe.is_file().then_some(exe)
        })
}

pub(crate) fn open_vscode(path: &Path) -> Result<Value> {
    let exe = vscode_program().ok_or("Install VS Code and try again.")?;
    hidden_command(&exe.to_string_lossy()).arg(path).spawn()?;
    Ok(json!({"ok":true,"method":"code-cli"}))
}

fn badge(count: u64) -> Image<'static> {
    const DIGITS: [[u8; 5]; 10] = [
        [7, 5, 5, 5, 7],
        [2, 6, 2, 2, 7],
        [7, 1, 7, 4, 7],
        [7, 1, 7, 1, 7],
        [5, 5, 7, 1, 1],
        [7, 4, 7, 1, 7],
        [7, 4, 7, 5, 7],
        [7, 1, 1, 1, 1],
        [7, 5, 7, 5, 7],
        [7, 5, 7, 1, 7],
    ];
    let mut pixels = vec![0; 16 * 16 * 4];
    for y in 0_i32..16 {
        for x in 0_i32..16 {
            if (2 * x - 15).pow(2) + (2 * y - 15).pow(2) <= 230 {
                let index = ((y * 16 + x) * 4) as usize;
                pixels[index..index + 4].copy_from_slice(&[204, 55, 73, 255]);
            }
        }
    }
    let number = count.min(99).to_string();
    let start = (16 - (number.len() * 4 - 1)) / 2;
    for (digit, ch) in number.bytes().enumerate() {
        for (y, row) in DIGITS[(ch - b'0') as usize].iter().enumerate() {
            for x in 0..3 {
                if row & (4 >> x) != 0 {
                    let at = ((y + 5) * 16 + start + digit * 4 + x) * 4;
                    pixels[at..at + 4].copy_from_slice(&[255, 255, 255, 255]);
                }
            }
        }
    }
    Image::new_owned(pixels, 16, 16)
}
