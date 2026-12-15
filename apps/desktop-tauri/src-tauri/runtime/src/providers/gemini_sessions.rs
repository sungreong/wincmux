use super::*;

fn parse(path: &Path) -> Option<(String, String)> {
    let parts = chunks(path, 256 * 1024, 0).ok()?;
    let mut records = parts
        .first()?
        .split(|&b| b == b'\n')
        .map(serde_json::from_slice::<Value>);
    let header = records.next()?.ok()?;
    if header["kind"].as_str().is_some_and(|kind| kind != "main") {
        return None;
    }
    let id = uuid(header["sessionId"].as_str()?)?;
    let title = records
        .flatten()
        .filter(|v| v["type"] == "user")
        .find_map(|v| {
            let content = &v["content"];
            let text = content.as_str().or_else(|| {
                content
                    .as_array()?
                    .iter()
                    .find_map(|part| part["text"].as_str())
            })?;
            (!text.trim().is_empty() && !text.trim_start().starts_with("<session_context>"))
                .then(|| short(text))
        })
        .unwrap_or_else(|| format!("Gemini CLI · {}", &id[..8]));
    Some((id, title))
}

pub(super) fn collect(root: &Path, project: &str, children: bool, scan: &mut Scan) {
    let tmp = root.join("tmp");
    if linked(root) || linked(&tmp) {
        return;
    }
    let Ok(entries) = fs::read_dir(tmp) else {
        return;
    };
    for entry in entries.flatten() {
        if scan.budget == 0 {
            scan.limited = true;
            break;
        }
        scan.budget -= 1;
        let dir = entry.path();
        let marker = dir.join(".project_root");
        if linked(&dir)
            || linked(&marker)
            || !marker.is_file()
            || fs::metadata(&marker).map_or(true, |m| m.len() > 32768)
        {
            continue;
        }
        let Ok(cwd) = fs::read_to_string(marker) else {
            continue;
        };
        let cwd = cwd.trim_end_matches(['\r', '\n']);
        if !matches_project(cwd, project, children) {
            continue;
        }
        let mut files = vec![];
        visit(
            &dir.join("chats"),
            0,
            &mut files,
            &mut scan.budget,
            &mut scan.limited,
        );
        for path in files {
            if !path.is_file()
                || !path
                    .file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with("session-"))
            {
                continue;
            }
            if let Some((id, title)) = parse(&path) {
                scan.items.insert(
                    format!("gemini:{id}"),
                    row("gemini", &id, cwd, &title, modified(&path), &path, false),
                );
            }
        }
    }
}

#[test]
fn reads_only_project_bound_sessions() {
    let tmp = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let dir = tmp.join("tmp/demo");
    fs::create_dir_all(dir.join("chats")).unwrap();
    fs::write(dir.join(".project_root"), "/work/project").unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    fs::write(
        dir.join("chats/session-valid.jsonl"),
        format!(
            "{}\n{}\n{}\n{{",
            json!({"sessionId":id}),
            json!({"type":"user","content":[{"text":"<session_context>\nsetup\n</session_context>"}]}),
            json!({"type":"user","content":[{"text":"hello world"}]})
        ),
    )
    .unwrap();
    fs::write(
        dir.join("chats/session-other.jsonl"),
        r#"{"sessionId":"bad;echo"}"#,
    )
    .unwrap();
    let roots = Roots([("gemini", tmp.to_path_buf())].into());
    assert_eq!(scan(&roots, "/work", false)["items"], json!([]));
    let result = scan(&roots, "/work", true);
    assert_eq!(result["items"].as_array().unwrap().len(), 1);
    assert_eq!(result["items"][0]["title"], "hello world");
    assert_eq!(
        result["items"][0]["resume_command"],
        format!("gemini --resume {id}")
    );
    fs::remove_dir_all(tmp).unwrap();
}
