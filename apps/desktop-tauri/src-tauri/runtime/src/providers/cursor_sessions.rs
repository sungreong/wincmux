use super::*;

pub(super) fn collect(root: &Path, project: &str, children: bool, scan: &mut Scan) {
    if linked(root) {
        return;
    }
    let Ok(directories) = fs::read_dir(root) else {
        return;
    };
    for entry in directories.flatten() {
        if scan.budget == 0 {
            scan.limited = true;
            break;
        }
        scan.budget -= 1;
        let dir = entry.path();
        if linked(&dir) {
            continue;
        }
        let marker = dir.join(".workspace-trusted");
        let Some(workspace) = chunks(&marker, 32768, 0)
            .ok()
            .and_then(|data| serde_json::from_slice::<Value>(data.first()?).ok())
        else {
            continue;
        };
        let Some(cwd) = workspace["workspacePath"]
            .as_str()
            .filter(|s| matches_project(s, project, children))
        else {
            continue;
        };
        let mut files = Vec::new();
        visit(
            &dir.join("agent-transcripts"),
            1,
            &mut files,
            &mut scan.budget,
            &mut scan.limited,
        );
        for file in files {
            let Some(id) = file.file_stem().and_then(|s| s.to_str()).and_then(uuid) else {
                continue;
            };
            if file
                .parent()
                .and_then(Path::file_name)
                .and_then(|s| s.to_str())
                != Some(&id)
            {
                continue;
            }
            let title = chunks(&file, 65536, 0)
                .ok()
                .and_then(|parts| {
                    parts.first()?.split(|&c| c == b'\n').find_map(|line| {
                        let value: Value = serde_json::from_slice(line).ok()?;
                        if value["role"] != "user" {
                            return None;
                        }
                        let raw = value["message"]["content"]
                            .as_array()?
                            .iter()
                            .find_map(|part| part["text"].as_str())?;
                        let text = raw
                            .split_once("<user_query>")
                            .and_then(|(_, s)| s.split_once("</user_query>"))
                            .map_or(raw, |(s, _)| s);
                        Some(short(text))
                    })
                })
                .unwrap_or_else(|| format!("Cursor · {}", &id[..8]));
            scan.items.insert(
                format!("cursor-agent:{id}"),
                row(
                    "cursor-agent",
                    &id,
                    cwd,
                    &title,
                    modified(&file),
                    &file,
                    false,
                ),
            );
        }
    }
}
