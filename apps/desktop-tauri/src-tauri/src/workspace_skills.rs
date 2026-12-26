use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256, Sha512};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{Manager, Url};

#[path = "workspace_skill_builtins.rs"]
mod builtins;
#[path = "workspace_skill_github.rs"]
mod github;
#[path = "workspace_skill_groups.rs"]
mod groups;
#[path = "workspace_skill_library.rs"]
mod library;
#[path = "workspace_skill_snapshot.rs"]
mod snapshot;
use github::GithubAuth;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const META: &str = ".wincmux-skill.json";
const REMOVED: &str = ".wincmux-removed-skills";
type Target = (&'static str, &'static str);
// Central descriptors: (wire provider id, project folder). The first entry of each provider is
// its install target; later entries (.codex) are read-only legacy locations.
const AGENTS: [Target; 4] = [
    ("claude", ".claude"),
    ("codex", ".agents"),
    ("codex", ".codex"),
    ("cursor", ".cursor"),
];

fn install_targets(selection: Option<&str>, allow_both: bool) -> Result<Vec<Target>> {
    let first = |provider: &str| AGENTS.iter().copied().find(|(id, _)| *id == provider);
    let ids: &[&str] = match selection {
        Some("claude") => &["claude"],
        Some("codex") => &["codex"],
        Some("cursor") => &["cursor"],
        Some("both") if allow_both => &["claude", "codex"],
        _ => return Err("Choose a supported agent.".into()),
    };
    Ok(ids.iter().filter_map(|id| first(id)).collect())
}

fn known_agent(agent: &str) -> bool {
    AGENTS.iter().any(|(_, folder)| *folder == agent)
}
const MAX_DOWNLOAD: usize = 24 * 1024 * 1024;
const MAX_SKILL: usize = 96 * 1024 * 1024;
const CONFIRM_SKILL: usize = 4 * 1024 * 1024;
const CONFIRM_FILE: usize = 512 * 1024;
const MAX_SKILL_FILES: usize = 128;
const MAX_SKILL_PATH_BYTES: usize = 8192;
const MAX_SKILL_DOCUMENT: usize = 512 * 1024;
const MISSING_SKILL_DOCUMENT: &str = "The installed SKILL.md could not be found.";
static WRITE: Mutex<()> = Mutex::new(());
static REMOTE_WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, PartialEq)]
enum Source {
    Github {
        repo: String,
        reference: String,
        folder: String,
    },
    Npm {
        package: String,
        selector: String,
    },
}

fn safe_component(value: &str) -> bool {
    let upper = value
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    !value.is_empty()
        && value.len() <= 120
        && value != "."
        && value != ".."
        && !value.ends_with('.')
        && !value.ends_with(' ')
        && !matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !(upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit())
}

fn segment(value: &str) -> bool {
    safe_component(value)
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._- @+".contains(c))
}

fn token(value: &str) -> bool {
    segment(value)
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-+".contains(&b))
}

fn source(input: &str) -> Result<(Source, Option<String>, Option<&'static str>)> {
    if input.len() > 1000 {
        return Err("Skill source is too long.".into());
    }
    let parts: Vec<_> = input.split_whitespace().collect();
    let command_error = "Enter a GitHub address, an npm package, or an npx skills add command.";
    let (address, mut options) = match parts.as_slice() {
        [address] => (*address, &[][..]),
        ["npx", "skills", "add", address, options @ ..] => (*address, options),
        _ => return Err(command_error.into()),
    };
    let mut filter = None;
    let mut agent = None;
    let mut skill_flag = false;
    let mut agents = [false; 3];
    while let Some((option, rest)) = options.split_first() {
        if matches!(*option, "-g" | "--global") {
            return Err("Global skill installation is available from the terminal. Remove -g to install in this workspace.".into());
        }
        let Some((value, tail)) = rest.split_first() else {
            return Err(command_error.into());
        };
        let value = value.trim_matches(['\'', '"']);
        match *option {
            "-s" | "--skill" if !skill_flag && (value == "*" || token(value)) => {
                skill_flag = true;
                filter = Some(value.to_owned());
            }
            "-a" | "--agent" if matches!(value, "claude-code" | "claude" | "codex" | "cursor") => {
                agents[match value {
                    "codex" => 1,
                    "cursor" => 2,
                    _ => 0,
                }] = true;
            }
            _ => return Err(command_error.into()),
        }
        options = tail;
    }
    if agents.contains(&true) {
        agent = Some(match agents {
            [true, false, false] => "claude",
            [false, true, false] => "codex",
            [true, true, false] => "both",
            [false, false, true] => "cursor",
            _ => {
                return Err("Cursor cannot be combined with other agents in one command. Install it separately with -a cursor.".into())
            }
        });
    }
    let address = address.trim_matches(['\'', '"']);
    let invalid = || "Unsupported skill source.";
    let github = |repo: &str, reference: &str, folder: &str| -> Result<Source> {
        let repo = repo.strip_suffix(".git").unwrap_or(repo);
        if repo.split('/').count() != 2
            || !repo.split('/').all(token)
            || !reference.split('/').all(token)
            || (!folder.is_empty() && !folder.split('/').all(segment))
        {
            return Err(invalid().into());
        }
        Ok(Source::Github {
            repo: repo.into(),
            reference: reference.into(),
            folder: folder.into(),
        })
    };
    let npm = |spec: &str| -> Result<Source> {
        let at = spec.rfind('@').filter(|index| *index > 0);
        let (name, selector) = at.map_or((spec, "latest"), |index| {
            (&spec[..index], &spec[index + 1..])
        });
        let good = if let Some(scope) = name.strip_prefix('@') {
            scope
                .split_once('/')
                .is_some_and(|(owner, name)| token(owner) && token(name))
        } else {
            token(name)
        };
        if !good || !token(selector) {
            return Err(invalid().into());
        }
        Ok(Source::Npm {
            package: name.into(),
            selector: selector.into(),
        })
    };
    let provider = if let Some(package) = address.strip_prefix("npm:") {
        npm(package)?
    } else if address.starts_with('@') {
        npm(address)?
    } else if address.contains("://") {
        let url = Url::parse(address)?;
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(invalid().into());
        }
        let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
        match (url.host_str(), parts.as_slice()) {
            (Some("github.com"), [owner, repo]) => github(&format!("{owner}/{repo}"), "HEAD", "")?,
            (Some("github.com"), [owner, repo, "tree", reference, tail @ ..]) => {
                github(&format!("{owner}/{repo}"), reference, &tail.join("/"))?
            }
            (Some("www.npmjs.com" | "npmjs.com"), ["package", tail @ ..]) => npm(&tail.join("/"))?,
            _ => return Err(invalid().into()),
        }
    } else if address.contains('/') {
        let (repo, reference) = address.split_once('@').unwrap_or((address, "HEAD"));
        github(repo, reference, "")?
    } else {
        npm(address)?
    };
    Ok((provider, filter, agent))
}

fn ensure_command_target(input: &str, requested: &Value) -> Result<()> {
    let (_, _, agent) = source(input)?;
    if agent.is_some_and(|agent| requested.as_str() != Some(agent)) {
        return Err("The selected agent does not match -a in the command. Edit the command or use its agent.".into());
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
struct Release {
    revision: String,
    published: Option<String>,
}
#[derive(Clone, Serialize)]
struct Candidate {
    name: String,
    folder: String,
    description: String,
    #[serde(flatten)]
    size: ImportSize,
}

#[derive(Clone, Default, Serialize)]
struct ImportSize {
    bytes: usize,
    largest_file: usize,
    requires_confirmation: bool,
    confirm_file: bool,
    confirm_skill: bool,
}

fn require_size_approval(p: &Value, items: &[Candidate]) -> Result<()> {
    if items.iter().any(|item| item.size.requires_confirmation)
        && p["approved_bytes"].as_u64()
            != Some(items.iter().map(|item| item.size.bytes as u64).sum())
    {
        return Err("Confirm the download size before importing large skills.".into());
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
struct Installed {
    source: String,
    folder: String,
    name: String,
    release: Release,
    installed: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    first_installed: Option<String>,
    files: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    history: Vec<Update>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Update {
    from: String,
    to: String,
    applied: String,
}

impl Installed {
    fn check_previous(&self, old: &Self, previous: Option<&str>) -> Result<()> {
        if previous != Some(old.release.revision.as_str())
            || old.source != self.source
            || old.folder != self.folder
            || old.name != self.name
        {
            return Err("A skill with this name already exists.".into());
        }
        Ok(())
    }

    fn record_update(&mut self, old: Installed) -> Result<()> {
        self.first_installed = old
            .first_installed
            .or_else(|| old.history.is_empty().then_some(old.installed));
        self.history = old.history;
        if old.release.revision != self.release.revision {
            self.history.insert(
                0,
                Update {
                    from: old.release.revision,
                    to: self.release.revision.clone(),
                    applied: chrono_stamp()?,
                },
            );
        }
        self.history.truncate(20);
        Ok(())
    }

    fn comparison(&self, old: &Self, release: &Release) -> Value {
        let mut changes = Vec::new();
        for (path, hash) in &self.files {
            match old.files.get(path) {
                None => changes.push(json!({"path":path,"kind":"added"})),
                Some(previous) if previous != hash => {
                    changes.push(json!({"path":path,"kind":"modified"}))
                }
                _ => (),
            }
        }
        for path in old.files.keys() {
            if !self.files.contains_key(path) {
                changes.push(json!({"path":path,"kind":"removed"}));
            }
        }
        json!({"available":self.release.revision != old.release.revision || !changes.is_empty(), "release":release,"changes":changes})
    }
}

async fn bytes(client: &reqwest::Client, url: Url, limit: usize) -> Result<Vec<u8>> {
    let response = client.get(url).send().await?.error_for_status()?;
    read_bytes(response, limit).await
}

async fn read_bytes(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|len| len > limit as u64)
    {
        return Err("Skill download is too large.".into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if data.len() + chunk.len() > limit {
            return Err("Skill download is too large.".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

type Files = BTreeMap<String, Vec<u8>>;

fn github_release(archive: &[u8]) -> Result<Release> {
    let missing = "GitHub did not return a verifiable commit.";
    let mut tar = tar::Archive::new(GzDecoder::new(archive));
    let mut header = tar.entries()?.raw(true).next().ok_or(missing)??;
    if !header.header().entry_type().is_pax_global_extensions() || header.size() > 64 * 1024 {
        return Err(missing.into());
    }
    let published = header
        .header()
        .mtime()
        .ok()
        .and_then(|value| i64::try_from(value).ok())
        .and_then(|value| time::OffsetDateTime::from_unix_timestamp(value).ok())
        .and_then(|value| {
            value
                .format(&time::format_description::well_known::Rfc3339)
                .ok()
        });
    for field in header.pax_extensions()?.ok_or(missing)? {
        let field = field?;
        if field.key_bytes() == b"comment" {
            let revision = field.value()?;
            if revision.len() == 40 && revision.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Ok(Release {
                    revision: revision.to_ascii_lowercase(),
                    published,
                });
            }
        }
    }
    Err(missing.into())
}

fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent("WinCMux-Workspace-Skills")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()?)
}

async fn fetch(input: &str, auth: &GithubAuth) -> Result<(Release, Vec<Candidate>, Files)> {
    let (source, filter, _) = source(input)?;
    let client = client()?;
    let (release, archive, folder) = match source {
        Source::Github {
            repo,
            reference,
            folder,
        } => {
            let archive = auth.archive(&client, &repo, &reference).await?;
            let release = github_release(&archive)?;
            (release, archive, folder)
        }
        Source::Npm { package, selector } => {
            let mut metadata = Url::parse("https://registry.npmjs.org/")?;
            metadata
                .path_segments_mut()
                .map_err(|_| "Invalid npm URL.")?
                .push(&package);
            let info: Value =
                serde_json::from_slice(&bytes(&client, metadata, MAX_DOWNLOAD).await?)?;
            let version = info["dist-tags"][&selector].as_str().unwrap_or(&selector);
            let dist = &info["versions"][version]["dist"];
            let url = Url::parse(
                dist["tarball"]
                    .as_str()
                    .ok_or("npm package version was not found.")?,
            )?;
            if url.scheme() != "https"
                || url.host_str() != Some("registry.npmjs.org")
                || url.port().is_some()
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err("Invalid npm archive address.".into());
            }
            let integrity = dist["integrity"]
                .as_str()
                .and_then(|value| value.strip_prefix("sha512-"))
                .ok_or("npm archive is missing SHA-512 integrity.")?;
            let archive = bytes(&client, url, MAX_DOWNLOAD).await?;
            if STANDARD.encode(Sha512::digest(&archive)) != integrity {
                return Err("npm archive integrity check failed.".into());
            }
            (
                Release {
                    revision: version.into(),
                    published: info["time"][version].as_str().map(str::to_owned),
                },
                archive,
                String::new(),
            )
        }
    };
    let (candidates, files) =
        tokio::task::spawn_blocking(move || scan(&archive, &folder, filter.as_deref())).await??;
    Ok((release, candidates, files))
}

fn scan(archive: &[u8], folder: &str, filter: Option<&str>) -> Result<(Vec<Candidate>, Files)> {
    let mut tar = tar::Archive::new(GzDecoder::new(archive).take(MAX_SKILL as u64 + 1));
    let mut files = Files::new();
    let mut seen = std::collections::HashSet::new();
    for (index, entry) in tar.entries()?.enumerate() {
        if index >= 12000 {
            return Err("Skill archive contains too many entries.".into());
        }
        let entry = entry?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry.path()?;
        let Some(path) = path.to_str() else { continue };
        let path = path.replace('\\', "/");
        let Some((root, name)) = path.split_once('/') else {
            continue;
        };
        if !segment(root)
            || !name.split('/').all(segment)
            || name.split('/').any(|part| {
                matches!(
                    part.to_ascii_lowercase().as_str(),
                    "node_modules" | ".git" | META
                )
            })
            || (!folder.is_empty()
                && !name
                    .strip_prefix(folder)
                    .is_some_and(|suffix| suffix.starts_with('/')))
        {
            continue;
        }
        if !seen.insert(name.to_ascii_lowercase()) {
            return Err("Skill archive has conflicting file paths.".into());
        }
        let mut content = Vec::new();
        let expected = entry.size();
        entry.take(MAX_SKILL as u64 + 1).read_to_end(&mut content)?;
        if content.len() as u64 != expected {
            return Err("Incomplete skill archive or expanded size exceeds 100.66 MB.".into());
        }
        files.insert(name.into(), content);
    }
    if tar.into_inner().limit() == 0 {
        return Err("Incomplete skill archive or expanded size exceeds 100.66 MB.".into());
    }
    let mut candidates = Vec::new();
    for (path, bytes) in &files {
        let directory = if path == "SKILL.md" {
            ""
        } else if let Some(value) = path.strip_suffix("/SKILL.md") {
            value
        } else {
            continue;
        };
        let Ok(content) = std::str::from_utf8(bytes) else {
            continue;
        };
        let fields = |key: &str| {
            content
                .lines()
                .skip(1)
                .take(100)
                .take_while(|line| *line != "---")
                .find_map(|line| {
                    line.strip_prefix(key)
                        .map(|value| value.trim().trim_matches(['\'', '"']))
                })
        };
        let name =
            fields("name:").unwrap_or_else(|| directory.rsplit('/').next().unwrap_or_default());
        if !token(name)
            || name.starts_with('.')
            || name.len() > 64
            || filter.is_some_and(|filter| filter != "*" && filter != name)
        {
            continue;
        }
        candidates.push(Candidate {
            name: name.into(),
            folder: directory.into(),
            size: ImportSize::default(),
            description: fields("description:")
                .unwrap_or_default()
                .chars()
                .take(240)
                .collect(),
        });
    }
    if folder.is_empty()
        && filter == Some("*")
        && candidates
            .iter()
            .any(|item| item.folder.starts_with("skills/"))
    {
        candidates.retain(|item| item.folder == "skills" || item.folder.starts_with("skills/"));
    }
    if candidates.is_empty() {
        return Err("No matching SKILL.md files found.".into());
    }
    for item in &mut candidates {
        let mut size = ImportSize::default();
        for (_, bytes) in selected_files(item, &files) {
            size.bytes += bytes.len();
            size.largest_file = size.largest_file.max(bytes.len());
        }
        size.confirm_skill = size.bytes > CONFIRM_SKILL;
        size.confirm_file = size.largest_file > CONFIRM_FILE;
        size.requires_confirmation = size.confirm_skill || size.confirm_file;
        item.size = size;
    }
    Ok((candidates, files))
}

fn digest(content: &[u8]) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(content) {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

async fn selection(
    p: &Value,
    auth: &GithubAuth,
) -> Result<(Installed, BTreeMap<String, String>, Candidate)> {
    let source = p["source"].as_str().ok_or("Enter a skill source.")?;
    let (release, candidates, archive) = fetch(source, auth).await?;
    let selected = candidates
        .iter()
        .find(|item| p["folder"] == item.folder && p["name"] == item.name)
        .ok_or(if p["operation"] == "check" {
            "This skill was not found in the new version."
        } else {
            "Choose a listed skill."
        })?;
    if p["operation"] != "check" && p["revision"] != release.revision {
        return Err("The source changed. Check the skill list again.".into());
    }
    if p["operation"] != "check" {
        require_size_approval(p, std::slice::from_ref(selected))?;
    }
    let (spec, files) = pack(source, release, selected, &archive)?;
    Ok((spec, files, selected.clone()))
}

fn selected_files<'a>(selected: &Candidate, archive: &'a Files) -> Vec<(&'a str, &'a [u8])> {
    let prefix = if selected.folder.is_empty() {
        String::new()
    } else {
        format!("{}/", selected.folder)
    };
    let mut entries = Vec::new();
    let nested: Vec<_> = archive
        .keys()
        .filter_map(|entry| entry.strip_suffix("/SKILL.md"))
        .filter(|dir| *dir != selected.folder && dir.starts_with(&prefix))
        .collect();
    for (path, content) in archive.range(prefix.clone()..) {
        let Some(relative) = path.strip_prefix(&prefix) else {
            break;
        };
        if nested.iter().any(|dir| {
            path.strip_prefix(dir)
                .is_some_and(|suffix| suffix.starts_with('/'))
        }) {
            continue;
        }
        if selected.folder.is_empty()
            && relative != "SKILL.md"
            && !relative
                .split_once('/')
                .is_some_and(|(dir, _)| matches!(dir, "scripts" | "references" | "assets"))
        {
            continue;
        }
        entries.push((relative, content.as_slice()));
    }
    entries
}

fn pack(
    source: &str,
    release: Release,
    selected: &Candidate,
    archive: &Files,
) -> Result<(Installed, BTreeMap<String, String>)> {
    let mut files = BTreeMap::new();
    let mut encoded = BTreeMap::new();
    let mut size = 0;
    let mut path_size = 0;
    for (relative, content) in selected_files(selected, archive) {
        size += content.len();
        path_size += relative.len();
        if size > MAX_SKILL {
            return Err("The skill exceeds the 100.66 MB safety limit.".into());
        }
        if files.len() >= MAX_SKILL_FILES
            || relative.len() > 220
            || path_size > MAX_SKILL_PATH_BYTES
        {
            return Err("The selected skill contains too many files or is too large.".into());
        }
        files.insert(relative.to_string(), digest(content));
        encoded.insert(relative.to_string(), STANDARD.encode(content));
    }
    let installed = chrono_stamp()?;
    Ok((
        Installed {
            source: source.into(),
            folder: selected.folder.clone(),
            name: selected.name.clone(),
            release,
            first_installed: Some(installed.clone()),
            installed,
            files,
            history: Vec::new(),
        },
        encoded,
    ))
}

fn chrono_stamp() -> Result<String> {
    Ok(time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339)?)
}

fn plain(path: &Path) -> Result<bool> {
    let meta = match path.symlink_metadata() {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("Skill paths cannot use filesystem links.".into());
        }
    }
    if meta.is_symlink() {
        return Err("Skill paths cannot use filesystem links.".into());
    }
    Ok(true)
}

fn directory(root: &Path, agent: &str, create: bool) -> Result<PathBuf> {
    let base = root.join(agent);
    let target = base.join("skills");
    for path in [&base, &target] {
        if plain(path)? {
            if !path.is_dir() {
                return Err("Skill directory is not a folder.".into());
            }
        } else if create {
            fs::create_dir(path)?;
        }
    }
    Ok(target)
}

fn manifest(directory: &Path) -> Result<Installed> {
    let file = directory.join(META);
    if !plain(&file)? || file.metadata()?.len() > 40 * 1024 {
        return Err("The installed skill has no valid source record.".into());
    }
    Ok(serde_json::from_slice(&fs::read(file)?)?)
}

fn installed_manifest(skills: &Path, name: &str) -> Result<Installed> {
    let target = skills.join(name);
    if !plain(&target)? || !target.is_dir() {
        return Err("The installed skill no longer exists.".into());
    }
    manifest(&target)
}

fn fingerprints(root: &Path, folder: &Path, result: &mut BTreeMap<String, String>) -> Result<()> {
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        plain(&path)?;
        if path.is_dir() {
            fingerprints(root, &path, result)?;
        } else if path != root.join(META) {
            if !path.is_file()
                || path.metadata()?.len() > MAX_SKILL as u64
                || result.len() >= MAX_SKILL_FILES
            {
                return Err("The skill has local changes.".into());
            }
            let rel = path
                .strip_prefix(root)?
                .to_string_lossy()
                .replace('\\', "/");
            result.insert(rel, digest(&fs::read(path)?));
        }
    }
    Ok(())
}

fn install_local(
    root: &Path,
    agent: &str,
    previous: Option<&str>,
    spec: &Installed,
    encoded: &BTreeMap<String, String>,
) -> Result<()> {
    let _lock = WRITE.lock().map_err(|_| "Skill storage is unavailable.")?;
    let skills = directory(root, agent, true)?;
    let target = skills.join(&spec.name);
    let exists = plain(&target)?;
    let mut spec = spec.clone();
    if exists {
        let old = installed_manifest(&skills, &spec.name)?;
        spec.check_previous(&old, previous)?;
        let mut actual = BTreeMap::new();
        fingerprints(&target, &target, &mut actual)?;
        if old.files != actual {
            return Err("The skill has local changes.".into());
        }
        spec.record_update(old)?;
    } else if previous.is_some() {
        return Err("The installed skill no longer exists.".into());
    }
    let stage = tempfile::tempdir_in(&skills)?;
    let next = stage.path().join("next");
    let backup = stage.path().join("previous");
    fs::create_dir(&next)?;
    fs::write(next.join(META), serde_json::to_vec(&spec)?)?;
    for (path, data) in encoded {
        let path = next.join(path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(path, STANDARD.decode(data)?)?;
    }
    if exists {
        fs::rename(&target, &backup)?;
    }
    if let Err(error) = fs::rename(&next, &target) {
        if exists && fs::rename(&backup, &target).is_err() {
            let _ = stage.keep();
        }
        return Err(error.into());
    }
    Ok(())
}

fn local_list(root: &Path) -> Result<Value> {
    local_list_with_descriptions(root, false)
}

const SKILL_DESCRIPTION_BYTES: u64 = 8192;

fn local_list_with_descriptions(root: &Path, descriptions: bool) -> Result<Value> {
    let mut items = Vec::new();
    for (provider, agent) in AGENTS {
        let folder = directory(root, agent, false)?;
        if !folder.is_dir() {
            continue;
        }
        for entry in fs::read_dir(folder)?.take(500).flatten() {
            if !entry.file_type()?.is_dir() || !plain(&entry.path()).unwrap_or(false) {
                continue;
            }
            let marker = entry.path().join("SKILL.md");
            if !plain(&marker).unwrap_or(false) || !marker.is_file() {
                continue;
            }
            let mut item = if let Ok(mut spec) = manifest(&entry.path()) {
                if entry.file_name().to_str() != Some(spec.name.as_str()) {
                    continue;
                }
                spec.files.clear();
                json!({"provider":provider,"agent":agent,"skill":spec})
            } else {
                let metadata = marker.metadata().ok();
                let created = metadata.as_ref().and_then(|meta| meta.created().ok());
                let modified = metadata.as_ref().and_then(|meta| meta.modified().ok());
                let seconds = |stamp: Option<std::time::SystemTime>| {
                    i64::try_from(stamp?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs()).ok()
                };
                unmanaged_skill(
                    provider,
                    agent,
                    &entry.file_name().to_string_lossy(),
                    seconds(created),
                    seconds(modified),
                )
            };
            if descriptions {
                let mut bytes = Vec::new();
                if fs::File::open(&marker)
                    .and_then(|file| file.take(SKILL_DESCRIPTION_BYTES).read_to_end(&mut bytes))
                    .is_ok()
                {
                    item["summary"] = json!(library::skill_description(&bytes));
                }
            }
            items.push(item);
        }
    }
    Ok(json!({"items":items}))
}

fn unmanaged_skill(
    provider: &str,
    agent: &str,
    name: &str,
    created: Option<i64>,
    modified: Option<i64>,
) -> Value {
    let date = |stamp: Option<i64>| {
        time::OffsetDateTime::from_unix_timestamp(stamp.filter(|value| *value > 0)?)
            .ok()?
            .format(&time::format_description::well_known::Rfc3339)
            .ok()
    };
    json!({"provider":provider,"agent":agent,"skill":{
        "name":name, "file_created":date(created), "file_modified":date(modified)
    }})
}

fn skill_document(bytes: Vec<u8>) -> Result<Value> {
    if bytes.len() > MAX_SKILL_DOCUMENT {
        return Err("SKILL.md exceeds the 0.52 MB preview limit.".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "SKILL.md is not valid UTF-8.")?;
    Ok(json!({"text":text}))
}

fn read_local_document(root: &Path, agent: &str, name: &str) -> Result<Value> {
    let _lock = WRITE.lock().map_err(|_| "Skill storage is unavailable.")?;
    let target = directory(root, agent, false)?.join(name);
    let marker = target.join("SKILL.md");
    if !plain(&target)? || !plain(&marker)? || !marker.is_file() {
        return Err(MISSING_SKILL_DOCUMENT.into());
    }
    let mut bytes = Vec::new();
    fs::File::open(marker)?
        .take((MAX_SKILL_DOCUMENT + 1) as u64)
        .read_to_end(&mut bytes)?;
    skill_document(bytes)
}

fn share_local(
    root: &Path,
    library: &Path,
    agent: &str,
    name: &str,
    decision: &Value,
) -> Result<Value> {
    let (snapshot, stored) = {
        let _lock = WRITE.lock().map_err(|_| "Skill storage is unavailable.")?;
        let skills = directory(root, agent, false)?;
        let target = skills.join(name);
        if !plain(&target)? || !target.is_dir() {
            return Err(MISSING_SKILL_DOCUMENT.into());
        }
        let stored = installed_manifest(&skills, name).ok();
        ensure_share_revision(stored.as_ref(), name, decision)?;
        (snapshot::Snapshot::local(&target)?, stored)
    };
    snapshot.save(library, name, stored, &root.to_string_lossy(), decision)
}

fn ensure_share_revision(stored: Option<&Installed>, name: &str, decision: &Value) -> Result<()> {
    if stored.is_some_and(|spec| spec.name != name)
        || stored.map(|spec| spec.release.revision.as_str()) != decision["revision"].as_str()
    {
        return Err("The skill changed. Reopen workspace skills.".into());
    }
    Ok(())
}
fn move_to_removed(bin: &Path, target: &Path) -> Result<PathBuf> {
    if !plain(bin)? {
        fs::create_dir(bin)?;
    }
    let slot = tempfile::Builder::new()
        .prefix("removed-")
        .tempdir_in(bin)?;
    let destination = slot
        .path()
        .join(target.file_name().ok_or("Invalid skill name.")?);
    fs::rename(target, &destination)?;
    let _ = slot.keep();
    Ok(destination)
}

fn remove_local(root: &Path, agent: &str, name: &str, previous: Option<&str>) -> Result<Value> {
    let _lock = WRITE.lock().map_err(|_| "Skill storage is unavailable.")?;
    let target = directory(root, agent, false)?.join(name);
    let marker = target.join("SKILL.md");
    if !plain(&target)? || !plain(&marker)? || !marker.is_file() {
        return Err("The installed skill no longer exists.".into());
    }
    let revision = manifest(&target).ok().map(|spec| spec.release.revision);
    if revision.as_deref() != previous {
        return Err("The skill changed. Reopen workspace skills.".into());
    }
    let path = move_to_removed(&root.join(agent).join(REMOVED), &target)?;
    Ok(json!({"path":path.strip_prefix(root)?}))
}

struct RemoteTarget {
    host: crate::ssh_terminal::WorkspaceHost,
    project: crate::ssh_config::Project,
}

impl RemoteTarget {
    async fn run(&self, script: &str) -> Result<Vec<u8>> {
        Ok(self
            .host
            .exec(
                &self.project.path,
                self.project.container.as_deref(),
                script,
                1024 * 1024,
            )
            .await?)
    }

    async fn matches_skill(
        &self,
        agent: &str,
        name: &str,
        hashes: &BTreeMap<String, String>,
    ) -> bool {
        use crate::ssh_terminal::quote;
        let mut expected = String::new();
        for (path, hash) in hashes {
            if path.eq_ignore_ascii_case(META)
                || !path.split('/').all(segment)
                || hash.len() != 64
                || !hash.bytes().all(|byte| byte.is_ascii_hexdigit())
            {
                return false;
            }
            expected.push_str(&format!("{hash}  {path}\n"));
        }
        if expected.is_empty() {
            return false;
        }
        let script = format!(
            r#"test ! -L {agent} && test ! -L {skills} && test ! -L {target} &&
            cd {target} &&
            test -z "$(find . ! -type d ! -type f -print -quit)" &&
            test "$(find . -type f ! -path './{META}' | wc -l)" -eq {count} &&
            printf '%s' {expected} | sha256sum -c - >/dev/null 2>&1 &&
            printf 'match'"#,
            agent = quote(agent),
            skills = quote(&format!("{agent}/skills")),
            target = quote(&format!("{agent}/skills/{name}")),
            count = hashes.len(),
            expected = quote(&expected),
        );
        self.run(&script)
            .await
            .is_ok_and(|output| output == b"match")
    }

    async fn manifest(&self, agent: &str, name: &str) -> Result<(Installed, Vec<u8>)> {
        use crate::ssh_terminal::quote;
        let skills = format!("{agent}/skills");
        let target = format!("{skills}/{name}");
        let record = format!("{target}/{META}");
        let raw = self.run(&format!(
            "test ! -L {} && test ! -L {} && test ! -L {} && test ! -L {} && test -f {} && head -c 40961 {}",
            quote(agent),
            quote(&skills),
            quote(&target),
            quote(&record),
            quote(&record),
            quote(&record)
        )).await?;
        if raw.len() > 40 * 1024 {
            return Err("The installed skill has no valid source record.".into());
        }
        Ok((serde_json::from_slice(&raw)?, raw))
    }

    async fn read_document(&self, agent: &str, name: &str) -> Result<Value> {
        use crate::ssh_terminal::quote;
        let _lock = REMOTE_WRITE.lock().await;
        let skills = format!("{agent}/skills");
        let target = format!("{skills}/{name}");
        let marker = format!("{target}/SKILL.md");
        let raw = self.run(&format!(
            "if [ -L {agent} ] || [ -L {skills} ] || [ -L {target} ] || [ -L {marker} ] || [ ! -f {marker} ]; then printf 'missing'; else printf 'doc\\n'; head -c {limit} {marker}; fi",
            agent = quote(agent),
            skills = quote(&skills),
            target = quote(&target),
            marker = quote(&marker),
            limit = MAX_SKILL_DOCUMENT + 1,
        )).await?;
        let mut bytes = raw;
        if !bytes.starts_with(b"doc\n") {
            return Err(MISSING_SKILL_DOCUMENT.into());
        }
        bytes.drain(..4);
        skill_document(bytes)
    }

    async fn share(
        &self,
        library: &Path,
        agent: &str,
        name: &str,
        decision: &Value,
    ) -> Result<Value> {
        use crate::ssh_terminal::quote;
        let _lock = REMOTE_WRITE.lock().await;
        let stored = self.manifest(agent, name).await.ok().map(|record| record.0);
        ensure_share_revision(stored.as_ref(), name, decision)?;
        let script = format!(
            "set -eu; test ! -L {agent}; test ! -L {skills}; test ! -L {target}; test -d {target}; tar -cf - -C {target} .",
            agent = quote(agent),
            skills = quote(&format!("{agent}/skills")),
            target = quote(&format!("{agent}/skills/{name}")),
        );
        let data = self
            .host
            .exec(
                &self.project.path,
                self.project.container.as_deref(),
                &script,
                MAX_SKILL + 1024 * 1024,
            )
            .await?;
        snapshot::Snapshot::from_tar(&data)?.save(
            library,
            name,
            stored,
            &self.project.path,
            decision,
        )
    }
    async fn list(&self) -> Result<Value> {
        self.list_with_descriptions(false).await
    }

    async fn list_with_descriptions(&self, descriptions: bool) -> Result<Value> {
        let describe = if descriptions { "1" } else { "0" };
        let script = r#"
        for agent in .claude .agents .codex .cursor; do
          skills="$agent/skills"
          [ ! -L "$agent" ] && [ ! -L "$skills" ] || exit 1
          for dir in "$skills"/*; do
            [ -d "$dir" ] && [ ! -L "$dir" ] && [ ! -L "$dir/SKILL.md" ] && [ -f "$dir/SKILL.md" ] || continue
            name=$(printf '%s' "${dir##*/}" | base64 | tr -d '\r\n')
            meta=
            if [ -f "$dir/.wincmux-skill.json" ] && [ ! -L "$dir/.wincmux-skill.json" ]; then
              meta=$(head -c 40960 "$dir/.wincmux-skill.json" | base64 | tr -d '\r\n')
            fi
            dates=
            if [ -z "$meta" ]; then
              dates=$(stat -c '%W %Y' "$dir/SKILL.md" 2>/dev/null) || dates=
            fi
            summary=
            if [ "$describe" = 1 ]; then
              summary=$(head -c 8192 "$dir/SKILL.md" | base64 | tr -d '\r\n')
            fi
            printf '%s %s %s %s %s\n' "$agent" "$name" "$meta" "$summary" "$dates"
          done
        done
        "#;
        let script = format!("describe={describe}\n{script}");
        let output = if descriptions {
            self.host
                .exec(
                    &self.project.path,
                    self.project.container.as_deref(),
                    &script,
                    16 * 1024 * 1024,
                )
                .await?
        } else {
            self.run(&script).await?
        };
        let mut items = Vec::new();
        for line in std::str::from_utf8(&output)?.lines() {
            let columns: Vec<_> = line.splitn(5, ' ').collect();
            let [agent, name, record, summary, dates] = columns.as_slice() else {
                continue;
            };
            let Some((provider, _)) = AGENTS.iter().find(|(_, folder)| folder == agent) else {
                continue;
            };
            let name = String::from_utf8(STANDARD.decode(name)?)?;
            let mut spec = STANDARD
                .decode(record)
                .ok()
                .and_then(|raw| serde_json::from_slice::<Installed>(&raw).ok());
            let mut item = if let Some(spec) = spec.as_mut().filter(|spec| spec.name == name) {
                spec.files.clear();
                json!({"provider":provider,"agent":agent,"skill":spec})
            } else {
                let (created, modified) = dates.split_once(' ').unwrap_or_default();
                unmanaged_skill(
                    provider,
                    agent,
                    &name,
                    created.parse().ok(),
                    modified.parse().ok(),
                )
            };
            if descriptions {
                item["summary"] = json!(STANDARD
                    .decode(summary)
                    .ok()
                    .and_then(|bytes| library::skill_description(&bytes)));
            }
            items.push(item);
        }
        Ok(json!({"items":items}))
    }

    async fn remove(&self, agent: &str, name: &str, previous: Option<&str>) -> Result<Value> {
        use crate::ssh_terminal::quote;
        let _lock = REMOTE_WRITE.lock().await;
        let target = quote(&format!("{agent}/skills/{name}"));
        let prelude = format!(
            r#"
            set -eu
            agent={agent}; skills="$agent/skills"; target={target}; record="$target/{META}"
            test ! -L "$agent" && test ! -L "$skills" && test ! -L "$target"
            test -d "$target" && test ! -L "$target/SKILL.md" && test -f "$target/SKILL.md" ||
              {{ echo 'The installed skill no longer exists.' >&2; exit 1; }}
            test ! -L "$record"
            "#,
            agent = quote(agent),
        );
        let raw = self
            .run(&format!(
                "{prelude}\nif [ -f \"$record\" ]; then head -c 40961 \"$record\"; fi"
            ))
            .await?;
        let revision = serde_json::from_slice::<Installed>(&raw)
            .ok()
            .map(|spec| spec.release.revision);
        if revision.as_deref() != previous {
            return Err("The skill changed. Reopen workspace skills.".into());
        }
        let verify_record = if raw.is_empty() {
            r#"test ! -e "$record" || { test -f "$record" && test ! -s "$record"; }"#.to_string()
        } else {
            format!(
                "test -f \"$record\" && test \"$(head -c 40961 \"$record\" | sha256sum | cut -d ' ' -f 1)\" = {}",
                quote(&digest(&raw))
            )
        };
        let output = self
            .run(&format!(
                r#"{prelude}
            {verify_record} || {{ echo 'The skill changed. Reopen workspace skills.' >&2; exit 1; }}
            bin="$agent/{REMOVED}"
            test ! -L "$bin"
            mkdir -p "$bin"
            slot=$(mktemp -d "$bin/removed-XXXXXXXX")
            destination="$slot/${{target##*/}}"
            if ! mv "$target" "$destination"; then rmdir "$slot"; exit 1; fi
            printf '%s' "$destination"
            "#
            ))
            .await?;
        Ok(json!({"path":String::from_utf8(output)?}))
    }

    async fn install(
        &self,
        agent: &str,
        previous: Option<&str>,
        spec: &Installed,
        files: &BTreeMap<String, String>,
    ) -> Result<Value> {
        use crate::ssh_terminal::quote;
        let _lock = REMOTE_WRITE.lock().await;
        let target = format!("{agent}/skills/{}", spec.name);
        let mut spec = spec.clone();
        let verify = if let Some(previous) = previous {
            let (old, raw) = self.manifest(agent, &spec.name).await?;
            spec.check_previous(&old, Some(previous))?;
            let mut expected = format!("{}  {META}\n", digest(&raw));
            for (path, hash) in &old.files {
                if !path.split('/').all(segment)
                    || hash.len() != 64
                    || !hash.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("The installed skill has no valid source record.".into());
                }
                expected.push_str(&format!("{hash}  {path}\n"));
            }
            let count = old.files.len() + 1;
            spec.record_update(old)?;
            format!("test -d \"$target\" && (cd \"$target\" && test -z \"$(find . ! -type d ! -type f -print -quit)\" && test \"$(find . -type f | wc -l)\" -eq {count} && printf '%s' {} | sha256sum -c - >/dev/null) || {{ echo 'The skill has local changes.' >&2; exit 1; }}",
                quote(&expected))
        } else {
            "test ! -e \"$target\" || { echo 'A skill with this name already exists.' >&2; exit 1; }".to_string()
        };
        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::default(),
        ));
        let record = serde_json::to_vec(&spec)?;
        for entry in files
            .iter()
            .map(|(path, data)| {
                Ok::<_, base64::DecodeError>((path.as_str(), STANDARD.decode(data)?))
            })
            .chain(std::iter::once(Ok((META, record))))
        {
            let (path, content) = entry?;
            let mut header = tar::Header::new_gnu();
            header.set_size(content.len() as u64);
            header.set_mode(0o644);
            tar.append_data(&mut header, path, content.as_slice())?;
        }
        let data = STANDARD.encode(tar.into_inner()?.finish()?);
        let dir = String::from_utf8(self.run("mktemp -d").await?)?
            .trim()
            .to_string();
        if !dir.starts_with('/') || dir.len() > 1024 || dir.contains(['\n', '\r']) {
            return Err("Remote skill staging failed.".into());
        }
        let path = quote(&format!("{dir}/data"));
        let result: Result<Value> = async {
            for chunk in data.as_bytes().chunks(15000) {
                self.run(&format!(
                    "printf '%s' {} >> {path}",
                    quote(std::str::from_utf8(chunk)?)
                ))
                .await?;
            }
            let script = format!(
                r#"
                set -eu
                agent={agent}; skills="$agent/skills"; target={target}
                test ! -L "$agent" && test ! -L "$skills" && test ! -L "$target"
                {verify}
                mkdir -p "$skills"
                stage=$(mktemp -d "$skills/.wincmux-stage-XXXXXXXX")
                mkdir "$stage/next"
                if ! base64 -d {path} | tar -xz -C "$stage/next"; then
                  rm -rf "$stage"; exit 1
                fi
                if [ -d "$target" ]; then mv "$target" "$stage/previous"; fi
                if ! mv "$stage/next" "$target"; then
                  if [ -d "$stage/previous" ]; then mv "$stage/previous" "$target" || exit 1; fi
                  rm -rf "$stage"; exit 1
                fi
                rm -rf "$stage"
            "#,
                agent = quote(agent),
                target = quote(&target)
            );
            self.run(&script).await?;
            Ok(json!({"ok":true}))
        }
        .await;
        let _ = self
            .run(&format!("rm -f {path}; rmdir {}", quote(&dir)))
            .await;
        result
    }
}

async fn apply_skill(
    root: &Path,
    remote: Option<&RemoteTarget>,
    targets: &[(&str, &str)],
    previous: Option<&str>,
    spec: Installed,
    files: BTreeMap<String, String>,
    allow_current: bool,
) -> Result<Value> {
    let mut results = Vec::new();
    for &(provider, agent) in targets {
        let result = async {
            if allow_current {
                let existing = match remote {
                    Some(remote) => remote
                        .manifest(agent, &spec.name)
                        .await
                        .ok()
                        .map(|(record, _)| record),
                    None => directory(root, agent, false)
                        .and_then(|skills| installed_manifest(&skills, &spec.name))
                        .ok(),
                };
                if existing.is_some_and(|record| {
                    spec.check_previous(&record, Some(&spec.release.revision))
                        .is_ok()
                }) {
                    return Ok(false);
                }
            }
            match remote {
                Some(remote) => {
                    remote.install(agent, previous, &spec, &files).await?;
                }
                None => {
                    let (root, agent, previous, spec, files) = (
                        root.to_owned(),
                        agent.to_owned(),
                        previous.map(str::to_owned),
                        spec.clone(),
                        files.clone(),
                    );
                    tokio::task::spawn_blocking(move || {
                        install_local(&root, &agent, previous.as_deref(), &spec, &files)
                    })
                    .await??;
                }
            }
            Ok::<_, Box<dyn std::error::Error + Send + Sync>>(true)
        }
        .await;
        if targets.len() == 1 {
            let changed = result?;
            return Ok(json!({"ok":true,"changed":changed}));
        }
        results.push(match result {
            Ok(changed) => json!({"provider":provider,"ok":true,"changed":changed}),
            Err(error) => json!({"provider":provider,"ok":false,"error":error.to_string()}),
        });
    }
    Ok(json!({"ok":results.iter().all(|target| target["ok"] == true),"targets":results}))
}

fn remember_import(
    result: &mut Value,
    library: &Path,
    spec: Installed,
    files: BTreeMap<String, String>,
) {
    let applied = result["ok"] == true
        || result["targets"]
            .as_array()
            .is_some_and(|items| items.iter().any(|target| target["ok"] == true));
    if applied {
        result["sharing"] = library::remember(library, spec, files, &Value::Null)
            .unwrap_or_else(|error| json!({"shared":false,"error":error.to_string()}));
    }
}

async fn action(
    root: PathBuf,
    library_root: PathBuf,
    remote: Option<RemoteTarget>,
    mut p: Value,
) -> Result<Value> {
    let auth = GithubAuth::new(&library_root);
    let library_id = p["source"]
        .as_str()
        .and_then(|source| source.strip_prefix("wincmux:"));
    match p["operation"].as_str() {
        Some("github-auth-status") => auth.status(),
        Some("github-auth-token" | "github-auth-cli") => auth.connect(&mut p).await,
        Some("github-auth-remove") => auth.remove(),
        Some("library-list") => library::list(&library_root),
        Some("group-list") => groups::list(&library_root),
        Some("group-save") => {
            let skills: Vec<String> = serde_json::from_value(p["skills"].clone())?;
            groups::save(&library_root, &p, skills)
        }
        Some("group-remove") => groups::remove(&library_root, &p),
        Some("group-import") => groups::import(&library_root, &p, &auth).await,
        Some("group-apply") => groups::apply(&root, &library_root, remote.as_ref(), &p).await,
        Some("library-read") => library::read(&library_root, p["name"].as_str().unwrap_or("")),
        Some("library-document") => {
            library::document(&library_root, p["name"].as_str().unwrap_or(""))
        }
        Some("library-save" | "library-copy") => library::write(&library_root, &p, &auth).await,
        Some("library-copy-all") => library::copy_all(&library_root, &p, &auth).await,
        Some("library-check") => library::check(&library_root, &p, &auth).await,
        Some("library-update") => library::update(&library_root, &p, &auth).await,
        Some("library-remove") => library::remove(&library_root, &p),
        Some("preview") => {
            if let Some(id) = library_id {
                return library::preview(&library_root, id);
            }
            let input = p["source"].as_str().ok_or("Enter a skill source.")?;
            let (_, _, provider) = source(input)?;
            let (release, items, _) = fetch(input, &auth).await?;
            Ok(json!({"release":release,"items":items,"provider":provider}))
        }
        Some("list") => {
            let descriptions = p["include_descriptions"] == true;
            match remote {
                Some(remote) => remote.list_with_descriptions(descriptions).await,
                None => {
                    tokio::task::spawn_blocking(move || {
                        local_list_with_descriptions(&root, descriptions)
                    })
                    .await?
                }
            }
        }
        Some("read-installed" | "share-installed" | "remove") => {
            let agent = p["agent"]
                .as_str()
                .filter(|agent| known_agent(agent))
                .ok_or("Choose a supported agent.")?;
            let name = p["name"]
                .as_str()
                .filter(|name| {
                    safe_component(name)
                        && !name
                            .chars()
                            .any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
                })
                .ok_or("Invalid skill name.")?;
            if p["operation"] == "read-installed" {
                return match remote {
                    Some(remote) => remote.read_document(agent, name).await,
                    None => {
                        let (agent, name) = (agent.to_owned(), name.to_owned());
                        tokio::task::spawn_blocking(move || {
                            read_local_document(&root, &agent, &name)
                        })
                        .await?
                    }
                };
            }
            if p["operation"] == "share-installed" {
                return match remote {
                    Some(remote) => remote.share(&library_root, agent, name, &p).await,
                    None => {
                        let (agent, name) = (agent.to_owned(), name.to_owned());
                        tokio::task::spawn_blocking(move || {
                            share_local(&root, &library_root, &agent, &name, &p)
                        })
                        .await?
                    }
                };
            }
            let previous = p["previous"].as_str();
            match remote {
                Some(remote) => remote.remove(agent, name, previous).await,
                None => remove_local(&root, agent, name, previous),
            }
        }
        Some("check" | "apply") => {
            let built_in = p["source"]
                .as_str()
                .and_then(|s| s.strip_prefix("builtin:"));
            let targets = install_targets(
                p["provider"].as_str(),
                built_in.is_none() && p["operation"] == "apply" && p["previous"].is_null(),
            )?;
            let (_, agent) = targets[0];
            if p["operation"] == "apply"
                && p["previous"].is_null()
                && library_id.is_none()
                && built_in.is_none()
            {
                ensure_command_target(
                    p["source"].as_str().ok_or("Enter a skill source.")?,
                    &p["provider"],
                )?;
            }
            let mut candidate = Value::Null;
            let (spec, files) = if let Some(name) = built_in {
                builtins::select(name, agent, &p)?
            } else if let Some(id) = library_id {
                library::select(&library_root, id, &p)?
            } else {
                let (spec, files, item) = selection(&p, &auth).await?;
                candidate = json!(item);
                (spec, files)
            };
            let previous = p["previous"].as_str().map(str::to_owned);
            if p["operation"] == "check" {
                let old = match &remote {
                    Some(remote) => remote.manifest(agent, &spec.name).await?.0,
                    None => installed_manifest(&directory(&root, agent, false)?, &spec.name)?,
                };
                spec.check_previous(&old, previous.as_deref())?;
                let mut result = spec.comparison(&old, &spec.release);
                result["candidate"] = candidate;
                return Ok(result);
            }
            let auto_share = built_in.is_none()
                && previous.is_none()
                && library_id.is_none()
                && p["share"] != false;
            let snapshot = auto_share.then(|| (spec.clone(), files.clone()));
            let mut result = apply_skill(
                &root,
                remote.as_ref(),
                &targets,
                previous.as_deref(),
                spec,
                files,
                targets.len() == 2 || (library_id.is_some() && previous.is_none()),
            )
            .await?;
            if let Some((spec, files)) = snapshot {
                remember_import(&mut result, &library_root, spec, files);
            }
            Ok(result)
        }
        Some("apply-all") => {
            let targets = install_targets(p["provider"].as_str(), true)?;
            let input = p["source"].as_str().ok_or("Enter a skill source.")?;
            ensure_command_target(input, &p["provider"])?;
            let (release, candidates, archive) = fetch(input, &auth).await?;
            if p["revision"] != release.revision {
                return Err("The source changed. Check the skill list again.".into());
            }
            require_size_approval(&p, &candidates)?;
            let mut items = Vec::new();
            for candidate in &candidates {
                let result = async {
                    let (spec, files) = pack(input, release.clone(), candidate, &archive)?;
                    let mut result = apply_skill(
                        &root,
                        remote.as_ref(),
                        &targets,
                        None,
                        spec.clone(),
                        files.clone(),
                        true,
                    )
                    .await?;
                    if p["share"] != false {
                        remember_import(&mut result, &library_root, spec, files);
                    }
                    Ok::<_, Box<dyn std::error::Error + Send + Sync>>(result)
                }
                .await;
                items.push(match result {
                    Ok(result) => json!({"name":candidate.name,"result":result}),
                    Err(error) => json!({"name":candidate.name,"result":{"ok":false,"error":error.to_string()}}),
                });
            }
            Ok(json!({"ok":items.iter().all(|item| item["result"]["ok"] == true),"items":items}))
        }
        _ => Err("Invalid workspace skill operation.".into()),
    }
}

#[tauri::command]
pub async fn workspace_skill_action(
    window: tauri::WebviewWindow,
    path: String,
    params: Value,
) -> std::result::Result<Value, String> {
    if window.label() != "main" && !window.label().starts_with("desk-") {
        return Err("Open a local workspace first.".into());
    }
    let root = wincmux_runtime::store::path(&path).map_err(|error| error.to_string())?;
    let library = window
        .state::<std::sync::Arc<crate::desktop::Desktop>>()
        .skill_library_root();
    local_action(root, library, params).await
}

#[tauri::command]
pub async fn workspace_skill_center(
    window: tauri::WebviewWindow,
    params: Value,
) -> std::result::Result<Value, String> {
    if !matches!(
        window.label(),
        "main" | "ssh-workspace" | "docker-workspace"
    ) && !crate::focus::independent(window.label())
    {
        return Err("Open a workspace window first.".into());
    }
    let library = window
        .state::<std::sync::Arc<crate::desktop::Desktop>>()
        .skill_library_root();
    let windows = window.state::<crate::ssh_window::WorkspaceWindows>();
    let operation = params["operation"].as_str();
    if matches!(
        operation,
        Some(
            "library-list"
                | "group-list"
                | "group-save"
                | "group-remove"
                | "group-import"
                | "library-read"
                | "library-document"
                | "library-save"
                | "library-copy"
                | "library-copy-all"
                | "library-check"
                | "library-update"
                | "library-remove"
                | "preview"
                | "github-auth-status"
                | "github-auth-token"
                | "github-auth-cli"
                | "github-auth-remove"
        )
    ) {
        return local_action(PathBuf::new(), library, params).await;
    }
    let core = window.state::<std::sync::Arc<crate::remote::Remote>>();
    let workspaces = core.rpc("workspace.list", json!({})).await?;
    let local = workspaces["workspaces"]
        .as_array()
        .ok_or("Unable to list workspaces.")?;
    if operation == Some("targets") {
        let mut items = local.clone();
        items.extend(windows.skill_workspaces().await);
        return Ok(json!({"items":items}));
    }
    if operation == Some("group-inventory") {
        return groups::inventory(&library, local.clone(), &windows)
            .await
            .map_err(|error| error.to_string());
    }
    if !matches!(
        operation,
        Some("list" | "share-installed" | "apply" | "group-apply")
    ) {
        return Err("Invalid workspace skill operation.".into());
    }
    let id = params["workspace_id"]
        .as_str()
        .ok_or("Select a workspace first.")?;
    if id.starts_with("remote:") {
        let (host, project) = windows.skill_target(id).await?;
        return remote_action(host, project, library, params).await;
    }
    let path = local
        .iter()
        .find(|workspace| workspace["id"] == id)
        .and_then(|workspace| workspace["path"].as_str())
        .ok_or("Workspace not found.")?;
    local_action(PathBuf::from(path), library, params).await
}

pub(super) async fn local_action(
    root: PathBuf,
    library: PathBuf,
    params: Value,
) -> std::result::Result<Value, String> {
    action(root, library, None, params)
        .await
        .map_err(|error| error.to_string())
}

pub async fn remote_action(
    host: crate::ssh_terminal::WorkspaceHost,
    project: crate::ssh_config::Project,
    library: PathBuf,
    p: Value,
) -> std::result::Result<Value, String> {
    action(
        PathBuf::new(),
        library,
        Some(RemoteTarget { host, project }),
        p,
    )
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_archive_revision_is_the_commit_in_the_global_header() -> Result<()> {
        let revision = "257978d7ee1209cf19a773d5fdb8601229201313";
        for (kind, expected) in [
            (tar::EntryType::XGlobalHeader, true),
            (tar::EntryType::XHeader, false),
        ] {
            let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
                Vec::new(),
                flate2::Compression::default(),
            ));
            let contents = format!("52 comment={revision}\n");
            let mut header = tar::Header::new_ustar();
            header.set_entry_type(kind);
            header.set_size(contents.len() as u64);
            header.set_mtime(1_797_053_970);
            tar.append_data(&mut header, "pax", contents.as_bytes())?;
            let archive = tar.into_inner()?.finish()?;
            let actual = github_release(&archive);
            if expected {
                let release = actual?;
                assert_eq!(release.revision, revision);
                assert!(release.published.is_some());
            } else {
                assert!(actual.is_err());
            }
        }
        Ok(())
    }

    #[test]
    fn parses_scoped_packages_and_github_skill_commands_without_accepting_shell_syntax() {
        let (input, filter, _) =
            source("npx skills add 'vercel-labs/agent-skills' --skill web-design-guidelines")
                .unwrap();
        assert_eq!(
            input,
            Source::Github {
                repo: "vercel-labs/agent-skills".into(),
                reference: "HEAD".into(),
                folder: "".into()
            }
        );
        assert_eq!(filter.as_deref(), Some("web-design-guidelines"));
        let (_, all, provider) =
            source("npx skills add vercel-labs/agent-skills --skill '*' -a codex").unwrap();
        assert_eq!(all.as_deref(), Some("*"));
        assert_eq!(provider, Some("codex"));
        let (_, _, both) =
            source("npx skills add vercel-labs/agent-skills -a codex -a claude-code").unwrap();
        assert_eq!(both, Some("both"));
        assert_eq!(
            source("npm:@arcjet/skills@1.17.0").unwrap().0,
            Source::Npm {
                package: "@arcjet/skills".into(),
                selector: "1.17.0".into()
            }
        );
        for value in [
            "npx anything",
            "npx skills add x/y;command",
            "npx skills add x/y -g",
            "https://github.com@local.test/a/b",
            "https://local.test/a/b",
            "npm:../../x",
            "https://github.com/a/b/tree/main/%2E%2E",
        ] {
            assert!(source(value).is_err(), "{value}");
        }
    }

    #[test]
    fn cursor_targets_and_command_agents_are_explicit() {
        let ids = |value: &str, both| {
            install_targets(Some(value), both)
                .map(|items| items.into_iter().map(|item| item.1).collect::<Vec<_>>())
        };
        assert_eq!(ids("cursor", false).unwrap(), [".cursor"]);
        assert_eq!(ids("codex", false).unwrap(), [".agents"]);
        assert_eq!(ids("both", true).unwrap(), [".claude", ".agents"]);
        assert!(ids("both", false).is_err());
        assert!(ids("mixed", true).is_err());
        let agent = |command: &str| source(command).map(|item| item.2);
        assert_eq!(
            agent("npx skills add a/b -a cursor").unwrap(),
            Some("cursor")
        );
        assert!(agent("npx skills add a/b -a cursor -a codex").is_err());
        assert!(ensure_command_target("npx skills add a/b -a cursor", &json!("codex")).is_err());
        assert!(known_agent(".cursor") && known_agent(".codex") && !known_agent(".other"));
    }

    #[test]
    fn cursor_skills_install_list_and_remove_in_project_folder() -> Result<()> {
        let root = tempfile::tempdir()?;
        let data = b"cursor";
        let spec = Installed {
            source: "npm:x".into(),
            folder: String::new(),
            name: "demo".into(),
            release: Release {
                revision: "1".into(),
                published: None,
            },
            installed: chrono_stamp()?,
            first_installed: None,
            files: BTreeMap::from([("SKILL.md".into(), digest(data))]),
            history: Vec::new(),
        };
        let files = BTreeMap::from([("SKILL.md".into(), STANDARD.encode(data))]);
        install_local(root.path(), ".cursor", None, &spec, &files)?;
        assert_eq!(
            fs::read(root.path().join(".cursor/skills/demo/SKILL.md"))?,
            data
        );
        assert_eq!(local_list(root.path())?["items"][0]["provider"], "cursor");
        remove_local(root.path(), ".cursor", "demo", Some("1"))?;
        assert!(!root.path().join(".cursor/skills/demo").exists());
        Ok(())
    }

    #[test]
    fn scans_skill_files_without_unpacking_archive_links() -> Result<()> {
        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::default(),
        ));
        for (path, contents) in [
            (
                "repo/skills/alpha/SKILL.md",
                "---\nname: alpha\ndescription: fixture\n---\n",
            ),
            ("repo/skills/beta/SKILL.md", "---\nname: beta\n---\n"),
        ] {
            let mut header = tar::Header::new_gnu();
            header.set_size(contents.len() as u64);
            header.set_mode(0o644);
            tar.append_data(&mut header, path, contents.as_bytes())?;
        }
        let asset = vec![42u8; 5 * 1024 * 1024];
        let mut header = tar::Header::new_gnu();
        header.set_size(asset.len() as u64);
        header.set_mode(0o644);
        tar.append_data(
            &mut header,
            "repo/skills/alpha/assets/font.ttf",
            asset.as_slice(),
        )?;
        let mut link = tar::Header::new_gnu();
        link.set_entry_type(tar::EntryType::Symlink);
        link.set_size(0);
        tar.append_link(&mut link, "repo/skills/alpha/side", "../../workspace-file")?;
        let archive = tar.into_inner()?.finish()?;
        let (list, files) = scan(&archive, "skills/alpha", None)?;
        assert_eq!(
            list.iter()
                .map(|item| item.name.as_str())
                .collect::<Vec<_>>(),
            ["alpha"]
        );
        assert_eq!(files.len(), 2);
        let release = Release {
            revision: "fixture".into(),
            published: None,
        };
        let (skill, _) = pack("fixture", release.clone(), &list[0], &files)?;
        assert_eq!(skill.files["assets/font.ttf"], digest(&asset));
        let mut oversized = files;
        oversized.insert("skills/alpha/assets/second.ttf".into(), asset);
        assert_eq!(
            pack("fixture", release, &list[0], &oversized)?
                .0
                .files
                .len(),
            3
        );
        assert!(list[0].size.requires_confirmation);
        assert_eq!(list[0].size.largest_file, 5 * 1024 * 1024);
        assert!(require_size_approval(&Value::Null, &list).is_err());
        assert!(require_size_approval(&json!({"approved_bytes":1}), &list).is_err());
        require_size_approval(&json!({"approved_bytes": list[0].size.bytes}), &list)?;
        Ok(())
    }

    #[test]
    fn installs_and_updates_in_one_workspace_without_overwriting_local_edits() -> Result<()> {
        let active = tempfile::tempdir()?;
        let other = tempfile::tempdir()?;
        let files = |data: &[u8]| {
            (
                BTreeMap::from([("SKILL.md".into(), digest(data))]),
                BTreeMap::from([("SKILL.md".into(), STANDARD.encode(data))]),
            )
        };
        let (hashes, original) = files(b"original");
        let mut spec = Installed {
            source: "npm:some-scope".into(),
            folder: "skills/demo".into(),
            name: "demo".into(),
            release: Release {
                revision: "1.0.0".into(),
                published: None,
            },
            installed: chrono_stamp()?,
            first_installed: None,
            files: hashes,
            history: Vec::new(),
        };
        install_local(active.path(), ".claude", None, &spec, &original)?;
        assert_eq!(
            local_list(active.path())?["items"][0]["skill"]["release"]["revision"],
            "1.0.0"
        );
        assert!(local_list(other.path())?["items"]
            .as_array()
            .unwrap()
            .is_empty());
        let (hashes, update) = files(b"update");
        spec.files = hashes;
        spec.release.revision = "1.1.0".into();
        let marker = active.path().join(".claude/skills/demo/SKILL.md");
        assert!(install_local(active.path(), ".claude", None, &spec, &update).is_err());
        install_local(active.path(), ".claude", Some("1.0.0"), &spec, &update)?;
        assert_eq!(fs::read(&marker)?, b"update");
        fs::write(&marker, b"my changes")?;
        assert!(install_local(active.path(), ".claude", Some("1.1.0"), &spec, &update).is_err());
        assert_eq!(fs::read(&marker)?, b"my changes");
        install_local(active.path(), ".agents", None, &spec, &update)?;
        assert!(remove_local(active.path(), ".claude", "demo", Some("1.0.0")).is_err());
        assert_eq!(fs::read(&marker)?, b"my changes");
        let removed = remove_local(active.path(), ".claude", "demo", Some("1.1.0"))?;
        let recovered = active
            .path()
            .join(removed["path"].as_str().unwrap())
            .join("SKILL.md");
        assert_eq!(fs::read(recovered)?, b"my changes");
        assert!(!marker.exists());
        assert_eq!(
            fs::read(active.path().join(".agents/skills/demo/SKILL.md"))?,
            b"update"
        );
        assert!(remove_local(active.path(), ".claude", "demo", Some("1.1.0")).is_err());
        Ok(())
    }
}
