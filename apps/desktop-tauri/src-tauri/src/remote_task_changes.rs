//! SSH·Docker 작업공간의 요청별 변경 비교.
//!
//! 파일 원문은 이 PC에 저장하지 않는다. 시점마다 원격 저장소에서 임시 index로 tree 객체를
//! 만들고(사용자 index·ref·작업 파일은 그대로) 해시와 메타데이터만 로컬에 기록한다.
//! diff는 조회할 때 원격 Git이 계산해 화면에만 전달한다.

use super::{quote, WorkspaceHost};
use crate::{ssh_config::Project, ssh_window::SshWindow};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::Mutex,
    time::Duration,
};
use tokio::sync::mpsc;

#[path = "remote_task_changes_watch.rs"]
mod worker;

const MAX_FILES: usize = 20_000;
const MAX_RECORDS: usize = 30;
const MAX_ROWS: usize = 2_000;
const REMOTE_LIMIT: Duration = Duration::from_secs(15);
static LOCK: Mutex<()> = Mutex::new(());
/// 이 실행에서 수집 작업자가 살아 있는 세션과 진행 중인 수동 작업.
static LIVE: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
/// compare가 화면에 보낸 비교. diff와 review는 여기 있는 것만 받는다(메모리 전용).
static SHOWN: Mutex<Vec<Shown>> = Mutex::new(Vec::new());
const MAX_SHOWN: usize = 64;
const OTHER_BRANCH: &str = "브랜치가 달라 비교할 수 없습니다";

#[derive(Clone)]
struct Shown {
    /// (작업공간, 기록, 범위)
    key: (String, String, String),
    from: String,
    target: String,
    paths: BTreeSet<String>,
    truncated: bool,
}

const SKIPPED_DIRS: &[&str] = &[
    ".git",
    ".ssh",
    ".aws",
    ".azure",
    ".gnupg",
    ".kube",
    "secrets",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "obj",
    "coverage",
    "artifacts",
    ".next",
    ".nuxt",
    ".gradle",
    ".terraform",
    ".venv",
    "venv",
    "__pycache__",
];
const SECRET_NAMES: &[&str] = &[
    ".envrc",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "_netrc",
    ".git-credentials",
    ".htpasswd",
];
const SECRET_EXTENSIONS: &[&str] = &[
    "env", "pem", "key", "p8", "p12", "pfx", "jks", "keystore", "ppk", "kdbx", "asc", "gpg",
    "tfstate", "tfvars",
];
const DATA_EXTENSIONS: &[&str] = &[
    "",
    "json",
    "yaml",
    "yml",
    "toml",
    "ini",
    "cfg",
    "conf",
    "txt",
    "xml",
    "properties",
    "csv",
    "db",
];

const PRELUDE: &str = r#"LC_ALL=C; export LC_ALL; unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY
GIT_OPTIONAL_LOCKS=0; GIT_TERMINAL_PROMPT=0; export GIT_OPTIONAL_LOCKS GIT_TERMINAL_PROMPT
g() { git -c core.fsmonitor=false -c core.untrackedCache=false -c core.quotepath=false "$@"; }
command -v git >/dev/null 2>&1 || { printf 'E:git'; exit 0; }
top=$(g rev-parse --show-toplevel 2>/dev/null) || { printf 'E:repo'; exit 0; }
[ "$(cd "$top" 2>/dev/null && pwd -P)" = "$(pwd -P)" ] || { printf 'E:root'; exit 0; }
b=$(g symbolic-ref -q HEAD 2>/dev/null || g rev-parse -q --verify HEAD 2>/dev/null || echo unborn)
printf 'B:%s\n' "$b"
"#;
/// stdin의 `./경로\0` 목록 중 1 MiB 이하 일반 파일만 임시 index에 넣는다. 링크는 `-type f`에서 빠진다.
/// 원문 합계가 64 MiB를 넘으면 실패하고, 개인 키가 든 파일은 Git 객체를 만들기 전에 뺀다.
/// Alpine(busybox)에서도 동작하는 POSIX 도구만 쓴다.
const SNAPSHOT: &str = r#"idx=$(mktemp "${TMPDIR:-/tmp}/wincmux-task.XXXXXX") || exit 1
trap 'rm -f "$idx" "$idx.lock" "$idx.all" "$idx.list"' EXIT; rm -f "$idx"; GIT_INDEX_FILE=$idx; export GIT_INDEX_FILE
fail() { printf 'E:%s' "$1"; exit 0; }
xargs -0 sh -c '[ $# -gt 0 ] || exit 0; find "$@" -prune -type f -size -2049 -print0 2>/dev/null; :' sh > "$idx.all" || fail index
xargs -0 sh -c '[ $# -eq 0 ] || wc -c "$@"' sh < "$idx.all" > "$idx.list" || fail index
awk '$2 ~ /^\.\// { s += $1 } END { exit (s > 67108864) }' "$idx.list" || fail size
xargs -0 sh -c '[ $# -gt 0 ] || exit 0
grep -q -e "$0" "$@"; [ $? -ne 1 ] || { printf "%s\0" "$@"; exit 0; }
for f; do grep -q -e "$0" "$f"; case $? in 0) ;; 1) printf "%s\0" "$f" ;; *) exit 1 ;; esac; done' '^[[:space:]]*-----BEGIN .*PRIVATE KEY' < "$idx.all" > "$idx.list" || fail index
g update-index --add -z --stdin < "$idx.list" || fail index
t=$(g write-tree) || fail index
printf 'T:%s\n' "$t"
"#;
const DIFF: &str = "g diff --no-ext-diff --no-textconv --no-color --no-renames";
const SPLIT: &[u8] = b"WINCMUX-SPLIT";

pub enum Event {
    Start(String),
    End(bool),
    Abandon,
}

type Reply = Pin<Box<dyn Future<Output = Result<Vec<u8>, String>> + Send>>;
pub(crate) trait Runner: Send + Sync {
    fn run(&self, script: String, input: Option<Vec<u8>>, limit: usize) -> Reply;
}

struct Remote {
    host: WorkspaceHost,
    path: String,
    container: Option<String>,
}

impl Remote {
    fn new(host: &WorkspaceHost, project: &Project) -> Self {
        let host = match host {
            WorkspaceHost::Ssh(handle) => WorkspaceHost::Ssh(handle.clone()),
            WorkspaceHost::Docker(docker) => WorkspaceHost::Docker(docker.clone()),
        };
        Self {
            host,
            path: project.path.clone(),
            container: project.container.clone(),
        }
    }
}

impl Runner for Remote {
    fn run(&self, script: String, input: Option<Vec<u8>>, limit: usize) -> Reply {
        let host = Remote::new(
            &self.host,
            &Project {
                path: self.path.clone(),
                container: self.container.clone(),
            },
        );
        Box::pin(async move {
            let (path, container) = (host.path.as_str(), host.container.as_deref());
            let call = async {
                match input {
                    Some(bytes) => {
                        host.host
                            .upload_limit(path, container, &script, bytes, limit)
                            .await
                    }
                    None => host.host.exec(path, container, &script, limit).await,
                }
            };
            tokio::time::timeout(REMOTE_LIMIT, call)
                .await
                .map_err(|_| "원격 Git 응답 시간이 초과되었습니다".to_string())?
        })
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Data {
    #[serde(default)]
    workspaces: BTreeMap<String, Space>,
}

#[derive(Default, Serialize, Deserialize)]
struct Space {
    enabled: bool,
    #[serde(default)]
    records: Vec<Record>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Record {
    id: String,
    session: String,
    provider: String,
    title: String,
    started_at: i64,
    ended_at: Option<i64>,
    /// capturing | active | ending | done | failed
    state: String,
    reason: Option<String>,
    branch: String,
    end_branch: Option<String>,
    start: Option<String>,
    end: Option<String>,
    reviewed: Option<String>,
    reviewed_at: Option<i64>,
    skipped: usize,
    error_end: bool,
}

impl Record {
    fn open(&self) -> bool {
        matches!(self.state.as_str(), "capturing" | "active" | "ending")
    }
    fn fail(&mut self, reason: impl Into<String>) {
        self.state = "failed".into();
        self.reason = Some(reason.into());
        self.ended_at.get_or_insert(now());
    }
    fn manual(&self) -> bool {
        self.session.starts_with("manual:")
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as i64)
}

fn live(key: &str, on: bool) {
    let mut set = LIVE.lock().unwrap_or_else(|error| error.into_inner());
    if on {
        set.insert(key.into());
    } else {
        set.remove(key);
    }
}

fn is_live(key: &str) -> bool {
    LIVE.lock()
        .unwrap_or_else(|error| error.into_inner())
        .contains(key)
}

#[derive(Clone)]
pub struct Store {
    file: PathBuf,
}

impl Store {
    pub fn new(dir: &Path) -> Self {
        Self {
            file: dir.join("remote-task-changes.json"),
        }
    }

    fn load(&self) -> Data {
        std::fs::read(&self.file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn read<T>(&self, read: impl FnOnce(&Data) -> T) -> T {
        let _guard = LOCK.lock().unwrap_or_else(|error| error.into_inner());
        read(&self.load())
    }

    fn update<T>(&self, change: impl FnOnce(&mut Data) -> T) -> Result<T, String> {
        let _guard = LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let mut data = self.load();
        let result = change(&mut data);
        let temp = self.file.with_extension("json.tmp");
        serde_json::to_vec(&data)
            .map_err(|error| error.to_string())
            .and_then(|bytes| {
                std::fs::write(&temp, bytes)
                    .and_then(|()| std::fs::rename(&temp, &self.file))
                    .map_err(|_| "변경 기록을 저장하지 못했습니다".to_string())
            })?;
        Ok(result)
    }

    fn enabled(&self, ws: &str) -> bool {
        self.read(|data| data.workspaces.get(ws).is_some_and(|space| space.enabled))
    }

    fn record<T>(
        &self,
        ws: &str,
        id: &str,
        change: impl FnOnce(&mut Record) -> T,
    ) -> Result<Option<T>, String> {
        self.update(|data| {
            data.workspaces
                .get_mut(ws)
                .and_then(|space| space.records.iter_mut().find(|record| record.id == id))
                .map(change)
        })
    }
}

fn excluded(path: &str) -> bool {
    if path.is_empty() || path.len() > 4096 || path.chars().any(char::is_control) {
        return true;
    }
    let lower = path.to_ascii_lowercase();
    let mut parts = lower.split('/').rev();
    let name = parts.next().unwrap_or_default();
    if parts.any(|dir| SKIPPED_DIRS.contains(&dir) || matches!(dir, "" | "." | "..")) {
        return true;
    }
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem, extension),
        _ => (name, ""),
    };
    SECRET_NAMES.contains(&name)
        || name == ".env"
        || name.starts_with(".env.")
        || ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
        || SECRET_EXTENSIONS.contains(&extension)
        || name.contains(".tfstate.")
        || (DATA_EXTENSIONS.contains(&extension)
            && ["credential", "secret", "service-account", "service_account"]
                .iter()
                .any(|word| stem.contains(word)))
}

fn hash(value: &str) -> Result<&str, String> {
    (matches!(value.len(), 40 | 64)
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
    .then_some(value)
    .ok_or_else(|| "비교 시점이 올바르지 않습니다".into())
}

fn reason(code: &str) -> String {
    match code {
        "git" => "원격 환경에 Git이 없습니다",
        "repo" => "Git 저장소가 아닙니다",
        "root" => "작업공간과 Git 저장소 루트가 다릅니다",
        "index" => "원격 저장소에 시점을 만들지 못했습니다",
        "size" => "수집 대상 원문이 64 MiB 한도를 넘었습니다",
        "missing" => "기록한 시점을 원격 저장소에서 찾을 수 없습니다",
        _ => "원격 Git 응답을 해석하지 못했습니다",
    }
    .into()
}

/// `B:<branch>\n` 머리말과 나머지 출력을 나눈다. 오류 코드는 이유로 바꾼다.
fn header(output: &[u8]) -> Result<(String, &[u8]), String> {
    if let Some(code) = output.strip_prefix(b"E:") {
        return Err(reason(&String::from_utf8_lossy(code)));
    }
    let end = output
        .iter()
        .position(|b| *b == b'\n')
        .ok_or_else(|| reason(""))?;
    let branch = std::str::from_utf8(&output[..end])
        .ok()
        .and_then(|line| line.strip_prefix("B:"))
        .ok_or_else(|| reason(""))?;
    Ok((branch.into(), &output[end + 1..]))
}

struct Snap {
    tree: String,
    branch: String,
    skipped: usize,
}

async fn capture(run: &dyn Runner) -> Result<Snap, String> {
    let listed = run
        .run(
            format!("{PRELUDE}g ls-files -z -c -o --exclude-standard"),
            None,
            8 << 20,
        )
        .await?;
    let (branch, rest) = header(&listed)?;
    let (mut input, mut skipped, mut count) = (Vec::new(), 0, 0);
    for raw in rest.split(|b| *b == 0).filter(|raw| !raw.is_empty()) {
        if std::str::from_utf8(raw).map_or(true, excluded) {
            skipped += 1;
            continue;
        }
        count += 1;
        if count > MAX_FILES {
            return Err("작업 폴더의 파일 수가 수집 한도를 넘었습니다".into());
        }
        input.extend_from_slice(b"./");
        input.extend_from_slice(raw);
        input.push(0);
    }
    let output = run
        .run(format!("{PRELUDE}{SNAPSHOT}"), Some(input), 4096)
        .await?;
    let (after, rest) = header(&output)?;
    if let Some(code) = rest.strip_prefix(b"E:") {
        return Err(reason(&String::from_utf8_lossy(code)));
    }
    let tree = std::str::from_utf8(rest)
        .ok()
        .and_then(|text| text.trim_end().strip_prefix("T:"))
        .ok_or_else(|| reason(""))?;
    if after != branch {
        return Err("수집 중 브랜치가 바뀌었습니다".into());
    }
    Ok(Snap {
        tree: hash(tree)?.into(),
        branch,
        skipped,
    })
}

/// 이미 도착한 신호가 있으면 원격 수집을 시작하지 않도록 `cut`을 먼저 확인한다.
async fn capture_until(
    run: &dyn Runner,
    cut: impl Future<Output = String>,
) -> Result<Snap, String> {
    tokio::select! {
        biased;
        why = cut => Err(why),
        snap = capture(run) => snap,
    }
}

fn verify(base: &str, target: &str) -> String {
    format!("g cat-file -e {base}^{{tree}} 2>/dev/null && g cat-file -e {target}^{{tree}} 2>/dev/null || {{ printf 'E:missing'; exit 0; }}\n")
}

async fn changes(run: &dyn Runner, base: &str, target: &str) -> Result<(Vec<Value>, bool), String> {
    let (base, target) = (hash(base)?, hash(target)?);
    let script = format!(
        "{PRELUDE}{}{DIFF} --name-status -z {base} {target} && printf 'WINCMUX-SPLIT\\0' && {DIFF} --numstat -z {base} {target}",
        verify(base, target)
    );
    let output = run.run(script, None, 8 << 20).await?;
    let (_, rest) = header(&output)?;
    if let Some(code) = rest.strip_prefix(b"E:") {
        return Err(reason(&String::from_utf8_lossy(code)));
    }
    Ok(parse_changes(rest))
}

fn parse_changes(output: &[u8]) -> (Vec<Value>, bool) {
    let tokens: Vec<&[u8]> = output.split(|b| *b == 0).collect();
    let mut status = BTreeMap::new();
    let mut index = 0;
    while index + 1 < tokens.len() && tokens[index] != SPLIT {
        status.insert(
            String::from_utf8_lossy(tokens[index + 1]).into_owned(),
            String::from_utf8_lossy(tokens[index]).into_owned(),
        );
        index += 2;
    }
    let mut rows = Vec::new();
    for token in tokens
        .iter()
        .skip(index + 1)
        .filter(|token| !token.is_empty())
    {
        let text = String::from_utf8_lossy(token);
        let mut parts = text.splitn(3, '\t');
        let (Some(added), Some(deleted), Some(path)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        if excluded(path) {
            continue;
        }
        let kind = match status.get(path).map(String::as_str) {
            Some("A") => "A",
            Some("D") => "D",
            _ => "M",
        };
        rows.push(
            json!({"path":path,"status":kind,"additions":added.parse::<u64>().unwrap_or(0),
            "deletions":deleted.parse::<u64>().unwrap_or(0),"binary":added == "-"}),
        );
    }
    let truncated = rows.len() > MAX_ROWS;
    rows.truncate(MAX_ROWS);
    (rows, truncated)
}

async fn patch(run: &dyn Runner, base: &str, target: &str, path: &str) -> Result<String, String> {
    if excluded(path) {
        return Err("표시할 수 없는 파일입니다".into());
    }
    let (base, target) = (hash(base)?, hash(target)?);
    let script = format!(
        "{PRELUDE}{}{DIFF} {base} {target} -- {}",
        verify(base, target),
        quote(&format!(":(literal){path}"))
    );
    let output = run.run(script, None, 2 << 20).await?;
    let (_, rest) = header(&output)?;
    if let Some(code) = rest.strip_prefix(b"E:") {
        return Err(reason(&String::from_utf8_lossy(code)));
    }
    let text = String::from_utf8_lossy(rest).into_owned();
    if text
        .lines()
        .any(|line| line.contains("-----BEGIN ") && line.contains("PRIVATE KEY"))
    {
        return Err("개인 키로 보이는 내용이 있어 표시하지 않습니다".into());
    }
    Ok(text)
}

/// 기록이 켜진 작업공간에서 새 요청의 시작 시점을 수집한다. 같은 세션의 끝나지 않은 요청은 실패로 닫는다.
async fn begin(
    store: &Store,
    run: &dyn Runner,
    ws: &str,
    session: &str,
    provider: &str,
    title: String,
) -> Result<Option<String>, String> {
    let never = std::future::pending();
    begin_until(store, run, ws, session, provider, title, never).await
}

/// `cut`이 수집보다 먼저 끝나면 그 이유로 실패 처리한다.
async fn begin_until(
    store: &Store,
    run: &dyn Runner,
    ws: &str,
    session: &str,
    provider: &str,
    title: String,
    cut: impl Future<Output = String>,
) -> Result<Option<String>, String> {
    if !store.enabled(ws) {
        return Ok(None);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let created = store.update(|data| {
        let Some(space) = data.workspaces.get_mut(ws).filter(|space| space.enabled) else {
            return false;
        };
        for record in space
            .records
            .iter_mut()
            .filter(|record| record.session == session && record.open())
        {
            record.fail("다음 요청이 시작되어 종료 시점을 알 수 없습니다");
        }
        space.records.push(Record {
            id: id.clone(),
            session: session.into(),
            provider: provider.into(),
            title: title.chars().take(120).collect(),
            started_at: now(),
            state: "capturing".into(),
            ..Default::default()
        });
        while space.records.len() > MAX_RECORDS {
            let Some(oldest) = space.records.iter().position(|record| !record.open()) else {
                break;
            };
            space.records.remove(oldest);
        }
        true
    })?;
    if !created {
        return Ok(None);
    }
    let result = capture_until(run, cut).await;
    store.record(ws, &id, |record| {
        if record.state != "capturing" {
            return;
        }
        match result {
            Ok(snap) => {
                record.state = "active".into();
                record.start = Some(snap.tree);
                record.branch = snap.branch;
                record.skipped = snap.skipped;
            }
            Err(error) => record.fail(format!("시작 시점을 수집하지 못했습니다 · {error}")),
        }
    })?;
    Ok(Some(id))
}

/// 진행 중인 요청을 종료 시점으로 고정한다. 수집에 실패하면 비교를 막는다.
async fn finish(
    store: &Store,
    run: &dyn Runner,
    ws: &str,
    pick: impl Fn(&Record) -> bool,
    error_end: bool,
) -> Result<bool, String> {
    finish_until(store, run, ws, pick, error_end, std::future::pending()).await
}

async fn finish_until(
    store: &Store,
    run: &dyn Runner,
    ws: &str,
    pick: impl Fn(&Record) -> bool,
    error_end: bool,
    cut: impl Future<Output = String>,
) -> Result<bool, String> {
    let id = store.update(|data| {
        let record = data
            .workspaces
            .get_mut(ws)?
            .records
            .iter_mut()
            .rev()
            .find(|r| r.state == "active" && pick(r))?;
        record.state = "ending".into();
        Some(record.id.clone())
    })?;
    let Some(id) = id else { return Ok(false) };
    let result = capture_until(run, cut).await;
    store.record(ws, &id, |record| {
        if record.state != "ending" {
            return;
        }
        match result {
            Ok(snap) => {
                record.state = "done".into();
                record.end = Some(snap.tree);
                record.end_branch = Some(snap.branch);
                record.ended_at = Some(now());
                record.error_end = error_end;
            }
            Err(error) => record.fail(format!("종료 시점을 수집하지 못했습니다 · {error}")),
        }
    })?;
    Ok(true)
}

/// 원격 에이전트 세션의 훅 신호를 순서대로 처리한다. 채널이 닫히면 열린 요청을 실패로 닫는다.
pub fn watch(
    dir: &Path,
    host: &WorkspaceHost,
    project: &Project,
    ws: String,
    session: String,
    provider: String,
) -> mpsc::UnboundedSender<Event> {
    let (sender, mut receiver) = mpsc::unbounded_channel();
    let run = Remote::new(host, project);
    let store = Store::new(dir);
    live(&session, true);
    tokio::spawn(async move {
        worker::drive(&store, &run, &ws, &session, &provider, &mut receiver).await;
        live(&session, false);
    });
    sender
}

fn listing(store: &Store, ws: &str) -> Result<Value, String> {
    let stale = |r: &Record| {
        (matches!(r.state.as_str(), "capturing" | "ending")
            && !is_live(&r.session)
            && !is_live(&format!("op:{}", r.id)))
            || (r.state == "active" && !r.manual() && !is_live(&r.session))
    };
    if store.read(|data| {
        data.workspaces
            .get(ws)
            .is_some_and(|s| s.records.iter().any(stale))
    }) {
        store.update(|data| {
            for record in data
                .workspaces
                .get_mut(ws)
                .into_iter()
                .flat_map(|s| s.records.iter_mut())
            {
                if stale(record) {
                    record.fail("터미널이 닫혀 종료 시점을 알 수 없습니다");
                }
            }
        })?;
    }
    Ok(store.read(|data| {
        let Some(space) = data.workspaces.get(ws) else {
            return json!({"enabled":false,"records":[]});
        };
        let records: Vec<Value> = space
            .records
            .iter()
            .rev()
            .map(|r| summary(r, &space.records))
            .collect();
        json!({"enabled":space.enabled,"records":records})
    }))
}

fn overlap(record: &Record, all: &[Record]) -> bool {
    let end = |r: &Record| r.ended_at.unwrap_or(i64::MAX);
    all.iter().any(|other| {
        other.id != record.id && other.started_at < end(record) && record.started_at < end(other)
    })
}

fn summary(r: &Record, all: &[Record]) -> Value {
    json!({"id":r.id,"title":r.title,"provider":r.provider,"state":r.state,"reason":r.reason,
        "started_at":r.started_at,"ended_at":r.ended_at,"reviewed_at":r.reviewed_at,"manual":r.manual(),
        "branch_changed":r.end_branch.as_ref().is_some_and(|b| *b != r.branch),"error_end":r.error_end,
        "overlap":overlap(r, all),"skipped":r.skipped})
}

fn find(store: &Store, ws: &str, id: &str) -> Result<(Record, bool), String> {
    store
        .read(|data| {
            let space = data.workspaces.get(ws)?;
            let record = space.records.iter().find(|r| r.id == id)?;
            Some((record.clone(), overlap(record, &space.records)))
        })
        .ok_or_else(|| "기록을 찾을 수 없습니다. 목록을 새로 고치세요.".into())
}

fn base(record: &Record, scope: &str) -> Result<String, String> {
    if scope == "since_review" {
        record
            .reviewed
            .clone()
            .ok_or_else(|| "아직 확인한 시점이 없습니다".into())
    } else {
        record
            .start
            .clone()
            .ok_or_else(|| "시작 시점이 없습니다".into())
    }
}

/// 생략한 범위는 `None`. 모르는 값은 `all`로 바꾸지 않고 거부한다.
fn scope_of(params: &Value) -> Result<Option<&str>, String> {
    match &params["scope"] {
        Value::Null => Ok(None),
        value => value
            .as_str()
            .filter(|scope| matches!(*scope, "all" | "since_review"))
            .map(Some)
            .ok_or_else(|| "비교 범위가 올바르지 않습니다".into()),
    }
}

fn show(key: &(String, String, String), shown: Option<Shown>) {
    let mut list = SHOWN.lock().unwrap_or_else(|error| error.into_inner());
    list.retain(|item| item.key != *key);
    list.extend(shown);
    let excess = list.len().saturating_sub(MAX_SHOWN);
    list.drain(..excess);
}

/// 화면에 보여 준 비교를 찾는다. 범위를 생략하면(review) 두 범위 모두에서 찾는다.
/// 종료된 기록은 고정된 종료 시점의 비교만 허용한다.
fn shown(record: &Record, ws: &str, scope: Option<&str>, token: &str) -> Result<Shown, String> {
    let usable = match record.state.as_str() {
        "active" | "ending" => true,
        "done" => record.end.as_deref() == Some(token),
        _ => false,
    };
    let list = SHOWN.lock().unwrap_or_else(|error| error.into_inner());
    list.iter()
        .rev()
        .find(|item| {
            usable
                && item.key.0 == ws
                && item.key.1 == record.id
                && item.target == token
                && scope.map_or(true, |scope| item.key.2 == scope)
        })
        .cloned()
        .ok_or_else(|| "화면의 비교가 만료되었습니다. 새로 고친 뒤 다시 시도하세요.".into())
}

async fn compare(
    store: &Store,
    run: &dyn Runner,
    ws: &str,
    params: &Value,
) -> Result<Value, String> {
    let scope = scope_of(params)?.unwrap_or("all");
    let (record, overlap) = find(store, ws, params["id"].as_str().unwrap_or_default())?;
    let key = (ws.to_owned(), record.id.clone(), scope.to_owned());
    show(&key, None);
    let mut result = json!({"id":record.id,"state":record.state,"overlap":overlap,"reviewed_at":record.reviewed_at,
        "skipped":record.skipped,"error_end":record.error_end,"active":record.state != "done"});
    match record.state.as_str() {
        "failed" => {
            result["status"] = json!("unavailable");
            result["reason"] = json!(record.reason);
            return Ok(result);
        }
        "capturing" => {
            result["status"] = json!("pending");
            return Ok(result);
        }
        _ => {}
    }
    let from = base(&record, scope)?;
    let (target, branch) = match (&record.end, &record.end_branch) {
        (Some(end), Some(branch)) if record.state == "done" => (end.clone(), branch.clone()),
        _ => match capture(run).await {
            Ok(snap) => (snap.tree, snap.branch),
            Err(error) => {
                result["status"] = json!("unavailable");
                result["reason"] = json!(format!("현재 시점을 수집하지 못했습니다 · {error}"));
                return Ok(result);
            }
        },
    };
    // 다른 브랜치와의 차이는 작업의 변경이 아니므로 파일 목록을 만들지 않는다.
    if branch != record.branch {
        result["status"] = json!("unavailable");
        result["reason"] = json!(OTHER_BRANCH);
        result["branch_changed"] = json!(true);
        return Ok(result);
    }
    match changes(run, &from, &target).await {
        Ok((files, truncated)) => {
            let paths = files
                .iter()
                .filter_map(|file| file["path"].as_str().map(str::to_owned))
                .collect();
            show(
                &key,
                Some(Shown {
                    key: key.clone(),
                    from,
                    target: target.clone(),
                    paths,
                    truncated,
                }),
            );
            result["status"] = json!("ready");
            result["token"] = json!(target);
            result["files"] = json!(files);
            result["truncated"] = json!(truncated);
            result["branch_changed"] = json!(false);
        }
        Err(error) => {
            result["status"] = json!("unavailable");
            result["reason"] = json!(error);
        }
    }
    Ok(result)
}

pub async fn action(state: &SshWindow, params: &Value) -> Result<Value, String> {
    let (host, project) = state.project(None).await?;
    let identity = state.notice_project(&host, &project).await?;
    let ws = identity["id"]
        .as_str()
        .ok_or("작업공간을 확인하지 못했습니다.")?
        .to_owned();
    let op = params["op"].as_str().unwrap_or_default();
    if op != "open" && params["workspace_id"].as_str() != Some(ws.as_str()) {
        return Err("작업공간이 바뀌었습니다. 변경 기록을 다시 여세요.".into());
    }
    let store = Store::new(&state.data_dir());
    let run = Remote::new(&host, &project);
    handle(&store, &run, &ws, op, params)
        .await
        .map(|mut value| {
            value["workspace_id"] = json!(ws);
            value["name"] = identity["name"].clone();
            value
        })
}

async fn handle(
    store: &Store,
    run: &dyn Runner,
    ws: &str,
    op: &str,
    params: &Value,
) -> Result<Value, String> {
    let id = params["id"].as_str().unwrap_or_default();
    match op {
        "open" => listing(store, ws),
        "settings" => {
            let enabled = params["enabled"] == true;
            if enabled {
                let output = run.run(PRELUDE.into(), None, 8192).await?;
                header(&output)?;
            }
            store.update(|data| {
                let space = data.workspaces.entry(ws.into()).or_default();
                space.enabled = enabled;
                if !enabled {
                    space.records.clear();
                }
            })?;
            listing(store, ws)
        }
        "start" => {
            let session = format!("manual:{}", uuid::Uuid::new_v4());
            live(&session, true);
            let title = params["title"]
                .as_str()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or("수동 기록");
            let started = begin(store, run, ws, &session, "manual", title.into()).await;
            live(&session, false);
            if started?.is_none() {
                return Err("이 작업공간의 작업 변경 기록이 꺼져 있습니다.".into());
            }
            listing(store, ws)
        }
        "end" => {
            let key = format!("op:{id}");
            live(&key, true);
            let ended = finish(store, run, ws, |r| r.id == id, false).await;
            live(&key, false);
            if !ended? {
                return Err("진행 중인 기록이 아닙니다. 목록을 새로 고치세요.".into());
            }
            listing(store, ws)
        }
        "compare" => compare(store, run, ws, params).await,
        "diff" => {
            let scope = scope_of(params)?.unwrap_or("all");
            let (record, _) = find(store, ws, id)?;
            let token = params["token"].as_str().unwrap_or_default();
            let path = params["path"].as_str().unwrap_or_default();
            let view = shown(&record, ws, Some(scope), token)?;
            if !view.paths.contains(path) {
                return Err("이 비교의 변경 파일이 아닙니다".into());
            }
            Ok(json!({"diff":patch(run, &view.from, &view.target, path).await?}))
        }
        "review" => {
            let scope = scope_of(params)?;
            let (record, _) = find(store, ws, id)?;
            let view = shown(
                &record,
                ws,
                scope,
                params["token"].as_str().unwrap_or_default(),
            )?;
            if view.truncated {
                return Err(
                    "변경 파일 중 일부만 표시되어 전체를 확인한 것으로 표시할 수 없습니다.".into(),
                );
            }
            let token = view.target;
            let at = now();
            let saved = store.record(ws, id, |record| {
                let allowed = matches!(record.state.as_str(), "active" | "ending")
                    || record.end.as_deref() == Some(token.as_str());
                if allowed {
                    record.reviewed = Some(token);
                    record.reviewed_at = Some(at);
                }
                allowed
            })?;
            if saved != Some(true) {
                return Err("이 기록에서 확인 시점을 저장할 수 없습니다.".into());
            }
            Ok(json!({"reviewed_at":at}))
        }
        _ => Err("지원하지 않는 변경 기록 작업입니다.".into()),
    }
}

#[cfg(test)]
#[path = "remote_task_changes_tests.rs"]
mod tests;
