use super::*;
fn subagent(value: &Value) -> bool {
    value
        .as_object()
        .is_some_and(|o| o.contains_key("subagent"))
        || value
            .as_str()
            .is_some_and(|s| s.to_lowercase().contains("subagent"))
}
fn codex_file(
    path: &Path,
    project: &str,
    children: bool,
    titles: &HashMap<String, String>,
) -> Option<Value> {
    for part in chunks(path, 128 * 1024, 0).ok()? {
        for line in part.split(|c| *c == b'\n') {
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            if v["type"] != "session_meta" {
                continue;
            }
            let meta = &v["payload"];
            let id = uuid(
                meta["id"]
                    .as_str()
                    .or_else(|| meta["session_id"].as_str())?,
            )?;
            let cwd = meta["cwd"].as_str()?;
            if subagent(&meta["source"])
                || subagent(&meta["thread_source"])
                || !matches_project(cwd, project, children)
            {
                return None;
            }
            let title = titles
                .get(&id)
                .cloned()
                .unwrap_or_else(|| format!("Codex 대화 · {}", &id[..8]));
            return Some(row("codex", &id, cwd, &title, modified(path), path, false));
        }
    }
    None
}
fn codex_database(
    path: &Path,
    project: &str,
    children: bool,
) -> std::result::Result<Vec<Value>, rusqlite::Error> {
    // READ_ONLY honors WAL snapshots without taking ownership of Codex's database.
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    db.busy_timeout(Duration::from_millis(400))?;
    let columns: HashSet<String> = db
        .prepare("PRAGMA table_info(threads)")?
        .query_map([], |r| r.get(1))?
        .collect::<std::result::Result<_, _>>()?;
    if !["id", "cwd", "updated_at"]
        .iter()
        .all(|c| columns.contains(*c))
    {
        return Ok(Vec::new());
    }
    let names = [
        "id",
        "cwd",
        "updated_at",
        "title",
        "first_user_message",
        "rollout_path",
        "archived",
        "source",
        "thread_source",
        "name",
        "preview",
    ];
    let select = names
        .iter()
        .map(|c| {
            if columns.contains(*c) {
                format!("\"{c}\"")
            } else {
                "NULL".to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join(",");
    let mut statement = db.prepare(&format!(
        "SELECT {select} FROM threads ORDER BY updated_at DESC"
    ))?;
    let mut rows = statement.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let id: String = r.get(0)?;
        let Some(id) = uuid(&id) else {
            continue;
        };
        let cwd: String = r.get(1)?;
        if !matches_project(&cwd, project, children) {
            continue;
        }
        let source: String = r.get::<_, Option<String>>(7)?.unwrap_or_default();
        let thread_source: String = r.get::<_, Option<String>>(8)?.unwrap_or_default();
        if subagent(&Value::String(source)) || subagent(&Value::String(thread_source)) {
            continue;
        }
        let title = [9, 3, 10, 4]
            .into_iter()
            .filter_map(|i| r.get::<_, Option<String>>(i).ok().flatten())
            .find(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("Codex 대화 · {}", &id[..8]));
        let updated: i64 = r.get(2)?;
        let source_path = r
            .get::<_, Option<String>>(5)?
            .map(PathBuf::from)
            .unwrap_or_else(|| path.to_owned());
        // Metadata can outlive a deleted transcript; never offer such a row as resumable.
        if !source_path.is_file() {
            continue;
        }
        out.push(row(
            "codex",
            &id,
            &cwd,
            &title,
            if updated > 100_000_000_000 {
                updated / 1000
            } else {
                updated
            },
            &source_path,
            r.get::<_, Option<i64>>(6)?.unwrap_or(0) != 0,
        ));
    }
    Ok(out)
}

pub(super) fn collect(root: &Path, project: &str, children: bool, result: &mut Scan) {
    let Scan {
        items,
        warnings,
        budget,
        limited,
    } = result;
    let mut titles = HashMap::new();
    if let Ok(parts) = chunks(
        &root.join("session_index.jsonl"),
        8 * 1024 * 1024,
        2 * 1024 * 1024,
    ) {
        for part in parts {
            for line in part.split(|c| *c == b'\n') {
                if let Ok(v) = serde_json::from_slice::<Value>(line) {
                    if let (Some(id), Some(title)) = (v["id"].as_str(), v["thread_name"].as_str()) {
                        titles.insert(id.to_owned(), short(title));
                    }
                }
            }
        }
    }
    // Prefer the newest schema when several Codex database versions remain after upgrades.
    let mut databases = fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|v| v.to_str())
                .is_some_and(|s| s.starts_with("state_") && s.ends_with(".sqlite"))
        })
        .filter(|p| !linked(p))
        .collect::<Vec<_>>();
    databases.sort_by_key(|p| {
        std::cmp::Reverse(
            p.file_stem()
                .and_then(|v| v.to_str())
                .and_then(|s| s.strip_prefix("state_"))
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(0),
        )
    });
    if let Some(path) = databases.first() {
        match codex_database(path, project, children) {
            Ok(rows) => {
                for mut v in rows {
                    if let Some(title) = titles.get(v["id"].as_str().unwrap()) {
                        v["title"] = json!(title);
                    }
                    items.insert(format!("codex:{}", v["id"].as_str().unwrap()), v);
                }
            }
            Err(_) => {
                warnings.push("Codex 대화 DB를 읽지 못해 로컬 대화 파일에서 조회했습니다.".into())
            }
        }
    }
    for directory in ["sessions", "archived_sessions"] {
        let mut files = Vec::new();
        visit(&root.join(directory), 4, &mut files, budget, limited);
        for path in files {
            if let Some(mut v) = codex_file(&path, project, children, &titles) {
                v["archived"] = json!(directory == "archived_sessions");
                items
                    .entry(format!("codex:{}", v["id"].as_str().unwrap()))
                    .or_insert(v);
            }
        }
    }
}
