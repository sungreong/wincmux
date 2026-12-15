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
