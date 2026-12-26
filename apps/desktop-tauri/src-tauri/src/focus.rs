use crate::remote::Remote;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tokio::sync::oneshot;

const BOARD: &str = "focus-board";
const HOSTS: [&str; 3] = ["main", "ssh-workspace", "docker-workspace"];
type Response = Result<Value, String>;
type Pending = HashMap<String, (String, oneshot::Sender<Response>)>;
pub const PREFIX: &str = "focus-";

#[derive(Clone, serde::Serialize, serde::Deserialize, Debug)]
struct Pane {
    id: String,
    session: String,
    key: String,
    name: String,
    group: String,
    #[serde(default)]
    status: String,
}
#[derive(Clone, serde::Serialize, Debug)]
struct Entry {
    host: String,
    key: String,
    connection: String,
    container: String,
    title: String,
    path: String,
    group: String,
    panes: Vec<Pane>,
    ready: bool,
    serial: u64,
    generation: u64,
}
#[derive(Default)]
struct Book {
    entries: BTreeMap<String, Entry>,
    revision: u64,
    serial: u64,
}
#[derive(Default)]
pub struct Registry {
    book: Mutex<Book>,
    pending: Mutex<Pending>,
    intent: Mutex<Option<Value>>,
}
fn signal(app: &AppHandle, label: &str, value: Value) -> Result<(), String> {
    app.emit_to(label, &format!("workspace-{label}"), value)
        .map_err(|e| e.to_string())
}
fn front(app: &AppHandle, label: &str) -> Result<(), String> {
    let w = app.get_webview_window(label).ok_or("Window unavailable")?;
    if !crate::hidden_benchmark() {
        w.unminimize()
            .and_then(|_| w.show())
            .and_then(|_| w.set_focus())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
impl Book {
    fn reserve(&mut self, host: &str, data: &Value) -> Result<String, String> {
        let key = data["key"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("Workspace not found.")?;
        let panes: Vec<Pane> =
            serde_json::from_value(data["panes"].clone()).map_err(|e| e.to_string())?;
        for (i, p) in panes.iter().enumerate() {
            if p.key != key
                || p.id.is_empty()
                || p.session.is_empty()
                || panes[..i]
                    .iter()
                    .chain(
                        self.entries
                            .values()
                            .filter(|e| e.host == host)
                            .flat_map(|e| &e.panes),
                    )
                    .any(|other| other.id == p.id || other.session == p.session)
            {
                return Err("This terminal is already in another window.".into());
            }
        }
        self.serial += 1;
        let prefix = if data["independent"] == true {
            if host == "main" {
                "desk-"
            } else {
                "remote-desk-"
            }
        } else {
            PREFIX
        };
        let label = format!("{prefix}{}", uuid::Uuid::new_v4());
        let field = |k: &str| data[k].as_str().unwrap_or_default().to_string();
        self.entries.insert(
            label.clone(),
            Entry {
                host: host.into(),
                key: key.into(),
                connection: field("connection"),
                container: field("container"),
                title: field("title"),
                path: field("path"),
                group: field("group"),
                panes,
                ready: false,
                serial: self.serial,
                generation: 1,
            },
        );
        Ok(label)
    }
    fn view(&self, label: &str) -> Value {
        let host = HOSTS.contains(&label) || independent(label);
        let mut all = Vec::new();
        for (id, entry) in &self.entries {
            if !entry.ready && id != label {
                continue;
            }
            let mut item = if label == entry.host
                || id == label
                || self.entries.get(label).is_some_and(|e| {
                    independent(label) && e.host == entry.host && e.key == entry.key
                }) {
                serde_json::to_value(entry).expect("serializable focus window")
            } else {
                json!({
                    "host": entry.host, "title": entry.title,
                    "serial": entry.serial, "group": entry.group,
                })
            };
            if !host
                && !independent(id)
                && label != id
                && self
                    .entries
                    .get(label)
                    .is_some_and(|current| current.host == entry.host && current.key == entry.key)
            {
                item["compatible"] = json!(true);
            }
            if let Some(current) = self.entries.get(label).filter(|e| e.host == entry.host) {
                item["sameConnection"] =
                    json!(!current.connection.is_empty() && current.connection == entry.connection);
                item["sameContainer"] =
                    json!(!current.container.is_empty() && current.container == entry.container);
            }
            item["independent"] = json!(independent(id));
            item["label"] = json!(id);
            item["count"] = json!(entry.panes.len());
            if label == BOARD {
                item["key"] = json!(entry.key);
                item["generation"] = json!(entry.generation);
                item["tasks"] = Value::Array(
                    entry
                        .panes
                        .iter()
                        .map(|pane| {
                            json!({
                                "name":pane.name, "status":pane.status,"id":pane.id
                            })
                        })
                        .collect(),
                );
            }
            all.push(item);
        }
        all.sort_by_key(|i| i["serial"].as_u64());
        json!({"type":"catalog","revision":self.revision,"label":label,"windows":all})
    }
    fn transfer(&mut self, from: &str, to: &str, generation: u64) -> Result<(), String> {
        let source = self.entries.get(from).ok_or("Window unavailable")?;
        let dest = self.entries.get(to).ok_or("Window unavailable")?;
        if independent(from)
            || independent(to)
            || !source.ready
            || !dest.ready
            || from == to
            || source.host != dest.host
            || source.key != dest.key
            || source.generation != generation
        {
            return Err("Workspace changed".into());
        }
        let old = self.entries.remove(from).unwrap();
        let dest = self.entries.get_mut(to).unwrap();
        if !old.panes.is_empty() {
            dest.panes.extend(old.panes);
            dest.generation += 1;
        }
        Ok(())
    }
}
pub(crate) fn independent(id: &str) -> bool {
    id.starts_with("desk-") || id.starts_with("remote-desk-")
}

impl Registry {
    pub fn workspace_key(&self, label: &str) -> Result<String, String> {
        self.book
            .lock()
            .unwrap()
            .entries
            .get(label)
            .map(|e| e.key.clone())
            .ok_or_else(|| "Window unavailable".into())
    }
    fn publish(&self, app: &AppHandle) {
        let messages = {
            let mut b = self.book.lock().unwrap();
            b.revision += 1;
            HOSTS
                .iter()
                .copied()
                .chain(std::iter::once(BOARD))
                .chain(b.entries.keys().map(String::as_str))
                .map(|id| (id.to_owned(), b.view(id)))
                .collect::<Vec<_>>()
        };
        for (id, msg) in messages {
            let _ = signal(app, &id, msg);
        }
    }
    fn release(&self, app: &AppHandle, label: &str) {
        let entry = self.book.lock().unwrap().entries.remove(label);
        if let Some(entry) = entry {
            self.after_release(app, entry);
        }
    }
    fn after_release(&self, app: &AppHandle, entry: Entry) {
        self.publish(app);
        let (last, last_host) = {
            let b = self.book.lock().unwrap();
            (
                b.entries.is_empty(),
                !b.entries.values().any(|e| e.host == entry.host),
            )
        };
        if last_host
            && app
                .get_webview_window(&entry.host)
                .is_some_and(|w| !w.is_visible().unwrap_or(true))
        {
            let _ = front(app, &entry.host);
        }
        if last
            && app
                .get_webview_window("main")
                .is_some_and(|w| !w.is_visible().unwrap_or(true))
        {
            let _ = front(app, "main");
        }
    }
    async fn ask(&self, app: &AppHandle, host: &str, mut msg: Value) -> Response {
        let token = uuid::Uuid::new_v4().to_string();
        let (send, recv) = oneshot::channel();
        msg["token"] = json!(token);
        self.pending
            .lock()
            .unwrap()
            .insert(token.clone(), (host.into(), send));
        let timeout = if msg["type"] == "batch"
            || msg["action"] == "restoreLayout"
            || (msg["action"] == "create" && msg["profile"].is_string())
        {
            Duration::from_secs(120)
        } else {
            Duration::from_secs(15)
        };
        let result = match signal(app, host, msg) {
            Ok(()) => tokio::time::timeout(timeout, recv)
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_else(|| Err("Workspace did not respond".into())),
            Err(e) => Err(e),
        };
        self.pending.lock().unwrap().remove(&token);
        result
    }
}
pub fn on_event(w: &tauri::Window, event: &WindowEvent) -> bool {
    let app = w.app_handle();
    let id = w.label();
    let state = app.state::<Registry>();
    if id == BOARD {
        return true;
    }
    if id.starts_with(PREFIX) || independent(id) {
        match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = signal(app, id, json!({"type":"close"}));
            }
            WindowEvent::Destroyed => {
                if independent(id) {
                    cleanup_window(app, id);
                }
                state.release(app, id)
            }
            _ => {}
        }
        return true;
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        let active = state
            .book
            .lock()
            .unwrap()
            .entries
            .values()
            .any(|e| id == "main" || e.host == id);
        if active {
            api.prevent_close();
            let _ = w.hide();
            return true;
        }
    }
    false
}
pub fn session_event(app: &AppHandle, event: &Value) {
    let Some(sid) = event["params"]["session_id"].as_str() else {
        return;
    };
    let Some(r) = app.try_state::<Registry>() else {
        return;
    };
    let target = {
        let b = r.book.lock().unwrap();
        b.entries.iter().find_map(|(k, e)| {
            (e.host == "main" && e.panes.iter().any(|p| p.session == sid)).then(|| k.clone())
        })
    };
    if let Some(id) = target {
        let _ = signal(
            app,
            &id,
            json!({"type":"local","session":sid,"method":event["method"]}),
        );
    }
}
fn destroy(app: &AppHandle, id: &str) {
    if let Some(w) = app.get_webview_window(id) {
        let _ = w.destroy();
    }
}
fn cleanup_window(app: &AppHandle, id: &str) {
    if id.starts_with("remote-desk-") {
        app.state::<crate::ssh_window::WorkspaceWindows>()
            .remove_child(app, id);
    } else if let Ok(key) = app.state::<Registry>().workspace_key(id) {
        let core = app.state::<Arc<Remote>>().inner().clone();
        let label = id.to_string();
        tauri::async_runtime::spawn(async move {
            let _ = core
                .rpc(
                    "layout.window_finish",
                    json!({"workspace_id":key,"window_layout":label}),
                )
                .await;
        });
    }
}

async fn launch(app: &AppHandle, host: &str, data: Value) -> Response {
    let registry = app.state::<Registry>();
    if host == "main"
        && data["independent"] == true
        && data["key"]
            .as_str()
            .and_then(|s| uuid::Uuid::parse_str(s).ok())
            .is_none()
    {
        return Err("Invalid workspace".into());
    }
    let id = registry.book.lock().unwrap().reserve(host, &data)?;
    let title = data["title"].as_str().unwrap_or("WinCMux");
    let url = if id.starts_with("desk-") {
        let key = data["key"]
            .as_str()
            .and_then(|s| uuid::Uuid::parse_str(s).ok())
            .ok_or("Invalid workspace")?;
        format!("index.html?workspaceWindow={key}")
    } else if id.starts_with("remote-desk-") {
        let windows = app.state::<crate::ssh_window::WorkspaceWindows>();
        if let Err(e) = windows.child(host, &id, &data).await {
            registry.release(app, &id);
            return Err(e);
        }
        format!(
            "ssh-workspace.html?mode={}&independent=1",
            if host == "docker-workspace" {
                "docker"
            } else {
                "ssh"
            }
        )
    } else {
        "focus.html".to_owned()
    };
    let serial = registry.book.lock().unwrap().entries[&id].serial;
    let role = if independent(&id) {
        "워크스페이스 창"
    } else {
        "터미널 창"
    };
    let win = WebviewWindowBuilder::new(app, &id, WebviewUrl::App(url.into()))
        .title(format!("{role} #{serial} · {title} · WinCMux"))
        .visible(false)
        .focused(false)
        .inner_size(
            if independent(&id) { 1340. } else { 960. },
            if independent(&id) { 830. } else { 660. },
        )
        .min_inner_size(400., 280.)
        .background_color(tauri::window::Color(20, 24, 31, 255))
        .build();
    match win {
        Err(e) => {
            if independent(&id) {
                cleanup_window(app, &id);
            }
            registry.release(app, &id);
            Err(e.to_string())
        }
        Ok(w) => {
            let _ = crate::desktop::set_taskbar_icon(&w);
            if let Some(bounds) = data.get("bounds") {
                position(&w, bounds);
            }
            let app = app.clone();
            let label = id.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let reg = app.state::<Registry>();
                let stale = reg
                    .book
                    .lock()
                    .unwrap()
                    .entries
                    .get(&label)
                    .is_some_and(|e| !e.ready);
                if stale {
                    if independent(&label) {
                        cleanup_window(&app, &label);
                    }
                    reg.release(&app, &label);
                    destroy(&app, &label);
                }
            });
            Ok(json!(id))
        }
    }
}

fn position(w: &WebviewWindow, bounds: &Value) {
    if crate::hidden_benchmark() {
        return;
    }
    let Ok([x, y, width, height]) = serde_json::from_value::<[i32; 4]>(bounds.clone()) else {
        return;
    };
    let Ok(monitors) = w.available_monitors() else {
        return;
    };
    let area = monitors.iter().map(|m| m.work_area()).find(|a| {
        x >= a.position.x
            && y >= a.position.y
            && x.saturating_add(120) < a.position.x.saturating_add_unsigned(a.size.width)
            && y.saturating_add(48) < a.position.y.saturating_add_unsigned(a.size.height)
    });
    if let Some(a) = area {
        let width = (width.clamp(400, 8192) as u32).min(a.size.width);
        let height = (height.clamp(280, 8192) as u32).min(a.size.height);
        let _ = w.unmaximize();
        let _ = w.set_size(tauri::PhysicalSize::new(width, height));
        let _ = w.set_position(tauri::PhysicalPosition::new(
            x.min(a.position.x.saturating_add_unsigned(a.size.width - width)),
            y.min(a.position.y.saturating_add_unsigned(a.size.height - height)),
        ));
    }
}

#[path = "focus_mcp.rs"]
pub mod mcp;

async fn batch(app: &AppHandle, state: &Registry, data: &Value) -> Response {
    let field = |k: &str| data[k].as_str().unwrap_or_default();
    let target = field("label");
    let action = field("action");
    if !matches!(action, "return" | "background" | "terminate" | "move") {
        return Err("Unsupported terminal action".into());
    }
    let generation = data["generation"].as_u64().ok_or("Workspace changed")?;
    let sessions = {
        let b = state.book.lock().unwrap();
        let e = b.entries.get(target).ok_or("Window unavailable")?;
        if !e.ready
            || e.generation != generation
            || json!(e.panes.iter().map(|p| &p.id).collect::<Vec<_>>()) != data["ids"]
        {
            return Err("Workspace changed".into());
        }
        json!(e.panes.iter().map(|p| &p.session).collect::<Vec<_>>())
    };
    if independent(target) {
        if target.starts_with("remote-desk-") && action != "terminate" {
            return Err("Close remote terminals explicitly".into());
        }
        if action == "move" {
            return Err("Select return or close instead".into());
        }
        state
            .ask(
                app,
                target,
                json!({
                    "type":"request", "action":"finishWorkspace", "mode":action,
                    "ids":data["ids"], "sessions":sessions
                }),
            )
            .await?;
        state.release(app, target);
        destroy(app, target);
        return Ok(Value::Null);
    }
    state
        .ask(
            app,
            target,
            json!({"type":"batch","action":action,"ids":data["ids"],"generation":generation}),
        )
        .await?;
    if action == "move" {
        state
            .book
            .lock()
            .unwrap()
            .transfer(target, field("destination"), generation)?;
        state.publish(app);
    } else {
        let removed = {
            let mut b = state.book.lock().unwrap();
            if !b
                .entries
                .get(target)
                .is_some_and(|e| e.panes.is_empty() && e.generation == generation)
            {
                return Err("Workspace changed".into());
            }
            b.entries.remove(target)
        };
        if let Some(e) = removed {
            state.after_release(app, e);
        }
    }
    destroy(app, target);
    Ok(Value::Null)
}

pub(crate) fn set_caption(window: &WebviewWindow, text: &str) -> Response {
    let label: String = text.chars().filter(|c| !c.is_control()).take(180).collect();
    let title = format!("{} · WinCMux", label.trim());
    window.set_title(&title).map_err(|e| e.to_string())?;
    Ok(json!(window.title().map_err(|e| e.to_string())?))
}

#[tauri::command]
pub async fn workspace_focus(
    window: WebviewWindow,
    state: State<'_, Registry>,
    op: String,
    data: Value,
) -> Response {
    let app = window.app_handle();
    let id = window.label();
    let host = HOSTS.contains(&id);
    if !host && !independent(id) && !id.starts_with(PREFIX) {
        return Err("Invalid workspace window".into());
    }
    let field = |k: &str| data[k].as_str().unwrap_or_default();
    let target = field("label");
    match op.as_str() {
        "caption" if id != "main" => return set_caption(&window, field("text")),
        "list" => return Ok(state.book.lock().unwrap().view(id)),
        "desktop" if host || independent(id) => {
            let owner = if host {
                id.to_string()
            } else {
                let book = state.book.lock().unwrap();
                let entry = book.entries.get(id).ok_or("Window unavailable")?;
                if data["key"] != entry.key {
                    return Err("Workspace changed".into());
                }
                entry.host.clone()
            };
            let mut args = data;
            args["parent_window"] = json!(id);
            args["independent"] = json!(true);
            args["panes"] = json!([]);
            return launch(app, &owner, args).await;
        }
        "deskState" if independent(id) => {
            let panes: Vec<Pane> =
                serde_json::from_value(data["panes"].clone()).map_err(|e| e.to_string())?;
            let first = {
                let mut book = state.book.lock().unwrap();
                let item = book.entries.get_mut(id).ok_or("Window unavailable")?;
                if panes.iter().any(|p| p.key != item.key) {
                    return Err("Workspace changed".into());
                }
                let first = !item.ready;
                if !first
                    && !item
                        .panes
                        .iter()
                        .map(|p| (&p.id, &p.session))
                        .eq(panes.iter().map(|p| (&p.id, &p.session)))
                {
                    item.generation += 1;
                }
                item.panes = panes;
                item.ready = true;
                first
            };
            state.publish(app);
            if first {
                front(app, id)?;
            }
            return Ok(Value::Null);
        }
        "intent" if id == BOARD => {
            return Ok(state.intent.lock().unwrap().take().unwrap_or(Value::Null));
        }
        "layout" if id == BOARD => {
            if !HOSTS.contains(&target)
                || app.get_webview_window(target).is_none()
                || !matches!(field("action"), "saveLayout" | "restoreLayout")
            {
                return Err("Window unavailable".into());
            }
            return state
                .ask(
                    app,
                    target,
                    json!({"type":"request","action":field("action")}),
                )
                .await;
        }
        "batch" if id == BOARD => return batch(app, &state, &data).await,
        "board" => {
            *state.intent.lock().unwrap() =
                (data.get("labels").is_some() || data["restore"] == true).then(|| data.clone());
            if app.get_webview_window(BOARD).is_none() {
                let w = WebviewWindowBuilder::new(
                    app,
                    BOARD,
                    WebviewUrl::App("focus-board.html".into()),
                )
                .title("창 관리 · WinCMux")
                .visible(false)
                .focused(false)
                .inner_size(460., 550.)
                .min_inner_size(330., 240.)
                .build()
                .map_err(|e| e.to_string())?;
                let _ = crate::desktop::set_taskbar_icon(&w);
            }
            front(app, BOARD)?;
            let _ = signal(app, BOARD, json!({"type":"intent"}));
            return Ok(Value::Null);
        }
        "bounds" | "position" if host => {
            if !state
                .book
                .lock()
                .unwrap()
                .entries
                .get(target)
                .is_some_and(|e| e.host == id && e.ready)
            {
                return Err("Window unavailable".into());
            }
            let w = app.get_webview_window(target).ok_or("Window unavailable")?;
            if op == "position" {
                position(&w, &data["bounds"]);
                return Ok(Value::Null);
            }
            let pos = w.outer_position().map_err(|e| e.to_string())?;
            let size = w.inner_size().map_err(|e| e.to_string())?;
            return Ok(json!([pos.x, pos.y, size.width, size.height]));
        }
        "activity" if host => {
            let mut changed = false;
            {
                let mut b = state.book.lock().unwrap();
                for entry in b.entries.values_mut().filter(|e| e.host == id) {
                    for pane in &mut entry.panes {
                        if pane.session == field("session") && field("status") != pane.status {
                            pane.status = field("status").into();
                            changed = true;
                        }
                    }
                }
            }
            if changed {
                let board = state.book.lock().unwrap().view(BOARD);
                let _ = signal(app, BOARD, board);
            }
            return Ok(Value::Null);
        }
        "show" => {
            let available = {
                let book = state.book.lock().unwrap();
                target == "main"
                    || (host && target == id)
                    || book.entries.get(target).is_some_and(|entry| entry.ready)
                    || book
                        .entries
                        .get(id)
                        .is_some_and(|entry| entry.host == target)
            };
            if !available {
                return Err("Window unavailable".into());
            }
            front(app, target)?;
            if (host || id == BOARD) && !field("id").is_empty() {
                signal(app, target, json!({"type":"select","id":data["id"]}))?;
            }
            return Ok(Value::Null);
        }
        "open" if host && data["independent"] != true => return launch(app, id, data).await,
        _ if independent(id) && !matches!(op.as_str(), "reply" | "arrange") => {
            return Err("Unsupported workspace window action".into())
        }
        "reply" => {
            let mut waiting = state.pending.lock().unwrap();
            if waiting
                .get(field("token"))
                .is_some_and(|(owner, _)| owner == id)
            {
                let (_, send) = waiting.remove(field("token")).unwrap();
                let _ = send.send(if let Some(error) = data["error"].as_str() {
                    Err(error.to_string())
                } else {
                    Ok(data["result"].clone())
                });
            }
            return Ok(Value::Null);
        }
        "output" | "ended" if host => {
            let dest = {
                let b = state.book.lock().unwrap();
                b.entries.iter().find_map(|(label, e)| {
                    (e.host == id && e.panes.iter().any(|p| p.id == field("id")))
                        .then(|| label.clone())
                })
            };
            if let Some(label) = dest {
                signal(app, &label, json!({"type":op,"data":data}))?
            }
            return Ok(Value::Null);
        }
        "arrange" => {
            let labels = {
                let b = state.book.lock().unwrap();
                let mut list = b
                    .entries
                    .iter()
                    .filter(|(_, e)| e.ready)
                    .map(|(k, e)| (e.serial, k.clone()))
                    .collect::<Vec<_>>();
                list.sort();
                list
            };
            if labels.is_empty() || crate::hidden_benchmark() {
                return Ok(Value::Null);
            }
            let monitor = window
                .current_monitor()
                .map_err(|e| e.to_string())?
                .ok_or("No monitor")?;
            let area = monitor.work_area();
            let cols = (labels.len() as f64).sqrt().ceil() as u32;
            let rows = (labels.len() as u32).div_ceil(cols);
            let width = area.size.width / cols;
            let height = area.size.height / rows;
            for (i, (_, label)) in labels.into_iter().enumerate() {
                if let Some(w) = app.get_webview_window(&label) {
                    let _ = w.unmaximize();
                    let _ = w.unminimize();
                    w.set_size(tauri::PhysicalSize::new(width, height))
                        .map_err(|e| e.to_string())?;
                    w.set_position(tauri::PhysicalPosition::new(
                        area.position.x + ((i as u32 % cols) * width) as i32,
                        area.position.y + ((i as u32 / cols) * height) as i32,
                    ))
                    .map_err(|e| e.to_string())?;
                }
            }
            return Ok(Value::Null);
        }
        _ => {}
    }
    let entry = state
        .book
        .lock()
        .unwrap()
        .entries
        .get(id)
        .cloned()
        .ok_or("Window unavailable")?;
    let generation = data["generation"].as_u64().unwrap_or_default();
    if entry.generation != generation {
        return Err("Workspace changed".into());
    }
    match op.as_str() {
        "abort" if !entry.ready => {
            state.release(app, id);
            destroy(app, id);
            return Ok(Value::Null);
        }
        "ready" => {
            if !entry.ready {
                state
                    .ask(
                        app,
                        &entry.host,
                        json!({"type":"request","label":id,"action":"acquire","panes":entry.panes}),
                    )
                    .await?;
                state
                    .book
                    .lock()
                    .unwrap()
                    .entries
                    .get_mut(id)
                    .ok_or("Window unavailable")?
                    .ready = true;
                state.publish(app);
            }
            front(app, id)?;
            return Ok(Value::Null);
        }
        "transfer" if entry.ready => {
            state
                .book
                .lock()
                .unwrap()
                .transfer(id, target, generation)?;
            state.publish(app);
            let _ = front(app, target);
            destroy(app, id);
            return Ok(Value::Null);
        }
        "finish" if entry.ready && entry.panes.is_empty() => {
            state.release(app, id);
            destroy(app, id);
            return Ok(Value::Null);
        }
        "launcherTool" if entry.ready => {
            return state
                .ask(
                    app,
                    &entry.host,
                    json!({
                        "type":"request","label":id,"action":"launcherTool","key":entry.key,
                        "tool":data["tool"].as_str(),"tab":data["tab"].as_str()
                    }),
                )
                .await;
        }
        "launchers" if entry.ready => {
            return state
                .ask(
                    app,
                    &entry.host,
                    json!({
                        "type":"request","label":id,"action":"launchers","key":entry.key
                    }),
                )
                .await;
        }
        "create" if entry.ready => {
            if data["separate"] == true {
                let args = json!({"key":entry.key,"connection":entry.connection,"container":entry.container,"title":entry.title,"path":entry.path,"group":entry.group,"panes":[]});
                return launch(app, &entry.host, args).await;
            }
            let value=state.ask(app,&entry.host,json!({
                "type":"request","label":id,"action":"create","key":entry.key,"group":entry.group,
                "profile":data["profile"].as_str(),"account":data["account"],
                "command":data["command"].as_str()
            })).await?;
            if value.is_null() {
                return Ok(Value::Null);
            }
            let pane: Pane = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
            {
                let mut b = state.book.lock().unwrap();
                if pane.key != entry.key
                    || pane.session.is_empty()
                    || b.entries.values().any(|e| {
                        e.host == entry.host
                            && e.panes
                                .iter()
                                .any(|p| p.id == pane.id || p.session == pane.session)
                    })
                {
                    return Err("Workspace changed".into());
                }
                b.entries
                    .get_mut(id)
                    .ok_or("Window unavailable")?
                    .panes
                    .push(pane);
            }
            state.publish(app);
            return Ok(value);
        }
        _ => {}
    }
    let p = entry
        .panes
        .iter()
        .find(|p| p.id == field("id"))
        .ok_or("Terminal unavailable")?;
    let action = field("action");
    if op != "pane" || (!entry.ready && !matches!(action, "snapshot" | "draft" | "tail")) {
        return Err("Invalid window action".into());
    }
    let payload = &data["payload"];
    if entry.host == "main" {
        let sid = &p.session;
        let req = match action {
            "snapshot" => Some(("session.snapshot", json!({"session_id":sid}))),
            "tail" => Some((
                "session.tail",
                json!({"session_id":sid,"after_offset":payload["offset"],"max_bytes":49152}),
            )),
            "input" => Some((
                "session.write",
                json!({"session_id":sid,"data":payload["data"]}),
            )),
            "resize" => Some((
                "session.resize",
                json!({"session_id":sid,"cols":payload["cols"],"rows":payload["rows"]}),
            )),
            _ => None,
        };
        if let Some((method, args)) = req {
            return app.state::<Arc<Remote>>().rpc(method, args).await;
        }
    }
    if !matches!(
        action,
        "snapshot"
            | "input"
            | "resize"
            | "draft"
            | "files"
            | "history"
            | "changes"
            | "diffTask"
            | "openComparison"
            | "saveDraft"
            | "submit"
            | "return"
            | "background"
            | "terminate"
    ) {
        return Err("Unsupported terminal action".into());
    }
    let result = state
        .ask(
            app,
            &entry.host,
            json!({"type":"request","label":id,"action":action,"pane":p,"payload":payload}),
        )
        .await?;
    if matches!(action, "return" | "background" | "terminate") {
        if let Some(e) = state.book.lock().unwrap().entries.get_mut(id) {
            e.panes.retain(|item| item.id != p.id);
        }
        state.publish(app);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn data(key: &str, sid: &str) -> Value {
        json!({"key":key,"panes":[{"key":key,"session":sid,"id":sid,"name":"shell","group":"g"}]})
    }
    #[test]
    fn exclusive_across_windows_and_scoped_transfer() {
        let mut b = Book::default();
        let a = b.reserve("main", &data("a", "1")).unwrap();
        assert!(b.reserve("main", &data("a", "1")).is_err());
        let other = b.reserve("main", &data("b", "2")).unwrap();
        let next = b.reserve("main", &data("a", "3")).unwrap();
        for w in b.entries.values_mut() {
            w.ready = true;
        }
        assert!(b.transfer(&a, &other, 1).is_err());
        assert!(b.transfer(&a, &next, 0).is_err());
        b.transfer(&a, &next, 1).unwrap();
        assert_eq!(b.entries[&next].panes.len(), 2);
        assert_eq!(b.entries[&next].generation, 2);
        assert!(!b.entries.contains_key(&a));
        assert!(b.view(&other)["windows"][1]["panes"].is_null());
    }
    #[test]
    fn reject_mixed_workspace() {
        let mut b = Book::default();
        let mut args = data("a", "abc");
        args["key"] = json!("b");
        assert!(b.reserve("main", &args).is_err());
        assert!(b.entries.is_empty());
    }
}
