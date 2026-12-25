//! 사용자가 선택한 때만 저장소를 바꾸는 작업: worktree 생성과 단일 파일 복구.
//!
//! 기존 파일을 덮어쓰지 않는다. 복구는 현재 파일을 Git 공용 디렉터리의 백업 폴더로 옮긴 뒤
//! 새 파일을 만들며, 그 사이 다른 내용이 생기면 멈춘다.

use super::super::{git, git_program, identify, is_link, read_file, rev_parse, Entry};
use super::*;
use std::fs;
use std::io::Write;
use std::process::{Command, Stdio};
use std::time::Instant;

/// 큰 저장소의 checkout은 조회보다 오래 걸린다.
const CHECKOUT_TIMEOUT: Duration = Duration::from_secs(300);
const BACKUPS: &str = "wincmux-restore-backups";
const CHANGED: &str = "현재 파일이 작업 종료 상태와 달라 복구하지 않았습니다";
const UNSAFE: &str = "링크나 하위 저장소가 포함된 경로는 복구할 수 없습니다";

/// 동시에 들어온 요청이 검사와 변경 사이에 끼어들지 않게 한다.
static ACTIONS: Mutex<()> = Mutex::new(());

fn exclusive() -> MutexGuard<'static, ()> {
    ACTIONS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `HEAD` 기준의 새 브랜치를 저장소의 형제 폴더 `<저장소>-<name>`에 만든다.
pub(super) fn worktree(db: &impl Database, workspace: &str, name: &str) -> Result<Value> {
    let root = local_root(&db.connection(), workspace)?
        .ok_or("worktree는 로컬 워크스페이스에서만 만들 수 있습니다")?;
    if !valid_name(name) {
        return Err("사용할 수 없는 worktree 이름입니다".into());
    }
    let _guard = exclusive();
    let top = PathBuf::from(plain(&identify(&root)?.root));
    let head = rev_parse(&top, &["--verify", "HEAD^{commit}"])
        .map_err(|_| "커밋이 있는 저장소에서만 worktree를 만들 수 있습니다")?;
    let (valid, _) = git(&top, &["check-ref-format", "--branch", name])?;
    if !valid {
        return Err("사용할 수 없는 브랜치 이름입니다".into());
    }
    let (listed, branches) = git(&top, &["for-each-ref", "--format=%(refname)", "refs/heads"])?;
    if !listed {
        return Err("브랜치 목록을 읽지 못했습니다".into());
    }
    // Windows의 ref 파일은 대소문자를 구분하지 않으며 `name/x`가 있으면 `name`을 만들 수 없다.
    let wanted = format!("refs/heads/{name}").to_lowercase();
    let below = format!("{wanted}/");
    if String::from_utf8_lossy(&branches)
        .lines()
        .map(str::to_lowercase)
        .any(|branch| branch == wanted || branch.starts_with(&below))
    {
        return Err("같은 이름의 브랜치가 이미 있습니다".into());
    }
    let (parent, folder) = top
        .parent()
        .zip(top.file_name().and_then(|folder| folder.to_str()))
        .ok_or("저장소 옆에 worktree 폴더를 만들 수 없습니다")?;
    let target = parent.join(format!("{folder}-{name}"));
    let path = target.to_str().ok_or("worktree 경로를 만들 수 없습니다")?;
    // 빈 폴더를 먼저 만들어 이름을 선점한다. 이미 무엇이든 있으면 실패한다.
    fs::create_dir(&target).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "같은 이름의 폴더나 파일이 이미 있습니다"
        } else {
            "worktree 폴더를 만들지 못했습니다"
        }
    })?;
    if let Err(error) = add_worktree(&top, name, path, &head) {
        // 비어 있을 때만 지워진다. 일부 checkout 결과와 브랜치는 사용자가 확인하도록 남긴다.
        let _ = fs::remove_dir(&target);
        return Err(error);
    }
    Ok(json!({"path": path, "branch": name}))
}

fn valid_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    !device
        && (1..=64).contains(&name.chars().count())
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !name.starts_with(['-', '.'])
        && !name.ends_with('.')
        && !name.ends_with(".lock")
        && !name.contains("..")
}

/// Git과 다른 도구가 받지 못하는 Windows verbatim 접두사를 뗀다.
fn plain(path: &str) -> String {
    match path.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => path.strip_prefix(r"\\?\").unwrap_or(path).to_string(),
    }
}

/// 저장소 hook은 실행하지 않는다. checkout filter(LFS 등)는 Git 설정을 그대로 따른다.
fn add_worktree(top: &Path, name: &str, path: &str, head: &str) -> Result<()> {
    let failed = "worktree를 만들지 못했습니다. 브랜치와 폴더 상태를 확인하세요";
    let mut command = Command::new(git_program());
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
        .args(["-c", "core.hooksPath=/dev/null"])
        .args(["worktree", "add", "--no-track", "-b", name, path, head])
        .current_dir(top)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let mut child = command.spawn().map_err(|_| failed)?;
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            return if status.success() {
                Ok(())
            } else {
                Err(failed.into())
            };
        }
        if started.elapsed() > CHECKOUT_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err(failed.into());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// 종료된 작업의 파일 하나를 `scope`의 기준(시작 또는 마지막 확인) 내용으로 되돌린다.
/// `token`은 사용자가 본 목록의 것이어야 하고, 현재 파일은 종료 상태와 같아야 한다.
pub(super) fn restore(
    db: &impl Database,
    workspace: &str,
    entry: i64,
    scope: &str,
    path: &str,
    token: &str,
) -> Result<Value> {
    let _guard = exclusive();
    let (root, end, old, new) = {
        let conn = db.connection();
        let state = task_state(&conn, workspace, entry)?;
        let run = run(&conn, workspace, entry)?.ok_or(STALE)?;
        if run.phase != "ended" || matches!(state.as_str(), "accepted" | "running" | "blocked") {
            return Err("종료된 작업만 복구할 수 있습니다".into());
        }
        let (_, base) = storage::get(&conn, entry, base_kind(scope))?.ok_or(STALE)?;
        let (saved, _) = storage::get(&conn, entry, &shown(scope))?.ok_or(STALE)?;
        let (_, end) = storage::get(&conn, entry, END)?.ok_or(STALE)?;
        // 진행 중에 본 목록이나 확인 시점이 바뀌기 전의 목록은 받지 않는다.
        if saved != token || storage::token(scope, &base, &end)? != token {
            return Err(STALE.into());
        }
        let root = local_root(&conn, workspace)?.ok_or(NOT_FOUND)?;
        let paths = BTreeSet::from([path]);
        let (before, after) = (base.load(&conn, &paths)?, end.load(&conn, &paths)?);
        // 목록에 표시되는 변경만 대상이다. 저장소와 브랜치 차이도 여기서 거부한다.
        if !compare(&before, &after)?.iter().any(|c| c.path == path) {
            return Err("File not found".into());
        }
        let old = before.files.get(path).cloned();
        let new = after.files.get(path).cloned();
        (root, after.identity, old, new)
    };
    if identify(&root)? != end {
        return Err("작업 폴더나 브랜치가 작업 종료 때와 다릅니다".into());
    }
    let top = PathBuf::from(&end.root);
    let target = safe_target(&top, path)?;
    check_current(&top, path, &target, new.as_deref())?;

    let backup = match &new {
        Some(expected) => Some(move_to_backup(&root, &top, path, &target, expected)?),
        None => None,
    };
    if let Some(text) = &old {
        if let Err(error) = create(&top, path, &target, text) {
            if let Some(backup) = &backup {
                put_back(backup, &target)?;
            }
            return Err(error);
        }
    }
    Ok(json!({"path": path, "backup": backup.map(|b| plain(&b.to_string_lossy()))}))
}

/// 저장소 안의 경로만 만든다. 있는 상위 항목은 링크가 아닌 일반 폴더여야 한다.
fn safe_target(top: &Path, path: &str) -> Result<PathBuf> {
    let parts: Vec<&str> = path.split('/').collect();
    let mut full = top.to_path_buf();
    for (index, part) in parts.iter().enumerate() {
        if matches!(*part, "" | "." | "..")
            || part.eq_ignore_ascii_case(".git")
            || part.contains(['\\', ':'])
        {
            return Err(UNSAFE.into());
        }
        full.push(part);
        match fs::symlink_metadata(&full) {
            Ok(meta) if is_link(&meta) => return Err(UNSAFE.into()),
            Ok(meta) if index + 1 < parts.len() => {
                if !meta.is_dir() || full.join(".git").exists() {
                    return Err(UNSAFE.into());
                }
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(CHANGED.into()),
        }
    }
    Ok(full)
}

fn check_current(top: &Path, path: &str, target: &Path, expected: Option<&str>) -> Result<()> {
    let matches = match expected {
        Some(expected) => {
            matches!(read_file(top, path), Entry::Text(text) if text == expected)
        }
        // 종료 때 없던 자리에는 폴더를 포함해 아무것도 없어야 한다.
        None => fs::symlink_metadata(target)
            .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound),
    };
    if matches {
        Ok(())
    } else {
        Err(CHANGED.into())
    }
}

/// 현재 파일을 백업 폴더로 옮긴다. 옮긴 내용이 예상과 다르면 제자리에 돌려놓는다.
fn move_to_backup(
    root: &Path,
    top: &Path,
    path: &str,
    target: &Path,
    expected: &str,
) -> Result<PathBuf> {
    let failed = "복구 전 백업을 만들지 못해 파일을 바꾸지 않았습니다";
    let common = rev_parse(root, &["--git-common-dir"])?;
    // 상대 경로 응답은 작업 폴더 기준이다.
    let base = fs::canonicalize(top.join(common)).map_err(|_| failed)?;
    let mut backup = base.join(BACKUPS);
    if fs::symlink_metadata(&backup).is_ok_and(|meta| is_link(&meta)) {
        return Err(failed.into());
    }
    backup.push(uuid::Uuid::new_v4().to_string());
    for part in path.split('/') {
        backup.push(part);
    }
    backup
        .parent()
        .ok_or(failed)
        .and_then(|dir| fs::create_dir_all(dir).map_err(|_| failed))?;
    fs::rename(target, &backup).map_err(|_| failed)?;
    if fs::read(&backup).ok().as_deref() != Some(expected.as_bytes()) {
        put_back(&backup, target)?;
        return Err(CHANGED.into());
    }
    Ok(backup)
}

/// 그 자리에 새 항목이 생겼으면 덮어쓰지 않고 백업 위치를 알린다.
fn put_back(backup: &Path, target: &Path) -> Result<()> {
    if fs::symlink_metadata(target).is_err() && fs::rename(backup, target).is_ok() {
        return Ok(());
    }
    let kept = plain(&backup.to_string_lossy());
    Err(format!("파일을 제자리에 돌려놓지 못했습니다. 백업 위치: {kept}").into())
}

/// 없는 상위 폴더를 만들고 새 파일을 쓴다. 이미 파일이 있으면 실패한다.
fn create(top: &Path, path: &str, target: &Path, text: &str) -> Result<()> {
    let failed = "복구할 파일을 쓰지 못했습니다";
    fs::create_dir_all(target.parent().ok_or(failed)?).map_err(|_| failed)?;
    safe_target(top, path)?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map_err(|_| failed)?;
    if file
        .write_all(text.as_bytes())
        .and_then(|_| file.sync_all())
        .is_err()
    {
        drop(file);
        // 방금 이 함수가 만든 파일이다.
        let _ = fs::remove_file(target);
        return Err(failed.into());
    }
    Ok(())
}

#[cfg(test)]
#[path = "actions_tests.rs"]
mod tests;
