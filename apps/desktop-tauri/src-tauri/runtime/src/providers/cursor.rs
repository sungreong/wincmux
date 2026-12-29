use serde_json::{json, Value};
use std::path::PathBuf;

// A failed command must never trigger a retry against a different account.
pub const REMOTE_LOCATE: &str = r#"export PATH="$HOME/.local/bin:$PATH";
executable=$(command -v cursor-agent 2>/dev/null || command -v grok 2>/dev/null || true);"#;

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
    if let Some(state) = grok_composer(rows) {
        return Some(state);
    }
    // The footer (mode/model, then optional usage or project path) is the last block on
    // screen, after two blank rows. Anything else there is an answer or a shell prompt.
    let last = rows.iter().rposition(|row| !row.trim().is_empty())?;
    let footer = (last.saturating_sub(3)..=last).find(|&at| {
        at >= 2
            && rows[at - 2..at].iter().all(|row| row.trim().is_empty())
            && status_line(&rows[at])
            && rows[at + 1..=last].iter().all(|row| detail_line(row))
    })?;
    let gap = footer - 2;
    let start = rows[..gap]
        .iter()
        .rposition(|row| row.trim() == "→" || row.trim_start().starts_with("→ "))?;
    let text = rows[start].trim_start().strip_prefix('→')?.trim();
    let body = &rows[start + 1..gap];
    let empty = matches!(
        text,
        "" | "Plan, search, build anything" | "Add a follow-up"
    ) && body.iter().all(|line| line.trim().is_empty());
    Some(prompt_state(&rows[start..gap], empty))
}

fn prompt_state(input: &[String], empty: bool) -> crate::screen::PromptState {
    crate::screen::PromptState {
        draft_fingerprint: (!empty).then(|| {
            use std::hash::{Hash, Hasher};
            let mut hash = std::collections::hash_map::DefaultHasher::new();
            input.hash(&mut hash);
            hash.finish()
        }),
        visible: true,
        agent_composer: true,
        empty,
        startup_ready: empty,
        ..Default::default()
    }
}

// Grok Build draws a closed box with a ❯ row, then a key hint as the last line on screen.
// A box with a title, a missing edge or another first row is a dialog, not the composer.
fn grok_composer(rows: &[String]) -> Option<crate::screen::PromptState> {
    let last = rows.iter().rposition(|row| !row.trim().is_empty())?;
    if !grok_footer(&rows[last]) {
        return None;
    }
    let bottom = rows[..last]
        .iter()
        .rposition(|row| !row.trim().is_empty())?;
    // The bottom edge carries the mode and model label, so only its ends are fixed.
    let edge = frame_row(&rows[bottom], &['╰', '└', '┗', '╚'], &['╯', '┘', '┛', '╝'])?;
    if last - bottom > 2 || !edge.starts_with(HORIZONTAL) || !edge.ends_with(HORIZONTAL) {
        return None;
    }
    let top = rows[..bottom]
        .iter()
        .rposition(|row| box_text(row).is_none())?;
    let edge = frame_row(&rows[top], &['╭', '┌', '┏', '╔'], &['╮', '┐', '┓', '╗'])?;
    let indent = |row: &String| row.chars().take_while(|c| c.is_whitespace()).count();
    if edge.is_empty()
        || !edge.chars().all(|c| HORIZONTAL.contains(&c))
        || rows[top..bottom]
            .iter()
            .any(|row| indent(row) != indent(&rows[bottom]))
    {
        return None;
    }
    let input = &rows[top + 1..bottom];
    let text = box_text(input.first()?)?.trim().strip_prefix('❯')?;
    // Enter would answer a choice list, so it must not look like a draft to send.
    let choices = input
        .iter()
        .filter_map(|row| box_text(row))
        .filter(|line| choice_line(line))
        .count();
    if choices >= 2 {
        return None;
    }
    // Extra rows are a draft even when blank: the user has already entered line breaks.
    let empty = input.len() == 1 && text.trim().is_empty();
    Some(prompt_state(input, empty))
}

const HORIZONTAL: &[char] = &['─', '━', '═'];

fn frame_row<'a>(row: &'a str, left: &[char], right: &[char]) -> Option<&'a str> {
    row.trim().strip_prefix(left)?.strip_suffix(right)
}

fn box_text(row: &str) -> Option<&str> {
    frame_row(row, &['│', '┃', '║'], &['│', '┃', '║'])
}

// "Shift+Tab:mode   Ctrl+x:shortcuts      [unified]"; the last tag is optional.
fn grok_footer(row: &str) -> bool {
    let words: Vec<&str> = row.split_whitespace().collect();
    words.len() <= 3
        && words
            .first()
            .is_some_and(|word| word.eq_ignore_ascii_case("Shift+Tab:mode"))
        && words
            .get(1)
            .is_some_and(|word| word.eq_ignore_ascii_case("Ctrl+x:shortcuts"))
        && words[2..]
            .iter()
            .all(|word| word.starts_with('[') && word.ends_with(']'))
}

// "❯ 1. Yes", "  2) No, tell Grok what to change", "  Allow once".
fn choice_line(line: &str) -> bool {
    let line = line.trim().trim_start_matches('❯').trim_start();
    let line = line
        .trim_start_matches(|c: char| c.is_ascii_digit())
        .trim_start_matches(['.', ')'])
        .trim_start();
    let word = line
        .split(|c: char| !c.is_ascii_alphabetic())
        .next()
        .unwrap_or("");
    [
        "yes", "no", "allow", "approve", "always", "deny", "reject", "proceed", "cancel",
    ]
    .iter()
    .any(|choice| word.eq_ignore_ascii_case(choice))
}

fn shell_prompt(line: &str) -> bool {
    line.starts_with("PS ") || line.ends_with(['$', '#', '>', '❯']) || line.ends_with(" %")
}

// "Auto", "Ask (shift+tab to cycle)", "Auto · 9.1%", "claude-4.5-sonnet-thinking · 12%".
fn status_line(row: &str) -> bool {
    let line = row.trim();
    let model = line.split(" · ").next().unwrap_or("");
    let model = model.split(" (").next().unwrap_or("").trim();
    !shell_prompt(line)
        && !model.is_empty()
        && model.len() <= 48
        && model.split_whitespace().count() <= 6
        && model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || " -._/+".contains(c))
        && model.ends_with(|c: char| c.is_ascii_alphanumeric())
        && (line.contains(" · ") || line.contains("(shift+tab") || model_evidence(model))
}

// A bare line needs a mode or a versioned model name (gpt-5, claude-4.5-sonnet, o3,
// Composer 1); plain words such as "Done" or "Task completed" are answer text.
fn model_evidence(model: &str) -> bool {
    let words: Vec<&str> = model.split_whitespace().collect();
    matches!(model, "Auto" | "Ask" | "Plan" | "Agent")
        || words.iter().enumerate().any(|(index, word)| {
            word.contains(|c: char| c.is_ascii_digit())
                && (word.contains(|c: char| c.is_ascii_alphabetic())
                    || word.contains('.')
                    || index + 1 == words.len())
        })
}

fn detail_line(row: &str) -> bool {
    let line = row.trim();
    !line.is_empty()
        && !shell_prompt(line)
        && (status_line(row)
            || line.contains(" · ")
            || line.starts_with('~')
            || line.contains(['/', '\\']))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn screen(rows: &[&str]) -> Vec<String> {
        rows.iter().map(|row| row.to_string()).collect()
    }

    const GROK_HINT: &str = " Shift+Tab:mode   Ctrl+x:shortcuts                       [unified]";

    fn grok(body: &[&str]) -> Vec<String> {
        let mut rows = screen(&["  이전 답변", "", "╭──────────────────────────────────╮"]);
        rows.extend(body.iter().map(|line| format!("│ {line:<33}│")));
        rows.extend(screen(&[
            "╰──────────── Auto · auto-review ─╯",
            "",
            GROK_HINT,
        ]));
        rows
    }

    #[test]
    fn grok_empty_box_is_ready_with_any_corner_style() {
        let rows = grok(&["❯"]);
        let rounded: [(char, char); 0] = [];
        let square = [('╭', '┌'), ('╮', '┐'), ('╰', '└'), ('╯', '┘')];
        let heavy = [
            ('╭', '┏'),
            ('╮', '┓'),
            ('╰', '┗'),
            ('╯', '┛'),
            ('─', '━'),
            ('│', '┃'),
        ];
        let double = [
            ('╭', '╔'),
            ('╮', '╗'),
            ('╰', '╚'),
            ('╯', '╝'),
            ('─', '═'),
            ('│', '║'),
        ];
        for style in [&rounded[..], &square, &heavy, &double] {
            let mut styled: Vec<String> = rows
                .iter()
                .map(|row| {
                    style.iter().fold(row.clone(), |row, (from, to)| {
                        row.replace(*from, &to.to_string())
                    })
                })
                .collect();
            styled.extend(screen(&["", ""]));
            let state = composer(&styled).unwrap();
            assert!(state.visible && state.agent_composer, "{styled:?}");
            assert!(state.empty && state.startup_ready, "{styled:?}");
            assert!(state.draft_fingerprint.is_none());
        }
    }

    #[test]
    fn grok_drafts_are_not_ready_and_track_every_line() {
        for body in [
            &["❯ 다음 작업"][..],
            &["❯ first", "", "  last"],
            &["❯", "  second line"],
            &["❯", ""],
            &["❯ !ls"],
            &["❯ 1. fix the bug", "  2. add a test"],
        ] {
            let state = composer(&grok(body)).unwrap();
            assert!(!state.empty && !state.startup_ready, "{body:?}");
            assert!(state.draft_fingerprint.is_some(), "{body:?}");
        }
        let print = |rows: &[String]| composer(rows).unwrap().draft_fingerprint;
        let mut rows = grok(&["❯ first", "", "  last"]);
        let first = print(&rows);
        assert_ne!(first, print(&grok(&["❯ first", "", "  last!"])));
        let label = rows.len() - 3;
        rows[label] = rows[label].replace("Auto", "Plan");
        assert_eq!(first, print(&rows));
    }

    #[test]
    fn grok_approvals_are_not_a_composer() {
        for body in [
            &["Run this command?", "❯ 1. Yes", "  2. No"][..],
            &["❯ 1. Yes", "  2. No, tell Grok what to change"],
            &["❯ Allow once", "  Always allow", "  Deny"],
            &["! ls"],
            &[""],
            &[],
        ] {
            assert!(composer(&grok(body)).is_none(), "{body:?}");
        }
        let mut titled = grok(&["❯"]);
        titled[2] = "╭─ Approve command ────────────────╮".into();
        assert!(composer(&titled).is_none());
        let mut other_keys = grok(&["❯"]);
        *other_keys.last_mut().unwrap() = " Enter:approve   Esc:cancel".into();
        assert!(composer(&other_keys).is_none());
    }

    #[test]
    fn grok_leftovers_and_broken_boxes_are_not_a_composer() {
        for tail in [r"PS C:\app>", "user@host:~/proj$", "host ~ %", "Done."] {
            let mut rows = grok(&["❯"]);
            rows.push(tail.into());
            assert!(composer(&rows).is_none(), "{tail}");
        }
        let rows = grok(&["❯"]);
        for missing in [2, 3, 4, 6] {
            let mut broken = rows.clone();
            broken.remove(missing);
            assert!(composer(&broken).is_none(), "{missing}");
        }
        let mut shifted = rows.clone();
        shifted[2].insert(0, ' ');
        assert!(composer(&shifted).is_none());
        let mut distant = rows;
        distant.insert(5, String::new());
        assert!(composer(&distant).is_none());
    }

    #[test]
    fn real_footers_keep_model_names_and_ignore_usage_changes() {
        for footer in [
            &["  Auto · 9.1%", "  ~/work/proj · main"][..],
            &["  claude-4.5-sonnet-thinking · 12%"],
            &["  GPT-5 (shift+tab to cycle)", r"  C:\app\WinCmux"],
            &["  Composer 1", "  Auto"],
        ] {
            let mut rows = screen(&["  → next task", "", ""]);
            rows.extend(footer.iter().map(|row| row.to_string()));
            rows.extend(["".to_owned(), "".to_owned()]);
            let draft = composer(&rows).unwrap();
            assert!(
                !draft.empty && draft.draft_fingerprint.is_some(),
                "{footer:?}"
            );
            rows[3].push('9');
            assert_eq!(
                composer(&rows).unwrap().draft_fingerprint,
                draft.draft_fingerprint
            );
        }
    }

    #[test]
    fn bare_footer_needs_mode_or_model_evidence() {
        for footer in [
            &["  Auto"][..],
            &["  Ask"],
            &["  claude-4.5-sonnet"],
            &["  o3"],
            &["  Composer 1"],
            &["  sonnet · 12%"],
            &["  gpt-5", "  ~/proj"],
        ] {
            let mut rows = screen(&["  → next", "", ""]);
            rows.extend(footer.iter().map(|row| row.to_string()));
            assert!(composer(&rows).is_some(), "{footer:?}");
        }
        for answer in [
            &["Done"][..],
            &["Task completed"],
            &["Task 1 done"],
            &["All tests passed"],
            &["Done", "  ~/proj"],
            &["Updated src/main.rs"],
        ] {
            let mut rows = screen(&["  → old", "", ""]);
            rows.extend(answer.iter().map(|row| row.to_string()));
            assert!(composer(&rows).is_none(), "{answer:?}");
        }
    }

    #[test]
    fn long_draft_with_blank_paragraphs_indent_and_folded_paste() {
        let mut rows = screen(&[
            "  → 첫 문단",
            "",
            "",
            "      들여쓴 둘째 문단",
            "",
            "    [Pasted text #1 +42 lines]",
            "",
            "",
            "  Auto · 9.1%",
            "  ~/proj",
        ]);
        let first = composer(&rows).unwrap();
        assert!(!first.empty);
        rows[5].push('!');
        assert_ne!(
            composer(&rows).unwrap().draft_fingerprint,
            first.draft_fingerprint
        );
        let folded = screen(&["  → [Pasted text #1 +42 lines]", "", "", "  Auto"]);
        assert!(!composer(&folded).unwrap().empty);
    }

    #[test]
    fn previous_answers_and_leftover_shells_are_not_an_input_area() {
        for rows in [
            &[
                "  → 이전 질문",
                "",
                "",
                "답변입니다. 수정했습니다.",
                "추가 설명",
            ][..],
            &["  → old", "", "", "Done."],
            &["  → old", "", "", "  Auto", "  ~/proj", r"PS C:\app>"],
            &["  → old", "", "", "  Auto", "", "user@host:~/proj$"],
            &["  → old", "", "", "  Auto", "  ~/proj", "", "", "host ~ %"],
            &["$ ls"],
            &[],
        ] {
            assert!(composer(&screen(rows)).is_none(), "{rows:?}");
        }
    }

    #[test]
    fn blank_paragraphs_do_not_hide_changes_after_them() {
        let mut rows = ["→ first", "", "", "last", "", "", "Auto"].map(str::to_owned);
        let first = composer(&rows).unwrap().draft_fingerprint;
        rows[3].push('!');
        assert_ne!(first, composer(&rows).unwrap().draft_fingerprint);
    }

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
                assert_eq!(composer(&rows).unwrap().draft_fingerprint.is_some(), !empty);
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
