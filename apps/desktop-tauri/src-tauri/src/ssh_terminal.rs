use crate::{
    local_docker::{self, DockerHost},
    remote::Remote,
    remote_agent::{AgentInstall, AgentSession, Composer, Launch},
    remote_hooks,
    ssh_auth::Handle,
    ssh_window::{SshWindow, WorkspaceWindows},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use russh::{ChannelMsg, ChannelOpenFailure, Error as SshError};
use serde::Serialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::{ipc::Channel, State, WebviewWindow};
use tokio::{
    sync::{mpsc, oneshot},
    time::{timeout, timeout_at, Instant},
};
use uuid::Uuid;

#[path = "remote_task_changes.rs"]
pub(crate) mod remote_task_changes;

pub(super) enum Input {
    Data(Vec<u8>),
    Submit(Vec<u8>, oneshot::Sender<Result<u64, String>>),
    Resize(u32, u32),
    Agent(Composer),
    Queue(Composer, oneshot::Sender<Result<Value, String>>),
    Command(String, oneshot::Sender<Result<u64, String>>),
}

pub(super) enum WorkspaceHost {
    Ssh(Arc<Handle>),
    Docker(Arc<DockerHost>),
}

impl WorkspaceHost {
    pub async fn upload(
        &self,
        path: &str,
        container: Option<&str>,
        script: &str,
        bytes: Vec<u8>,
    ) -> Result<Vec<u8>, String> {
        self.upload_limit(path, container, script, bytes, 4096)
            .await
    }

    pub async fn upload_limit(
        &self,
        path: &str,
        container: Option<&str>,
        script: &str,
        bytes: Vec<u8>,
        limit: usize,
    ) -> Result<Vec<u8>, String> {
        match self {
            Self::Docker(host) => {
                host.upload_limit(path, container, script, bytes, limit)
                    .await
            }
            Self::Ssh(handle) => {
                let mut command = directory_script(path, script)?;
                if container.is_some() {
                    command = format!(
                        "docker exec -i {} sh -c {}",
                        require_container(container)?,
                        quote(&command)
                    );
                }
                run_input(handle, command, limit, Duration::from_secs(60), Some(bytes)).await
            }
        }
    }

    pub fn same_connection(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Ssh(a), Self::Ssh(b)) => Arc::ptr_eq(a, b),
            (Self::Docker(a), Self::Docker(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }

    pub async fn exec(
        &self,
        path: &str,
        container: Option<&str>,
        script: &str,
        limit: usize,
    ) -> Result<Vec<u8>, String> {
        match self {
            Self::Ssh(handle) => run(handle, shell(path, container, script, false)?, limit).await,
            Self::Docker(host) => host.exec(path, container, script, limit).await,
        }
    }
}

pub fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

pub fn directory_script(directory: &str, script: &str) -> Result<String, String> {
    if directory.contains('\0')
        || directory.len() > 4096
        || !(directory.starts_with('/') || directory == "." || directory.is_empty())
    {
        return Err("작업공간 폴더의 절대 경로를 입력하세요.".into());
    }
    Ok(format!(
        "cd {} || exit 1; {}",
        quote(if directory.is_empty() { "." } else { directory }),
        script
    ))
}

pub fn require_container(container: Option<&str>) -> Result<&str, String> {
    container
        .filter(|id| id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| "실행 중인 Docker 컨테이너를 선택하세요.".into())
}

fn shell(
    directory: &str,
    container: Option<&str>,
    script: &str,
    interactive: bool,
) -> Result<String, String> {
    let script = directory_script(directory, script)?;
    if container.is_none() {
        return Ok(script);
    }
    let id = require_container(container)?;
    Ok(format!(
        "docker exec {}{id} sh -c {}",
        if interactive { "-it " } else { "" },
        quote(&script)
    ))
}

pub fn parse_containers(bytes: Vec<u8>) -> Result<Value, String> {
    let items: Vec<Value> = String::from_utf8_lossy(&bytes)
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(serde_json::from_str)
        .collect::<Result<_, _>>()
        .map_err(|_| "Docker 컨테이너 목록을 읽을 수 없습니다.")?;
    Ok(json!(items))
}

pub(super) fn list_entries(
    directories_only: bool,
    first: usize,
    last: usize,
    extensions: Option<&str>,
) -> String {
    let eligible = if directories_only {
        "[ \"$kind\" = d ] || continue; "
    } else {
        ""
    };
    let extension_check = extensions.map(|pattern| format!("if [ \"$kind\" = f ]; then case \"$name\" in {pattern}) ;; *) continue;; esac; fi; ")).unwrap_or_default();
    format!(
        "LC_ALL=C; export LC_ALL; n=0;
        for name in * .[!.]* ..?*; do
            if [ -L \"$name\" ]; then kind=l;
            elif [ -d \"$name\" ]; then kind=d;
            elif [ -f \"$name\" ]; then kind=f;
            elif [ -e \"$name\" ]; then kind=s;
            else continue; fi;
            {eligible}{extension_check}n=$((n+1));
            [ \"$n\" -lt {first} ] && continue;
            printf '%s%s\\000' \"$kind\" \"$name\";
            [ \"$n\" -ge {last} ] && break;
        done; true"
    )
}

pub async fn run(handle: &Handle, command: String, max: usize) -> Result<Vec<u8>, String> {
    let limit = Duration::from_secs(if max > 8 * 1024 * 1024 + 4096 { 60 } else { 12 });
    run_with_timeout(handle, command, max, limit).await
}

pub(super) async fn run_with_timeout(
    handle: &Handle,
    command: String,
    max: usize,
    limit: Duration,
) -> Result<Vec<u8>, String> {
    run_input(handle, command, max, limit, None).await
}

async fn run_input(
    handle: &Handle,
    command: String,
    max: usize,
    limit: Duration,
    input: Option<Vec<u8>>,
) -> Result<Vec<u8>, String> {
    let deadline = Instant::now() + limit;
    let mut ch = timeout_at(deadline, async {
        let mut attempts = 0;
        loop {
            match handle.channel_open_session().await {
                Ok(channel) => break Ok(channel),
                Err(err) if handle.is_closed() => {
                    break Err(format!(
                        "SSH 연결이 끊어졌습니다. 작업공간에 다시 연결한 뒤 시도하세요. ({err})"
                    ));
                }
                Err(SshError::ChannelOpenFailure(
                    ChannelOpenFailure::ConnectFailed | ChannelOpenFailure::ResourceShortage,
                )) if attempts < 2 && !handle.is_closed() => {
                    attempts += 1;
                    tokio::time::sleep(Duration::from_millis(200 * attempts)).await;
                }
                Err(SshError::ChannelOpenFailure(
                    ChannelOpenFailure::ConnectFailed | ChannelOpenFailure::ResourceShortage,
                )) => {
                    break Err("SSH 서버가 새 작업 채널을 거부했습니다. 동시 세션 수 한도일 수 있습니다. 사용하지 않는 터미널을 닫고 다시 시도하세요. 계속되면 서버의 MaxSessions 설정을 확인하세요.".into());
                }
                Err(err) => break Err(format!("SSH 작업 채널을 열 수 없습니다: {err}")),
            }
        }
    })
    .await
    .map_err(|_| "SSH 작업 채널을 여는 시간이 초과되었습니다.")??;
    let result = timeout_at(deadline, async {
        ch.exec(true, command).await.map_err(error)?;
        if let Some(bytes) = input {
            ch.data_bytes(bytes).await.map_err(error)?;
            ch.eof().await.map_err(error)?;
        }
        let mut output = Vec::new();
        let mut stderr = Vec::new();
        let mut exit = None;
        while let Some(message) = ch.wait().await {
            match message {
                ChannelMsg::Data { data } => {
                    if output.len() + data.len() > max {
                        return Err("원격 응답 크기 제한을 초과했습니다.".into());
                    }
                    output.extend_from_slice(&data);
                }
                ChannelMsg::ExtendedData { data, .. } => {
                    stderr.extend(data.iter().take(4096_usize.saturating_sub(stderr.len())));
                }
                ChannelMsg::ExitStatus { exit_status } => exit = Some(exit_status),
                ChannelMsg::Failure => {
                    return Err("서버가 원격 명령 실행 요청을 거부했습니다.".into())
                }
                _ => {}
            }
        }
        if exit == Some(0) {
            Ok(output)
        } else if !stderr.is_empty() {
            Err(String::from_utf8_lossy(&stderr).trim().into())
        } else {
            Err(format!(
                "원격 명령이 완료되지 않았습니다. 종료 코드 {}",
                exit.map_or_else(|| "없음".into(), |n| n.to_string())
            ))
        }
    })
    .await;
    let _ = timeout(Duration::from_secs(2), ch.close()).await;
    result.map_err(|_| "원격 명령 실행 시간이 초과되었습니다.".to_owned())?
}

pub async fn action(state: &SshWindow, action: &str, params: &Value) -> Result<Value, String> {
    match action {
        "hooks-status" | "hooks-ensure" => {
            let (host, project) = state.project(params["source_terminal_id"].as_str()).await?;
            let provider = params["provider"]
                .as_str()
                .ok_or("에이전트를 선택하세요.")?;
            wincmux_runtime::providers::require_enabled(provider)?;
            if action == "hooks-status" {
                remote_hooks::status(&host, &project.path, project.container.as_deref(), provider)
                    .await
            } else {
                remote_hooks::ensure(&host, &project.path, project.container.as_deref(), provider)
                    .await
            }
        }
        "task-changes" => remote_task_changes::action(state, params).await,
        "containers" => {
            let WorkspaceHost::Ssh(handle) = state.host().await? else {
                return Err("SSH 서버에 연결하세요.".into());
            };
            let bytes = run(
                &handle,
                "docker ps --no-trunc --format '{{json .}}'".into(),
                512 * 1024,
            )
            .await?;
            parse_containers(bytes)
        }
        "browse" => {
            let host = state.host().await?;
            let container = params["container"].as_str();
            let path = directory(&host, params["path"].as_str().unwrap_or("."), container).await?;
            let first = params["page"].as_u64().unwrap_or_default().min(499) as usize * 150 + 1;
            let last = first + 150;
            let script = list_entries(true, first, last, None);
            let output = host.exec(&path, container, &script, 128 * 1024).await?;
            let folders: Vec<_> = output
                .split(|&byte| byte == 0)
                .filter_map(|entry| entry.strip_prefix(b"d"))
                .filter_map(|entry| std::str::from_utf8(entry).ok())
                .collect();
            Ok(
                json!({"path":path,"folders":folders.iter().take(150).collect::<Vec<_>>(),"hasMore":folders.len() > 150}),
            )
        }
        "terminal-input" | "shell-submit" | "terminal-resize" | "terminal-close"
        | "agent-submit" | "agent-command" | "agent-insert" | "agent-cancel" | "agent-toggle"
        | "agent-send-now" => {
            let id = params["id"].as_str().ok_or("원격 터미널을 지정하세요.")?;
            if action == "terminal-close" {
                state.remove_terminal(id).await;
            } else if matches!(action, "agent-cancel" | "agent-toggle" | "agent-send-now")
                || (action == "agent-submit" && params["receipt"] == true)
            {
                let operation = Composer::parse(action, params)?;
                let (reply, receiver) = oneshot::channel();
                state
                    .terminal_sender(id)
                    .await
                    .ok_or("원격 터미널이 종료되었습니다.")?
                    .try_send(Input::Queue(operation, reply))
                    .map_err(|_| "원격 터미널이 닫혔거나 입력이 밀려 있습니다.")?;
                return timeout(Duration::from_secs(5), receiver)
                    .await
                    .map_err(|_| {
                        "대기열 작업 결과를 확인하지 못했습니다. 터미널과 대기열을 확인하세요."
                    })?
                    .map_err(|_| "원격 터미널이 종료되었습니다.")?;
            } else {
                let (reply, receiver) = if matches!(action, "agent-command" | "shell-submit") {
                    let (reply, receiver) = oneshot::channel();
                    (Some(reply), Some(receiver))
                } else {
                    (None, None)
                };
                let input = if matches!(action, "terminal-input" | "shell-submit") {
                    let text = params["text"].as_str().ok_or("터미널 입력을 확인하세요.")?;
                    if text.len() > wincmux_runtime::input_history::MAX_PROMPT_BYTES {
                        return Err(wincmux_runtime::input_history::PROMPT_TOO_LONG.into());
                    }
                    let data = text.as_bytes().to_vec();
                    if let Some(reply) = reply {
                        Input::Submit(data, reply)
                    } else {
                        Input::Data(data)
                    }
                } else if action == "terminal-resize" {
                    Input::Resize(size(params, "cols", 80), size(params, "rows", 24))
                } else if action == "agent-command" {
                    Input::Command(
                        params["text"]
                            .as_str()
                            .ok_or("명령을 입력하세요.")?
                            .to_owned(),
                        reply.unwrap(),
                    )
                } else {
                    Input::Agent(Composer::parse(action, params)?)
                };
                let sender = state
                    .terminal_sender(id)
                    .await
                    .ok_or("원격 터미널이 종료되었습니다.")?;
                sender
                    .try_send(input)
                    .map_err(|_| "원격 터미널이 닫혔거나 입력이 밀려 있습니다.")?;
                if let Some(receiver) = receiver {
                    let offset = timeout(Duration::from_secs(5), receiver)
                        .await
                        .map_err(|_| "명령 전송 응답이 지연되고 있습니다.")?
                        .map_err(|_| "원격 터미널이 종료되었습니다.")??;
                    return Ok(json!({"ok":true,"output_offset":offset}));
                }
            }
            Ok(json!({"ok":true}))
        }
        _ => crate::ssh_viewer::action(state, action, params).await,
    }
}

pub(super) async fn directory(
    host: &WorkspaceHost,
    path: &str,
    container: Option<&str>,
) -> Result<String, String> {
    let output = host.exec(path, container, "pwd -P", 4097).await?;
    let path = std::str::from_utf8(&output)
        .map_err(|_| "UTF-8 폴더 경로를 사용하세요.")?
        .strip_suffix('\n')
        .filter(|path| path.starts_with('/'))
        .ok_or("폴더 경로를 확인하지 못했습니다.")?;
    Ok(path.into())
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum PtyError {
    Message(String),
    Install(AgentInstall),
}

impl From<String> for PtyError {
    fn from(message: String) -> Self {
        Self::Message(message)
    }
}

impl From<&str> for PtyError {
    fn from(message: &str) -> Self {
        Self::Message(message.into())
    }
}

#[tauri::command]
pub async fn ssh_pty(
    window: WebviewWindow,
    windows: State<'_, WorkspaceWindows>,
    remote: State<'_, Arc<Remote>>,
    params: Value,
    stream: Channel<Value>,
) -> Result<String, PtyError> {
    let owned = windows.select(&window)?;
    let state = owned.as_ref();
    let (host, project) = state.project(params["source_terminal_id"].as_str()).await?;
    let mut prefix = wincmux_runtime::account_profiles::shell_prefix(&params["account_profiles"])?;
    let login = match params["profile_login"].as_str() {
        Some("claude-login")
            if params["profile_email"].as_str().is_some_and(|email| {
                !email.is_empty()
                    && email.len() <= 254
                    && email
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.+@-".contains(&b))
            }) =>
        {
            prefix.push_str(&format!(
                "export WINCMUX_LOGIN_EMAIL='{}'; ",
                params["profile_email"].as_str().unwrap()
            ));
            Some(r#"claude auth login --email "$WINCMUX_LOGIN_EMAIL""#)
        }
        Some("claude-login") => Some("claude auth login"),
        Some("codex-login") => Some("codex login --device-auth"),
        Some("claude-status") => Some("claude auth status"),
        Some("codex-status") => Some("codex login status"),
        Some(action @ ("cursor-agent-login" | "cursor-agent-status")) => {
            prefix.push_str(wincmux_runtime::providers::cursor::REMOTE_LOCATE);
            if action == "cursor-agent-login" {
                Some(
                    r#"case "$executable" in */grok) "$executable" login --device-auth;; *) NO_OPEN_BROWSER=1 cursor-agent login;; esac"#,
                )
            } else {
                Some(
                    r#"case "$executable" in */grok) "$executable" usage --json;; *) cursor-agent status;; esac"#,
                )
            }
        }
        Some(_) => return Err("Unknown login tool".into()),
        None => None,
    };
    let resume_id = params["resume_id"].as_str();
    let resume_picker = params["resume_picker"] == true;
    let launch = Launch::parse(&params["launch"])?;
    let install_tool = params["install_tool"].as_str();
    let mcp_requested = params["ssh_mcp"] == true;
    if mcp_requested
        && (params["source_terminal_id"].as_str().is_none()
            || !matches!(launch, Launch::Claude | Launch::Codex)
            || resume_id.is_some()
            || resume_picker
            || install_tool.is_some()
            || login.is_some())
    {
        return Err("MCP requires a new Claude or Codex session.".into());
    }
    for id in [launch.program(), install_tool].into_iter().flatten() {
        wincmux_runtime::providers::require_enabled(id)?;
    }
    if install_tool.is_some() && launch != Launch::Shell {
        return Err("설치는 셸 터미널에서 실행하세요.".into());
    }
    let install_script = if let Some(tool) = install_tool {
        Launch::parse(&json!(tool))?
            .install_shell_command(project.container.is_some())
            .ok_or("설치할 에이전트를 선택하세요.")?
            .into()
    } else {
        None::<String>
    };
    if (resume_id.is_some() || resume_picker)
        && launch
            .program()
            .and_then(wincmux_runtime::providers::get)
            .and_then(|p| p.resume)
            .is_none()
    {
        return Err("재개할 수 있는 대화를 선택하세요.".into());
    }
    let resume_path = if let Some(id) = resume_id {
        Some(
            crate::remote_conversations::resolve(
                state,
                &prefix,
                params["launch"].as_str().unwrap_or_default(),
                id,
            )
            .await?,
        )
    } else {
        None
    };
    let path = resume_path.as_deref().unwrap_or(&project.path);
    let container = project.container.as_deref();
    let cols = size(&params, "cols", 80);
    let rows = size(&params, "rows", 24);
    if let Some(probe) = launch.probe(path, matches!(&host, WorkspaceHost::Ssh(_))) {
        let response = host.exec(path, container, &probe, 16 * 1024).await.map_err(|error| {
            if error.contains("exec: \"sh\": executable file not found")
                || error.contains("sh: not found")
            {
                format!("대상 환경에 설치 진단에 필요한 sh가 없습니다. 이미지 또는 호스트에 /bin/sh를 먼저 추가하고 다시 실행하세요.\n{error}")
            } else {
                error
            }
        })?;
        let output = String::from_utf8_lossy(&response);
        let result = output
            .lines()
            .map(str::trim)
            .rfind(|line| matches!(*line, "WINCMUX_AGENT_FOUND" | "WINCMUX_AGENT_MISSING"));
        if result != Some("WINCMUX_AGENT_FOUND") {
            if result == Some("WINCMUX_AGENT_MISSING") {
                if let Some(guide) = launch.install_guide(&output) {
                    return Err(PtyError::Install(guide));
                }
            }
            return Err("이 작업환경에서 CLI 설치 여부를 확인하지 못했습니다.".into());
        }
    }
    if params["watch_profiles"] == true {
        prefix.push_str(&include_str!("account_foreground.sh").replace("\r\n", "\n"));
        prefix.push('\n');
    }
    let mut agent = AgentSession::new(launch, cols as u16, rows as u16);
    let hook_token = if launch
        .program()
        .and_then(wincmux_runtime::providers::get)
        .and_then(|p| p.hook_path)
        .is_some()
    {
        Some(Uuid::new_v4().simple().to_string())
    } else {
        None
    };
    if let (Some(agent), Some(token)) = (&mut agent, &hook_token) {
        agent.bind_hook(token.clone(), params["launch"].as_str().unwrap().to_owned());
    }
    let id = Uuid::new_v4().to_string();
    if let Some(agent) = &mut agent {
        if let Ok(context) = state.notice_project(&host, &project).await {
            if let (Some(ws), Some(provider)) = (context["id"].as_str(), launch.program()) {
                if hook_token.is_some() {
                    agent.bind_task_changes(remote_task_changes::watch(
                        &state.data_dir(),
                        &host,
                        &project,
                        ws.into(),
                        id.clone(),
                        provider.into(),
                    ));
                }
            }
            agent.bind_alerts(
                Arc::clone(remote.inner()),
                context,
                id.clone(),
                params["account_profiles"].clone(),
            );
        }
    }
    let (sender, mut receiver) = mpsc::channel(128);
    let mcp = if mcp_requested {
        Some(
            timeout(
                Duration::from_secs(8),
                crate::ssh_mcp_channel::open(
                    launch,
                    params["mcp_allow_shell"] == true,
                    &host,
                    container,
                    Arc::clone(remote.inner()),
                    stream.clone(),
                ),
            )
            .await
            .map_err(|_| "SSH MCP setup timed out.")??,
        )
    } else {
        None
    };
    let ticket = if let Some(key) = params["mcp_shell_request"].as_str() {
        if launch != Launch::Shell
            || mcp_requested
            || login.is_some()
            || resume_id.is_some()
            || resume_picker
            || install_tool.is_some()
        {
            return Err("MCP can only open an empty shell.".into());
        }
        let source = params["source_terminal_id"]
            .as_str()
            .ok_or("Missing MCP source")?;
        let ticket = state.claim_shell(source, key).await?;
        crate::ssh_mcp_channel::check_policy(remote.inner()).await?;
        ticket.check()?;
        Some(ticket)
    } else {
        None
    };
    let handle = match &host {
        WorkspaceHost::Ssh(handle) => handle,
        WorkspaceHost::Docker(docker) => {
            let grant = mcp.as_ref().map(|session| session.grant.clone());
            state
                .add_terminal(&host, id.clone(), project.clone(), sender, grant)
                .await?;
            let docker = docker.clone();
            let run_path = path.to_owned();
            let resume_id = resume_id.map(str::to_owned);
            let run_token = hook_token.clone();
            let run_install = install_tool
                .and_then(|tool| Launch::parse(&json!(tool)).ok())
                .and_then(|tool| tool.install_shell_command(true));
            let override_script = mcp
                .as_ref()
                .map(|session| launch.container_mcp(&session.arguments))
                .or(run_install);
            let result = tokio::task::spawn_blocking(move || {
                if let Some(ticket) = &ticket {
                    ticket.check()?;
                }
                let spawned = docker.spawn_terminal(
                    project.container.as_deref(),
                    &run_path,
                    launch,
                    resume_id.as_deref(),
                    resume_picker,
                    run_token.as_deref(),
                    override_script.as_deref(),
                    &prefix,
                    login,
                )?;
                Ok::<_, String>((spawned, ticket))
            })
            .await
            .map_err(error)
            .and_then(|result| result);
            match result {
                Ok((spawned, ticket)) => {
                    local_docker::stream_terminal(
                        spawned,
                        receiver,
                        stream,
                        cols as u16,
                        rows as u16,
                        agent,
                        mcp.map(|session| session.grant),
                    );
                    if let Some(ticket) = ticket {
                        ticket.confirm();
                    }
                }
                Err(err) => {
                    state.remove_terminal(&id).await;
                    return Err(err.into());
                }
            }
            return Ok(id);
        }
    };
    let agent_command = if let Some(session) = &mcp {
        if container.is_some() {
            launch.container_mcp(&session.arguments)
        } else {
            launch.ssh_mcp(path, &session.arguments)
        }
    } else if let Some(script) = install_script {
        script
    } else if resume_id.is_some() || resume_picker {
        launch.resume_command(path, container.is_some(), resume_id, resume_picker)
    } else {
        launch.command(path, container.is_some())
    };
    let agent_command = if let Some(token) = &hook_token {
        remote_hooks::with_terminal(token, &agent_command)
    } else {
        agent_command
    };
    let login_cmd = login
        .map(|cmd| format!("PATH=\"$HOME/.local/bin:$PATH\"; {cmd}; "))
        .unwrap_or_default();
    let command = shell(
        path,
        container,
        &format!("{prefix}{login_cmd}{agent_command}"),
        true,
    )?;
    let mut channel = timeout(Duration::from_secs(8), handle.channel_open_session())
        .await
        .map_err(|_| "서버가 SSH 터미널 요청에 응답하지 않습니다.")?
        .map_err(error)?;
    channel
        .request_pty(true, "xterm-256color", cols, rows, 0, 0, &[])
        .await
        .map_err(error)?;
    if let Some(ticket) = &ticket {
        ticket.check()?;
    }
    channel.exec(true, command).await.map_err(error)?;
    let mut grant = mcp.map(|session| session.grant);
    if let Err(err) = state
        .add_terminal(&host, id.clone(), project, sender, grant.clone())
        .await
    {
        let _ = channel.close().await;
        return Err(err.into());
    }
    tokio::spawn(async move {
        let mut exit = None;
        let mut handoff = crate::remote_agent::ShellHandoff::default();
        let mut raw = 0u64;
        let mut clock = tokio::time::interval(Duration::from_millis(125));
        clock.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            if let Some(agent) = &mut agent {
                agent.notify(&stream);
            }
            tokio::select! {
                input = receiver.recv() => {
                    let result = match input {
                        Some(Input::Data(data)) => {
                            handoff.input(&data, &stream);
                            if let Some(agent) = &mut agent { agent.manual(&data); }
                            channel.data_bytes(data).await
                        }
                        Some(Input::Submit(data, reply)) => {
                            let result = channel.data_bytes(data).await;
                            if result.is_ok() { let _ = stream.send(json!({"input_history_anchor":raw})); }
                            let _ = reply.send(result.as_ref().map(|_| raw).map_err(|error| error.to_string()));
                            result
                        }
                        Some(Input::Resize(cols, rows)) => {
                            if let Some(agent) = &mut agent { agent.resize(cols as u16, rows as u16); }
                            channel.window_change(cols, rows, 0, 0).await
                        }
                        Some(Input::Agent(operation)) => match agent.as_mut().and_then(|agent| agent.apply(operation)) {
                            Some(data) => {
                                let result = channel.data_bytes(data).await;
                                if result.is_ok() { agent.as_mut().unwrap().confirm_write(); }
                                result
                            }
                            None => Ok(()),
                        },
                        Some(Input::Queue(operation, reply)) => match agent.as_mut() {
                            Some(agent) => match agent.queue_action(operation) {
                                Ok((receipt, Some(data))) => {
                                    let written = channel.data_bytes(data).await;
                                    if written.is_ok() { agent.confirm_write(); }
                                    let _ = reply.send(written.as_ref().map(|_| receipt).map_err(|error| error.to_string()));
                                    written
                                }
                                Ok((receipt, None)) => { let _ = reply.send(Ok(receipt)); Ok(()) }
                                Err(error) => { let _ = reply.send(Err(error)); Ok(()) }
                            },
                            None => { let _ = reply.send(Err("에이전트 터미널이 아닙니다.".into())); Ok(()) }
                        },
                        Some(Input::Command(text, reply)) => {
                            let result = match agent.as_mut() {
                                Some(agent) => agent.command(&text),
                                None => Err("에이전트 터미널이 아닙니다.".into()),
                            };
                            match result {
                                Ok(data) => {
                                    let written = channel.data_bytes(data).await;
                                    if written.is_ok() { agent.as_mut().unwrap().record_command(text); }
                                    let _ = reply.send(written.as_ref().map(|_| raw).map_err(|error| error.to_string()));
                                    written
                                }
                                Err(error) => { let _ = reply.send(Err(error)); Ok(()) }
                            }
                        }
                        None => { let _ = channel.close().await; break; }
                    };
                    if result.is_err() { break; }
                }
                message = channel.wait() => match message {
                    Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                        raw += data.len() as u64;
                        handoff.forward(&mut agent, &data, &stream);
                        if agent.is_none(){grant.take();}
                        if stream.send(json!({"data":STANDARD.encode(data)})).is_err() {
                            let _ = channel.close().await;
                            break;
                        }

                    }
                    Some(ChannelMsg::Failure) => {
                        let _ = stream.send(json!({"error":"서버가 터미널 요청을 거부했습니다."}));
                        let _ = channel.close().await;
                        break;
                    }
                    Some(ChannelMsg::ExitStatus { exit_status }) => exit = Some(exit_status),
                    None | Some(ChannelMsg::Close) => break,
                    _ => {}
                },
                _ = clock.tick(), if agent.is_some() => {
                    if let Some(data) = agent.as_mut().and_then(AgentSession::tick) {
                        if channel.data_bytes(data).await.is_err() { break; }
                        agent.as_mut().unwrap().confirm_write();
                    }
                },
            }
        }
        let _ = stream.send(json!({"closed":true,"exit":exit}));
    });
    if let Some(ticket) = ticket {
        ticket.confirm();
    }
    Ok(id)
}

fn size(value: &Value, key: &str, default: u32) -> u32 {
    value[key].as_u64().unwrap_or(default.into()).clamp(1, 1000) as u32
}

fn error(error: impl std::fmt::Display) -> String {
    error.to_string()
}
