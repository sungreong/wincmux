//! 요청별 변경 기록: agent hook 연결, 저장, 내부 RPC.
//!
//! 요청은 기존 `input_history.id`(entry_id)로만 찾고, 비교 대상 폴더는 워크스페이스에 등록된
//! 로컬 경로뿐이다. 그 경로가 Git 최상위가 아니면 상위 저장소 전체를 읽게 되므로 거부한다.
//! capture와 compare는 DB 잠금 밖에서 한다.

use super::storage::{self, Stored, END, REVIEWED, START};
use super::{capture, compare, Snapshot};
use crate::store::{text, Result};
use crate::task_history::Turn;
use rusqlite::{params, types::FromSql, Connection, OptionalExtension, Params};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

const NOT_FOUND: &str = "Task not found";
const STALE: &str = "변경 목록이 바뀌었습니다. 목록을 다시 불러오세요";
const OPEN: &str = "('accepted','running','blocked')";
/// hook 제한 시간(3초) 안에 응답하도록 capture를 기다리는 최대 시간.
const HOOK_LIMIT: Duration = Duration::from_millis(1600);

pub trait Database: Send + Sync + 'static {
    fn connection(&self) -> MutexGuard<'_, Connection>;
}

impl Database for Mutex<Connection> {
    fn connection(&self) -> MutexGuard<'_, Connection> {
        self.lock().unwrap()
    }
}

pub fn rpc(db: &impl Database, method: &str, p: &Value) -> Result<Value> {
    let workspace = text(p, "workspace_id")?;
    if method == "task_changes.settings" {
        return settings(&db.connection(), workspace, p);
    }
    if method == "task_changes.worktree" {
        return actions::worktree(db, workspace, text(p, "name")?);
    }
    let entry = p["entry_id"].as_i64().ok_or(NOT_FOUND)?;
    if method == "task_changes.summary" {
        return summary(db, workspace, entry);
    }
    let scope = match p["scope"].as_str() {
        None | Some("all") => "all",
        Some("since_review") => "since_review",
        _ => return Err("missing or invalid scope".into()),
    };
    match method {
        "task_changes.list" => list(db, workspace, entry, scope),
        "task_changes.diff" => {
            let (token, path) = (text(p, "token")?, text(p, "path")?);
            diff(&db.connection(), workspace, entry, scope, token, path)
        }
        "task_changes.review" => review(&db.connection(), workspace, entry, text(p, "token")?),
        "task_changes.restore" => {
            let (token, path) = (text(p, "token")?, text(p, "path")?);
            actions::restore(db, workspace, entry, scope, path, token)
        }
        _ => Err(format!("unknown method: {method}").into()),
    }
}

/// agent hook에서 호출한다. 실패는 기록 상태로만 남기고 hook 처리에 전파하지 않는다.
pub fn hook<D: Database>(db: &Arc<D>, turn: Turn, event: &str) {
    let kind = match event {
        "UserPromptSubmit" => START,
        "Stop" | "StopFailure" => END,
        _ => return,
    };
    if turn.conversation_id.is_empty() || turn.turn_id.is_empty() {
        return;
    }
    let prepared = prepare(&db.connection(), turn, kind);
    if let Ok(Some((entry, root))) = prepared {
        schedule(db, entry, root, kind);
    }
}

fn one<T: FromSql>(db: &Connection, sql: &str, p: impl Params) -> Result<Option<T>> {
    Ok(db.query_row(sql, p, |row| row.get(0)).optional()?)
}

fn settings(db: &Connection, workspace: &str, p: &Value) -> Result<Value> {
    let local = local_root(db, workspace)?.is_some();
    match &p["enabled"] {
        Value::Null => {}
        Value::Bool(true) if !local => {
            return Err("변경 기록은 로컬 워크스페이스에서만 사용할 수 있습니다".into())
        }
        Value::Bool(enabled) => {
            let tx = db.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO task_change_settings(workspace_id,enabled) VALUES(?1,?2)
                 ON CONFLICT(workspace_id) DO UPDATE SET enabled=excluded.enabled",
                params![workspace, enabled],
            )?;
            if !enabled {
                storage::clear(&tx, workspace)?;
            }
            tx.commit()?;
        }
        _ => return Err("missing or invalid enabled".into()),
    }
    Ok(json!({"enabled": enabled(db, workspace)?}))
}

fn enabled(db: &Connection, workspace: &str) -> Result<bool> {
    let sql = "SELECT enabled FROM task_change_settings WHERE workspace_id=?";
    Ok(one(db, sql, [workspace])?.unwrap_or(false))
}

/// 로컬 워크스페이스의 등록 경로. 원격이면 `None`.
fn local_root(db: &Connection, workspace: &str) -> Result<Option<PathBuf>> {
    let path: String = one(db, "SELECT path FROM workspaces WHERE id=?", [workspace])?
        .ok_or("workspace not found")?;
    Ok((!workspace.starts_with("remote:")).then(|| PathBuf::from(path)))
}

/// 보이는 요청의 작업 상태. 다른 워크스페이스, 숨김, 없는 요청은 구분하지 않는다.
fn task_state(db: &Connection, workspace: &str, entry: i64) -> Result<String> {
    let sql = "SELECT COALESCE(task_state,'') FROM input_history WHERE id=?1 AND workspace_id=?2
               AND hidden_by IS NULL AND workspace_id NOT LIKE 'remote:%'";
    Ok(one(db, sql, params![entry, workspace])?.ok_or(NOT_FOUND)?)
}

fn phase(db: &Connection, entry: i64) -> Result<Option<String>> {
    one(
        db,
        "SELECT phase FROM task_change_runs WHERE entry_id=?",
        [entry],
    )
}

struct Run {
    session_id: String,
    phase: String,
    reason: Option<String>,
    overlap: bool,
    reviewed_at: Option<i64>,
}

fn run(db: &Connection, workspace: &str, entry: i64) -> Result<Option<Run>> {
    let sql = "SELECT phase,reason,overlap,reviewed_at,session_id FROM task_change_runs
               WHERE entry_id=?1 AND workspace_id=?2";
    let row = |row: &rusqlite::Row| {
        let (phase, reason, overlap, reviewed_at) =
            (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?);
        Ok(Run {
            session_id: row.get(4)?,
            phase,
            reason,
            overlap,
            reviewed_at,
        })
    };
    Ok(db
        .query_row(sql, params![entry, workspace], row)
        .optional()?)
}

fn view(status: &str, reason: Option<&str>, run: Option<&Run>, active: bool) -> Value {
    let mut value = json!({
        "status": status, "active": active, "overlap": run.is_some_and(|run| run.overlap),
        "skipped": 0, "reviewed_at": run.and_then(|run| run.reviewed_at), "token": "", "files": []
    });
    if let Some(reason) = reason {
        value["reason"] = json!(reason);
    }
    value
}

fn shown(scope: &str) -> String {
    format!("shown:{scope}")
}

fn base_kind(scope: &str) -> &'static str {
    if scope == "all" {
        START
    } else {
        REVIEWED
    }
}

enum Plan {
    Done(Value),
    Frozen(Run, Stored, Stored),
    Live(Run, Stored, PathBuf),
}

fn plan(db: &Connection, workspace: &str, entry: i64, scope: &str) -> Result<Plan> {
    let state = task_state(db, workspace, entry)?;
    let open = matches!(state.as_str(), "accepted" | "running" | "blocked");
    let on = enabled(db, workspace)?;
    let Some(run) = run(db, workspace, entry)?.filter(|_| on) else {
        let reason = if on {
            "이 요청은 변경 기록이 없습니다"
        } else {
            "이 워크스페이스는 변경 기록이 꺼져 있습니다"
        };
        return Ok(Plan::Done(view("unavailable", Some(reason), None, false)));
    };
    let done = |status, reason: Option<&str>, active| -> Result<Plan> {
        Ok(Plan::Done(view(status, reason, Some(&run), active)))
    };
    let live = run.phase == "active";
    match run.phase.as_str() {
        "starting" => return done("pending", None, open),
        "ending" => return done("pending", None, false),
        "failed" => return done("unavailable", run.reason.as_deref(), false),
        // 정상 종료 hook은 상태를 바꾼 직후 종료 시점을 수집한다.
        _ if live && matches!(state.as_str(), "ended" | "error") => {
            return done("pending", None, false)
        }
        _ if live && !open => {
            return done(
                "unavailable",
                Some("작업 종료 시점을 수집하지 못했습니다"),
                false,
            )
        }
        _ => {}
    }
    let Some((_, base)) = storage::get(db, entry, base_kind(scope))? else {
        let reason = if scope == "all" {
            "시작 시점 기록이 없습니다"
        } else {
            "확인한 시점이 없습니다"
        };
        return done("unavailable", Some(reason), live);
    };
    if live {
        let root = local_root(db, workspace)?.ok_or(NOT_FOUND)?;
        return Ok(Plan::Live(run, base, root));
    }
    match storage::get(db, entry, END)? {
        Some((_, end)) => Ok(Plan::Frozen(run, base, end)),
        None => done("unavailable", Some("종료 시점 기록이 없습니다"), false),
    }
}

/// 저장된 두 시점에서 달라진 파일의 내용만 불러온다. 읽기 전용이다.
fn load_changed(db: &Connection, base: &Stored, after: &Stored) -> Result<(Snapshot, Snapshot)> {
    let changed = base.changed(after);
    Ok((base.load(db, &changed)?, after.load(db, &changed)?))
}

/// 외부(MCP)에 주는 숫자와 상태만의 요약. 경로, 내용, token, 사유는 담지 않는다.
/// snapshot 저장이나 확인 시점 갱신을 하지 않으며 진행 중인 작업은 새로 수집하지 않는다.
fn summary(db: &impl Database, workspace: &str, entry: i64) -> Result<Value> {
    let counted = |status: &str, active: bool, overlap: bool, counts: Option<[usize; 4]>| {
        let at = |i: usize| counts.map(|counts| counts[i]);
        json!({"status":status,"active":active,"overlap":overlap,
            "file_count":at(0),"additions":at(1),"deletions":at(2),"skipped":at(3)})
    };
    // 원격 요청은 수집하지 않는다. 소유와 숨김 확인은 호출자의 task_status가 먼저 한다.
    if workspace.starts_with("remote:") {
        return Ok(counted("unavailable", false, false, None));
    }
    let (overlap, before, now) = {
        let conn = db.connection();
        match plan(&conn, workspace, entry, "all")? {
            Plan::Done(view) => {
                let status = view["status"].as_str().unwrap_or("unavailable");
                let (active, overlap) = (view["active"] == true, view["overlap"] == true);
                return Ok(counted(status, active, overlap, None));
            }
            Plan::Live(run, ..) => return Ok(counted("pending", true, run.overlap, None)),
            Plan::Frozen(run, base, end) => {
                let (before, now) = load_changed(&conn, &base, &end)?;
                (run.overlap, before, now)
            }
        }
    };
    let Ok(changes) = compare(&before, &now) else {
        return Ok(counted("unavailable", false, overlap, None));
    };
    // 바이너리처럼 줄 수가 없는 항목은 합계에서 0으로 센다.
    let mut counts = [changes.len(), 0, 0, now.skipped];
    for change in &changes {
        let lines = json!([change.additions, change.deletions]);
        counts[1] += lines[0].as_u64().unwrap_or(0) as usize;
        counts[2] += lines[1].as_u64().unwrap_or(0) as usize;
    }
    Ok(counted("ready", false, overlap, Some(counts)))
}

/// 진행 중이면 시작(또는 확인 시점)부터 현재까지, 끝났으면 종료 시점까지 비교한다.
/// 보여 준 대상 snapshot은 `shown:<scope>`에 남겨 token으로 diff와 확인 처리에 쓴다.
fn list(db: &impl Database, workspace: &str, entry: i64, scope: &str) -> Result<Value> {
    for _ in 0..3 {
        let (run, base, current, after) = match plan(&db.connection(), workspace, entry, scope)? {
            Plan::Done(value) => return Ok(value),
            Plan::Frozen(run, base, end) => (run, base, None, end),
            Plan::Live(run, base, root) => match capture_at(&root) {
                Ok(snapshot) => {
                    let stored = Stored::of(&snapshot);
                    (run, base, Some(snapshot), stored)
                }
                Err(reason) => return Ok(view("unavailable", Some(&reason), Some(&run), true)),
            },
        };
        let live = current.is_some();
        let token = storage::token(scope, &base, &after)?;
        let (before, now, marks) = {
            let conn = db.connection();
            let expected = if live { "active" } else { "ended" };
            if phase(&conn, entry)?.as_deref() != Some(expected) {
                continue;
            }
            let tx = conn.unchecked_transaction()?;
            let kind = shown(scope);
            match &current {
                Some(snapshot) => {
                    storage::save(&tx, entry, &kind, &token, snapshot, &after, Some(&base))?
                }
                None => storage::put(&tx, entry, &kind, &token, &after)?,
            }
            let (before, now) = load_changed(&tx, &base, &after)?;
            let marks = evidence::marks(&tx, entry)?;
            tx.commit()?;
            (before, now, marks)
        };
        let changes = match compare(&before, &now) {
            Ok(changes) => changes,
            Err(reason) => return Ok(view("unavailable", Some(&reason), Some(&run), live)),
        };
        let files: Vec<Value> = changes
            .iter()
            .map(|c| {
                let (evidence, concurrent) = marks.of(&c.path);
                json!({"path":c.path,"status":c.status,"additions":c.additions,"deletions":c.deletions,
                    "evidence":evidence,"concurrent_edit":concurrent})
            })
            .collect();
        return Ok(json!({
            "status":"ready","active":live,"overlap":run.overlap,"skipped":after.skipped,
            "reviewed_at":run.reviewed_at,"session_id":run.session_id,"token":token,"files":files
        }));
    }
    Err("작업 상태가 계속 바뀌어 변경 목록을 만들지 못했습니다".into())
}

fn diff(
    db: &Connection,
    ws: &str,
    entry: i64,
    scope: &str,
    token: &str,
    path: &str,
) -> Result<Value> {
    task_state(db, ws, entry)?;
    run(db, ws, entry)?.ok_or(STALE)?;
    let (_, base) = storage::get(db, entry, base_kind(scope))?.ok_or(STALE)?;
    let (saved, after) = storage::get(db, entry, &shown(scope))?.ok_or(STALE)?;
    if saved != token || storage::token(scope, &base, &after)? != token {
        return Err(STALE.into());
    }
    let paths = BTreeSet::from([path]);
    let (before, after) = (base.load(db, &paths)?, after.load(db, &paths)?);
    let change = compare(&before, &after)?
        .into_iter()
        .find(|change| change.path == path)
        .ok_or("File not found")?;
    Ok(json!({"diff": change.diff}))
}

/// token이 가리키는 표시 snapshot을 확인 시점으로 저장한다. 그 뒤 바뀐 내용은 포함하지 않는다.
fn review(db: &Connection, workspace: &str, entry: i64, token: &str) -> Result<Value> {
    task_state(db, workspace, entry)?;
    let tx = db.unchecked_transaction()?;
    run(&tx, workspace, entry)?.ok_or(STALE)?;
    let sql = "SELECT meta FROM task_change_snapshots
               WHERE entry_id=?1 AND kind LIKE 'shown:%' AND token=?2 LIMIT 1";
    let meta: String = one(&tx, sql, params![entry, token])?.ok_or(STALE)?;
    let now = chrono::Utc::now().timestamp_millis();
    storage::put(&tx, entry, REVIEWED, token, &serde_json::from_str(&meta)?)?;
    let sql = "UPDATE task_change_runs SET reviewed_at=?2 WHERE entry_id=?1";
    tx.execute(sql, params![entry, now])?;
    tx.commit()?;
    Ok(json!({"reviewed_at": now}))
}

fn capture_at(root: &Path) -> std::result::Result<Snapshot, String> {
    // capture validates the root before reading any files and checks it again at the end.
    capture(root)
}

/// 이 hook과 정확히 하나만 일치하는 요청.
fn find(db: &Connection, t: Turn, condition: &str) -> Result<Option<i64>> {
    let sql = format!(
        "SELECT id FROM input_history WHERE workspace_id=?1 AND session_id=?2 AND provider=?3
           AND conversation_id=?4 AND turn_id=?5 AND {condition} LIMIT 2"
    );
    let p = params![
        t.workspace_id,
        t.session_id,
        t.provider,
        t.conversation_id,
        t.turn_id
    ];
    let ids: Vec<i64> = db
        .prepare_cached(&sql)?
        .query_map(p, |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(match ids.as_slice() {
        [id] => Some(*id),
        _ => None,
    })
}

/// 수집할 요청을 고른다. 시작은 이 hook이 accepted로 만든 행 하나만, 종료는 진행 중인 기록만.
fn prepare(db: &Connection, turn: Turn, kind: &str) -> Result<Option<(i64, PathBuf)>> {
    let Some(root) = local_root(db, turn.workspace_id)? else {
        return Ok(None);
    };
    if kind == END {
        let Some(entry) = find(db, turn, "1")? else {
            return Ok(None);
        };
        let sql = "UPDATE task_change_runs SET phase=CASE phase WHEN 'active' THEN 'ending' ELSE phase END
                   WHERE entry_id=? AND phase IN ('starting','active')";
        return Ok((db.execute(sql, [entry])? > 0).then_some((entry, root)));
    }
    if !enabled(db, turn.workspace_id)? {
        return Ok(None);
    }
    let Some(entry) = find(db, turn, "task_state='accepted' AND hidden_by IS NULL")? else {
        return Ok(None);
    };
    let tx = db.unchecked_transaction()?;
    if phase(&tx, entry)?.is_some() {
        return Ok(None);
    }
    // 같은 워크스페이스에서 겹친 요청은 양쪽 모두 표시한다.
    let others = tx.execute(
        &format!(
            "UPDATE task_change_runs SET overlap=1
             WHERE workspace_id=?1 AND phase IN ('starting','active','ending')
               AND entry_id IN (SELECT id FROM input_history WHERE task_state IN {OPEN})"
        ),
        [turn.workspace_id],
    )?;
    let now = chrono::Utc::now().timestamp_millis();
    tx.execute(
        "INSERT INTO task_change_runs(entry_id,workspace_id,session_id,phase,overlap,started_at)
         VALUES(?1,?2,?3,'starting',?4,?5)",
        params![entry, turn.workspace_id, turn.session_id, others > 0, now],
    )?;
    tx.commit()?;
    Ok(Some((entry, root)))
}

/// 시점이 중요한 capture를 worker에서 실행하고 `HOOK_LIMIT`까지만 기다린다. 늦게 끝난 결과는
/// 다른 시점이므로 버린다. 제때 끝났다면 저장은 hook 응답 뒤 별도 thread에서 한다.
fn schedule<D: Database>(db: &Arc<D>, entry: i64, root: PathBuf, kind: &'static str) {
    let (phases, late) = if kind == START {
        ("('starting')", "시작 시점 수집 시간이 초과되었습니다")
    } else {
        (
            "('starting','ending')",
            "종료 시점 수집 시간이 초과되었습니다",
        )
    };
    let (send, receive) = std::sync::mpsc::channel();
    let worker = std::thread::Builder::new().name("task-changes".into());
    let captured = worker
        .spawn(move || send.send(capture_at(&root)))
        .ok()
        .and_then(|_| receive.recv_timeout(HOOK_LIMIT).ok());
    let db = db.clone();
    let Some(result) = captured else {
        let _ = fail(&db.connection(), entry, phases, late);
        return;
    };
    let saver = std::thread::Builder::new().name("task-changes-save".into());
    let _ = saver.spawn(move || {
        let conn = db.connection();
        if let Err(error) = store(&conn, entry, kind, phases, result) {
            let _ = fail(&conn, entry, phases, &error.to_string());
        }
        if kind == END {
            let _ = storage::prune(&conn);
        }
    });
}

fn store(
    conn: &Connection,
    entry: i64,
    kind: &str,
    phases: &str,
    result: std::result::Result<Snapshot, String>,
) -> Result<()> {
    let snapshot = result?;
    let tx = conn.unchecked_transaction()?;
    let current = phase(&tx, entry)?.unwrap_or_default();
    if !phases.contains(&format!("'{current}'")) {
        return Ok(());
    }
    let start = storage::get(&tx, entry, START)?.map(|(_, stored)| stored);
    let stored = Stored::of(&snapshot);
    storage::save(&tx, entry, kind, "", &snapshot, &stored, start.as_ref())?;
    // 시작 저장 전에 종료 hook이 먼저 끝났을 수 있다.
    tx.execute(
        "UPDATE task_change_runs SET phase=CASE
           WHEN (SELECT COUNT(*) FROM task_change_snapshots
                 WHERE entry_id=?1 AND kind IN ('start','end'))=2 THEN 'ended'
           WHEN ?2='start' THEN 'active' ELSE phase END,
         ended_at=CASE WHEN ?2='end' THEN ?3 ELSE ended_at END WHERE entry_id=?1",
        params![entry, kind, chrono::Utc::now().timestamp_millis()],
    )?;
    tx.commit()?;
    Ok(())
}

fn fail(conn: &Connection, entry: i64, phases: &str, reason: &str) -> Result<()> {
    let sql = format!(
        "UPDATE task_change_runs SET phase='failed',reason=?2 WHERE entry_id=?1 AND phase IN {phases}"
    );
    conn.execute(&sql, params![entry, reason])?;
    Ok(())
}

#[path = "evidence.rs"]
pub mod evidence;

#[path = "actions.rs"]
mod actions;

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
