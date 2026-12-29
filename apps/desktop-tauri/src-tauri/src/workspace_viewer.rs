use base64::Engine;
use glob::{MatchOptions, Pattern};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Read},
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};
use wincmux_runtime::{store::Result, terminal::hidden_command};

const MAX_ENTRIES: usize = 500;
const GIT_PAGE_SIZE: usize = 100;
const MAX_TEXT: u64 = 512 * 1024;
const MAX_IMAGE: u64 = 8 * 1024 * 1024;
const MAX_CONFIGURED_PREVIEW: u64 = 64 * 1024 * 1024;
const MAX_SEARCH_VISITS: usize = 100_000;
const MAX_SEARCH_RESULTS: usize = 500;
pub(crate) const DEFAULT_SEARCH_EXCLUDED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".venv",
    "venv",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".turbo",
    ".parcel-cache",
    ".cache",
    ".gradle",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "coverage",
];
const MAX_CONTENT_FILE: u64 = 256 * 1024;

#[derive(serde::Deserialize)]
pub(crate) struct FolderRule {
    pub kind: String,
    pub value: String,
}

pub(crate) fn folder_rules(params: &Value) -> std::result::Result<Vec<FolderRule>, String> {
    let Some(raw) = params.get("folderRules") else {
        return Ok(Vec::new());
    };
    let rules: Vec<FolderRule> =
        serde_json::from_value(raw.clone()).map_err(|_| "Invalid folder rules")?;
    for rule in &rules {
        if !matches!(rule.kind.as_str(), "name" | "path")
            || rule.value.chars().any(char::is_control)
            || rule
                .value
                .split('/')
                .any(|part| matches!(part, "" | "." | ".."))
            || (rule.kind == "name" && rule.value.contains('/'))
        {
            return Err("Invalid folder rule".into());
        }
    }
    Ok(rules)
}

pub(crate) fn excluded_scope(path: &str, rules: &[FolderRule]) -> bool {
    rules.iter().any(|rule| {
        if rule.kind == "name" {
            path.split('/')
                .any(|part| part.eq_ignore_ascii_case(&rule.value))
        } else {
            path == rule.value
                || path
                    .strip_prefix(&rule.value)
                    .is_some_and(|rest| rest.starts_with('/'))
        }
    })
}
const MAX_CONTENT_TOTAL: u64 = 20 * 1024 * 1024;

struct SearchExclude {
    directory: bool,
    path: bool,
    pattern: Pattern,
}

fn search_excludes(raw: &str) -> Result<Vec<SearchExclude>> {
    if raw.len() > 1200 {
        return Err("exclude patterns must be at most 1200 characters".into());
    }
    let mut filters = Vec::new();
    for entry in raw
        .split([',', '\n'])
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
    {
        if filters.len() >= 20 || entry.len() > 120 || entry.chars().any(char::is_control) {
            return Err("enter up to 20 exclude patterns of 120 characters each".into());
        }
        let directory = entry.ends_with('/') || entry.ends_with("/**");
        let pattern = if entry.ends_with("/**") {
            entry.trim_end_matches("/**")
        } else {
            entry.trim_end_matches('/')
        };
        if pattern.is_empty()
            || pattern.starts_with('/')
            || pattern.split('/').any(|part| matches!(part, "." | ".."))
        {
            return Err("exclude patterns must be relative to the search folder".into());
        }
        filters.push(SearchExclude {
            directory,
            path: entry.ends_with("/**") || pattern.contains('/'),
            pattern: Pattern::new(pattern)?,
        });
    }
    Ok(filters)
}

fn excluded(filters: &[SearchExclude], directory: bool, name: &str, path: &str) -> bool {
    filters.iter().any(|filter| {
        filter.directory == directory
            && filter.pattern.matches_with(
                if filter.path { path } else { name },
                MatchOptions {
                    case_sensitive: false,
                    require_literal_separator: true,
                    require_literal_leading_dot: false,
                },
            )
    })
}

fn inside(root: &Path, relative: &str) -> Result<PathBuf> {
    safe_relative(relative)?;
    let full = root.join(relative).canonicalize()?;
    if !full.starts_with(root.canonicalize()?) {
        return Err("path must stay inside the workspace".into());
    }
    Ok(full)
}

pub fn file_path(root: &Path, relative: &str) -> Result<PathBuf> {
    let file = inside(root, relative)?;
    if !file.is_file() {
        return Err("not a file".into());
    }
    Ok(file)
}

fn safe_relative(relative: &str) -> Result<()> {
    let rel = Path::new(relative);
    if rel
        .components()
        .any(|part| !matches!(part, Component::Normal(_) | Component::CurDir))
    {
        return Err("path must stay inside the workspace".into());
    }
    Ok(())
}

fn relative<'a>(p: &'a Value, key: &str) -> Result<&'a str> {
    p[key]
        .as_str()
        .ok_or_else(|| format!("missing {key}").into())
}

fn selected_extensions(p: &Value) -> Result<Vec<String>> {
    let Some(values) = p["extensions"].as_array() else {
        return Ok(Vec::new());
    };
    if values.len() > 64 {
        return Err("too many file extensions".into());
    }
    values
        .iter()
        .map(|value| {
            let ext = value.as_str().ok_or("invalid file extension")?;
            if ext.is_empty()
                || ext.len() > 12
                || !ext.bytes().all(|byte| byte.is_ascii_alphanumeric())
            {
                return Err("invalid file extension".into());
            }
            Ok(ext.to_ascii_lowercase())
        })
        .collect()
}

fn extension_allowed(path: &Path, extensions: &[String]) -> bool {
    extensions.is_empty()
        || path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                extensions
                    .iter()
                    .any(|allowed| ext.eq_ignore_ascii_case(allowed))
            })
}

fn locate_terminal_path(root: &Path, p: &Value) -> Result<Value> {
    let raw = relative(p, "absolutePath")?;
    let path = Path::new(raw);
    if raw.len() > 4096
        || raw.chars().any(char::is_control)
        || !path.is_absolute()
        || path.components().any(|part| part == Component::ParentDir)
    {
        return Ok(json!({"kind":"outside"}));
    }
    #[cfg(windows)]
    if !matches!(
        path.components().next(),
        Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::UNC(_, _))
    ) || path
        .components()
        .any(|part| matches!(part, Component::Normal(name) if name.to_string_lossy().contains(':')))
    {
        return Ok(json!({"kind":"unsupported"}));
    }
    let Ok(target) = path.canonicalize() else {
        return Ok(json!({"kind":"unavailable"}));
    };
    let root = root.canonicalize()?;
    let Ok(relative_path) = target.strip_prefix(root) else {
        return Ok(json!({"kind":"outside"}));
    };
    let kind = if target.is_dir() {
        "directory"
    } else if !target.is_file() {
        "unsupported"
    } else if !extension_allowed(&target, &selected_extensions(p)?) {
        "hidden"
    } else {
        "file"
    };
    Ok(json!({"kind":kind,"relativePath":relative_path.to_string_lossy().replace('\\', "/")}))
}

fn list_item(root: &Path, path: &Path, kind: Option<fs::FileType>) -> Value {
    json!({
        "name": path.file_name().unwrap_or_default().to_string_lossy(),
        "relativePath": path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/"),
        "directory": kind.is_some_and(|kind| kind.is_dir()),
        "symlink": kind.is_some_and(|kind| kind.is_symlink())
    })
}

fn list(root: &Path, p: &Value) -> Result<Value> {
    let canonical_root = root.canonicalize()?;
    let dir = inside(root, relative(p, "relativePath")?)?;
    if !dir.is_dir() {
        return Err("not a folder".into());
    }
    let extensions = selected_extensions(p)?;
    let page = p["page"].as_u64().unwrap_or_default().min(500) as usize;
    let mut entries = fs::read_dir(&dir)?
        .filter(|entry| {
            entry.as_ref().map_or(true, |item| {
                item.file_type().is_ok_and(|kind| kind.is_dir())
                    || extension_allowed(&item.path(), &extensions)
            })
        })
        .skip(page * MAX_ENTRIES)
        .take(MAX_ENTRIES + 1)
        .collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by(|a, b| {
        let ad = a.file_type().is_ok_and(|t| t.is_dir());
        let bd = b.file_type().is_ok_and(|t| t.is_dir());
        bd.cmp(&ad).then_with(|| {
            a.file_name()
                .to_string_lossy()
                .to_lowercase()
                .cmp(&b.file_name().to_string_lossy().to_lowercase())
        })
    });
    let truncated = entries.len() > MAX_ENTRIES;
    let mut items: Vec<Value> = entries
        .into_iter()
        .take(MAX_ENTRIES)
        .map(|entry| list_item(&canonical_root, &entry.path(), entry.file_type().ok()))
        .collect();
    if let Some(name) = p["includeName"].as_str() {
        let mut components = Path::new(name).components();
        if matches!(components.next(), Some(Component::Normal(part)) if part == name)
            && components.next().is_none()
            && !items.iter().any(|item| item["name"] == name)
        {
            let path = dir.join(name);
            if let Ok(metadata) = path.symlink_metadata() {
                if metadata.is_dir() || extension_allowed(&path, &extensions) {
                    items.push(list_item(
                        &canonical_root,
                        &path,
                        Some(metadata.file_type()),
                    ));
                }
            }
        }
    }
    Ok(
        json!({"items": items, "truncated": truncated, "page":page, "hasMore":truncated && page<500}),
    )
}

fn search(root: &Path, p: &Value) -> Result<Value> {
    let raw_pattern = p["pattern"].as_str().unwrap_or("").trim();
    let content_query = p["contentQuery"].as_str().unwrap_or("").trim();
    if raw_pattern.len() > 200
        || content_query.len() > 120
        || (raw_pattern.is_empty() && content_query.is_empty())
    {
        return Err("enter a file pattern or text to search (up to 200/120 characters)".into());
    }
    let input = if raw_pattern.is_empty() {
        "*".to_owned()
    } else {
        raw_pattern.replace('\\', "/")
    };
    let has_path = input.contains('/');
    let pattern = if input.chars().any(|ch| matches!(ch, '*' | '?' | '[')) {
        Pattern::new(&input)?
    } else {
        Pattern::new(&format!("*{input}*"))?
    };
    let options = MatchOptions {
        case_sensitive: false,
        require_literal_separator: has_path,
        require_literal_leading_dot: false,
    };
    let include_excluded = p["includeExcluded"] == true;
    let rules = folder_rules(p)?;
    let exclude = search_excludes(p["exclude"].as_str().unwrap_or(""))?;
    let extensions = selected_extensions(p)?;
    let canonical_root = root.canonicalize()?;
    let scope_paths: Vec<&str> = match p["scopePaths"].as_array() {
        Some(paths) if !paths.is_empty() && paths.len() <= 20 => paths
            .iter()
            .map(|value| value.as_str().ok_or("invalid search folder"))
            .collect::<std::result::Result<Vec<_>, _>>()?,
        Some(paths) if paths.len() > 20 => return Err("too many search folders".into()),
        _ => vec![p["scopePath"].as_str().unwrap_or("")],
    };
    let mut scopes = Vec::new();
    for path in scope_paths {
        if excluded_scope(path, &rules) {
            continue;
        }
        let scope = inside(root, path)?;
        if !scope.is_dir() {
            return Err("search scope is not a folder".into());
        }
        scopes.push(scope);
    }
    scopes.sort_by_key(|scope| scope.components().count());
    let mut stack: Vec<(PathBuf, PathBuf)> = Vec::new();
    for scope in scopes {
        if !stack
            .iter()
            .any(|(existing, _): &(PathBuf, PathBuf)| scope.starts_with(existing))
        {
            stack.push((scope.clone(), scope));
        }
    }
    let mut visited = 0;
    let mut content_bytes = 0;
    let mut skipped_large = 0;
    let mut items = Vec::new();
    let mut truncated = false;
    let started = Instant::now();
    while let Some((directory, scope)) = stack.pop() {
        let entries = match fs::read_dir(directory) {
            Ok(entries) => entries,
            Err(_) => continue,
        };
        for result in entries {
            if visited >= MAX_SEARCH_VISITS || started.elapsed() >= Duration::from_secs(5) {
                truncated = true;
                break;
            }
            visited += 1;
            let entry = match result {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let ty = match entry.file_type() {
                Ok(ty) => ty,
                Err(_) => continue,
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            if !rules.is_empty() {
                let path = entry.path();
                let relative = path
                    .strip_prefix(&canonical_root)?
                    .to_string_lossy()
                    .replace('\\', "/");
                if rules.iter().any(|rule| match rule.kind.as_str() {
                    "name" => ty.is_dir() && name.eq_ignore_ascii_case(&rule.value),
                    _ => relative == rule.value,
                }) {
                    continue;
                }
            }
            if ty.is_dir() {
                let scoped_path = entry
                    .path()
                    .strip_prefix(&scope)?
                    .to_string_lossy()
                    .replace('\\', "/");
                if excluded(&exclude, true, &name, &scoped_path) {
                    continue;
                }
                if !include_excluded
                    && DEFAULT_SEARCH_EXCLUDED_DIRS.contains(&name.to_ascii_lowercase().as_str())
                {
                    continue;
                }
                stack.push((entry.path(), scope.clone()));
            } else if ty.is_file() {
                let path = entry.path();
                if !extension_allowed(&path, &extensions) {
                    continue;
                }
                let relative_path = path
                    .strip_prefix(&canonical_root)?
                    .to_string_lossy()
                    .replace('\\', "/");
                let scoped_path = path
                    .strip_prefix(&scope)?
                    .to_string_lossy()
                    .replace('\\', "/");
                if excluded(&exclude, false, &name, &scoped_path) {
                    continue;
                }
                let candidate = if has_path {
                    scoped_path.as_str()
                } else {
                    name.as_str()
                };
                if pattern.matches_with(candidate, options) {
                    let mut match_line = None;
                    let mut snippet = None;
                    if !content_query.is_empty() {
                        let size = match entry.metadata() {
                            Ok(meta) => meta.len(),
                            Err(_) => continue,
                        };
                        if size > MAX_CONTENT_FILE {
                            skipped_large += 1;
                            continue;
                        }
                        if content_bytes + size > MAX_CONTENT_TOTAL {
                            truncated = true;
                            break;
                        }
                        content_bytes += size;
                        let mut bytes = Vec::new();
                        if fs::File::open(&path)
                            .and_then(|file| {
                                file.take(MAX_CONTENT_FILE + 1).read_to_end(&mut bytes)
                            })
                            .is_err()
                            || bytes.contains(&0)
                        {
                            continue;
                        }
                        let Ok(text) = String::from_utf8(bytes) else {
                            continue;
                        };
                        let needle = content_query.to_lowercase();
                        if let Some((index, line)) = text
                            .lines()
                            .enumerate()
                            .find(|(_, line)| line.to_lowercase().contains(&needle))
                        {
                            match_line = Some(index + 1);
                            snippet = Some(line.trim().chars().take(180).collect::<String>());
                        } else {
                            continue;
                        }
                    }
                    items.push(json!({"name":name,"relativePath":relative_path,"directory":false,"line":match_line,"snippet":snippet}));
                    if items.len() >= MAX_SEARCH_RESULTS {
                        truncated = true;
                        break;
                    }
                }
            }
        }
        if truncated {
            break;
        }
    }
    items.sort_by(|a, b| a["relativePath"].as_str().cmp(&b["relativePath"].as_str()));
    Ok(json!({"items":items,"scanned":visited,"truncated":truncated,"skippedLarge":skipped_large}))
}

fn preview(root: &Path, p: &Value) -> Result<Value> {
    let file = inside(root, relative(p, "relativePath")?)?;
    if !file.is_file() {
        return Err("not a file".into());
    }
    let size = file.metadata()?.len();
    let media_limit = p["maxPreviewBytes"]
        .as_u64()
        .unwrap_or(MAX_IMAGE)
        .clamp(MAX_IMAGE, MAX_CONFIGURED_PREVIEW);
    let ext = file
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if let Some(kind) = crate::data_viewer::format(&file.to_string_lossy(), p) {
        use crate::data_viewer as data;
        if data::database(&kind) {
            return data::sqlite(&file, &kind, p);
        }
        if kind == "parquet" {
            return data::local_parquet(&file, p);
        }
        let cap = data::limit(&kind, media_limit as usize);
        if data::streamed(&kind) {
            use std::io::{Seek, SeekFrom};
            let mut f = fs::File::open(&file)?;
            f.seek(SeekFrom::Start(data::records::position(p)))?;
            let mut bytes = Vec::new();
            f.take(cap as u64 + 1).read_to_end(&mut bytes)?;
            return data::records::window(&bytes, &kind, p, cap);
        }
        if size > cap as u64 {
            return Ok(json!({"kind":"data","format":kind,"limit":cap}));
        }
        let mut bytes = Vec::new();
        fs::File::open(&file)?
            .take(cap as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > cap {
            return Err("File changed during preview".into());
        }
        return data::decode(bytes, &kind, p);
    }
    let mime = match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "pdf" => Some("application/pdf"),
        _ => None,
    };
    if let Some(mime) = mime {
        if size > media_limit {
            return Ok(json!({"kind":"large", "size":size}));
        }
        let bytes = fs::read(file)?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        return Ok(
            json!({"kind":if ext == "pdf" {"pdf"} else {"image"}, "size":size, "dataUrl":format!("data:{mime};base64,{encoded}")}),
        );
    }
    let html = matches!(ext.as_str(), "html" | "htm");
    let limit = if html { media_limit } else { MAX_TEXT };
    if size > limit {
        return Ok(json!({"kind":"large", "size":size}));
    }
    let mut bytes = Vec::new();
    fs::File::open(&file)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    if bytes.contains(&0) {
        return Ok(json!({"kind":"binary", "size":size}));
    }
    match String::from_utf8(bytes) {
        Ok(text) => Ok(
            json!({"kind":if html {"html"} else {"text"}, "size":size, "text":text,
            "vitePreview":html && crate::web_preview::project_dir(&file).is_some()}),
        ),
        Err(_) => Ok(json!({"kind":"binary", "size":size})),
    }
}

fn copy(root: &Path, p: &Value) -> Result<Value> {
    let source = inside(root, relative(p, "sourcePath")?)?;
    let destination_dir = inside(root, relative(p, "destinationPath")?)?;
    if !source.is_file() || !destination_dir.is_dir() {
        return Err("select a file and a target folder".into());
    }
    let filename = source
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or("invalid file name")?;
    let stem = source
        .file_stem()
        .and_then(|v| v.to_str())
        .ok_or("invalid file name")?;
    let extension = source
        .extension()
        .and_then(|v| v.to_str())
        .map(|v| format!(".{v}"))
        .unwrap_or_default();
    let mut target = destination_dir.join(filename);
    if target.exists() {
        for index in 1..=9999 {
            let suffix = if index == 1 {
                " (copy)".to_owned()
            } else {
                format!(" (copy {index})")
            };
            target = destination_dir.join(format!("{stem}{suffix}{extension}"));
            if !target.exists() {
                break;
            }
        }
    }
    if target.exists() {
        return Err("no available copy name".into());
    }
    // create_new prevents replacing an existing file if another process creates it meanwhile.
    let mut input = fs::File::open(source)?;
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)?;
    if let Err(error) = std::io::copy(&mut input, &mut output) {
        drop(output);
        let _ = fs::remove_file(&target);
        return Err(error.into());
    }
    Ok(
        json!({"relativePath":target.strip_prefix(root.canonicalize()?)?.to_string_lossy().replace('\\', "/")}),
    )
}

fn git(root: &Path, args: &[&str]) -> Result<std::process::Output> {
    let output = hidden_command("git")
        .arg("--literal-pathspecs")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr)
            .trim()
            .to_owned()
            .into());
    }
    Ok(output)
}

fn git_status(root: &Path, p: &Value) -> Result<Value> {
    let page = p["page"].as_u64().unwrap_or(0);
    if page > 999 {
        return Err("Git status page is out of range".into());
    }
    let offset = page as usize * GIT_PAGE_SIZE;
    let mut child = hidden_command("git")
        .arg("--literal-pathspecs")
        .arg("-C")
        .arg(root)
        .args(["status", "--porcelain=v1", "-z", "--untracked-files=all"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut output = BufReader::new(child.stdout.take().ok_or("missing Git output")?);
    let mut items = Vec::new();
    let mut field = Vec::new();
    let mut seen = 0;
    let mut has_more = false;
    loop {
        field.clear();
        if output.read_until(0, &mut field)? == 0 {
            break;
        }
        field.pop();
        if field.len() < 4 {
            continue;
        }
        let status = String::from_utf8_lossy(&field[..2]).to_string();
        let path = String::from_utf8_lossy(&field[3..]).to_string();
        if status.contains('R') || status.contains('C') {
            let mut original_path = Vec::new();
            output.read_until(0, &mut original_path)?;
        }
        let mut record = Vec::with_capacity(2);
        if status == "??" {
            record.push(json!({"status":"?", "section":"untracked", "relativePath":path}));
        } else {
            let chars: Vec<char> = status.chars().collect();
            if chars[0] != ' ' {
                record.push(
                    json!({"status":chars[0].to_string(), "section":"staged", "relativePath":path}),
                );
            }
            if chars[1] != ' ' {
                record.push(json!({"status":chars[1].to_string(), "section":"unstaged", "relativePath":path}));
            }
        }
        for item in record {
            if seen >= offset + GIT_PAGE_SIZE {
                has_more = true;
                break;
            }
            if seen >= offset {
                items.push(item);
            }
            seen += 1;
        }
        if has_more {
            break;
        }
    }
    drop(output);
    if has_more {
        let _ = child.kill();
    }
    if !child.wait()?.success() && !has_more {
        return Err("Git status failed".into());
    }
    let branch = git(root, &["branch", "--show-current"])
        .ok()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .unwrap_or_default();
    Ok(json!({"branch":branch, "items":items, "page":page, "hasMore":has_more}))
}

fn git_diff(root: &Path, p: &Value) -> Result<Value> {
    let rel = relative(p, "relativePath")?;
    safe_relative(rel)?;
    if root.join(rel).exists() {
        inside(root, rel)?;
    }
    let section = p["section"].as_str().unwrap_or("unstaged");
    if !matches!(section, "staged" | "unstaged") {
        return Err("invalid Git diff section".into());
    }
    {
        let mut command = hidden_command("git");
        command
            .arg("--literal-pathspecs")
            .arg("-C")
            .arg(root)
            .arg("diff");
        if section == "staged" {
            command.arg("--cached");
        }
        let mut child = command
            .args(["--no-ext-diff", "--", rel])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .ok_or("missing Git output")?
            .take(MAX_TEXT + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > MAX_TEXT as usize {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(json!({"kind":"large"}));
        }
        if child.wait()?.success() {
            return Ok(json!({"kind":"text", "text":String::from_utf8_lossy(&bytes)}));
        }
    }
    Err("Git diff failed".into())
}

const MAX_PROBE_PATHS: usize = 64;

/// Change stamp for one workspace-relative path ("" = root): `kind:mtime_ns:len`, where
/// kind is `f` (file) or `d` (folder). None when the path is missing, unreadable, outside
/// the workspace, or reached through a symlink or junction. Folders are not listed: their
/// own mtime changes when direct children are added, removed or renamed.
fn probe_stamp(canonical_root: &Path, relative: &str) -> Option<String> {
    safe_relative(relative).ok()?;
    let mut path = canonical_root.to_path_buf();
    let mut meta = fs::symlink_metadata(&path).ok()?;
    for part in Path::new(relative).components() {
        let Component::Normal(name) = part else {
            continue;
        };
        // "name:stream" would address an NTFS alternate data stream, not an entry.
        if name.to_string_lossy().contains(':') {
            return None;
        }
        path.push(name);
        // symlink_metadata never follows the link, so each step is checked on its own.
        meta = fs::symlink_metadata(&path).ok()?;
        if meta.file_type().is_symlink() {
            return None;
        }
    }
    if !path.canonicalize().ok()?.starts_with(canonical_root) {
        return None;
    }
    let kind = if meta.is_dir() {
        'd'
    } else if meta.is_file() {
        'f'
    } else {
        return None;
    };
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    Some(format!("{kind}:{modified}:{}", meta.len()))
}

fn probe(root: &Path, p: &Value) -> Result<Value> {
    let paths = p["paths"].as_array().ok_or("missing paths")?;
    if paths.len() > MAX_PROBE_PATHS {
        return Err(format!("at most {MAX_PROBE_PATHS} paths can be probed at once").into());
    }
    let canonical_root = root.canonicalize()?;
    let stamps = paths
        .iter()
        .map(|path| -> Result<Option<String>> {
            let relative = path.as_str().ok_or("paths must be strings")?;
            Ok(probe_stamp(&canonical_root, relative))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({ "stamps": stamps }))
}

pub fn action(name: &str, root: &Path, p: &Value) -> Result<Value> {
    match name {
        "viewer-probe" => probe(root, p),
        "viewer-list" => list(root, p),
        "viewer-locate-path" => locate_terminal_path(root, p),
        "viewer-search" => search(root, p),
        "viewer-preview" => preview(root, p),
        "viewer-copy" => copy(root, p),
        "viewer-git-status" => git_status(root, p),
        "viewer-git-diff" => git_diff(root, p),
        _ => Err("unsupported viewer action".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_classifies_html_pdf_and_large_media() -> Result<()> {
        let root =
            std::env::temp_dir().join(format!("wincmux-preview-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root)?;
        fs::write(root.join("page.html"), "<h1>Preview</h1>")?;
        fs::write(
            root.join("large-page.html"),
            vec![b'a'; MAX_TEXT as usize + 1],
        )?;
        fs::write(root.join("document.pdf"), b"%PDF-1.4\n")?;
        fs::write(root.join("oversized.pdf"), vec![0; MAX_IMAGE as usize + 1])?;
        fs::write(
            root.join("oversized.html"),
            vec![b'a'; MAX_IMAGE as usize + 1],
        )?;
        let html = preview(&root, &json!({"relativePath":"page.html"}))?;
        let large_html = preview(&root, &json!({"relativePath":"large-page.html"}))?;
        let pdf = preview(&root, &json!({"relativePath":"document.pdf"}))?;
        let large = preview(&root, &json!({"relativePath":"oversized.pdf"}))?;
        let large_html_default = preview(&root, &json!({"relativePath":"oversized.html"}))?;
        let large_html_expanded = preview(
            &root,
            &json!({"relativePath":"oversized.html","maxPreviewBytes":16 * 1024 * 1024}),
        )?;
        assert_eq!(html["kind"], "html");
        assert_eq!(large_html["kind"], "html");
        assert_eq!(pdf["kind"], "pdf");
        assert_eq!(large["kind"], "large");
        assert_eq!(large_html_default["kind"], "large");
        assert_eq!(large_html_expanded["kind"], "html");
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn git_status_pages_large_change_lists() -> Result<()> {
        let root = std::env::temp_dir().join(format!("wincmux-git-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root)?;
        git(&root, &["init", "--quiet"])?;
        for index in 0..MAX_ENTRIES {
            fs::write(root.join(format!("file-{index:04}.txt")), "")?;
        }
        let first = git_status(&root, &json!({"page":0}))?;
        assert_eq!(first["items"].as_array().unwrap().len(), GIT_PAGE_SIZE);
        assert_eq!(first["hasMore"], true);
        assert_eq!(first["items"][0]["relativePath"], "file-0000.txt");
        let last = git_status(&root, &json!({"page":4}))?;
        assert_eq!(last["items"].as_array().unwrap().len(), GIT_PAGE_SIZE);
        assert_eq!(last["hasMore"], false);

        fs::write(root.join("file-extra.txt"), "")?;
        let large = git_status(&root, &json!({"page":4}))?;
        assert_eq!(large["hasMore"], true);
        let next = git_status(&root, &json!({"page":5}))?;
        assert_eq!(next["items"].as_array().unwrap().len(), 1);
        assert_eq!(next["items"][0]["relativePath"], "file-extra.txt");
        assert_eq!(next["hasMore"], false);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    fn probe_stamps(root: &Path, paths: &[&str]) -> Result<Vec<Option<String>>> {
        let result = probe(root, &json!({ "paths": paths }))?;
        Ok(serde_json::from_value(result["stamps"].clone())?)
    }

    #[test]
    fn probe_stamps_files_and_folders_in_order() -> Result<()> {
        let root = std::env::temp_dir().join(format!("wincmux-probe-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("src"))?;
        fs::write(root.join("src/a.txt"), "one")?;
        let paths = [
            "src/a.txt",
            "missing.txt",
            "",
            "src",
            "./src/a.txt",
            "src\\a.txt",
        ];
        let stamps = probe_stamps(&root, &paths)?;
        assert_eq!(stamps.len(), paths.len());
        let file = stamps[0].clone().expect("file stamp");
        assert!(file.starts_with("f:") && file.ends_with(":3"), "{file}");
        assert_eq!(stamps[1], None);
        assert!(stamps[2].as_deref().is_some_and(|s| s.starts_with("d:")));
        assert!(stamps[3].as_deref().is_some_and(|s| s.starts_with("d:")));
        assert_eq!(stamps[4].as_deref(), Some(file.as_str()));
        assert_eq!(stamps[5].as_deref(), Some(file.as_str()));

        // A content change shows up even when the mtime is too coarse to differ.
        fs::write(root.join("src/a.txt"), "three")?;
        let changed = probe_stamps(&root, &["src/a.txt"])?;
        assert_ne!(changed[0].as_deref(), Some(file.as_str()));
        // Adding a direct child changes the folder's stamp; nothing is read recursively.
        let folder = stamps[3].clone();
        std::thread::sleep(Duration::from_millis(20));
        fs::write(root.join("src/b.txt"), "")?;
        assert_ne!(probe_stamps(&root, &["src"])?[0], folder);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn probe_returns_null_for_escapes_and_streams() -> Result<()> {
        let root = std::env::temp_dir().join(format!("wincmux-probe-{}", uuid::Uuid::new_v4()));
        let inner = root.join("ws");
        fs::create_dir_all(&inner)?;
        fs::write(root.join("secret.txt"), "x")?;
        fs::write(inner.join("a.txt"), "x")?;
        let stamps = probe_stamps(
            &inner,
            &[
                "../secret.txt",
                "a/../../secret.txt",
                "C:/Windows",
                "/Windows",
                "C:secret.txt",
                "a.txt:hidden",
                "a.txt::$DATA",
            ],
        )?;
        assert!(stamps.iter().all(Option::is_none), "{stamps:?}");
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn probe_does_not_follow_junctions() -> Result<()> {
        let root = std::env::temp_dir().join(format!("wincmux-probe-{}", uuid::Uuid::new_v4()));
        let inner = root.join("ws");
        fs::create_dir_all(root.join("outside"))?;
        fs::create_dir_all(&inner)?;
        fs::write(root.join("outside/secret.txt"), "x")?;
        // Junctions need no privilege on Windows, unlike symlinks.
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(inner.join("link"))
            .arg(root.join("outside"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success());
        if made {
            assert_eq!(
                probe_stamps(&inner, &["link", "link/secret.txt"])?,
                vec![None, None]
            );
            fs::remove_dir(inner.join("link"))?;
        } else {
            eprintln!("junction could not be created; skipped");
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn probe_validates_input() {
        let root = std::env::temp_dir();
        assert!(probe(&root, &json!({})).is_err());
        assert!(probe(&root, &json!({ "paths": [1] })).is_err());
        let too_many = vec![""; MAX_PROBE_PATHS + 1];
        assert!(probe(&root, &json!({ "paths": too_many })).is_err());
        let limit = vec![""; MAX_PROBE_PATHS];
        assert!(probe(&root, &json!({ "paths": limit })).is_ok());
        assert_eq!(
            probe_stamps(&root, &[]).unwrap(),
            Vec::<Option<String>>::new()
        );
    }

    #[test]
    fn rejects_parent_and_absolute_paths() {
        let root = std::env::temp_dir();
        assert!(inside(&root, "../outside").is_err());
        assert!(inside(&root, "C:/Windows").is_err());
        assert!(inside(&root, "/outside").is_err());
    }

    #[test]
    fn copies_to_a_new_name_without_replacing_the_original() -> Result<()> {
        let root =
            std::env::temp_dir().join(format!("wincmux-viewer-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root)?;
        fs::write(root.join("a.txt"), "first")?;
        let result = copy(&root, &json!({"sourcePath":"a.txt", "destinationPath":""}))?;
        assert_eq!(result["relativePath"], "a (copy).txt");
        assert_eq!(fs::read_to_string(root.join("a.txt"))?, "first");
        assert_eq!(fs::read_to_string(root.join("a (copy).txt"))?, "first");
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn searches_nested_paths_and_skips_generated_folders_by_default() -> Result<()> {
        let root =
            std::env::temp_dir().join(format!("wincmux-search-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("src"))?;
        fs::create_dir_all(root.join("src/cache"))?;
        fs::create_dir_all(root.join("target"))?;
        fs::create_dir_all(root.join("docs"))?;
        fs::create_dir_all(root.join("outside"))?;
        fs::write(root.join("src/test_alpha.py"), "alpha")?;
        fs::write(root.join("docs/test_guide.py"), "alpha")?;
        fs::write(root.join("outside/test_other.py"), "alpha")?;
        fs::write(root.join("src/other.txt"), "other")?;
        fs::write(root.join("target/test_hidden.py"), "hidden")?;
        fs::create_dir_all(root.join("src/node_modules/.next"))?;
        fs::create_dir_all(root.join("src/__pycache__"))?;
        fs::write(
            root.join("src/node_modules/.next/test_dependency.py"),
            "alpha",
        )?;
        fs::write(root.join("src/__pycache__/test_cached.py"), "alpha")?;
        let found = search(&root, &json!({"pattern":"**/test_*.py"}))?;
        assert_eq!(found["items"].as_array().unwrap().len(), 3);
        let all = search(
            &root,
            &json!({"pattern":"test_*.py", "includeExcluded":true}),
        )?;
        assert_eq!(all["items"].as_array().unwrap().len(), 6);
        let selected = search(
            &root,
            &json!({"scopePaths":["src","docs"], "pattern":"test_*.py", "contentQuery":"alpha"}),
        )?;
        let selected_paths: Vec<_> = selected["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["relativePath"].as_str().unwrap())
            .collect();
        assert_eq!(selected_paths, ["docs/test_guide.py", "src/test_alpha.py"]);
        let scoped = search(&root, &json!({"scopePath":"src", "contentQuery":"alpha"}))?;
        assert_eq!(scoped["items"].as_array().unwrap().len(), 1);
        assert_eq!(scoped["items"][0]["line"], 1);
        assert_eq!(scoped["items"][0]["relativePath"], "src/test_alpha.py");
        fs::write(root.join("src/cache/skip.py"), "alpha")?;
        fs::write(root.join("src/test.min.js"), "alpha")?;
        let filtered = search(
            &root,
            &json!({"scopePath":"src", "contentQuery":"alpha", "exclude":"cache/, *.min.js"}),
        )?;
        assert_eq!(filtered["items"].as_array().unwrap().len(), 1);
        assert_eq!(filtered["items"][0]["relativePath"], "src/test_alpha.py");
        let filtered_path = search(
            &root,
            &json!({"contentQuery":"alpha", "exclude":"src/cache/**, *.min.js"}),
        )?;
        assert_eq!(filtered_path["items"].as_array().unwrap().len(), 3);
        assert!(search(
            &root,
            &json!({"contentQuery":"alpha", "exclude":"../secret/"})
        )
        .is_err());
        assert!(search(&root, &json!({"scopePath":"../", "contentQuery":"alpha"})).is_err());
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
