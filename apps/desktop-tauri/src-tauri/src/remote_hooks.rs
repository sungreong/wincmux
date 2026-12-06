use crate::ssh_terminal::{quote, WorkspaceHost};
use serde_json::{json, Value};
use uuid::Uuid;

const EVENTS: &[(&str, &[&str])] = &[
    (
        "codex",
        &[
            "SessionStart",
            "UserPromptSubmit",
            "PermissionRequest",
            "PostToolUse",
            "Stop",
            "SessionEnd",
        ],
    ),
    (
        "claude",
        &[
            "SessionStart",
            "UserPromptSubmit",
            "PermissionRequest",
            "Notification",
            "PostToolUse",
            "Stop",
            "StopFailure",
            "SessionEnd",
        ],
    ),
];
const MARKER: &[u8] = b"\x1b]7502;";

fn events(provider: &str) -> Result<&'static [&'static str], String> {
    EVENTS
        .iter()
        .find(|(name, _)| *name == provider)
        .map(|(_, events)| *events)
        .ok_or_else(|| "Claude Code 또는 Codex를 선택하세요.".into())
}

fn relative(provider: &str) -> Result<&'static str, String> {
    match provider {
        "claude" => Ok(".claude/settings.local.json"),
        "codex" => Ok(".codex/hooks.json"),
        _ => Err("Claude Code 또는 Codex를 선택하세요.".into()),
    }
}

fn hook_command(provider: &str, event: &str) -> Value {
    // The hook subprocess inherits the PTY's controlling terminal. Its stdout stays empty
    // so the agent never receives status bytes as a tool result.
    let field = match event {
        "UserPromptSubmit" => Some("prompt"),
        "Stop" => Some("last_assistant_message"),
        _ => None,
    };
    let excerpt = field.map(|field| {
        let script = format!("import json,sys; p=json.loads(sys.stdin.buffer.read(1048577)); v=p.get('{field}'); i=p.get('session_id') or p.get('thread_id') or p.get('thread-id'); import re; print((v.strip().splitlines()[0][:160].encode().hex() if isinstance(v,str) and v.strip() else '') + ';' + (i if isinstance(i,str) and re.fullmatch(r'[0-9a-fA-F-]{{36}}',i) else ''))");
        format!("excerpt=$(python3 -c {} 2>/dev/null) || excerpt=; ", quote(&script))
    }).unwrap_or_default();
    let suffix = if field.is_some() { ";%s" } else { "" };
    let arg = if field.is_some() { " \"$excerpt\"" } else { "" };
    let script = format!("if [ -n \"$WINCMUX_HOOK_TOKEN\" ]; then {excerpt}printf '\\033]7502;%s;{provider};{event}{suffix}\\007' \"$WINCMUX_HOOK_TOKEN\"{arg} > /dev/tty 2>/dev/null || :; fi");
    let command = format!("sh -c {}", quote(&script));
    json!({"type":"command","command":command,"timeout":3})
}

fn owned(value: &Value, provider: &str, event: &str) -> bool {
    value["command"].as_str().is_some_and(|command| {
        command.contains("WINCMUX_HOOK_TOKEN")
            && command.contains(&format!("7502;%s;{provider};{event}"))
    })
}

fn count(value: &Value, provider: &str) -> usize {
    events(provider)
        .unwrap_or(&[])
        .iter()
        .filter(|event| {
            value["hooks"][**event].as_array().is_some_and(|groups| {
                groups.iter().any(|group| {
                    group["hooks"].as_array().is_some_and(|hooks| {
                        hooks
                            .iter()
                            .any(|hook| hook == &hook_command(provider, event))
                    })
                })
            })
        })
        .count()
}

fn merge(value: &mut Value, provider: &str) -> Result<bool, String> {
    let hooks = value
        .as_object_mut()
        .ok_or("훅 설정은 JSON 객체여야 합니다.")?
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("hooks 값은 JSON 객체여야 합니다.")?;
    let mut changed = false;
    for event in events(provider)? {
        let groups = hooks
            .entry(*event)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or("훅 이벤트 값은 배열이어야 합니다.")?;
        if let Some(existing) = groups
            .iter_mut()
            .filter_map(|group| group["hooks"].as_array_mut())
            .flat_map(|items| items.iter_mut())
            .find(|item| owned(item, provider, event))
        {
            let desired = hook_command(provider, event);
            if *existing != desired {
                *existing = desired;
                changed = true;
            }
            continue;
        }
        groups.push(if *event == "Notification" {
            json!({"matcher":"permission_prompt","hooks":[hook_command(provider, event)]})
        } else {
            json!({"hooks":[hook_command(provider, event)]})
        });
        changed = true;
    }
    Ok(changed)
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

    pub fn feed(&mut self, data: &[u8]) -> Vec<(String, Option<String>, Option<String>)> {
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
                if self.pending.len() > 2048 {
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
                if token == self.token
                    && provider == self.provider
                    && events_for_stream(provider).contains(&event)
                    && parts.next().is_none()
                    && hex.len() <= 1280
                    && hex.len() % 2 == 0
                    && hex.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    let bytes: Vec<u8> = (0..hex.len())
                        .step_by(2)
                        .filter_map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
                        .collect();
                    let excerpt = String::from_utf8(bytes).ok().filter(|s| !s.is_empty());
                    let event = if event == "Notification" {
                        "PermissionRequest"
                    } else {
                        event
                    };
                    events.push((event.to_string(), excerpt, id.map(|id| id.to_string())));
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
            vec![("Stop".into(), None, None)]
        );
        let id = "5aa68522-d211-4803-b291-357338a846ad";
        assert_eq!(
            stream.feed(format!("\x1b]7502;secret;codex;Stop;6869;{id}\x07").as_bytes()),
            vec![("Stop".into(), Some("hi".into()), Some(id.into()))]
        );
        assert!(stream
            .feed(b"\x1b]7502;wrong;codex;Stop\x07\x1b]7502;secret;claude;Stop\x07")
            .is_empty());
        assert!(stream
            .feed(b"\x1b]7502;secret;codex;Unknown\x07")
            .is_empty());
    }
}
