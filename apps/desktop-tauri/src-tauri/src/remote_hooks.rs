use crate::ssh_terminal::{quote, WorkspaceHost};
use serde_json::{json, Value};
use uuid::Uuid;

use wincmux_runtime::providers::{events, relative};
const MARKER: &[u8] = b"\x1b]7502;";
const PROMPT_BYTES: usize = wincmux_runtime::input_history::MAX_PROMPT_BYTES;
const MAX_FRAME_BYTES: usize = PROMPT_BYTES * 2 + 256;

fn prompt_event(event: &str) -> bool {
    matches!(
        event,
        "UserPromptSubmit" | "beforeSubmitPrompt" | "BeforeAgent"
    )
}

/// Sent by the launcher, not by a hook, right before the CLI starts.
pub const LAUNCH: &str = "Launch";

/// Shell command that reports the conversation ID passed to the CLI.
pub fn launch_marker(provider: &str, id: &str) -> String {
    format!(
        "if [ -n \"${{WINCMUX_HOOK_TOKEN:-}}\" ]; then printf '\\033]7502;%s;{provider};{LAUNCH};;%s\\007' \"$WINCMUX_HOOK_TOKEN\" {}; fi",
        quote(id)
    )
}

pub type HookEvent = (String, Option<String>, Option<String>, Option<bool>);

pub fn with_terminal(token: &str, command: &str) -> String {
    format!(
        concat!(
            "WINCMUX_HOOK_TOKEN={}; WINCMUX_HOOK_TTY=$(tty 2>/dev/null) || WINCMUX_HOOK_TTY=; ",
            "export WINCMUX_HOOK_TOKEN WINCMUX_HOOK_TTY; {}"
        ),
        quote(token),
        command
    )
}

fn hook_command(provider: &str, event: &str) -> Value {
    // Some agent versions launch hooks in a separate OS session. Write to the
    // PTY captured by WinCMux at launch, even when the hook has no /dev/tty.
    let tty = r#""${WINCMUX_HOOK_TTY:-/dev/tty}""#;
    if event == "Notification" {
        // Carry the actual JSON subtype in the hex field, never the notification text.
        // Missing Python, invalid input and legacy untyped frames must not imply approval.
        let reader = r#"import json,sys
data=sys.stdin.buffer.read(1048577)
if len(data)>1048576: sys.exit(1)
p=json.loads(data)
kind=p.get('notification_type')
if p.get('hook_event_name')!='Notification' or not isinstance(kind,str) or not 0<len(kind)<=80: sys.exit(1)
print(kind.encode().hex())"#;
        let script=format!("if [ -n \"$WINCMUX_HOOK_TOKEN\" ]; then kind=$(python3 -I -S -c {} 2>/dev/null) && printf '\\033]7502;%s;{provider};Notification;%s\\007' \"$WINCMUX_HOOK_TOKEN\" \"$kind\" 2>/dev/null > {tty} || :; fi",quote(reader));
        return json!({"type":"command","command":format!("sh -c {}",quote(&script)),"timeout":wincmux_runtime::providers::hook_timeout(provider)});
    }
    let field = if provider == "cursor-agent" && event == "stop" {
        Some("status")
    } else {
        wincmux_runtime::providers::excerpt_field(event)
    };
    // A resumed or new session must be identifiable before its first prompt.
    let field = field.or((provider == "claude" && event == "SessionStart").then_some(""));
    let excerpt = field.map(|field| {
        let script = if prompt_event(event) {
            format!(r#"import json,re,sys
p=json.loads(sys.stdin.buffer.read(7*{PROMPT_BYTES}+1))
v=p.get('{field}')
i=p.get('session_id') or p.get('conversation_id') or p.get('thread_id') or p.get('thread-id')
data=v.encode() if isinstance(v,str) and v.strip() else b''
identity=i if isinstance(i,str) and re.fullmatch(r'[0-9a-fA-F-]{{36}}',i) else ''
if len(data)>{PROMPT_BYTES}:
    print(data[:{PROMPT_BYTES}].decode('utf-8','ignore').encode().hex()+';'+identity+';truncated')
elif data: print(data.hex()+';'+identity+';full')
else: print(';'+identity)"#)
        } else {
            format!("import json,sys; p=json.loads(sys.stdin.buffer.read(1048577)); v=p.get('{field}'); i=p.get('session_id') or p.get('conversation_id') or p.get('thread_id') or p.get('thread-id'); import re; print((v.strip().splitlines()[0][:160].encode().hex() if isinstance(v,str) and v.strip() else '') + ';' + (i if isinstance(i,str) and re.fullmatch(r'[0-9a-fA-F-]{{36}}',i) else ''))")
        };
        format!("excerpt=$(python3 -c {} 2>/dev/null) || excerpt=; ", quote(&script))
    }).unwrap_or_default();
    let suffix = if field.is_some() { ";%s" } else { "" };
    let arg = if field.is_some() { " \"$excerpt\"" } else { "" };
    let script = format!("if [ -n \"$WINCMUX_HOOK_TOKEN\" ]; then {excerpt}printf '\\033]7502;%s;{provider};{event}{suffix}\\007' \"$WINCMUX_HOOK_TOKEN\"{arg} 2>/dev/null > {tty} || :; fi");
    let command = format!("sh -c {}", quote(&script));
    if provider == "cursor-agent" {
        return json!({"command":command,"timeout":5});
    }
    json!({"type":"command","command":command,"timeout":wincmux_runtime::providers::hook_timeout(provider)})
}

fn owned(value: &Value, provider: &str, event: &str) -> bool {
    value["command"].as_str().is_some_and(|command| {
        command.starts_with("sh -c 'if [ -n \"$WINCMUX_HOOK_TOKEN\" ]; then ")
            && command.contains(&format!("7502;%s;{provider};{event}"))
    })
}

fn spec(provider: &str) -> wincmux_runtime::hook_config::HookSpec<'_> {
    wincmux_runtime::hook_config::HookSpec {
        provider,
        command: &hook_command,
        owned,
    }
}

fn count(value: &Value, provider: &str) -> usize {
    spec(provider).count(value)
}

fn merge(value: &mut Value, provider: &str) -> Result<bool, String> {
    spec(provider).merge(value)
}

async fn read(
    host: &WorkspaceHost,
    path: &str,
    container: Option<&str>,
    provider: &str,
) -> Result<(String, bool, Value), String> {
    let file = relative(provider)?;
    let folder = file.split('/').next().unwrap();
    let script = format!(
        "os=$(uname -s 2>/dev/null) || exit 1; printf 'WINCMUX_OS:%s\\n' \"$os\"; \
         if command -v python3 >/dev/null 2>&1; then echo python3; else echo missing; fi; \
         [ ! -L {} ] && [ ! -L {} ] || {{ echo '훅 설정 경로가 심볼릭 링크입니다.' >&2; exit 1; }}; \
         if [ -e {} ]; then cat {}; else printf '{{}}'; fi",
        quote(folder), quote(file), quote(file), quote(file)
    );
    let bytes = host.exec(path, container, &script, 128 * 1024).await?;
    let output = std::str::from_utf8(&bytes).map_err(|_| "훅 설정이 UTF-8이 아닙니다.")?;
    let (header, json_text) = output
        .split_once('\n')
        .ok_or("원격 OS를 확인하지 못했습니다.")?;
    let (reader, json_text) = json_text
        .split_once('\n')
        .ok_or("작업 요약 지원 여부를 확인하지 못했습니다.")?;
    let os = header
        .strip_prefix("WINCMUX_OS:")
        .ok_or("원격 OS를 확인하지 못했습니다.")?;
    if !matches!(os, "Linux" | "Darwin") {
        return Err(format!(
            "현재 {os} 원격 환경은 POSIX 훅을 지원하지 않습니다."
        ));
    }
    let value: Value =
        serde_json::from_str(json_text).map_err(|error| format!("훅 설정 JSON 오류: {error}"))?;
    if !value.is_object() {
        return Err("훅 설정은 JSON 객체여야 합니다.".into());
    }
    Ok((os.into(), reader == "python3", value))
}

pub async fn status(
    host: &WorkspaceHost,
    path: &str,
    container: Option<&str>,
    provider: &str,
) -> Result<Value, String> {
    let (os, work_report_supported, value) = read(host, path, container, provider).await?;
    let found = count(&value, provider);
    Ok(
        json!({"provider":provider,"path":relative(provider)?,"os":os,"work_report_supported":work_report_supported,
        "events":found,"total":events(provider)?.len(),"registered":found == events(provider)?.len()}),
    )
}

pub async fn ensure(
    host: &WorkspaceHost,
    path: &str,
    container: Option<&str>,
    provider: &str,
) -> Result<Value, String> {
    let (_, _, mut value) = read(host, path, container, provider).await?;
    let changed = merge(&mut value, provider)?;
    if changed {
        let file = relative(provider)?;
        let folder = file.split('/').next().unwrap();
        let temp = format!("{file}.wincmux-{}.tmp", Uuid::new_v4().simple());
        let json = serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?;
        if json.len() > 64 * 1024 {
            return Err("훅 설정이 너무 큽니다.".into());
        }
        let script = format!(
            "umask 077; [ ! -L {} ] && [ ! -L {} ] || exit 1; \
             mkdir -p {} && printf '%s' {} > {} && mv {} {}",
            quote(folder),
            quote(file),
            quote(folder),
            quote(&json),
            quote(&temp),
            quote(&temp),
            quote(file)
        );
        host.exec(path, container, &script, 1024).await?;
    }
    let mut result = status(host, path, container, provider).await?;
    result["changed"] = json!(changed);
    Ok(result)
}

pub struct HookStream {
    token: String,
    provider: String,
    pending: Vec<u8>,
}

impl HookStream {
    pub fn new(token: String, provider: String) -> Self {
        Self {
            token,
            provider,
            pending: Vec::new(),
        }
    }
    pub fn provider(&self) -> &str {
        &self.provider
    }

    pub fn feed(&mut self, data: &[u8]) -> Vec<HookEvent> {
        self.pending.extend_from_slice(data);
        let mut events = Vec::new();
        loop {
            let Some(start) = self
                .pending
                .windows(MARKER.len())
                .position(|part| part == MARKER)
            else {
                let keep = self.pending.len().min(MARKER.len() - 1);
                self.pending.drain(..self.pending.len() - keep);
                break;
            };
            if start > 0 {
                self.pending.drain(..start);
            }
            let Some(end) = self.pending.iter().position(|byte| *byte == 7) else {
                if self.pending.len() > MAX_FRAME_BYTES {
                    self.pending.clear();
                }
                break;
            };
            let payload = String::from_utf8_lossy(&self.pending[MARKER.len()..end]);
            let mut parts = payload.split(';');
            if let (Some(token), Some(provider), Some(event)) =
                (parts.next(), parts.next(), parts.next())
            {
                let hex = parts.next().unwrap_or("");
                let id = parts.next().and_then(|id| uuid::Uuid::parse_str(id).ok());
                let flag = parts.next();
                let prompt = if prompt_event(event) {
                    match flag {
                        Some("full") => Some(false),
                        Some("truncated") => Some(true),
                        _ => None,
                    }
                } else {
                    None
                };
                if token == self.token
                    && provider == self.provider
                    && event == LAUNCH
                    && hex.is_empty()
                    && flag.is_none()
                {
                    if let Some(id) = id {
                        events.push((event.into(), None, Some(id.to_string()), None));
                    }
                } else if token == self.token
                    && provider == self.provider
                    && events_for_stream(provider).contains(&event)
                    && (flag.is_none() || prompt.is_some())
                    && parts.next().is_none()
                    && hex.len()
                        <= if prompt.is_some() {
                            PROMPT_BYTES * 2
                        } else {
                            1280
                        }
                    && hex.len() % 2 == 0
                    && hex.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    let bytes: Vec<u8> = (0..hex.len())
                        .step_by(2)
                        .filter_map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
                        .collect();
                    let excerpt = String::from_utf8(bytes).ok().filter(|s| !s.is_empty());
                    let (notification, excerpt) = if event == "Notification"
                        || (provider == "cursor-agent" && event == "stop")
                    {
                        (excerpt, None)
                    } else {
                        (None, excerpt)
                    };
                    if let Some(event) = wincmux_runtime::providers::hook_signal(
                        provider,
                        event,
                        notification.as_deref(),
                    ) {
                        events.push((
                            event.to_string(),
                            excerpt,
                            id.map(|id| id.to_string()),
                            prompt,
                        ));
                    }
                }
            }
            self.pending.drain(..=end);
        }
        events
    }
}

fn events_for_stream(provider: &str) -> &'static [&'static str] {
    events(provider).unwrap_or(&[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launcher_exports_the_pty_to_detached_hooks() {
        let script = with_terminal("fixture", "exec claude");
        assert_eq!(
            script,
            "WINCMUX_HOOK_TOKEN='fixture'; WINCMUX_HOOK_TTY=$(tty 2>/dev/null) || WINCMUX_HOOK_TTY=; export WINCMUX_HOOK_TOKEN WINCMUX_HOOK_TTY; exec claude"
        );
        let hook = hook_command("claude", "UserPromptSubmit");
        assert!(hook["command"]
            .as_str()
            .unwrap()
            .contains(r#""${WINCMUX_HOOK_TTY:-/dev/tty}""#));
    }
    #[test]
    fn launch_marker_and_session_start_carry_the_conversation() {
        let id = "5aa68522-d211-4803-b291-357338a846ad";
        assert!(launch_marker("claude", id).contains(&format!("7502;%s;claude;Launch;;%s")));
        let mut stream = HookStream::new("t".into(), "claude".into());
        for event in ["Launch", "SessionStart"] {
            assert_eq!(
                stream.feed(format!("\x1b]7502;t;claude;{event};;{id}\x07").as_bytes()),
                vec![(event.into(), None, Some(id.into()), None)]
            );
        }
        for frame in [
            "wrong;claude;Launch;;",
            "t;codex;Launch;;",
            "t;claude;Launch;6869;",
        ] {
            assert!(stream
                .feed(format!("\x1b]7502;{frame}{id}\x07").as_bytes())
                .is_empty());
        }
        assert!(stream
            .feed(b"\x1b]7502;t;claude;Launch;;bad\x07")
            .is_empty());
        let start = |provider| hook_command(provider, "SessionStart")["command"].to_string();
        assert!(start("claude").contains("session_id"));
        // Codex asks the user to trust changed hooks again, so its command stays the same.
        assert!(!start("codex").contains("session_id"));
    }
    #[test]
    fn merge_preserves_other_hooks_and_is_idempotent() {
        let mut value = json!({"permissions":{"allow":["Bash(ls)"]},"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo existing"}]}]}});
        assert!(merge(&mut value, "claude").unwrap());
        assert_eq!(value["hooks"]["Stop"].as_array().unwrap().len(), 2);
        assert!(!merge(&mut value, "claude").unwrap());
        assert_eq!(count(&value, "claude"), 8);
    }
    #[test]
    fn hook_stream_requires_token_and_provider_across_chunks() {
        let mut stream = HookStream::new("secret".into(), "codex".into());
        assert!(stream.feed(b"ordinary\x1b]7502;sec").is_empty());
        assert_eq!(
            stream.feed(b"ret;codex;Stop\x07"),
            vec![("Stop".into(), None, None, None)]
        );
        let id = "5aa68522-d211-4803-b291-357338a846ad";
        assert_eq!(
            stream.feed(format!("\x1b]7502;secret;codex;Stop;6869;{id}\x07").as_bytes()),
            vec![("Stop".into(), Some("hi".into()), Some(id.into()), None)]
        );
        assert!(stream
            .feed(b"\x1b]7502;wrong;codex;Stop\x07\x1b]7502;secret;claude;Stop\x07")
            .is_empty());
        assert!(stream
            .feed(b"\x1b]7502;secret;codex;Unknown\x07")
            .is_empty());
    }

    #[test]
    fn prompt_frame_preserves_multiline_text_and_distinguishes_legacy_excerpts() {
        let mut stream = HookStream::new("secret".into(), "claude".into());
        let prompt = format!("  첫 줄\n{}\n마지막 줄  ", "한글".repeat(500));
        let hex = prompt
            .bytes()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let id = "5aa68522-d211-4803-b291-357338a846ad";
        let frame = format!("\x1b]7502;secret;claude;UserPromptSubmit;{hex};{id};full\x07");
        let events = frame
            .as_bytes()
            .chunks(1000)
            .flat_map(|chunk| stream.feed(chunk))
            .collect::<Vec<_>>();
        assert_eq!(
            events,
            vec![(
                "UserPromptSubmit".into(),
                Some(prompt),
                Some(id.into()),
                Some(false)
            )]
        );
        assert_eq!(
            stream.feed(b"\x1b]7502;secret;claude;UserPromptSubmit;6869;\x07"),
            vec![("UserPromptSubmit".into(), Some("hi".into()), None, None)]
        );
    }

    #[test]
    fn notification_requires_matching_subtype_and_never_becomes_work_text() {
        for (provider, kind) in [
            ("gemini", "ToolPermission"),
            ("claude", "permission_prompt"),
        ] {
            let mut stream = HookStream::new("t".into(), provider.into());
            let frame = |kind: &str| {
                let hex = kind.bytes().map(|b| format!("{b:02x}")).collect::<String>();
                format!("\x1b]7502;t;{provider};Notification;{hex}\x07")
            };
            for invalid in [
                "",
                "idle_prompt",
                "unknown",
                "ToolPermission ",
                "permission_prompt\n",
            ] {
                assert!(stream.feed(frame(invalid).as_bytes()).is_empty());
            }
            assert!(stream
                .feed(format!("\x1b]7502;t;{provider};Notification\x07").as_bytes())
                .is_empty());
            let valid = frame(kind);
            assert!(stream.feed(&valid.as_bytes()[..15]).is_empty());
            assert_eq!(
                stream.feed(&valid.as_bytes()[15..]),
                vec![("PermissionRequest".into(), None, None, None)]
            );
        }
    }

    #[test]
    fn remote_registration_repairs_only_our_notification() {
        for provider in ["claude", "gemini"] {
            let mut v = json!({});
            merge(&mut v, provider).unwrap();
            let n = &mut v["hooks"]["Notification"][0];
            n["matcher"] = json!("idle_prompt");
            n["hooks"]
                .as_array_mut()
                .unwrap()
                .push(json!({"command":"echo keep"}));
            let total = events(provider).unwrap().len();
            assert_eq!(count(&v, provider), total - 1);
            assert!(merge(&mut v, provider).unwrap());
            assert_eq!(
                v["hooks"]["Notification"][0],
                json!({"matcher":"idle_prompt","hooks":[{"command":"echo keep"}]})
            );
            assert_eq!(count(&v, provider), total);
            assert!(!merge(&mut v, provider).unwrap());
        }
    }
}
