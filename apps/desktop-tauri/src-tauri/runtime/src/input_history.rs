use crate::store::{id, rows, text, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::VecDeque;

pub const MAX_PROMPT_BYTES: usize = 1024 * 1024;
pub const PROMPT_TOO_LONG: &str =
    "The message exceeds 1 MiB (1,048,576 UTF-8 bytes), including image references.";

pub fn validate_prompt(text: &str) -> Result<()> {
    if text.len() > MAX_PROMPT_BYTES {
        return Err(PROMPT_TOO_LONG.into());
    }
    if text.trim().is_empty() {
        return Err("Enter a message.".into());
    }
    if text
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\t'))
    {
        return Err("Input contains terminal control characters.".into());
    }
    Ok(())
}

/// Managed sends are saved on a successful PTY write. A subsequent provider
/// hook for the same submission should consume that receipt exactly once. The
/// receipt names the saved row so the hook can attach its turn to it; whenever
/// more than one submission could be meant, the row is left unlinked.
#[derive(Default)]
pub struct SubmissionAcks(VecDeque<Receipt>);

struct Receipt {
    prompt: String,
    event_id: Option<String>,
    conversation_id: String,
}

impl SubmissionAcks {
    pub fn expect(&mut self, prompt: &str, event_id: Option<&str>, conversation_id: &str) {
        if self.0.len() >= 32 {
            self.0.pop_front();
        }
        self.0.push_back(Receipt {
            prompt: prompt.to_owned(),
            event_id: event_id.map(str::to_owned),
            conversation_id: conversation_id.to_owned(),
        });
    }

    /// `None`: no managed send matches. `Some(link)`: the hook's input was
    /// already saved, and `link` is its row when that is unambiguous.
    pub fn consume(&mut self, prompt: &str, truncated: bool) -> Option<Option<String>> {
        let matches = |pending: &str| {
            if truncated {
                pending.trim_start().starts_with(prompt.trim_start())
            } else {
                pending.trim() == prompt.trim()
            }
        };
        let Some(index) = self.0.iter().position(|r| matches(&r.prompt)) else {
            // A send merged into another draft never arrives under its own text.
            for receipt in &mut self.0 {
                if prompt.contains(receipt.prompt.trim()) {
                    receipt.event_id = None;
                }
            }
            return None;
        };
        if self.0.iter().filter(|r| matches(&r.prompt)).count() > 1 {
            for receipt in self.0.iter_mut().filter(|r| matches(&r.prompt)) {
                receipt.event_id = None;
            }
        }
        self.0
            .drain(..=index)
            .last()
            .map(|receipt| receipt.event_id)
    }

    /// An interrupt may discard input the CLI had queued, so a later hook with
    /// the same text is no longer proof of these sends.
    pub fn unlink(&mut self) {
        for receipt in &mut self.0 {
            receipt.event_id = None;
        }
    }

    /// Drop receipts written for another conversation. A send made before any
    /// conversation was known stays: some CLIs start one on the first prompt.
    pub fn keep_conversation(&mut self, conversation_id: &str) {
        self.0
            .retain(|r| r.conversation_id.is_empty() || r.conversation_id == conversation_id);
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }
}

pub fn bounded_prompt(prompt: &str) -> (&str, bool) {
    if prompt.len() <= MAX_PROMPT_BYTES {
        (prompt, false)
    } else {
        let mut end = MAX_PROMPT_BYTES;
        while !prompt.is_char_boundary(end) {
            end -= 1;
        }
        (&prompt[..end], true)
    }
}

fn field<'a>(p: &'a Value, name: &str) -> &'a str {
    p[name].as_str().unwrap_or_default()
}

fn direction(p: &Value) -> i64 {
    if p["order"] == "oldest" {
        1
    } else {
        -1
    }
}

/// Launch metadata for one provider: `Some(null)` is an explicitly inherited
/// environment, `Some(id)` a managed profile, and `None` is unknown.
pub fn profile_binding(profiles: &Value, provider: &str) -> Option<Value> {
    match profiles.get(provider)? {
        Value::Null => Some(Value::Null),
        Value::String(id) => uuid::Uuid::parse_str(id)
            .ok()
            .map(|id| json!(id.to_string())),
        _ => None,
    }
}

/// Attach launch metadata to a row written by SQL (scheduled follow-ups).
pub fn bind_profile(db: &Connection, event_id: &str, profiles: &Value) -> Result<()> {
    let provider: Option<String> = db
        .query_row(
            "SELECT provider FROM input_history WHERE event_id=?",
            [event_id],
            |row| row.get(0),
        )
        .ok();
    if let Some(binding) = provider.and_then(|provider| profile_binding(profiles, &provider)) {
        db.execute(
            "UPDATE input_history SET profile_known=1,profile_id=? WHERE event_id=? AND profile_known=0",
            params![binding.as_str(), event_id],
        )?;
    }
    Ok(())
}

/// Attach the PTY output offset to a row written by SQL (scheduled follow-ups).
pub fn bind_output_offset(db: &Connection, event_id: &str, offset: usize) -> Result<()> {
    db.execute(
        "UPDATE input_history SET output_offset=? WHERE event_id=? AND output_offset IS NULL",
        params![offset as i64, event_id],
    )?;
    Ok(())
}

/// Output offsets of a session's saved inputs inside the inclusive range.
pub fn anchors(db: &Connection, session: &str, start: usize, end: usize) -> Result<Vec<i64>> {
    let mut stmt = db.prepare_cached(
        "SELECT output_offset FROM input_history
         WHERE session_id=?1 AND output_offset BETWEEN ?2 AND ?3
         ORDER BY output_offset, id",
    )?;
    let rows = stmt.query_map(params![session, start as i64, end as i64], |r| r.get(0))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

pub fn record(db: &Connection, p: &Value) -> Result<Value> {
    let output_offset = p["output_offset"].as_i64().filter(|offset| *offset >= 0);
    let (profile_known, profile_id) = match p.get("profile_id") {
        None => (false, None),
        Some(value) => match profile_binding(&json!({"p":value}), "p") {
            Some(binding) => (true, binding.as_str().map(str::to_owned)),
            None => (false, None),
        },
    };
    let workspace = text(p, "workspace_id")?;
    let session = text(p, "session_id")?;
    let prompt = text(p, "prompt")?;
    if prompt.trim().is_empty() || prompt.len() > MAX_PROMPT_BYTES {
        return Err("invalid input history text".into());
    }
    let sent = p["sent_at"]
        .as_i64()
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    db.execute(
        "INSERT INTO input_history
           (event_id,workspace_id,session_id,conversation_id,provider,pane_name,group_name,prompt,queued_at,sent_at,truncated,profile_known,profile_id,output_offset)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (event_id) DO NOTHING",
        params![
            text(p, "event_id")?, workspace, session, field(p, "conversation_id"),
            field(p, "provider"), field(p, "pane_name"), field(p, "group_name"),
            prompt, p["queued_at"].as_i64(), sent, p["truncated"] == true, profile_known, profile_id, output_offset
        ],
    )?;
    Ok(json!({"ok":true}))
}

/// Save a managed send: `(saved, inserted)`. A reused `event_id` counts as
/// saved only when it already names this same input, so a caller never receives
/// another request's task ID.
pub fn record_send(db: &Connection, p: &Value) -> (bool, bool) {
    if record(db, p).is_err() {
        return (false, false);
    }
    if db.changes() == 1 {
        return (true, true);
    }
    let same = db.query_row(
        "SELECT COUNT(*) FROM input_history
         WHERE event_id=? AND workspace_id=? AND session_id=? AND prompt=?",
        params![
            field(p, "event_id"),
            field(p, "workspace_id"),
            field(p, "session_id"),
            field(p, "prompt")
        ],
        |row| row.get::<_, i64>(0),
    );
    (same.is_ok_and(|count| count == 1), false)
}

// An unidentified opening prompt belongs to the first identified conversation
// for the same provider and PTY. Later unidentified rows retain their own group.
const CAPTURED: &str = "WITH first_known AS (
    SELECT session_id,provider,MIN(id) AS first_id FROM input_history
    WHERE workspace_id=?1 AND id<=?2 AND conversation_id!=''
    GROUP BY session_id,provider
), captured AS (
    SELECT h.id,h.session_id,h.provider,h.pane_name,h.group_name,h.sent_at,h.queued_at,h.prompt,h.truncated,h.profile_known,h.profile_id,h.output_offset,h.task_state,h.task_updated_at,h.result_excerpt,
      CASE WHEN h.conversation_id='' AND h.id<known.first_id
      THEN first.conversation_id ELSE h.conversation_id END AS conversation_id
    FROM input_history h
    LEFT JOIN first_known known ON known.session_id=h.session_id AND known.provider=h.provider
    LEFT JOIN input_history first ON first.id=known.first_id
    WHERE h.workspace_id=?1 AND h.id<=?2 AND h.hidden_by IS NULL
)";

fn snapshot(db: &Connection, p: &Value, workspace: &str) -> Result<i64> {
    match p["snapshot"].as_i64() {
        Some(id) => Ok(id),
        None => Ok(db.query_row(
            "SELECT COALESCE(MAX(id),0) FROM input_history WHERE workspace_id=?",
            [workspace],
            |row| row.get(0),
        )?),
    }
}

pub fn jump_entry(db: &Connection, workspace: &str, entry_id: i64) -> Result<Value> {
    let mut items = rows(
        db,
        &format!("{CAPTURED} SELECT id, session_id, conversation_id, provider, pane_name, prompt, truncated
                  FROM captured WHERE id=?3"),
        params![workspace, i64::MAX, entry_id],
    )?;
    items
        .pop()
        .ok_or_else(|| "Input history entry was not found in this workspace.".into())
}

pub fn hide(db: &Connection, p: &Value) -> Result<Value> {
    let workspace = text(p, "workspace_id")?;
    if p["all"] != true
        && p["entry_id"].as_i64().is_none_or(|id| id <= 0)
        && !(p["session_id"].is_string() && p["conversation_id"].is_string())
    {
        return Err("Select an input, conversation, or history scope.".into());
    }
    let through = snapshot(db, p, workspace)?;
    let batch = id();
    let count = db.execute(
        &format!(
            "{CAPTURED} UPDATE input_history SET hidden_by=?3 WHERE id IN (
            SELECT id FROM captured
            WHERE (?4 IS NULL OR id=?4)
              AND (?5 IS NULL OR (session_id=?5 AND (?6 IS NULL OR conversation_id=?6))
                  OR (conversation_id=?7 AND provider=?8))
        ) AND hidden_by IS NULL"
        ),
        params![
            workspace,
            through,
            batch,
            p["entry_id"].as_i64(),
            p["session_id"].as_str(),
            p["conversation_id"].as_str(),
            p["current_conversation_id"].as_str(),
            p["current_provider"].as_str()
        ],
    )?;
    Ok(json!({"batch_id":batch,"count":count}))
}

pub fn restore(db: &Connection, p: &Value) -> Result<Value> {
    let count = db.execute(
        "UPDATE input_history SET hidden_by=NULL WHERE workspace_id=?1 AND hidden_by=?2",
        params![text(p, "workspace_id")?, text(p, "batch_id")?],
    )?;
    Ok(json!({"count":count}))
}

pub fn groups(db: &Connection, p: &Value) -> Result<Value> {
    let workspace = text(p, "workspace_id")?;
    let query = field(p, "query").trim();
    let session = p["session_id"].as_str();
    let snapshot = snapshot(db, p, workspace)?;
    let sessions_only = p["sessions_only"] == true;
    let offset = p["offset"].as_i64().unwrap_or(0).max(0);
    let select = if sessions_only {
        "SELECT session_id, pane_name, group_name, provider
         FROM (
           SELECT session_id, pane_name, group_name, provider, sent_at, id,
             ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY sent_at DESC,id DESC) AS session_rank
           FROM visible
         )
         WHERE session_rank=1
         ORDER BY sent_at DESC,id DESC
         LIMIT -1 OFFSET ?19"
    } else {
        "SELECT m.*,
           CASE WHEN ?18 OR ?4!='' OR ?5 IS NOT NULL OR ?6 IS NOT NULL THEN m.preview ELSE
             (SELECT substr(prompt,1,140) FROM captured
              WHERE session_id=m.session_id AND conversation_id=m.conversation_id ORDER BY id LIMIT 1)
           END AS title,
           CASE WHEN ?18 AND m.conversation_id!='' THEN COALESCE(
             CASE WHEN m.profile_known=1 THEN
               json_object('provider',m.provider,'id',m.conversation_id,'profile_id',m.profile_id) END,
             (SELECT n.resume_context FROM notifications n
              WHERE n.workspace_id=?1 AND n.session_id=m.session_id AND json_valid(n.resume_context)
                AND json_extract(n.resume_context,'$.id')=m.conversation_id
                AND json_extract(n.resume_context,'$.provider')=m.provider
              ORDER BY n.created_at DESC LIMIT 1)
           ) END AS resume_context
         FROM visible m
         WHERE (?8 IS NULL OR (priority,sent_at * ?7,id * ?7) > (COALESCE(?15,1),?8 * ?7,?9 * ?7))
         ORDER BY priority,sent_at * ?7,id * ?7 LIMIT CASE WHEN ?16 THEN 1 ELSE 21 END OFFSET ?19"
    };
    let items = rows(
        db,
        &format!("{CAPTURED}, live_panes AS (
           SELECT json_extract(value,'$.session_id') AS session_id,
                  json_extract(value,'$.conversation_id') AS conversation_id,
                  json_extract(value,'$.provider') AS provider
           FROM json_each(?12)
         ), ranked AS (
           SELECT id, session_id, conversation_id, sent_at, provider, pane_name, group_name, substr(prompt,1,140) AS preview,
             profile_known, profile_id, output_offset,
             COUNT(*) OVER group_inputs AS count, MAX(id) OVER group_inputs AS latest,
             ROW_NUMBER() OVER (group_inputs ORDER BY sent_at * ?7, id * ?7) AS rank
           FROM captured WHERE (?3 IS NULL OR session_id=?3 OR (conversation_id=?10 AND provider=?11))
             AND (?4='' OR instr(lower(prompt),lower(?4))>0 OR (?17 AND
               (instr(lower(session_id),lower(?4))>0 OR instr(lower(conversation_id),lower(?4))>0)))
             AND (?5 IS NULL OR sent_at>=?5) AND (?6 IS NULL OR sent_at<?6)
           WINDOW group_inputs AS (PARTITION BY session_id,conversation_id)
         ), conversations AS (
           SELECT *, MAX(latest) OVER () AS revision FROM ranked WHERE rank=1 OR ?18
         ), targets AS (
           SELECT m.*, COALESCE(
             (SELECT p.session_id FROM live_panes p WHERE p.session_id=m.session_id
               AND (m.conversation_id='' OR COALESCE(p.conversation_id,'')=''
                 OR (p.conversation_id=m.conversation_id AND p.provider=m.provider)) LIMIT 1),
             (SELECT CASE WHEN COUNT(*)=1 THEN MAX(p.session_id) END FROM live_panes p
               WHERE m.conversation_id!='' AND p.conversation_id=m.conversation_id AND p.provider=m.provider)
           ) AS target_session FROM conversations m
         ), visible AS (
           SELECT *, COUNT(*) OVER () AS total, CASE WHEN target_session=?14 THEN 0 ELSE 1 END AS priority
           FROM targets
           WHERE ?13 IS NULL OR (target_session IS NOT NULL) = (?13='live')
         ) {select}"),
        params![
            workspace, snapshot,
            session,
            query,
            p["from_at"].as_i64(),
            p["until_at"].as_i64(),
            direction(p),
            p["before"]["sent_at"].as_i64(),
            p["before"]["id"].as_i64(),
            p["current_conversation_id"].as_str().filter(|id| !id.is_empty()),
            p["current_provider"].as_str(),
            p["live_panes"].to_string(),
            p["activity"].as_str(),
            p["focused_session"].as_str(),
            p["before"]["priority"].as_i64(),
            p["count_only"] == true,
            p["search_ids"] == true,
            p["entries_mode"] == true,
            offset
        ],
    )?;
    if sessions_only {
        return Ok(json!({"items":items,"snapshot":snapshot}));
    }
    let total = items
        .first()
        .and_then(|row| row["total"].as_i64())
        .unwrap_or(0);
    let mut result = page(items, 20, snapshot);
    if p["entries_mode"] == true && p["include_status"] == true {
        for item in result["items"].as_array_mut().into_iter().flatten() {
            crate::task_history::annotate(db, item)?;
        }
    }
    result["total"] = json!(total);
    Ok(result)
}

pub fn entries(db: &Connection, p: &Value) -> Result<Value> {
    let workspace = text(p, "workspace_id")?;
    let session = text(p, "session_id")?;
    let snapshot = snapshot(db, p, workspace)?;
    let limit = p["limit"].as_i64().unwrap_or(5).clamp(1, 20);
    let mut items = rows(
        db,
        &format!(
            "{CAPTURED}
         SELECT id, prompt, sent_at, queued_at, truncated, output_offset, profile_known, profile_id,
           task_state, task_updated_at, result_excerpt,
           (SELECT COUNT(*) FROM input_history other
            WHERE other.workspace_id=?1 AND other.session_id=?3
              AND other.prompt=h.prompt) AS prompt_count,
           (SELECT CASE WHEN COUNT(output_offset)=COUNT(*) THEN
              COUNT(*) FILTER (WHERE (other.output_offset,other.id) <= (h.output_offset,h.id)) END
            FROM input_history other
            WHERE other.workspace_id=?1 AND other.session_id=?3
              AND other.prompt=h.prompt) AS prompt_rank,
           (SELECT COUNT(*) FROM input_history other
            WHERE other.workspace_id=?1 AND other.provider=h.provider AND other.prompt=h.prompt
              AND (other.conversation_id=h.conversation_id OR
                (other.session_id=h.session_id AND other.conversation_id=''))) AS conversation_prompt_count,
           (SELECT COUNT(*) FROM input_history other
            WHERE other.workspace_id=?1 AND other.session_id=?3
              AND other.output_offset=h.output_offset) AS offset_count
         FROM captured h WHERE session_id=?3 AND (?14 OR conversation_id=?4)
           AND (?5='' OR instr(lower(prompt),lower(?5))>0 OR (?12 AND
             (instr(lower(session_id),lower(?5))>0 OR instr(lower(conversation_id),lower(?5))>0)))
           AND (?13 IS NULL OR id=?13)
           AND (?6 IS NULL OR sent_at>=?6) AND (?7 IS NULL OR sent_at<?7)
           AND (?9 IS NULL OR (sent_at * ?8,id * ?8) > (?9 * ?8,?10 * ?8))
         ORDER BY sent_at * ?8,id * ?8 LIMIT ?11"
        ),
        params![
            workspace,
            snapshot,
            session,
            field(p, "conversation_id"),
            field(p, "query").trim(),
            p["from_at"].as_i64(),
            p["until_at"].as_i64(),
            direction(p),
            p["before"]["sent_at"].as_i64(),
            p["before"]["id"].as_i64(),
            limit + 1,
            p["search_ids"] == true,
            p["entry_id"].as_i64(),
            p["session_wide"] == true
        ],
    )?;
    items.iter_mut().for_each(nest_task);
    Ok(page(items, limit as usize, snapshot))
}

/// Replace the flat task columns with `task`; unlinked rows carry none.
fn nest_task(item: &mut Value) {
    let Some(item) = item.as_object_mut() else {
        return;
    };
    let state = item.remove("task_state").unwrap_or_default();
    let updated_at = item.remove("task_updated_at").unwrap_or_default();
    let excerpt = item.remove("result_excerpt").unwrap_or_default();
    if state.is_string() {
        item.insert(
            "task".into(),
            json!({"state":state,"updated_at":updated_at,"result_excerpt":excerpt}),
        );
    }
}

fn page(mut items: Vec<Value>, limit: usize, snapshot: i64) -> Value {
    // Keep full prompts and move the cursor earlier on large pages. The RPC reader
    // accepts 12 MiB including JSON escapes, metadata and the response envelope.
    let mut budget = 4 * MAX_PROMPT_BYTES;
    let limit = items
        .iter()
        .take(limit)
        .take_while(|item| {
            let size = item["prompt"].as_str().map_or(0, str::len);
            if size > budget {
                return false;
            }
            budget -= size;
            true
        })
        .count()
        .max(1);
    let next = (items.len() > limit).then(|| {
        let last = &items[limit - 1];
        let mut cursor = json!({"sent_at":last["sent_at"],"id":last["id"]});
        if let Some(priority) = last.get("priority") {
            cursor["priority"] = priority.clone();
        }
        cursor
    });
    items.truncate(limit);
    json!({"items":items, "next":next, "snapshot":snapshot})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{followups, store};
    use std::path::Path;

    #[test]
    fn active_and_ended_groups_page_separately_and_pin_the_focused_conversation() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        let mut panes =
            vec![json!({"session_id":"current","conversation_id":"resumed","provider":"claude"})];
        record(
            &db,
            &json!({"event_id":"resume","workspace_id":"w","session_id":"prior",
            "conversation_id":"resumed","provider":"claude","prompt":"preserved","sent_at":0}),
        )?;
        for n in 1..=44 {
            let session = format!("pane-{n}");
            record(
                &db,
                &json!({"event_id":session,"workspace_id":"w","session_id":session,
                "prompt":if n % 2 == 0 {"even"} else {"odd"},"sent_at":n}),
            )?;
            if n <= 22 {
                panes.push(json!({"session_id":session}));
            }
        }
        let mut query = json!({"workspace_id":"w","activity":"live","live_panes":panes,"focused_session":"current"});
        let live = groups(&db, &query)?;
        assert_eq!(live["total"], 23);
        assert_eq!(live["items"][0]["session_id"], "prior");
        query["snapshot"] = live["snapshot"].clone();
        query["before"] = live["next"].clone();
        assert_eq!(groups(&db, &query)?["items"][2]["session_id"], "pane-1");
        query["activity"] = json!("ended");
        query["before"] = Value::Null;
        let ended = groups(&db, &query)?;
        assert_eq!(ended["total"], 22);
        assert_eq!(ended["items"][0]["session_id"], "pane-44");
        query["before"] = ended["next"].clone();
        assert_eq!(groups(&db, &query)?["items"][1]["session_id"], "pane-23");
        query["before"] = Value::Null;
        query["query"] = json!("odd");
        assert_eq!(groups(&db, &query)?["total"], 11);
        query["query"] = Value::Null;
        query["live_panes"].as_array_mut().unwrap().push(
            json!({"session_id":"ambiguous","conversation_id":"resumed","provider":"claude"}),
        );
        assert_eq!(groups(&db, &query)?["total"], 23);
        Ok(())
    }

    #[test]
    fn archive_session_choices_are_scoped_and_question_pages_keep_the_selected_session(
    ) -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        for n in 1..=43 {
            let (workspace, session) = if n == 43 {
                ("other", "outside")
            } else if n == 42 {
                ("workspace", "live")
            } else if n > 21 {
                ("workspace", "other-pane")
            } else {
                ("workspace", "selected-pane")
            };
            record(
                &db,
                &json!({"event_id":n.to_string(),"workspace_id":workspace,
                "session_id":session,"pane_name":session,"prompt":format!("Question {n}"),"sent_at":n}),
            )?;
        }
        let live = json!([{"session_id":"live"}]);
        let choices = groups(
            &db,
            &json!({"workspace_id":"workspace","activity":"ended",
            "live_panes":live,"sessions_only":true}),
        )?;
        assert_eq!(choices["items"].as_array().unwrap().len(), 2);
        assert_eq!(choices["items"][0]["session_id"], "other-pane");
        assert_eq!(choices["items"][1]["pane_name"], "selected-pane");
        let mut query = json!({"workspace_id":"workspace","activity":"ended",
            "live_panes":live,"session_id":"selected-pane","entries_mode":true});
        let first = groups(&db, &query)?;
        assert_eq!(first["total"], 21);
        assert_eq!(first["items"][0]["preview"], "Question 21");
        query["offset"] = json!(20);
        query["snapshot"] = first["snapshot"].clone();
        let last = groups(&db, &query)?;
        assert_eq!(last["total"], 21);
        assert_eq!(last["items"].as_array().unwrap().len(), 1);
        assert_eq!(last["items"][0]["session_id"], "selected-pane");
        assert_eq!(last["items"][0]["preview"], "Question 1");
        Ok(())
    }

    #[test]
    fn archive_counts_conversations_but_lists_individual_questions_by_id() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        for n in 1..=2 {
            record(
                &db,
                &json!({"event_id":n.to_string(),"workspace_id":"w","session_id":"session-123",
                "conversation_id":"chat-456","provider":"claude","prompt":format!("question {n}"),"sent_at":n}),
            )?;
        }
        let count = groups(
            &db,
            &json!({"workspace_id":"w","activity":"ended","count_only":true}),
        )?;
        assert_eq!(count["total"], 1);
        let list = groups(
            &db,
            &json!({"workspace_id":"w","activity":"ended","entries_mode":true,
            "query":"chat-456","search_ids":true}),
        )?;
        assert_eq!(list["total"], 2);
        assert_eq!(list["items"][0]["preview"], "question 2");
        let selected = entries(
            &db,
            &json!({"workspace_id":"w","session_id":"session-123","conversation_id":"chat-456",
            "entry_id":list["items"][1]["id"],"query":"chat-456","search_ids":true}),
        )?;
        assert_eq!(selected["items"].as_array().unwrap().len(), 1);
        assert_eq!(selected["items"][0]["prompt"], "question 1");
        Ok(())
    }

    #[test]
    fn paging_retains_unseen_conversations_when_a_new_prompt_arrives() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        for n in 1..=22 {
            record(
                &db,
                &json!({
                    "event_id":format!("item-{n}"),"workspace_id":"w","session_id":n.to_string(),
                    "prompt":"question","sent_at":n
                }),
            )?;
        }
        let query = json!({"workspace_id":"w"});
        let first = groups(&db, &query)?;
        assert_eq!(first["items"][19]["session_id"], "3");
        record(
            &db,
            &json!({
                "event_id":"new","workspace_id":"w","session_id":"2","prompt":"new question","sent_at":24
            }),
        )?;
        let next = groups(
            &db,
            &json!({
                "workspace_id":"w","snapshot":first["snapshot"],"before":first["next"]
            }),
        )?;
        assert_eq!(next["items"][0]["session_id"], "2");
        assert_eq!(next["items"][0]["count"], 1);
        assert_eq!(next["items"][1]["session_id"], "1");
        assert_eq!(groups(&db, &query)?["items"][0]["session_id"], "2");
        Ok(())
    }

    #[test]
    fn learning_the_first_conversation_merges_only_same_provider_opening_entries() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        for (event, id, provider, sid) in [
            ("opening", "", "claude", "old"),
            ("other", "", "shell", "old"),
            ("known", "one", "claude", "old"),
            ("after", "", "claude", "old"),
            ("resume", "one", "claude", "new"),
            ("unrelated", "one", "codex", "other"),
        ] {
            record(
                &db,
                &json!({
                    "event_id":event,"workspace_id":"w","session_id":sid,
                    "provider":provider,"conversation_id":id,"prompt":event
                }),
            )?;
        }
        let items = entries(
            &db,
            &json!({"workspace_id":"w","session_id":"old","conversation_id":"one"}),
        )?;
        assert_eq!(items["items"].as_array().unwrap().len(), 2);
        assert_eq!(items["items"][1]["prompt"], "opening");
        let groups = groups(
            &db,
            &json!({
                "workspace_id":"w","session_id":"new","current_provider":"claude","current_conversation_id":"one"
            }),
        )?;
        assert_eq!(groups["items"].as_array().unwrap().len(), 2);
        assert!(groups["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["provider"] == "claude"));
        Ok(())
    }

    #[test]
    fn managed_receipts_are_consumed_once_and_truncation_preserves_utf8() {
        let mut receipts = SubmissionAcks::default();
        receipts.expect("same question", Some("a"), "");
        assert_eq!(
            receipts.consume("same question", false),
            Some(Some("a".into()))
        );
        assert_eq!(receipts.consume("same question", false), None);
        let long = format!("{} trailing text", "한".repeat(MAX_PROMPT_BYTES));
        let (prefix, truncated) = bounded_prompt(&long);
        assert!(truncated && prefix.len() <= MAX_PROMPT_BYTES);
        receipts.expect(&long, None, "");
        assert_eq!(receipts.consume(prefix, truncated), Some(None));
    }

    #[test]
    fn ambiguous_merged_interrupted_and_switched_receipts_are_never_linked() {
        let mut receipts = SubmissionAcks::default();
        // Identical texts: both hooks are deduplicated, neither is linked.
        receipts.expect("go", Some("a"), "c");
        receipts.expect("go", Some("b"), "c");
        assert_eq!(receipts.consume("go", false), Some(None));
        assert_eq!(receipts.consume("go", false), Some(None));
        // Merged into a draft, then typed again by hand.
        receipts.expect("run tests", Some("a"), "c");
        assert_eq!(receipts.consume("draft run tests", false), None);
        assert_eq!(receipts.consume("run tests", false), Some(None));
        // A cut-off hook text matching two sends.
        receipts.expect("prefix one", Some("a"), "c");
        receipts.expect("prefix two", Some("b"), "c");
        assert_eq!(receipts.consume("prefix", true), Some(None));
        receipts.clear();
        receipts.expect("stop", Some("a"), "c");
        receipts.unlink();
        assert_eq!(receipts.consume("stop", false), Some(None));
        receipts.expect("old", Some("a"), "c");
        receipts.expect("opening", Some("b"), "");
        receipts.keep_conversation("next");
        assert_eq!(receipts.consume("old", false), None);
        assert_eq!(receipts.consume("opening", false), Some(Some("b".into())));
    }

    #[test]
    fn a_reused_event_id_is_saved_only_for_the_same_input() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        let mut send = json!({"event_id":"e","workspace_id":"w","session_id":"s",
            "provider":"claude","prompt":"first"});
        assert_eq!(record_send(&db, &send), (true, true));
        assert_eq!(record_send(&db, &send), (true, false));
        send["prompt"] = json!("other");
        assert_eq!(record_send(&db, &send), (false, false));
        Ok(())
    }

    #[test]
    fn isolates_workspaces_and_panes_and_finds_unloaded_inputs() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        for n in 0..27 {
            let value = json!({
                "event_id":format!("event-{n}"),"workspace_id":"first","session_id":"pane-a",
                "conversation_id":"chat","provider":"claude","prompt":format!("질문 {n:02}"),
                "sent_at":1000+n
            });
            record(&db, &value)?;
            record(&db, &value)?;
        }
        for (workspace, session) in [("first", "pane-b"), ("other", "pane-a")] {
            record(
                &db,
                &json!({
                    "event_id":format!("{workspace}:{session}"),"workspace_id":workspace,"session_id":session,
                    "conversation_id":"chat","provider":"codex","prompt":"질문 00","sent_at":2000
                }),
            )?;
        }
        let results = groups(&db, &json!({"workspace_id":"first","query":"질문 00"}))?;
        assert_eq!(results["items"].as_array().unwrap().len(), 2);
        let results = groups(&db, &json!({"workspace_id":"first","session_id":"pane-a"}))?;
        assert_eq!(results["items"][0]["count"], 27);
        let mut request =
            json!({"workspace_id":"first","session_id":"pane-a","conversation_id":"chat"});
        let first = entries(&db, &request)?;
        assert_eq!(first["items"].as_array().unwrap().len(), 5);
        assert_eq!(first["items"][0]["sent_at"], 1026);
        request["limit"] = json!(20);
        request["before"] = first["next"].clone();
        let second = entries(&db, &request)?;
        assert_eq!(second["items"].as_array().unwrap().len(), 20);
        assert_eq!(second["items"][0]["prompt"], "질문 21");
        request["before"] = second["next"].clone();
        let remaining = entries(&db, &request)?;
        assert_eq!(remaining["items"].as_array().unwrap().len(), 2);
        assert!(remaining["next"].is_null());
        Ok(())
    }

    #[test]
    fn only_successful_followups_record_submission_and_queue_times() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        let add = |prompt| {
            followups::schedule(
                &db,
                "s",
                "w",
                "cursor-agent",
                "chat",
                (1, 1),
                prompt,
                10,
                2,
                "at_time",
                0,
            )
        };
        let cancelled = add("cancelled")?;
        followups::cancel(&db, text(&cancelled, "id")?, 3)?;
        let sent = add("sent")?;
        let id = text(&sent, "id")?;
        assert!(followups::claim(&db, id, 11)?);
        let failed = add("failed")?;
        let failed_id = text(&failed, "id")?;
        assert!(followups::claim(&db, failed_id, 12)?);
        followups::finish(&db, failed_id, false, "failed", 12, "")?;
        let request = json!({"workspace_id":"w","session_id":"s","conversation_id":"chat"});
        assert_eq!(entries(&db, &request)?["items"], json!([]));
        followups::finish(&db, id, true, "sent", 15, "")?;
        followups::finish(&db, id, true, "retried", 17, "")?;
        let result = entries(&db, &request)?;
        assert_eq!(result["items"].as_array().unwrap().len(), 1);
        assert_eq!(result["items"][0]["queued_at"], 2_000);
        assert_eq!(result["items"][0]["sent_at"], 15_000);
        Ok(())
    }

    #[test]
    fn date_range_and_sort_use_sent_time_and_page_equal_timestamps() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        for (sid, prompt, sent_at) in [
            ("a", "next day", 4000),
            ("b", "same date B", 2000),
            ("a", "same date A1", 2000),
            ("a", "middle of range", 2500),
            ("a", "same date A2", 2000),
            ("a", "earlier", 1000),
        ] {
            record(
                &db,
                &json!({
                    "event_id":prompt,"workspace_id":"w","session_id":sid,"prompt":prompt,"sent_at":sent_at
                }),
            )?;
        }
        let mut query = json!({"workspace_id":"w","from_at":2000,"until_at":4000,"order":"oldest"});
        let ascending = groups(&db, &query)?;
        assert_eq!(ascending["items"][0]["session_id"], "b");
        assert_eq!(ascending["items"][1]["count"], 3);
        query["order"] = json!("newest");
        assert_eq!(groups(&db, &query)?["items"][0]["session_id"], "a");
        query["session_id"] = json!("a");
        query["order"] = json!("oldest");
        query["limit"] = json!(1);
        let first = entries(&db, &query)?;
        assert_eq!(first["items"][0]["prompt"], "same date A1");
        query["before"] = first["next"].clone();
        let second = entries(&db, &query)?;
        assert_eq!(second["items"][0]["prompt"], "same date A2");
        query["before"] = second["next"].clone();
        let third = entries(&db, &query)?;
        assert_eq!(third["items"][0]["prompt"], "middle of range");
        assert!(third["next"].is_null());
        Ok(())
    }

    #[test]
    fn archive_resume_prefers_the_captured_profile_and_falls_back_for_legacy_rows() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        let (chat, profile, other) = (
            "11111111-1111-4111-8111-111111111111",
            "22222222-2222-4222-8222-222222222222",
            "33333333-3333-4333-8333-333333333333",
        );
        let input = |event: &str, session: &str, binding: Option<Value>, sent_at: i64| {
            let mut value = json!({"event_id":event,"workspace_id":"w","session_id":session,
                "conversation_id":chat,"provider":"claude","prompt":event,"sent_at":sent_at});
            if let Some(binding) = binding {
                value["profile_id"] = binding;
            }
            value
        };
        record(&db, &input("bound", "s", Some(json!(profile)), 1))?;
        record(&db, &input("inherited", "s", Some(Value::Null), 2))?;
        record(&db, &input("legacy", "s", None, 3))?;
        record(&db, &input("invalid", "s", Some(json!("not-a-profile")), 4))?;
        record(
            &db,
            &input("elsewhere", "other-session", Some(json!(other)), 5),
        )?;
        db.execute_batch("PRAGMA foreign_keys=OFF")?;
        db.execute(
            "INSERT INTO notifications(id,workspace_id,session_id,kind,title,body,level,created_at,dedup_key,signature_hash,source,source_kind,resume_context)
             VALUES('n','w','s','task_done','t','b','info',1,'d','d','x','hook',?)",
            [json!({"provider":"claude","id":chat,"profile_id":other}).to_string()],
        )?;
        let list = groups(
            &db,
            &json!({"workspace_id":"w","activity":"ended","entries_mode":true}),
        )?;
        let resume = |prompt: &str| -> Value {
            let row = list["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["preview"] == prompt)
                .unwrap();
            serde_json::from_str(row["resume_context"].as_str().unwrap()).unwrap()
        };
        assert_eq!(
            resume("bound"),
            json!({"provider":"claude","id":chat,"profile_id":profile})
        );
        assert_eq!(
            resume("inherited"),
            json!({"provider":"claude","id":chat,"profile_id":null})
        );
        assert_eq!(resume("legacy")["profile_id"], other);
        assert_eq!(resume("invalid")["profile_id"], other);
        assert_eq!(resume("elsewhere")["profile_id"], other);
        let profiles = json!({"claude":profile,"codex":null});
        assert_eq!(profile_binding(&profiles, "codex"), Some(Value::Null));
        assert_eq!(profile_binding(&profiles, "gemini"), None);
        assert_eq!(profile_binding(&json!(null), "claude"), None);
        Ok(())
    }

    #[test]
    fn duplicate_prompts_keep_distinct_output_offsets_and_legacy_rows_stay_null() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        let send = |event: &str, offset: Option<i64>, sent_at: i64| {
            let mut value = json!({"event_id":event,"workspace_id":"w","session_id":"s",
                "conversation_id":"chat","provider":"claude","prompt":"same question","sent_at":sent_at});
            if let Some(offset) = offset {
                value["output_offset"] = json!(offset);
            }
            value
        };
        record(&db, &send("legacy", None, 1))?;
        record(&db, &send("first", Some(120), 2))?;
        record(&db, &send("second", Some(480), 3))?;
        record(&db, &send("negative", Some(-5), 4))?;
        // A retried event keeps its first offset and never adds a row.
        record(&db, &send("first", Some(999), 2))?;
        let list = entries(
            &db,
            &json!({"workspace_id":"w","session_id":"s","conversation_id":"chat","order":"oldest","limit":20}),
        )?;
        let offsets: Vec<_> = list["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["output_offset"].clone())
            .collect();
        assert_eq!(offsets, [json!(null), json!(120), json!(480), json!(null)]);
        let archive = groups(
            &db,
            &json!({"workspace_id":"w","activity":"ended","entries_mode":true}),
        )?;
        assert!(archive["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["output_offset"] == 480));
        Ok(())
    }

    #[test]
    fn hiding_sent_inputs_removes_them_from_history_and_can_be_undone() -> Result<()> {
        let db = crate::store::open(Path::new(":memory:"))?;
        let add = |event, session| {
            record(
                &db,
                &json!({"event_id":event,"workspace_id":"w",
            "session_id":session,"conversation_id":"chat","provider":"claude","prompt":"repeat"}),
            )
        };
        add("first", "s")?;
        add("other", "other")?;
        let query = json!({"workspace_id":"w","session_id":"s","conversation_id":"chat"});
        let before = entries(&db, &query)?;
        let first_id = before["items"][0]["id"].as_i64().unwrap();
        add("new", "s")?;
        let hidden = hide(
            &db,
            &json!({"workspace_id":"w","session_id":"s","conversation_id":"chat",
            "snapshot":before["snapshot"]}),
        )?;
        assert_eq!(hidden["count"], 1);
        assert!(jump_entry(&db, "w", first_id).is_err());
        let visible = entries(&db, &query)?;
        assert_eq!(visible["items"].as_array().unwrap().len(), 1);
        assert_eq!(visible["items"][0]["prompt_count"], 2);
        assert_eq!(
            groups(&db, &json!({"workspace_id":"w","entries_mode":true}))?["total"],
            2
        );
        restore(
            &db,
            &json!({"workspace_id":"w","batch_id":hidden["batch_id"]}),
        )?;
        assert_eq!(jump_entry(&db, "w", first_id)?["prompt"], "repeat");
        Ok(())
    }

    #[test]
    fn terminal_history_spans_conversations_but_not_other_sessions_or_workspaces() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        for (i, (workspace, session, chat)) in [
            ("w", "s", "first"),
            ("w", "s", "second"),
            ("w", "other", "second"),
            ("other", "s", "first"),
        ]
        .into_iter()
        .enumerate()
        {
            record(
                &db,
                &json!({"event_id":format!("item-{i}"),"workspace_id":workspace,
                    "session_id":session,"conversation_id":chat,"provider":"claude",
                    "prompt":format!("test-{i}"),"sent_at":i+1}),
            )?;
        }
        let mut params = json!({"workspace_id":"w","session_id":"s","conversation_id":"first"});
        assert_eq!(entries(&db, &params)?["items"].as_array().unwrap().len(), 1);
        params["session_wide"] = json!(true);
        params["limit"] = json!(1);
        let first = entries(&db, &params)?;
        assert_eq!(first["items"][0]["prompt"], "test-1");
        params["before"] = first["next"].clone();
        let second = entries(&db, &params)?;
        assert_eq!(second["items"][0]["prompt"], "test-0");
        assert!(second["next"].is_null());
        Ok(())
    }

    #[test]
    fn exact_jump_entry_is_bound_to_the_selected_workspace() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        record(
            &db,
            &json!({"event_id":"jump","workspace_id":"w","session_id":"s",
            "conversation_id":"chat","provider":"claude","prompt":"질문","sent_at":1}),
        )?;
        let entry_id = db.query_row(
            "SELECT id FROM input_history WHERE event_id='jump'",
            [],
            |row| row.get(0),
        )?;
        let item = jump_entry(&db, "w", entry_id)?;
        assert_eq!(item["session_id"], "s");
        assert_eq!(item["prompt"], "질문");
        assert!(jump_entry(&db, "different", entry_id).is_err());
        Ok(())
    }

    #[test]
    fn resumed_conversation_counts_identical_inputs_in_new_sessions() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        record(
            &db,
            &json!({"event_id":"old","workspace_id":"w","session_id":"old",
            "conversation_id":"chat","provider":"claude","prompt":"repeat","sent_at":1}),
        )?;
        let query = json!({"workspace_id":"w","session_id":"old","conversation_id":"chat"});
        assert_eq!(
            entries(&db, &query)?["items"][0]["conversation_prompt_count"],
            1
        );
        record(
            &db,
            &json!({"event_id":"other","workspace_id":"w","session_id":"other",
            "conversation_id":"unrelated","provider":"claude","prompt":"repeat","sent_at":2}),
        )?;
        record(
            &db,
            &json!({"event_id":"new","workspace_id":"w","session_id":"new",
            "conversation_id":"chat","provider":"claude","prompt":"repeat","sent_at":3}),
        )?;
        let entry = &entries(&db, &query)?["items"][0];
        assert_eq!(entry["prompt_count"], 1);
        assert_eq!(entry["conversation_prompt_count"], 2);
        Ok(())
    }

    #[test]
    fn duplicate_prompt_rank_follows_pty_order_when_capture_arrives_late() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        let query =
            json!({"workspace_id":"w","session_id":"s","conversation_id":"","order":"oldest"});
        for (id, at, offset) in [("second", 1, 500), ("first", 2, 100)] {
            record(
                &db,
                &json!({"event_id":id,"workspace_id":"w","session_id":"s",
                "provider":"claude","prompt":"repeat","output_offset":offset,"sent_at":at}),
            )?;
        }
        let result = entries(&db, &query)?;
        assert_eq!(result["items"][0]["prompt_rank"], 2);
        assert_eq!(result["items"][1]["prompt_rank"], 1);
        Ok(())
    }

    #[test]
    fn anchors_are_inclusive_ordered_session_scoped_and_indexed() -> Result<()> {
        let db = store::open(Path::new(":memory:"))?;
        for (event, session, offset) in [
            ("a", "s", 10),
            ("b", "s", 20),
            ("c", "s", 20),
            ("d", "s", 30),
            ("e", "other", 20),
        ] {
            record(
                &db,
                &json!({"event_id":event,"workspace_id":"w","session_id":session,"provider":"shell","prompt":"ls","output_offset":offset}),
            )?;
        }
        record(
            &db,
            &json!({"event_id":"none","workspace_id":"w","session_id":"s","provider":"shell","prompt":"ls"}),
        )?;
        assert_eq!(anchors(&db, "s", 10, 20)?, [10, 20, 20]);
        assert_eq!(anchors(&db, "s", 11, 29)?, [20, 20]);
        assert!(anchors(&db, "s", 31, 99)?.is_empty());
        let plan: String = db.query_row(
            "EXPLAIN QUERY PLAN SELECT output_offset FROM input_history WHERE session_id='s' AND output_offset BETWEEN 1 AND 2",
            [],
            |row| row.get(3),
        )?;
        assert!(
            plan.contains("idx_input_history_session_output_offset"),
            "{plan}"
        );
        Ok(())
    }

    #[test]
    fn profile_columns_ship_in_a_new_migration_and_leave_shipped_21_unchanged() {
        let schema: Value = serde_json::from_str(include_str!("../schema.json")).unwrap();
        let statements = |version: &str| -> Vec<String> {
            schema["migrations"][version]
                .as_array()
                .unwrap()
                .iter()
                .map(|statement| statement.as_str().unwrap().to_owned())
                .collect()
        };
        let shipped = statements("21");
        assert_eq!(shipped.len(), 3);
        assert!(shipped[0].ends_with("ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0"));
        assert!(shipped
            .iter()
            .all(|statement| !statement.contains("profile")));
        let added = statements("22");
        assert!(added[0].contains("profile_known INTEGER NOT NULL DEFAULT 0"));
        assert!(added[1].ends_with("ADD COLUMN profile_id TEXT"));
        assert!(added[2].contains("VALUES(22,"));
    }
}
