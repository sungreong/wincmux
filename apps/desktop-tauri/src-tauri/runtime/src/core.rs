use crate::{
    detector::{missing_conversation, Conversation, Notice, Resume},
    followups, hook_config,
    input_history::{self, SubmissionAcks},
    reminders::{self, LimitDetector},
    screen::PromptAgent,
    store::{self, id, text, Result, NOW},
    task_history,
    terminal::{hidden_command, History, Spawned, Terminal},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::Path,
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

type Sink = Arc<dyn Fn(Value) -> bool + Send + Sync>;
type HistoryHandle = Arc<Mutex<History>>;

#[derive(Default, Deserialize, serde::Serialize, Clone)]
pub struct Filter {
    workspace_id: Option<String>,
    session_id: Option<String>,
    topics: Option<Vec<String>>,
}

impl Filter {
    fn accepts(&self, method: &str, params: &Value) -> bool {
        let topic = if method.starts_with("notify.") {
            "notify"
        } else {
            "session"
        };
        self.workspace_id
            .as_deref()
            .is_none_or(|id| params["workspace_id"] == id)
            && self
                .session_id
                .as_deref()
                .is_none_or(|id| params["session_id"] == id)
            && self
                .topics
                .as_ref()
                .is_none_or(|topics| topics.iter().any(|item| item == topic))
    }
}

struct LiveSession {
    terminal: Arc<Terminal>,
    detector: Conversation,
    account_profiles: Value,
    prompt_agent: PromptAgent,
    quota: LimitDetector,
    hook_token: String,
    hook_anchor: Option<(u32, u64)>,
    history_acks: SubmissionAcks,
    /// PTY output offset just before the latest Enter, for hook-observed prompts.
    last_enter: Option<(usize, Instant)>,
    // While waiting for a queued paste, direct keyboard input revokes auto-Enter.
    paste_interrupted: Option<bool>,
}

#[derive(Default)]
struct Sessions {
    running: HashMap<String, LiveSession>,
    recent: VecDeque<(String, HistoryHandle, Instant)>,
}

#[derive(Default)]
struct GitSchedule {
    active: Option<String>,
    due: HashMap<String, Instant>,
    terminal_activity: Option<Instant>,
}

#[derive(Default)]
struct Runtime {
    clients: HashMap<String, Value>,
    remote_rosters: HashMap<String, (Instant, Value)>,
    idle_since: Option<Instant>,
    prepare_until: Option<Instant>,
    stopping: bool,
    stop_at: Option<Instant>,
    activation: Option<Value>,
}

pub struct Core {
    account_catalog: Mutex<Option<crate::account_profiles::AccountCatalog>>,
    reminder_delivery_seen: Mutex<HashSet<String>>,
    runtime: Mutex<Runtime>,
    instance: String,
    hook_pipe: Mutex<String>,
    followup_tick: Mutex<Option<Instant>>,
    data_directory: String,
    db: Mutex<Connection>,
    sessions: Mutex<Sessions>,
    changes: Mutex<()>,
    subscribers: Mutex<HashMap<String, (Filter, Sink)>>,
    input_jumps: Mutex<HashMap<String, mpsc::Sender<Value>>>,
    git: Mutex<GitSchedule>,
}

impl crate::task_changes::service::Database for Core {
    fn connection(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.db.lock().unwrap()
    }
}

impl Core {
    pub fn new(path: &Path) -> Result<Arc<Self>> {
        let core = Arc::new(Self {
            account_catalog: Mutex::default(),
            reminder_delivery_seen: Mutex::default(),
            runtime: Mutex::default(),
            instance: id(),
            hook_pipe: Mutex::new(r"\\.\pipe\wincmux-tauri-rpc".into()),
            followup_tick: Mutex::new(None),
            data_directory: path
                .parent()
                .and_then(|p| p.canonicalize().ok())
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default(),
            db: Mutex::new(store::open(path)?),
            sessions: Mutex::default(),
            changes: Mutex::default(),
            subscribers: Mutex::default(),
            input_jumps: Mutex::default(),
            git: Mutex::default(),
        });
        let weak = Arc::downgrade(&core);
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(500));
            let Some(core) = weak.upgrade() else { break };
            core.check_idle();
        });
        let weak = Arc::downgrade(&core);
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(3));
            let Some(core) = weak.upgrade() else { break };
            let _ = core.refresh_git();
        });
        Ok(core)
    }

    pub fn flush(&self) {
        let _ = self
            .db
            .lock()
            .unwrap()
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)");
    }
    pub fn set_hook_pipe(&self, name: String) {
        *self.hook_pipe.lock().unwrap() = name;
    }
    pub fn runtime_info(&self) -> Value {
        let terminals = self.sessions.lock().unwrap().running.len();
        let pending_reminders = reminders::pending_count(&self.db.lock().unwrap());
        let runtime = self.runtime.lock().unwrap();
        json!({"version":env!("CARGO_PKG_VERSION"),"protocol_version":1,"instance_id":self.instance,"data_directory":self.data_directory,"pid":std::process::id(),"terminal_count":terminals,"pending_reminders":pending_reminders,"reminders_supported":true,"client_count":runtime.clients.len(),"preparing_update":runtime.prepare_until.is_some(),"stopping":runtime.stopping,"subscriber_count":self.subscribers.lock().unwrap().len()})
    }
    pub fn detach_client(&self, id: &str) {
        self.runtime.lock().unwrap().clients.remove(id);
    }
    pub fn suppress_notification(&self, n: &Value) -> bool {
        if n["kind"] == "reminder_due" {
            return false;
        }
        self.runtime.lock().unwrap().clients.values().any(|c| {
            c["app_focused"] == true
                && c["workspace_id"] == n["workspace_id"]
                && (n["session_id"].is_null() || c["session_id"] == n["session_id"])
        })
    }
    pub fn activate(&self, activation: Value) {
        self.runtime.lock().unwrap().activation = Some(activation.clone());
        self.emit("runtime.activation", activation);
    }
    pub fn should_exit(&self) -> bool {
        let empty = self.sessions.lock().unwrap().running.is_empty();
        let pending = reminders::pending_count(&self.db.lock().unwrap()) > 0;
        let mut r = self.runtime.lock().unwrap();
        if r.prepare_until.is_some_and(|t| t <= Instant::now()) {
            r.prepare_until = None;
        }
        if r.stopping {
            return r.stop_at.is_some_and(|time| time <= Instant::now());
        }
        if empty && r.clients.is_empty() {
            if r.prepare_until.is_some() {
                return r.stop_at.is_some_and(|time| time <= Instant::now());
            }
            if pending {
                r.idle_since = None;
                return false;
            }
            return r.idle_since.get_or_insert_with(Instant::now).elapsed()
                >= Duration::from_secs(30);
        }
        r.idle_since = None;
        false
    }

    pub fn subscribe(&self, filter: Filter, sink: Sink) -> String {
        let subscription = id();
        self.subscribers
            .lock()
            .unwrap()
            .insert(subscription.clone(), (filter, sink));
        subscription
    }

    pub fn unsubscribe(&self, id: &str) {
        self.subscribers.lock().unwrap().remove(id);
    }

    pub fn emit(&self, method: &str, params: Value) {
        let mut listeners: Vec<_> = self
            .subscribers
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, (filter, _))| filter.accepts(method, &params))
            .map(|(id, (_, sink))| (id.clone(), Arc::clone(sink)))
            .collect();
        // Nobody is listening: skip building the envelope entirely.
        let Some((last_id, last_send)) = listeners.pop() else {
            return;
        };
        // json! would deep-copy params, including the whole output chunk.
        let mut event = json!({"jsonrpc":"2.0","method":method});
        event["params"] = params;
        // Same delivery order as before; only the final subscriber gets the original.
        for (id, send) in listeners {
            if !send(event.clone()) {
                self.unsubscribe(&id);
            }
        }
        if !last_send(event) {
            self.unsubscribe(&last_id);
        }
    }

    pub fn rpc(self: &Arc<Self>, method: &str, p: Value) -> Result<Value> {
        let ok = json!({"ok":true});
        match method {
            "team.remote.publish" => {
                let owner = p["owner"].as_str().ok_or("missing remote owner")?;
                let spaces = p["workspaces"]
                    .as_array()
                    .ok_or("missing remote inventory")?;
                let mut runtime = self.runtime.lock().unwrap();
                runtime
                    .remote_rosters
                    .retain(|_, (updated, _)| updated.elapsed().as_secs() < 90);
                if spaces.is_empty() {
                    runtime.remote_rosters.remove(owner);
                } else {
                    runtime
                        .remote_rosters
                        .insert(owner.to_owned(), (Instant::now(), p["workspaces"].clone()));
                }
                Ok(ok)
            }
            "team.remote.list" => {
                let mut runtime = self.runtime.lock().unwrap();
                runtime
                    .remote_rosters
                    .retain(|_, (updated, _)| updated.elapsed().as_secs() < 90);
                let spaces: Vec<_> = runtime
                    .remote_rosters
                    .values()
                    .filter_map(|(_, value)| value.as_array())
                    .flatten()
                    .collect();
                Ok(json!({"workspaces": spaces}))
            }
            "runtime.info" => Ok(self.runtime_info()),
            "mcp.settings.get" => {
                let (enabled, configured): (bool, String) = self.db.lock().unwrap().query_row(
                    "SELECT enabled,development_folder FROM mcp_settings WHERE id=1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;
                let development_folder = if configured.is_empty() {
                    crate::platform::documents_folder()
                        .join("WinCMux MCP Development")
                        .to_string_lossy()
                        .into_owned()
                } else {
                    configured
                };
                let tools: Value =
                    serde_json::from_str(include_str!("../../../../../bridge/mcp/tools.json"))?;
                let disabled = {
                    let db = self.db.lock().unwrap();
                    let mut stmt = db.prepare("SELECT target FROM mcp_disabled ORDER BY target")?;
                    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
                    rows.collect::<rusqlite::Result<Vec<_>>>()?
                };
                let server_path = std::env::current_exe()?
                    .parent()
                    .map(|dir| dir.join("mcp/server.cjs"))
                    .filter(|path| path.is_file())
                    .or_else(|| {
                        let development = Path::new(env!("CARGO_MANIFEST_DIR"))
                            .join("../../../../bridge/mcp/server.cjs");
                        std::fs::canonicalize(development).ok()
                    })
                    .map(|path| path.to_string_lossy().into_owned());
                Ok(
                    json!({"enabled":enabled,"transport":"stdio","tools":tools,"disabled":disabled,"server_path":server_path,"development_folder":development_folder}),
                )
            }
            "mcp.settings.save" => {
                if let Some(target) = p["target"].as_str() {
                    let active = p["active"].as_bool().ok_or("active is required")?;
                    let tools: Vec<Value> =
                        serde_json::from_str(include_str!("../../../../../bridge/mcp/tools.json"))?;
                    if !tools.iter().any(|t| {
                        t["group"] != "system" && (t["name"] == target || t["group"] == target)
                    }) {
                        return Err("Unknown or reserved MCP target".into());
                    }
                    let sql = if active {
                        "DELETE FROM mcp_disabled WHERE target=?1"
                    } else {
                        "INSERT OR IGNORE INTO mcp_disabled(target) VALUES(?1)"
                    };
                    self.db.lock().unwrap().execute(sql, [target])?;
                }
                if let Some(enabled) = p["enabled"].as_bool() {
                    self.db
                        .lock()
                        .unwrap()
                        .execute("UPDATE mcp_settings SET enabled=?1 WHERE id=1", [enabled])?;
                }
                if let Some(folder) = p["development_folder"].as_str() {
                    let configured = if folder.trim().is_empty() {
                        String::new()
                    } else {
                        store::path(folder)?.to_string_lossy().into_owned()
                    };
                    self.db.lock().unwrap().execute(
                        "UPDATE mcp_settings SET development_folder=?1 WHERE id=1",
                        [configured],
                    )?;
                }
                if p["target"].as_str().is_none()
                    && p["enabled"].as_bool().is_none()
                    && p["development_folder"].as_str().is_none()
                {
                    return Err("enabled or development_folder is required".into());
                }
                let result = self.rpc("mcp.settings.get", json!({}))?;
                self.emit("mcp.settings.changed", json!({"enabled":result["enabled"],"development_folder":result["development_folder"]}));
                Ok(result)
            }
            "mcp.activity.list" => {
                let items = store::rows(
                    &self.db.lock().unwrap(),
                    "SELECT at,tool,outcome,workspace_id,workspace_name FROM mcp_activity ORDER BY id DESC LIMIT 50",
                    [],
                )?;
                Ok(json!({"items":items}))
            }
            "mcp.activity.record" => {
                let tool = text(&p, "tool")?;
                let outcome = text(&p, "outcome")?;
                let supported: Value =
                    serde_json::from_str(include_str!("../../../../../bridge/mcp/tools.json"))?;
                if !supported
                    .as_array()
                    .is_some_and(|tools| tools.iter().any(|item| item["name"] == tool))
                    || !matches!(outcome, "success" | "blocked" | "failed")
                {
                    return Err("invalid MCP activity".into());
                }
                let db = self.db.lock().unwrap();
                let workspace_id = p["workspace_id"]
                    .as_str()
                    .or_else(|| p["result_workspace_id"].as_str());
                let workspace = if let Some(workspace_id) = workspace_id {
                    store::rows(
                        &db,
                        "SELECT id,name FROM workspaces WHERE id=?",
                        [workspace_id],
                    )?
                } else if let Some(session_id) = p["session_id"].as_str() {
                    store::rows(&db, "SELECT w.id,w.name FROM workspaces w JOIN sessions s ON s.workspace_id=w.id WHERE s.id=?", [session_id])?
                } else if let Some(followup_id) = p["followup_id"].as_str() {
                    store::rows(&db, "SELECT w.id,w.name FROM workspaces w JOIN agent_followups f ON f.workspace_id=w.id WHERE f.id=?", [followup_id])?
                } else {
                    Vec::new()
                };
                let workspace = workspace.first();
                db.execute(
                    "INSERT INTO mcp_activity(at,tool,outcome,workspace_id,workspace_name) VALUES(?1,?2,?3,?4,?5)",
                    params![chrono::Utc::now().timestamp(), tool, outcome,
                        workspace.and_then(|item| item["id"].as_str()),
                        workspace.and_then(|item| item["name"].as_str())],
                )?;
                db.execute("DELETE FROM mcp_activity WHERE id NOT IN (SELECT id FROM mcp_activity ORDER BY id DESC LIMIT 200)", [])?;
                Ok(ok)
            }
            "client.attach" => {
                let client = text(&p, "client_id")?;
                let mut runtime = self.runtime.lock().unwrap();
                if runtime.prepare_until.is_some() || runtime.stopping {
                    return Err("runtime is preparing to stop".into());
                }
                runtime.clients.insert(client.into(), json!({}));
                runtime.idle_since = None;
                Ok(json!({"runtime":self.instance,"activation":runtime.activation.clone()}))
            }
            "client.context" => {
                let mut runtime = self.runtime.lock().unwrap();
                let context = runtime
                    .clients
                    .get_mut(text(&p, "client_id")?)
                    .ok_or("client is not attached")?;
                *context = p["context"].clone();
                Ok(ok)
            }
            "client.detach" => {
                self.detach_client(text(&p, "client_id")?);
                Ok(ok)
            }
            "client.activation_ack" => {
                self.runtime.lock().unwrap().activation = None;
                Ok(ok)
            }
            "runtime.cancel_update" => {
                self.runtime.lock().unwrap().prepare_until = None;
                Ok(ok)
            }
            "runtime.prepare_update" | "runtime.shutdown" | "runtime.shutdown_all" => {
                let _change = self.changes.lock().unwrap();
                let count = self.sessions.lock().unwrap().running.len();
                if method != "runtime.shutdown_all" && count != 0 {
                    return Err(format!("{count} terminals are still running; finish them before updating or removing WinCMux").into());
                }
                if method == "runtime.shutdown_all" && p["confirmed"] != true {
                    return Err("explicit confirmation is required".into());
                }
                {
                    let mut runtime = self.runtime.lock().unwrap();
                    runtime.prepare_until = Some(Instant::now() + Duration::from_secs(60));
                    runtime.stopping = method != "runtime.prepare_update";
                }
                if method == "runtime.shutdown_all" {
                    self.close_all();
                }
                // Do not exit while close_all is still terminating children. Leave
                // a short response-drain window after publishing the shutdown event.
                self.runtime.lock().unwrap().stop_at =
                    Some(Instant::now() + Duration::from_millis(500));
                self.emit("runtime.stopping", json!({"reason":method}));
                Ok(ok)
            }
            "session.snapshot" => {
                let session_id = text(&p, "session_id")?;
                let terminal = self.terminal(session_id)?;
                let mut snapshot = terminal.history.lock().unwrap().snapshot();
                let end = snapshot["end_offset"].as_u64().unwrap_or(0) as usize;
                let offsets = input_history::anchors(&self.db.lock().unwrap(), session_id, 0, end)?;
                for field in ["history_anchors", "screen_anchors"] {
                    if let Some(anchors) = snapshot[field].as_array_mut() {
                        anchors.retain(|anchor| {
                            anchor[0]
                                .as_i64()
                                .is_some_and(|offset| offsets.binary_search(&offset).is_ok())
                        });
                    }
                }
                snapshot["windows_pty"] = crate::platform::windows_pty();
                Ok(snapshot)
            }
            "input_history.jump" => {
                let workspace_id = text(&p, "workspace_id")?;
                let entry_id = p["entry_id"]
                    .as_i64()
                    .filter(|id| *id > 0)
                    .ok_or("Select a sent input.")?;
                let entry =
                    input_history::jump_entry(&self.db.lock().unwrap(), workspace_id, entry_id)?;
                let request_id = id();
                let (sender, receiver) = mpsc::channel();
                {
                    let mut jumps = self.input_jumps.lock().unwrap();
                    if jumps.len() >= 8 {
                        return Err("Too many input history jumps are pending.".into());
                    }
                    jumps.insert(request_id.clone(), sender);
                }
                self.emit(
                    "input_history.jump_requested",
                    json!({
                        "workspace_id":workspace_id, "request_id":request_id, "entry":entry
                    }),
                );
                let result = receiver.recv_timeout(Duration::from_secs(6));
                self.input_jumps.lock().unwrap().remove(&request_id);
                Ok(result.unwrap_or_else(|_| json!({"status":"window_unavailable"})))
            }
            "input_history.jump.complete" => {
                let request_id = text(&p, "request_id")?;
                if let Some(sender) = self.input_jumps.lock().unwrap().remove(request_id) {
                    let _ = sender
                        .send(json!({"status":text(&p, "status")?, "pane_name":p["pane_name"]}));
                }
                Ok(ok)
            }
            "session.screen_text" => {
                let terminal = self.terminal(text(&p, "session_id")?)?;
                let snapshot = terminal.history.lock().unwrap().text_snapshot();
                Ok(snapshot)
            }
            "runtime.activate" => {
                self.activate(p);
                Ok(ok)
            }

            "agent.list" => {
                let check_process = p["include_process_presence"] == true;
                let mut probes = Vec::new();
                let mut items: Vec<_> = self
                    .sessions
                    .lock()
                    .unwrap()
                    .running
                    .iter()
                    .enumerate()
                    .map(|(index, (sid, live))| {
                        let mut state = live.detector.snapshot();
                        state["session_id"] = json!(sid);
                        state["workspace_id"] = json!(live.terminal.workspace);
                        state["account_profiles"] = live.account_profiles.clone();
                        if check_process
                            && p["process_workspace_id"]
                                .as_str()
                                .is_none_or(|id| id == live.terminal.workspace.as_str())
                            && p["process_session_id"]
                                .as_str()
                                .is_none_or(|id| id == sid.as_str())
                        {
                            probes.push((index, live.terminal.pid, live.prompt_agent));
                        }
                        state
                    })
                    .collect();
                // The sessions lock is released here, so PTY output keeps flowing while
                // one process table answers for every requested terminal.
                if !probes.is_empty() {
                    let table = crate::platform::ProcessTable::capture();
                    for (index, root, known) in probes {
                        let anchor = table.as_ref().and_then(|table| table.agent_anchor(root));
                        let provider = anchor
                            .and_then(|(pid, _)| table.as_ref()?.identity(pid))
                            .map(|identity| identity.prompt_agent())
                            .filter(|agent| *agent != PromptAgent::Unknown)
                            .unwrap_or(known);
                        items[index]["agent_process_attached"] = json!(anchor.is_some());
                        items[index]["agent_process_provider"] = json!(provider.id());
                    }
                }
                Ok(json!({"items":items}))
            }
            "agent.claude_desktop" => {
                let _change = self.changes.lock().unwrap();
                let sid = text(&p, "session_id")?;
                let conversation = text(&p, "conversation_id")?;
                let sessions = self.sessions.lock().unwrap();
                let live = sessions
                    .running
                    .get(sid)
                    .ok_or("Claude 터미널이 종료되었습니다.")?;
                if live.terminal.workspace != text(&p, "workspace_id")?
                    || live.detector.hook_binding() != Some(("claude", conversation))
                {
                    return Err("Claude 대화가 변경되었습니다. 활동 카드를 다시 선택하세요.".into());
                }
                let anchor = live
                    .hook_anchor
                    .ok_or("Claude 프로세스를 확인할 수 없습니다.")?;
                let current = crate::platform::process_identity(anchor.0);
                if !current.is_some_and(|p| p.started == anchor.1)
                    || !crate::platform::process_descends_from(anchor.0, live.terminal.pid)
                {
                    return Err(
                        "Claude 프로세스가 종료되었습니다. 활동 카드를 다시 선택하세요.".into(),
                    );
                }
                let history = live.terminal.history.lock().unwrap();
                let prompt = history.agent_prompt_state(PromptAgent::Claude);
                if !live.detector.hook_ready("claude", conversation)
                    || !prompt.agent_composer
                    || !prompt.empty
                    || !history.bracketed_paste()
                {
                    return Err("Claude 작업이 끝나고 입력칸이 비어 있을 때 다시 누르세요.".into());
                }
                drop(history);
                live.terminal.write("\x1b[200~/desktop\x1b[201~\r")?;
                Ok(ok)
            }
            "agent.acknowledge" => {
                let sid = text(&p, "session_id")?;
                let revision = p["revision"].as_u64().ok_or("revision is required")?;
                {
                    let mut sessions = self.sessions.lock().unwrap();
                    let live = sessions
                        .running
                        .get_mut(sid)
                        .ok_or("PTY session not attached")?;
                    live.detector.acknowledge(revision);
                }
                self.publish_agent(sid);
                let sessions = self.sessions.lock().unwrap();
                let agent = sessions
                    .running
                    .get(sid)
                    .map(|live| live.detector.snapshot());
                Ok(json!({"agent":agent}))
            }
            "agent.launch_status" => {
                crate::providers::require_enabled(text(&p, "provider")?)?;
                let profiles = crate::account_profiles::local(&p["account_profiles"])?;
                let dirs = crate::terminal::shell_path(!profiles.is_empty());
                match text(&p, "provider")? {
                    "cursor-agent" => Ok(crate::providers::cursor::launch_status(&dirs)),
                    "gemini" => Ok(crate::providers::gemini::launch_status(&dirs)),
                    _ => Err("unsupported local installation probe".into()),
                }
            }
            "agent.hook_setup" => {
                let core = std::env::current_exe()?;
                Ok(
                    json!({"core_path":core.to_string_lossy(),"configs":hook_config::templates(&core)}),
                )
            }
            "workspace.hooks.status" | "workspace.hooks.ensure" => {
                let workspace =
                    store::workspace(&self.db.lock().unwrap(), text(&p, "workspace_id")?)?;
                if !matches!(workspace["backend"].as_str(), Some("codex" | "custom")) {
                    return Err("workspace hooks require a local workspace".into());
                }
                let root = Path::new(text(&workspace, "path")?);
                let provider = text(&p, "provider")?;
                crate::providers::require_enabled(provider)?;
                if method == "workspace.hooks.status" {
                    hook_config::status(root, provider)
                } else {
                    hook_config::ensure(root, provider, &std::env::current_exe()?)
                }
            }
            "agent.hook" => {
                let sid = text(&p, "session_id")?;
                let token = text(&p, "token")?;
                let provider = text(&p, "provider")?;
                let event = text(&p, "event")?;
                let agent_id = p["agent_id"].as_str().filter(|s| s.len() <= 128);
                let turn_id = p["turn_id"].as_str().filter(|s| s.len() <= 128);
                let hook_pid = p["hook_pid"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .ok_or("missing hook process")?;
                let hook_started = p["hook_started"]
                    .as_u64()
                    .ok_or("missing hook process start")?;
                let (workspace, notice, resumed, recorded, task_changed) = {
                    let mut sessions = self.sessions.lock().unwrap();
                    let live = sessions
                        .running
                        .get_mut(sid)
                        .ok_or("PTY session not attached")?;
                    if live.hook_token != token {
                        return Err("invalid session binding".into());
                    }
                    let anchor = crate::platform::process_anchor(
                        hook_pid,
                        hook_started,
                        live.terminal.pid,
                        provider,
                    )
                    .ok_or("hook process does not belong to this terminal")?;
                    let mut replaced_agent = false;
                    if let Some(old) = live.hook_anchor {
                        if old != anchor
                            && crate::platform::process_identity(old.0)
                                .is_some_and(|p| p.started == old.1)
                        {
                            return Err("another agent process owns this terminal".into());
                        }
                        if old != anchor {
                            live.detector.hook_process_gone();
                            // No event while the sessions lock is held; emitted below.
                            live.history_acks.clear();
                            replaced_agent =
                                task_history::interrupted(&self.db.lock().unwrap(), sid, None)
                                    .unwrap_or(false);
                        }
                    }
                    let workspace = live.terminal.workspace.clone();
                    let was_blocked = live.detector.snapshot()["state"] == "blocked";
                    let report = live.detector.reporting_hook(
                        provider,
                        event,
                        agent_id,
                        turn_id,
                        p["excerpt"].as_str(),
                    );
                    let status_updated = report.is_ok();
                    let notice = match report {
                        Ok(notice) => notice,
                        // The process and PTY were already checked above. Keep the
                        // submitted input even when the status tracker rejects a stale identity.
                        Err(_)
                            if event == "UserPromptSubmit" && p["submitted_prompt"].is_string() =>
                        {
                            None
                        }
                        Err(error) => return Err(error.into()),
                    };
                    if status_updated && event == "UserPromptSubmit" {
                        if let Some(prompt) = p["submitted_prompt"].as_str() {
                            live.detector.note_managed_request(prompt);
                        }
                    }
                    match (event, agent_id) {
                        ("SessionStart", Some(id)) => live.history_acks.keep_conversation(id),
                        ("SessionStart" | "SessionEnd", _) => live.history_acks.clear(),
                        _ => {}
                    }
                    let enter_offset = if event == "UserPromptSubmit" {
                        live.last_enter
                            .take()
                            .filter(|(_, at)| at.elapsed() < Duration::from_secs(30))
                            .map(|(offset, _)| offset)
                    } else {
                        None
                    };
                    let mut linked = None;
                    let recorded = if event == "UserPromptSubmit" {
                        match (p["submitted_prompt"].as_str(), p["input_event_id"].as_str()) {
                            (Some(prompt), Some(event_id)) => 'save: {
                                let managed = status_updated.then(|| {
                                    live.history_acks
                                        .consume(prompt, p["prompt_truncated"] == true)
                                });
                                if let Some(saved) = managed.flatten() {
                                    linked = saved;
                                    break 'save false;
                                }
                                let mut input = json!({
                                    "workspace_id":workspace,"session_id":sid,"event_id":event_id,
                                    "provider":provider,"conversation_id":agent_id,"prompt":prompt,
                                    "truncated":p["prompt_truncated"]
                                });
                                if let Some(offset) = enter_offset {
                                    input["output_offset"] = json!(offset);
                                }
                                if let Some(profile) =
                                    input_history::profile_binding(&live.account_profiles, provider)
                                {
                                    input["profile_id"] = profile;
                                }
                                input_history::record(&self.db.lock().unwrap(), &input).is_ok()
                            }
                            _ => false,
                        }
                    } else {
                        false
                    };
                    // Task state is best effort: a failure never rejects the hook.
                    let turn = task_history::Turn {
                        workspace_id: &workspace,
                        session_id: sid,
                        provider,
                        conversation_id: agent_id.unwrap_or_default(),
                        turn_id: turn_id.unwrap_or_default(),
                    };
                    let task_changed = status_updated && {
                        let now = chrono::Utc::now().timestamp_millis();
                        let db = self.db.lock().unwrap();
                        match event {
                            "UserPromptSubmit" => task_history::submitted(
                                &db,
                                turn,
                                linked
                                    .as_deref()
                                    .or(p["input_event_id"].as_str().filter(|_| recorded)),
                                now,
                            ),
                            "SessionStart" => match agent_id {
                                Some(id) => task_history::interrupted(&db, sid, Some(id)),
                                None => Ok(false),
                            },
                            "SessionEnd" => task_history::interrupted(&db, sid, None),
                            _ => task_history::observed(
                                &db,
                                turn,
                                event,
                                p["excerpt"].as_str(),
                                p["aborted"] == true,
                                now,
                            ),
                        }
                        .unwrap_or(false)
                    };
                    // A CLI started from a shell is only known through its hooks.
                    if status_updated && matches!(provider, "cursor-agent" | "claude") {
                        live.prompt_agent = if event == "SessionEnd" {
                            PromptAgent::Unknown
                        } else {
                            PromptAgent::from_program(provider)
                        };
                        let prompt = live
                            .terminal
                            .history
                            .lock()
                            .unwrap()
                            .agent_prompt_state(live.prompt_agent);
                        live.detector.observe_screen(prompt);
                    }
                    if status_updated {
                        live.hook_anchor = (event != "SessionEnd").then_some(anchor);
                    }
                    (
                        workspace,
                        notice,
                        was_blocked && live.detector.snapshot()["state"] != "blocked",
                        recorded || task_changed || replaced_agent,
                        task_changed,
                    )
                };
                // Outside the session and DB locks; a failure never rejects the hook.
                let turn = task_history::Turn {
                    workspace_id: &workspace,
                    session_id: sid,
                    provider,
                    conversation_id: agent_id.unwrap_or_default(),
                    turn_id: turn_id.unwrap_or_default(),
                };
                if task_changed && matches!(event, "UserPromptSubmit" | "Stop" | "StopFailure") {
                    crate::task_changes::service::hook(self, turn, event);
                }
                // Only an accepted status report reaches here for PostToolUse.
                if event == "PostToolUse" && p["edited"].is_object() {
                    crate::task_changes::service::evidence::record(
                        self.as_ref(),
                        turn,
                        &p["edited"],
                    );
                }
                if recorded {
                    self.emit(
                        "input_history.changed",
                        json!({"workspace_id":workspace,"session_id":sid}),
                    );
                }
                self.publish_agent(sid);
                if resumed {
                    let ids = {
                        let db = self.db.lock().unwrap();
                        let ids = store::rows(&db,
                            "SELECT id FROM notifications WHERE session_id=? AND kind='assistant_prompt' AND source_kind='hook' AND read_at IS NULL",
                            [sid])?;
                        db.execute(&format!("UPDATE notifications SET read_at={NOW} WHERE session_id=? AND kind='assistant_prompt' AND source_kind='hook' AND read_at IS NULL"), [sid])?;
                        ids
                    };
                    for row in ids {
                        self.emit("notify.read_changed", json!({"notification_id":row["id"],"workspace_id":workspace,"session_id":sid}));
                    }
                }
                if event == "SessionEnd" {
                    followups::fail_agent(
                        &self.db.lock().unwrap(),
                        sid,
                        chrono::Utc::now().timestamp(),
                    )?;
                    self.emit(
                        "followup.changed",
                        json!({"workspace_id":workspace,"session_id":sid}),
                    );
                }
                if let Some(notice) = notice {
                    let _ = self.announce(sid, &workspace, notice);
                }
                Ok(json!({"ok":true}))
            }
            "followup.prompt" => followups::original(
                &self.db.lock().unwrap(),
                text(&p, "session_id")?,
                text(&p, "id")?,
            ),
            "followup.list" => followups::list(
                &self.db.lock().unwrap(),
                p["workspace_id"].as_str(),
                p["session_id"].as_str(),
                p["queue_only"] == true,
            ),
            "followup.schedule" => {
                let _change = self.changes.lock().unwrap();
                let sid = text(&p, "session_id")?;
                let delivery_mode = p["delivery_mode"].as_str().unwrap_or("at_time");
                if !matches!(delivery_mode, "at_time" | "after_completion" | "when_ready") {
                    return Err("invalid follow-up delivery mode".into());
                }
                let now = chrono::Utc::now().timestamp();
                let due_at = if delivery_mode == "at_time" {
                    p["due_at"].as_i64().ok_or("due_at is required")?
                } else {
                    now
                };
                let prompt = text(&p, "prompt")?;
                let mut sessions = self.sessions.lock().unwrap();
                let live = sessions
                    .running
                    .get_mut(sid)
                    .ok_or("PTY session not attached")?;
                let (provider, agent_id, anchor, completion_after) =
                    if let Some((provider, agent_id)) = live.detector.hook_binding() {
                        (
                            provider.to_owned(),
                            agent_id.to_owned(),
                            live.hook_anchor
                                .ok_or("agent process identity is unavailable")?,
                            live.detector.hook_completed_count(),
                        )
                    } else {
                        (
                            "terminal".to_owned(),
                            "local-agent".to_owned(),
                            crate::platform::terminal_agent_anchor(live.terminal.pid)
                                .ok_or("no running agent process was found in this terminal")?,
                            live.detector.terminal_completed_count(),
                        )
                    };
                if crate::platform::process_identity(anchor.0)
                    .is_none_or(|identity| identity.started != anchor.1)
                    || !crate::platform::process_descends_from(anchor.0, live.terminal.pid)
                {
                    return Err("agent process is no longer attached to this terminal".into());
                }
                live.detector.recognize_agent_process();
                let result = followups::schedule(
                    &self.db.lock().unwrap(),
                    sid,
                    &live.terminal.workspace,
                    &provider,
                    &agent_id,
                    anchor,
                    prompt,
                    due_at,
                    now,
                    delivery_mode,
                    completion_after,
                )?;
                self.emit("followup.changed", json!({"workspace_id":live.terminal.workspace,"session_id":sid,"id":result["id"]}));
                Ok(result)
            }
            "followup.cancel" | "followup.pause" | "followup.resume" => {
                let id = text(&p, "id")?;
                let now = chrono::Utc::now().timestamp();
                let result = {
                    let db = self.db.lock().unwrap();
                    match method {
                        "followup.cancel" => followups::cancel(&db, id, now),
                        "followup.pause" => followups::pause(&db, id, now),
                        _ => followups::resume(&db, id, now),
                    }?
                };
                self.emit("followup.changed", result.clone());
                Ok(result)
            }
            "followup.dismiss" => {
                let _change = self.changes.lock().unwrap();
                let row = followups::dismiss_failed(&self.db.lock().unwrap(), text(&p, "id")?)?;
                self.emit("followup.changed", row.clone());
                Ok(row)
            }
            "followup.send_now" => {
                let id = text(&p, "id")?;
                let now = chrono::Utc::now().timestamp();
                let row = followups::pending_by_id(&self.db.lock().unwrap(), id)?;
                self.deliver_followup(&row, now, true)?;
                Ok(followups::by_id(&self.db.lock().unwrap(), id)?)
            }
            "account.catalog.sync" => {
                *self.account_catalog.lock().unwrap() = Some(serde_json::from_value(p)?);
                Ok(json!({"ok": true}))
            }
            "account.catalog.list" => {
                let workspace = text(&p, "workspace_id")?;
                let provider = text(&p, "provider")?;
                if crate::providers::get(provider)
                    .and_then(|p| p.account)
                    .is_none()
                {
                    return Err("Unknown profile provider".into());
                }
                Ok(self.account_catalog.lock().unwrap().as_ref().map_or_else(
                    || json!({"profiles_loaded": false, "default_id": null, "profiles": []}),
                    |catalog| catalog.list(workspace, provider),
                ))
            }
            "account.status" => {
                let tool = text(&p, "tool")?;
                if crate::providers::get(tool)
                    .and_then(|p| p.account)
                    .is_none()
                {
                    return Err("Unknown profile provider".into());
                }
                let mut probe = crate::terminal::hidden_command("powershell.exe");
                probe.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"]);
                let mut selected_profile = None;
                for (key, path) in crate::account_profiles::local(&p["account_profiles"])? {
                    if key == "CURSOR_CONFIG_DIR" && tool != "cursor-agent" {
                        continue;
                    }
                    for token in crate::account_profiles::inherited_tokens(key) {
                        probe.env_remove(*token);
                    }
                    probe.env(key, &path);
                    if key == "CURSOR_CONFIG_DIR" {
                        probe.env("APPDATA", path.join("roaming"));
                        probe.env("XDG_CONFIG_HOME", path.join("xdg"));
                    }
                    if crate::providers::get(tool).and_then(|p| p.account) == Some(key) {
                        selected_profile = Some((key, path));
                    }
                }
                if tool == "cursor-agent" {
                    probe.env(
                        "PATH",
                        std::env::join_paths(crate::terminal::shell_path(
                            selected_profile.is_some(),
                        ))?,
                    );
                }
                probe.env("WINCMUX_PROBE_TOOL", tool);
                if p["usage"] == true {
                    let adapter = crate::providers::usage::adapter(tool)
                        .ok_or("Unsupported usage provider")?;
                    return Ok(adapter.local(probe));
                }
                probe.arg(include_str!("account_status.ps1"));
                let mut result = crate::account_profiles::run_probe(probe)?;
                if let Some(status) = result["cursor_status"].as_str() {
                    result = crate::providers::cursor::account_status(status);
                }
                if result["authenticated"] == true {
                    if let Some((key, dir)) = &selected_profile {
                        crate::providers::prepare_session(key, dir)?;
                    }
                }
                Ok(result)
            }
            "session.run" => self.start_session(&p),
            "session.write" => {
                let _change = self.changes.lock().unwrap();
                let session = text(&p, "session_id")?;
                let input = store::string(&p, "data")?;
                if input.len() > 8 * 1024 * 1024 {
                    return Err("terminal input is too large".into());
                }
                let mut history = p["history"].clone();
                let (terminal, managed_saved) = {
                    let mut sessions = self.sessions.lock().unwrap();
                    let current = sessions
                        .running
                        .get_mut(session)
                        .ok_or("PTY session not attached")?;
                    if history.is_object() {
                        history["session_id"] = json!(session);
                        history["workspace_id"] = json!(current.terminal.workspace);
                        // Profile identity comes from the launch, never from the caller.
                        history.as_object_mut().map(|history| {
                            history.remove("profile_id");
                            history.remove("output_offset");
                        });
                        if history["provider"] != "shell" {
                            if let Some((provider, conversation)) = current.detector.hook_binding()
                            {
                                history["conversation_id"] = json!(conversation);
                                history["provider"] = json!(provider);
                            }
                            if let Some(profile) = input_history::profile_binding(
                                &current.account_profiles,
                                history["provider"].as_str().unwrap_or_default(),
                            ) {
                                history["profile_id"] = profile;
                            }
                        }
                    }
                    if matches!(input, "\x1b" | "\x03") {
                        current.history_acks.unlink();
                    }
                    if let Some(interrupted) = &mut current.paste_interrupted {
                        if !matches!(input, "\x1b[I" | "\x1b[O") {
                            *interrupted = true;
                        }
                    }
                    if current.detector.session_input(input, history.is_object()) {
                        // A lost hook must not hand this request's result to an
                        // earlier send with the same text.
                        current.history_acks.unlink();
                    }
                    current.quota.input(input);
                    let terminal = Arc::clone(&current.terminal);
                    if input.ends_with('\r') {
                        let offset = terminal.history.lock().unwrap().mark_input();
                        current.last_enter = Some((offset, Instant::now()));
                        if history.is_object() {
                            history["output_offset"] = json!(offset);
                        }
                    }
                    // The provider hook takes this same session lock. Keep a
                    // managed Enter and its receipt together even for a fast hook.
                    let saved = if input.ends_with('\r') && history["prompt"].is_string() {
                        let track_echo = input == "\r" && history["provider"] != "shell";
                        terminal.write(input)?;
                        if let Some(prompt) = history["prompt"].as_str().filter(|_| track_echo) {
                            current.detector.note_managed_request(prompt);
                        }
                        let (saved, inserted) =
                            input_history::record_send(&self.db.lock().unwrap(), &history);
                        if let Some(prompt) = history["prompt"]
                            .as_str()
                            .filter(|_| inserted && history["provider"] != "shell")
                        {
                            current.history_acks.expect(
                                prompt,
                                history["event_id"].as_str(),
                                history["conversation_id"].as_str().unwrap_or_default(),
                            );
                        }
                        Some(saved)
                    } else {
                        None
                    };
                    (terminal, saved)
                };
                let history_saved = if managed_saved.is_none() {
                    terminal.write(input)?;
                    (history.is_object() && input.ends_with('\r'))
                        .then(|| input_history::record(&self.db.lock().unwrap(), &history).is_ok())
                } else {
                    managed_saved
                };
                if history_saved == Some(true) {
                    self.emit(
                        "input_history.changed",
                        json!({"workspace_id":terminal.workspace,"session_id":session}),
                    );
                }
                self.publish_agent(session);
                self.git.lock().unwrap().terminal_activity = Some(Instant::now());
                Ok(history_saved.map_or(ok, |saved| json!({"ok":true,"history_saved":saved})))
            }
            "session.resize" => {
                let cols = dimension(&p, "cols")?;
                let rows = dimension(&p, "rows")?;
                let before_offset = self.terminal(text(&p, "session_id")?)?.resize(cols, rows)?;
                Ok(json!({"ok":true,"before_offset":before_offset}))
            }
            "session.read" | "session.tail" => {
                let sid = text(&p, "session_id")?;
                let limit = p["max_bytes"].as_u64().unwrap_or(600_000).clamp(1, 600_000) as usize;
                let after = p["after_offset"].as_u64().map(|n| n as usize);
                let history = {
                    let sessions = self.sessions.lock().unwrap();
                    sessions
                        .running
                        .get(sid)
                        .map(|session| Arc::clone(&session.terminal.history))
                        .or_else(|| {
                            sessions
                                .recent
                                .iter()
                                .find(|(key, _, _)| key == sid)
                                .map(|(_, h, _)| Arc::clone(h))
                        })
                };
                let (output, end, available) = if let Some(history) = history {
                    let mut history = history.lock().unwrap();
                    let (output, end) = if method == "session.read" {
                        history.read(limit)
                    } else {
                        history.tail(limit, after)
                    };
                    (output, end, history.end_offset())
                } else {
                    (String::new(), 0, 0)
                };
                let start = end - output.len();
                let mut result = json!({"start_offset":start,"output":output,"end_offset":end,"available_end_offset":available});
                if method == "session.tail" && p["include_input_anchors"] == true {
                    result["input_anchors"] = json!(input_history::anchors(
                        &self.db.lock().unwrap(),
                        sid,
                        start,
                        end
                    )?);
                }
                Ok(result)
            }
            "session.close" => {
                let _change = self.changes.lock().unwrap();
                self.close_session(text(&p, "session_id")?)?;
                Ok(ok)
            }
            "layout.close_many" => self.close_panes(&p),
            "layout.close" | "layout.swap" | "layout.move" | "hidden.add" | "hidden.remove"
            | "session.delete" => {
                let _change = self.changes.lock().unwrap();
                store::dispatch(&self.db.lock().unwrap(), method, &p)
            }
            "workspace.delete" => {
                let _change = self.changes.lock().unwrap();
                let workspace = text(&p, "id")?;
                let ids: Vec<_> = self
                    .sessions
                    .lock()
                    .unwrap()
                    .running
                    .iter()
                    .filter(|(_, session)| session.terminal.workspace == workspace)
                    .map(|(id, _)| id.clone())
                    .collect();
                if !ids.is_empty() && p["confirmed_running"] != true {
                    return Err(format!(
                        "workspace has {} running terminals; confirmation required",
                        ids.len()
                    )
                    .into());
                }
                for id in ids {
                    self.close_session(&id)?;
                }
                self.git.lock().unwrap().due.remove(workspace);
                let result = store::dispatch(&self.db.lock().unwrap(), method, &p)?;
                self.emit("workspace.list_changed", json!({"workspace_id":workspace}));
                Ok(result)
            }
            "workspace.create" | "workspace.rename" | "workspace.describe" | "workspace.pin"
            | "workspace.reorder" => {
                let result = store::dispatch(&self.db.lock().unwrap(), method, &p)?;
                self.emit(
                    "workspace.list_changed",
                    json!({"workspace_id":result["workspace"]["id"].as_str().or(p["id"].as_str())}),
                );
                Ok(result)
            }
            "workspace.activate" => {
                let ws = text(&p, "workspace_id")?.to_owned();
                {
                    let db = self.db.lock().unwrap();
                    db.execute(
                        &format!("UPDATE workspaces SET last_active={NOW} WHERE id=?"),
                        [&ws],
                    )?;
                }
                let mut git = self.git.lock().unwrap();
                git.due.remove(&ws);
                git.active = Some(ws);
                Ok(ok)
            }
            "notify.push" => self.notify(p),
            "notify.hide" | "notify.restore" => {
                let result = store::dispatch(&self.db.lock().unwrap(), method, &p)?;
                self.emit("notify.history_changed", p);
                Ok(result)
            }
            "notify.read_batch" | "notify.mark_read" | "notify.clear" => {
                let result = store::dispatch(&self.db.lock().unwrap(), method, &p)?;
                self.emit("notify.read_changed", p);
                Ok(result)
            }
            "input_history.hide" | "input_history.restore" => {
                let result = store::dispatch(&self.db.lock().unwrap(), method, &p)?;
                self.emit("input_history.changed", p);
                Ok(result)
            }
            "conversation.list" | "conversation.resolve" => {
                let workspace = {
                    let db = self.db.lock().unwrap();
                    store::workspace(&db, text(&p, "workspace_id")?)?
                };
                let project = text(&workspace, "path")?;
                let children = p["include_children"].as_bool().unwrap_or(true);
                let mut roots = crate::conversations::Roots::local();
                for (key, path) in crate::account_profiles::local(&p["account_profiles"])? {
                    roots.set_profile(key, path);
                }
                if method == "conversation.resolve" {
                    crate::providers::require_enabled(text(&p, "provider")?)?;
                    crate::conversations::resolve(
                        &roots,
                        project,
                        children,
                        text(&p, "provider")?,
                        text(&p, "id")?,
                    )
                } else {
                    Ok(crate::conversations::list(
                        &roots,
                        project,
                        children,
                        p["refresh"].as_bool().unwrap_or(false),
                    ))
                }
            }
            "reminder.list" => reminders::list(&self.db.lock().unwrap()),
            "reminder.remote_quota" => {
                let workspace = text(&p, "workspace_id")?;
                let sid = text(&p, "session_id")?;
                if !(workspace.starts_with("remote:ssh:")
                    || workspace.starts_with("remote:docker:"))
                    || uuid::Uuid::parse_str(sid).is_err()
                {
                    return Err("invalid remote reminder target".into());
                }
                let notice = serde_json::from_value(p["notice"].clone())?;
                self.register_quota_reminder(workspace, sid, &notice)?;
                Ok(ok)
            }
            "reminder.settings.get" => reminders::settings(&self.db.lock().unwrap()),
            "reminder.save" | "reminder.cancel" | "reminder.delete" | "reminder.settings.save" => {
                let result = {
                    let db = self.db.lock().unwrap();
                    match method {
                        "reminder.save" => reminders::save(&db, &p, chrono::Utc::now().timestamp()),
                        "reminder.cancel" => reminders::cancel(&db, text(&p, "id")?),
                        "reminder.delete" => reminders::delete(&db, text(&p, "id")?),
                        _ => reminders::save_settings(&db, &p),
                    }
                }?;
                self.emit("notify.reminders_changed", json!({}));
                Ok(result)
            }
            "group.create"
            | "group.rename"
            | "group.delete"
            | "session.group.set"
            | "layout.window_finish"
            | "layout.split"
            | "layout.append"
            | "layout.park"
            | "layout.focus"
            | "layout.arrange"
            | "pane.session.bind" => {
                let _change = self.changes.lock().unwrap();
                let workspace_id = if method == "group.rename" || method == "group.delete" {
                    self.db.lock().unwrap().query_row(
                        "SELECT workspace_id FROM pane_groups WHERE id=?",
                        [text(&p, "group_id")?],
                        |row| row.get::<_, String>(0),
                    )?
                } else {
                    text(&p, "workspace_id")?.to_owned()
                };
                let result = store::dispatch(&self.db.lock().unwrap(), method, &p)?;
                self.emit(
                    "workspace.structure_changed",
                    json!({"workspace_id":workspace_id,"change":method,"pane_id":p["pane_id"],"pane_ids":result["pane_ids"]}),
                );
                Ok(result)
            }
            "task_changes.settings"
            | "task_changes.list"
            | "task_changes.summary"
            | "task_changes.diff"
            | "task_changes.review"
            | "task_changes.worktree"
            | "task_changes.restore" => {
                crate::task_changes::service::rpc(self.as_ref(), method, &p)
            }
            _ => store::dispatch(&self.db.lock().unwrap(), method, &p),
        }
    }

    fn terminal(&self, id: &str) -> Result<Arc<Terminal>> {
        self.sessions
            .lock()
            .unwrap()
            .running
            .get(id)
            .map(|item| Arc::clone(&item.terminal))
            .ok_or_else(|| format!("PTY session not attached: {id}").into())
    }

    fn start_session(self: &Arc<Self>, p: &Value) -> Result<Value> {
        let _change = self.changes.lock().unwrap();
        {
            let r = self.runtime.lock().unwrap();
            if r.stopping || r.prepare_until.is_some() {
                return Err("runtime is preparing to stop".into());
            }
        }
        let workspace = text(p, "workspace_id")?;
        let cmd = text(p, "cmd")?;
        let name = cmd
            .trim()
            .trim_matches('"')
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let tool = name
            .rsplit_once('.')
            .filter(|(_, ext)| matches!(*ext, "exe" | "cmd" | "bat" | "ps1"))
            .map_or(name.as_str(), |(stem, _)| stem);
        crate::providers::require_enabled(tool)?;
        let args: Vec<String> = match p.get("args") {
            Some(value) => serde_json::from_value(value.clone())?,
            None => Vec::new(),
        };
        let row = store::workspace(&self.db.lock().unwrap(), workspace)?;
        let cwd = store::path(p["cwd"].as_str().unwrap_or(text(&row, "path")?))?;
        let session_id = id();
        let hook_token = id();
        let hook_pipe = self.hook_pipe.lock().unwrap().clone();
        let spawned = Spawned::new(
            cmd,
            &args,
            &cwd,
            workspace,
            &session_id,
            &hook_token,
            &hook_pipe,
            &crate::account_profiles::local(&p["account_profiles"])?,
        )?;
        let pid = spawned.terminal.pid;
        let inserted = self.db.lock().unwrap().execute(
            &format!("INSERT INTO sessions(id,workspace_id,pid,status,started_at,spawn_cmd,spawn_args,spawn_cwd)
                      VALUES(?,?,?,'running',{NOW},?,?,?)"),
            params![session_id,workspace,pid,cmd,serde_json::to_string(&args)?,cwd.to_string_lossy()],
        );
        if let Err(error) = inserted {
            spawned.terminal.close();
            return Err(error.into());
        }
        self.sessions.lock().unwrap().running.insert(
            session_id.clone(),
            LiveSession {
                terminal: Arc::clone(&spawned.terminal),
                detector: Conversation::new(cmd, &args),
                account_profiles: p["account_profiles"].clone(),
                prompt_agent: PromptAgent::from_program(cmd),
                quota: LimitDetector::new(cmd, &args),
                hook_token,
                hook_anchor: None,
                history_acks: SubmissionAcks::default(),
                last_enter: None,
                paste_interrupted: None,
            },
        );
        self.emit(
            "session.state_changed",
            json!({"session_id":session_id,"workspace_id":workspace,"pid":pid,"status":"running"}),
        );
        let output_core = Arc::downgrade(self);
        let output_id = session_id.clone();
        let ws = workspace.to_owned();
        let exit_core = Arc::downgrade(self);
        let exit_id = session_id.clone();
        spawned.run(
            move |output, end| {
                if let Some(core) = output_core.upgrade() {
                    core.handle_output(&output_id, &ws, output, end);
                }
            },
            move |code| {
                if let Some(core) = exit_core.upgrade() {
                    core.handle_exit(&exit_id, code);
                }
            },
        );
        Ok(json!({"session":{"session_id":session_id,"pid":pid,"status":"running"}}))
    }

    fn handle_output(&self, sid: &str, workspace: &str, output: String, end: usize) {
        self.git.lock().unwrap().terminal_activity = Some(Instant::now());
        self.emit(
            "session.output",
            json!({"session_id":sid,"workspace_id":workspace,"output":output,"end_offset":end}),
        );
        let result = self
            .sessions
            .lock()
            .unwrap()
            .running
            .get_mut(sid)
            .map(|session| {
                session.quota.output(&output, Instant::now());
                let (notice, resume) = session.detector.output(&output);
                let prompt = session
                    .terminal
                    .history
                    .lock()
                    .unwrap()
                    .agent_prompt_state(session.prompt_agent);
                let screen_notice = session.detector.observe_screen(prompt);
                (notice.or(screen_notice), resume)
            });
        self.publish_agent(sid);
        if let Some((notice, resume)) = result {
            if let Some(resume) = resume {
                let _ = self.record_resume(sid, workspace, resume);
            }
            if let Some(notice) = notice {
                let _ = self.announce(sid, workspace, notice);
            }
        }
        if let Some(token) = missing_conversation(&output) {
            let deleted = self
                .db
                .lock()
                .unwrap()
                .execute(
                    "DELETE FROM ai_sessions WHERE workspace_id=? AND resume_cmd LIKE ?",
                    params![workspace, format!("%{token}%")],
                )
                .ok()
                .filter(|count| *count > 0);
            if let Some(deleted) = deleted {
                self.emit(
                    "ai.session.deleted",
                    json!({"workspace_id":workspace,"token":token,"deleted":deleted}),
                );
            }
        }
    }

    fn refresh_git(&self) -> Result<()> {
        if self.runtime.lock().unwrap().clients.is_empty() {
            return Ok(());
        }
        let now = Instant::now();
        let active = {
            let git = self.git.lock().unwrap();
            if git.terminal_activity.is_some_and(|time| {
                now.saturating_duration_since(time) < Duration::from_millis(1500)
            }) {
                return Ok(());
            }
            git.active.clone()
        };
        let candidates = store::rows(
            &self.db.lock().unwrap(),
            "SELECT id,path FROM workspaces ORDER BY (id=?1) DESC,pinned DESC,sort_order",
            [active.as_deref()],
        )?;
        let candidate = {
            let mut git = self.git.lock().unwrap();
            let item = candidates.into_iter().find(|row| {
                row["id"]
                    .as_str()
                    .is_some_and(|id| git.due.get(id).is_none_or(|due| *due <= now))
            });
            if let Some(item) = &item {
                let id = text(item, "id")?;
                let secs = if active.as_deref() == Some(id) { 8 } else { 45 };
                git.due.insert(id.into(), now + Duration::from_secs(secs));
            }
            item
        };
        let Some(candidate) = candidate else {
            return Ok(());
        };
        let path = Path::new(text(&candidate, "path")?);
        let branch = hidden_command("git")
            .args(["rev-parse", "--abbrev-ref", "HEAD"])
            .current_dir(path)
            .output()
            .ok()
            .filter(|result| result.status.success())
            .map(|result| String::from_utf8_lossy(&result.stdout).trim().to_owned());
        let dirty = branch.is_some()
            && hidden_command("git")
                .args(["status", "--porcelain", "-uno"])
                .current_dir(path)
                .output()
                .is_ok_and(|result| result.status.success() && !result.stdout.is_empty());
        self.db.lock().unwrap().execute(
            "UPDATE workspaces SET branch=?,dirty=? WHERE id=?",
            params![branch, dirty, text(&candidate, "id")?],
        )?;
        Ok(())
    }

    fn handle_exit(&self, sid: &str, code: u32) {
        let session = {
            let mut sessions = self.sessions.lock().unwrap();
            let Some(session) = sessions.running.remove(sid) else {
                return;
            };
            sessions.recent.push_back((
                sid.into(),
                Arc::clone(&session.terminal.history),
                Instant::now(),
            ));
            if sessions.recent.len() > 8 {
                sessions.recent.pop_front();
            }
            session
        };
        let _ = self
            .db
            .lock()
            .unwrap()
            .execute("DELETE FROM hidden_sessions WHERE session_id=?", [sid]);
        let status = if code == 0 { "exited" } else { "failed" };
        let _ = self.db.lock().unwrap().execute(
            &format!("UPDATE sessions SET status=?,exit_code=?,ended_at={NOW} WHERE id=?"),
            params![status, code, sid],
        );
        let _ = followups::fail_session(
            &self.db.lock().unwrap(),
            sid,
            chrono::Utc::now().timestamp(),
        );
        let end = session.terminal.history.lock().unwrap().end_offset();
        self.interrupt_tasks(sid, Some(&session.terminal.workspace));
        self.emit_exit(sid, Some(&session.terminal.workspace), status, code, end);
    }

    fn close_panes(&self, request: &Value) -> Result<Value> {
        const CHANGED: &str = "The terminal list changed. Review the selection again.";
        let _change = self.changes.lock().unwrap();
        let workspace = text(request, "workspace_id")?;
        let targets = request["targets"]
            .as_array()
            .filter(|items| !items.is_empty())
            .ok_or("missing terminal selection")?;
        let mut pane_ids = HashSet::new();
        let mut hidden_ids = HashSet::new();
        let mut sessions = HashSet::new();
        let (layout, focus, running) = {
            let db = self.db.lock().unwrap();
            let mut layout = store::window_layout(&db, workspace, request)?;
            for target in targets {
                let id = text(target, "id")?;
                let expected = target.get("session_id").ok_or(CHANGED)?;
                let actual: Option<String> = if target["hidden"] == true {
                    hidden_ids.insert(id);
                    Some(
                        db.query_row(
                            "SELECT session_id FROM hidden_sessions WHERE workspace_id=? AND id=?",
                            params![workspace, id],
                            |row| row.get(0),
                        )
                        .optional()?
                        .ok_or(CHANGED)?,
                    )
                } else {
                    pane_ids.insert(id);
                    db.query_row(
                        "SELECT session_id FROM pane_session_bindings WHERE workspace_id=? AND pane_id=?",
                        params![workspace, id], |row| row.get(0),
                    ).optional()?
                };
                if *expected != json!(actual) {
                    return Err(CHANGED.into());
                }
                if let Some(sid) = actual {
                    sessions.insert(sid);
                }
            }
            let focus = layout.close_many(&pane_ids).map_err(|_| CHANGED)?;
            let mut running = Vec::new();
            for sid in sessions {
                let live = db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=? AND workspace_id=? AND status='running')",
                    params![sid, workspace], |row| row.get::<_, bool>(0),
                )?;
                if !live {
                    continue;
                }
                let mut statement = db.prepare_cached(
                    "SELECT pane_id FROM pane_session_bindings WHERE workspace_id=?1 AND session_id=?2
                     UNION ALL SELECT id FROM hidden_sessions WHERE workspace_id=?1 AND session_id=?2",
                )?;
                for reference in
                    statement.query_map(params![workspace, sid], |row| row.get::<_, String>(0))?
                {
                    let reference = reference?;
                    if !pane_ids.contains(reference.as_str())
                        && !hidden_ids.contains(reference.as_str())
                    {
                        return Err("A selected session is also open in another pane. Select all of its panes to close it.".into());
                    }
                }
                running.push(sid);
            }
            (layout, focus, running)
        };
        for sid in running {
            self.close_session(&sid)?;
        }
        {
            let db = self.db.lock().unwrap();
            let tx = db.unchecked_transaction()?;
            for id in &pane_ids {
                tx.execute(
                    "DELETE FROM pane_session_bindings WHERE workspace_id=? AND pane_id=?",
                    params![workspace, id],
                )?;
            }
            for id in hidden_ids {
                tx.execute(
                    "DELETE FROM hidden_sessions WHERE workspace_id=? AND id=?",
                    params![workspace, id],
                )?;
            }
            if !pane_ids.is_empty() {
                store::save_window_layout(&tx, workspace, request, &layout)?;
            }
            tx.commit()?;
        }
        self.emit(
            "workspace.structure_changed",
            json!({"workspace_id":workspace,"change":"layout.close_many"}),
        );
        Ok(json!({"focus_pane_id":focus}))
    }

    fn close_session(&self, sid: &str) -> Result<()> {
        self.close_session_with_binding(sid, false)
    }

    fn close_session_with_binding(&self, sid: &str, keep_binding: bool) -> Result<()> {
        let session = {
            let mut sessions = self.sessions.lock().unwrap();
            sessions.recent.retain(|(key, _, _)| key != sid);
            sessions.running.remove(sid)
        };
        if let Some(session) = &session {
            session.terminal.close();
        }
        {
            let db = self.db.lock().unwrap();
            let tx = db.unchecked_transaction()?;
            tx.execute("DELETE FROM hidden_sessions WHERE session_id=?", [sid])?;
            tx.execute(
                &format!(
                    "UPDATE sessions SET status='exited',exit_code=0,ended_at={NOW} WHERE id=?"
                ),
                [sid],
            )?;
            if !keep_binding {
                tx.execute(
                    "DELETE FROM pane_session_bindings WHERE session_id=?",
                    [sid],
                )?;
            }
            tx.commit()?;
        }
        followups::fail_session(
            &self.db.lock().unwrap(),
            sid,
            chrono::Utc::now().timestamp(),
        )?;
        self.interrupt_tasks(
            sid,
            session
                .as_ref()
                .map(|session| session.terminal.workspace.as_str()),
        );
        self.emit_exit(
            sid,
            session
                .as_ref()
                .map(|session| session.terminal.workspace.as_str()),
            "exited",
            0,
            0,
        );
        Ok(())
    }

    /// The terminal's agent signals ended; unfinished requests become unknown.
    fn interrupt_tasks(&self, sid: &str, workspace: Option<&str>) {
        let changed = task_history::interrupted(&self.db.lock().unwrap(), sid, None);
        if changed.unwrap_or(false) {
            self.emit(
                "input_history.changed",
                json!({"workspace_id":workspace,"session_id":sid}),
            );
        }
    }

    fn emit_exit(&self, sid: &str, workspace: Option<&str>, status: &str, code: u32, end: usize) {
        self.emit(
            "session.state_changed",
            json!({"session_id":sid,"workspace_id":workspace,"status":status,"exit_code":code,"end_offset":end}),
        );
        self.emit(
            "session.exit",
            json!({"session_id":sid,"workspace_id":workspace,"exit_code":code,"end_offset":end}),
        );
        self.emit(
            "followup.changed",
            json!({"workspace_id":workspace,"session_id":sid}),
        );
    }

    fn record_resume(&self, sid: &str, workspace: &str, marker: Resume) -> Result<()> {
        let db = self.db.lock().unwrap();
        let existing = store::row(
            &db,
            "SELECT id FROM ai_sessions WHERE workspace_id=? AND resume_cmd=?",
            params![workspace, marker.cmd],
        )?;
        let id = existing["id"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(id);
        db.execute(
            &format!("INSERT INTO ai_sessions(id,workspace_id,pty_session_id,tool,resume_cmd,cwd,detected_at)
                VALUES(?,?,?,?,?,(SELECT spawn_cwd FROM sessions WHERE id=?),{NOW})
                ON CONFLICT(id) DO UPDATE SET detected_at=excluded.detected_at,cwd=excluded.cwd"),
            params![id,workspace,sid,marker.tool,marker.cmd,sid],
        )?;
        Ok(())
    }

    fn publish_agent(&self, sid: &str) {
        let update = {
            let mut sessions = self.sessions.lock().unwrap();
            sessions.running.get_mut(sid).and_then(|live| {
                live.detector.take_update().map(|mut state| {
                    state["session_id"] = json!(sid);
                    state["workspace_id"] = json!(live.terminal.workspace);
                    state
                })
            })
        };
        if let Some(update) = update {
            self.emit("session.agent_changed", update);
        }
    }

    fn check_idle(&self) {
        self.tick_reminders();
        self.tick_followups();
        self.sessions
            .lock()
            .unwrap()
            .recent
            .retain(|(_, _, time)| time.elapsed() < Duration::from_secs(30));
        let notices: Vec<_> = self
            .sessions
            .lock()
            .unwrap()
            .running
            .iter_mut()
            .filter_map(|(sid, session)| {
                session
                    .detector
                    .idle()
                    .map(|notice| (sid.clone(), session.terminal.workspace.clone(), notice))
            })
            .collect();
        let ids: Vec<_> = self
            .sessions
            .lock()
            .unwrap()
            .running
            .keys()
            .cloned()
            .collect();
        for sid in ids {
            self.publish_agent(&sid);
        }
        for (sid, workspace, notice) in notices {
            let _ = self.announce(&sid, &workspace, notice);
        }
    }

    fn tick_followups(&self) {
        {
            let mut last = self.followup_tick.lock().unwrap();
            if last.is_some_and(|at| at.elapsed() < Duration::from_secs(2)) {
                return;
            }
            *last = Some(Instant::now());
        }
        let now = chrono::Utc::now().timestamp();
        let exited: Vec<_> = {
            let mut sessions = self.sessions.lock().unwrap();
            sessions
                .running
                .iter_mut()
                .filter_map(|(sid, live)| {
                    let anchor = live.hook_anchor?;
                    if crate::platform::process_identity(anchor.0)
                        .is_some_and(|p| p.started == anchor.1)
                        && crate::platform::process_descends_from(anchor.0, live.terminal.pid)
                    {
                        return None;
                    }
                    live.hook_anchor = None;
                    live.history_acks.clear();
                    live.detector.hook_process_gone();
                    Some((sid.clone(), live.terminal.workspace.clone()))
                })
                .collect()
        };
        for (sid, workspace) in exited {
            self.interrupt_tasks(&sid, Some(&workspace));
            if let Err(err) = followups::fail_agent(&self.db.lock().unwrap(), &sid, now) {
                crate::platform::log_failure(crate::platform::Failure::FollowupAgentExit, &err);
            }
            self.publish_agent(&sid);
            self.emit(
                "followup.changed",
                json!({"workspace_id":workspace,"session_id":sid}),
            );
        }
        let pending_terminal =
            followups::pending_terminal(&self.db.lock().unwrap()).unwrap_or_default();
        for row in pending_terminal {
            let Some(sid) = row["session_id"].as_str() else {
                continue;
            };
            let Some(pid) = row["anchor_pid"].as_u64().map(|n| n as u32) else {
                continue;
            };
            let Some(started) = row["anchor_started"].as_u64() else {
                continue;
            };
            let root = self
                .sessions
                .lock()
                .unwrap()
                .running
                .get(sid)
                .map(|live| live.terminal.pid);
            let alive = root.is_some_and(|root| {
                crate::platform::process_identity(pid).is_some_and(|p| p.started == started)
                    && crate::platform::process_descends_from(pid, root)
            });
            if !alive
                && followups::fail_pending(
                    &self.db.lock().unwrap(),
                    row["id"].as_str().unwrap_or(""),
                    "target agent process exited",
                    now,
                )
                .unwrap_or(false)
            {
                self.emit(
                    "followup.changed",
                    json!({"workspace_id":row["workspace_id"],"session_id":sid,"id":row["id"]}),
                );
            }
        }
        let due = match followups::due(&self.db.lock().unwrap(), now) {
            Ok(rows) => rows,
            Err(err) => {
                crate::platform::log_failure(crate::platform::Failure::FollowupQuery, &err);
                return;
            }
        };
        for row in due {
            if let Err(err) = self.deliver_followup(&row, now, false) {
                crate::platform::log_failure(crate::platform::Failure::FollowupDelivery, &err);
            }
        }
    }

    fn deliver_followup(&self, row: &Value, now: i64, force: bool) -> Result<()> {
        let id = text(row, "id")?;
        let sid = text(row, "session_id")?;
        let provider = text(row, "provider")?;
        let agent_id = text(row, "agent_id")?;
        let anchor = (
            row["anchor_pid"].as_u64().ok_or("invalid anchor PID")? as u32,
            row["anchor_started"]
                .as_u64()
                .ok_or("invalid anchor start")?,
        );
        let delivery_mode = text(row, "delivery_mode")?;
        let terminal_mode = provider == "terminal";
        let completion_after = row["completion_after"]
            .as_u64()
            .ok_or("invalid completion boundary")?;
        let _change = self.changes.lock().unwrap();
        let mut sessions = self.sessions.lock().unwrap();
        let Some(live) = sessions.running.get_mut(sid) else {
            self.fail_followup(
                id,
                row["workspace_id"].as_str(),
                "target session ended",
                now,
            )?;
            return Ok(());
        };
        if live.paste_interrupted.is_some() {
            return Ok(());
        }
        let bound = if terminal_mode {
            crate::platform::terminal_agent_anchor(live.terminal.pid) == Some(anchor)
                && !live.detector.snapshot()["hook"]["active"]
                    .as_bool()
                    .unwrap_or(false)
        } else {
            live.hook_anchor == Some(anchor)
                && live.detector.hook_binding() == Some((provider, agent_id))
        };
        if !bound {
            self.fail_followup(
                id,
                row["workspace_id"].as_str(),
                "target agent changed",
                now,
            )?;
            return Ok(());
        }
        let root_pid = live.terminal.pid;
        let alive = || {
            crate::platform::process_identity(anchor.0).is_some_and(|p| p.started == anchor.1)
                && crate::platform::process_descends_from(anchor.0, root_pid)
        };
        if !alive() {
            self.fail_followup(
                id,
                row["workspace_id"].as_str(),
                "target agent process exited",
                now,
            )?;
            return Ok(());
        }
        if terminal_mode {
            let detected = crate::platform::process_identity(anchor.0)
                .map_or(PromptAgent::Unknown, |identity| identity.prompt_agent());
            if detected != PromptAgent::Unknown && detected != live.prompt_agent {
                live.prompt_agent = detected;
                let state = live
                    .terminal
                    .history
                    .lock()
                    .unwrap()
                    .agent_prompt_state(detected);
                live.detector.observe_screen(state);
            }
        }
        let ready = if terminal_mode {
            live.detector.terminal_ready()
        } else {
            live.detector.hook_ready(provider, agent_id)
        };
        if !force && !ready {
            return Ok(());
        }
        // A Stop hook can arrive while the user is typing directly into the CLI.
        let wait_for_empty = !force && delivery_mode == "when_ready";
        if wait_for_empty {
            let state = live
                .terminal
                .history
                .lock()
                .unwrap()
                .agent_prompt_state(live.prompt_agent);
            if !can_paste_queued_prompt(state) {
                return Ok(());
            }
        }
        if !force
            && delivery_mode == "after_completion"
            && (if terminal_mode {
                live.detector.terminal_completed_count()
            } else {
                live.detector.hook_completed_count()
            }) <= completion_after
        {
            return Ok(());
        }
        if !live.terminal.history.lock().unwrap().bracketed_paste() {
            self.fail_followup(
                id,
                row["workspace_id"].as_str(),
                "agent did not enable bracketed paste",
                now,
            )?;
            return Ok(());
        }
        let claimed = if force {
            followups::claim_now(&self.db.lock().unwrap(), id, now)?
        } else {
            followups::claim(&self.db.lock().unwrap(), id, now)?
        };
        if !claimed {
            return Ok(());
        }
        let prompt = text(row, "prompt")?;
        let terminal = Arc::clone(&live.terminal);
        let prompt_agent = live.prompt_agent;
        let prompt_state = || {
            terminal
                .history
                .lock()
                .unwrap()
                .agent_prompt_state(prompt_agent)
        };
        let state = prompt_state();
        let has_draft = !wait_for_empty && terminal_mode && state.visible && !state.empty;
        let clear_key = if has_draft {
            Some(prompt_agent.clear_draft())
        } else {
            None
        };
        drop(sessions);
        let cleared = if let Some(key) = clear_key {
            if let Err(err) = terminal.write(key) {
                Err(format!("draft clear failed: {err}"))
            } else {
                let deadline = Instant::now() + Duration::from_secs(2);
                loop {
                    if !alive() {
                        break Err("agent exited while clearing draft".to_owned());
                    }
                    if prompt_state().empty {
                        break Ok(());
                    }
                    if Instant::now() >= deadline {
                        break Err(
                            "터미널의 기존 초안이 남아 있습니다. 내용을 확인한 뒤 다시 보내세요."
                                .to_owned(),
                        );
                    }
                    thread::sleep(Duration::from_millis(30));
                }
            }
        } else {
            Ok(())
        };
        let mut enter_offset = None;
        let finish = |sent: bool, result: &str| {
            followups::finish(
                &self.db.lock().unwrap(),
                id,
                sent,
                result,
                chrono::Utc::now().timestamp(),
                prompt_agent.id(),
            )
        };
        let sent_result = if !terminal_mode {
            "submitted; awaiting agent hook"
        } else if force {
            "submitted immediately by user; agent acceptance is unconfirmed"
        } else {
            "submitted after terminal readiness"
        };
        let mut finished = None;
        let outcome = if let Err(err) = cleared {
            Err(err)
        } else if !alive()
            || (wait_for_empty && !can_paste_queued_prompt(prompt_state()))
            || (!wait_for_empty && terminal_mode && (!force || has_draft) && !prompt_state().empty)
        {
            Err("agent prompt was not empty before paste".into())
        } else if let Err(err) = terminal.write(&format!("\x1b[200~{prompt}\x1b[201~")) {
            Err(format!("paste failed: {err}"))
        } else {
            let image_prompt = prompt.contains(r".wincmux\input-assets\images\")
                || prompt.contains(".wincmux/input-assets/images/");
            let minimum = if image_prompt && prompt_agent == PromptAgent::Codex {
                800
            } else {
                350
            };
            let needs_echo = prompt_agent.needs_draft_echo();
            // Let other terminals and the user's keyboard proceed during slow redraws.
            if let Some(live) = self.sessions.lock().unwrap().running.get_mut(sid) {
                live.paste_interrupted = Some(false);
            }
            drop(_change);
            let started = Instant::now();
            let mut echo = crate::screen::DraftEcho::default();
            let settled = loop {
                thread::sleep(Duration::from_millis(40));
                if !self
                    .sessions
                    .lock()
                    .unwrap()
                    .running
                    .get(sid)
                    .is_some_and(|live| {
                        Arc::ptr_eq(&live.terminal, &terminal)
                            && live.paste_interrupted == Some(false)
                    })
                {
                    break false;
                }
                let ready = !needs_echo || echo.settled(prompt_state(), Instant::now());
                if ready && started.elapsed() >= Duration::from_millis(minimum) {
                    break true;
                }
                if started.elapsed() >= Duration::from_secs(5) {
                    break false;
                }
            };
            let _change = self.changes.lock().unwrap();
            let mut sessions = self.sessions.lock().unwrap();
            let interrupted = sessions
                .running
                .get_mut(sid)
                .filter(|live| Arc::ptr_eq(&live.terminal, &terminal))
                .and_then(|live| live.paste_interrupted.take());
            let valid = settled
                && interrupted == Some(false)
                && alive()
                && (!needs_echo || echo.settled(prompt_state(), Instant::now()))
                && sessions.running.get(sid).is_some_and(|live| {
                    Arc::ptr_eq(&live.terminal, &terminal)
                        && (if terminal_mode {
                            crate::platform::terminal_agent_anchor(live.terminal.pid)
                                == Some(anchor)
                                && (force || live.detector.terminal_pasted_followup_can_submit())
                        } else {
                            live.hook_anchor == Some(anchor)
                                && (force || live.detector.hook_submit_state(provider, agent_id))
                        })
                        && (force
                            || delivery_mode != "after_completion"
                            || (if terminal_mode {
                                live.detector.terminal_completed_count()
                            } else {
                                live.detector.hook_completed_count()
                            }) > completion_after)
                        && live.terminal.history.lock().unwrap().bracketed_paste()
                });
            if interrupted == Some(true) {
                Err("input interrupted the paste; check the terminal before retrying".into())
            } else if interrupted.is_some() && !settled {
                Err("draft echo not confirmed; check the terminal before retrying".into())
            } else if !valid {
                Err("terminal state changed after paste; check its draft before retrying".into())
            } else {
                enter_offset = Some(terminal.history.lock().unwrap().mark_input());
                let result = terminal
                    .write("\r")
                    .map_err(|err| format!("submit uncertain: {err}"));
                if result.is_ok() {
                    // The provider hook takes the sessions lock: the history row
                    // and its receipt are both in place before it can look.
                    let saved = finish(true, sent_result);
                    let stored = saved.is_ok();
                    finished = Some(saved);
                    if let Some(live) = sessions.running.get_mut(sid) {
                        let conversation = if terminal_mode { "" } else { agent_id };
                        let link = stored.then(|| format!("followup:{id}"));
                        live.history_acks
                            .expect(prompt, link.as_deref(), conversation);
                        if terminal_mode {
                            live.detector.scheduled_terminal_input();
                        } else {
                            live.detector.scheduled_input();
                        }
                        if !force {
                            live.detector.note_managed_request(prompt);
                        }
                    }
                }
                result
            }
        };
        finished.unwrap_or_else(|| match &outcome {
            Ok(()) => finish(true, sent_result),
            Err(reason) => finish(false, reason),
        })?;
        if let (true, Some(offset)) = (outcome.is_ok(), enter_offset) {
            let _ = input_history::bind_output_offset(
                &self.db.lock().unwrap(),
                &format!("followup:{id}"),
                offset,
            );
        }
        if outcome.is_ok() {
            let profiles = self
                .sessions
                .lock()
                .unwrap()
                .running
                .get(sid)
                .map(|live| live.account_profiles.clone());
            if let Some(profiles) = profiles {
                let _ = input_history::bind_profile(
                    &self.db.lock().unwrap(),
                    &format!("followup:{id}"),
                    &profiles,
                );
            }
        }
        self.publish_agent(sid);
        self.emit(
            "followup.changed",
            json!({"workspace_id":row["workspace_id"],"session_id":sid,"id":id}),
        );
        Ok(())
    }

    fn fail_followup(
        &self,
        id: &str,
        workspace: Option<&str>,
        reason: &str,
        now: i64,
    ) -> Result<()> {
        let db = self.db.lock().unwrap();
        if followups::claim(&db, id, now)? {
            followups::finish(&db, id, false, reason, now, "")?;
            self.emit(
                "followup.changed",
                json!({"workspace_id":workspace,"id":id}),
            );
        }
        Ok(())
    }

    fn tick_reminders(&self) {
        let candidates: Vec<_> = self
            .sessions
            .lock()
            .unwrap()
            .running
            .iter_mut()
            .filter_map(|(sid, live)| {
                live.quota
                    .poll(Instant::now())
                    .map(|notice| (sid.clone(), live.terminal.workspace.clone(), notice))
            })
            .collect();
        for (sid, workspace, notice) in candidates {
            if let Err(err) = self.register_quota_reminder(&workspace, &sid, &notice) {
                crate::platform::log_failure(crate::platform::Failure::QuotaReminder, &err);
                if let Some(live) = self.sessions.lock().unwrap().running.get_mut(&sid) {
                    live.quota.retry(notice);
                }
            }
        }
        let (pending_delivery, changed) = {
            let db = self.db.lock().unwrap();
            match reminders::fire_due(&db, chrono::Utc::now().timestamp()) {
                Ok(mut due) => {
                    let changed = !due.is_empty();
                    due.extend(store::rows(&db,"SELECT * FROM notifications WHERE kind='reminder_due' AND delivered_at IS NULL AND suppressed=0 AND hidden_by IS NULL ORDER BY created_at DESC LIMIT 300",[]).unwrap_or_default());
                    (due, changed)
                }
                Err(err) => {
                    crate::platform::log_failure(crate::platform::Failure::ReminderScheduler, &err);
                    (Vec::new(), false)
                }
            }
        };
        if changed {
            self.emit("notify.reminders_changed", json!({}));
        }
        for notification in pending_delivery {
            let Some(id) = notification["id"].as_str() else {
                continue;
            };
            if self
                .reminder_delivery_seen
                .lock()
                .unwrap()
                .insert(id.to_owned())
            {
                self.emit("notify.created",json!({"workspace_id":notification["workspace_id"],"session_id":notification["session_id"],"notification":notification}));
            }
        }
    }

    fn register_quota_reminder(
        &self,
        workspace: &str,
        sid: &str,
        notice: &reminders::QuotaNotice,
    ) -> Result<()> {
        let notification = reminders::register_auto(
            &self.db.lock().unwrap(),
            workspace,
            sid,
            notice,
            chrono::Utc::now().timestamp(),
        )?;
        if let Some(notification) = notification {
            self.emit("notify.created", json!({"workspace_id":notification["workspace_id"],"session_id":notification["session_id"],"notification":notification}));
            self.emit("notify.reminders_changed", json!({}));
        }
        Ok(())
    }

    fn announce(&self, sid: &str, workspace: &str, mut notice: Notice) -> Result<Value> {
        let target = self
            .sessions
            .lock()
            .unwrap()
            .running
            .get(sid)
            .and_then(|live| {
                let detector = live.detector.snapshot();
                let provider = &detector["work_provider"];
                if matches!(notice.kind, "task_done" | "agent_error") {
                    let tool = provider
                        .as_str()
                        .or_else(|| {
                            let known = live.prompt_agent.id();
                            if !known.is_empty() {
                                return Some(known);
                            }
                            crate::platform::terminal_agent_anchor(live.terminal.pid)
                                .and_then(|(pid, _)| crate::platform::process_identity(pid))
                                .map(|identity| identity.prompt_agent().id())
                        })
                        .unwrap_or_default();
                    notice.identify_agent(tool);
                }
                store::resume_context(
                    provider,
                    &detector["conversation_id"],
                    &live.account_profiles[provider.as_str().unwrap_or_default()],
                )
            });
        notice.identify_agent("");
        self.notify(json!({"workspace_id":workspace,"session_id":sid,"title":notice.title,"body":notice.body,
            "task_report":notice.task_report,"resume_context":target,"kind":notice.kind,"source_kind":notice.source,"source":format!("core-{}",notice.source),
            "level":if notice.kind == "task_done" {"success"} else if notice.kind == "agent_error" {"error"} else {"info"},
            "dedup_key":format!("{sid}|{}|{}",notice.kind,notice.key)}))
    }

    fn notify(&self, params: Value) -> Result<Value> {
        let (notification, deduped) = store::add_notification(&self.db.lock().unwrap(), &params)?;
        if !deduped {
            self.emit("notify.created",json!({"notification":notification,"workspace_id":notification["workspace_id"],"session_id":notification["session_id"]}));
        }
        Ok(json!({"notification":notification,"deduped":deduped}))
    }

    pub fn close_all(&self) {
        let ids: Vec<_> = self
            .sessions
            .lock()
            .unwrap()
            .running
            .keys()
            .cloned()
            .collect();
        for sid in ids {
            let _ = self.close_session_with_binding(&sid, true);
        }
    }
}

fn dimension(p: &Value, key: &str) -> Result<u16> {
    let n = p[key]
        .as_u64()
        .filter(|n| (1..=32767).contains(n))
        .ok_or("invalid PTY dimensions")?;
    Ok(n as u16)
}

pub fn git_info(path: &Path) -> Value {
    let run = |args: &[&str]| hidden_command("git").args(args).current_dir(path).output();
    let branch = run(&["rev-parse", "--abbrev-ref", "HEAD"]);
    let branch_text = branch
        .as_ref()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned());
    if branch_text.is_none() {
        let error = match branch {
            Ok(out) => String::from_utf8_lossy(&out.stderr).trim().to_owned(),
            Err(err) => err.to_string(),
        };
        return json!({"branch":null,"dirty_files":[],"recent_commits":[],"debug_error":error});
    }
    let lines = |args: &[&str]| {
        run(args)
            .ok()
            .filter(|out| out.status.success())
            .map(|out| {
                String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    };
    json!({"branch":branch_text,"dirty_files":lines(&["status","--short"]),"recent_commits":lines(&["log","--oneline","-8"]),"debug_error":null})
}

fn can_paste_queued_prompt(state: crate::screen::PromptState) -> bool {
    state.visible && state.empty
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn queued_paste_rechecks_cli_draft_after_readiness() {
        let mut screen = crate::screen::Screen::default();
        let can_send = |s: &crate::screen::Screen| {
            can_paste_queued_prompt(s.agent_prompt_state(PromptAgent::Claude))
        };
        assert!(!can_send(&screen));
        screen.process("\x1b[?2004hClaude Code v2.1.326\x1b[10;1H────────────────────\x1b[11;1H❯ \x1b[12;1H────────────────────\x1b[11;3H");
        assert!(can_send(&screen));
        screen.process("existing draft");
        assert!(!can_send(&screen));
    }

    #[test]
    fn emit_delivers_in_order_prunes_dead_and_ignores_no_listeners() -> Result<()> {
        let core = Core::new(Path::new(":memory:"))?;
        core.emit("session.output", json!({"output":"nobody"}));
        let log = Arc::new(Mutex::new(Vec::new()));
        let sink = |name: &'static str, alive: bool| -> Sink {
            let log = Arc::clone(&log);
            Arc::new(move |event: Value| {
                log.lock()
                    .unwrap()
                    .push((name, event["params"]["n"].clone()));
                alive
            })
        };
        core.subscribe(Filter::default(), sink("first", true));
        let last = core.subscribe(Filter::default(), sink("last", false));
        core.emit("session.output", json!({"n":1}));
        core.emit("session.output", json!({"n":2}));
        let seen = log.lock().unwrap().clone();
        assert_eq!(seen.len(), 3); // first x2, last x1 then pruned
        assert_eq!(seen[0].1, json!(1));
        assert!(!core.subscribers.lock().unwrap().contains_key(&last));
        Ok(())
    }

    #[test]
    fn mcp_development_folder_can_be_set_and_reset() -> Result<()> {
        let core = Core::new(Path::new(":memory:"))?;
        let initial = core.rpc("mcp.settings.get", json!({}))?;
        assert_eq!(
            initial["development_folder"],
            crate::platform::documents_folder()
                .join("WinCMux MCP Development")
                .to_string_lossy()
                .as_ref()
        );
        let folder = std::env::current_dir()?;
        core.rpc("mcp.settings.save", json!({"development_folder":folder}))?;
        let saved = core.rpc("mcp.settings.get", json!({}))?;
        assert_eq!(
            saved["development_folder"],
            folder.to_string_lossy().as_ref()
        );
        assert!(core
            .rpc(
                "mcp.settings.save",
                json!({"development_folder":folder.join("not-a-real-folder")})
            )
            .is_err());
        core.rpc("mcp.settings.save", json!({"development_folder":""}))?;
        assert_eq!(
            core.rpc("mcp.settings.get", json!({}))?["development_folder"],
            initial["development_folder"]
        );
        Ok(())
    }

    #[test]
    fn mcp_activity_names_its_workspace() -> Result<()> {
        let core = Core::new(Path::new(":memory:"))?;
        let workspace = core.rpc(
            "workspace.create",
            json!({
                "name":"MCP Activity Test", "path":std::env::current_dir()?, "backend":"custom"
            }),
        )?;
        let id = workspace["workspace"]["id"].as_str().unwrap();
        core.rpc(
            "mcp.activity.record",
            json!({
                "tool":"wincmux_list_terminals", "outcome":"success", "workspace_id":id
            }),
        )?;
        let activity = core.rpc("mcp.activity.list", json!({}))?;
        assert_eq!(activity["items"][0]["workspace_id"], id);
        assert_eq!(activity["items"][0]["workspace_name"], "MCP Activity Test");
        Ok(())
    }

    #[test]
    fn workspace_delete_confirms_live_sessions_and_closes_them() -> Result<()> {
        let core = Core::new(Path::new(":memory:"))?;
        let cwd = std::env::temp_dir();
        let empty = core.rpc(
            "workspace.create",
            json!({"name":"Empty","path":cwd,"backend":"custom"}),
        )?;
        let empty_id = text(&empty["workspace"], "id")?;
        core.rpc("workspace.delete", json!({"id":empty_id}))?;
        assert!(!core.rpc("workspace.list", json!({}))?["workspaces"]
            .as_array()
            .unwrap()
            .iter()
            .any(|workspace| workspace["id"] == empty_id));

        let active = core.rpc(
            "workspace.create",
            json!({"name":"Active","path":cwd,"backend":"custom"}),
        )?;
        let active_id = text(&active["workspace"], "id")?;
        let started = core.rpc(
            "session.run",
            json!({"workspace_id":active_id,"cmd":"powershell.exe","args":["-NoProfile","-Command","Start-Sleep -Seconds 30"],"cwd":cwd}),
        )?;
        let sid = text(&started["session"], "session_id")?;
        assert!(core
            .rpc("workspace.delete", json!({"id":active_id}))
            .unwrap_err()
            .to_string()
            .contains("confirmation required"));
        assert!(core.sessions.lock().unwrap().running.contains_key(sid));
        core.rpc(
            "workspace.delete",
            json!({"id":active_id,"confirmed_running":true}),
        )?;
        assert!(!core.sessions.lock().unwrap().running.contains_key(sid));
        assert_eq!(core.runtime_info()["terminal_count"], 0);
        Ok(())
    }

    #[test]
    fn pending_reminder_keeps_an_empty_core_alive_and_due_alert_is_not_suppressed() -> Result<()> {
        let core = Core::new(Path::new(":memory:"))?;
        let ws = core.rpc(
            "workspace.create",
            json!({"name":"Alarm","path":std::env::temp_dir(),"backend":"custom"}),
        )?;
        core.runtime.lock().unwrap().idle_since = Some(Instant::now() - Duration::from_secs(31));
        assert!(core.should_exit());
        core.rpc("reminder.save",json!({"workspace_id":ws["workspace"]["id"],"title":"Alarm","timezone":"Asia/Seoul","due_at":chrono::Utc::now().timestamp()+3600}))?;
        assert!(!core.should_exit());
        core.rpc("client.attach", json!({"client_id":"ui"}))?;
        core.rpc("client.context",json!({"client_id":"ui","context":{"app_focused":true,"workspace_id":ws["workspace"]["id"]}}))?;
        assert!(!core.suppress_notification(
            &json!({"kind":"reminder_due","workspace_id":ws["workspace"]["id"]})
        ));
        core.rpc("client.detach", json!({"client_id":"ui"}))?;
        core.rpc("runtime.prepare_update", json!({}))?;
        core.runtime.lock().unwrap().stop_at = Some(Instant::now());
        assert!(
            core.should_exit(),
            "pending reminders do not block an explicit installer shutdown"
        );
        Ok(())
    }

    #[test]
    fn lifecycle_guards_prevent_start_during_updates_and_clear_stale_focus() -> Result<()> {
        let core = Core::new(Path::new(":memory:"))?;
        core.rpc("client.attach", json!({"client_id":"ui"}))?;
        core.rpc("client.context",json!({"client_id":"ui","context":{"app_focused":true,"workspace_id":"ws","session_id":"s"}}))?;
        let notification = json!({"workspace_id":"ws","session_id":"s"});
        assert!(core.suppress_notification(&notification));
        core.detach_client("ui");
        assert!(!core.suppress_notification(&notification));
        core.rpc("runtime.prepare_update", json!({}))?;
        assert!(core
            .rpc("session.run", json!({}))
            .unwrap_err()
            .to_string()
            .contains("preparing"));
        core.rpc("runtime.cancel_update", json!({}))?;
        assert!(!core.should_exit());
        core.runtime.lock().unwrap().idle_since = Some(Instant::now() - Duration::from_secs(31));
        assert!(core.should_exit());
        Ok(())
    }

    #[test]
    fn conpty_round_trips_korean_spaces_and_reports_natural_exit() -> Result<()> {
        let core = Core::new(Path::new(":memory:"))?;
        let cwd = std::env::current_dir()?;
        let ws = core.rpc(
            "workspace.create",
            json!({"name":"Test","path":cwd,"backend":"custom"}),
        )?;
        let workspace = &ws["workspace"]["id"];
        let (sender, receiver) = mpsc::channel();
        core.subscribe(
            Filter::default(),
            Arc::new(move |event| sender.send(event).is_ok()),
        );
        // Windows PowerShell's ReadLine can decode cooked console input using the
        // system code page. ReadKey reads Unicode console key events directly.
        let echo_script = concat!(
            "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ",
            "$line=[Text.StringBuilder]::new(); [Console]::WriteLine('RUST_READY'); ",
            "while (($key=[Console]::ReadKey($true)).Key -ne [ConsoleKey]::Enter) { ",
            "[void]$line.Append($key.KeyChar) }; [Console]::WriteLine('RUST_ECHO:'+$line)"
        );
        let result = core.rpc(
            "session.run",
            json!({
                "workspace_id":workspace,"cmd":"powershell.exe","cwd":cwd,
                "args":["-NoProfile","-NonInteractive","-Command",echo_script]
            }),
        )?;
        let sid = &result["session"]["session_id"];
        let mut output = String::new();
        let result = (|| -> Result<()> {
            while !output.contains("RUST_READY") {
                let event = receiver
                    .recv_timeout(Duration::from_secs(10))
                    .map_err(|err| {
                        format!("waiting for ConPTY startup: {err}, output={output:?}")
                    })?;
                if let Some(text) = event["params"]["output"].as_str() {
                    output.push_str(text);
                }
            }
            core.rpc(
                "session.resize",
                json!({"session_id":sid,"cols":92,"rows":26}),
            )?;
            core.rpc(
                "session.write",
                json!({"session_id":sid,"data":"한글  A   가가가\r"}),
            )?;
            loop {
                let event = receiver
                    .recv_timeout(Duration::from_secs(10))
                    .map_err(|err| format!("waiting for ConPTY exit: {err}, output={output:?}"))?;
                if let Some(text) = event["params"]["output"].as_str() {
                    output.push_str(text);
                }
                if event["method"] == "session.exit" {
                    assert_eq!(event["params"]["exit_code"], 0);
                    break;
                }
            }
            assert!(output.contains("RUST_ECHO:한글  A   가가가"), "{output:?}");
            let tail = core.rpc(
                "session.tail",
                json!({"session_id":sid,"after_offset":0,"max_bytes":8192}),
            )?;
            assert_eq!(tail["output"], output);
            Ok(())
        })();
        core.close_all();
        result
    }
}
