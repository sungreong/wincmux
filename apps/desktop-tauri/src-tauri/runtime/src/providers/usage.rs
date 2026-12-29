//! The catalog selects the adapter. Hosts supply the profile environment / shell prefix.
use super::cursor_usage;
use serde::Deserialize;
use serde_json::{json, Value};
use std::process::Command;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Adapter {
    ClaudeOauth,
    CodexOauth,
    CursorCli,
}

pub fn adapter(tool: &str) -> Option<Adapter> {
    super::get(tool)?.usage_adapter
}

fn unavailable() -> Value {
    json!({"state":"unavailable","windows":[]})
}

// The same allowlist applies to every transport. Never forward command output or credentials.
fn normalize(raw: Value) -> Value {
    let Some(state) = raw["state"].as_str() else {
        return unavailable();
    };
    let mut response = json!({"state":state,"windows":[]});
    match state {
        "ok" => {
            let Some(rows) = raw["windows"].as_array().filter(|rows| !rows.is_empty()) else {
                return unavailable();
            };
            for row in rows {
                if !row["percent"]
                    .as_f64()
                    .is_some_and(|pct| (0.0..=100.0).contains(&pct))
                    || !(row["name"].is_string() || row["name"].is_number())
                {
                    return unavailable();
                }
                let mut meter = json!({"name":row["name"],"percent":row["percent"]});
                if row["reset"].is_number() || row["reset"].is_string() {
                    meter["reset"] = row["reset"].clone();
                }
                response["windows"].as_array_mut().unwrap().push(meter);
            }
            for field in ["plan", "reset_label", "note"] {
                if let Some(value) = raw[field].as_str() {
                    response[field] = json!(value);
                }
            }
        }
        "limited" if raw["retry_after"].is_number() => {
            response["retry_after"] = raw["retry_after"].clone()
        }
        "expired" | "forbidden" | "limited" | "python" | "unavailable" => {}
        _ => return unavailable(),
    }
    response
}

impl Adapter {
    pub fn local(self, mut command: Command) -> Value {
        let raw = match self {
            Self::CursorCli => cursor_usage::local(&command),
            Self::ClaudeOauth | Self::CodexOauth => {
                command.arg(include_str!("../account_usage.ps1"));
                crate::account_profiles::run_probe(command).ok()
            }
        };
        raw.map(normalize).unwrap_or_else(unavailable)
    }

    pub fn remote_script(self, prefix: &str) -> String {
        let (tool, source) = match self {
            Self::CursorCli => ("\"$executable\"", include_str!("cursor_usage.py")),
            Self::ClaudeOauth => ("claude", include_str!("../../../src/account_usage.py")),
            Self::CodexOauth => ("codex", include_str!("../../../src/account_usage.py")),
        };
        let locate = match self {
            Self::CursorCli => super::cursor::REMOTE_LOCATE,
            _ => "export PATH=\"$HOME/.local/bin:$PATH\";",
        };
        format!("{prefix}{locate} if command -v python3 >/dev/null; then python3 - {tool} <<'WINCMUX_USAGE'\n{source}\nWINCMUX_USAGE\nelse echo '{{\"state\":\"python\",\"windows\":[]}}'; fi")
    }

    pub fn decode_remote(self, output: &[u8]) -> Value {
        let Ok(value) = serde_json::from_slice::<Value>(output) else {
            return unavailable();
        };
        normalize(match self {
            Self::CursorCli if value.get("screen").is_some() => value["screen"]
                .as_str()
                .and_then(cursor_usage::parse)
                .unwrap_or_else(unavailable),
            _ => value,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn common_contract_rejects_invalid_data_and_drops_private_fields() {
        let raw = json!({"state":"ok","token":"private","windows":[{"name":18000,"percent":0,"debug":"private"}]});
        assert_eq!(
            normalize(raw),
            json!({"state":"ok","windows":[{"name":18000,"percent":0}]})
        );
        assert_eq!(
            normalize(json!({"state":"ok","windows":[{"name":"API","percent":120}]})),
            unavailable()
        );
        assert_eq!(
            normalize(json!({"state":"limited","retry_after":45}))["retry_after"],
            45
        );
    }
    #[test]
    fn registered_accounts_have_usage_adapters() {
        for (tool, _) in super::super::accounts() {
            let a = adapter(tool).unwrap();
            assert_eq!(
                a.decode_remote(br#"{"state":"python","windows":[]}"#)["state"],
                "python"
            );
            assert_eq!(a.decode_remote(b"broken")["state"], "unavailable");
        }
        assert!(adapter("unknown").is_none());
    }
}
