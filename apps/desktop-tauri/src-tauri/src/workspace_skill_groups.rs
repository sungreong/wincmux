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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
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
                "created":group.created,"updated":group.updated,"source":group.source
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
    let mut expected = BTreeMap::new();
    for name in groups.iter().flat_map(|group| &group.skills) {
        expected
            .entry(name.clone())
            .or_insert_with(|| library::fingerprints(root, name).ok());
    }
    let expected = std::sync::Arc::new(expected);
    let local_expected = expected.clone();
    let remote = windows.skill_workspaces().await;
    let mut scanned = tokio::task::spawn_blocking(move || {
        local
            .into_iter()
            .map(|entry| {
                let listed = entry["path"]
                    .as_str()
                    .map(Path::new)
                    .filter(|path| path.is_dir())
                    .and_then(|path| {
                        let mut listed = local_list(path).ok()?;
                        for item in listed["items"].as_array_mut()? {
                            let Some((agent, name, hashes)) = comparison(item, &local_expected)
                            else {
                                continue;
                            };
                            item["matches_library"] =
                                json!(matches_local(path, agent, name, hashes));
                        }
                        Some(listed)
                    });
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
            Ok((host, project)) => {
                let target = RemoteTarget { host, project };
                let mut listed = target.list().await.ok();
                if let Some(items) = listed
                    .as_mut()
                    .and_then(|value| value["items"].as_array_mut())
                {
                    for item in items {
                        let Some((agent, name, hashes)) = comparison(item, &expected) else {
                            continue;
                        };
                        item["matches_library"] =
                            json!(target.matches_skill(agent, name, hashes).await);
                    }
                }
                listed
            }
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
        let by_agent = |provider: &str| -> std::collections::HashMap<&str, bool> {
            items
                .iter()
                .filter(|item| item["provider"] == provider)
                .filter_map(|item| {
                    Some((
                        item["skill"]["name"].as_str()?,
                        item["matches_library"] == true,
                    ))
                })
                .collect()
        };
        let claude = by_agent("claude");
        let codex = by_agent("codex");
        let cursor = by_agent("cursor");
        for group in &groups {
            let count = |names: &std::collections::HashMap<&str, bool>| {
                group
                    .skills
                    .iter()
                    .filter_map(|name| names.get(name.as_str()))
                    .fold((0, 0), |(matching, different), same| {
                        (
                            matching + usize::from(*same),
                            different + usize::from(!same),
                        )
                    })
            };
            let (claude, claude_different) = count(&claude);
            let (codex, codex_different) = count(&codex);
            let (cursor, cursor_different) = count(&cursor);
            if claude + claude_different + codex + codex_different + cursor + cursor_different > 0 {
                let all = group.skills.len();
                placements.entry(group.id.clone()).or_default().push(json!({
                    "id":workspace["id"],"name":workspace["name"],"path":workspace["path"],
                    "claude":claude,"codex":codex,"cursor":cursor,
                    "claude_different":claude_different,"codex_different":codex_different,"cursor_different":cursor_different,
                    "complete":claude == all || codex == all || cursor == all
                }));
            }
        }
    }
    Ok(
        json!({"placements":placements,"workspaces":workspaces,"checked":workspaces.len(),"unavailable":unavailable}),
    )
}

type LibraryFingerprints = BTreeMap<String, Option<BTreeMap<String, String>>>;

fn comparison<'a, 'b>(
    item: &'a Value,
    expected: &'b LibraryFingerprints,
) -> Option<(&'a str, &'a str, &'b BTreeMap<String, String>)> {
    let agent = item["agent"].as_str().filter(|agent| known_agent(agent))?;
    let name = item["skill"]["name"].as_str()?;
    let hashes = expected.get(name)?.as_ref()?;
    Some((agent, name, hashes))
}

fn matches_local(
    root: &Path,
    agent: &str,
    name: &str,
    expected: &BTreeMap<String, String>,
) -> bool {
    let Ok(skills) = directory(root, agent, false) else {
        return false;
    };
    let target = skills.join(name);
    plain(&target).unwrap_or(false)
        && snapshot::Snapshot::local(&target)
            .is_ok_and(|snapshot| snapshot.fingerprints() == expected)
}

#[cfg(test)]
mod inventory_tests {
    use super::*;

    #[test]
    fn group_source_is_optional_editable_and_preserved_when_omitted() -> Result<()> {
        let root = tempfile::tempdir()?;
        let receipt = save(root.path(), &json!({"name":"Manual"}), vec![])?;
        let record = || -> Result<Value> { Ok(list(root.path())?["items"][0].clone()) };
        let initial = record()?;
        assert!(initial["source"].is_null());

        let original =
            "npx skills add https://github.com/example/project/tree/main/skills --skill review";
        let edit = |name: &str, current: &Value| {
            json!({
                "group_id":receipt["id"],"group_revision":current["revision"],"name":name
            })
        };
        let mut update = edit("Manual", &initial);
        update["source"] = json!(original);
        save(root.path(), &update, vec![])?;
        let linked = record()?;
        assert_eq!(linked["source"], original);
        assert_ne!(linked["revision"], initial["revision"]);

        save(root.path(), &edit("Renamed", &linked), vec![])?;
        let renamed = record()?;
        assert_eq!(renamed["source"], original);
        let mut invalid = edit("Renamed", &renamed);
        invalid["source"] = json!("file:///private/token");
        assert!(save(root.path(), &invalid, vec![]).is_err());
        assert_eq!(record()?, renamed);

        let mut clear = edit("Renamed", &renamed);
        clear["source"] = json!("  ");
        save(root.path(), &clear, vec![])?;
        assert!(record()?["source"].is_null());
        Ok(())
    }

    #[test]
    fn group_apply_preserves_unmanaged_skills_and_installs_missing_provider() -> Result<()> {
        let workspace = tempfile::tempdir()?;
        let library = tempfile::tempdir()?;
        let root = workspace.path();
        let lib = library.path();
        let skill = root.join(".claude/skills/sample");
        fs::create_dir_all(&skill)?;
        fs::write(skill.join("SKILL.md"), "# Shared")?;
        share_local(root, lib, ".claude", "sample", &Value::Null)?;
        let group = save(lib, &json!({"name":"Demo"}), vec!["sample".into()])?;
        let request = json!({
            "group_id":group["id"], "group_revision":list(lib)?["items"][0]["revision"],
            "provider":"both", "compare_skipped":true
        });
        let runtime = tokio::runtime::Builder::new_current_thread().build()?;
        let run = || runtime.block_on(apply(root, lib, None, &request));
        let first = run()?;
        assert_eq!(first["ok"], true);
        assert_eq!(first["skipped"][0]["matches_library"], true);
        assert!(root.join(".agents/skills/sample/SKILL.md").is_file());
        fs::write(skill.join("SKILL.md"), "# Edited")?;
        let second = run()?;
        assert_eq!(second["items"], json!([]));
        assert_eq!(second["skipped"][0]["matches_library"], false);
        assert_eq!(fs::read_to_string(skill.join("SKILL.md"))?, "# Edited");
        assert!(!skill.join(META).exists());
        Ok(())
    }

    #[test]
    fn same_name_only_matches_if_every_file_has_the_library_content() -> Result<()> {
        let workspace = tempfile::tempdir()?;
        let skill = workspace.path().join(".claude/skills/sample");
        fs::create_dir_all(&skill)?;
        fs::write(skill.join("SKILL.md"), "# Shared instructions")?;
        fs::write(skill.join("reference.md"), "Shared reference")?;
        let expected = snapshot::Snapshot::local(&skill)?.fingerprints().clone();
        assert!(matches_local(
            workspace.path(),
            ".claude",
            "sample",
            &expected
        ));
        fs::write(skill.join("reference.md"), "Workspace reference")?;
        assert!(!matches_local(
            workspace.path(),
            ".claude",
            "sample",
            &expected
        ));
        assert_eq!(
            fs::read_to_string(skill.join("reference.md"))?,
            "Workspace reference"
        );
        Ok(())
    }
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

fn group_source(value: &Value) -> Result<Option<String>> {
    if value.is_null() {
        return Ok(None);
    }
    let input = value.as_str().ok_or("Enter a skill source.")?.trim();
    if input.is_empty() {
        return Ok(None);
    }
    source(input)?;
    Ok(Some(input.to_owned()))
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
    let source = match p.get("source") {
        Some(value) => group_source(value)?,
        None => old.and_then(|group| group.source.clone()),
    };
    if old.is_some_and(|group| {
        group.name == name
            && group.skills == skills
            && group.description == description
            && group.source == source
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
        source,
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
    let targets = install_targets(p["provider"].as_str(), true)?;
    let group = get(library, p)?;
    let installed = if p["missing_only"] != false {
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
    let mut skipped = Vec::new();
    for name in group.skills {
        let mut missing = Vec::new();
        for &(provider, agent) in &targets {
            let Some(existing) = installed
                .iter()
                .find(|item| item["provider"] == provider && item["skill"]["name"] == name)
            else {
                missing.push((provider, agent));
                continue;
            };
            let agent = existing["agent"]
                .as_str()
                .filter(|a| known_agent(a))
                .unwrap_or(agent);
            let mut entry =
                json!({"name":name,"provider":provider,"agent":agent,"reason":"already_installed"});
            if p["compare_skipped"] == true {
                if let Ok(hashes) = library::fingerprints(library, &name) {
                    entry["matches_library"] = json!(match remote {
                        Some(target) => target.matches_skill(agent, &name, &hashes).await,
                        None => matches_local(root, agent, &name, &hashes),
                    });
                }
            }
            skipped.push(entry);
        }
        if missing.is_empty() {
            continue;
        }
        let result = async {
            let preview = library::preview(library, &name)?;
            let (spec, files) = library::select(library, &name, &json!({
                "operation":"apply", "revision":preview["release"]["revision"], "name":name, "folder":""
            }))?;
            apply_skill(root, remote, &missing, None, spec, files, true).await
        }.await;
        items.push(match result {
            Ok(result) => json!({"name":name,"result":result}),
            Err(error) => json!({"name":name,"result":{"ok":false,"error":error.to_string()}}),
        });
    }
    Ok(
        json!({"ok":items.iter().all(|item| item["result"]["ok"] == true),"items":items,"skipped":skipped}),
    )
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
