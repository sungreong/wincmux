use crate::{remote::Remote, ssh_window::WorkspaceWindows};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

#[path = "code_search/transport.rs"]
mod transport;
type Reply = Result<Value, String>;

#[tauri::command]
pub async fn codegraph_action(window: tauri::WebviewWindow, params: Value) -> Reply {
    if !matches!(
        window.label(),
        "main" | "ssh-workspace" | "docker-workspace"
    ) && !crate::focus::independent(window.label())
    {
        return Err("Open a workspace first.".into());
    }
    execute(window.app_handle(), params, false).await
}

pub async fn dispatch(app: &AppHandle, request: Value) -> Reply {
    if request["jsonrpc"] != "2.0" || request["method"] != "workspace.codegraph" {
        return Err("Invalid CodeGraph request".into());
    }
    execute(app, request["params"].clone(), true).await
}

async fn execute(app: &AppHandle, p: Value, mcp: bool) -> Reply {
    let core = app.state::<Arc<Remote>>();
    let windows = app.state::<WorkspaceWindows>();
    let op = p["op"].as_str().ok_or("Missing operation")?;
    if !mcp && op == "targets" {
        let local = core.rpc("workspace.list", json!({})).await?;
        let mut items: Vec<_> = local["workspaces"]
            .as_array()
            .ok_or("No workspaces")?
            .iter()
            .map(|w| json!({"id":w["id"],"path":w["path"],"name":w["name"]}))
            .collect();
        items.extend(windows.skill_workspaces().await);
        return Ok(json!({"items":items}));
    }
    let id = p["workspace_id"].as_str().ok_or("Select a workspace.")?;
    let symbol = p["symbol"].as_str().unwrap_or("").trim();
    match op {
        "status" | "sync" => {}
        "query" | "callers" | "impact"
            if !symbol.is_empty()
                && symbol.len() <= 256
                && !symbol.starts_with('-')
                && !symbol.contains(char::is_control) => {}
        "install" | "installEnable" | "enable" | "disable" | "remove" | "init" if !mcp => {}
        _ => return Err("Invalid CodeGraph operation or symbol.".into()),
    }
    let lookup = mcp && p["lookup"] == true;
    if mcp {
        let settings = core.rpc("mcp.settings.get", json!({})).await?;
        let key = format!("wincmux_codegraph_{op}");
        if settings["enabled"] != true
            || settings["disabled"].as_array().is_none_or(|a| {
                a.iter().any(|x| {
                    x == "code_search" || x == &key || (lookup && x == "wincmux_codegraph_lookup")
                })
            })
        {
            return Err("Code search is disabled.".into());
        }
    }
    let client = match p["client"].as_str() {
        Some(name @ ("Claude" | "Codex" | "Cursor")) if mcp => name,
        _ => "other",
    };
    let input = STANDARD.encode(
        json!({"workspace_id":id,"op":op,"symbol":symbol,"mcp":mcp,"lookup":lookup,
            "client":client,"expectedRoot":p["expectedRoot"].as_str()})
        .to_string(),
    );
    transport::run(app, id, &input).await
}
