pub fn signal<'a>(event: &'a str, notification: Option<&str>) -> Option<&'a str> {
    match event {
        "Notification" if notification == Some("permission_prompt") => Some("PermissionRequest"),
        "Notification" => None,
        _ => Some(event),
    }
}

/// Claude Code names the turn `prompt_id` on both UserPromptSubmit and Stop.
pub fn turn_id(payload: &serde_json::Value) -> Option<&str> {
    payload["prompt_id"].as_str().filter(|id| !id.is_empty())
}

fn rule(row: &String) -> bool {
    let text = row.trim();
    text.chars().count() >= 8 && text.chars().all(|ch| ch == '─')
}
pub fn frame(rows: &[String], cursor: usize, known: bool) -> Option<(usize, usize)> {
    if known && !rows.get(cursor).is_some_and(rule) {
        rows[..cursor]
            .iter()
            .rposition(rule)
            .zip(rows[cursor + 1..].iter().position(rule))
            .map(|(top, bottom)| (top + 1, cursor + bottom))
            .filter(|(start, _)| rows[*start].trim_start().starts_with(['❯', '›', '>']))
    } else {
        None
    }
}
pub fn composer(rows: &[String], at: usize, last: usize, known: bool) -> bool {
    at > 0
        && rows.get(at - 1).is_some_and(rule)
        && rows.get(last + 1).is_some_and(rule)
        && (known
            || rows
                .iter()
                .take(at)
                .any(|row| row.contains("Claude Code v")))
}
/// Locates the idle composer from the screen layout alone. Claude Code can leave
/// the terminal cursor elsewhere while it keeps redrawing (seasonal animation).
/// The composer must be the last thing on screen: two rules around a `❯` row,
/// followed only by the idle mode footer. Dialogs and menus do not match.
pub fn anchored_frame(rows: &[String]) -> Option<(usize, usize)> {
    let bottom = rows.iter().rposition(rule)?;
    let top = rows[..bottom].iter().rposition(rule)?;
    let start = top + 1;
    if start >= bottom || !rows[start].trim_start().starts_with('❯') {
        return None;
    }
    let below: Vec<&str> = rows[bottom + 1..]
        .iter()
        .map(|row| row.trim())
        .filter(|row| !row.is_empty())
        .collect();
    let idle = below
        .iter()
        .any(|row| row.contains("(shift+tab to cycle)") || row.contains("? for shortcuts"));
    let busy = below.iter().any(|row| row.contains("esc to "));
    (idle && !busy).then_some((start, bottom - 1))
}
pub fn placeholder(text: &str) -> bool {
    text.starts_with("Try \"") && text.ends_with('"')
}

// Claude's auth login can finish OAuth without recording completion of the
// interactive first-run wizard. Repair only that field in WinCMux-owned profiles.
pub fn prepare_session(dir: &std::path::Path) -> std::io::Result<()> {
    use serde_json::Value;
    use std::{fs, io::ErrorKind};
    static UPDATE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    if !dir.join(".credentials.json").is_file() {
        return Ok(());
    }
    let _guard = UPDATE.lock().unwrap_or_else(|err| err.into_inner());
    let config = dir.join(".claude.json");
    let original = match fs::read(&config) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    let mut state: Value = serde_json::from_slice(&original)?;
    if !state["oauthAccount"].is_object() || state["hasCompletedOnboarding"] == true {
        return Ok(());
    }
    state["hasCompletedOnboarding"] = Value::Bool(true);
    let temp = dir.join(format!(".onboarding-{}.tmp", uuid::Uuid::new_v4()));
    let mut output = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp)?;
    let result = (|| {
        serde_json::to_writer_pretty(&mut output, &state)?;
        output.sync_all()?;
        drop(output);
        if fs::read(&config)? != original {
            return Err(std::io::Error::new(
                ErrorKind::WouldBlock,
                "Claude 설정을 갱신 중입니다. 다시 실행하세요.",
            ));
        }
        fs::rename(&temp, &config)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
