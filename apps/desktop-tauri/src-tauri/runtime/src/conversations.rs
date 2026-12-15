//! Read-only discovery of CLI-owned conversations. Never import or rewrite transcripts.
use crate::store::Result;
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, UNIX_EPOCH},
};

#[derive(Clone, Debug)]
pub struct Roots(std::collections::BTreeMap<&'static str, PathBuf>);
impl Roots {
    pub fn local() -> Self {
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .unwrap_or_default();
        Self(
            crate::providers::accounts()
                .map(|(tool, key)| {
                    let path = std::env::var_os(key)
                        .map(PathBuf::from)
                        .unwrap_or_else(|| home.join(format!(".{tool}")));
                    (tool, path)
                })
                .chain([(
                    "gemini",
                    std::env::var_os("GEMINI_CLI_HOME")
                        .filter(|s| !s.is_empty())
                        .map(PathBuf::from)
                        .unwrap_or_else(|| home.clone())
                        .join(".gemini"),
                )])
                .chain([("cursor-agent", home.join(".cursor/projects"))])
                .filter(|(id, _)| crate::providers::require_enabled(id).is_ok())
                .collect(),
        )
    }
    pub fn set_profile(&mut self, key: &str, path: PathBuf) {
        if let Some((id, _)) = crate::providers::accounts().find(|(_, env)| *env == key) {
            self.0.insert(id, path);
        }
    }
}

fn normalized(path: &str) -> String {
    path.replace('\\', "/")
        .trim_start_matches("//?/")
        .trim_end_matches('/')
        .to_lowercase()
}
fn matches_project(cwd: &str, project: &str, children: bool) -> bool {
    let cwd = normalized(cwd);
    let project = normalized(project);
    !project.is_empty() && (cwd == project || (children && cwd.starts_with(&(project + "/"))))
}
fn uuid(value: &str) -> Option<String> {
    // CLI resume accepts identifiers only, never execute a command read from a log.
    if value.len() != 36 {
        return None;
    }
    uuid::Uuid::parse_str(value)
        .ok()
        .map(|v| v.hyphenated().to_string())
}
fn short(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(180)
        .collect()
}
fn modified(path: &Path) -> i64 {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
        .map(|v| v.as_secs() as i64)
        .unwrap_or(0)
}
fn linked(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|m| {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                m.file_attributes() & 0x400 != 0
            }
            #[cfg(not(windows))]
            {
                m.file_type().is_symlink()
            }
        })
        .unwrap_or(true)
}
fn chunks(path: &Path, head: u64, tail: u64) -> std::io::Result<Vec<Vec<u8>>> {
    if linked(path) {
        return Ok(Vec::new());
    }
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut first = Vec::new();
    (&mut file).take(head).read_to_end(&mut first)?;
    let mut parts = vec![first];
    if size > head && tail > 0 {
        file.seek(SeekFrom::Start(head.max(size.saturating_sub(tail))))?;
        let mut last = Vec::new();
        file.take(tail).read_to_end(&mut last)?;
        parts.push(last);
    }
    Ok(parts)
}
fn visit(
    root: &Path,
    depth: usize,
    files: &mut Vec<PathBuf>,
    budget: &mut usize,
    limited: &mut bool,
) {
    if linked(root) {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if *budget == 0 {
            *limited = true;
            break;
        }
        *budget -= 1;
        let path = entry.path();
        if linked(&path) {
            continue;
        }
        if path.is_dir()
            && depth > 0
            && path.file_name().and_then(|v| v.to_str()) != Some("subagents")
        {
            visit(&path, depth - 1, files, budget, limited);
        } else if path.extension().and_then(|v| v.to_str()) == Some("jsonl") {
            files.push(path);
        }
    }
}
fn row(
    provider: &str,
    id: &str,
    cwd: &str,
    title: &str,
    updated: i64,
    source: &Path,
    archived: bool,
) -> Value {
    // Each returned row points to its own CLI transcript, including Codex DB rows.
    // File metadata is cheap; counting turns would require reading every transcript.
    let size_bytes = fs::metadata(source).ok().map(|meta| meta.len());
    json!({"provider":provider,"id":id,"cwd":cwd,"title":short(title),"updated_at":updated,
        "size_bytes":size_bytes,
        "source_path":source.to_string_lossy(),"archived":archived,"cwd_exists":Path::new(cwd).is_dir(),
        "resume_command":crate::providers::resume_command(provider,id)})
}
fn user_text(message: &Value) -> String {
    if let Some(s) = message["content"].as_str() {
        return short(s);
    }
    message["content"]
        .as_array()
        .map(|blocks| {
            blocks
                .iter()
                .filter(|b| b["type"] == "text")
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .map(|s| short(&s))
        .unwrap_or_default()
}
fn human_title(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('<')
        && !s.starts_with("# ")
        && !s.starts_with("Caveat:")
        && !s.starts_with("This session is being continued")
}
#[path = "providers/claude_sessions.rs"]
mod claude;
#[path = "providers/codex_sessions.rs"]
mod codex;
#[path = "providers/cursor_sessions.rs"]
mod cursor;
#[path = "providers/gemini_sessions.rs"]
mod gemini;
struct Scan {
    items: HashMap<String, Value>,
    warnings: Vec<String>,
    limited: bool,
    budget: usize,
}
pub fn scan(roots: &Roots, project: &str, children: bool) -> Value {
    let mut result = Scan {
        items: HashMap::new(),
        warnings: Vec::new(),
        limited: false,
        budget: 20000,
    };
    for (id, root) in &roots.0 {
        match *id {
            "claude" => claude::collect(root, project, children, &mut result),
            "cursor-agent" => cursor::collect(root, project, children, &mut result),
            "gemini" => gemini::collect(root, project, children, &mut result),
            "codex" => codex::collect(root, project, children, &mut result),
            _ => continue,
        }
    }
    let Scan {
        items,
        mut warnings,
        limited,
        ..
    } = result;
    if limited {
        warnings.push(
            "조회 가능한 파일 수를 초과했습니다. 일부 이전 대화가 생략될 수 있습니다.".into(),
        );
    }
    let mut items = items.into_values().collect::<Vec<_>>();
    items.sort_by_key(|v| std::cmp::Reverse(v["updated_at"].as_i64().unwrap_or(0)));
    json!({"items":items,"warnings":warnings,"project_path":project,"include_children":children})
}

type Cache = HashMap<String, (Instant, Value)>;
static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
pub fn list(roots: &Roots, project: &str, children: bool, refresh: bool) -> Value {
    let key = format!("{project}|{children}|{roots:?}");
    let cache = CACHE.get_or_init(Mutex::default);
    if !refresh {
        if let Some((at, value)) = cache.lock().unwrap().get(&key) {
            if at.elapsed() < Duration::from_secs(15) {
                return value.clone();
            }
        }
    }
    let value = scan(&roots, project, children);
    let mut cache = cache.lock().unwrap();
    cache.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(60));
    cache.insert(key, (Instant::now(), value.clone()));
    value
}
pub fn resolve(
    roots: &Roots,
    project: &str,
    children: bool,
    provider: &str,
    id: &str,
) -> Result<Value> {
    let id = uuid(id).ok_or("Invalid conversation identifier")?;
    let result = list(roots, project, children, true);
    let found = result["items"]
        .as_array()
        .and_then(|rows| {
            rows.iter()
                .find(|v| v["id"] == id && v["provider"] == provider)
        })
        .ok_or("프로젝트에서 대화를 찾을 수 없습니다. 새로고침 후 다시 선택하세요.")?;
    if found["cwd_exists"] != true {
        return Err("대화를 실행했던 폴더가 없습니다. 원래 프로젝트 폴더를 복원하세요.".into());
    }
    Ok(found.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (PathBuf, Roots, String) {
        let base =
            std::env::temp_dir().join(format!("wincmux-conversations-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(base.join("project/child")).unwrap();
        let roots = Roots(
            [
                ("claude", base.join("claude")),
                ("codex", base.join("codex")),
            ]
            .into(),
        );
        fs::create_dir_all(roots.0["claude"].join("projects/project")).unwrap();
        fs::create_dir_all(roots.0["codex"].join("sessions/2026/11/17")).unwrap();
        let project = base.join("project").to_string_lossy().to_string();
        (base, roots, project)
    }
    #[test]
    fn path_scope_has_component_boundaries_and_windows_case() {
        assert!(matches_project("C:\\Project\\Child", "c:/project", true));
        assert!(!matches_project("C:\\Project-copy", "c:/project", true));
        assert!(!matches_project("C:\\Project\\Child", "c:/project", false));
        assert!(matches_project("\\\\?\\C:\\Project\\", "c:/project", false));
        assert!(uuid("12345678-1234-1234-1234-123456789abc; whoami").is_none());
    }
    #[test]
    fn scans_claude_and_codex_read_only_with_titles_dedup_scope_and_corruption() {
        let (base, roots, project) = fixture();
        let cid = uuid::Uuid::new_v4().to_string();
        let xid = uuid::Uuid::new_v4().to_string();
        let claude = roots.0["claude"].join(format!("projects/project/{cid}.jsonl"));
        let content = format!(
            "broken\n{}\n{}\n{{partial",
            json!({"type":"user","sessionId":cid,"cwd":project,"message":{"content":[{"type":"text","text":"한글 첫 대화"}]}}),
            json!({"type":"ai-title","sessionId":cid,"aiTitle":"제목 <img>"})
        );
        fs::write(&claude, &content).unwrap();
        let codex = roots.0["codex"].join(format!("sessions/2026/11/17/rollout-{xid}.jsonl"));
        fs::write(
            &codex,
            format!(
                "{}\n",
                json!({"type":"session_meta","payload":{"id":xid,"cwd":project,"source":"cli"}})
            ),
        )
        .unwrap();
        fs::write(
            roots.0["codex"].join("session_index.jsonl"),
            format!("{}\n", json!({"id":xid,"thread_name":"Codex 제목"})),
        )
        .unwrap();
        let dbpath = roots.0["codex"].join("state_5.sqlite");
        {
            let db = Connection::open(&dbpath).unwrap();
            db.execute_batch("CREATE TABLE threads(id TEXT,cwd TEXT,updated_at INTEGER,title TEXT,rollout_path TEXT,source TEXT)").unwrap();
            db.execute(
                "INSERT INTO threads VALUES(?,?,123,'DB title',?,'cli')",
                rusqlite::params![xid, project, codex.to_string_lossy()],
            )
            .unwrap();
        }
        let before = fs::read(&dbpath).unwrap();
        let result = scan(&roots, &project, false);
        let rows = result["items"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|v| v["title"] == "제목 <img>"));
        assert!(rows.iter().any(|v| v["title"] == "Codex 제목"));
        assert_eq!(fs::read(&claude).unwrap(), content.as_bytes());
        assert_eq!(fs::read(&dbpath).unwrap(), before);
        assert!(rows.iter().all(|v| v["cwd_exists"] == true));
        let sub = roots.0["codex"].join("sessions/2026/11/17/sub.jsonl");
        fs::write(&sub,format!("{}\n",json!({"type":"session_meta","payload":{"id":uuid::Uuid::new_v4().to_string(),"cwd":project,"source":{"subagent":{}}}}))).unwrap();
        let child =
            roots.0["claude"].join(format!("projects/project/{}.jsonl", uuid::Uuid::new_v4()));
        fs::write(&child,format!("{}\n",json!({"type":"user","cwd":format!("{project}/child"),"message":{"content":"child"}}))).unwrap();
        assert_eq!(
            scan(&roots, &project, false)["items"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            scan(&roots, &project, true)["items"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
        assert_eq!(
            scan(&roots, &format!("{project}-other"), true)["items"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn bounded_tail_recovers_title_and_metadata_after_large_rows() {
        let (base, roots, project) = fixture();
        let id = uuid::Uuid::new_v4().to_string();
        let path = roots.0["claude"].join(format!("projects/project/{id}.jsonl"));
        let content = format!(
            "{}\n{}\n{}\n",
            json!({"type":"user","cwd":project,"message":{"content":"first"}}),
            "x".repeat(800000),
            json!({"type":"custom-title","customTitle":"사용자 제목"})
        );
        fs::write(path, content).unwrap();
        assert_eq!(
            scan(&roots, &project, false)["items"][0]["title"],
            "사용자 제목"
        );
        fs::remove_dir_all(base).unwrap();
    }
}
