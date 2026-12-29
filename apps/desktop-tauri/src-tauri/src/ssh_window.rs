use crate::{
    local_docker::DockerHost,
    remote::Remote,
    ssh_auth::{Auth, Handle},
    ssh_config::{self, Profile, Project},
    ssh_credentials,
    ssh_terminal::WorkspaceHost,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_dialog::DialogExt;
use tokio::{
    sync::{mpsc, Mutex, Semaphore},
    time::{timeout, Instant},
};
use uuid::Uuid;
use wincmux_runtime::terminal::hidden_command;

const SSH_WINDOW: &str = "ssh-workspace";
const DOCKER_WINDOW: &str = "docker-workspace";
const AUTH_TIMEOUT: Duration = Duration::from_secs(18);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Default)]
struct Connections {
    window: Uuid,
    pending: Option<PendingAuth>,
    tested_manual: Option<Profile>,
    active: Option<Active>,
    docker: Option<Arc<DockerHost>>,
    docker_project: Option<Project>,
    terminals: HashMap<String, WorkspaceTerminal>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ConnectionMode {
    Connect,
    Test,
}

struct PendingAuth {
    id: Uuid,
    deadline: Instant,
    auth: Auth,
    mode: ConnectionMode,
}

struct WorkspaceTerminal {
    mcp: Option<crate::ssh_mcp_channel::Grant>,
    project: Project,
    sender: mpsc::Sender<super::ssh_terminal::Input>,
}

#[derive(Clone)]
struct Active {
    profile: Profile,
    handle: Arc<Handle>,
    credential_key: String,
}

#[derive(Deserialize, Serialize)]
struct DockerWorkspace {
    endpoint: String,
    project: Project,
}

pub struct SshWindow {
    profiles: PathBuf,
    connections: Arc<Mutex<Connections>>,
    pub(super) file_gate: Semaphore,
    pub(super) user_files: std::sync::atomic::AtomicUsize,
    opening: Mutex<()>,
    pending_alert: Mutex<Option<Value>>,
}

pub struct WorkspaceWindows {
    ssh: Arc<SshWindow>,
    docker: Arc<SshWindow>,
    children: std::sync::Mutex<HashMap<String, Arc<SshWindow>>>,
}

impl WorkspaceWindows {
    pub fn new(root: PathBuf) -> Self {
        Self {
            ssh: Arc::new(SshWindow::new(root.clone())),
            docker: Arc::new(SshWindow::new(root)),
            children: Default::default(),
        }
    }

    pub async fn child(&self, host: &str, id: &str, data: &Value) -> Result<(), String> {
        let parent = match data["parent_window"].as_str() {
            Some(label) if label.starts_with("remote-desk-") => self
                .children
                .lock()
                .unwrap()
                .get(label)
                .cloned()
                .ok_or("Window unavailable")?,
            _ if host == DOCKER_WINDOW => self.docker.clone(),
            _ => self.ssh.clone(),
        };
        let (connection, project) = parent.project(data["source"].as_str()).await?;
        if parent.notice_project(&connection, &project).await?["id"] != data["key"] {
            return Err("Workspace changed".into());
        }
        let child = SshWindow::new(parent.data_dir());
        let source = parent.connections.lock().await;
        if !source.host()?.same_connection(&connection) {
            return Err("Connection changed".into());
        }
        let mut active = source.active.clone();
        if let Some(a) = &mut active {
            a.profile.project = Some(project.clone());
        }
        *child.connections.lock().await = Connections {
            window: Uuid::new_v4(),
            active,
            docker: source.docker.clone(),
            docker_project: source.docker.as_ref().map(|_| project),
            ..Default::default()
        };
        self.children
            .lock()
            .unwrap()
            .insert(id.into(), Arc::new(child));
        Ok(())
    }
    pub fn remove_child(&self, app: &AppHandle, id: &str) {
        if let Some(child) = self.children.lock().unwrap().remove(id) {
            let core = app.state::<Arc<Remote>>().inner().clone();
            tauri::async_runtime::spawn(async move {
                let instance = std::mem::take(&mut *child.connections.lock().await).window;
                let _ = core
                    .rpc(
                        "team.remote.publish",
                        json!({"owner":instance.to_string(),"workspaces":[]}),
                    )
                    .await;
            });
        }
    }
    pub fn select(&self, window: &WebviewWindow) -> Result<Arc<SshWindow>, String> {
        match window.label() {
            SSH_WINDOW => Ok(self.ssh.clone()),
            DOCKER_WINDOW => Ok(self.docker.clone()),
            id if id.starts_with("remote-desk-") => self
                .children
                .lock()
                .unwrap()
                .get(id)
                .cloned()
                .ok_or_else(|| "Window unavailable".into()),
            _ => Err("SSH 또는 Docker 작업공간 창에서만 사용할 수 있습니다.".into()),
        }
    }

    pub(super) fn for_workspace(&self, workspace_id: &str) -> Result<&SshWindow, String> {
        if workspace_id.starts_with("remote:ssh:") {
            Ok(&self.ssh)
        } else if workspace_id.starts_with("remote:docker:") {
            Ok(&self.docker)
        } else {
            Err("Choose an open SSH or Docker workspace.".into())
        }
    }

    pub(super) async fn skill_target(
        &self,
        workspace_id: &str,
    ) -> Result<(WorkspaceHost, Project), String> {
        self.for_workspace(workspace_id)?;
        for state in self.open_windows() {
            if let Ok((host, project)) = state.project(None).await {
                if state.notice_project(&host, &project).await?["id"] == workspace_id {
                    return Ok((host, project));
                }
            }
        }
        Err("The selected remote workspace is not active.".into())
    }

    fn open_windows(&self) -> Vec<Arc<SshWindow>> {
        let mut all = vec![self.ssh.clone(), self.docker.clone()];
        all.extend(self.children.lock().unwrap().values().cloned());
        all
    }

    pub(super) async fn skill_workspaces(&self) -> Vec<Value> {
        let mut items = Vec::new();
        for state in self.open_windows() {
            if let Ok((host, project)) = state.project(None).await {
                if let Ok(identity) = state.notice_project(&host, &project).await {
                    if !items
                        .iter()
                        .any(|item: &Value| item["id"] == identity["id"])
                    {
                        items.push(identity);
                    }
                }
            }
        }
        items
    }
}

impl SshWindow {
    fn new(root: PathBuf) -> Self {
        Self {
            profiles: root.join("ssh-profiles.json"),
            connections: Default::default(),
            file_gate: Semaphore::new(1),
            user_files: std::sync::atomic::AtomicUsize::new(0),
            opening: Mutex::default(),
            pending_alert: Mutex::default(),
        }
    }

    pub(super) fn data_dir(&self) -> PathBuf {
        self.profiles
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default()
    }

    pub(super) async fn host(&self) -> Result<WorkspaceHost, String> {
        self.connections.lock().await.host()
    }

    pub(super) async fn notice_project(
        &self,
        host: &WorkspaceHost,
        project: &Project,
    ) -> Result<Value, String> {
        let conn = self.connections.lock().await;
        if !conn.host()?.same_connection(host) {
            return Err("작업공간 연결이 변경되었습니다.".into());
        }
        let (backend, authority, label) = match host {
            WorkspaceHost::Ssh(_) => {
                let active = conn.active.as_ref().unwrap();
                (
                    "ssh",
                    active.credential_key.as_str(),
                    format!("SSH · {}", active.profile.name),
                )
            }
            WorkspaceHost::Docker(docker) => ("docker", docker.endpoint(), "로컬 Docker".into()),
        };
        let identity = json!([authority, project.container, project.path]);
        let id = format!(
            "remote:{backend}:{}",
            URL_SAFE_NO_PAD.encode(identity.to_string())
        );
        let name = match project.container.as_deref() {
            Some(container) => format!(
                "{label} · {} · {}",
                container.chars().take(12).collect::<String>(),
                project.path
            ),
            None => format!("{label} · {}", project.path),
        };
        Ok(json!({"id":id,"backend":backend,"name":name,"path":project.path}))
    }

    pub(super) async fn project(
        &self,
        source_terminal: Option<&str>,
    ) -> Result<(WorkspaceHost, Project), String> {
        let conn = self.connections.lock().await;
        let host = conn.host()?;
        if let Some(id) = source_terminal {
            let project = conn
                .terminals
                .get(id)
                .ok_or("분할할 원본 pane을 찾을 수 없습니다.")?
                .project
                .clone();
            return Ok((host, project));
        }
        let project = match &host {
            WorkspaceHost::Ssh(_) => conn
                .active
                .as_ref()
                .and_then(|active| active.profile.project.as_ref()),
            WorkspaceHost::Docker(_) => conn.docker_project.as_ref(),
        }
        .cloned()
        .ok_or("먼저 작업공간 폴더를 여세요.")?;
        Ok((host, project))
    }

    pub(super) async fn claim_shell(
        &self,
        source: &str,
        key: &str,
    ) -> Result<crate::ssh_mcp_channel::ShellTicket, String> {
        let conn = self.connections.lock().await;
        conn.terminals
            .get(source)
            .and_then(|pane| pane.mcp.as_ref())
            .and_then(|grant| grant.claim(key))
            .ok_or_else(|| "MCP request expired".into())
    }

    pub(super) async fn add_terminal(
        &self,
        host: &WorkspaceHost,
        id: String,
        project: Project,
        sender: mpsc::Sender<super::ssh_terminal::Input>,
        mcp: Option<crate::ssh_mcp_channel::Grant>,
    ) -> Result<(), String> {
        let mut conn = self.connections.lock().await;
        if !conn
            .host()
            .is_ok_and(|current| current.same_connection(host))
        {
            return Err("작업공간 연결이 변경되었습니다.".into());
        }
        if conn.terminals.len() >= 24 {
            return Err("원격 터미널을 최대 24개까지 열 수 있습니다.".into());
        }
        conn.terminals.insert(
            id,
            WorkspaceTerminal {
                project,
                sender,
                mcp,
            },
        );
        Ok(())
    }

    pub(super) async fn terminal_sender(
        &self,
        id: &str,
    ) -> Option<mpsc::Sender<super::ssh_terminal::Input>> {
        self.connections
            .lock()
            .await
            .terminals
            .get(id)
            .map(|terminal| terminal.sender.clone())
    }

    pub(super) async fn remove_terminal(&self, id: &str) {
        self.connections.lock().await.terminals.remove(id);
    }

    fn profiles(&self) -> Result<Vec<Profile>, String> {
        match std::fs::read(&self.profiles) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|err| err.to_string()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
            Err(err) => Err(err.to_string()),
        }
    }

    fn write_profiles(&self, profiles: &[Profile]) -> Result<(), String> {
        Self::write_json(&self.profiles, profiles)
    }

    fn save_connection(&self, profile: &mut Profile) -> Result<Vec<Profile>, String> {
        let mut profiles = self.profiles()?;
        let name = profile.name.trim();
        if let Some(index) = profiles.iter().position(|saved| {
            (name.is_empty() || saved.name == name) && same_profile_target(saved, profile)
        }) {
            let saved = &profiles[index];
            profile.name = saved.name.clone();
            if profile.project.is_none() {
                profile.project = saved.project.clone();
            }
            profiles[index] = profile.clone();
        } else {
            if profiles.len() >= 100 {
                return Err("SSH 연결을 최대 100개까지 저장할 수 있습니다.".into());
            }
            let base = if !name.is_empty() {
                name.to_string()
            } else if !profile.alias.is_empty() {
                profile.alias.clone()
            } else if profile.port == 22 {
                format!("{}@{}", profile.user, profile.host)
            } else {
                format!("{}@{}:{}", profile.user, profile.host, profile.port)
            };
            let mut suffix = String::new();
            for number in 2.. {
                let candidate: String = base.chars().take(64 - suffix.len()).collect();
                let candidate = candidate + &suffix;
                if profiles.iter().all(|saved| saved.name != candidate) {
                    profile.name = candidate;
                    break;
                }
                suffix = format!(" ({number})");
            }
            profiles.push(profile.clone());
        }
        self.write_profiles(&profiles)?;
        Ok(profiles)
    }

    fn docker_workspace_path(&self) -> PathBuf {
        self.profiles.with_file_name("docker-workspace.json")
    }

    fn write_json(path: &Path, value: &(impl Serialize + ?Sized)) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(value).map_err(|err| err.to_string())?;
        let temporary = path.with_extension("tmp");
        std::fs::write(&temporary, bytes)
            .and_then(|_| std::fs::rename(&temporary, path))
            .map_err(|err| err.to_string())
    }

    fn last_docker_project(&self, host: &DockerHost) -> Result<Value, String> {
        let bytes = match std::fs::read(self.docker_workspace_path()) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
            Err(err) => return Err(err.to_string()),
        };
        let saved: DockerWorkspace =
            serde_json::from_slice(&bytes).map_err(|err| err.to_string())?;
        if saved.endpoint != host.endpoint() {
            return Ok(Value::Null);
        }
        Ok(json!(saved.project))
    }
}

impl Connections {
    fn host(&self) -> Result<WorkspaceHost, String> {
        if let Some(docker) = self.docker.as_ref() {
            return Ok(WorkspaceHost::Docker(docker.clone()));
        }
        self.active
            .as_ref()
            .filter(|active| !active.handle.is_closed())
            .map(|active| WorkspaceHost::Ssh(active.handle.clone()))
            .ok_or_else(|| "먼저 작업공간에 연결하세요.".into())
    }
}

#[tauri::command]
pub async fn open_ssh_workspace(app: AppHandle) -> Result<(), String> {
    open_workspace(app, false).await
}

#[tauri::command]
pub async fn open_docker_workspace(app: AppHandle) -> Result<(), String> {
    open_workspace(app, true).await
}

pub async fn open_remote_alert(app: AppHandle, remote: &Remote, id: &str) -> Result<(), String> {
    let result = remote
        .rpc("notify.get", json!({"notification_id":id}))
        .await?;
    let notice = &result["notification"];
    let workspace = notice["workspace_id"].as_str().unwrap_or("");
    let windows = app.state::<WorkspaceWindows>();
    let (state, local, label) = if workspace.starts_with("remote:ssh:") {
        (&windows.ssh, false, SSH_WINDOW)
    } else if workspace.starts_with("remote:docker:") {
        (&windows.docker, true, DOCKER_WINDOW)
    } else {
        return Err("원격 알림을 찾을 수 없습니다.".into());
    };
    *state.pending_alert.lock().await = Some(notice.clone());
    open_workspace(app.clone(), local).await?;
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.emit("wincmux-remote-alert", ());
    }
    Ok(())
}

async fn open_workspace(app: AppHandle, local: bool) -> Result<(), String> {
    let windows = app.state::<WorkspaceWindows>();
    let (label, url, title, state) = if local {
        (
            DOCKER_WINDOW,
            "ssh-workspace.html?mode=docker",
            "Docker · WinCMux",
            &windows.docker,
        )
    } else {
        (
            SSH_WINDOW,
            "ssh-workspace.html",
            "SSH · WinCMux",
            &windows.ssh,
        )
    };
    let _launch = state.opening.lock().await;
    let hidden = crate::hidden_benchmark();
    if let Some(window) = app.get_webview_window(label) {
        if hidden {
            return Ok(());
        }
        window
            .show()
            .and_then(|_| window.set_focus())
            .map_err(|err| err.to_string())?;
        return Ok(());
    }
    let instance = Uuid::new_v4();
    let connections = state.connections.clone();
    *connections.lock().await = Connections {
        window: instance,
        ..Default::default()
    };
    let window = WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into()))
        .title(title)
        .visible(false)
        .focused(false)
        .background_color(tauri::window::Color(17, 21, 28, 255))
        .inner_size(1180.0, 740.0)
        .min_inner_size(780.0, 530.0)
        .build()
        .map_err(|err| err.to_string())?;
    crate::desktop::set_taskbar_icon(&window).map_err(|err| err.to_string())?;
    let roster_core = app.state::<Arc<Remote>>().inner().clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            let connections = connections.clone();
            let core = roster_core.clone();
            tauri::async_runtime::spawn(async move {
                let mut conn = connections.lock().await;
                if conn.window == instance {
                    *conn = Connections::default();
                }
                drop(conn);
                let _ = core
                    .rpc(
                        "team.remote.publish",
                        json!({"owner":instance.to_string(),"workspaces":[]}),
                    )
                    .await;
            });
        }
    });
    if !hidden {
        window
            .show()
            .and_then(|_| window.set_focus())
            .map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn ssh_workspace(
    window: WebviewWindow,
    windows: State<'_, WorkspaceWindows>,
    remote: State<'_, Arc<Remote>>,
    action: String,
    mut params: Value,
) -> Result<Value, String> {
    let owned = windows.select(&window)?;
    let state = owned.as_ref();
    let child = window.label().starts_with("remote-desk-");
    let local = window.label() == DOCKER_WINDOW
        || (child && state.connections.lock().await.docker.is_some());
    if child {
        if action == "window-project" {
            let (_, project) = state.project(None).await?;
            let conn = state.connections.lock().await;
            let profile = conn.active.as_ref().map(
                |a| json!({"host":a.profile.host,"alias":a.profile.alias,"name":a.profile.name}),
            );
            return Ok(json!({"project":project,"profile":profile}));
        }
        if action == "set-target" {
            let (_, project) = state.project(None).await?;
            if params["path"] != project.path || params["container"] != json!(project.container) {
                return Err("Workspace changed".into());
            }
        }
    }
    let backend = if local { "docker" } else { "ssh" };
    let prefix = format!("remote:{backend}:");
    match action.as_str() {
        "image-save" | "image-read" | "image-delete" | "assets-list" | "asset-title"
        | "snippet-save" | "snippet-read" | "snippet-delete" => {
            return crate::workspace_images::action(state, &action, &params).await;
        }
        "workspace-skill-action" => {
            let (host, project) = state.project(None).await?;
            let identity = state.notice_project(&host, &project).await?;
            if params["workspace"] != identity["id"] {
                return Err("The workspace changed. Reopen workspace skills.".into());
            }
            let library = window
                .state::<Arc<crate::desktop::Desktop>>()
                .skill_library_root();
            return crate::workspace_skills::remote_action(host, project, library, params).await;
        }
        "download" => {
            return crate::ssh_viewer::download(state, &params, window.app_handle()).await
        }
        "take-alert" => {
            return Ok(state
                .pending_alert
                .lock()
                .await
                .take()
                .unwrap_or(Value::Null))
        }
        "alert-project" => {
            let id = params["notification_id"]
                .as_str()
                .ok_or("Select a notification.")?;
            let response = remote
                .rpc("notify.get", json!({"notification_id":id}))
                .await?;
            let workspace = response["notification"]["workspace_id"]
                .as_str()
                .and_then(|workspace| workspace.strip_prefix(&prefix))
                .ok_or("The notification workspace is unavailable.")?;
            let identity = URL_SAFE_NO_PAD
                .decode(workspace)
                .map_err(|_| "The notification workspace is unavailable.")?;
            let (_, container, path): (String, Option<String>, String) =
                serde_json::from_slice(&identity)
                    .map_err(|_| "The notification workspace is unavailable.")?;
            let project = Project { container, path };
            let host = state
                .connections
                .lock()
                .await
                .host()
                .map_err(|_| "Connect to the original notification environment first.")?;
            let current = state.notice_project(&host, &project).await?;
            if current["id"] != response["notification"]["workspace_id"] {
                return Err("Connect to the original notification environment first.".into());
            }
            return Ok(json!(project));
        }
        "team.remote.publish" => {
            let owner = state.connections.lock().await.window;
            params["owner"] = json!(owner.to_string());
            return remote.rpc(&action, params).await;
        }
        "activity.history" | "notify.history" | "notify.read_batch" | "notify.hide"
        | "notify.restore" => {
            params["remote_backend"] = json!(backend);
            return remote.rpc(&action, params).await;
        }
        "input_history.jump.complete" => return remote.rpc(&action, params).await,
        "input_history.groups"
        | "input_history.entries"
        | "input_history.hide"
        | "input_history.restore" => {
            let (host, project) = state.project(None).await?;
            let current = state.notice_project(&host, &project).await?;
            if params["workspace_id"] != current["id"] {
                return Err("The workspace changed. Try again.".into());
            }
            return remote.rpc(&action, params).await;
        }
        "shell-submit" => {
            let id = params["id"].as_str().ok_or("Select a terminal.")?;
            let prompt = params["text"]
                .as_str()
                .and_then(|text| text.strip_suffix('\r'))
                .filter(|text| !text.trim().is_empty() && !text.chars().any(char::is_control))
                .ok_or("Enter a single shell command.")?;
            let (host, project) = state.project(Some(id)).await?;
            let current = state.notice_project(&host, &project).await?;
            let submitted = super::ssh_terminal::action(state, &action, &params).await?;
            let (prompt, truncated) = wincmux_runtime::input_history::bounded_prompt(prompt);
            let saved = remote.queue_input_history(&json!({
                "workspace_id":current["id"],"session_id":id,"event_id":Uuid::new_v4().to_string(),
                "prompt":prompt,"provider":"shell","sent_at":crate::remote_agent::now_ms(),
                "pane_name":params["pane_name"],"group_name":params["group_name"],"truncated":truncated,
                "output_offset":submitted["output_offset"]
            })).is_ok();
            return Ok(json!({"ok":true,"history_saved":saved}));
        }
        "alert-list" | "alert-clear" => {
            let method = if action == "alert-list" {
                "notify.unread"
            } else {
                "notify.clear"
            };
            return remote.rpc(method, json!({"remote_backend":backend})).await;
        }
        "alert-get" | "alert-read" | "alert-link" => {
            let id = params["notification_id"]
                .as_str()
                .ok_or("알림을 선택하세요.")?;
            let result = remote
                .rpc("notify.get", json!({"notification_id":id}))
                .await?;
            if !result["notification"]["workspace_id"]
                .as_str()
                .is_some_and(|id| id.starts_with(&prefix))
            {
                return Err("이 작업공간 유형의 알림을 선택하세요.".into());
            }
            if action == "alert-get" {
                return Ok(result);
            }
            if action == "alert-link" {
                let session = params["session_id"]
                    .as_str()
                    .ok_or("Select the resumed terminal.")?;
                let (host, project) = state.project(Some(session)).await?;
                let context = state.notice_project(&host, &project).await?;
                if context["id"] != result["notification"]["workspace_id"] {
                    return Err("The notification workspace is unavailable.".into());
                }
                return remote
                    .rpc(
                        "notify.resume_link",
                        json!({
                            "notification_id":id,"workspace_id":context["id"],"session_id":session
                        }),
                    )
                    .await;
            }
            return remote.rpc("notify.mark_read", params).await;
        }
        "reminder.list" => {
            let mut result = remote.rpc(&action, json!({})).await?;
            for (key, id) in [("items", "workspace_id"), ("remote_workspaces", "id")] {
                if let Some(items) = result[key].as_array_mut() {
                    items
                        .retain(|item| item[id].as_str().is_some_and(|id| id.starts_with(&prefix)));
                }
            }
            return Ok(result);
        }
        "reminder.save" | "reminder.cancel" | "reminder.delete" | "reminder.settings.save" => {
            if action == "reminder.save"
                && !params["workspace_id"]
                    .as_str()
                    .is_some_and(|id| id.starts_with(&prefix))
            {
                return Err("예약 대상 작업공간을 확인하세요.".into());
            }
            return remote.rpc(&action, params).await;
        }
        "set-target" => return set_target(state, &remote, params).await,
        "custom-agent-usage" => {
            let (host, project) = state.project(None).await?;
            if params["path"].as_str() != Some(project.path.as_str())
                || params["container"].as_str() != project.container.as_deref()
            {
                return Err("작업환경이 변경되었습니다.".into());
            }
            let argv = crate::custom_usage::arguments(&params)?;
            let line = argv
                .into_iter()
                .map(crate::ssh_terminal::quote)
                .collect::<Vec<_>>()
                .join(" ");
            let output = timeout(
                Duration::from_secs(20),
                host.exec(&project.path, project.container.as_deref(), &line, 65536),
            )
            .await
            .map_err(|_| "사용량 조회 시간이 초과되었습니다.")??;
            return serde_json::from_slice(&output)
                .map_err(|_| "사용량 명령이 JSON을 반환하지 않았습니다.".into());
        }
        "account-status" => {
            let (host, project) = state.project(params["source_terminal_id"].as_str()).await?;
            let prefix =
                wincmux_runtime::account_profiles::shell_prefix(&params["account_profiles"])?;
            let tool = params["tool"].as_str().ok_or("Unknown profile provider")?;
            if params["usage"] == true {
                let adapter = wincmux_runtime::providers::usage::adapter(tool)
                    .ok_or("Unsupported usage provider")?;
                let script = adapter.remote_script(&prefix);
                let output = host
                    .exec(&project.path, project.container.as_deref(), &script, 8192)
                    .await?;
                return Ok(adapter.decode_remote(&output));
            }
            if tool == "cursor-agent" {
                let locate = wincmux_runtime::providers::cursor::REMOTE_LOCATE;
                let script = format!(
                    r#"{prefix}{locate} case "$executable" in
                    */grok) echo wincmux-grok-cli;;
                    "") echo wincmux-cursor-cli-missing;;
                    *) NO_COLOR=1 "$executable" status 2>&1 || true;;
                    esac"#
                );
                let output = host
                    .exec(&project.path, project.container.as_deref(), &script, 4096)
                    .await?;
                if String::from_utf8_lossy(&output).trim() == "wincmux-grok-cli" {
                    // Grok has no legacy status command. A valid quota proves access,
                    // but a quota failure does not establish that the user signed out.
                    let adapter = wincmux_runtime::providers::usage::Adapter::CursorCli;
                    let script = adapter.remote_script(&prefix);
                    let usage = host
                        .exec(&project.path, project.container.as_deref(), &script, 8192)
                        .await?;
                    return Ok(if adapter.decode_remote(&usage)["state"] == "ok" {
                        json!({"authenticated":true})
                    } else {
                        json!({"authenticated":false,"state":"error"})
                    });
                }
                return Ok(wincmux_runtime::providers::cursor::account_status(
                    &String::from_utf8_lossy(&output),
                ));
            }
            let cmd = match params["tool"].as_str() {
                Some("claude") => "claude auth status",
                Some("codex") => "codex login status",
                _ => return Err("Unknown profile provider".into()),
            };
            let script = format!("{prefix}export PATH=\"$HOME/.local/bin:$PATH\"; if command -v python3 >/dev/null; then python3 - {tool} <<'WINCMUX_STATUS'\n{}\nWINCMUX_STATUS\nelif {cmd} >/dev/null 2>&1; then echo '{{\"authenticated\":true}}'; else echo '{{\"authenticated\":false}}'; fi", include_str!("account_status.py"));
            let result = host
                .exec(&project.path, project.container.as_deref(), &script, 4096)
                .await?;
            return serde_json::from_slice(&result)
                .map_err(|_| "로그인 상태를 확인하지 못했습니다.".into());
        }
        "conversation-list" => {
            return crate::remote_conversations::list(
                state,
                params["include_children"].as_bool().unwrap_or(true),
                &wincmux_runtime::account_profiles::shell_prefix(&params["account_profiles"])?,
            )
            .await
        }
        "mcp-decline" => {
            let id = params["id"].as_str().ok_or("Missing terminal")?;
            let key = params["request"].as_str().ok_or("Missing request")?;
            drop(state.claim_shell(id, key).await?);
            return Ok(json!({"ok":true}));
        }
        "mcp-revoke" => {
            let id = params["id"].as_str().ok_or("Missing terminal")?;
            let mut conn = state.connections.lock().await;
            if let Some(pane) = conn.terminals.get_mut(id) {
                pane.mcp.take();
            }
            return Ok(json!({"ok":true}));
        }
        "close-target" => return close_target(state, params).await,
        _ => {}
    }
    if local {
        return match action.as_str() {
            "containers" => {
                let (instance, current) = {
                    let conn = state.connections.lock().await;
                    (conn.window, conn.docker.clone())
                };
                let host = match current {
                    Some(current) => current,
                    None => Arc::new(DockerHost::discover().await?),
                };
                let result = super::ssh_terminal::parse_containers(host.containers().await?)?;
                let mut conn = state.connections.lock().await;
                if conn.window != instance {
                    return Err("Docker 작업공간이 닫혔습니다.".into());
                }
                conn.docker.get_or_insert(host);
                Ok(result)
            }
            "last-project" => {
                let conn = state.connections.lock().await;
                let host = conn
                    .docker
                    .as_ref()
                    .ok_or("먼저 로컬 Docker 목록을 여세요.")?;
                Ok(json!({
                    "workspace_scope": host.endpoint(),
                    "project": state.last_docker_project(host)?
                }))
            }
            "browse" | "agent-skills" | "hooks-status" | "hooks-ensure" | "terminal-input"
            | "terminal-resize" | "terminal-close" | "files" | "preview" | "save-text"
            | "search" | "search-names" | "locate-path" | "viewer-probe" | "git-status"
            | "git-diff" | "agent-submit" | "agent-command" | "agent-insert" | "agent-cancel"
            | "agent-toggle" | "agent-send-now" | "task-changes" => {
                super::ssh_terminal::action(state, &action, &params).await
            }
            _ => Err("로컬 Docker에서 지원하지 않는 작업입니다.".into()),
        };
    }
    match action.as_str() {
        "profiles" => Ok(json!({"profiles":state.profiles()?,"aliases":ssh_config::aliases()?})),
        "aliases" => Ok(json!(ssh_config::aliases()?)),
        "open-ssh-config" => {
            let path = ssh_config::create_config_file()?;
            crate::desktop::open_vscode(&path).map_err(|err| err.to_string())?;
            Ok(json!({"ok":true}))
        }
        "register-alias" => {
            let alias = params["alias"].as_str().unwrap_or("").trim().to_string();
            let mut conn = state.connections.lock().await;
            let profile = conn
                .tested_manual
                .clone()
                .ok_or("직접 입력한 연결을 먼저 테스트하세요.")?;
            let aliases =
                tokio::task::spawn_blocking(move || ssh_config::save_alias(&alias, &profile))
                    .await
                    .map_err(|err| err.to_string())??;
            conn.tested_manual = None;
            Ok(json!(aliases))
        }
        "pick-key" => {
            let app = window.app_handle().clone();
            tokio::task::spawn_blocking(move || {
                let Some(file) = app.dialog().file().blocking_pick_file() else {
                    return Ok(Value::Null);
                };
                let path = file.into_path().map_err(|err| err.to_string())?;
                Ok(json!(path))
            })
            .await
            .map_err(|err| err.to_string())?
        }
        "disconnect" => {
            let mut conn = state.connections.lock().await;
            *conn = Connections {
                window: conn.window,
                ..Default::default()
            };
            Ok(json!({"ok":true}))
        }
        "connect" | "test-connect" => {
            let mode = if action == "connect" {
                ConnectionMode::Connect
            } else {
                ConnectionMode::Test
            };
            let profile: Profile =
                serde_json::from_value(params).map_err(|_| "SSH 연결 정보를 확인하세요.")?;
            let mut conn = state.connections.lock().await;
            if conn
                .active
                .as_ref()
                .is_some_and(|active| !active.handle.is_closed())
            {
                return Err("현재 연결을 끊은 후 다른 서버에 연결하세요.".into());
            }
            conn.pending = None;
            conn.tested_manual = None;
            let (auth, result) =
                timeout(AUTH_TIMEOUT, Auth::begin(profile))
                    .await
                    .map_err(|_| {
                        "SSH 연결 시간이 초과되었습니다. 주소, 포트, 네트워크를 확인하세요."
                    })??;
            Ok(commit(state, &mut conn, auth, mode, result))
        }
        "confirm" | "answer" => {
            let id = params["id"]
                .as_str()
                .and_then(|id| Uuid::parse_str(id).ok());
            let mut conn = state.connections.lock().await;
            if !conn
                .pending
                .as_ref()
                .is_some_and(|pending| Some(pending.id) == id && pending.deadline > Instant::now())
            {
                return Err("SSH 인증 요청이 만료되었습니다. 다시 연결하세요.".into());
            }
            let PendingAuth { mut auth, mode, .. } = conn.pending.take().unwrap();
            let result = if action == "confirm" {
                timeout(AUTH_TIMEOUT, auth.confirm()).await
            } else {
                let answers = serde_json::from_value(params["answers"].take())
                    .map_err(|_| "SSH 인증 입력을 확인하세요.")?;
                timeout(
                    AUTH_TIMEOUT,
                    auth.answer(
                        answers,
                        mode == ConnectionMode::Connect && params["remember"] == true,
                    ),
                )
                .await
            }
            .map_err(|_| "SSH 인증 응답 시간이 초과되었습니다. 다시 연결하세요.")??;
            Ok(commit(state, &mut conn, auth, mode, result))
        }
        "save" => {
            let mut conn = state.connections.lock().await;
            let active = conn
                .active
                .as_mut()
                .filter(|active| !active.handle.is_closed())
                .ok_or("먼저 SSH 서버에 연결하세요.")?;
            if active.profile.project.is_none() {
                return Err("저장할 폴더를 먼저 여세요.".into());
            }
            let profiles = state.save_connection(&mut active.profile)?;
            Ok(json!({"profiles":profiles,"name":active.profile.name}))
        }
        "forget" => {
            let _guard = state.connections.lock().await;
            let mut profiles = state.profiles()?;
            profiles.retain(|profile| profile.name != params["name"].as_str().unwrap_or(""));
            state.write_profiles(&profiles)?;
            Ok(json!({"profiles":profiles}))
        }
        "forget-password" => {
            let conn = state.connections.lock().await;
            let active = conn.active.as_ref().ok_or("SSH 서버에 연결하세요.")?;
            ssh_credentials::remove(&active.credential_key)?;
            Ok(json!({"ok":true}))
        }
        "vscode" => {
            let conn = state.connections.lock().await;
            let profile = &conn
                .active
                .as_ref()
                .ok_or("SSH 서버에 연결하세요.")?
                .profile;
            if profile.alias.is_empty() {
                return Err(
                    "Windows SSH 설정에 있는 별칭으로 연결한 뒤 VS Code에서 열 수 있습니다.".into(),
                );
            }
            let path = profile
                .project
                .as_ref()
                .filter(|project| project.container.is_none())
                .map_or("/", |project| project.path.as_str());
            open_vscode(&profile.alias, path)?;
            Ok(json!({"ok":true}))
        }
        _ => super::ssh_terminal::action(state, &action, &params).await,
    }
}

async fn set_target(state: &SshWindow, remote: &Remote, params: Value) -> Result<Value, String> {
    let mut project: Project =
        serde_json::from_value(params).map_err(|_| "작업공간 폴더를 지정하세요.")?;
    let host = state.host().await?;
    project.path =
        super::ssh_terminal::directory(&host, &project.path, project.container.as_deref()).await?;
    let mut conn = state.connections.lock().await;
    if !conn.host()?.same_connection(&host) {
        return Err("작업공간 연결이 변경되었습니다.".into());
    }
    match &host {
        WorkspaceHost::Ssh(_) => {
            conn.active.as_mut().unwrap().profile.project = Some(project.clone())
        }
        WorkspaceHost::Docker(host) => {
            SshWindow::write_json(
                &state.docker_workspace_path(),
                &DockerWorkspace {
                    endpoint: host.endpoint().into(),
                    project: project.clone(),
                },
            )?;
            conn.docker_project = Some(project.clone());
        }
    }
    let authority = match &host {
        WorkspaceHost::Ssh(_) => conn.active.as_ref().unwrap().credential_key.as_str(),
        WorkspaceHost::Docker(host) => host.endpoint(),
    };
    let account_scope = json!([authority, project.container]).to_string();
    drop(conn);
    let mut result = json!(project);
    result["account_scope"] = json!(account_scope);
    if let Ok(context) = state.notice_project(&host, &project).await {
        if remote
            .rpc("remote_project.register", context.clone())
            .await
            .is_ok()
        {
            result["notification_workspace"] = context["id"].clone();
        }
    }
    Ok(result)
}

async fn close_target(state: &SshWindow, params: Value) -> Result<Value, String> {
    let project: Project =
        serde_json::from_value(params).map_err(|_| "닫을 작업환경을 선택하세요.")?;
    let mut conn = state.connections.lock().await;
    let mut result = json!({"ok":true});
    if let Some(active) = conn.active.as_mut() {
        let mut profiles = state.profiles()?;
        if let Some(saved) = profiles.iter_mut().find(|profile| {
            profile.name == active.profile.name
                && same_profile_target(profile, &active.profile)
                && profile.project.as_ref() == Some(&project)
        }) {
            saved.project = None;
            state.write_profiles(&profiles)?;
            result["profiles"] = json!(profiles);
        }
        if active.profile.project.as_ref() == Some(&project) {
            active.profile.project = None;
        }
    } else if let Some(host) = conn.docker.as_ref() {
        if state.last_docker_project(host)? == json!(project) {
            if let Err(err) = std::fs::remove_file(state.docker_workspace_path()) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    return Err(err.to_string());
                }
            }
        }
        if conn.docker_project.as_ref() == Some(&project) {
            conn.docker_project = None;
        }
    }
    conn.terminals
        .retain(|_, terminal| terminal.project != project);
    Ok(result)
}

fn open_vscode(alias: &str, path: &str) -> Result<(), String> {
    let mut uri = tauri::Url::parse(&format!("vscode-remote://ssh-remote+{alias}/"))
        .map_err(|err| err.to_string())?;
    uri.path_segments_mut()
        .map_err(|_| "VS Code 폴더 주소를 만들 수 없습니다.")?
        .clear()
        .extend(path[1..].split('/'));
    let exe = crate::desktop::vscode_program()
        .ok_or("Windows에 VS Code를 설치하고 Remote - SSH 확장을 추가하세요.")?;
    hidden_command(&exe.to_string_lossy())
        .args(["--folder-uri", uri.as_str()])
        .spawn()
        .map_err(|err| err.to_string())?;
    Ok(())
}

fn same_profile_target(left: &Profile, right: &Profile) -> bool {
    if !left.alias.is_empty() || !right.alias.is_empty() {
        return left.alias.eq_ignore_ascii_case(&right.alias);
    }
    left.host.eq_ignore_ascii_case(&right.host)
        && left.user == right.user
        && left.port == right.port
        && left.identity == right.identity
}

fn commit(
    state: &SshWindow,
    conn: &mut Connections,
    auth: Auth,
    mode: ConnectionMode,
    mut result: Value,
) -> Value {
    if result["state"] == "connected" {
        if mode == ConnectionMode::Test {
            let manual = auth.profile.alias.is_empty();
            if manual {
                conn.tested_manual = Some(auth.profile);
            }
            return json!({"state":"tested","manual":manual});
        }
        result["alias"] = json!(auth.profile.alias);
        if result["password_cached"].is_null() {
            result["password_cached"] = json!(
                ssh_credentials::read(&auth.credential_key).is_ok_and(|value| value.is_some())
            );
        }
        let mut profile = auth.profile;
        match state.save_connection(&mut profile) {
            Ok(profiles) => result["profiles"] = json!(profiles),
            Err(error) => {
                let message = format!("연결을 저장하지 못했습니다. {error}");
                result["message"] = json!(match result["message"].as_str() {
                    Some(previous) => format!("{previous}\n{message}"),
                    None => message,
                });
            }
        }
        result["name"] = json!(profile.name);
        result["workspace_scope"] = json!(auth.credential_key);
        result["project"] = json!(profile.project.take());
        conn.active = Some(Active {
            profile,
            handle: Arc::new(auth.handle),
            credential_key: auth.credential_key,
        });
    } else {
        let id = Uuid::new_v4();
        let deadline = Instant::now() + ANSWER_TIMEOUT;
        conn.pending = Some(PendingAuth {
            id,
            deadline,
            auth,
            mode,
        });
        result["id"] = json!(id.to_string());
        let connections = state.connections.clone();
        tokio::spawn(async move {
            tokio::time::sleep_until(deadline).await;
            let mut conn = connections.lock().await;
            if conn
                .pending
                .as_ref()
                .is_some_and(|pending| pending.id == id)
            {
                conn.pending = None;
            }
        });
    }
    result
}
