use super::Reply;
use crate::{remote::Remote, ssh_window::WorkspaceWindows};
use serde_json::{json, Value};
use std::{path::PathBuf, process::Stdio, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};
use tokio::{io::AsyncWriteExt, time::timeout};

// Embed at compile time so SSH and Docker require no files from the local source tree.
const SCRIPT: &[u8] = concat!(
    include_str!("runner.cjs"),
    "\n",
    include_str!("state.cjs"),
    "\n",
    include_str!("service.cjs"),
    "\n",
    include_str!("codegraph.cjs"),
    "\n",
    include_str!("main.cjs")
)
.as_bytes();

pub(super) async fn run(app: &AppHandle, id: &str, input: &str) -> Reply {
    let windows = app.state::<WorkspaceWindows>();
    let core = app.state::<Arc<Remote>>();
    let mut container = false;
    let bytes = if id.starts_with("remote:") {
        let (host, project) = windows.skill_target(id).await?;
        container = project.container.is_some();
        let line=format!("unset NODE_OPTIONS NODE_PATH; export PATH=\"$HOME/.local/bin:$PATH\"; command -v node >/dev/null || {{ echo 'Node.js required' >&2; exit 1; }}; exec node - {input}");
        host.upload_limit(
            &project.path,
            project.container.as_deref(),
            &line,
            SCRIPT.to_vec(),
            512 * 1024,
        )
        .await?
    } else {
        let list = core.rpc("workspace.list", json!({})).await?;
        let root = list["workspaces"]
            .as_array()
            .and_then(|a| a.iter().find(|w| w["id"] == id))
            .and_then(|w| w["path"].as_str())
            .ok_or("Workspace not found")?;
        if !PathBuf::from(root).is_absolute() || PathBuf::from(root).parent().is_none() {
            return Err("Invalid workspace directory".into());
        }
        let node = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .filter(|d| d.is_absolute() && !d.starts_with(root))
            .map(|p| p.join("node.exe"))
            .find(|p| p.is_file())
            .ok_or("Node.js required. Install Node.js and restart WinCMux.")?;
        let mut child = tokio::process::Command::new(node)
            .args(["-", input])
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .current_dir(root)
            .creation_flags(0x08000000)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        child
            .stdin
            .take()
            .ok_or("Missing stdin")?
            .write_all(SCRIPT)
            .await
            .map_err(|e| e.to_string())?;
        let output = timeout(Duration::from_secs(60), child.wait_with_output())
            .await
            .map_err(|_| "CodeGraph timed out")?
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("CodeGraph runner failed. Check Node.js and workspace access.".into());
        }
        output.stdout
    };
    let mut result: Value =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid CodeGraph response")?;
    if let Some(err) = result["error"].as_str() {
        return Err(err.into());
    }
    if result["actions"].is_array() {
        result["container"] = json!(container);
    }
    Ok(result)
}
