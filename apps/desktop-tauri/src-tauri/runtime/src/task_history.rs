//! Per-request task state on `input_history` rows.
//!
//! A hook event is attached to a saved input only when workspace, terminal,
//! provider, conversation and provider turn ID all match exactly one row.
//! Prompt text, ordering and time are never used as evidence. `ended` means the
//! response finished, not that the requested work succeeded.
//! A managed send is saved before its hook; the submit hook names that row by
//! `event_id` through the send's receipt.
use crate::store::{rows, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

const OPEN: &str = "task_state IN ('accepted','running','blocked')";

/// Identity carried by a single hook payload.
#[derive(Clone, Copy)]
pub struct Turn<'a> {
    pub workspace_id: &'a str,
    pub session_id: &'a str,
    pub provider: &'a str,
    pub conversation_id: &'a str,
    pub turn_id: &'a str,
}

impl Turn<'_> {
    fn complete(&self) -> bool {
        [
            self.workspace_id,
            self.session_id,
            self.provider,
            self.conversation_id,
            self.turn_id,
        ]
        .iter()
        .all(|part| !part.is_empty())
    }
}

/// Link the row of this submit: saved by the hook itself, or earlier by a
/// managed send that may not have known the conversation yet. `event_id` is
/// `None` when no single row is known to be the submitted one. A turn that receives a second
/// input cannot name the request its response belongs to, so all of its rows
/// become `unknown`. Returns whether any row changed.
pub fn submitted(db: &Connection, turn: Turn, event_id: Option<&str>, now: i64) -> Result<bool> {
    if !turn.complete() {
        return Ok(false);
    }
    let others: i64 = db.query_row(
        "SELECT COUNT(*) FROM input_history
         WHERE workspace_id=?1 AND session_id=?2 AND provider=?3 AND conversation_id=?4
           AND turn_id=?5 AND event_id IS NOT ?6",
        params![
            turn.workspace_id,
            turn.session_id,
            turn.provider,
            turn.conversation_id,
            turn.turn_id,
            event_id
        ],
        |row| row.get(0),
    )?;
    let mut changed = 0;
    if let Some(event_id) = event_id {
        changed += db.execute(
            "UPDATE input_history SET conversation_id=?4,turn_id=?5,task_state=?6,task_updated_at=?7
             WHERE event_id=?8 AND turn_id IS NULL
               AND workspace_id=?1 AND session_id=?2 AND provider=?3 AND conversation_id IN (?4,'')",
            params![
                turn.workspace_id,
                turn.session_id,
                turn.provider,
                turn.conversation_id,
                turn.turn_id,
                if others == 0 { "accepted" } else { "unknown" },
                now,
                event_id
            ],
        )?;
    }
    if others > 0 {
        changed += db.execute(
            "UPDATE input_history SET task_state='unknown',result_excerpt=NULL,task_updated_at=?6
             WHERE workspace_id=?1 AND session_id=?2 AND provider=?3 AND conversation_id=?4
               AND turn_id=?5 AND task_state!='unknown'",
            params![
                turn.workspace_id,
                turn.session_id,
                turn.provider,
                turn.conversation_id,
                turn.turn_id,
                now
            ],
        )?;
    }
    Ok(changed > 0)
}

/// Apply a later hook of the same turn. `event` is the normalized hook signal
/// and `excerpt` must come from this very payload. Events arriving before their
/// submit find no row and are dropped. `unknown` is never left again.
pub fn observed(
    db: &Connection,
    turn: Turn,
    event: &str,
    excerpt: Option<&str>,
    aborted: bool,
    now: i64,
) -> Result<bool> {
    if !turn.complete() {
        return Ok(false);
    }
    let found = rows(
        db,
        "SELECT id,task_state,result_excerpt FROM input_history
         WHERE workspace_id=?1 AND session_id=?2 AND provider=?3 AND conversation_id=?4
           AND turn_id=?5 LIMIT 2",
        params![
            turn.workspace_id,
            turn.session_id,
            turn.provider,
            turn.conversation_id,
            turn.turn_id
        ],
    )?;
    let [row] = found.as_slice() else {
        return Ok(false);
    };
    let state = row["task_state"].as_str().unwrap_or("unknown");
    if state == "unknown" {
        return Ok(false);
    }
    let open = matches!(state, "accepted" | "running" | "blocked");
    let old = row["result_excerpt"].as_str();
    let new: Option<String> = excerpt
        .map(|text| text.chars().take(160).collect::<String>())
        .filter(|text| !text.trim().is_empty());
    let new = new.as_deref();
    let (next, result) = match event {
        "PostToolUse" if open => ("running", old),
        "PermissionRequest" if open => ("blocked", old),
        "AssistantResponse" if new.is_some() && (open || old.is_none()) => (state, new),
        "Stop" if open => ("ended", new.or(old)),
        // A repeated end counts once; a different answer is conflicting evidence.
        "Stop" if state == "error" || new.is_some_and(|new| old.is_some_and(|old| old != new)) => {
            ("unknown", None)
        }
        "StopFailure" if open => (if aborted { "unknown" } else { "error" }, old),
        "StopFailure" if state == "ended" => ("unknown", None),
        _ => return Ok(false),
    };
    if next == state && result == old {
        return Ok(false);
    }
    db.execute(
        "UPDATE input_history SET task_state=?1,result_excerpt=?2,task_updated_at=?3 WHERE id=?4",
        params![next, result, now, row["id"].as_i64()],
    )?;
    Ok(true)
}

/// The signal source of a terminal is gone. Unfinished requests become
/// `unknown` and keep the time of their last confirmed signal. With
/// `keep_conversation`, only requests of other conversations are affected.
pub fn interrupted(
    db: &Connection,
    session_id: &str,
    keep_conversation: Option<&str>,
) -> Result<bool> {
    let changed = db.execute(
        &format!(
            "UPDATE input_history SET task_state='unknown'
             WHERE session_id=?1 AND {OPEN} AND (?2 IS NULL OR conversation_id!=?2)"
        ),
        params![session_id, keep_conversation],
    )?;
    Ok(changed > 0)
}

const NOT_FOUND: &str = "Task not found";

fn report(
    workspace: &str,
    task_id: &str,
    entry_id: Option<i64>,
    session_id: &str,
    delivery: &str,
    state: &str,
    updated_at: Option<i64>,
) -> Value {
    json!({"workspace_id":workspace,"task_id":task_id,"entry_id":entry_id,
        "session_id":session_id,"delivery":delivery,"state":state,"updated_at":updated_at})
}

/// One request by `task_id` (`input_history.event_id`, or `followup:<id>` while
/// still queued) or by history `entry_id`. Hidden, unknown and foreign-workspace
/// requests are indistinguishable.
pub fn status(db: &Connection, p: &Value) -> Result<Value> {
    let workspace = crate::store::text(p, "workspace_id")?;
    let task_id = p["task_id"].as_str().filter(|id| !id.is_empty());
    let entry_id = p["entry_id"].as_i64();
    if task_id.is_none() && entry_id.is_none() {
        return Err(NOT_FOUND.into());
    }
    let row = rows(
        db,
        "SELECT id,event_id,workspace_id,session_id,task_state,task_updated_at,result_excerpt,hidden_by
         FROM input_history WHERE (?1 IS NULL OR event_id=?1) AND (?2 IS NULL OR id=?2)",
        params![task_id, entry_id],
    )?
    .pop();
    let mut result = if let Some(row) = &row {
        if row["workspace_id"] != workspace || !row["hidden_by"].is_null() {
            return Err(NOT_FOUND.into());
        }
        report(
            workspace,
            row["event_id"].as_str().unwrap_or_default(),
            row["id"].as_i64(),
            row["session_id"].as_str().unwrap_or_default(),
            "submitted",
            row["task_state"].as_str().unwrap_or("unknown"),
            row["task_updated_at"].as_i64(),
        )
    } else {
        // Not in history: a follow-up that has not been sent.
        let task_id = task_id.filter(|_| entry_id.is_none()).ok_or(NOT_FOUND)?;
        let id = task_id.strip_prefix("followup:").ok_or(NOT_FOUND)?;
        let (session, status, reason, updated): (String, String, String, i64) = db
            .query_row(
                "SELECT session_id,status,COALESCE(result,''),updated_at
                 FROM agent_followups WHERE id=? AND workspace_id=?",
                [id, workspace],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or(NOT_FOUND)?;
        let delivery = match status.as_str() {
            "pending" | "paused" | "claimed" => "queued",
            "cancelled" => "cancelled",
            // Enter may or may not have reached the CLI.
            "failed"
                if reason.starts_with("submit uncertain")
                    || reason == "delivery interrupted before confirmation" =>
            {
                "unknown"
            }
            "failed" => "failed",
            _ => "unknown",
        };
        report(
            workspace,
            task_id,
            None,
            &session,
            delivery,
            "unknown",
            Some(updated * 1000),
        )
    };
    if p["include_excerpt"] == true {
        result["result_excerpt"] = row.map_or(Value::Null, |row| row["result_excerpt"].clone());
    }
    Ok(result)
}

/// Add `task_id`, `state` and `updated_at` to a listed history entry.
pub fn annotate(db: &Connection, item: &mut Value) -> Result<()> {
    let found = rows(
        db,
        "SELECT event_id AS task_id,COALESCE(task_state,'unknown') AS state,
           task_updated_at AS updated_at FROM input_history WHERE id=?",
        [item["id"].as_i64()],
    )?;
    if let Some(found) = found.first() {
        for key in ["task_id", "state", "updated_at"] {
            item[key] = found[key].clone();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{input_history, store};
    use std::path::Path;

    const TURN: Turn<'static> = Turn {
        workspace_id: "w",
        session_id: "s",
        provider: "codex",
        conversation_id: "c",
        turn_id: "t1",
    };

    fn database() -> Result<Connection> {
        store::open(Path::new(":memory:"))
    }

    fn input(db: &Connection, turn: Turn, event_id: &str, prompt: &str) -> Result<()> {
        input_history::record(
            db,
            &json!({"event_id":event_id,"workspace_id":turn.workspace_id,
                "session_id":turn.session_id,"provider":turn.provider,
                "conversation_id":turn.conversation_id,"prompt":prompt}),
        )?;
        Ok(())
    }

    fn submit(db: &Connection, turn: Turn, event_id: &str, prompt: &str) -> Result<()> {
        input(db, turn, event_id, prompt)?;
        submitted(db, turn, Some(event_id), 10)?;
        Ok(())
    }

    fn end(db: &Connection, turn: Turn, excerpt: &str) -> Result<bool> {
        observed(db, turn, "Stop", Some(excerpt), false, 20)
    }

    /// (state, excerpt) of a row; `("", "")` when the row has no task.
    fn task(db: &Connection, event_id: &str) -> Result<(String, String)> {
        Ok(db.query_row(
            "SELECT COALESCE(task_state,''),COALESCE(result_excerpt,'')
             FROM input_history WHERE event_id=?",
            [event_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    }

    fn is(state: &str, excerpt: &str) -> (String, String) {
        (state.into(), excerpt.into())
    }

    #[test]
    fn same_text_ending_in_reverse_order_keeps_each_excerpt() -> Result<()> {
        let db = database()?;
        let b = Turn {
            turn_id: "t2",
            ..TURN
        };
        submit(&db, TURN, "a", "run tests")?;
        submit(&db, b, "b", "run tests")?;
        assert!(end(&db, b, "answer B")?);
        assert_eq!(task(&db, "a")?, is("accepted", ""));
        assert!(end(&db, TURN, "answer A")?);
        assert_eq!(task(&db, "a")?, is("ended", "answer A"));
        assert_eq!(task(&db, "b")?, is("ended", "answer B"));
        Ok(())
    }

    #[test]
    fn mixed_conversations_sharing_a_turn_id_stay_apart() -> Result<()> {
        let db = database()?;
        let one = Turn {
            provider: "claude",
            ..TURN
        };
        let two = Turn {
            conversation_id: "c2",
            ..one
        };
        submit(&db, one, "a", "same prompt")?;
        submit(&db, two, "b", "same prompt")?;
        assert!(end(&db, two, "answer two")?);
        assert_eq!(task(&db, "a")?, is("accepted", ""));
        assert!(end(&db, one, "answer one")?);
        assert_eq!(task(&db, "a")?, is("ended", "answer one"));
        assert_eq!(task(&db, "b")?, is("ended", "answer two"));
        Ok(())
    }

    #[test]
    fn every_identity_part_must_match() -> Result<()> {
        let db = database()?;
        submit(&db, TURN, "a", "prompt")?;
        for other in [
            Turn {
                workspace_id: "other",
                ..TURN
            },
            Turn {
                session_id: "other",
                ..TURN
            },
            Turn {
                provider: "cursor-agent",
                ..TURN
            },
            Turn {
                conversation_id: "other",
                ..TURN
            },
            Turn {
                turn_id: "other",
                ..TURN
            },
            Turn {
                conversation_id: "",
                ..TURN
            },
            Turn {
                turn_id: "",
                ..TURN
            },
        ] {
            assert!(!end(&db, other, "foreign")?);
        }
        assert_eq!(task(&db, "a")?, is("accepted", ""));
        Ok(())
    }

    #[test]
    fn missing_identifiers_and_early_ends_are_never_guessed() -> Result<()> {
        let db = database()?;
        // Without a turn ID the row stays a plain sent record.
        let anonymous = Turn {
            turn_id: "",
            ..TURN
        };
        submit(&db, anonymous, "plain", "prompt")?;
        assert!(!end(&db, TURN, "answer")?);
        assert_eq!(task(&db, "plain")?, is("", ""));
        // The end came first: the later submit does not receive it.
        submit(&db, TURN, "late", "prompt")?;
        assert_eq!(task(&db, "late")?, is("accepted", ""));
        Ok(())
    }

    #[test]
    fn duplicates_apply_once_and_conflicts_become_unknown() -> Result<()> {
        let db = database()?;
        submit(&db, TURN, "a", "prompt")?;
        submit(&db, TURN, "a", "prompt")?;
        assert_eq!(task(&db, "a")?, is("accepted", ""));
        assert!(end(&db, TURN, "answer")?);
        assert!(!end(&db, TURN, "answer")?);
        assert!(!observed(&db, TURN, "PostToolUse", None, false, 30)?);
        assert_eq!(task(&db, "a")?, is("ended", "answer"));
        assert!(end(&db, TURN, "different answer")?);
        assert_eq!(task(&db, "a")?, is("unknown", ""));
        assert!(!end(&db, TURN, "answer")?);

        let failed = Turn {
            turn_id: "t2",
            ..TURN
        };
        submit(&db, failed, "f", "prompt")?;
        assert!(observed(&db, failed, "StopFailure", None, false, 20)?);
        assert_eq!(task(&db, "f")?, is("error", ""));
        assert!(end(&db, failed, "answer")?);
        assert_eq!(task(&db, "f")?, is("unknown", ""));

        let aborted = Turn {
            turn_id: "t3",
            ..TURN
        };
        submit(&db, aborted, "x", "prompt")?;
        assert!(observed(&db, aborted, "StopFailure", None, true, 20)?);
        assert_eq!(task(&db, "x")?, is("unknown", ""));
        Ok(())
    }

    #[test]
    fn a_second_input_in_one_turn_is_ambiguous() -> Result<()> {
        let db = database()?;
        submit(&db, TURN, "a", "first")?;
        submit(&db, TURN, "b", "steer")?;
        assert!(!end(&db, TURN, "answer")?);
        assert_eq!(task(&db, "a")?, is("unknown", ""));
        assert_eq!(task(&db, "b")?, is("unknown", ""));
        // Same when the second input was a managed send that saved no new row.
        let next = Turn {
            turn_id: "t2",
            ..TURN
        };
        submit(&db, next, "c", "first")?;
        assert!(submitted(&db, next, None, 15)?);
        assert!(!end(&db, next, "answer")?);
        assert_eq!(task(&db, "c")?, is("unknown", ""));
        Ok(())
    }

    #[test]
    fn progress_response_and_interruption() -> Result<()> {
        let db = database()?;
        let done = Turn {
            turn_id: "done",
            ..TURN
        };
        submit(&db, done, "done", "prompt")?;
        end(&db, done, "kept")?;
        submit(&db, TURN, "a", "prompt")?;
        assert!(observed(&db, TURN, "PermissionRequest", None, false, 11)?);
        assert_eq!(task(&db, "a")?, is("blocked", ""));
        assert!(observed(&db, TURN, "PostToolUse", None, false, 12)?);
        let text = Some("own response");
        assert!(observed(&db, TURN, "AssistantResponse", text, false, 13)?);
        assert_eq!(task(&db, "a")?, is("running", "own response"));
        assert!(!interrupted(&db, "s", Some("c"))?);
        assert!(interrupted(&db, "s", None)?);
        assert_eq!(task(&db, "a")?, is("unknown", "own response"));
        assert_eq!(task(&db, "done")?, is("ended", "kept"));
        let at: i64 = db.query_row(
            "SELECT task_updated_at FROM input_history WHERE event_id='a'",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(at, 13);
        Ok(())
    }

    #[test]
    fn entries_expose_an_optional_task_without_unhiding() -> Result<()> {
        let db = database()?;
        input(&db, TURN, "plain", "old")?;
        submit(&db, TURN, "a", "linked")?;
        end(&db, TURN, "answer")?;
        let query = json!({"workspace_id":"w","session_id":"s","conversation_id":"c"});
        let listed = input_history::entries(&db, &query)?;
        let items = listed["items"].as_array().unwrap();
        assert_eq!(
            items[0]["task"],
            json!({"state":"ended","updated_at":20,"result_excerpt":"answer"})
        );
        assert_eq!(items[1].get("task"), None);
        assert_eq!(items[0].get("task_state"), None::<&Value>);
        input_history::hide(&db, &json!({"workspace_id":"w","all":true}))?;
        end(&db, TURN, "changed")?;
        assert_eq!(input_history::entries(&db, &query)?["items"], json!([]));
        Ok(())
    }

    #[test]
    fn a_saved_send_is_linked_once_and_learns_its_conversation() -> Result<()> {
        let db = database()?;
        let opening = Turn {
            conversation_id: "",
            ..TURN
        };
        input(&db, opening, "sent", "prompt")?;
        for other in [
            Turn {
                provider: "claude",
                ..TURN
            },
            Turn {
                session_id: "other",
                ..TURN
            },
        ] {
            assert!(!submitted(&db, other, Some("sent"), 10)?);
        }
        assert!(submitted(&db, TURN, Some("sent"), 10)?);
        assert!(!submitted(&db, TURN, Some("sent"), 11)?);
        assert!(end(&db, TURN, "answer")?);
        assert_eq!(task(&db, "sent")?, is("ended", "answer"));
        // A row of a known other conversation is never moved.
        input(&db, TURN, "switched", "prompt")?;
        let next = Turn {
            conversation_id: "c2",
            turn_id: "t2",
            ..TURN
        };
        assert!(!submitted(&db, next, Some("switched"), 12)?);
        assert_eq!(task(&db, "switched")?, is("", ""));
        Ok(())
    }

    #[test]
    fn status_follows_a_followup_from_queue_to_answer() -> Result<()> {
        use crate::followups;
        let db = database()?;
        let add = || -> Result<String> {
            let row = followups::schedule(
                &db,
                "s",
                "w",
                "codex",
                "c",
                (1, 1),
                "go",
                10,
                2,
                "at_time",
                0,
            )?;
            Ok(row["id"].as_str().unwrap().to_owned())
        };
        let id = add()?;
        let key = format!("followup:{id}");
        let query = json!({"workspace_id":"w","task_id":key,"include_excerpt":true});
        assert_eq!(
            status(&db, &query)?,
            json!({"workspace_id":"w","task_id":key,"entry_id":null,"session_id":"s",
                "delivery":"queued","state":"unknown","updated_at":2000,"result_excerpt":null})
        );
        assert!(followups::claim(&db, &id, 11)?);
        followups::finish(&db, &id, true, "sent", 12, "")?;
        assert_eq!(status(&db, &query)?["delivery"], "submitted");
        assert!(submitted(&db, TURN, Some(&key), 13)?);
        assert_eq!(status(&db, &query)?["state"], "accepted");
        assert!(end(&db, TURN, "answer")?);
        let done = status(&db, &query)?;
        assert_eq!(done["state"], "ended");
        assert_eq!(done["result_excerpt"], "answer");
        let by_entry = status(
            &db,
            &json!({"workspace_id":"w","entry_id":done["entry_id"]}),
        )?;
        assert_eq!(by_entry["task_id"], key.as_str());
        assert_eq!(by_entry.get("result_excerpt"), None);

        for (reason, delivery) in [
            ("target agent changed", "failed"),
            ("submit uncertain: broken pipe", "unknown"),
        ] {
            let id = add()?;
            assert!(followups::claim(&db, &id, 11)?);
            followups::finish(&db, &id, false, reason, 12, "")?;
            let query = json!({"workspace_id":"w","task_id":format!("followup:{id}")});
            assert_eq!(status(&db, &query)?["delivery"], delivery);
        }
        let id = add()?;
        followups::cancel(&db, &id, 3)?;
        let cancelled = json!({"workspace_id":"w","task_id":format!("followup:{id}")});
        assert_eq!(status(&db, &cancelled)?["delivery"], "cancelled");

        let missing = |query: Value| status(&db, &query).unwrap_err().to_string();
        let mut errors = vec![
            missing(json!({"workspace_id":"x","task_id":key})),
            missing(json!({"workspace_id":"x","task_id":cancelled["task_id"]})),
            missing(json!({"workspace_id":"w","task_id":"nope"})),
            missing(json!({"workspace_id":"w"})),
        ];
        input_history::hide(&db, &json!({"workspace_id":"w","all":true}))?;
        errors.push(missing(query.clone()));
        errors.push(missing(
            json!({"workspace_id":"w","entry_id":done["entry_id"]}),
        ));
        assert!(errors.iter().all(|error| error == "Task not found"));
        Ok(())
    }

    #[test]
    fn archive_entries_report_status_only_on_request() -> Result<()> {
        let db = database()?;
        input(&db, TURN, "plain", "old")?;
        submit(&db, TURN, "a", "linked")?;
        let mut query = json!({"workspace_id":"w","entries_mode":true});
        let listed = input_history::groups(&db, &query)?;
        assert_eq!(listed["items"][0].get("task_id"), None);
        query["include_status"] = json!(true);
        let items = input_history::groups(&db, &query)?["items"].clone();
        let pick = |i: usize| {
            json!([
                items[i]["task_id"],
                items[i]["state"],
                items[i]["updated_at"]
            ])
        };
        assert_eq!(pick(0), json!(["a", "accepted", 10]));
        assert_eq!(pick(1), json!(["plain", "unknown", null]));
        query["entries_mode"] = json!(false);
        let grouped = input_history::groups(&db, &query)?;
        assert_eq!(grouped["items"][0].get("task_id"), None);
        Ok(())
    }

    #[test]
    fn migrates_old_history_and_marks_open_tasks_unknown_on_restart() -> Result<()> {
        let path = std::env::temp_dir()
            .join(format!("wincmux-task-schema-{}", store::id()))
            .join("wincmux.db");
        let version = |db: &Connection| {
            db.query_row("SELECT MAX(version) FROM schema_versions", [], |row| {
                row.get::<_, u32>(0)
            })
        };
        let backups = || -> Result<usize> {
            Ok(std::fs::read_dir(path.parent().unwrap())?
                .filter_map(|entry| entry.ok())
                .filter(|entry| entry.file_name().to_string_lossy().contains("pre-v27-"))
                .count())
        };
        {
            let db = store::open(&path)?;
            input(&db, TURN, "old", "kept prompt")?;
            db.execute_batch(
                "DELETE FROM schema_versions WHERE version>=27;
                 DROP INDEX idx_input_history_open_tasks;
                 ALTER TABLE input_history DROP COLUMN turn_id;
                 ALTER TABLE input_history DROP COLUMN task_state;
                 ALTER TABLE input_history DROP COLUMN task_updated_at;
                 ALTER TABLE input_history DROP COLUMN result_excerpt;",
            )?;
            assert_eq!(version(&db)?, 26);
        }
        assert_eq!(backups()?, 0);
        {
            let db = store::open(&path)?;
            assert_eq!(version(&db)?, 27);
            assert_eq!(task(&db, "old")?, is("", ""));
            submit(&db, TURN, "open", "prompt")?;
            let done = Turn {
                turn_id: "t2",
                ..TURN
            };
            submit(&db, done, "done", "prompt")?;
            end(&db, done, "answer")?;
        }
        let db = store::open(&path)?;
        assert_eq!(version(&db)?, 27);
        assert_eq!(backups()?, 1);
        assert_eq!(task(&db, "open")?, is("unknown", ""));
        assert_eq!(task(&db, "done")?, is("ended", "answer"));
        assert_eq!(task(&db, "old")?, is("", ""));
        assert!(!end(&db, TURN, "after restart")?);
        let prompt: String = db.query_row(
            "SELECT prompt FROM input_history WHERE event_id='old'",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(prompt, "kept prompt");
        drop(db);
        std::fs::remove_dir_all(path.parent().unwrap())?;
        Ok(())
    }
}
