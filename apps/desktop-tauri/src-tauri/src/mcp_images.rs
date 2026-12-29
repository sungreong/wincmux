use crate::{
    desktop::Desktop, remote::Remote, ssh_terminal, ssh_window::WorkspaceWindows, workspace_images,
};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};
use tauri::{AppHandle, Manager};
use wincmux_runtime::input_history::{MAX_PROMPT_BYTES, PROMPT_TOO_LONG};

fn field<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing {key}"))
}

// Inventory identifies the pane. Only the live terminal can supply its actual workspace path.
async fn target(app: &AppHandle, p: &Value) -> Result<String, String> {
    let core = app.state::<Arc<Remote>>();
    if core.rpc("mcp.settings.get", json!({})).await?["enabled"] != true {
        return Err("WinCMux MCP is turned off.".into());
    }
    let ws = field(p, "workspace_id")?;
    let session = field(p, "session_id")?;
    let pane = field(p, "pane_id")?;
    let bound = |row: &Value| row["pane_id"] == pane && row["session_id"] == session;
    let changed = "Pane or session changed. Refresh wincmux_list_terminals.";
    if ws.starts_with("remote:") {
        let inventory = core.rpc("team.remote.list", json!({})).await?;
        let space = inventory["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|row| row["workspace_id"] == ws)
            .ok_or(changed)?;
        if !space["panes"].as_array().into_iter().flatten().any(bound) {
            return Err(changed.into());
        }
        let windows = app.state::<WorkspaceWindows>();
        let state = windows.for_workspace(ws)?;
        let (host, project) = state.project(Some(session)).await?;
        if state.notice_project(&host, &project).await?["id"] != ws {
            return Err(changed.into());
        }
        return Ok(project.path);
    }
    let query = json!({"workspace_id":ws});
    let sessions = core.rpc("session.list", query.clone()).await?;
    let bindings = core.rpc("pane.session.bindings", query).await?;
    if !bindings["bindings"]
        .as_array()
        .into_iter()
        .flatten()
        .any(bound)
        || !sessions["sessions"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|s| s["id"] == session && s["status"] == "running")
    {
        return Err(changed.into());
    }
    let list = core.rpc("workspace.list", json!({})).await?;
    let row = list["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|row| row["id"] == ws)
        .ok_or(changed)?;
    Ok(field(row, "path")?.to_owned())
}

pub async fn dispatch(app: &AppHandle, request: Value) -> Result<Value, String> {
    if request["jsonrpc"] != "2.0" || request["method"] != "pane.images" {
        return Err("Invalid image request".into());
    }
    let p = &request["params"];
    let ws = field(p, "workspace_id")?;
    let session = field(p, "session_id")?;
    let pane = field(p, "pane_id")?;
    let mode = field(p, "delivery")?;
    let question = p["question"].as_str().unwrap_or_default();
    if question.len() > MAX_PROMPT_BYTES {
        return Err(PROMPT_TOO_LONG.into());
    }
    if !matches!(mode, "save" | "insert" | "submit")
        || question
            .chars()
            .any(|c| c.is_control() && !(mode == "submit" && c == '\n'))
    {
        return Err("Invalid delivery or question.".into());
    }
    let images = p["images"]
        .as_array()
        .filter(|v| (1..=16).contains(&v.len()))
        .ok_or("Choose 1 to 16 images.")?;
    let root = target(app, p).await?;
    let remote = ws.starts_with("remote:");
    if root.contains('"') || root.chars().any(char::is_control) {
        return Err("Invalid workspace path.".into());
    }
    let mut total = 0;
    for image in images {
        let (_, bytes) = workspace_images::image(field(image, "dataUrl")?)?;
        total += bytes.len() as u64;
        if total > crate::assets::IMAGE_LIMIT {
            return Err("Images exceed 20 MiB.".into());
        }
    }
    let mut saved = Vec::new();
    let mut paths = Vec::new();
    for image in images {
        if target(app, p).await? != root {
            return Err("Workspace changed.".into());
        }
        let mut args = image.clone();
        args["id"] = json!(session);
        let (asset, path) = if remote {
            let windows = app.state::<WorkspaceWindows>();
            let result =
                workspace_images::action(windows.for_workspace(ws)?, "image-save", &args).await?;
            (
                result["asset"].clone(),
                field(&result, "cliPath")?.to_owned(),
            )
        } else {
            args["path"] = json!(root);
            args["source"] = json!({"pane_id":pane,"session_id":session});
            let handle = app.clone();
            let result = tokio::task::spawn_blocking(move || {
                handle
                    .state::<Arc<Desktop>>()
                    .action(&handle, "input-asset-create-image", args)
                    .map_err(|e| e.to_string())
            })
            .await
            .map_err(|e| e.to_string())??;
            let path =
                Path::new(&root).join(field(&result["asset"], "relative_path")?.replace('/', "\\"));
            (result["asset"].clone(), path.to_string_lossy().into_owned())
        };
        paths.push(format!("\"{path}\""));
        saved.push(json!({"asset":asset,"path":path}));
    }
    let mut result = json!({"workspace_id":ws,"pane_id":pane,"session_id":session,"images":saved,"delivery":"save"});
    if mode == "save" {
        return Ok(result);
    }
    let text = format!(
        "이미지 파일을 읽어 주세요. {} {}",
        paths.join(" "),
        question
    );
    if text.len() > MAX_PROMPT_BYTES {
        return Err(format!("Images saved. No input sent. {PROMPT_TOO_LONG}"));
    }
    if target(app, p).await? != root {
        return Err("Images saved but the pane changed. No input sent.".into());
    }
    let core = app.state::<Arc<Remote>>();
    let receipt = if remote {
        let windows = app.state::<WorkspaceWindows>();
        let action = if mode == "submit" {
            "agent-submit"
        } else {
            "agent-insert"
        };
        ssh_terminal::action(
            windows.for_workspace(ws)?,
            action,
            &json!({"id":session,"text":text,"receipt":true}),
        )
        .await?
    } else if mode == "submit" {
        core.rpc(
            "followup.schedule",
            json!({"session_id":session,"prompt":text,"delivery_mode":"when_ready"}),
        )
        .await?
    } else {
        let screen = core
            .rpc("session.screen_text", json!({"session_id":session}))
            .await?;
        let data = if screen["bracketed_paste"] == true {
            format!("\x1b[200~{text}\x1b[201~")
        } else {
            text
        };
        core.rpc("session.write", json!({"session_id":session,"data":data}))
            .await?
    };
    result["delivery"] = json!(mode);
    result["receipt"] = receipt;
    Ok(result)
}
