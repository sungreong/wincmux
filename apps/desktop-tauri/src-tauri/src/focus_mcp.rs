use super::*;

fn inventory(state: &Registry, workspace: Option<&str>) -> Vec<Value> {
    let book = state.book.lock().unwrap();
    let mut rows: Vec<_> = book
        .entries
        .iter()
        .filter(|(_, e)| e.ready && workspace.is_none_or(|w| w == e.key))
        .collect();
    rows.sort_by_key(|(_, e)| e.serial);
    rows.into_iter().map(|(id,e)|{
        let environment=match e.host.as_str(){
            "ssh-workspace" if !e.container.is_empty()=>"ssh-docker",
            "ssh-workspace"=>"ssh",
            "docker-workspace"=>"docker",
            _=>"local"
        };
        let panes:Vec<_>=e.panes.iter().map(|p|json!({"pane_id":p.id,"session_id":p.session,"name":p.name,"group_name":p.group,"status":p.status})).collect();
        json!({"window_id":id,"independent":independent(id),"window_number":e.serial,"workspace_id":e.key,"title":e.title,"group_name":e.group,"environment":environment,"generation":e.generation,"pane_count":panes.len(),"panes":panes})
    }).collect()
}

pub async fn dispatch(app: &AppHandle, request: Value) -> Response {
    if request["jsonrpc"] != "2.0" || request["method"] != "workspace.windows" {
        return Err("Invalid window request".into());
    }
    let core = app.state::<Arc<Remote>>();
    if core.rpc("mcp.settings.get", json!({})).await?["enabled"] != true {
        return Err("WinCMux MCP is turned off.".into());
    }
    let state = app.state::<Registry>();
    let p = &request["params"];
    let field = |k: &str| p[k].as_str().unwrap_or_default();
    let op = field("op");
    if op == "list" {
        let rows = inventory(&state, p["workspace_id"].as_str());
        return Ok(json!({"windows":rows,"window_count":rows.len()}));
    }
    if op == "create" {
        let key = field("workspace_id");
        let mode = field("mode");
        if key.is_empty()
            || !matches!(mode, "workspace" | "empty" | "pane" | "group" | "new")
            || (mode == "pane" && (field("pane_id").is_empty() || field("session_id").is_empty()))
        {
            return Err("Invalid window selection".into());
        }
        let host = if key.starts_with("remote:ssh:") {
            "ssh-workspace"
        } else if key.starts_with("remote:docker:") {
            "docker-workspace"
        } else {
            "main"
        };
        app.get_webview_window(host)
            .ok_or("Open the workspace first")?;
        let id = state
            .ask(
                app,
                host,
                json!({"type":"request","action":"mcpOpen","key":key,"mode":mode,
            "group":field("group_name"),"id":field("pane_id"),"session":field("session_id")}),
            )
            .await?;
        let label = id.as_str().ok_or("Window unavailable")?;
        for _ in 0..1500 {
            let ready = state
                .book
                .lock()
                .unwrap()
                .entries
                .get(label)
                .ok_or("Window closed")?
                .ready;
            if ready {
                return inventory(&state, Some(key))
                    .into_iter()
                    .find(|w| w["window_id"] == id)
                    .ok_or("Window changed".into());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        return Err("Window startup timed out. Refresh list_windows.".into());
    }
    let id = field("window_id");
    let entry = state
        .book
        .lock()
        .unwrap()
        .entries
        .get(id)
        .filter(|e| e.ready)
        .cloned()
        .ok_or("Window unavailable")?;
    if p.get("generation").is_some() && p["generation"] != entry.generation {
        return Err("Window changed. Refresh list_windows.".into());
    }
    if op == "focus" {
        let pane = field("pane_id");
        if !pane.is_empty()
            && !entry.panes.iter().any(|x| {
                x.id == pane && (p.get("session_id").is_none() || p["session_id"] == x.session)
            })
        {
            return Err("Pane changed".into());
        }
        front(app, id)?;
        if !pane.is_empty() {
            signal(app, id, json!({"type":"select","id":pane}))?;
        }
    } else if matches!(op, "move" | "return" | "background") {
        let dest = field("target_window_id");
        if op == "move" {
            let book = state.book.lock().unwrap();
            if independent(id)
                || independent(dest)
                || dest == id
                || !book
                    .entries
                    .get(dest)
                    .is_some_and(|e| e.ready && e.host == entry.host && e.key == entry.key)
            {
                return Err("Select another window in the same workspace".into());
            }
        }
        let ids: Vec<_> = entry.panes.iter().map(|x| &x.id).collect();
        batch(app,&state,&json!({"label":id,"action":op,"generation":entry.generation,"ids":ids,"destination":dest})).await?;
    } else {
        return Err("Unsupported window operation".into());
    }
    Ok(
        json!({"ok":true,"window_id":id,"workspace_id":entry.key,"action":op,"pane_count":entry.panes.len()}),
    )
}
