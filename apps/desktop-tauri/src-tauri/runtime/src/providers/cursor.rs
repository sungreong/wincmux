use serde_json::{json, Value};
use std::path::PathBuf;

pub fn account_status(output: &str) -> Value {
    for line in output.lines() {
        let lower = line.to_ascii_lowercase();
        if lower.contains("not logged in") || lower.contains("not authenticated") {
            return json!({"authenticated":false,"state":"signed_out"});
        }
        if let Some(index) = lower.find("logged in as ") {
            let account = line[index + "logged in as ".len()..].trim();
            let email = account.split_whitespace().next().unwrap_or("");
            if email.contains('@') && !email.contains(char::is_control) {
                return json!({"authenticated":true,"email":email});
            }
            return json!({"authenticated":true});
        }
    }
    let output = output.to_ascii_lowercase();
    let state = if output.contains("wincmux-cursor-cli-missing") {
        "cli_missing"
    } else {
        "error"
    };
    json!({"authenticated":false,"state":state})
}

pub fn launch_status(dirs: &[PathBuf]) -> Value {
    for dir in dirs {
        for name in ["cursor-agent.cmd", "cursor-agent.exe", "cursor-agent.ps1"] {
            if dir.join(name).is_file() {
                return json!({"installed":true,"executable":name});
            }
        }
    }
    json!({"installed":false,"dependency":"cursor-agent","can_run":true,
        "command":"irm 'https://cursor.com/install?win32=true' | iex"})
}

pub fn signal(event: &str) -> Option<&'static str> {
    Some(match event {
        "sessionStart" => "SessionStart",
        "beforeSubmitPrompt" => "UserPromptSubmit",
        "postToolUse" => "PostToolUse",
        "afterAgentResponse" => "AssistantResponse",
        "stop" => "Stop",
        "sessionEnd" => "SessionEnd",
        _ => return None,
    })
}

// Cursor paints a virtual caret and parks the terminal cursor below its footer.
pub fn composer(rows: &[String]) -> Option<crate::screen::PromptState> {
    let start = rows
        .iter()
        .rposition(|row| row.trim() == "→" || row.trim_start().starts_with("→ "))?;
    let text = rows[start].trim_start().strip_prefix('→')?.trim();
    // Both the default and Ask modes leave blank rows between the composer and model.
    let tail = &rows[start + 1..];
    let footer = tail.windows(3).position(|lines| {
        lines[0].trim().is_empty() && lines[1].trim().is_empty() && !lines[2].trim().is_empty()
    })?;
    let empty = matches!(
        text,
        "" | "Plan, search, build anything" | "Add a follow-up"
    ) && tail[..footer].iter().all(|line| line.trim().is_empty());
    Some(crate::screen::PromptState {
        visible: true,
        agent_composer: true,
        empty,
        startup_ready: empty,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn default_mode_and_ask_mode_distinguish_a_draft() {
        for footer in ["  Auto", "  Ask (shift+tab to cycle)"] {
            for (line, empty) in [
                ("  → Plan, search, build anything", true),
                ("  → Add a follow-up", true),
                ("  → next task", false),
            ] {
                let rows = [line, "", "", footer, "  Auto"].map(str::to_owned);
                assert_eq!(composer(&rows).unwrap().empty, empty);
            }
        }
    }

    #[test]
    fn missing_cli_shows_installer_and_existing_cli_is_not_executed() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let probe = || launch_status(std::slice::from_ref(&dir));
        assert_eq!(probe()["dependency"], "cursor-agent");
        assert!(probe()["command"]
            .as_str()
            .unwrap()
            .contains("cursor.com/install?win32=true"));
        std::fs::write(dir.join("cursor-agent.cmd"), "exit 1").unwrap();
        assert_eq!(probe()["executable"], "cursor-agent.cmd");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn account_status_reads_email_across_case_and_login_failures() {
        assert_eq!(
            account_status("✓ Logged in as person@example.org\n")["email"],
            "person@example.org"
        );
        assert_eq!(
            account_status("logged in as Work@Example.org (Pro)\r\n")["email"],
            "Work@Example.org"
        );
        assert_eq!(account_status("Not logged in\n")["state"], "signed_out");
        assert_eq!(
            account_status("Not logged in as person@example.org")["state"],
            "signed_out"
        );
        assert_eq!(
            account_status("wincmux-cursor-cli-missing\n")["state"],
            "cli_missing"
        );
    }
}
