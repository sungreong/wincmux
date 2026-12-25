//! 요청 전후의 작업 폴더를 비교하는 로컬 snapshot engine.
//!
//! 저장소의 index, ref, 파일은 바꾸지 않는다. Git은 목록과 식별 정보 조회에만 쓰고,
//! 파일 내용은 직접 읽어 비교한다. 오류 메시지에는 경로와 내용을 넣지 않는다.

mod diff;
mod filter;
pub(crate) mod lifecycle;
pub mod service;
pub(crate) mod storage;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant, UNIX_EPOCH};

const VERSION: u32 = 1;
const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FILES: usize = 20_000;
const MAX_GIT_OUTPUT: u64 = 8 * 1024 * 1024;
const GIT_TIMEOUT: Duration = Duration::from_secs(20);

/// 파일 원문을 담고 있으므로 `Debug`를 구현하지 않는다.
#[derive(Clone, Serialize, Deserialize)]
pub struct Snapshot {
    version: u32,
    identity: Identity,
    files: BTreeMap<String, String>,
    /// 내용을 모르는 경로. `/`로 끝나면 그 아래 전체다.
    excluded: BTreeSet<String>,
    /// 목록에 있었지만 제외 규칙이나 읽기 실패로 수집하지 않은 파일 수.
    pub skipped: usize,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Identity {
    root: String,
    git_dir: String,
    git_dir_created: Option<u64>,
    /// branch ref. detached HEAD이면 `detached:<commit>`.
    branch: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Change {
    pub path: String,
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
    pub diff: String,
}

pub fn capture(root: &Path) -> Result<Snapshot, String> {
    let identity = identify(root)?;
    let top = PathBuf::from(&identity.root);
    // 두 목록은 서로 의존하지 않으므로 동시에 조회해 대기 시간을 줄인다.
    let (listed, ignored) = std::thread::scope(|scope| {
        let ignored = scope.spawn(|| list(&top, &["--others", "--ignored", "--directory"]));
        let listed = list(&top, &["--cached", "--others"]);
        (listed, ignored.join())
    });
    let listed = listed?;
    let ignored = ignored.map_err(|_| "Git 파일 목록을 읽지 못했습니다")??;
    if listed.len() > MAX_FILES {
        return Err("작업 폴더의 파일 수가 수집 한도를 넘었습니다".into());
    }

    let mut snapshot = Snapshot {
        version: VERSION,
        identity,
        files: BTreeMap::new(),
        excluded: ignored.iter().filter_map(|raw| utf8(raw)).collect(),
        skipped: 0,
    };
    let mut total = 0;
    for raw in &listed {
        let Some(path) = utf8(raw) else {
            snapshot.skipped += 1;
            continue;
        };
        match read_file(&top, &path) {
            Entry::Missing => {}
            Entry::Excluded => {
                snapshot.skipped += 1;
                snapshot.excluded.insert(path);
            }
            Entry::Text(text) => {
                total += text.len() as u64;
                if total > MAX_TOTAL_BYTES {
                    return Err("작업 폴더의 전체 크기가 수집 한도를 넘었습니다".into());
                }
                snapshot.files.insert(path, text);
            }
        }
    }
    if identify(&top)? != snapshot.identity {
        return Err("수집 중 브랜치나 저장소가 바뀌었습니다".into());
    }
    Ok(snapshot)
}

pub fn compare(before: &Snapshot, after: &Snapshot) -> Result<Vec<Change>, String> {
    if before.version != VERSION || after.version != VERSION {
        return Err("지원하지 않는 snapshot 버전입니다".into());
    }
    let (old, new) = (&before.identity, &after.identity);
    if old.root != new.root
        || old.git_dir != new.git_dir
        || old.git_dir_created != new.git_dir_created
    {
        return Err("작업 폴더나 저장소가 달라 비교할 수 없습니다".into());
    }
    if old.branch != new.branch {
        return Err("브랜치가 달라 비교할 수 없습니다".into());
    }

    let paths: BTreeSet<&String> = before.files.keys().chain(after.files.keys()).collect();
    let mut changes = Vec::new();
    for path in paths {
        let old = before.files.get(path);
        let new = after.files.get(path);
        // 한쪽에서 제외된 파일은 추가나 삭제로 추정하지 않는다.
        let status = match (old, new) {
            (Some(old), Some(new)) if old != new => "M",
            (Some(_), None) if !after.excludes(path) => "D",
            (None, Some(_)) if !before.excludes(path) => "A",
            _ => continue,
        };
        let diff = diff::unified(path, old.map(String::as_str), new.map(String::as_str));
        changes.push(Change {
            path: path.clone(),
            status: status.to_string(),
            additions: diff.additions,
            deletions: diff.deletions,
            diff: diff.text,
        });
    }
    Ok(changes)
}

impl Snapshot {
    fn excludes(&self, path: &str) -> bool {
        self.excluded.contains(path)
            || path
                .match_indices('/')
                .any(|(end, _)| self.excluded.contains(&path[..=end]))
    }
}

fn utf8(raw: &[u8]) -> Option<String> {
    let path = std::str::from_utf8(raw).ok()?;
    (!path.chars().any(char::is_control)).then(|| path.to_string())
}

fn identify(root: &Path) -> Result<Identity, String> {
    // Git searches ancestors by default. Never enumerate a parent repository
    // when only its subfolder has opted in (including a nested temp folder).
    if !root.join(".git").exists() {
        return Err("Git 저장소 루트에서만 변경을 기록할 수 있습니다".into());
    }
    // 프로세스 생성이 느린 환경을 위해 두 경로를 한 번에 묻는다.
    let paths = rev_parse(root, &["--show-toplevel", "--absolute-git-dir"])?;
    let Some((top, git_dir)) = paths
        .split_once('\n')
        .filter(|(_, git_dir)| !git_dir.contains('\n'))
    else {
        return Err("Git 작업 폴더를 확인할 수 없습니다".into());
    };
    if fs::canonicalize(root)
        .ok()
        .zip(fs::canonicalize(top).ok())
        .is_none_or(|(a, b)| a != b)
    {
        return Err("작업공간과 Git 저장소 루트가 다릅니다".into());
    }
    let canonical = |path: &str| {
        fs::canonicalize(path)
            .ok()
            .and_then(|path| path.to_str().map(str::to_string))
            .ok_or_else(|| "작업 폴더를 확인할 수 없습니다".to_string())
    };
    let git_dir = canonical(git_dir)?;
    let git_dir_created = fs::metadata(&git_dir)
        .and_then(|meta| meta.created())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|time| time.as_nanos() as u64);
    let branch = match read_head(Path::new(&git_dir)) {
        Some(branch) => branch,
        None => query_head(root)?,
    };
    Ok(Identity {
        root: canonical(top)?,
        git_dir,
        git_dir_created,
        branch,
    })
}

/// Git 실행 없이 HEAD를 읽는다. 예상한 형식이 아니면 `None`이며 Git에 다시 묻는다.
fn read_head(git_dir: &Path) -> Option<String> {
    let path = git_dir.join("HEAD");
    let metadata = fs::symlink_metadata(&path).ok()?;
    if is_link(&metadata) || !metadata.is_file() || metadata.len() > 4096 {
        return None;
    }
    let head = fs::read_to_string(path).ok()?;
    let head = head.trim_end_matches(['\r', '\n']);
    if let Some(name) = head.strip_prefix("ref: ") {
        // reftable 저장소의 HEAD 파일은 실제 branch 대신 `.invalid`를 담는다.
        let usable = name.starts_with("refs/")
            && name != "refs/heads/.invalid"
            && !name.chars().any(|c| c.is_control() || c == ' ');
        return usable.then(|| name.to_string());
    }
    (matches!(head.len(), 40 | 64) && head.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| format!("detached:{head}"))
}

fn query_head(root: &Path) -> Result<String, String> {
    let (on_branch, name) = git(root, &["symbolic-ref", "-q", "HEAD"])?;
    Ok(if on_branch {
        String::from_utf8_lossy(&name).trim_end().to_string()
    } else {
        format!("detached:{}", rev_parse(root, &["HEAD"])?)
    })
}

fn rev_parse(root: &Path, arguments: &[&str]) -> Result<String, String> {
    let mut args = vec!["rev-parse"];
    args.extend_from_slice(arguments);
    let (success, output) = git(root, &args)?;
    let value = String::from_utf8(output)
        .ok()
        .map(|value| value.trim_end_matches(['\r', '\n']).to_string())
        .filter(|value| success && !value.is_empty());
    value.ok_or_else(|| "Git 작업 폴더를 확인할 수 없습니다".into())
}

fn list(top: &Path, select: &[&str]) -> Result<BTreeSet<Vec<u8>>, String> {
    let mut args = vec!["ls-files", "-z", "--exclude-standard"];
    args.extend_from_slice(select);
    let (success, output) = git(top, &args)?;
    if !success {
        return Err("Git 파일 목록을 읽지 못했습니다".into());
    }
    Ok(output
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(<[u8]>::to_vec)
        .collect())
}

fn git_program() -> &'static Path {
    static PROGRAM: OnceLock<PathBuf> = OnceLock::new();
    PROGRAM.get_or_init(|| {
        #[cfg(windows)]
        if let Some(found) =
            std::env::var_os("PATH").and_then(|path| real_git(std::env::split_paths(&path)))
        {
            return found;
        }
        PathBuf::from("git")
    })
}

/// Git for Windows의 `cmd`·`bin`에 있는 git.exe는 실제 git을 자식으로 띄우는 shim이다.
/// shim만 종료하면 자식이 남고 프로세스도 하나 더 들기 때문에 실제 실행 파일을 고른다.
#[cfg(windows)]
fn real_git(dirs: impl Iterator<Item = PathBuf>) -> Option<PathBuf> {
    let found = dirs
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("git.exe"))
        .find(|path| path.is_file())?;
    let dir = found.parent()?;
    let shim = dir
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("cmd") || name.eq_ignore_ascii_case("bin"));
    let real = dir.parent().filter(|_| shim).and_then(|root| {
        ["mingw64", "clangarm64", "mingw32"]
            .iter()
            .map(|arch| root.join(arch).join("bin").join("git.exe"))
            .find(|path| path.is_file())
    });
    Some(real.unwrap_or(found))
}

/// 읽기 전용 Git 명령을 실행하고 (성공 여부, stdout)을 돌려준다.
fn git(root: &Path, args: &[&str]) -> Result<(bool, Vec<u8>), String> {
    let failed = || "Git을 실행하지 못했습니다".to_string();
    let mut command = Command::new(git_program());
    // 상속된 GIT_* 값이 대상 저장소를 바꾸거나 trace 파일을 만들지 못하게 한다.
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            command.env_remove(key);
        }
    }
    command
        .args(["--no-pager", "-c", "core.fsmonitor=false"])
        .args(["-c", "core.untrackedCache=false"])
        .args(args)
        .current_dir(root)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let mut child = command.spawn().map_err(|_| failed())?;
    let stdout = child.stdout.take().ok_or_else(failed)?;
    let reader = std::thread::spawn(move || {
        let mut output = Vec::new();
        stdout
            .take(MAX_GIT_OUTPUT + 1)
            .read_to_end(&mut output)
            .map(|_| output)
    });
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|_| failed())? {
            break status;
        }
        if started.elapsed() > GIT_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Git 조회 시간이 초과되었습니다".into());
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let output = reader.join().map_err(|_| failed())?.map_err(|_| failed())?;
    if output.len() as u64 > MAX_GIT_OUTPUT {
        return Err("Git 파일 목록이 수집 한도를 넘었습니다".into());
    }
    Ok((status.success(), output))
}

enum Entry {
    Missing,
    Excluded,
    Text(String),
}

fn read_file(top: &Path, path: &str) -> Entry {
    if path.ends_with('/') || filter::excluded_path(path) {
        return Entry::Excluded;
    }
    let mut full = top.to_path_buf();
    let mut metadata = None;
    for part in path.split('/') {
        if matches!(part, "" | "." | "..") || part.contains(['\\', ':']) {
            return Entry::Excluded;
        }
        full.push(part);
        match fs::symlink_metadata(&full) {
            Ok(found) if is_link(&found) => return Entry::Excluded,
            Ok(found) => metadata = Some(found),
            Err(error) => return unreadable(error.kind()),
        }
    }
    match metadata {
        // 파일이 폴더로 바뀌면 삭제다. 하위 저장소는 내용을 모르는 것으로 둔다.
        Some(found) if found.is_dir() && !full.join(".git").exists() => Entry::Missing,
        Some(found) if found.is_file() && found.len() <= MAX_FILE_BYTES => read_text(&full),
        _ => Entry::Excluded,
    }
}

fn read_text(path: &Path) -> Entry {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    // 검사 뒤 링크로 바뀌어도 따라가지 않는다 (FILE_FLAG_OPEN_REPARSE_POINT).
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, 0x0020_0000);
    let file = match options.open(path) {
        Ok(file) => file,
        Err(error) => return unreadable(error.kind()),
    };
    if !file.metadata().is_ok_and(|meta| !is_link(&meta)) {
        return Entry::Excluded;
    }
    let mut bytes = Vec::new();
    if file
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .is_err()
        || bytes.len() as u64 > MAX_FILE_BYTES
    {
        return Entry::Excluded;
    }
    filter::safe_text(bytes).map_or(Entry::Excluded, Entry::Text)
}

fn unreadable(kind: ErrorKind) -> Entry {
    match kind {
        ErrorKind::NotFound | ErrorKind::NotADirectory => Entry::Missing,
        _ => Entry::Excluded,
    }
}

fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_REPARSE_POINT: symlink, junction 등.
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}
