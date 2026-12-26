use serde_json::{json, Value};
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tokio::sync::Mutex;

pub const LABEL: &str = "floating-input";
const HOSTS: [&str; 3] = ["main", "ssh-workspace", "docker-workspace"];
const EVENT: &str = "wincmux-input";

#[derive(Default)]
struct Route {
    owner: String,
    key: String,
    generation: u64,
    pinned: bool,
    latest: String,
    visible: bool,
}

#[derive(Default)]
pub struct Bridge {
    route: Mutex<Route>,
    opening: Mutex<()>,
    expanded: Mutex<Option<tauri::PhysicalSize<u32>>>,
}

fn notify(app: &AppHandle, label: &str, payload: Value) -> Result<(), String> {
    app.emit_to(label, &format!("{EVENT}-{label}"), payload)
        .map_err(|e| e.to_string())
}

impl Route {
    fn select(&mut self, app: &AppHandle, owner: &str, key: &str) {
        if self.owner != owner || self.key != key {
            self.generation += 1;
            self.owner = owner.to_owned();
            self.key = key.to_owned();
            self.pinned = false;
            let _ = notify(
                app,
                LABEL,
                json!({"type":"reset","generation":self.generation}),
            );
        }
    }
    fn refresh(&self, app: &AppHandle) {
        let windows = app.webview_windows();
        for host in HOSTS.into_iter().chain(
            windows
                .keys()
                .map(String::as_str)
                .filter(|id| crate::focus::independent(id)),
        ) {
            let _ = notify(
                app,
                host,
                json!({"type":"refresh","active":self.visible && self.owner==host,
                "pinned":self.pinned && self.owner==host, "key":if self.owner==host {&self.key} else {""},"generation":self.generation}),
            );
        }
    }
}

pub fn window_event(window: &tauri::Window, event: &WindowEvent) {
    let label = window.label();
    if label == LABEL {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = window.hide();
            let _ = notify(window.app_handle(), LABEL, json!({"type":"hidden"}));
        }
    } else if (HOSTS.contains(&label) || crate::focus::independent(label))
        && matches!(event, WindowEvent::Destroyed)
    {
        let app = window.app_handle().clone();
        let label = label.to_owned();
        tauri::async_runtime::spawn(async move {
            let bridge = app.state::<Bridge>();
            let mut route = bridge.route.lock().await;
            if route.owner == label {
                route.select(&app, "", "");
                route.refresh(&app);
            }
        });
    }
}

async fn show(app: &AppHandle, bridge: &Bridge, data: &Value) -> Result<(), String> {
    let _opening = bridge.opening.lock().await;
    let win = if let Some(win) = app.get_webview_window(LABEL) {
        win
    } else {
        let win =
            WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("floating-input.html".into()))
                .title("플로팅 입력창 · WinCMux")
                .visible(false)
                .focused(false)
                .background_color(tauri::window::Color(23, 26, 31, 255))
                .inner_size(540., 320.)
                .min_inner_size(320., 180.)
                .build()
                .map_err(|e| e.to_string())?;
        crate::desktop::set_taskbar_icon(&win).map_err(|e| e.to_string())?;
        if !crate::hidden_benchmark() {
            if let Ok([x, y, w, h]) = serde_json::from_value::<[i32; 4]>(data["bounds"].clone()) {
                for m in win.available_monitors().unwrap_or_default() {
                    let pos = m.position();
                    let size = m.size();
                    if x >= pos.x
                        && y >= pos.y
                        && x.saturating_add(180) < pos.x + size.width as i32
                        && y.saturating_add(64) < pos.y + size.height as i32
                    {
                        let _ = win.set_size(tauri::PhysicalSize::new(
                            w.clamp(320, 8192) as u32,
                            h.clamp(180, 8192) as u32,
                        ));
                        let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
                        break;
                    }
                }
            }
        }
        win
    };
    win.set_always_on_top(data["top"] != false)
        .map_err(|e| e.to_string())?;
    if !crate::hidden_benchmark() {
        win.unminimize().map_err(|e| e.to_string())?;
        win.show().map_err(|e| e.to_string())?;
        if data["focus"] != false {
            win.set_focus().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn input_bridge(
    window: WebviewWindow,
    bridge: State<'_, Bridge>,
    op: String,
    data: Value,
) -> Result<Value, String> {
    let app = window.app_handle();
    let label = window.label();
    let host = HOSTS.contains(&label) || crate::focus::independent(label);
    let floating = label == LABEL;
    if floating && op == "caption" {
        return crate::focus::set_caption(&window, data["text"].as_str().unwrap_or_default());
    }
    if !host && !floating {
        return Err("Invalid input window".into());
    }
    if host && op == "show" {
        show(app, &bridge, &data).await?;
    }
    if floating && op == "compact" {
        let mut expanded = bridge.expanded.lock().await;
        if data["value"] == true && expanded.is_none() {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize().map_err(|e| e.to_string())?;
            }
            let original = window.inner_size().map_err(|e| e.to_string())?;
            let height = if data["narrow"] == true { 70. } else { 46. };
            let scale = window.scale_factor().map_err(|e| e.to_string())?;
            window
                .set_min_size(Some(tauri::LogicalSize::new(320., height)))
                .map_err(|e| e.to_string())?;
            window
                .set_size(tauri::PhysicalSize::new(
                    original.width,
                    (height * scale).round() as u32,
                ))
                .map_err(|e| e.to_string())?;
            *expanded = Some(original);
        } else if data["value"] != true {
            if let Some(size) = expanded.take() {
                window
                    .set_min_size(Some(tauri::LogicalSize::new(320., 180.)))
                    .map_err(|e| e.to_string())?;
                window.set_size(size).map_err(|e| e.to_string())?;
            }
        }
        return Ok(Value::Bool(expanded.is_some()));
    }
    if floating
        && op == "bounds"
        && !crate::hidden_benchmark()
        && bridge.expanded.lock().await.is_none()
    {
        let pos = window.outer_position().map_err(|e| e.to_string())?;
        let size = window.inner_size().map_err(|e| e.to_string())?;
        if !window.is_minimized().unwrap_or(true) && !window.is_maximized().unwrap_or(true) {
            return Ok(json!([pos.x, pos.y, size.width, size.height]));
        }
    }
    if op == "top" {
        if let Some(win) = app.get_webview_window(LABEL) {
            win.set_always_on_top(data["value"] == true)
                .map_err(|e| e.to_string())?;
        }
        return Ok(Value::Null);
    }
    let mut route = bridge.route.lock().await;
    let key = data["key"].as_str().unwrap_or_default();
    match op.as_str() {
        "show" | "select" if host => {
            if op == "show" {
                route.visible = true;
            }
            route.latest = label.to_owned();
            if !route.pinned {
                route.select(app, label, key);
            }
            if route.visible {
                route.refresh(app);
                if op == "show" {
                    notify(app, LABEL, json!({"type":"show","focus":data["focus"]}))?;
                }
            }
        }
        "ready" if floating => {
            route.refresh(app);
        }
        "state"
            if host
                && route.visible
                && route.owner == label
                && data["generation"] == route.generation =>
        {
            if key != route.key {
                route.select(app, label, key);
                route.refresh(app);
            }
            notify(
                app,
                LABEL,
                json!({"type":"state","generation":route.generation,"owner":label,"pinned":route.pinned,"data":data}),
            )?;
        }
        "pin" if floating && data["generation"] == route.generation => {
            route.pinned = data["value"] == true && !route.key.is_empty();
            if !route.pinned && route.latest != route.owner {
                let latest = route.latest.clone();
                route.select(app, &latest, "");
            }
            route.refresh(app);
        }
        "action" if floating => {
            if !route.visible
                || key.is_empty()
                || route.key != key
                || data["generation"] != route.generation
                || app.get_webview_window(&route.owner).is_none()
            {
                return Err("Input target changed".into());
            }
            notify(app, &route.owner, json!({"type":"action","data":data}))?;
        }
        "receipt" if host => {
            notify(
                app,
                LABEL,
                json!({"type":"receipt","data":data,"owner":label}),
            )?;
        }
        "hide" | "exit" => {
            route.visible = false;
            route.pinned = false;
            route.generation += 1;
            route.refresh(app);
            if let Some(win) = app.get_webview_window(LABEL) {
                let _ = win.hide();
            }
            if floating && !route.owner.is_empty() {
                notify(
                    app,
                    &route.owner,
                    json!({"type":"return","mode":data["mode"]}),
                )?;
                if !crate::hidden_benchmark() {
                    if let Some(parent) = app.get_webview_window(&route.owner) {
                        let _ = parent.set_focus();
                    }
                }
            }
        }
        _ => {}
    }
    Ok(Value::Null)
}
