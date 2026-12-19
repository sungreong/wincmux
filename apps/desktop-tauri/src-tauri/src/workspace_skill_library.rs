use super::*;

#[derive(Serialize, Deserialize)]
struct Entry {
    skill: Installed,
    files: BTreeMap<String, String>,
    description: String,
    instructions: Option<String>,
    origin: Option<String>,
    origin_release: Option<Release>,
}

fn name(value: &str) -> Result<&str> {
    if !token(value)
        || value.len() > 64
        || !value
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric())
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err("Enter a skill name using letters, digits, hyphens, or underscores.".into());
    }
    Ok(value)
}

fn entry(root: &Path, id: &str) -> Result<Entry> {
    let file = root.join(format!("{}.json", name(id)?));
    if !plain(root)?
        || !plain(&file)?
        || file.metadata()?.len() > (MAX_SKILL * 4 / 3 + 256 * 1024) as u64
    {
        return Err("This skill is unavailable in the WinCMux library.".into());
    }
    let entry: Entry = serde_json::from_slice(&fs::read(file)?)?;
    if entry.skill.name != id {
        return Err("Invalid WinCMux library record.".into());
    }
    Ok(entry)
}

fn save(root: &Path, mut entry: Entry, previous: Option<&str>) -> Result<()> {
    let _lock = WRITE.lock().map_err(|_| "Skill storage is unavailable.")?;
    let id = name(&entry.skill.name)?;
    if !plain(root)? {
        fs::create_dir_all(root)?;
    }
    let path = root.join(format!("{id}.json"));
    if plain(&path)? {
        let old = self::entry(root, id)?;
        if previous != Some(old.skill.release.revision.as_str()) {
            return Err("A skill with this name already exists in the library.".into());
        }
        let mut prior = old.skill;
        let revision = entry.skill.release.revision.clone();
        if let Some(release) = &entry.origin_release {
            if let Some(old_release) = old.origin_release {
                prior.release = old_release;
            }
            entry.skill.release.revision.clone_from(&release.revision);
        }
        entry.skill.record_update(prior)?;
        entry.skill.release.revision = revision;
    } else if previous.is_some() {
        return Err("This skill is unavailable in the WinCMux library.".into());
    }
    let stage = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(stage.as_file(), &entry)?;
    stage.persist(path)?;
    Ok(())
}

pub(super) fn remember(
    root: &Path,
    mut skill: Installed,
    files: BTreeMap<String, String>,
    decision: &Value,
) -> Result<Value> {
    let content_revision = digest(&serde_json::to_vec(&skill.files)?);
    let id = name(&skill.name)?.to_owned();
    let previous = decision["library_previous"].as_str();
    if let Ok(existing) = entry(root, &id) {
        if existing.skill.release.revision == content_revision {
            return Ok(json!({"shared":true}));
        }
        if previous.is_none() {
            let diff = skill.comparison(&existing.skill, &skill.release);
            return Ok(
                json!({"shared":false,"previous":existing.skill.release.revision,"incoming":content_revision,"changes":diff["changes"]}),
            );
        }
    }
    if previous.is_some() && decision["library_incoming"] != content_revision {
        return Err("The skill changed. Check the shared library comparison again.".into());
    }
    let external = source(&skill.source).is_ok();
    let origin = external.then(|| skill.source.clone());
    let origin_release = external.then(|| skill.release.clone());
    skill.release.revision = content_revision.clone();
    skill.history.clear();
    let record = Entry {
        skill,
        files,
        origin,
        origin_release,
        description: decision["workspace_origin"].as_str().unwrap_or("").into(),
        instructions: None,
    };
    if let Err(error) = save(root, record, previous) {
        return match entry(root, &id) {
            Ok(existing) => {
                Ok(json!({"shared":existing.skill.release.revision == content_revision}))
            }
            Err(_) => Err(error),
        };
    }
    Ok(json!({"shared":true}))
}

// Read the description from the stored document, including snapshots from older workspaces.
fn document_summary(entry: &Entry) -> Option<String> {
    if entry.instructions.is_some() {
        return Some(entry.description.clone());
    }
    let bytes = STANDARD.decode(entry.files.get("SKILL.md")?).ok()?;
    skill_description(&bytes)
}

pub(super) fn fingerprints(root: &Path, id: &str) -> Result<BTreeMap<String, String>> {
    Ok(entry(root, id)?.skill.files)
}

pub(super) fn skill_description(bytes: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(bytes)
        .ok()?
        .trim_start_matches('\u{feff}');
    let mut lines = text.lines();
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    let mut header = Vec::new();
    loop {
        let line = lines.next()?;
        if line.trim_end() == "---" {
            break;
        }
        header.push(line);
    }
    let index = header
        .iter()
        .position(|line| line.starts_with("description:"))?;
    let value = header[index].strip_prefix("description:")?.trim();
    let mut parts = Vec::new();
    if !value.starts_with(['|', '>']) && !value.is_empty() {
        parts.push(value);
    }
    for line in &header[index + 1..] {
        if !line.is_empty() && !line.starts_with(char::is_whitespace) {
            break;
        }
        if !line.trim().is_empty() {
            parts.push(line.trim());
        }
    }
    let joined = parts.join(" ");
    let unquoted = serde_json::from_str::<String>(&joined)
        .unwrap_or_else(|_| joined.trim_matches(['\'', '"']).to_owned());
    Some(unquoted.chars().take(1000).collect())
}

fn source_url(input: &str) -> Option<String> {
    let (parsed, _, _) = source(input).ok()?;
    let url = match parsed {
        Source::Github {
            repo,
            reference,
            folder,
        } => {
            let mut url = Url::parse("https://github.com/").ok()?;
            let mut segments = url.path_segments_mut().ok()?;
            segments.extend(repo.split('/'));
            if reference != "HEAD" || !folder.is_empty() {
                segments.push("tree").extend(reference.split('/'));
                if !folder.is_empty() {
                    segments.extend(folder.split('/'));
                }
            }
            drop(segments);
            url
        }
        Source::Npm { package, selector } => {
            let mut url = Url::parse("https://www.npmjs.com/package").ok()?;
            url.path_segments_mut().ok()?.extend(package.split('/'));
            if selector != "latest" {
                url.path_segments_mut().ok()?.push("v").push(&selector);
            }
            url
        }
    };
    Some(url.to_string())
}

pub(super) fn list(root: &Path) -> Result<Value> {
    let mut items = Vec::new();
    if plain(root)? {
        for file in fs::read_dir(root)?.flatten() {
            let path = file.path();
            let Some(id) = path.file_stem().and_then(|value| value.to_str()) else {
                continue;
            };
            if path.extension().and_then(|value| value.to_str()) != Some("json") {
                continue;
            }
            if let Ok(mut entry) = self::entry(root, id) {
                entry.skill.files.clear();
                let url = entry.origin.as_deref().and_then(source_url);
                items.push(json!({
                    "skill":entry.skill, "description":entry.description, "summary":document_summary(&entry),
                    "origin":entry.origin, "source_url":url, "upstream":entry.origin_release,
                    "editable":entry.instructions.is_some()
                }));
            }
        }
    }
    Ok(json!({"items":items}))
}

pub(super) fn read(root: &Path, id: &str) -> Result<Value> {
    let entry = entry(root, id)?;
    Ok(
        json!({"name":entry.skill.name,"description":entry.description,"instructions":entry.instructions,"revision":entry.skill.release.revision}),
    )
}

pub(super) fn document(root: &Path, id: &str) -> Result<Value> {
    let entry = entry(root, id)?;
    let content = entry
        .files
        .get("SKILL.md")
        .ok_or("SKILL.md is unavailable.")?;
    skill_document(STANDARD.decode(content)?)
}

pub(super) fn remove(root: &Path, p: &Value) -> Result<Value> {
    let _lock = WRITE.lock().map_err(|_| "Skill storage is unavailable.")?;
    let id = name(p["name"].as_str().unwrap_or(""))?;
    let old = entry(root, id)?;
    if p["previous"] != old.skill.release.revision {
        return Err("The skill changed. Reopen workspace skills.".into());
    }
    let path = move_to_removed(&root.join(REMOVED), &root.join(format!("{id}.json")))?;
    Ok(json!({"path":path}))
}

async fn upstream(
    root: &Path,
    p: &Value,
    auth: &GithubAuth,
) -> Result<(Entry, Installed, Option<Release>, Candidate)> {
    let mut record = entry(root, p["name"].as_str().unwrap_or(""))?;
    if p["previous"] != record.skill.release.revision {
        return Err("The skill changed. Reopen workspace skills.".into());
    }
    let origin = record
        .origin
        .as_deref()
        .ok_or("This skill has no external source.")?;
    let (release, candidates, archive) = fetch(origin, auth).await?;
    let selected = candidates
        .iter()
        .find(|item| item.folder == record.skill.folder && item.name == record.skill.name)
        .ok_or("This skill was not found in the new version.")?;
    let (mut skill, files) = pack(origin, release.clone(), selected, &archive)?;
    skill.release.revision = digest(&serde_json::to_vec(&skill.files)?);
    let old = std::mem::replace(&mut record.skill, skill);
    record.files = files;
    let prior = record.origin_release.replace(release);
    Ok((record, old, prior, selected.clone()))
}

pub(super) async fn check(root: &Path, p: &Value, auth: &GithubAuth) -> Result<Value> {
    let (record, old, prior, candidate) = upstream(root, p, auth).await?;
    let release = record
        .origin_release
        .as_ref()
        .ok_or("This skill has no external source.")?;
    let mut comparison = record.skill.comparison(&old, release);
    if prior.is_some_and(|prior| prior.revision != release.revision) {
        comparison["available"] = Value::Bool(true);
    }
    comparison["candidate"] = json!(candidate);
    Ok(comparison)
}

pub(super) async fn update(root: &Path, p: &Value, auth: &GithubAuth) -> Result<Value> {
    let (record, _, _, candidate) = upstream(root, p, auth).await?;
    require_size_approval(p, &[candidate])?;
    if p["revision"].as_str()
        != record
            .origin_release
            .as_ref()
            .map(|release| release.revision.as_str())
    {
        return Err("The source changed. Check the skill list again.".into());
    }
    save(root, record, p["previous"].as_str())?;
    Ok(json!({"ok":true}))
}

pub(super) fn preview(root: &Path, id: &str) -> Result<Value> {
    let entry = entry(root, id)?;
    Ok(
        json!({"release":entry.skill.release,"items":[{"name":id,"folder":"","description":entry.description}]}),
    )
}

pub(super) fn select(
    root: &Path,
    id: &str,
    p: &Value,
) -> Result<(Installed, BTreeMap<String, String>)> {
    let mut entry = entry(root, id)?;
    if (p["operation"] != "check" && p["revision"] != entry.skill.release.revision)
        || p["name"] != id
        || p["folder"] != ""
    {
        return Err("The source changed. Check the skill list again.".into());
    }
    // Library JSON is editable on disk. Recheck paths and hashes before deploying it.
    if entry.files.len() > MAX_SKILL_FILES
        || !entry.files.contains_key("SKILL.md")
        || entry.files.len() != entry.skill.files.len()
    {
        return Err("Invalid WinCMux library record.".into());
    }
    let mut total = 0;
    let mut seen = std::collections::HashSet::new();
    for (path, encoded) in &entry.files {
        if path.eq_ignore_ascii_case(META)
            || path.len() > 220
            || !path.split('/').all(segment)
            || !seen.insert(path.to_ascii_lowercase())
        {
            return Err("Invalid WinCMux library record.".into());
        }
        let text = STANDARD.decode(encoded)?;
        total += text.len();
        if total > MAX_SKILL || entry.skill.files.get(path) != Some(&digest(&text)) {
            return Err("Invalid WinCMux library record.".into());
        }
    }
    entry.skill.name = id.into();
    entry.skill.source = format!("wincmux:{id}");
    entry.skill.folder.clear();
    entry.skill.installed = chrono_stamp()?;
    entry.skill.first_installed = Some(entry.skill.installed.clone());
    entry.skill.history.clear();
    Ok((entry.skill, entry.files))
}

pub(super) async fn write(root: &Path, p: &Value, auth: &GithubAuth) -> Result<Value> {
    if p["operation"] == "library-copy" {
        let (skill, files, _) = selection(p, auth).await?;
        return remember(root, skill, files, p);
    }
    let mut entry = {
        let id = name(p["name"].as_str().unwrap_or(""))?;
        let description = p["description"].as_str().unwrap_or("").trim();
        let instructions = p["instructions"].as_str().unwrap_or("").trim();
        if description.is_empty()
            || description.len() > 1000
            || instructions.is_empty()
            || instructions.len() > 256 * 1024
        {
            return Err("Enter a short description and skill instructions.".into());
        }
        let text = format!(
            "---\nname: {}\ndescription: {}\n---\n\n{instructions}\n",
            serde_json::to_string(id)?,
            serde_json::to_string(description)?
        );
        let files = BTreeMap::from([("SKILL.md".into(), STANDARD.encode(text.as_bytes()))]);
        let hashes = BTreeMap::from([("SKILL.md".into(), digest(text.as_bytes()))]);
        Entry {
            skill: Installed {
                name: id.into(),
                source: format!("wincmux:{id}"),
                folder: String::new(),
                installed: chrono_stamp()?,
                first_installed: None,
                release: Release {
                    revision: String::new(),
                    published: None,
                },
                files: hashes,
                history: Vec::new(),
            },
            files,
            description: description.into(),
            instructions: Some(instructions.into()),
            origin: None,
            origin_release: None,
        }
    };
    entry.skill.release = Release {
        revision: digest(&serde_json::to_vec(&entry.skill.files)?),
        published: Some(chrono_stamp()?),
    };
    save(root, entry, p["previous"].as_str())?;
    Ok(json!({"ok":true}))
}

pub(super) async fn copy_all(root: &Path, p: &Value, auth: &GithubAuth) -> Result<Value> {
    let source = p["source"].as_str().ok_or("Enter a skill source.")?;
    let (release, candidates, archive) = fetch(source, auth).await?;
    if p["revision"] != release.revision {
        return Err("The source changed. Check the skill list again.".into());
    }
    require_size_approval(p, &candidates)?;
    let items: Vec<_> = candidates.iter().map(|candidate| {
        match pack(source, release.clone(), candidate, &archive)
            .and_then(|(spec, files)| remember(root, spec, files, &Value::Null))
        {
            Ok(receipt) if receipt["shared"] == true => json!({"name":candidate.name,"result":{"ok":true}}),
            Ok(_) => json!({"name":candidate.name,"result":{"ok":false,"error":"A different skill with this name already exists in the shared library."}}),
            Err(error) => json!({"name":candidate.name,"result":{"ok":false,"error":error.to_string()}}),
        }
    }).collect();
    Ok(json!({"items":items,"ok":items.iter().all(|item| item["result"]["ok"] == true)}))
}
