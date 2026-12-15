use super::*;
fn claude_file(path: &Path, project: &str, children: bool) -> Option<Value> {
    let id = uuid(path.file_stem()?.to_str()?)?;
    let parts = chunks(path, 512 * 1024, 192 * 1024).ok()?;
    let mut cwd = String::new();
    let mut first = String::new();
    let mut title = String::new();
    let mut title_rank = 0;
    let mut sidechain = false;
    for part in parts {
        for line in part.split(|c| *c == b'\n') {
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            if v["sessionId"].as_str().is_some_and(|value| value != id) {
                continue;
            }
            if cwd.is_empty() {
                if let Some(s) = v["cwd"].as_str() {
                    cwd = s.to_owned();
                }
            }
            sidechain |= v["isSidechain"] == true;
            if first.is_empty()
                && v["type"] == "user"
                && v["isMeta"] != true
                && v.get("toolUseResult").is_none()
            {
                let s = user_text(&v["message"]);
                if human_title(&s) {
                    first = s;
                }
            }
            let (rank, label) = match v["type"].as_str() {
                Some("custom-title") => (3, v["customTitle"].as_str()),
                Some("ai-title") => (2, v["aiTitle"].as_str()),
                Some("summary") => (1, v["summary"].as_str()),
                _ => (0, None),
            };
            if rank >= title_rank {
                if let Some(s) = label.filter(|s| !s.is_empty()) {
                    title = short(s);
                    title_rank = rank;
                }
            }
        }
    }
    if sidechain || !matches_project(&cwd, project, children) {
        return None;
    }
    if title.is_empty() {
        title = first;
    }
    if title.is_empty() {
        title = format!("Claude 대화 · {}", &id[..8]);
    }
    Some(row(
        "claude",
        &id,
        &cwd,
        &title,
        modified(path),
        path,
        false,
    ))
}

pub(super) fn collect(root: &Path, project: &str, children: bool, result: &mut Scan) {
    let Scan {
        items,
        warnings,
        budget,
        limited,
    } = result;
    let mut files = Vec::new();
    let claude_root = root.join("projects");
    visit(&claude_root, 1, &mut files, budget, limited);
    for path in files {
        if let Some(v) = claude_file(&path, project, children) {
            items.insert(format!("claude:{}", v["id"].as_str().unwrap()), v);
        }
    }
    if !claude_root.is_dir() {
        warnings.push("Claude 로컬 대화 폴더가 없습니다. 다른 Windows 계정이나 WSL에서 실행한 이력은 여기에 나타나지 않습니다.".into());
    }
}
