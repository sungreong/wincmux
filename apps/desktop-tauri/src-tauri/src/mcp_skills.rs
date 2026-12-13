use crate::{desktop::Desktop, remote::Remote, ssh_window::WorkspaceWindows, workspace_skills};
use serde_json::{json, Value};
use std::{io, path::PathBuf, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use wincmux_runtime::pipe::open_user_pipe;

pub fn serve(app: AppHandle, core_pipe: &str) -> io::Result<()> {
    let name = format!("{core_pipe}-skills");
    let mut server = open_user_pipe(&name, true)?;
    tauri::async_runtime::spawn(async move {
        while server.connect().await.is_ok() {
            let Ok(next) = open_user_pipe(&name, false) else {
                break;
            };
            let stream = std::mem::replace(&mut server, next);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut line = Vec::new();
                let mut reader = BufReader::new(stream);
                let read = tokio::time::timeout(
                    Duration::from_secs(5),
                    (&mut reader).take(16385).read_until(b'\n', &mut line),
                )
                .await;
                if !matches!(read, Ok(Ok(1..=16384))) || line.last() != Some(&b'\n') {
                    return;
                }
                let request = serde_json::from_slice::<Value>(&line);
                let response = match request {
                    Ok(request) => match dispatch(&app, request).await {
                        Ok(result) => json!({"id":1,"result":result}),
                        Err(error) => json!({"id":1,"error":{"message":error}}),
                    },
                    Err(_) => json!({"id":1,"error":{"message":"Invalid skill request."}}),
                };
                let encoded = response.to_string() + "\n";
                let _ = tokio::time::timeout(
                    Duration::from_secs(3),
                    reader.get_mut().write_all(encoded.as_bytes()),
                )
                .await;
            });
        }
    });
    Ok(())
}

async fn dispatch(app: &AppHandle, request: Value) -> Result<Value, String> {
    if request["jsonrpc"] != "2.0" || request["method"] != "workspace.skills" {
        return Err("Invalid skill request.".into());
    }
    let params = &request["params"];
    let args = params["args"].clone();
    if !matches!(
        args["operation"].as_str(),
        Some(
            "list"
                | "group-list"
                | "group-apply"
                | "library-list"
                | "preview"
                | "check"
                | "apply"
                | "apply-all"
                | "remove"
                | "share-installed"
        )
    ) {
        return Err("This skill operation is unavailable through MCP.".into());
    }
    let remote = app.state::<Arc<Remote>>();
    if remote.rpc("mcp.settings.get", json!({})).await?["enabled"] != true {
        return Err("WinCMux MCP is turned off in the app settings.".into());
    }
    let id = params["workspace_id"]
        .as_str()
        .ok_or("Choose a workspace.")?;
    let library = app.state::<Arc<Desktop>>().skill_library_root();
    let mut result = if id.starts_with("remote:") {
        let (host, project) = app.state::<WorkspaceWindows>().skill_target(id).await?;
        workspace_skills::remote_action(host, project, library, args).await?
    } else {
        let workspaces = remote.rpc("workspace.list", json!({})).await?;
        let path = workspaces["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|workspace| workspace["id"] == id)
            .and_then(|workspace| workspace["path"].as_str())
            .ok_or("Workspace not found.")?;
        workspace_skills::local_action(PathBuf::from(path), library, args).await?
    };
    result["workspace_id"] = json!(id);
    Ok(result)
}
