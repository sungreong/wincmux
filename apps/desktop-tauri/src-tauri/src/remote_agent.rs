use crate::{
    remote::Remote,
    remote_hooks::{launch_marker, HookStream, LAUNCH},
    ssh_terminal::quote,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::ipc::Channel;
use tokio::sync::mpsc;
use wincmux_runtime::{
    detector::{Conversation, Notice},
    input_history::SubmissionAcks,
    reminders::{LimitDetector, QuotaNotice},
    screen::{PromptAgent, Screen},
    terminal::Utf8Decoder,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Launch {
    Shell,
    Claude,
    Codex,
    Gemini,
    Cursor,
}

const USER_BIN_PATH: &str = "PATH=\"$HOME/.local/bin:$PATH\"; export PATH;";
const CONTAINER_SHELL: &str = "PATH=\"$HOME/.local/bin:$PATH\"; export PATH; if command -v bash >/dev/null 2>&1; then exec bash -i; fi; exec sh -i";
const SSH_SHELL: &str =
    "PATH=\"$HOME/.local/bin:$PATH\"; export PATH; exec \"${SHELL:-/bin/sh}\" -i";
pub const SHELL_READY_MARKER: &[u8] = b"\x1b]777;wincmux-shell-ready\x07";

#[derive(Default)]
pub struct ShellHandoff {
    matched: usize,
    showing_result: bool,
}

impl ShellHandoff {
    pub fn forward(
        &mut self,
        agent: &mut Option<AgentSession>,
        bytes: &[u8],
        stream: &Channel<Value>,
    ) {
        let Some(live) = agent.as_mut() else { return };
        live.output(bytes);
        live.drain_anchors(stream);
        if self.observe(bytes) {
            live.detector.hook_process_gone();
            let report = live.detector.snapshot();
            self.showing_result = report["work_provider"].is_string();
            let _ = stream.send(
                json!({"shell_ready": true, "abandoned": live.pending_count(),
                "final_report": self.showing_result.then_some(report)}),
            );
            *agent = None;
        }
    }

    pub fn input(&mut self, bytes: &[u8], stream: &Channel<Value>) {
        if self.showing_result && bytes.iter().any(|b| matches!(b, b'\r' | b'\n')) {
            self.showing_result = false;
            let _ = stream.send(json!({"clear_final_report": true}));
        }
    }

    pub fn observe(&mut self, bytes: &[u8]) -> bool {
        for &byte in bytes {
            self.matched = if byte == SHELL_READY_MARKER[self.matched] {
                self.matched + 1
            } else if byte == SHELL_READY_MARKER[0] {
                1
            } else {
                0
            };
            if self.matched == SHELL_READY_MARKER.len() {
                self.matched = 0;
                return true;
            }
        }
        false
    }
}

#[derive(Serialize)]
pub struct AgentInstall {
    code: &'static str,
    command: String,
    install_command: String,
    verify: String,
    requires: &'static str,
    missing_tools: Vec<&'static str>,
}

impl AgentInstall {
    pub fn install_command(&self) -> &str {
        &self.install_command
    }
}

impl Launch {
    pub fn install_shell_command(self, container: bool) -> Option<String> {
        let guide = self.install_guide("")?;
        let fallback = Launch::Shell.command(".", container);
        Some(format!(
            "PATH=\"$HOME/.local/bin:$PATH\"; export PATH; \
             printf '%s\\n' 'WinCMux: 설치를 시작합니다. 환경과 네트워크에 따라 시간이 걸릴 수 있습니다.'; \
             sh -c {}; _wincmux_install_exit=$?; \
             printf '\\033]777;wincmux-install-result;{};%s\\007' \"$_wincmux_install_exit\"; \
             printf 'WinCMux: 설치 %s (종료 코드 %s)\\n' \
               \"$(if [ \"$_wincmux_install_exit\" -eq 0 ]; then printf 완료; else printf 실패; fi)\" \
               \"$_wincmux_install_exit\"; {fallback}",
            quote(guide.install_command()), self.program()?
        ))
    }
    pub fn parse(value: &Value) -> Result<Self, String> {
        match value.as_str().unwrap_or("shell") {
            "shell" => Ok(Self::Shell),
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            "cursor-agent" => Ok(Self::Cursor),
            "gemini" => Ok(Self::Gemini),
            _ => Err("실행할 도구를 선택하세요.".into()),
        }
    }

    pub fn program(self) -> Option<&'static str> {
        match self {
            Self::Shell => None,
            Self::Claude => Some("claude"),
            Self::Codex => Some("codex"),
            Self::Cursor => Some("cursor-agent"),
            Self::Gemini => Some("gemini"),
        }
    }

    pub fn command(self, path: &str, container: bool) -> String {
        if self.program().is_none() {
            return if container {
                CONTAINER_SHELL
            } else {
                SSH_SHELL
            }
            .into();
        }
        self.login_command(
            path,
            &self.agent_command(
                if container {
                    CONTAINER_SHELL
                } else {
                    SSH_SHELL
                },
                None,
                false,
            ),
        )
    }

    pub fn container_command(self) -> String {
        if self.program().is_none() {
            return CONTAINER_SHELL.into();
        }
        self.agent_command(CONTAINER_SHELL, None, false)
    }

    pub fn resume_command(
        self,
        path: &str,
        container: bool,
        id: Option<&str>,
        picker: bool,
    ) -> String {
        self.login_command(
            path,
            &self.agent_command(
                if container {
                    CONTAINER_SHELL
                } else {
                    SSH_SHELL
                },
                id,
                picker,
            ),
        )
    }

    pub fn container_resume_command(self, id: Option<&str>, picker: bool) -> String {
        self.agent_command(CONTAINER_SHELL, id, picker)
    }

    pub(super) fn container_mcp(self, arguments: &str) -> String {
        self.agent_script(CONTAINER_SHELL, None, false, Some(arguments))
    }

    pub(super) fn ssh_mcp(self, path: &str, arguments: &str) -> String {
        let script = self.agent_script(SSH_SHELL, None, false, Some(arguments));
        self.login_command(path, &script)
    }

    fn agent_command(self, fallback: &str, id: Option<&str>, picker: bool) -> String {
        self.agent_script(fallback, id, picker, None)
    }

    fn agent_script(
        self,
        fallback: &str,
        id: Option<&str>,
        picker: bool,
        session_args: Option<&str>,
    ) -> String {
        let agent = self.program().expect("agent command requires a CLI");
        let flag = wincmux_runtime::providers::get(agent).and_then(|p| p.resume);
        let command = match (flag, id, picker) {
            (Some(flag), Some(id), _) => format!("\"$executable\" {flag} {id}"),
            (Some(flag), None, true) => format!("\"$executable\" {flag}"),
            _ => "\"$executable\"".into(),
        };
        let fresh = matches!(self, Self::Claude) && id.is_none() && !picker;
        let command = if fresh {
            format!("{command} ${{wincmux_session_arg:-}}")
        } else {
            command
        };
        let command = match session_args {
            Some(args) => format!("{command} {args}"),
            None => command,
        };
        let run = if matches!(self, Self::Codex) {
            let command = command.replacen(
                "\"$executable\"",
                "\"$executable\" ${wincmux_daemon_arg:-}",
                1,
            );
            let command = match id {
                Some(id) => format!("{}; {command}", launch_marker(agent, id)),
                None => command,
            };
            let daemon = if session_args.is_some() {
                "wincmux_daemon_arg=--no-daemon;"
            } else {
                r#"wincmux_daemon_arg=; if "$executable" --help 2>/dev/null | grep -q -- '--no-daemon'; then wincmux_daemon_arg=--no-daemon; fi;"#
            };
            format!("{daemon} if [ -n \"${{OPENAI_API_KEY:-}}${{CODEX_ACCESS_TOKEN:-}}${{OPENAI_IDENTITY_TOKEN_FILE:-}}\" ] || \"$executable\" login status >/dev/null 2>&1 || \"$executable\" login --device-auth; then {command}; else printf '%s\\n' 'Codex 기기 코드 로그인이 완료되지 않았습니다. 계정에서 기기 코드 로그인을 허용한 뒤 다시 실행하세요.' >&2; fi")
        } else {
            let supports = |flag: &str| {
                format!("\"$executable\" --help 2>/dev/null </dev/null | grep -q -- '{flag}'")
            };
            match (self, id) {
                (Self::Claude, None) if fresh => {
                    let id = uuid::Uuid::new_v4().to_string();
                    format!(
                        "wincmux_session_arg=; if {}; then wincmux_session_arg='--session-id {id}'; {}; fi; {command}",
                        supports("--session-id"),
                        launch_marker(agent, &id)
                    )
                }
                // Versions without --fork-session assign a new ID on every resume.
                (Self::Claude, Some(id)) => format!(
                    "if {}; then {}; fi; {command}",
                    supports("--fork-session"),
                    launch_marker(agent, id)
                ),
                (_, Some(id)) if flag.is_some() => {
                    format!("{}; {command}", launch_marker(agent, id))
                }
                _ => command,
            }
        };
        format!(
            "{USER_BIN_PATH} {} if [ -f \"$executable\" ] && [ -x \"$executable\" ]; then if {run}; then :; fi; printf '\\033]777;wincmux-shell-ready\\007'; {fallback}; fi; printf '%s\\n' {} >&2; exit 127",
            Self::locate(agent),
            quote(self.missing())
        )
    }

    pub fn probe(self, path: &str, ssh: bool) -> Option<String> {
        let agent = self.program()?;
        let mut check = format!(
            "{} if [ -f \"$executable\" ] && [ -x \"$executable\" ]; then printf '\\nWINCMUX_AGENT_FOUND\\n'; else printf '\\nWINCMUX_AGENT_MISSING\\n';",
            Self::locate(agent),
        );
        for tool in self.install_tools() {
            check.push_str(&format!(
                " command -v {tool} >/dev/null 2>&1 || printf 'WINCMUX_INSTALL_NEEDS=%s\\n' '{tool}';"
            ));
        }
        check.push_str(" fi");
        Some(if ssh {
            self.login_command(path, &check)
        } else {
            check
        })
    }

    fn install_tools(self) -> &'static [&'static str] {
        match self {
            Self::Claude | Self::Cursor => &["curl", "bash"],
            Self::Codex => &["curl", "mktemp"],
            Self::Gemini => &["node", "npm"],
            Self::Shell => &[],
        }
    }

    pub fn install_guide(self, output: &str) -> Option<AgentInstall> {
        let agent = self.program()?;
        let codex_install = "_wincmux_script=$(mktemp) && curl -fL https://chatgpt.com/codex/install.sh -o \"$_wincmux_script\" && sh \"$_wincmux_script\"; _wincmux_result=$?; if [ -n \"$_wincmux_script\" ]; then rm -f \"$_wincmux_script\"; fi; if [ \"$_wincmux_result\" -eq 0 ]; then PATH=\"$HOME/.local/bin:$PATH\"; export PATH; codex --version; else printf 'Codex installation failed (exit %s)\\n' \"$_wincmux_result\"; exit \"$_wincmux_result\"; fi";
        let (command, install_command, requires) = match self {
            Self::Claude => (
                "bash -c 'set -o pipefail; curl -fL https://claude.ai/install.sh | bash'",
                "bash -c 'set -o pipefail; curl -fL https://claude.ai/install.sh | bash' && { if command -v claude >/dev/null 2>&1; then claude --version; else \"$HOME/.local/bin/claude\" --version; fi; }",
                "curl, Bash",
            ),
            Self::Codex => (
                codex_install,
                codex_install,
                "curl, mktemp",
            ),
            Self::Cursor => (
                "bash -o pipefail -c 'curl -fsSL https://cursor.com/install | bash'",
                "bash -o pipefail -c 'curl -fsSL https://cursor.com/install | bash' && PATH=\"$HOME/.local/bin:$PATH\" cursor-agent --version",
                "curl, Bash",
            ),
            Self::Gemini => (
                "npm install -g @google/gemini-cli",
                "npm install -g @google/gemini-cli && gemini --version",
                "Node.js 20 이상, npm",
            ),
            Self::Shell => return None,
        };
        let missing_tools = self
            .install_tools()
            .iter()
            .copied()
            .filter(|tool| {
                output
                    .lines()
                    .any(|line| line.trim().strip_prefix("WINCMUX_INSTALL_NEEDS=") == Some(*tool))
            })
            .collect();
        let prepare = |command: &str| match self {
            Self::Claude | Self::Codex | Self::Cursor => format!(
                "sh -c {} wincmux {} && ( {} )",
                quote(&include_str!("agent_dependencies.sh").replace("\r\n", "\n")),
                self.install_tools().join(" "),
                command
            ),
            _ => command.to_owned(),
        };
        Some(AgentInstall {
            code: "agent_missing",
            command: prepare(command),
            install_command: prepare(install_command),
            verify: format!("{agent} --version"),
            requires,
            missing_tools,
        })
    }

    fn locate(agent: &str) -> String {
        if agent == "cursor-agent" {
            return wincmux_runtime::providers::cursor::REMOTE_LOCATE.into();
        }
        format!(
            "executable=$(command -v {agent} 2>/dev/null); if [ ! -f \"$executable\" ] || [ ! -x \"$executable\" ]; then executable=\"$HOME/.local/bin/{agent}\"; fi;"
        )
    }

    fn missing(self) -> &'static str {
        match self {
            Self::Claude => "이 환경에서 Claude Code를 찾을 수 없습니다. 해당 서버나 컨테이너에 설치된 CLI와 PATH를 확인하세요.",
            Self::Codex => "이 환경에서 Codex를 찾을 수 없습니다. 해당 서버나 컨테이너에 설치된 CLI와 PATH를 확인하세요.",
            Self::Cursor => "이 환경에서 Cursor를 찾을 수 없습니다.",
            Self::Gemini => "이 환경에서 Gemini CLI를 찾을 수 없습니다. 해당 서버나 컨테이너에 설치된 CLI와 PATH를 확인하세요.",
            Self::Shell => "원격 셸을 실행할 수 없습니다.",
        }
    }

    fn login_command(self, path: &str, script: &str) -> String {
        let command = quote(&format!("cd {} || exit 1; {script}", quote(path)));
        format!("if [ -x /bin/bash ]; then exec /bin/bash -lic {command}; else exec sh -lc {command}; fi")
    }
}

pub enum Composer {
    Quick {
        id: uuid::Uuid,
        epoch: u64,
        text: Option<String>,
    },
    Add {
        text: String,
        due_at: Option<u64>,
    },
    Insert(String),
    SendNow(u64),
    Cancel(u64),
    Toggle {
        id: u64,
        paused: Option<bool>,
    },
}

impl Composer {
    pub fn parse(action: &str, params: &Value) -> Result<Self, String> {
        if matches!(action, "agent-cancel" | "agent-toggle" | "agent-send-now") {
            let id = params["item"].as_u64().ok_or("대기 항목을 선택하세요.")?;
            return Ok(match action {
                "agent-cancel" => Self::Cancel(id),
                "agent-toggle" => Self::Toggle {
                    id,
                    paused: params["paused"].as_bool(),
                },
                _ => Self::SendNow(id),
            });
        }
        let quick = if action == "agent-submit"
            && (params.get("requestId").is_some() || params.get("lookup").is_some())
        {
            if params["receipt"] != true {
                return Err("접수 확인이 필요합니다.".into());
            }
            let id = params["requestId"]
                .as_str()
                .and_then(|s| uuid::Uuid::parse_str(s).ok())
                .ok_or("요청 ID를 확인하세요.")?;
            let epoch = params["epoch"].as_u64().ok_or("대상 대화를 확인하세요.")?;
            if params["lookup"] == true {
                return Ok(Self::Quick {
                    id,
                    epoch,
                    text: None,
                });
            }
            Some((id, epoch))
        } else {
            None
        };
        let text = params["text"]
            .as_str()
            .unwrap_or_default()
            .replace("\r\n", "\n")
            .replace('\r', "\n");
        wincmux_runtime::input_history::validate_prompt(&text).map_err(|e| e.to_string())?;
        if action == "agent-insert" {
            return Ok(Self::Insert(text));
        }
        if let Some((id, epoch)) = quick {
            return Ok(Self::Quick {
                id,
                epoch,
                text: Some(text),
            });
        }
        Ok(Self::Add {
            text,
            due_at: params["due_at"].as_u64(),
        })
    }
}

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

struct Queued {
    epoch: u64,
    id: u64,
    text: String,
    due_at: Option<u64>,
    queued_at: i64,
    paused: bool,
    pasted: bool,
    edited: bool,
}

enum DraftSubmit {
    AwaitingEcho(Instant),
    ManualEnter(Instant),
}

/// Commands that keep the current conversation. Any other slash command may
/// switch it, and without hooks nothing would report the new ID.
const SAME_CONVERSATION: &[&str] = &[
    "/compact",
    "/config",
    "/context",
    "/cost",
    "/diff",
    "/effort",
    "/fast",
    "/help",
    "/hooks",
    "/init",
    "/mcp",
    "/memory",
    "/model",
    "/permissions",
    "/review",
    "/status",
    "/theme",
    "/usage",
];

fn may_switch(line: &str, navigated: bool) -> bool {
    let line = line.trim_start_matches(|c: char| c.is_whitespace() || "❯›→>│".contains(c));
    line.starts_with('/')
        && (navigated
            || !line
                .split_whitespace()
                .next()
                .is_some_and(|word| SAME_CONVERSATION.contains(&word)))
}

/// Rebuilds the line being typed so that a submitted command can be recognized.
#[derive(Default)]
struct TypedLine {
    text: String,
    escape: String,
    pasting: bool,
    // Arrow keys and Tab can pick a different command from the menu.
    navigated: bool,
}

impl TypedLine {
    /// Returns true when a submitted line may have switched the conversation.
    fn push(&mut self, input: &str, on_screen: &str) -> bool {
        let mut switched = false;
        for ch in input.chars() {
            if !self.escape.is_empty() {
                self.escape.push(ch);
                let sequence = self.escape.as_str();
                let complete = match sequence.as_bytes()[1] {
                    b'[' => sequence.len() > 2 && matches!(ch, '@'..='~'),
                    b'O' => sequence.len() > 2,
                    _ => true,
                };
                if complete {
                    match sequence {
                        "\x1b[200~" => self.pasting = true,
                        "\x1b[201~" => self.pasting = false,
                        "\x1b[A" | "\x1b[B" | "\x1bOA" | "\x1bOB" => self.navigated = true,
                        _ => {}
                    }
                    self.escape.clear();
                }
                continue;
            }
            match ch {
                '\x1b' => self.escape.push(ch),
                '\r' | '\n' if !self.pasting => {
                    let command = [self.text.as_str(), on_screen]
                        .iter()
                        .any(|line| may_switch(line, self.navigated));
                    switched |= command;
                    self.text.clear();
                    self.navigated = false;
                }
                '\t' if !self.pasting => self.navigated = true,
                '\x7f' | '\x08' => {
                    self.text.pop();
                }
                '\x03' | '\x15' => self.text.clear(),
                _ if self.text.len() < 256 => self.text.push(ch),
                _ => {}
            }
        }
        switched
    }
}

type HistorySink = Box<dyn Fn(Value) -> bool + Send + Sync>;

pub struct AgentSession {
    detector: Conversation,
    typed: TypedLine,
    hooks: Option<HookStream>,
    quota: LimitDetector,
    alerts: Option<mpsc::Sender<AgentAlert>>,
    screen: Screen,
    prompt_agent: PromptAgent,
    provider: &'static str,
    decoder: Utf8Decoder,
    last: Value,
    queue: VecDeque<Queued>,
    epoch: u64,
    session_seen: bool,
    conversation: Option<String>,
    receipts: std::collections::HashMap<uuid::Uuid, (u64, u64)>,
    next_id: u64,
    written_next: Option<(Queued, bool)>,
    history_acks: SubmissionAcks,
    history_sink: Option<HistorySink>,
    draft_submit: Option<DraftSubmit>,
    draft_echo: wincmux_runtime::screen::DraftEcho,
    error: Option<&'static str>,
    /// Exact raw bytes received from the remote stream, as seen by the frontend.
    raw_bytes: u64,
    anchors: Vec<u64>,
    task_changes: Option<TaskChanges>,
}

type TaskChanges =
    tokio::sync::mpsc::UnboundedSender<crate::ssh_terminal::remote_task_changes::Event>;

enum AgentAlert {
    Notice(Notice, Option<Value>),
    Quota(QuotaNotice),
}

impl AgentSession {
    pub fn pending_count(&self) -> usize {
        self.queue.len()
    }

    pub fn new(launch: Launch, cols: u16, rows: u16) -> Option<Self> {
        let mut screen = Screen::default();
        if Screen::validate_size(cols, rows).is_ok() {
            screen.resize(cols, rows);
        }
        Some(Self {
            detector: Conversation::new(launch.program()?, &[]),
            typed: TypedLine::default(),
            hooks: None,
            quota: LimitDetector::new(launch.program()?, &[]),
            alerts: None,
            screen,
            prompt_agent: PromptAgent::from_program(launch.program()?),
            provider: launch.program()?,
            decoder: Utf8Decoder::default(),
            last: Value::Null,
            queue: VecDeque::new(),
            epoch: 0,
            session_seen: false,
            conversation: None,
            receipts: Default::default(),
            next_id: 0,
            written_next: None,
            history_acks: SubmissionAcks::default(),
            history_sink: None,
            draft_submit: None,
            draft_echo: Default::default(),
            error: None,
            raw_bytes: 0,
            anchors: Vec::new(),
            task_changes: None,
        })
    }

    pub fn bind_task_changes(&mut self, sender: TaskChanges) {
        self.task_changes = Some(sender);
    }

    pub fn bind_alerts(
        &mut self,
        remote: Arc<Remote>,
        project: Value,
        sid: String,
        profiles: Value,
    ) {
        let history_remote = Arc::clone(&remote);
        let workspace = project["id"].clone();
        let history_sid = sid.clone();
        let history_profiles = profiles.clone();
        self.history_sink = Some(Box::new(move |mut input| {
            // Launch metadata is authoritative; omit it when this launch did not report one.
            if let Some(profile) = wincmux_runtime::input_history::profile_binding(
                &history_profiles,
                input["provider"].as_str().unwrap_or_default(),
            ) {
                input["profile_id"] = profile;
            }
            input["workspace_id"] = workspace.clone();
            input["session_id"] = json!(history_sid);
            input["event_id"] = json!(format!(
                "{history_sid}:{}",
                input["event_id"].as_str().unwrap_or_default()
            ));
            history_remote.queue_input_history(&input).is_ok()
        }));
        let (sender, mut receiver) = mpsc::channel(32);
        self.alerts = Some(sender);
        tokio::spawn(async move {
            let mut registered = false;
            while let Some(alert) = receiver.recv().await {
                let (method, params) = match alert {
                    AgentAlert::Notice(notice, identity) => (
                        "notify.push",
                        json!({
                            "workspace_id":project["id"], "session_id":sid, "kind":notice.kind,
                            "task_report":notice.task_report, "resume_context":identity.and_then(|state| {
                                let tool = &state["work_provider"];
                                wincmux_runtime::store::resume_context(tool, &state["conversation_id"], &profiles[tool.as_str().unwrap_or_default()])
                            }), "title":notice.title, "body":notice.body, "source_kind":notice.source,
                            "source":"remote-agent", "level":if notice.kind == "task_done" {"success"} else {"info"},
                            "dedup_key":format!("{sid}|{}|{}",notice.kind,notice.key)
                        }),
                    ),
                    AgentAlert::Quota(notice) => (
                        "reminder.remote_quota",
                        json!({
                            "workspace_id":project["id"], "session_id":sid, "notice":notice
                        }),
                    ),
                };
                for delay in [0, 250, 750] {
                    if delay > 0 {
                        tokio::time::sleep(Duration::from_millis(delay)).await;
                    }
                    if !registered {
                        registered = remote
                            .rpc("remote_project.register", project.clone())
                            .await
                            .is_ok();
                    }
                    if registered && remote.rpc(method, params.clone()).await.is_ok() {
                        break;
                    }
                    registered = false;
                }
            }
        });
    }

    pub fn bind_hook(&mut self, token: String, provider: String) {
        self.hooks = Some(HookStream::new(token, provider));
    }

    fn announce(&self, notice: Option<Notice>) {
        if let (Some(report), Some(mut notice)) = (&self.alerts, notice) {
            notice.identify_agent(self.provider);
            let _ = report.try_send(AgentAlert::Notice(notice, Some(self.detector.snapshot())));
        }
    }

    pub fn output(&mut self, data: &[u8]) {
        if let Some(hooks) = &mut self.hooks {
            let provider = hooks.provider().to_owned();
            for (event, excerpt, id, prompt_truncated) in hooks.feed(data) {
                if event == LAUNCH {
                    if let Some(id) = &id {
                        self.detector.bind_launch(&provider, id);
                    }
                    continue;
                }
                // Compaction restarts the same session in the middle of a turn.
                if event == "SessionStart"
                    && id.is_some()
                    && self.detector.hook_binding().map(|(_, id)| id) == id.as_deref()
                {
                    continue;
                }
                // A replacement SessionStart can be rejected by the activity detector
                // while the previous hook is active. Invalidate its queue first.
                let changed = self
                    .conversation
                    .as_ref()
                    .zip(id.as_ref())
                    .is_some_and(|(a, b)| a != b);
                if event == "SessionEnd"
                    || (event == "SessionStart" && self.session_seen)
                    || changed
                {
                    self.epoch += 1;
                    self.draft_submit = None;
                    if !self.queue.is_empty() {
                        self.error = Some("대화가 바뀌어 이전 요청을 보류했습니다. 취소하면 미전송 문구를 복구할 수 있습니다.");
                    }
                    for item in &mut self.queue {
                        item.paused = true;
                    }
                }
                self.session_seen = true;
                if id.is_some() || event == "SessionStart" || event == "SessionEnd" {
                    self.conversation = id.clone();
                }
                if let Ok(notice) = self.detector.reporting_hook(
                    &provider,
                    &event,
                    id.as_deref(),
                    None,
                    excerpt.as_deref(),
                ) {
                    if provider == "cursor-agent" && event == "SessionStart" {
                        self.detector
                            .observe_screen(self.screen.agent_prompt_state(self.prompt_agent));
                    }
                    // A new turn, permission prompt or session change invalidates the pasted draft.
                    if matches!(self.draft_submit, Some(DraftSubmit::AwaitingEcho(_)))
                        && (matches!(event.as_str(), "SessionStart" | "SessionEnd")
                            || !self.detector.remote_echo_can_submit())
                    {
                        self.draft_submit = None;
                        self.error =
                            Some("에이전트 상태가 바뀌었습니다. 터미널의 초안을 확인하세요.");
                    }
                    if event == "UserPromptSubmit" {
                        self.confirm_manual_submit();
                    } else if matches!(event.as_str(), "SessionStart" | "SessionEnd") {
                        self.history_acks.clear();
                    }
                    self.announce(notice);
                }
                if let Some(sender) = &self.task_changes {
                    use crate::ssh_terminal::remote_task_changes::Event;
                    let signal = match event.as_str() {
                        "UserPromptSubmit" => Some(Event::Start(
                            excerpt
                                .as_deref()
                                .unwrap_or_default()
                                .lines()
                                .next()
                                .unwrap_or_default()
                                .into(),
                        )),
                        "Stop" | "StopFailure" => Some(Event::End(event == "StopFailure")),
                        "SessionEnd" => Some(Event::Abandon),
                        _ => None,
                    };
                    if let Some(signal) = signal {
                        let _ = sender.send(signal);
                    }
                }
                if event == "UserPromptSubmit" {
                    if let (Some(prompt), Some(truncated)) = (excerpt, prompt_truncated) {
                        self.record_hook_prompt(prompt, truncated, id.as_deref());
                    }
                }
            }
        }
        let text = self.decoder.push(data);
        if !text.is_empty() {
            let awaiting_paste = matches!(self.draft_submit, Some(DraftSubmit::AwaitingEcho(_)))
                && self.screen.bracketed_paste();
            self.screen.process(&text);
            if awaiting_paste && !self.screen.bracketed_paste() {
                self.draft_submit = None;
                self.error =
                    Some("터미널 입력 모드가 바뀌어 자동 전송을 멈췄습니다. 초안을 확인하세요.");
            }
            self.quota.output(&text, Instant::now());
            let (notice, _) = self.detector.output(&text);
            let prompt = self.screen.agent_prompt_state(self.prompt_agent);
            if matches!(self.draft_submit, Some(DraftSubmit::AwaitingEcho(_))) {
                self.draft_echo.settled(prompt, Instant::now());
            }
            if prompt.visible && prompt.empty {
                self.confirm_manual_submit();
            }
            let screen_notice = self.detector.observe_screen(prompt);
            self.announce(screen_notice.or(notice));
        }
        self.raw_bytes += data.len() as u64;
    }

    /// Emit saved-input anchors before any later output frame.
    pub fn drain_anchors(&mut self, stream: &Channel<Value>) {
        for offset in self.anchors.drain(..) {
            let _ = stream.send(json!({"input_history_anchor":offset}));
        }
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        if Screen::validate_size(cols, rows).is_ok() {
            self.screen.resize(cols, rows);
        }
    }

    pub fn manual(&mut self, text: &[u8]) {
        if matches!(text, b"\x1b[I" | b"\x1b[O") {
            return;
        }
        if matches!(text, b"\r" | b"\n" | b"\r\n")
            && self.queue.front().is_some_and(|item| item.pasted)
            && {
                let prompt = self.screen.agent_prompt_state(self.prompt_agent);
                prompt.visible && !prompt.empty
            }
        {
            self.draft_submit = Some(DraftSubmit::ManualEnter(Instant::now()));
            self.error = None;
        } else if matches!(self.draft_submit, Some(DraftSubmit::AwaitingEcho(_))) {
            self.draft_submit = None;
            self.error = Some(
                "터미널의 초안을 확인하세요. 중복 제출을 방지하기 위해 자동 Enter를 보류했습니다.",
            );
        }
        if !matches!(text, b"\r" | b"\n" | b"\r\n") {
            if let Some(item) = self.queue.front_mut().filter(|item| item.pasted) {
                item.edited = true;
            }
        }
        let text = String::from_utf8_lossy(text);
        self.quota.input(&text);
        if self.detector.has_launch() {
            let on_screen = self.screen.cursor_line();
            if self.typed.push(&text, &on_screen) {
                self.detector.forget_launch();
            }
        }
        self.detector.input(&text);
    }

    fn forget_switched(&mut self, submitted: &str) {
        if may_switch(submitted, false) {
            self.detector.forget_launch();
        }
    }

    fn confirm_manual_submit(&mut self) {
        if matches!(self.draft_submit, Some(DraftSubmit::ManualEnter(_))) {
            if let Some(item) = self.queue.pop_front() {
                self.record_queued(item, true);
            }
            self.draft_submit = None;
            self.error = None;
        }
    }

    pub fn confirm_write(&mut self) {
        if let Some((item, ready)) = self.written_next.take() {
            self.record_queued(item, ready);
        }
    }

    fn record_queued(&mut self, item: Queued, track_request: bool) {
        if !item.edited {
            if track_request {
                self.detector.note_managed_request(&item.text);
            }
            let key = item.id.to_string();
            self.record_managed_input(item.text, key, Some(item.queued_at));
        }
    }

    pub fn record_command(&mut self, text: String) {
        self.detector.note_managed_request(&text);
        self.record_managed_input(text, uuid::Uuid::new_v4().to_string(), None);
    }

    fn record_managed_input(&mut self, text: String, key: String, queued_at: Option<i64>) {
        if self.record_input(&text, key, queued_at, false, None) && self.hooks.is_some() {
            self.history_acks.expect(&text, None, "");
        }
    }

    fn record_hook_prompt(&mut self, text: String, truncated: bool, id: Option<&str>) {
        let binding = self
            .detector
            .hook_binding()
            .map(|(_, conversation)| conversation);
        let matches_conversation = id.is_none() || binding.is_none() || binding == id;
        if !matches_conversation || self.history_acks.consume(&text, truncated).is_none() {
            self.record_input(&text, uuid::Uuid::new_v4().to_string(), None, truncated, id);
        }
    }

    fn record_input(
        &mut self,
        text: &str,
        key: String,
        queued_at: Option<i64>,
        truncated: bool,
        id: Option<&str>,
    ) -> bool {
        let Some(sink) = &self.history_sink else {
            return false;
        };
        let (provider, conversation) = self.detector.hook_binding().unwrap_or((self.provider, ""));
        let offset = self.raw_bytes;
        let saved = sink(json!({
            "prompt":text,"event_id":key,"queued_at":queued_at,"sent_at":now_ms(),
            "provider":provider,"conversation_id":id.unwrap_or(conversation),"truncated":truncated,
            "output_offset":offset
        }));
        if saved {
            self.anchors.push(offset);
        } else {
            self.error = Some("입력은 전송했지만 이력을 저장하지 못했습니다.");
        }
        saved
    }

    pub fn command(&mut self, text: &str) -> Result<Vec<u8>, String> {
        if text.len() > 200 || !text.starts_with(['/', '$']) || text.chars().any(char::is_control) {
            return Err("CLI 명령·스킬은 / 또는 $로 시작하는 한 줄이어야 합니다.".into());
        }
        let prompt = self.screen.agent_prompt_state(self.prompt_agent);
        if !self.queue.is_empty()
            || self.draft_submit.is_some()
            || !self.detector.remote_ready()
            || !prompt.visible
            || !prompt.empty
        {
            return Err("에이전트 입력창이 비고 준비되면 명령을 다시 실행하세요.".into());
        }
        let data = format!("{text}\r").into_bytes();
        self.manual(&data);
        Ok(data)
    }

    /// Cancels one waiting input and reports what the caller may safely restore.
    /// `Ok(Some(text))`: the item was never pasted, so its exact text can be restored.
    /// `Ok(None)`: the item was already pasted; submission is stopped but the draft
    /// stays in the terminal prompt, so nothing may be restored (it would duplicate).
    /// `Err`: the item is gone (already sent, sent now, or cancelled).
    pub fn cancel(&mut self, id: u64) -> Result<Option<String>, String> {
        self.error = None;
        let Some(index) = self.queue.iter().position(|item| item.id == id) else {
            return Err("이미 전송되었거나 취소된 대기 입력입니다.".into());
        };
        let item = self.queue.remove(index).unwrap();
        if item.pasted {
            if index == 0 {
                self.draft_submit = None;
            }
            self.error = Some(
                "취소했지만 이미 붙여넣은 초안이 터미널 입력창에 남아 있습니다. 직접 지우거나 제출하세요.",
            );
            return Ok(None);
        }
        Ok(Some(item.text))
    }

    fn toggle_queued(&mut self, id: u64, paused: Option<bool>) -> Result<bool, &'static str> {
        let item = self
            .queue
            .iter_mut()
            .find(|item| item.id == id && !item.pasted)
            .ok_or("대기 입력을 찾을 수 없습니다.")?;
        if item.epoch != self.epoch {
            return Err("대화가 바뀌어 이전 요청을 보류했습니다.");
        }
        item.paused = paused.unwrap_or(!item.paused);
        Ok(item.paused)
    }

    fn prepare_send_now(&mut self, id: u64) -> Result<Vec<u8>, &'static str> {
        if self.queue.front().is_some_and(|item| item.pasted) {
            return Err("붙여넣은 초안을 먼저 확인한 뒤 다시 보내세요.");
        }
        let index = self
            .queue
            .iter()
            .position(|item| item.id == id && !item.pasted)
            .ok_or("대기 입력을 찾을 수 없습니다.")?;
        if self.queue[index].epoch != self.epoch {
            return Err("대화가 바뀌어 이전 요청을 보류했습니다.");
        }
        let prompt = self.screen.agent_prompt_state(self.prompt_agent);
        if !prompt.visible
            || !prompt.empty
            || !prompt.agent_composer
            || self.detector.snapshot()["state"] == "blocked"
        {
            return Err("지금 보낼 수 없습니다. 터미널의 초안이나 승인 화면을 확인하세요.");
        }
        let text = self.queue[index].text.clone();
        let mut data = self
            .paste(&text)
            .ok_or("여러 줄 입력을 즉시 보내려면 에이전트의 붙여넣기 모드가 필요합니다.")?;
        data.push(b'\r');
        let ready = self.detector.remote_ready();
        self.written_next = self.queue.remove(index).map(|item| (item, ready));
        self.quota.input(&format!("{text}\n"));
        self.forget_switched(&text);
        self.detector.scheduled_remote_input();
        Ok(data)
    }

    pub fn queue_action(
        &mut self,
        operation: Composer,
    ) -> Result<(Value, Option<Vec<u8>>), String> {
        if !matches!(operation, Composer::Quick { .. }) {
            self.error = None;
        }
        match operation {
            Composer::Quick { id, epoch, text } => {
                // One terminal actor serializes lookup and insertion, including late RPCs.
                if let Some(&(original, item)) = self.receipts.get(&id) {
                    let receipt = if original == epoch {
                        json!({"status":"pending","id":item})
                    } else {
                        json!({"status":"changed"})
                    };
                    return Ok((receipt, None));
                }
                if epoch != self.epoch {
                    return Ok((json!({"status":"changed"}), None));
                }
                let Some(text) = text else {
                    return Ok((json!({"status":"unknown"}), None));
                };
                if self.queue.len() >= 32 {
                    return Ok((json!({"status":"full"}), None));
                }
                let result = self.queue_action(Composer::Add { text, due_at: None })?;
                self.receipts.insert(id, (epoch, self.next_id));
                Ok(result)
            }
            Composer::Add { .. } => {
                self.apply(operation);
                if let Some(error) = self.error.take() {
                    return Err(error.to_owned());
                }
                Ok((json!({"status":"pending","id":self.next_id}), None))
            }
            Composer::Cancel(id) => {
                let restore = self.cancel(id)?;
                Ok((
                    json!({"ok":true,"restore_text":restore,"draft_left":restore.is_none()}),
                    None,
                ))
            }
            Composer::Toggle { id, paused } => Ok((
                json!({"ok":true,"paused":self.toggle_queued(id, paused)?}),
                None,
            )),
            Composer::SendNow(id) => Ok((
                json!({"ok":true,"status":"submitted"}),
                Some(self.prepare_send_now(id)?),
            )),
            _ => Err("대기 항목 작업을 확인하세요.".into()),
        }
    }

    pub fn apply(&mut self, operation: Composer) -> Option<Vec<u8>> {
        self.error = None;
        match operation {
            Composer::Quick { .. } => self.error = Some("접수 확인이 필요합니다."),
            Composer::Add { text, due_at } if self.queue.len() < 32 => {
                self.next_id += 1;
                // Held requests remain recoverable without blocking the new conversation.
                let at = self
                    .queue
                    .iter()
                    .position(|q| q.epoch != self.epoch)
                    .unwrap_or(self.queue.len());
                self.queue.insert(
                    at,
                    Queued {
                        epoch: self.epoch,
                        id: self.next_id,
                        text,
                        due_at,
                        queued_at: now_ms(),
                        paused: false,
                        pasted: false,
                        edited: false,
                    },
                );
            }
            Composer::Add { .. } => self.error = Some("터미널당 대기 입력은 32개까지 가능합니다."),
            Composer::Cancel(id) => {
                let _ = self.cancel(id);
            }
            Composer::Toggle { id, paused } => {
                self.error = self.toggle_queued(id, paused).err();
            }
            Composer::SendNow(id) => match self.prepare_send_now(id) {
                Ok(data) => return Some(data),
                Err(error) => self.error = Some(error),
            },
            Composer::Insert(text) => {
                if let Some(bytes) = self.paste(&text) {
                    self.manual(&bytes);
                    return Some(bytes);
                }
                self.error = Some("에이전트의 여러 줄 붙여넣기가 준비되면 다시 시도하세요.");
            }
        }
        None
    }

    pub fn tick(&mut self) -> Option<Vec<u8>> {
        let notice = self.detector.idle();
        self.announce(notice);
        if let (Some(report), Some(notice)) = (&self.alerts, self.quota.poll(Instant::now())) {
            if let Err(mpsc::error::TrySendError::Full(AgentAlert::Quota(notice))) =
                report.try_send(AgentAlert::Quota(notice))
            {
                self.quota.retry(notice);
            }
        }
        let item = self.queue.front()?;
        if item.epoch != self.epoch {
            return None;
        }
        let prompt = self.screen.agent_prompt_state(self.prompt_agent);
        if let Some(DraftSubmit::AwaitingEcho(since)) = self.draft_submit {
            let stable = !self.prompt_agent.needs_draft_echo()
                || self.draft_echo.settled(prompt, Instant::now());
            if since.elapsed() >= Duration::from_secs(5) {
                self.draft_submit = None;
                self.error =
                    Some("초안 확인이 필요합니다. 내용을 확인하고 터미널에서 직접 제출하세요.");
            } else if stable
                && since.elapsed() >= Duration::from_millis(350)
                && prompt.visible
                && !prompt.empty
                && self.detector.remote_echo_can_submit()
            {
                self.draft_submit = None;
                if let Some(item) = self.queue.pop_front() {
                    self.forget_switched(&item.text);
                    self.quota.input(&format!("{}\n", item.text));
                    self.written_next = Some((item, true));
                }
                self.detector.scheduled_remote_input();
                return Some(vec![b'\r']);
            }
            return None;
        }
        let now = now_ms() as u64;
        if item.pasted
            || item.paused
            || item.due_at.is_some_and(|at| at > now)
            || !self.detector.remote_ready()
            || !prompt.empty
        {
            return None;
        }
        let Some(data) = self.paste(&item.text) else {
            self.error = Some("에이전트의 여러 줄 붙여넣기를 기다리고 있습니다.");
            return None;
        };
        self.error = None;
        self.queue.front_mut().unwrap().pasted = true;
        self.draft_echo = Default::default();
        self.draft_submit = Some(DraftSubmit::AwaitingEcho(Instant::now()));
        Some(data)
    }

    fn paste(&self, text: &str) -> Option<Vec<u8>> {
        if self.screen.bracketed_paste() {
            return Some(format!("\x1b[200~{text}\x1b[201~").into_bytes());
        }
        (!text.contains(['\n', '\t'])).then(|| text.as_bytes().to_vec())
    }

    pub fn notify(&mut self, stream: &Channel<Value>) {
        self.drain_anchors(stream);
        let mut state = self.detector.snapshot();
        state["request_epoch"] = json!(self.epoch);
        state["terminal_ready"] = json!(self.detector.remote_ready());
        state["followup_ready"] = state["terminal_ready"].clone();
        if state["terminal_ready"] == true && state["state"] == "unknown" {
            state["state"] = json!("idle");
        }
        let submitting = match self.draft_submit {
            Some(DraftSubmit::AwaitingEcho(since) | DraftSubmit::ManualEnter(since)) => {
                since.elapsed() < Duration::from_secs(5)
            }
            None => false,
        };
        state["queue"] = json!(self
            .queue
            .iter()
            .map(|item| json!({
                "id":item.id,"preview":item.text.chars().take(100).collect::<String>(),
                "stale":item.epoch!=self.epoch,"paused":item.paused,"pasted":item.pasted,"due_at":item.due_at,
                "submitting":item.pasted && submitting
            }))
            .collect::<Vec<_>>());
        state["message"] = json!(self.error);
        if state != self.last {
            let _ = stream.send(json!({"agent":state}));
            self.last = state;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const READY: &str = "\x1b[2J\x1b[1;1HOpenAI Codex\x1b[10;1H› Ask Codex to do anything\x1b[14;1H? for shortcuts\x1b[10;3H\x1b[?2004h";

    #[test]
    fn one_mib_composer_keeps_one_paste_and_rejects_distinct_invalid_inputs() {
        let text = "한🧪\n".repeat(131072);
        let parse = |value: &str| Composer::parse("agent-submit", &json!({"text":value}));
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        agent.output(READY.as_bytes());
        agent.apply(parse(&text).unwrap());
        assert_eq!(agent.queue.len(), 1);
        let data = agent.apply(Composer::SendNow(agent.queue[0].id)).unwrap();
        assert_eq!(data, format!("\x1b[200~{text}\x1b[201~\r").as_bytes());
        assert!(agent.queue.is_empty());
        assert!(parse(&format!("{text}x")).err().unwrap().contains("1 MiB"));
        assert!(parse("  ").err().unwrap().contains("Enter a message"));
        assert!(parse("bad\x1b").err().unwrap().contains("control"));
    }

    #[test]
    fn quick_receipt_is_idempotent_after_dequeue_and_lookup_never_writes() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        let id = uuid::Uuid::new_v4();
        let quick = |id: uuid::Uuid, lookup| {
            Composer::parse("agent-submit", &json!({
            "requestId":id.to_string(), "receipt":true, "epoch":0, "lookup":lookup, "text":"test"
        })).unwrap()
        };
        assert_eq!(
            agent.queue_action(quick(id, true)).unwrap().0["status"],
            "unknown"
        );
        assert!(agent.queue.is_empty());
        let first = agent.queue_action(quick(id, false)).unwrap();
        assert_eq!(first.0["status"], "pending");
        assert_eq!(agent.queue_action(quick(id, false)).unwrap(), first);
        assert_eq!(agent.pending_count(), 1);
        agent.output(READY.as_bytes());
        assert!(agent.prepare_send_now(1).is_ok());
        assert_eq!(agent.queue_action(quick(id, true)).unwrap(), first);
        assert_eq!(agent.queue_action(quick(id, false)).unwrap(), first);
        assert_eq!(agent.pending_count(), 0);
        agent.epoch += 1;
        assert_eq!(agent.queue_action(quick(id, true)).unwrap(), first);
        assert_eq!(agent.queue_action(quick(id, false)).unwrap(), first);
        assert_eq!(agent.pending_count(), 0);
        agent
            .queue_action(Composer::Quick {
                id: uuid::Uuid::new_v4(),
                epoch: 1,
                text: Some("test".into()),
            })
            .unwrap();
        assert_eq!(agent.pending_count(), 1);
    }

    #[test]
    fn session_change_blocks_old_paste_enter_and_late_requests() {
        for launch in [Launch::Claude, Launch::Codex, Launch::Cursor] {
            let mut agent = AgentSession::new(launch, 100, 24).unwrap();
            let provider = launch.program().unwrap();
            let start = if provider == "cursor-agent" {
                "sessionStart"
            } else {
                "SessionStart"
            };
            let frame = format!("\x1b]7502;t;{provider};{start}\x07");
            agent.bind_hook("t".into(), provider.into());
            agent.output(frame.as_bytes());
            agent.apply(Composer::Add {
                text: "before".into(),
                due_at: None,
            });
            assert_eq!(agent.epoch, 0);
            agent.draft_submit = Some(DraftSubmit::AwaitingEcho(Instant::now()));
            agent.output(frame.as_bytes());
            assert_eq!(agent.epoch, 1, "{provider}");
            assert!(agent.draft_submit.is_none());
            assert!(agent.queue[0].paused);
            assert!(agent.tick().is_none());
            assert!(agent.prepare_send_now(1).is_err());
            assert!(agent.toggle_queued(1, Some(false)).is_err());
            let late = Composer::Quick {
                id: uuid::Uuid::new_v4(),
                epoch: 0,
                text: Some("late".into()),
            };
            assert_eq!(agent.queue_action(late).unwrap().0["status"], "changed");
            agent.apply(Composer::Add {
                text: "after".into(),
                due_at: None,
            });
            assert_eq!(agent.queue[0].text, "after");
            assert_eq!(agent.cancel(1).unwrap().unwrap(), "before");
        }
    }

    #[test]
    fn send_now_preserves_queue_on_unknown_draft_or_approval() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        agent.apply(Composer::Add {
            text: "hello".into(),
            due_at: None,
        });
        assert!(agent.prepare_send_now(1).is_err());
        agent.output(READY.as_bytes());
        agent.output(b"\x1b[10;3Hmy draft\x1b[K");
        assert!(agent.prepare_send_now(1).is_err());
        agent.output(b"\x1b[2J\x1b[1;1HWaiting for approval");
        assert!(agent.prepare_send_now(1).is_err());
        assert_eq!(agent.cancel(1).unwrap().unwrap(), "hello");
    }

    const UNIFIED: &str = "\x1b[?2004h\x1b[10;1H╭───────────────────────────╮\x1b[11;1H│ ❯                         │\x1b[12;1H╰───── Auto · auto-review ──╯\x1b[14;1H Shift+Tab:mode   Ctrl+x:shortcuts      [unified]";

    #[test]
    fn cursor_unified_send_now_keeps_a_draft_and_sends_once_when_cleared() {
        let mut agent = AgentSession::new(Launch::Cursor, 100, 24).unwrap();
        agent.apply(Composer::Add {
            text: "hello".into(),
            due_at: None,
        });
        agent.output(UNIFIED.as_bytes());
        agent.output(b"\x1b[11;5Hmy draft");
        assert!(agent.prepare_send_now(1).is_err());
        agent.output(UNIFIED.as_bytes());
        assert_eq!(
            agent.prepare_send_now(1).unwrap(),
            b"\x1b[200~hello\x1b[201~\r"
        );
        assert!(agent.prepare_send_now(1).is_err());
    }

    #[test]
    fn remote_hook_queue_waits_for_completion_and_submits_once() {
        let mut sessions = vec![];
        for (launch, screen) in [
            (Launch::Codex, READY),
            (Launch::Cursor, "\x1b[?2004h\x1b[10;1H  → Plan, search, build anything\x1b[14;1H  Ask (shift+tab to cycle)"),
            (Launch::Cursor, UNIFIED),
            (Launch::Claude, "\x1b[?2004h\x1b[8;1HClaude Code\x1b[10;1H────────────────────\x1b[11;1H❯ \x1b[12;1H────────────────────\x1b[13;1H  ⏵⏵ auto mode on (shift+tab to cycle)\x1b[11;3H"),
            (Launch::Gemini, "\x1b[?2004h\x1b[10;1H> Type your message or @path/to/file\x1b[10;3H\x1b]0;◇  Ready (fixture)\x07"),
        ] {
            let p = launch.program().unwrap();
            let mut agent = AgentSession::new(launch, 100, 24).unwrap();
            agent.bind_hook("t".into(), p.into());
            let events = match launch {
                Launch::Cursor => ["sessionStart", "beforeSubmitPrompt", "stop"],
                Launch::Gemini => ["SessionStart", "BeforeAgent", "AfterAgent"],
                _ => ["SessionStart", "UserPromptSubmit", "Stop"],
            };
            for event in events {
                agent.output(format!("\x1b]7502;t;{p};{event}\x07").as_bytes());
            }
            agent.output(screen.as_bytes());
            agent.apply(Composer::Add { text:"hello".into(), due_at:None });
            assert!(agent.tick().is_none());
            sessions.push((agent,p));
        }
        std::thread::sleep(Duration::from_millis(1600));
        for (mut agent, p) in sessions {
            assert_eq!(
                agent.tick(),
                Some(b"\x1b[200~hello\x1b[201~".to_vec()),
                "{p}"
            );
            assert!(agent.tick().is_none());
            if p == "codex" {
                agent.output(b"\x1b[10;3Hhello\x1b[K");
                agent.draft_submit = Some(DraftSubmit::AwaitingEcho(
                    Instant::now() - Duration::from_secs(1),
                ));
                assert!(agent.tick().is_none(), "do not submit during a redraw");
                std::thread::sleep(Duration::from_millis(170));
                assert_eq!(agent.tick(), Some(vec![b'\r']));
                agent.output(b"\x1b]7502;t;codex;Stop\x07");
                assert!(!agent.detector.remote_echo_can_submit());
                assert!(agent.queue.is_empty());
            } else if p == "claude" {
                agent.output(b"\x1b[11;3Hhello\x1b[K\x1b]7502;t;claude;PermissionRequest\x07");
                agent.draft_submit = Some(DraftSubmit::AwaitingEcho(
                    Instant::now() - Duration::from_secs(1),
                ));
                assert!(agent.tick().is_none());
                assert_eq!(agent.queue.len(), 1);
            } else {
                let end = if p == "cursor-agent" {
                    "sessionEnd"
                } else {
                    "SessionEnd"
                };
                agent.output(format!("\x1b]7502;t;{p};{end}\x07").as_bytes());
                assert!(agent.draft_submit.is_none());
                assert_eq!(agent.queue.len(), 1);
            }
        }
    }

    #[test]
    fn cli_command_requires_an_empty_ready_agent_and_no_queue() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        assert!(agent.command("/goal").is_err());
        agent.output(READY.as_bytes());
        assert!(agent.command("/goal\nother").is_err());
        agent.apply(Composer::Add {
            text: "queued".into(),
            due_at: None,
        });
        assert!(agent.command("/goal").is_err());
        agent.queue.clear();
        std::thread::sleep(Duration::from_millis(1600));
        assert_eq!(agent.command("/goal"), Ok(b"/goal\r".to_vec()));
    }

    #[test]
    fn agent_exit_returns_to_an_interactive_shell() {
        for launch in [Launch::Claude, Launch::Codex] {
            let docker = launch.container_command();
            assert!(docker.contains("then :; fi; printf"));
            assert!(docker.contains("wincmux-shell-ready"));
            assert!(docker.contains(CONTAINER_SHELL));
            assert!(!docker.contains("exec \"$executable\""));
            let ssh = launch.command("/tmp", false);
            assert!(ssh.contains(SSH_SHELL));
        }
    }

    #[test]
    fn saved_conversations_resume_through_agent_commands() {
        let id = "01a1ec05-2e34-7501-a052-3ee0951e1f54";
        let claude = Launch::Claude.container_resume_command(Some(id), false);
        assert!(claude.contains(&format!("\"$executable\" --resume {id}")));
        assert!(claude.contains("wincmux-shell-ready"));
        let codex = Launch::Codex.resume_command("/app/project", false, Some(id), false);
        assert!(codex.contains(&format!(
            "\"$executable\" ${{wincmux_daemon_arg:-}} resume {id}"
        )));
        assert!(codex.contains("login --device-auth"));
        assert!(Launch::Claude
            .container_resume_command(None, true)
            .contains("\"$executable\" --resume"));
    }

    #[test]
    fn launch_reports_the_id_given_to_the_cli() {
        let id = "01a1ec05-2e34-7501-a052-3ee0951e1f54";
        let new = Launch::Claude.container_command();
        let assigned = new.split("--session-id ").nth(1).unwrap();
        let assigned = uuid::Uuid::parse_str(&assigned[..36]).unwrap().to_string();
        assert!(new.contains(&launch_marker("claude", &assigned)));
        assert!(new.contains("\"$executable\" ${wincmux_session_arg:-}; then"));
        assert_ne!(new, Launch::Claude.container_command());
        let mcp = Launch::Claude.container_mcp("--fixture");
        assert!(mcp.contains("${wincmux_session_arg:-} --fixture"));
        for launch in [Launch::Claude, Launch::Codex, Launch::Cursor] {
            let marker = launch_marker(launch.program().unwrap(), id);
            assert!(launch
                .container_resume_command(Some(id), false)
                .contains(&marker));
            let picker = launch.container_resume_command(None, true);
            assert!(!picker.contains(";Launch;") && !picker.contains("--session-id"));
        }
        assert!(!Launch::Codex.container_command().contains(";Launch;"));
    }

    #[test]
    fn launched_conversation_follows_switches_without_hooks() {
        let id = "5aa68522-d211-4803-b291-357338a846ad";
        let start = || {
            let mut agent = AgentSession::new(Launch::Claude, 100, 24).unwrap();
            agent.bind_hook("token".into(), "claude".into());
            agent.output(format!("\x1b]7502;token;claude;Launch;;{id}\x07").as_bytes());
            agent
        };
        let known = |agent: &AgentSession| {
            let state = agent.detector.snapshot();
            assert_eq!(
                state["work_provider"].is_string(),
                state["conversation_id"] == id
            );
            state["conversation_id"] == id
        };
        for input in [
            "hello\r",
            "/model\r",
            "/compact now\r",
            "\x1b[200~see\n/clear\x1b[201~\r",
            "\x1b[A\r",
            "/clear",
        ] {
            let mut agent = start();
            agent.manual(input.as_bytes());
            assert!(known(&agent), "{input:?}");
        }
        for input in ["/clear\r", "/res\r", "x\x7f/new\r", "/m\x1b[B\r", "/cl\t\r"] {
            let mut agent = start();
            for byte in input.bytes() {
                agent.manual(&[byte]);
            }
            assert!(!known(&agent), "{input:?}");
        }
        // A command recalled from history is only visible on screen.
        let mut agent = start();
        agent.output("❯ /clear".as_bytes());
        agent.manual(b"\r");
        assert!(!known(&agent));
    }

    #[test]
    fn compaction_keeps_the_running_turn() {
        let id = "5aa68522-d211-4803-b291-357338a846ad";
        let mut agent = AgentSession::new(Launch::Claude, 100, 24).unwrap();
        agent.bind_hook("token".into(), "claude".into());
        let start = format!("\x1b]7502;token;claude;SessionStart;;{id}\x07");
        agent.output(start.as_bytes());
        assert_eq!(agent.detector.snapshot()["conversation_id"], id);
        agent.output(b"\x1b]7502;token;claude;UserPromptSubmit\x07");
        let epoch = agent.epoch;
        agent.output(start.as_bytes());
        assert_eq!(agent.detector.snapshot()["state"], "working");
        assert_eq!(agent.epoch, epoch);
    }

    #[test]
    fn installed_agent_is_on_new_shell_and_agent_paths() {
        for script in [CONTAINER_SHELL, SSH_SHELL] {
            assert!(script.starts_with(USER_BIN_PATH));
        }
        for launch in [Launch::Claude, Launch::Codex] {
            assert!(launch.container_command().starts_with(USER_BIN_PATH));
        }
        let guide = Launch::Codex
            .install_guide("WINCMUX_AGENT_MISSING")
            .unwrap();
        assert!(guide.command.contains("export PATH; codex --version"));
        assert!(guide
            .install_command
            .contains("export PATH; codex --version"));
    }

    #[test]
    fn codex_uses_device_login_only_when_no_credential_is_available() {
        let codex = Launch::Codex.container_command();
        assert!(
            codex.contains("login status >/dev/null 2>&1 || \"$executable\" login --device-auth")
        );
        assert!(codex.contains("OPENAI_API_KEY"));
        assert!(codex.contains("CODEX_ACCESS_TOKEN"));
        assert!(codex.contains("then \"$executable\" ${wincmux_daemon_arg:-}; else printf"));
        assert!(!Launch::Claude.container_command().contains("--device-auth"));
    }

    #[test]
    fn sends_a_selected_queued_message_immediately_and_keeps_the_rest() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        agent.output(READY.as_bytes());
        for text in ["first", "second"] {
            agent.apply(Composer::Add {
                text: text.into(),
                due_at: None,
            });
        }
        let selected = agent.queue[1].id;
        let data = agent.apply(Composer::SendNow(selected));
        assert_eq!(data, Some(b"\x1b[200~second\x1b[201~\r".to_vec()));
        assert_eq!(agent.queue.len(), 1);
        assert_eq!(agent.queue[0].text, "first");
    }

    #[test]
    fn queue_action_retries_the_desired_pause_state_without_toggling_again() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        agent.apply(Composer::Add {
            text: "queued".into(),
            due_at: None,
        });
        let id = agent.queue[0].id;
        for paused in [true, true, false] {
            let (receipt, output) = agent
                .queue_action(Composer::Toggle {
                    id,
                    paused: Some(paused),
                })
                .unwrap();
            assert_eq!(receipt["paused"], paused);
            assert_eq!(agent.queue[0].paused, paused);
            assert!(output.is_none());
        }
        assert!(agent
            .queue_action(Composer::Toggle {
                id: id + 1,
                paused: Some(true)
            })
            .is_err());
    }

    #[test]
    fn cancel_returns_exact_text_only_for_unpasted_items() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        let long = "x".repeat(300);
        for text in [long.as_str(), "second"] {
            agent.apply(Composer::Add {
                text: text.into(),
                due_at: None,
            });
        }
        let (first, second) = (agent.queue[0].id, agent.queue[1].id);
        assert_eq!(agent.cancel(second).unwrap().as_deref(), Some("second"));
        // A missing item (already sent or cancelled) is an error, never a restorable success.
        assert!(agent.cancel(second).is_err());
        assert!(agent.cancel(999).is_err());
        agent.queue[0].pasted = true;
        agent.draft_submit = Some(DraftSubmit::AwaitingEcho(Instant::now()));
        assert_eq!(agent.cancel(first).unwrap(), None);
        assert!(agent.draft_submit.is_none());
        assert!(agent.error.unwrap().contains("남아 있습니다"));
        assert!(agent.queue.is_empty());
    }

    #[test]
    fn immediate_send_keeps_the_queue_when_another_draft_is_pasted() {
        let mut agent = AgentSession::new(Launch::Claude, 100, 24).unwrap();
        agent.apply(Composer::Add {
            text: "first".into(),
            due_at: None,
        });
        agent.apply(Composer::Add {
            text: "second".into(),
            due_at: None,
        });
        agent.queue[0].pasted = true;
        let selected = agent.queue[1].id;
        assert!(agent.apply(Composer::SendNow(selected)).is_none());
        assert_eq!(agent.queue.len(), 2);
        assert!(agent.error.is_some());
    }

    #[test]
    fn pasted_followup_submits_when_visible_even_if_detector_state_changed() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        agent.output(READY.as_bytes());
        agent.apply(Composer::Add {
            text: "second question".into(),
            due_at: None,
        });
        std::thread::sleep(Duration::from_millis(1600));
        assert_eq!(
            agent.tick(),
            Some(b"\x1b[200~second question\x1b[201~".to_vec())
        );
        agent.detector.scheduled_terminal_input();
        agent.output(b"\x1b[10;1H\x1b[2K\xe2\x80\xba second question\x1b[10;18H");
        assert!(!agent.detector.terminal_pasted_followup_can_submit());
        agent.draft_submit = Some(DraftSubmit::AwaitingEcho(
            Instant::now() - Duration::from_millis(500),
        ));
        assert!(agent.tick().is_none(), "do not submit during a redraw");
        std::thread::sleep(Duration::from_millis(170));
        assert_eq!(agent.tick(), Some(vec![b'\r']));
        assert!(agent.queue.is_empty());
    }

    #[test]
    fn shell_handoff_detects_a_split_terminal_marker() {
        let mut handoff = ShellHandoff::default();
        assert!(!handoff.observe(b"terminal output\x1b]777;wincmux-"));
        assert!(handoff.observe(b"shell-ready\x07root@container:/app# "));
        assert!(!handoff.observe(b"shell prompt"));
    }

    #[test]
    fn gemini_install_guide_only_lists_its_missing_dependencies() {
        let launch = Launch::parse(&json!("gemini")).unwrap();
        let guide = launch
            .install_guide(
                "WINCMUX_AGENT_MISSING\nWINCMUX_INSTALL_NEEDS=npm\nWINCMUX_INSTALL_NEEDS=curl",
            )
            .unwrap();
        assert_eq!(guide.command, "npm install -g @google/gemini-cli");
        assert_eq!(
            guide.install_command,
            "npm install -g @google/gemini-cli && gemini --version"
        );
        assert_eq!(guide.verify, "gemini --version");
        assert_eq!(guide.missing_tools, ["npm"]);
    }

    #[test]
    fn claude_install_command_reports_download_failures_and_checks_the_installed_binary() {
        let guide = Launch::Claude
            .install_guide("WINCMUX_AGENT_MISSING")
            .unwrap();
        assert!(guide.command.contains("set -o pipefail"));
        assert!(guide.install_command.contains("set -o pipefail"));
        assert!(guide
            .install_command
            .contains("curl -fL https://claude.ai/install.sh"));
        assert!(guide.install_command.contains("claude --version"));
        assert_eq!(
            serde_json::to_value(&guide).unwrap()["install_command"],
            guide.install_command
        );
        assert_eq!(guide.missing_tools, Vec::<&str>::new());
    }

    #[test]
    fn gemini_followup_waits_for_its_ready_prompt() {
        let mut agent = AgentSession::new(Launch::Gemini, 100, 24).unwrap();
        agent.apply(Composer::Add {
            text: "hello".into(),
            due_at: None,
        });
        assert!(agent.tick().is_none());
        agent.output(b"\x1b[?2004h\x1b[10;1H> Type your message or @path/to/file\x1b[10;3H");
        assert!(agent.tick().is_none());
        agent.output("\x1b]0;◇  Ready (fixture)\x07".as_bytes());
        std::thread::sleep(Duration::from_millis(1600));
        assert_eq!(agent.tick(), Some(b"\x1b[200~hello\x1b[201~".to_vec()));
    }

    #[test]
    fn sends_in_order_only_after_the_next_idle_composer() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        for text in ["first", "second"] {
            agent.apply(Composer::Add {
                text: text.into(),
                due_at: None,
            });
        }
        assert!(agent.tick().is_none());
        agent.output(READY.as_bytes());
        std::thread::sleep(Duration::from_millis(1600));
        assert_eq!(agent.tick(), Some(b"\x1b[200~first\x1b[201~".to_vec()));
        agent.draft_submit = Some(DraftSubmit::AwaitingEcho(
            Instant::now() - Duration::from_millis(500),
        ));
        assert!(
            agent.tick().is_none(),
            "wait for the agent to render the draft"
        );
        agent.output("\x1b[10;1H\x1b[2K› first".as_bytes());
        assert!(agent.tick().is_none(), "do not submit during a redraw");
        std::thread::sleep(Duration::from_millis(170));
        assert_eq!(agent.tick(), Some(vec![b'\r']));
        agent.output(b"\x1b[2J\x1b[1;1HWorking");
        assert!(agent.tick().is_none(), "keep the second input waiting");
        agent.output(READY.as_bytes());
        assert!(
            agent.tick().is_none(),
            "a redrawn prompt alone cannot complete the turn"
        );
        agent.output("\x1b[6;1H✻ Worked for 2s · done\x1b[10;3H".as_bytes());
        std::thread::sleep(Duration::from_millis(1600));
        assert_eq!(agent.tick(), Some(b"\x1b[200~second\x1b[201~".to_vec()));
    }

    #[test]
    fn leaves_a_pasted_draft_for_manual_review_after_keyboard_input() {
        let mut agent = AgentSession::new(Launch::Claude, 100, 24).unwrap();
        agent.apply(Composer::Add {
            text: "draft".into(),
            due_at: None,
        });
        agent.queue.front_mut().unwrap().pasted = true;
        agent.draft_submit = Some(DraftSubmit::AwaitingEcho(Instant::now()));
        agent.manual(b"x");
        assert!(agent.tick().is_none());
        assert!(agent.error.is_some());
        assert!(agent.queue.front().unwrap().pasted);
    }

    #[test]
    fn submits_a_claude_multiline_draft_with_the_cursor_on_the_second_line() {
        let mut agent = AgentSession::new(Launch::Claude, 100, 24).unwrap();
        agent.output(
            "──────────────\r\n❯ 첫 줄\r\n  둘째 줄\r\n──────────────\x1b[3;10H".as_bytes(),
        );
        agent.apply(Composer::Add {
            text: "첫 줄\n둘째 줄".into(),
            due_at: None,
        });
        agent.queue.front_mut().unwrap().pasted = true;
        agent.draft_submit = Some(DraftSubmit::AwaitingEcho(
            Instant::now() - Duration::from_millis(500),
        ));
        assert!(agent.tick().is_none(), "do not submit during a redraw");
        std::thread::sleep(Duration::from_millis(170));
        assert_eq!(agent.tick(), Some(vec![b'\r']));
        assert_eq!(agent.pending_count(), 0);
    }

    #[test]
    fn manual_enter_retires_only_the_draft_the_agent_consumes() {
        let mut agent = AgentSession::new(Launch::Claude, 100, 24).unwrap();
        for text in ["draft", "next"] {
            agent.apply(Composer::Add {
                text: text.into(),
                due_at: None,
            });
        }
        agent.output("──────────────\r\n❯ draft\r\n──────────────\x1b[2;8H".as_bytes());
        agent.queue.front_mut().unwrap().pasted = true;
        agent.draft_submit = Some(DraftSubmit::AwaitingEcho(Instant::now()));
        agent.manual(b"\r");
        assert!(
            agent.tick().is_none(),
            "manual Enter must suppress automatic Enter"
        );
        assert_eq!(
            agent.pending_count(),
            2,
            "wait for the agent to consume the draft"
        );
        agent.output("\x1b[2J\x1b[H──────────────\r\n❯ \r\n──────────────\x1b[2;3H".as_bytes());
        assert_eq!(agent.pending_count(), 1);
        assert_eq!(agent.queue.front().unwrap().text, "next");
        assert!(agent.error.is_none());
    }

    #[test]
    fn leaving_paste_mode_does_not_submit_or_replay_an_unconfirmed_draft() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        agent.output(READY.as_bytes());
        agent.apply(Composer::Add {
            text: "answer".into(),
            due_at: None,
        });
        agent.queue.front_mut().unwrap().pasted = true;
        agent.draft_submit = Some(DraftSubmit::AwaitingEcho(
            Instant::now() - Duration::from_millis(500),
        ));
        agent.output("\x1b[10;1H› answer\x1b[K\x1b[?2004l".as_bytes());
        agent.output(b"\x1b[?2004h");
        assert!(agent.tick().is_none());
        std::thread::sleep(Duration::from_millis(170));
        assert!(agent.tick().is_none());
        assert_eq!(agent.pending_count(), 1);
        assert!(agent.error.is_some());
    }

    #[test]
    fn focus_reports_do_not_interrupt_pending_submission() {
        let mut agent = AgentSession::new(Launch::Codex, 100, 24).unwrap();
        agent.apply(Composer::Add {
            text: "answer".into(),
            due_at: None,
        });
        agent.output("\x1b[10;1H› answer".as_bytes());
        agent.queue.front_mut().unwrap().pasted = true;
        agent.draft_submit = Some(DraftSubmit::AwaitingEcho(
            Instant::now() - Duration::from_millis(500),
        ));
        agent.manual(b"\x1b[I");
        agent.manual(b"\x1b[O");
        assert!(agent.tick().is_none(), "do not submit during a redraw");
        std::thread::sleep(Duration::from_millis(170));
        assert_eq!(agent.tick(), Some(vec![b'\r']));
        assert_eq!(agent.pending_count(), 0);
    }

    #[test]
    fn identifies_the_claude_composer_after_the_banner_scrolls_away() {
        let mut agent = AgentSession::new(Launch::Claude, 100, 15).unwrap();
        agent.output("────────────────────\r\n❯ Try \"hello\"\r\n────────────────────\r\n1 more notice hidden (ctrl+o to expand)\x1b[2;3H".as_bytes());
        let prompt = agent.screen.agent_prompt_state(PromptAgent::Claude);
        assert!(prompt.startup_ready && prompt.empty);
        assert!(!agent.screen.prompt_state().startup_ready);
    }

    #[test]
    fn remote_hook_updates_state_only_for_its_session_token() {
        let mut agent = AgentSession::new(Launch::Claude, 100, 24).unwrap();
        agent.bind_hook("session123".into(), "claude".into());
        agent.output(b"\x1b]7502;wrong;claude;PermissionRequest\x07");
        assert_eq!(agent.detector.snapshot()["hook"]["received"], false);
        agent.output(b"\x1b]7502;session123;claude;UserPromptSubmit\x07");
        assert_eq!(agent.detector.snapshot()["state"], "working");
        agent.output(b"\x1b]7502;session123;claude;Notification\x07");
        assert_eq!(agent.detector.snapshot()["state"], "working");
        agent.output(
            b"\x1b]7502;session123;claude;Notification;7065726d697373696f6e5f70726f6d7074\x07",
        );
        assert_eq!(agent.detector.snapshot()["state"], "blocked");
        agent.output(b"\x1b]7502;session123;claude;Stop\x07");
        assert_eq!(agent.detector.snapshot()["state"], "done");
        assert_eq!(agent.detector.snapshot()["hook"]["received"], true);
    }

    #[test]
    fn saved_inputs_carry_exact_raw_stream_offsets_and_anchor_once() {
        let mut agent = AgentSession::new(Launch::Claude, 100, 24).unwrap();
        agent.bind_hook("token".into(), "claude".into());
        let (sender, mut events) = mpsc::channel(16);
        agent.history_sink = Some(Box::new(move |input| sender.try_send(input).is_ok()));
        let prefix = "한글\x1b[2J".as_bytes();
        agent.output(prefix);
        assert_eq!(agent.raw_bytes, prefix.len() as u64);
        let hex = "hi".bytes().map(|b| format!("{b:02x}")).collect::<String>();
        let frame = format!("\x1b]7502;token;claude;UserPromptSubmit;{hex};5aa68522-d211-4803-b291-357338a846ad;full\x07");
        agent.output(frame.as_bytes());
        let row = events.try_recv().unwrap();
        // The anchor is the stream position before the chunk that displays the prompt.
        assert_eq!(row["output_offset"], prefix.len());
        assert_eq!(agent.anchors, [prefix.len() as u64]);
        assert_eq!(agent.raw_bytes, (prefix.len() + frame.len()) as u64);
    }

    #[test]
    fn direct_prompts_are_recorded_and_queue_hook_acknowledgement_is_not_a_second_entry() {
        let mut agent = AgentSession::new(Launch::Claude, 100, 24).unwrap();
        agent.bind_hook("token".into(), "claude".into());
        let (sender, mut events) = mpsc::channel(16);
        agent.history_sink = Some(Box::new(move |input| sender.try_send(input).is_ok()));
        let id = "5aa68522-d211-4803-b291-357338a846ad";
        let frame = |prompt: &str| {
            let hex = prompt
                .bytes()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            format!("\x1b]7502;token;claude;UserPromptSubmit;{hex};{id};full\x07")
        };
        let prompt = "안녕2";
        agent.manual(prompt.as_bytes());
        agent.manual(b"\r");
        assert!(events.try_recv().is_err(), "no record from raw input");
        agent.output(frame(prompt).as_bytes());
        let row = events.try_recv().unwrap();
        assert_eq!(row["prompt"], prompt);
        assert_eq!(row["conversation_id"], id);
        assert!(row["queued_at"].is_null());

        agent.history_acks.expect("/help", None, "");
        agent.apply(Composer::Add {
            text: prompt.into(),
            due_at: None,
        });
        agent.output("\x1b[?2004h\x1b[8;1HClaude Code\x1b[10;1H────────────────────\x1b[11;1H❯ \x1b[12;1H────────────────────\x1b[13;1H  ⏵⏵ auto mode on (shift+tab to cycle)\x1b[11;3H".as_bytes());
        assert!(agent.apply(Composer::SendNow(1)).is_some());
        assert!(events.try_recv().is_err(), "write has not yet succeeded");
        agent.confirm_write();
        agent.manual(b"\r"); // An unrelated Enter must not discard the queue receipt.
        agent.output(frame(prompt).as_bytes());
        let row = events.try_recv().unwrap();
        assert!(row["queued_at"].is_number());
        assert!(
            events.try_recv().is_err(),
            "matching hook did not duplicate the queue entry"
        );

        agent.manual(prompt.as_bytes());
        agent.manual(b"\r");
        agent.output(frame(prompt).as_bytes());
        assert!(
            events.try_recv().is_ok(),
            "repeating the same prompt is a new entry"
        );
    }
}
