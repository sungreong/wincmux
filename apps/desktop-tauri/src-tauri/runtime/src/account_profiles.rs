use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, path::PathBuf};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
struct AccountProfile {
    id: Uuid,
    name: String,
    blocked: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct AccountCatalog {
    entries: HashMap<String, Vec<AccountProfile>>,
    defaults: Vec<(String, String, Option<Uuid>)>,
    fallback: HashMap<String, Option<Uuid>>,
    #[serde(default)]
    environment: HashMap<String, String>,
}

impl AccountCatalog {
    pub(crate) fn list(&self, workspace: &str, provider: &str) -> Value {
        let saved = self
            .defaults
            .iter()
            .find(|(id, tool, _)| id == workspace && tool == provider);
        let default_id = match saved {
            Some((_, _, id)) => *id,
            None => self.fallback.get(provider).copied().flatten(),
        };
        json!({"profiles_loaded": true, "default_id": default_id,
            "environment_profile": self.environment.get(provider),
            "profiles": self.entries.get(provider).map(Vec::as_slice).unwrap_or_default()})
    }
}

// A named account uses the CLI login stored in its own directory.
pub fn inherited_tokens(key: &str) -> &'static [&'static str] {
    match key {
        "CLAUDE_CONFIG_DIR" => &[
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "CLAUDE_CODE_OAUTH_TOKEN",
        ],
        "CODEX_HOME" => &[
            "OPENAI_API_KEY",
            "CODEX_API_KEY",
            "CODEX_ACCESS_TOKEN",
            "CODEX_IDENTITY_TOKEN_FILE",
        ],
        "CURSOR_CONFIG_DIR" => &["CURSOR_API_KEY", "CURSOR_AUTH_TOKEN", "CURSOR_API_KEY_FILE"],
        _ => &[],
    }
}

fn entries(value: &Value) -> Result<Vec<(&'static str, &'static str, uuid::Uuid)>, String> {
    if !value.is_null() && !value.is_object() {
        return Err("Invalid account profile selection".into());
    }
    let mut profiles = Vec::new();
    for (tool, key) in crate::providers::accounts() {
        if let Some(value) = value.get(tool) {
            if !value.is_null() {
                let id = uuid::Uuid::parse_str(value.as_str().unwrap_or(""))
                    .map_err(|_| "Invalid profile ID")?;
                profiles.push((tool, key, id));
            }
        }
    }
    Ok(profiles)
}

pub fn local(value: &Value) -> Result<Vec<(&'static str, PathBuf)>, String> {
    let mut env = Vec::new();
    for (tool, key, id) in entries(value)? {
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .ok_or("Missing home directory")?;
        let base = std::env::var_os("WINCMUX_TAURI_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(home).join(".wincmux"));
        let dir = base.join("accounts").join(tool).join(id.to_string());
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        if key == "CURSOR_CONFIG_DIR" {
            fs::create_dir_all(dir.join("roaming")).map_err(|e| e.to_string())?;
            fs::create_dir_all(dir.join("xdg")).map_err(|e| e.to_string())?;
        }
        crate::providers::initialize_profile(tool, &dir)?;
        env.push((key, dir));
    }
    Ok(env)
}

pub fn shell_prefix(value: &Value) -> Result<String, String> {
    let mut script = String::new();
    for (tool, key, id) in entries(value)? {
        script.push_str(&format!("unset {}; ", inherited_tokens(key).join(" ")));
        script.push_str(&format!("export {key}=\"$HOME/.wincmux/accounts/{tool}/{id}\"; (umask 077; mkdir -p \"${key}\") || exit 1; "));
        if key == "CURSOR_CONFIG_DIR" {
            script.push_str(
                "unset XAI_API_KEY GROK_API_KEY; export GROK_HOME=\"$CURSOR_CONFIG_DIR/grok\"; ",
            );
            script.push_str("if [ \"$(uname -s)\" = Darwin ]; then printf '%s\\n' 'Independent Cursor profiles require file-based CLI authentication.' >&2; exit 1; fi; export XDG_CONFIG_HOME=\"$CURSOR_CONFIG_DIR/xdg\"; (umask 077; mkdir -p \"$XDG_CONFIG_HOME\") || exit 1; ");
        }
        script.push_str(crate::providers::profile_script(tool));
    }
    Ok(script)
}

pub(crate) fn run_probe(mut probe: std::process::Command) -> crate::store::Result<Value> {
    probe
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .stdin(std::process::Stdio::null());
    let mut child = probe.spawn()?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(12);
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Err("로그인 상태를 확인하지 못했습니다.".into());
            }
            let output = child.wait_with_output()?;
            return Ok(serde_json::from_slice(&output.stdout)?);
        }
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("로그인 상태 확인 시간이 초과되었습니다.".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(60));
    }
}
