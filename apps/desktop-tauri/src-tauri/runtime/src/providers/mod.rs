use crate::screen::PromptAgent;
use serde::Deserialize;
use std::sync::LazyLock;

pub mod claude;
pub mod codex;
pub mod cursor;
mod cursor_usage;
pub mod gemini;
pub mod usage;

pub fn excerpt_field(event: &str) -> Option<&'static str> {
    match event {
        "UserPromptSubmit" | "BeforeAgent" | "beforeSubmitPrompt" => Some("prompt"),
        "Stop" => Some("last_assistant_message"),
        "afterAgentResponse" => Some("text"),
        "AfterAgent" => Some("prompt_response"),
        _ => None,
    }
}

/// Provider turn ID of a hook payload. Only the Claude adapter reads `prompt_id`.
pub fn turn_id<'a>(provider: &str, payload: &'a serde_json::Value) -> Option<&'a str> {
    let own = match provider {
        "claude" => claude::turn_id(payload),
        _ => None,
    };
    own.or_else(|| {
        ["turn_id", "generation_id", "turn-id"]
            .iter()
            .find_map(|key| payload[*key].as_str())
    })
}

pub fn notification_matcher(provider: &str) -> Option<&'static str> {
    match provider {
        "gemini" => Some("ToolPermission"),
        "claude" => Some("permission_prompt"),
        _ => None,
    }
}

pub fn hook_timeout(provider: &str) -> u32 {
    if provider == "gemini" {
        5000
    } else {
        3
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    #[serde(default = "default_enabled")]
    pub ui_enabled: bool,
    pub id: &'static str,
    pub label: &'static str,
    pub account: Option<&'static str>,
    pub usage_adapter: Option<usage::Adapter>,
    pub resume: Option<&'static str>,
    pub hook_path: Option<&'static str>,
    #[serde(borrow)]
    pub events: Vec<&'static str>,
}

fn default_enabled() -> bool {
    true
}

// Gate managed actions only. Existing hook events and terminal detection still use get().
pub fn require_enabled(id: &str) -> Result<(), String> {
    if get(id).is_some_and(|p| !p.ui_enabled) {
        return Err(format!("{id} is temporarily disabled."));
    }
    Ok(())
}

pub static REGISTRY: LazyLock<Vec<Provider>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("catalog.json")).expect("invalid built-in CLI catalog")
});

pub fn get(id: &str) -> Option<&'static Provider> {
    REGISTRY.iter().find(|p| p.id == id)
}

pub fn accounts() -> impl Iterator<Item = (&'static str, &'static str)> {
    REGISTRY.iter().filter_map(|p| Some((p.id, p.account?)))
}

pub fn events(id: &str) -> Result<&'static [&'static str], String> {
    get(id)
        .filter(|p| p.hook_path.is_some())
        .map(|p| p.events.as_slice())
        .ok_or_else(|| "unsupported hook provider".into())
}

pub fn relative(id: &str) -> Result<&'static str, String> {
    get(id)
        .and_then(|p| p.hook_path)
        .ok_or_else(|| "unsupported hook provider".into())
}

pub fn resume_command(id: &str, session: &str) -> Option<String> {
    let flag = get(id)?.resume?;
    Some(format!("{id} {flag} {session}"))
}

pub fn program(name: &str) -> PromptAgent {
    let name = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match name.as_str() {
        "cursor-agent" | "cursor-agent.cmd" | "cursor-agent.ps1" | "cursor-agent.exe" | "agent"
        | "agent.cmd" => PromptAgent::Cursor,
        "claude" | "claude.exe" | "claude.cmd" => PromptAgent::Claude,
        "gemini" | "gemini.exe" | "gemini.cmd" | "gemini.ps1" => PromptAgent::Gemini,
        "codex" | "codex.exe" | "codex.cmd" => PromptAgent::Codex,
        _ if name.starts_with("codex-") && name.ends_with(".exe") => PromptAgent::Codex,
        _ => PromptAgent::Unknown,
    }
}

pub fn native(image: &str) -> bool {
    image.ends_with(".exe") && program(image) != PromptAgent::Unknown
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum HookEvent {
    SessionStart,
    PromptSubmit,
    NeedsInput,
    ToolDone,
    Response,
    TurnDone,
    TurnFailed,
    SessionEnd,
}

impl HookEvent {
    pub fn parse(signal: &str) -> Option<Self> {
        Some(match signal {
            "SessionStart" => Self::SessionStart,
            "UserPromptSubmit" => Self::PromptSubmit,
            "PermissionRequest" => Self::NeedsInput,
            "PostToolUse" => Self::ToolDone,
            "AssistantResponse" => Self::Response,
            "Stop" => Self::TurnDone,
            "StopFailure" => Self::TurnFailed,
            "SessionEnd" => Self::SessionEnd,
            _ => return None,
        })
    }
}

pub fn hook_signal<'a>(
    provider: &str,
    event: &'a str,
    notification: Option<&str>,
) -> Option<&'a str> {
    if !events(provider).ok()?.contains(&event) {
        return None;
    }
    match provider {
        "cursor-agent" if event == "stop" && matches!(notification, Some("error" | "aborted")) => {
            Some("StopFailure")
        }
        "cursor-agent" => cursor::signal(event),
        "gemini" => gemini::signal(event, notification),
        "claude" => claude::signal(event, notification),
        _ => Some(event),
    }
}

pub fn initialize_profile(id: &str, dir: &std::path::Path) -> Result<(), String> {
    match id {
        "codex" => codex::initialize_profile(dir),
        _ => Ok(()),
    }
}
pub fn profile_script(id: &str) -> &'static str {
    match id {
        "codex" => codex::PROFILE_SCRIPT,
        _ => "",
    }
}
pub fn prepare_session(key: &str, dir: &std::path::Path) -> std::io::Result<()> {
    match key {
        "CLAUDE_CONFIG_DIR" => claude::prepare_session(dir),
        _ => Ok(()),
    }
}

impl PromptAgent {
    pub fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Cursor => "cursor-agent",
            Self::Unknown => "",
        }
    }
    pub fn clear_draft(self) -> &'static str {
        match self {
            Self::Claude => "\x13",
            _ => "\x03",
        }
    }
    pub fn frame(self, rows: &[String], cursor: usize) -> Option<(usize, usize)> {
        match self {
            Self::Codex => codex::frame(rows, cursor),
            Self::Claude => claude::frame(rows, cursor, true),
            _ => None,
        }
    }
    pub fn needs_draft_echo(self) -> bool {
        matches!(self, Self::Claude | Self::Codex | Self::Cursor)
    }
    pub fn composer(self, rows: &[String], at: usize, last: usize, text: &str) -> (bool, bool) {
        let framed = claude::composer(rows, at, last, self == Self::Claude);
        let marked = codex::composer(rows, at, last, self == Self::Codex);
        (
            framed || marked,
            (framed && claude::placeholder(text)) || (marked && codex::placeholder(text)),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_claude_reads_prompt_id_as_the_turn() {
        for event in ["UserPromptSubmit", "Stop"] {
            let payload = json!({"hook_event_name":event,"session_id":"s","prompt_id":"p1"});
            assert_eq!(turn_id("claude", &payload), Some("p1"));
            for other in ["codex", "cursor-agent", "gemini"] {
                assert_eq!(turn_id(other, &payload), None);
            }
        }
        assert_eq!(turn_id("claude", &json!({"prompt_id":""})), None);
        assert_eq!(turn_id("claude", &json!({"session_id":"s"})), None);
        assert_eq!(turn_id("codex", &json!({"turn_id":"t"})), Some("t"));
        assert_eq!(
            turn_id("cursor-agent", &json!({"generation_id":"g"})),
            Some("g")
        );
        assert_eq!(turn_id("codex", &json!({"turn-id":"n"})), Some("n"));
        assert_eq!(excerpt_field("Stop"), Some("last_assistant_message"));
    }

    #[test]
    fn catalog_hooks_map_to_known_signals() {
        let mut ids = std::collections::HashSet::new();
        for provider in REGISTRY.iter() {
            assert!(ids.insert(provider.id));
            if provider.hook_path.is_none() {
                continue;
            }
            for event in &provider.events {
                let signal =
                    hook_signal(provider.id, event, notification_matcher(provider.id)).unwrap();
                assert!(HookEvent::parse(signal).is_some());
            }
        }
        assert!(hook_signal("gemini", "Notification", Some("idle")).is_none());
        assert!(hook_signal("claude", "Notification", Some("idle_prompt")).is_none());
        assert!(hook_signal("codex", "Notification", Some("permission_prompt")).is_none());
    }
}
