use super::*;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Group {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub skills: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated: Option<String>,
}

impl Group {
    fn revision(&self) -> Result<String> {
        Ok(digest(&serde_json::to_vec(self)?))
    }
}

fn load(root: &Path) -> Result<Vec<Group>> {
    let path = root.join(".groups.json");
    if !plain(root)? || !plain(&path)? {
        return Ok(Vec::new());
    }
    if path.metadata()?.len() > 1024 * 1024 {
        return Err("Skill groups could not be loaded.".into());
    }
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}

fn required_group<'a>(items: &'a [Group], p: &Value) -> Result<&'a Group> {
    let group = items
        .iter()
        .find(|group| p["group_id"] == group.id)
        .ok_or("The skill group no longer exists.")?;
    if p["group_revision"] != group.revision()? {
        return Err("The skill group changed. Refresh it and try again.".into());
    }
    Ok(group)
}

pub(super) fn get(root: &Path, p: &Value) -> Result<Group> {
    Ok(required_group(&load(root)?, p)?.clone())
}

pub(super) fn list(root: &Path) -> Result<Value> {
    let mut items = load(root)?;
    items.sort_by_key(|group| group.name.to_lowercase());
    let items: Result<Vec<_>> = items
        .into_iter()
        .map(|group| {
            Ok(json!({
                "id":group.id,"name":group.name,"description":group.description,"skills":group.skills,"revision":group.revision()?,
                "created":group.created,"updated":group.updated
            }))
        })
        .collect();
    Ok(json!({"items":items?}))
}

pub(super) async fn inventory(
    root: &Path,
    local: Vec<Value>,
    windows: &crate::ssh_window::WorkspaceWindows,
) -> Result<Value> {
    let groups = load(root)?;
    let remote = windows.skill_workspaces().await;
    let mut scanned = tokio::task::spawn_blocking(move || {
        local
            .into_iter()
            .map(|entry| {
                let listed = entry["path"]
                    .as_str()
                    .map(Path::new)
                    .filter(|path| path.is_dir())
                    .and_then(|path| local_list(path).ok());
                (entry, listed)
            })
            .collect::<Vec<_>>()
    })
    .await?;
    for entry in remote {
        let listed = match windows
            .skill_target(entry["id"].as_str().unwrap_or(""))
            .await
        {
            Ok((host, project)) => RemoteTarget { host, project }.list().await.ok(),
            Err(_) => None,
        };
        scanned.push((entry, listed));
    }
    let mut placements: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut workspaces = Vec::new();
    let mut unavailable = 0;
    for (workspace, listed) in &scanned {
        let Some(items) = listed.as_ref().and_then(|value| value["items"].as_array()) else {
            unavailable += 1;
            continue;
        };
        workspaces
            .push(json!({"id":workspace["id"],"name":workspace["name"],"path":workspace["path"]}));
        let by_agent = |provider: &str| -> std::collections::HashSet<&str> {
            items
                .iter()
                .filter(|item| item["provider"] == provider)
                .filter_map(|item| item["skill"]["name"].as_str())
                .collect()
        };
        let claude = by_agent("claude");
        let codex = by_agent("codex");
        for group in &groups {
            let count = |names: &std::collections::HashSet<&str>| {
                group
                    .skills
                    .iter()
                    .filter(|name| names.contains(name.as_str()))
                    .count()
            };
            let claude = count(&claude);
            let codex = count(&codex);
            if claude > 0 || codex > 0 {
                placements.entry(group.id.clone()).or_default().push(json!({
                    "id":workspace["id"],"name":workspace["name"],"path":workspace["path"],
                    "claude":claude,"codex":codex,"complete":claude == group.skills.len() || codex == group.skills.len()
                }));
            }
        }
    }
    Ok(
        json!({"placements":placements,"workspaces":workspaces,"checked":workspaces.len(),"unavailable":unavailable}),
    )
}

fn group_name(p: &Value) -> Result<&str> {
    p["name"]
        .as_str()
        .map(str::trim)
        .filter(|name| {
            !name.is_empty() && name.chars().count() <= 64 && !name.chars().any(char::is_control)
        })
        .ok_or_else(|| "Enter a group name up to 64 characters.".into())
}

fn group_description(value: &Value) -> Result<Option<String>> {
    if value.is_null() {
        return Ok(None);
    }
    let description = value
        .as_str()
        .map(str::trim)
        .filter(|text| {
            text.chars().count() <= 500
                && !text
                    .chars()
                    .any(|ch| ch.is_control() && !matches!(ch, '\r' | '\n' | '\t'))
        })
        .ok_or("Enter a group description up to 500 characters.")?;
    Ok((!description.is_empty()).then(|| description.replace("\r\n", "\n")))
}

pub(super) fn save(root: &Path, p: &Value, skills: Vec<String>) -> Result<Value> {
    let _lock = WRITE.lock().map_err(|_| "Skill storage is unavailable.")?;
    let mut items = load(root)?;
    let name = group_name(p)?;
    let id = if p["group_id"].is_string() {
        required_group(&items, p)?.id.clone()
    } else {
        if items.len() >= 100 {
            return Err("The skill group limit has been reached.".into());
        }
        uuid::Uuid::new_v4().to_string()
    };
    if items
        .iter()
        .any(|group| group.id != id && group.name.to_lowercase() == name.to_lowercase())
    {
        return Err("A skill group with this name already exists.".into());
    }
    let skills: Vec<_> = skills
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    if skills.len() > 500 {
        return Err("The skill group contains too many skills.".into());
    }
    let old = items.iter().find(|group| group.id == id);
    let description = match p.get("description") {
        Some(value) => group_description(value)?,
        None => old.and_then(|group| group.description.clone()),
    };
    if old.is_some_and(|group| {
        group.name == name && group.skills == skills && group.description == description
    }) {
        return Ok(json!({"id":id}));
    }
    for name in &skills {
        if !old.is_some_and(|group| group.skills.contains(name)) {
            library::read(root, name)?;
        }
    }
    let updated = chrono_stamp()?;
    let created = match old {
        Some(group) => group.created.clone(),
        None => Some(updated.clone()),
    };
    items.retain(|group| group.id != id);
    items.push(Group {
        id: id.clone(),
        name: name.into(),
        description,
        skills,
        created,
        updated: Some(updated),
    });
    persist(root, &items)?;
    Ok(json!({"id":id}))
}

pub(super) fn remove(root: &Path, p: &Value) -> Result<Value> {
    let _lock = WRITE.lock().map_err(|_| "Skill storage is unavailable.")?;
    let mut items = load(root)?;
    let id = required_group(&items, p)?.id.clone();
    items.retain(|group| group.id != id);
    persist(root, &items)?;
    Ok(json!({"ok":true}))
}

fn persist(root: &Path, items: &[Group]) -> Result<()> {
    use std::io::Write;
    let data = serde_json::to_vec(items)?;
    if data.len() > 1024 * 1024 {
        return Err("The skill group limit has been reached.".into());
    }
    fs::create_dir_all(root)?;
    let mut stage = tempfile::NamedTempFile::new_in(root)?;
    stage.write_all(&data)?;
    stage.persist(root.join(".groups.json"))?;
    Ok(())
}

pub(super) async fn apply(
    root: &Path,
    library: &Path,
    remote: Option<&RemoteTarget>,
    p: &Value,
) -> Result<Value> {
    let targets = match p["provider"].as_str() {
        Some("claude") => &AGENTS[..1],
        Some("codex") => &AGENTS[1..2],
        Some("both") => &AGENTS[..2],
        _ => return Err("Choose a supported agent.".into()),
    };
    let group = get(library, p)?;
    let installed = if p["missing_only"] == true {
        let listed = match remote {
            Some(remote) => remote.list().await?,
            None => {
                let root = root.to_owned();
                tokio::task::spawn_blocking(move || local_list(&root)).await??
            }
        };
        serde_json::from_value::<Vec<Value>>(listed["items"].clone())?
    } else {
        Vec::new()
    };
    let mut items = Vec::new();
    for name in group.skills {
        let targets = targets
            .iter()
            .copied()
            .filter(|(provider, _)| {
                !installed
                    .iter()
                    .any(|item| item["provider"] == *provider && item["skill"]["name"] == name)
            })
            .collect::<Vec<_>>();
        if targets.is_empty() {
            continue;
        }
        let result = async {
            let preview = library::preview(library, &name)?;
            let (spec, files) = library::select(library, &name, &json!({
                "operation":"apply", "revision":preview["release"]["revision"], "name":name, "folder":""
            }))?;
            apply_skill(root, remote, &targets, None, spec, files, true).await
        }.await;
        items.push(match result {
            Ok(result) => json!({"name":name,"result":result}),
            Err(error) => json!({"name":name,"result":{"ok":false,"error":error.to_string()}}),
        });
    }
    Ok(json!({"ok":items.iter().all(|item| item["result"]["ok"] == true),"items":items}))
}

pub(super) async fn import(root: &Path, p: &Value, auth: &GithubAuth) -> Result<Value> {
    let name = group_name(p)?;
    group_description(&p["description"])?;
    if load(root)?
        .iter()
        .any(|group| group.name.to_lowercase() == name.to_lowercase())
    {
        return Err("A skill group with this name already exists.".into());
    }
    let input = p["source"].as_str().ok_or("Enter a skill source.")?;
    let (release, candidates, files) = fetch(input, auth).await?;
    if p["revision"] != release.revision {
        return Err("The source changed. Check the skill list again.".into());
    }
    require_size_approval(p, &candidates)?;
    let mut members = Vec::new();
    let mut skipped = Vec::new();
    let mut errors = Vec::new();
    for candidate in &candidates {
        let result = pack(input, release.clone(), candidate, &files)
            .and_then(|(spec, files)| library::remember(root, spec, files, &Value::Null));
        let reason = match result {
            Ok(receipt) if receipt["shared"] == true => {
                members.push(candidate.name.clone());
                continue;
            }
            Ok(_) => {
                "A different skill with this name already exists in the shared library.".to_owned()
            }
            Err(error) => error.to_string(),
        };
        skipped.push(candidate.name.clone());
        errors.push(json!({"name":candidate.name,"error":reason}));
    }
    if members.is_empty() {
        return Ok(json!({"skipped":skipped,"errors":errors}));
    }
    let mut receipt = save(root, p, members)?;
    receipt["skipped"] = json!(skipped);
    receipt["errors"] = json!(errors);
    Ok(receipt)
}
