//! 코어 재시작과 워크스페이스 삭제에 맞춘 변경 기록 정리.

use super::storage;
use crate::store::Result;
use rusqlite::Connection;

/// 이전 코어의 capture는 더 이상 끝날 수 없다. 남아 있으면 계속 대기로 보이고 상한 정리에서도
/// 빠지므로 실패로 확정한다.
pub(crate) fn recover(db: &Connection) -> Result<()> {
    db.execute(
        "UPDATE task_change_runs SET phase='failed',
           reason='코어가 다시 시작되어 변경 수집을 마치지 못했습니다'
         WHERE phase IN ('starting','active','ending')",
        [],
    )?;
    Ok(())
}

/// 호출자의 트랜잭션 안에서 워크스페이스의 설정과 기록을 지운다.
/// 기록이 없으면 blob을 훑는 정리는 건너뛴다.
pub(crate) fn forget(db: &Connection, workspace: &str) -> Result<()> {
    db.execute(
        "DELETE FROM task_change_settings WHERE workspace_id=?",
        [workspace],
    )?;
    let recorded: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM task_change_runs WHERE workspace_id=?)",
        [workspace],
        |row| row.get(0),
    )?;
    if recorded {
        storage::clear(db, workspace)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store;
    use serde_json::json;
    use std::path::Path;

    fn workspace(db: &Connection) -> Result<String> {
        let created = store::dispatch(
            db,
            "workspace.create",
            &json!({"name":"lifecycle","path":std::env::temp_dir()}),
        )?;
        Ok(store::text(&created["workspace"], "id")?.to_string())
    }

    fn record(db: &Connection, workspace: &str, entry: i64, phase: &str, blob: &str) -> Result<()> {
        db.execute(
            "INSERT OR IGNORE INTO task_change_settings(workspace_id,enabled) VALUES(?,1)",
            [workspace],
        )?;
        db.execute(
            "INSERT INTO input_history(id,event_id,workspace_id,session_id,provider,prompt,sent_at)
             VALUES(?1,CAST(?1 AS TEXT),?2,'s','claude','q',0)",
            rusqlite::params![entry, workspace],
        )?;
        db.execute(
            "INSERT INTO task_change_runs(entry_id,workspace_id,session_id,phase,started_at)
             VALUES(?1,?2,'s',?3,0)",
            rusqlite::params![entry, workspace, phase],
        )?;
        let meta = json!({"identity":{"root":"r","git_dir":"g","git_dir_created":null,"branch":"b"},
            "files":{"a.txt":blob},"excluded":[],"skipped":0});
        db.execute(
            "INSERT INTO task_change_snapshots(entry_id,kind,meta) VALUES(?1,'start',?2)",
            rusqlite::params![entry, meta.to_string()],
        )?;
        db.execute(
            "INSERT OR IGNORE INTO task_change_blobs(key,content,bytes) VALUES(?1,'x',1)",
            [blob],
        )?;
        Ok(())
    }

    fn column(db: &Connection, sql: &str) -> Result<Vec<String>> {
        let mut query = db.prepare(sql)?;
        let values = query.query_map([], |row| row.get(0))?;
        Ok(values.collect::<rusqlite::Result<_>>()?)
    }

    #[test]
    fn restart_fails_only_unfinished_runs() -> Result<()> {
        let directory = std::env::temp_dir().join(format!("wincmux-lifecycle-{}", store::id()));
        let path = directory.join("core.db");
        let db = store::open(&path)?;
        let id = workspace(&db)?;
        for (entry, phase) in ["starting", "active", "ending", "ended"].iter().enumerate() {
            record(&db, &id, entry as i64 + 1, phase, "shared")?;
        }
        drop(db);
        let db = store::open(&path)?;
        let phases = column(&db, "SELECT phase FROM task_change_runs ORDER BY entry_id")?;
        assert_eq!(phases, ["failed", "failed", "failed", "ended"]);
        drop(db);
        std::fs::remove_dir_all(directory)?;
        Ok(())
    }

    #[test]
    fn workspace_delete_removes_its_records_and_unused_blobs() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        let (gone, kept) = (workspace(&db)?, workspace(&db)?);
        record(&db, &gone, 1, "ended", "shared")?;
        record(&db, &gone, 2, "active", "only-gone")?;
        record(&db, &kept, 3, "ended", "shared")?;
        store::dispatch(&db, "workspace.delete", &json!({"id":gone}))?;
        let settings = column(&db, "SELECT workspace_id FROM task_change_settings")?;
        assert_eq!(settings, [kept.clone()]);
        let runs = column(&db, "SELECT workspace_id FROM task_change_runs")?;
        assert_eq!(runs, [kept]);
        assert_eq!(
            column(&db, "SELECT key FROM task_change_blobs")?,
            ["shared"]
        );
        Ok(())
    }

    #[test]
    fn delete_without_records_skips_the_blob_scan() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        let id = workspace(&db)?;
        db.execute(
            "INSERT INTO task_change_blobs(key,content,bytes) VALUES('orphan','x',1)",
            [],
        )?;
        store::dispatch(&db, "workspace.delete", &json!({"id":id}))?;
        assert_eq!(
            column(&db, "SELECT key FROM task_change_blobs")?,
            ["orphan"]
        );
        Ok(())
    }
}
