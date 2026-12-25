//! snapshot 저장. 파일 내용은 해시 키의 blob 하나로만 두고 snapshot은 경로와 키만 가진다.
//!
//! 스키마 버전을 올리지 않도록 별도 테이블을 `IF NOT EXISTS`로 만든다. 이전 코어는 이 테이블을
//! 모른 채 그대로 열 수 있다.

use super::{Identity, Snapshot, VERSION};
use crate::store::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};

const MAX_RUNS_PER_WORKSPACE: i64 = 30;
const MAX_STORED_BYTES: i64 = 256 * 1024 * 1024;

pub(super) const START: &str = "start";
pub(super) const END: &str = "end";
pub(super) const REVIEWED: &str = "reviewed";

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS task_change_settings(
           workspace_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE IF NOT EXISTS task_change_runs(
           entry_id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, session_id TEXT NOT NULL,
           phase TEXT NOT NULL, reason TEXT, overlap INTEGER NOT NULL DEFAULT 0,
           started_at INTEGER NOT NULL, ended_at INTEGER, reviewed_at INTEGER);
         CREATE INDEX IF NOT EXISTS task_change_runs_workspace
           ON task_change_runs(workspace_id, entry_id);
         CREATE TABLE IF NOT EXISTS task_change_snapshots(
           entry_id INTEGER NOT NULL, kind TEXT NOT NULL, token TEXT NOT NULL DEFAULT '',
           meta TEXT NOT NULL, PRIMARY KEY(entry_id, kind));
         CREATE TABLE IF NOT EXISTS task_change_blobs(
           key TEXT PRIMARY KEY, content TEXT NOT NULL, bytes INTEGER NOT NULL);",
    )?;
    super::service::evidence::init(db)
}

/// 내용 없이 경로별 blob 키만 가진 snapshot.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Stored {
    identity: Identity,
    files: BTreeMap<String, String>,
    excluded: BTreeSet<String>,
    pub skipped: usize,
}

pub(super) fn key(text: &str) -> String {
    // 충돌은 저장할 때 내용을 비교해 거부하므로 암호학적 해시가 아니어도 된다.
    let fnv = |prime: u64| {
        text.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(prime)
        })
    };
    format!(
        "{:016x}{:016x}-{}",
        fnv(0x0000_0100_0000_01b3),
        fnv(0x9e37_79b9_7f4a_7c15),
        text.len()
    )
}

impl Stored {
    pub fn of(snapshot: &Snapshot) -> Self {
        Stored {
            identity: snapshot.identity.clone(),
            files: snapshot
                .files
                .iter()
                .map(|(path, text)| (path.clone(), key(text)))
                .collect(),
            excluded: snapshot.excluded.clone(),
            skipped: snapshot.skipped,
        }
    }

    /// 두 snapshot에서 키가 다른 경로.
    pub fn changed<'a>(&'a self, other: &'a Stored) -> BTreeSet<&'a str> {
        let paths = self.files.keys().chain(other.files.keys());
        paths
            .filter(|path| self.files.get(*path) != other.files.get(*path))
            .map(String::as_str)
            .collect()
    }

    /// `paths`의 내용만 불러온 비교용 snapshot.
    pub fn load(&self, db: &Connection, paths: &BTreeSet<&str>) -> Result<Snapshot> {
        let mut files = BTreeMap::new();
        let mut query = db.prepare_cached("SELECT content FROM task_change_blobs WHERE key=?")?;
        for path in paths {
            if let Some(key) = self.files.get(*path) {
                let text: String = query
                    .query_row([key], |row| row.get(0))
                    .optional()?
                    .ok_or("저장된 변경 기록이 손상되었습니다")?;
                files.insert(path.to_string(), text);
            }
        }
        let (identity, excluded) = (self.identity.clone(), self.excluded.clone());
        let skipped = self.skipped;
        Ok(Snapshot {
            version: VERSION,
            identity,
            files,
            excluded,
            skipped,
        })
    }
}

/// `known`에 이미 있는 키는 저장되어 있으므로 건너뛴다.
pub(super) fn save(
    db: &Connection,
    entry: i64,
    kind: &str,
    token: &str,
    snapshot: &Snapshot,
    stored: &Stored,
    known: Option<&Stored>,
) -> Result<()> {
    let existing: HashSet<&String> = known.map_or_else(HashSet::new, |known| {
        known.files.values().collect::<HashSet<_>>()
    });
    let mut insert = db.prepare_cached(
        "INSERT OR IGNORE INTO task_change_blobs(key,content,bytes) VALUES(?1,?2,?3)",
    )?;
    let mut same = db.prepare_cached("SELECT content=?2 FROM task_change_blobs WHERE key=?1")?;
    for (path, key) in &stored.files {
        if existing.contains(key) {
            continue;
        }
        let text = &snapshot.files[path];
        if insert.execute(params![key, text, text.len() as i64])? == 0
            && !same.query_row(params![key, text], |row| row.get::<_, bool>(0))?
        {
            return Err("변경 기록 저장 중 내용 키가 충돌했습니다".into());
        }
    }
    put(db, entry, kind, token, stored)
}

pub(super) fn put(
    db: &Connection,
    entry: i64,
    kind: &str,
    token: &str,
    stored: &Stored,
) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO task_change_snapshots(entry_id,kind,token,meta) VALUES(?1,?2,?3,?4)",
        params![entry, kind, token, serde_json::to_string(stored)?],
    )?;
    Ok(())
}

pub(super) fn get(db: &Connection, entry: i64, kind: &str) -> Result<Option<(String, Stored)>> {
    let sql = "SELECT token,meta FROM task_change_snapshots WHERE entry_id=?1 AND kind=?2";
    let pair = |row: &rusqlite::Row| Ok((row.get(0)?, row.get(1)?));
    let row: Option<(String, String)> = db.query_row(sql, params![entry, kind], pair).optional()?;
    row.map(|(token, meta)| Ok((token, serde_json::from_str(&meta)?)))
        .transpose()
}

/// 저장된 snapshot 조합의 식별자. 비교 기준과 대상이 같으면 같은 값이다.
pub(super) fn token(scope: &str, base: &Stored, after: &Stored) -> Result<String> {
    let text = serde_json::to_string(&(scope, base, after))?;
    Ok(key(&text))
}

/// 워크스페이스의 기록을 모두 지운다.
pub(super) fn clear(db: &Connection, workspace: &str) -> Result<()> {
    let sql = "DELETE FROM task_change_runs WHERE workspace_id=?";
    db.execute(sql, [workspace])?;
    prune(db)
}

/// 사라진 요청과 꺼진 워크스페이스의 기록을 지우고 개수와 전체 크기 상한을 지킨다.
/// 진행 중인 기록은 지우지 않는다.
pub(super) fn prune(db: &Connection) -> Result<()> {
    db.execute(
        "DELETE FROM task_change_runs WHERE entry_id NOT IN (SELECT id FROM input_history)
           OR workspace_id NOT IN (SELECT workspace_id FROM task_change_settings WHERE enabled=1)",
        [],
    )?;
    db.execute(
        "DELETE FROM task_change_runs WHERE entry_id IN (
           SELECT entry_id FROM (SELECT entry_id,phase,ROW_NUMBER() OVER (
             PARTITION BY workspace_id ORDER BY entry_id DESC) AS n FROM task_change_runs)
           WHERE n>?1 AND phase IN ('ended','failed'))",
        [MAX_RUNS_PER_WORKSPACE],
    )?;
    loop {
        collect(db)?;
        let sql = "SELECT COALESCE(SUM(bytes),0) FROM task_change_blobs";
        let total: i64 = db.query_row(sql, [], |row| row.get(0))?;
        if total <= MAX_STORED_BYTES {
            return Ok(());
        }
        let removed = db.execute(
            "DELETE FROM task_change_runs WHERE entry_id IN (SELECT entry_id FROM task_change_runs
               WHERE phase IN ('ended','failed') ORDER BY entry_id LIMIT 3)",
            [],
        )?;
        if removed == 0 {
            return Ok(());
        }
    }
}

fn collect(db: &Connection) -> Result<()> {
    db.execute(
        "DELETE FROM task_change_snapshots WHERE entry_id NOT IN (SELECT entry_id FROM task_change_runs)",
        [],
    )?;
    super::service::evidence::collect(db)?;
    let mut used = HashSet::new();
    let mut metas = db.prepare("SELECT meta FROM task_change_snapshots")?;
    for meta in metas.query_map([], |row| row.get::<_, String>(0))? {
        let stored: Stored = serde_json::from_str(&meta?)?;
        used.extend(stored.files.into_values());
    }
    let keys: Vec<String> = db
        .prepare("SELECT key FROM task_change_blobs")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut delete = db.prepare_cached("DELETE FROM task_change_blobs WHERE key=?")?;
    for key in keys.iter().filter(|key| !used.contains(*key)) {
        delete.execute([key])?;
    }
    Ok(())
}
