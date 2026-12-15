pub fn signal<'a>(event: &'a str, notification: Option<&str>) -> Option<&'a str> {
    Some(match event {
        "BeforeAgent" => "UserPromptSubmit",
        "AfterTool" => "PostToolUse",
        "AfterAgent" => "Stop",
        "Notification" if notification == Some("ToolPermission") => "PermissionRequest",
        "Notification" => return None,
        _ => event,
    })
}

pub fn title_status(payload: &str) -> Option<&'static str> {
    let title = payload
        .strip_prefix("]0;")
        .or_else(|| payload.strip_prefix("]2;"));
    title.and_then(|title| {
        if title.starts_with("◇  Ready") {
            Some("ready")
        } else if title.starts_with("✦  ") || title.starts_with("⏲  Working") {
            Some("working")
        } else if title.starts_with("✋  Action Required") {
            Some("blocked")
        } else {
            None
        }
    })
}

// Only inspect files. Even a version probe could execute an untrusted shim.
pub fn launch_status(dirs: &[std::path::PathBuf]) -> serde_json::Value {
    use serde_json::json;
    let find = |names: &[&str]| {
        dirs.iter()
            .find_map(|dir| names.iter().position(|name| dir.join(name).is_file()))
    };
    let cli = ["gemini.exe", "gemini.cmd", "gemini.bat", "gemini.ps1"];
    if let Some(index) = find(&cli) {
        return json!({"installed":true,"executable":cli[index]});
    }
    if find(&["node.exe"]).is_none() || find(&["npm.cmd"]).is_none() {
        return json!({"installed":false,"dependency":"node","can_run":find(&["winget.exe"]).is_some(),
            "command":"winget install --id OpenJS.NodeJS.LTS --exact --source winget"});
    }
    json!({"installed":false,"dependency":"gemini","can_run":true,
        "command":"npm.cmd install -g @google/gemini-cli"})
}

#[test]
fn windows_install_steps_follow_the_terminal_path() {
    use std::fs;
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&root).unwrap();
    let status = || launch_status(std::slice::from_ref(&root));
    assert_eq!(status()["can_run"], false);
    fs::write(root.join("winget.exe"), "").unwrap();
    assert_eq!(status()["can_run"], true);
    fs::write(root.join("node.exe"), "").unwrap();
    assert_eq!(status()["dependency"], "node");
    fs::write(root.join("npm.cmd"), "").unwrap();
    assert_eq!(status()["command"], "npm.cmd install -g @google/gemini-cli");
    fs::write(root.join("gemini.ps1"), "").unwrap();
    assert_eq!(status()["installed"], true);
    fs::write(root.join("gemini.cmd"), "").unwrap();
    assert_eq!(status()["executable"], "gemini.cmd");
    fs::remove_dir_all(&root).unwrap();
}
