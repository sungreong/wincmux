//! 파일별 편집 근거. 구조가 확실한 편집 도구가 알려 준 경로만 신호로 남긴다.
//!
//! hook 프로세스는 Git 최상위 기준 상대 경로와 최상위 경로의 해시만 보낸다. 프롬프트, 도구 출력,
//! 코드, 명령과 절대 경로는 보내지도 저장하지도 않는다. 근거는 신호일 뿐 작성자를 단정하지 않는다.

use super::{enabled, find, local_root, one, Database};
use crate::store::Result;
use crate::task_history::Turn;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::{Component, Path};

/// 요청 하나에 남기는 경로 수 상한.
const MAX_PATHS: i64 = 512;
const MAX_PATH_LEN: usize = 1024;

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS task_change_edits(
           entry_id INTEGER NOT NULL, path TEXT NOT NULL, at INTEGER NOT NULL,
           PRIMARY KEY(entry_id, path));",
    )?;
    Ok(())
}

/// 지워진 기록의 근거를 함께 지운다.
pub(crate) fn collect(db: &Connection) -> Result<()> {
    db.execute(
        "DELETE FROM task_change_edits WHERE entry_id NOT IN (SELECT entry_id FROM task_change_runs)",
        [],
    )?;
    Ok(())
}

/// hook 프로세스에서 PostToolUse payload를 읽는다. 공급자별로 확인된 편집 도구가 성공했고
/// 대상 파일이 Git 저장소 안에 있을 때만 `{"root":<해시>,"paths":[<상대 경로>]}`를 돌려준다.
/// 셸 명령, Codex apply_patch 본문처럼 경로를 추정해야 하는 도구는 쓰지 않는다.
pub fn edited(provider: &str, payload: &Value) -> Option<Value> {
    let tool = payload["tool_name"].as_str()?;
    let supported = match provider {
        "claude" => matches!(tool, "Edit" | "Write" | "MultiEdit"),
        "cursor-agent" => tool == "Write",
        _ => false,
    };
    let response = &payload["tool_response"];
    let failed =
        response["success"] == false || response["is_error"] == true || !payload["error"].is_null();
    if !supported || failed {
        return None;
    }
    let file = Path::new(payload["tool_input"]["file_path"].as_str()?);
    let file = if file.is_absolute() {
        file.to_path_buf()
    } else {
        std::env::current_dir().ok()?.join(file)
    };
    let plain = |part: Component| {
        matches!(
            part,
            Component::Prefix(_) | Component::RootDir | Component::Normal(_)
        )
    };
    if !file.components().all(plain) {
        return None;
    }
    let root = file
        .ancestors()
        .skip(1)
        .take(64)
        .find(|dir| dir.join(".git").exists())?;
    let path = relative(file.strip_prefix(root).ok()?)?;
    Some(json!({"root": root_key(root)?, "paths": [path]}))
}

/// `/`로 이은 상대 경로. 상위 이동, 절대 경로, `.git` 내부는 거부한다.
fn relative(path: &Path) -> Option<String> {
    let parts = path
        .components()
        .map(|part| match part {
            Component::Normal(name) => name.to_str(),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
    let text = parts.join("/");
    let valid = parts
        .first()
        .is_some_and(|first| !first.eq_ignore_ascii_case(".git"))
        && text.len() <= MAX_PATH_LEN
        && !text.contains(|c: char| c.is_control() || c == '\\' || c == ':');
    valid.then_some(text)
}

/// 비교용 경로. Windows는 대소문자를 구분하지 않는다.
fn norm(text: &str) -> String {
    let text = text.replace('\\', "/");
    let text = text.trim_end_matches('/');
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text.to_owned()
    }
}

/// 실제 경로의 해시. 경로 문자열 자체는 hook에서 코어로 보내지 않는다.
fn root_key(root: &Path) -> Option<String> {
    let real = std::fs::canonicalize(root).ok()?;
    Some(crate::task_changes::storage::key(&norm(
        &real.to_string_lossy(),
    )))
}

/// agent hook에서 호출한다. 실패는 hook 처리에 전파하지 않는다.
pub fn record(db: &impl Database, turn: Turn, edited: &Value) {
    let _ = save(db, turn, edited);
}

fn save(db: &impl Database, turn: Turn, edited: &Value) -> Result<()> {
    let Some(list) = edited["paths"].as_array().filter(|list| list.len() <= 8) else {
        return Ok(());
    };
    let paths: Option<Vec<String>> = list
        .iter()
        .map(|path| {
            let text = path.as_str()?;
            relative(Path::new(text)).filter(|clean| clean == text)
        })
        .collect();
    let supported = matches!(turn.provider, "claude" | "cursor-agent");
    let identified = ![turn.session_id, turn.conversation_id, turn.turn_id].contains(&"");
    let (Some(paths), Some(key)) = (paths, edited["root"].as_str()) else {
        return Ok(());
    };
    if !supported || !identified || paths.is_empty() {
        return Ok(());
    }
    let Some(root) = local_root(&db.connection(), turn.workspace_id)? else {
        return Ok(());
    };
    // 다른 저장소나 하위 폴더의 파일은 이 워크스페이스의 근거가 아니다.
    if root_key(&root).as_deref() != Some(key) {
        return Ok(());
    }
    let conn = db.connection();
    if !enabled(&conn, turn.workspace_id)? {
        return Ok(());
    }
    let open = "task_state IN ('accepted','running','blocked') AND hidden_by IS NULL";
    let Some(entry) = find(&conn, turn, open)? else {
        return Ok(());
    };
    let sql = "SELECT phase FROM task_change_runs WHERE entry_id=?1 AND workspace_id=?2";
    let phase: Option<String> = one(&conn, sql, params![entry, turn.workspace_id])?;
    if phase.as_deref() != Some("active") {
        return Ok(());
    }
    let now = chrono::Utc::now().timestamp_millis();
    let tx = conn.unchecked_transaction()?;
    for path in paths {
        let count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM task_change_edits WHERE entry_id=?",
            [entry],
            |row| row.get(0),
        )?;
        let path = norm(&path);
        let known: Option<i64> = one(
            &tx,
            "SELECT 1 FROM task_change_edits WHERE entry_id=?1 AND path=?2",
            params![entry, path],
        )?;
        if known.is_none() && count >= MAX_PATHS {
            break;
        }
        tx.execute(
            "INSERT INTO task_change_edits(entry_id,path,at) VALUES(?1,?2,?3)
             ON CONFLICT(entry_id,path) DO UPDATE SET at=excluded.at",
            params![entry, path, now],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// 요청 하나의 편집 근거와, 시간이 겹친 다른 요청도 같은 경로를 편집한 근거.
pub(super) struct Marks {
    own: BTreeSet<String>,
    shared: BTreeSet<String>,
}

impl Marks {
    /// `(evidence, concurrent_edit)`. 근거가 없으면 기간 안의 변경일 뿐이다.
    pub fn of(&self, path: &str) -> (&'static str, bool) {
        let key = norm(path);
        let own = self.own.contains(&key);
        let kind = if own { "edit_event" } else { "interval" };
        (kind, own && self.shared.contains(&key))
    }
}

/// 끝 시각을 모르는 실패 기록은 마지막 편집 신호까지만 진행된 것으로 본다.
const SHARED: &str = "WITH span AS (
    SELECT r.entry_id, r.workspace_id, r.started_at AS s, COALESCE(r.ended_at,
      CASE WHEN r.phase IN ('starting','active','ending') THEN ?2 END,
      (SELECT MAX(at) FROM task_change_edits WHERE entry_id=r.entry_id), r.started_at) AS e
    FROM task_change_runs r)
  SELECT DISTINCT o.path FROM task_change_edits o
    JOIN span a ON a.entry_id=?1 JOIN span b ON b.entry_id=o.entry_id
  WHERE o.entry_id!=?1 AND a.workspace_id=b.workspace_id AND b.s<a.e AND a.s<b.e
    AND o.path IN (SELECT path FROM task_change_edits WHERE entry_id=?1)";

pub(super) fn marks(db: &Connection, entry: i64) -> Result<Marks> {
    let now = chrono::Utc::now().timestamp_millis();
    let read = |sql: &str, p: &[&dyn rusqlite::ToSql]| -> Result<BTreeSet<String>> {
        let mut query = db.prepare_cached(sql)?;
        let rows = query.query_map(p, |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    };
    let own = read(
        "SELECT path FROM task_change_edits WHERE entry_id=?1",
        &[&entry],
    )?;
    let shared = read(SHARED, &[&entry, &now])?;
    Ok(Marks { own, shared })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_successful_known_edit_tools_with_a_plain_path_are_evidence() {
        let dir = std::env::temp_dir().join(format!("wincmux-evidence-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("repo/.git")).unwrap();
        std::fs::create_dir_all(dir.join("repo/src")).unwrap();
        let file = dir.join("repo/src/a.rs");
        let file = file.to_str().unwrap();
        let payload = |tool: &str, extra: Value| {
            let mut value = json!({"tool_name":tool,"tool_input":{"file_path":file,"content":"secret"},
                "tool_response":{"filePath":file}});
            if let (Some(target), Some(extra)) = (value.as_object_mut(), extra.as_object()) {
                target.extend(extra.clone());
            }
            value
        };
        for tool in ["Edit", "Write", "MultiEdit"] {
            let found = edited("claude", &payload(tool, json!({}))).unwrap();
            assert_eq!(found["paths"], json!(["src/a.rs"]));
            let text = found.to_string();
            assert!(!text.contains("secret") && !text.contains(dir.to_str().unwrap()));
            assert_eq!(
                found["root"].as_str(),
                root_key(&dir.join("repo")).as_deref()
            );
        }
        assert!(edited("cursor-agent", &payload("Write", json!({}))).is_some());
        for (provider, tool, extra) in [
            ("claude", "Bash", json!({})),
            ("claude", "NotebookEdit", json!({})),
            ("cursor-agent", "Shell", json!({})),
            ("codex", "apply_patch", json!({})),
            ("gemini", "Write", json!({})),
            (
                "claude",
                "Write",
                json!({"tool_response":{"success":false}}),
            ),
            ("claude", "Edit", json!({"tool_response":{"is_error":true}})),
            ("cursor-agent", "Write", json!({"error":"denied"})),
        ] {
            assert!(
                edited(provider, &payload(tool, extra)).is_none(),
                "{provider} {tool}"
            );
        }
        let escape = dir.join("repo/src/../../outside.rs");
        let p = json!({"tool_name":"Write","tool_input":{"file_path":escape}});
        assert!(edited("claude", &p).is_none());
        let p = json!({"tool_name":"Write","tool_input":{"file_path":dir.join("loose.rs")}});
        let repo = root_key(&dir.join("repo"));
        let outside = edited("claude", &p).and_then(|v| v["root"].as_str().map(String::from));
        assert_ne!(outside, repo, "a file outside the repository");
        let p =
            json!({"tool_name":"Write","tool_input":{"file_path":dir.join("repo/.git/config")}});
        assert!(edited("claude", &p).is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn relative_paths_reject_anything_but_plain_names() {
        assert_eq!(relative(Path::new("a/b.rs")).as_deref(), Some("a/b.rs"));
        for bad in ["../a", "/a", "a/../b", ".git/x", "", "a\u{1}b"] {
            assert!(relative(Path::new(bad)).is_none(), "{bad:?}");
        }
    }
}
