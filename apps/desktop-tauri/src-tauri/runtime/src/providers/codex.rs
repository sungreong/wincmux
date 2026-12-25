// Codex draws explicit lines for pasted paragraphs. The frame covers the whole
// draft, including rows below the cursor, so any edit changes its fingerprint.
// Without a live footer at the bottom of the screen the draft is not trusted.
pub fn frame(rows: &[String], cursor: usize) -> Option<(usize, usize)> {
    let start = rows
        .get(..=cursor)?
        .iter()
        .rposition(|row| row.starts_with('›'))?;
    if !rows[start].starts_with("› ") {
        return None;
    }
    let footer = footer_start(rows).filter(|footer| *footer > cursor)?;
    let last = rows[start..footer]
        .iter()
        .rposition(|row| !row.trim().is_empty())?
        + start;
    let end = last.max(cursor);
    // A single-row draft keeps the ordinary (soft-wrap aware) path.
    if end == start || footer - end > 5 {
        return None;
    }
    // History markers and answers start at column zero, drafts are indented.
    let continuous = rows[start + 1..=end]
        .iter()
        .all(|row| row.trim().is_empty() || row.starts_with("  "));
    (continuous && !dialog_hint(&rows[last]) && !selection_dialog(rows, cursor))
        .then_some((start, end))
}

/// First row of the bottom-most text block when it is the Codex footer.
/// Codex always leaves a blank row between the draft and its footer.
fn footer_start(rows: &[String]) -> Option<usize> {
    let bottom = rows.iter().rposition(|row| !row.trim().is_empty())?;
    let start = rows[..bottom]
        .iter()
        .rposition(|row| row.trim().is_empty())?
        + 1;
    let block = &rows[start..=bottom];
    let shortcuts = block.len() <= 3 && block.iter().any(|row| row.contains("? for shortcuts"));
    let status = block.len() <= 3
        && model_status(&block[0])
        && block[1..].iter().all(|row| status_notice(row));
    (shortcuts || status).then_some(start)
}

/// Notice drawn directly below the model status, usually right-aligned:
/// `⚠ weekly limit: 5% left` or `⚠ 6 warnings · f2 to view`.
fn status_notice(row: &str) -> bool {
    let text = row.trim_start();
    let right_aligned = row.starts_with("        ");
    row.starts_with("  ")
        && (text.starts_with('⚠')
            || (right_aligned
                && ["⚠", "% left", " to view"]
                    .iter()
                    .any(|part| text.contains(part))))
}

/// `  GPT-6.3-Astra medium · project`
fn model_status(row: &str) -> bool {
    row.strip_prefix("  ")
        .and_then(|text| text.split_once(" · "))
        .is_some_and(|(model, project)| {
            model
                .get(..4)
                .is_some_and(|name| name.eq_ignore_ascii_case("gpt-"))
                && model.split_whitespace().count() <= 4
                && !project.trim().is_empty()
        })
}

/// Selection dialogs reuse `›` for the highlighted option and end with this hint.
fn dialog_hint(row: &str) -> bool {
    row.trim_start()
        .to_ascii_lowercase()
        .starts_with("press enter to ")
}

/// True when the cursor is inside a numbered Codex dialog (usage notice,
/// approval), not a draft. A draft may start with `1. ` too, so the list must
/// have a highlighted option, options 1 and 2, and a closing key hint.
pub fn selection_dialog(rows: &[String], cursor: usize) -> bool {
    if cursor >= rows.len() {
        return false;
    }
    let body = &rows[..footer_start(rows).unwrap_or(rows.len())];
    let Some(bottom) = body.iter().rposition(|row| !row.trim().is_empty()) else {
        return false;
    };
    // Narrow terminals can wrap the hint over a few rows.
    let Some(hint) = (bottom.saturating_sub(2)..=bottom).find(|at| key_hint(&body[*at..=bottom]))
    else {
        return false;
    };
    let Some(marker) = body[..hint]
        .iter()
        .rposition(|row| row.trim_start().starts_with('›'))
    else {
        return false;
    };
    let inside = |row: &String| row.trim().is_empty() || row.starts_with("  ");
    if option_number(&body[marker]).is_none() || !body[marker + 1..=bottom].iter().all(inside) {
        return false;
    }
    let top = body[..marker]
        .iter()
        .rposition(|row| !inside(row))
        .map_or(0, |at| at + 1);
    let options: Vec<_> = (top..hint)
        .filter_map(|at| option_number(&body[at]).map(|number| (at, number)))
        .collect();
    options.iter().any(|(_, number)| *number == 2)
        && options
            .iter()
            .any(|(at, number)| *number == 1 && *at <= cursor)
}

/// `› 1. Yes` or `  2. No`
fn option_number(row: &str) -> Option<u32> {
    let text = row.trim_start();
    let text = text.strip_prefix('›').unwrap_or(text).trim_start();
    text.split_once(". ")?.0.parse().ok()
}

/// `enter select · esc back` or `Press enter to confirm or esc to cancel`
fn key_hint(rows: &[String]) -> bool {
    let words: Vec<_> = rows.iter().flat_map(|row| row.split_whitespace()).collect();
    let text = words.join(" ").to_ascii_lowercase();
    // Codex hints are English; a sentence quoting one in Korean is a draft.
    if text.chars().any(|ch| ch.is_alphabetic() && !ch.is_ascii()) {
        return false;
    }
    let key = |name: &str| text.split(" · ").any(|part| part.starts_with(name));
    (text.starts_with("press enter to ") && text.contains(" esc to "))
        || (key("enter ") && key("esc "))
}

pub fn composer(rows: &[String], at: usize, last: usize, known: bool) -> bool {
    let codex_marker =
        rows[at].trim_start().starts_with('›') || rows[at].trim_start().starts_with('❯');
    known && codex_marker
        || rows
            .iter()
            .skip(last + 1)
            .take(8)
            .any(|row| row.contains("? for shortcuts"))
        || (codex_marker && rows.iter().take(at).any(|row| row.contains("OpenAI Codex")))
}
pub fn placeholder(text: &str) -> bool {
    text == "Ask Codex to do anything"
}

pub fn initialize_profile(dir: &std::path::Path) -> Result<(), String> {
    use std::{fs, io::Write};
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dir.join("config.toml"))
    {
        Ok(mut f) => f
            .write_all(b"cli_auth_credentials_store = \"file\"\n")
            .map_err(|e| e.to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.to_string()),
    }

    Ok(())
}
pub const PROFILE_SCRIPT: &str = r#"(umask 077; set -C; test -e "$CODEX_HOME/config.toml" || printf '%s\n' 'cli_auth_credentials_store = "file"' > "$CODEX_HOME/config.toml") || test -f "$CODEX_HOME/config.toml" || exit 1; "#;

#[cfg(test)]
mod tests {
    use super::{frame, selection_dialog};
    use crate::{providers::PromptAgent, screen::Screen};

    const STATUS: &str = "  GPT-6.3-Astra medium · project";

    fn rows(lines: &[&str]) -> Vec<String> {
        lines.iter().map(|line| line.to_string()).collect()
    }

    #[test]
    fn long_paragraph_draft_is_framed_by_the_status_line() {
        let mut lines = vec![""; 30];
        lines[19] = "› 첫 문단";
        lines[21] = "  둘째 문단";
        lines[24] = "    들여쓴 한글";
        lines[27] = "  마지막 문단";
        lines[29] = STATUS;
        for cursor in [19, 20, 24, 27] {
            assert_eq!(frame(&rows(&lines), cursor), Some((19, 27)));
        }
        lines[29] = "  ? for shortcuts";
        assert_eq!(frame(&rows(&lines), 27), Some((19, 27)));
        lines[29] = "";
        assert_eq!(frame(&rows(&lines), 27), None);
    }

    #[test]
    fn edits_below_the_cursor_change_the_fingerprint() {
        for cursor in ["\x1b[5;4H", "\x1b[7;4H"] {
            let mut screen = Screen::default();
            screen.process(&format!(
                "\x1b[5;1H› 첫 문단\x1b[7;1H  중간\x1b[9;1H  끝\x1b[11;1H{STATUS}{cursor}"
            ));
            let before = screen.agent_prompt_state(PromptAgent::Codex);
            assert!(before.visible && before.draft_fingerprint.is_some());
            screen.process(&format!("\x1b[9;1H  끝 수정{cursor}"));
            let after = screen.agent_prompt_state(PromptAgent::Codex);
            assert_ne!(before.draft_fingerprint, after.draft_fingerprint);
            screen.process(&format!("\x1b[11;1H{STATUS}-other{cursor}"));
            let status = screen.agent_prompt_state(PromptAgent::Codex);
            assert_eq!(after.draft_fingerprint, status.draft_fingerprint);
        }
    }

    #[test]
    fn footer_like_draft_text_does_not_cut_the_draft() {
        let fake = "  GPT-5 medium · 비교";
        let draft = rows(&[
            "› 첫 줄",
            "",
            fake,
            "",
            "  ? for shortcuts 설명",
            "",
            STATUS,
        ]);
        assert_eq!(frame(&draft, 0), Some((0, 4)));
        assert_eq!(frame(&rows(&["› 첫 줄", "", fake, "  계속"]), 0), None);
    }

    #[test]
    fn history_and_dialogs_are_not_drafts() {
        let history = rows(&["› 과거", "  질문", "", "• 답변", "", "› 초안", "", STATUS]);
        assert_eq!(frame(&history, 1), None);
        assert_eq!(frame(&history, 4), None);
        let mut live = history.clone();
        live[6] = "  이어서".into();
        live.insert(7, String::new());
        assert_eq!(frame(&live, 6), Some((5, 6)));
        let hint = "  Press enter to confirm or esc to cancel";
        let dialog = rows(&["› 1. Yes", "  2. No", "", hint]);
        assert_eq!(frame(&dialog, 1), None);
        let with_status = rows(&["› 1. Yes", "  2. No", "", hint, "", STATUS]);
        assert_eq!(frame(&with_status, 1), None);
    }

    #[test]
    fn single_row_and_trailing_blank_drafts_stay_compatible() {
        assert_eq!(frame(&rows(&["› 한 줄", "", STATUS]), 0), None);
        assert_eq!(frame(&rows(&["› 한 줄", "", "", STATUS]), 1), Some((0, 1)));
        assert_eq!(frame(&rows(&["› 한 줄"]), 5), None);
        assert_eq!(frame(&[], 0), None);
    }

    #[test]
    fn usage_and_approval_dialogs_are_detected() {
        let usage = [
            "• 답변",
            "",
            "  Approaching rate limits",
            "› 1. Switch to gpt-6-luna     Lower usage",
            "  2. Keep current model",
            "  3. Keep current model (never show again)",
            "",
            "  enter select · esc back",
        ];
        for cursor in 3..=7 {
            assert!(selection_dialog(&rows(&usage), cursor));
        }
        assert!(!selection_dialog(&rows(&usage), 0));
        assert!(!selection_dialog(&rows(&usage), 8));
        let mut with_status = usage.to_vec();
        with_status.extend(["", STATUS]);
        assert!(selection_dialog(&rows(&with_status), 3));
        assert_eq!(frame(&rows(&with_status), 3), None);

        let mut second = usage;
        second[3] = "  1. Switch to gpt-6-luna";
        second[4] = "› 2. Keep current model";
        assert!(selection_dialog(&rows(&second), 4));

        let hint = "  Press enter to confirm or esc to cancel";
        assert!(selection_dialog(
            &rows(&["› 1. Yes", "  2. No", "", hint]),
            0
        ));
        let wrapped = [
            "› 1. Yes",
            "  2. No",
            "",
            "  Press enter to confirm or",
            "  esc to cancel",
        ];
        assert!(selection_dialog(&rows(&wrapped), 0));
    }

    #[test]
    fn numbered_user_drafts_are_not_dialogs() {
        let list = ["› 1. 버그 수정", "  2. 테스트 추가", "", STATUS];
        assert!(!selection_dialog(&rows(&list), 0));
        assert_eq!(frame(&rows(&list), 0), Some((0, 1)));
        assert!(!selection_dialog(&rows(&["› 1. 버그 수정", "", STATUS]), 0));
        let quoted = [
            "› 1. 안내창 확인",
            "  2. 문구 변경",
            "  Press enter to confirm or esc to cancel 문구를 번역해줘",
            "",
            STATUS,
        ];
        assert!(!selection_dialog(&rows(&quoted), 0));
        let middle = [
            "› 1. Fix",
            "  2. Test",
            "  enter select · esc back",
            "  이 안내를 바꿔줘",
            "",
            STATUS,
        ];
        assert!(!selection_dialog(&rows(&middle), 0));
        assert_eq!(frame(&rows(&middle), 0), Some((0, 3)));
        assert!(!selection_dialog(&[], 0));
    }

    #[test]
    fn right_aligned_notices_below_the_status_keep_the_draft_stable() {
        let notices = [
            "              ⚠ weekly limit: 5% left",
            "              ⚠ 6 warnings · f2 to view",
            "              weekly limit: 5% left · ⚠ 6 warnings · f2 to view",
        ];
        let mut lines = vec![""; 32];
        lines[20] = "› 현재 대화";
        lines[21] = "  파일을 확인";
        lines[23] = "  둘째 문단";
        lines[24] = "  이어서";
        lines[25] = "  계속";
        lines[27] = "  마지막 문단";
        lines[28] = "  끝";
        lines[30] = STATUS;
        let fingerprint = |lines: &[&str]| {
            let mut screen = Screen::default();
            screen.resize(120, 32);
            screen.process(&format!("{}\x1b[29;5H", lines.join("\r\n")));
            let prompt = screen.agent_prompt_state(PromptAgent::Codex);
            assert!(prompt.visible && !prompt.empty);
            prompt.draft_fingerprint.unwrap()
        };
        let plain = fingerprint(&lines);
        for notice in notices {
            lines[31] = notice;
            for cursor in [20, 24, 28] {
                assert_eq!(frame(&rows(&lines), cursor), Some((20, 28)));
            }
            assert_eq!(fingerprint(&lines), plain);
        }
        lines[28] = "  끝 수정";
        assert_ne!(fingerprint(&lines), plain);

        // Ordinary indented text below a status-like line is not a footer.
        lines[31] = "              일반 들여쓰기";
        assert_eq!(frame(&rows(&lines), 28), None);
        // A notice alone does not prove that the composer is live.
        lines[30] = "";
        lines[31] = notices[0];
        assert_eq!(frame(&rows(&lines), 28), None);
    }
}
