use super::*;
use std::process::{Command, Stdio};
use std::time::Instant;

// Keep the production hook deadline. Avoid starting Git simultaneously in
// unrelated fixtures on loaded Windows hosts. Requests within a test still overlap.
static FIXTURE_HOOK: Mutex<()> = Mutex::new(());

struct Fixture {
    dir: PathBuf,
    db: Arc<Mutex<Connection>>,
    workspace: String,
}

impl Fixture {
    /// 커밋 하나가 있는 저장소에서 `repo/<sub>`를 워크스페이스로 등록한다.
    fn new(sub: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("wincmux-task-svc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("repo/sub")).unwrap();
        let db = crate::store::open(Path::new(":memory:")).unwrap();
        let p = json!({"name":"w","path":dir.join("repo").join(sub),"backend":"custom"});
        let created = crate::store::dispatch(&db, "workspace.create", &p).unwrap();
        let f = Fixture {
            workspace: created["workspace"]["id"].as_str().unwrap().into(),
            db: Arc::new(Mutex::new(db)),
            dir,
        };
        f.git(&["init", "-q", "-b", "main"]);
        f.git(&["config", "core.autocrlf", "false"]);
        f.write("a.txt", "committed\n");
        f.git(&["add", "-A"]);
        let who = ["-c", "user.name=f", "-c", "user.email=f@invalid"];
        f.git(&[&who[..], &["commit", "-q", "--no-gpg-sign", "-m", "f"][..]].concat());
        f.call("task_changes.settings", json!({"enabled":true}))
            .unwrap();
        f
    }

    fn git(&self, args: &[&str]) {
        let mut git = Command::new("git");
        git.args(args).current_dir(self.dir.join("repo"));
        assert!(git.stdout(Stdio::null()).status().unwrap().success());
    }

    fn write(&self, path: &str, text: &str) {
        std::fs::write(self.dir.join("repo").join(path), text).unwrap();
    }

    fn call(&self, method: &str, mut p: Value) -> Result<Value> {
        p["workspace_id"] = json!(self.workspace);
        rpc(&*self.db, method, &p)
    }

    fn turn<'a>(&'a self, turn_id: &'a str) -> Turn<'a> {
        let workspace_id = &self.workspace;
        let (session_id, provider, conversation_id) = ("s", "claude", "c");
        Turn {
            workspace_id,
            session_id,
            provider,
            conversation_id,
            turn_id,
        }
    }

    /// 요청을 저장하고 UserPromptSubmit hook을 보낸다.
    fn submit(&self, turn_id: &str) -> i64 {
        let event = format!("e-{turn_id}");
        let id = {
            let db = self.db.lock().unwrap();
            let p = json!({"workspace_id":self.workspace,"session_id":"s","event_id":event,
                "provider":"claude","conversation_id":"c","prompt":"p"});
            crate::input_history::record(&db, &p).unwrap();
            let turn = self.turn(turn_id);
            assert!(crate::task_history::submitted(&db, turn, Some(&event), 1).unwrap());
            let sql = "SELECT id FROM input_history WHERE event_id=?";
            db.query_row(sql, [&event], |r| r.get(0)).unwrap()
        };
        let _slot = FIXTURE_HOOK.lock().unwrap();
        hook(&self.db, self.turn(turn_id), "UserPromptSubmit");
        id
    }

    fn stop(&self, turn_id: &str) {
        let db = self.db.lock().unwrap();
        let turn = self.turn(turn_id);
        assert!(crate::task_history::observed(&db, turn, "Stop", None, false, 2).unwrap());
        drop(db);
        let _slot = FIXTURE_HOOK.lock().unwrap();
        hook(&self.db, turn, "Stop");
    }

    fn list(&self, entry: i64, scope: &str) -> Value {
        let started = Instant::now();
        loop {
            let p = json!({"entry_id":entry,"scope":scope});
            let value = self.call("task_changes.list", p).unwrap();
            if value["status"] != "pending" || started.elapsed() > Duration::from_secs(20) {
                return value;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn diff(&self, entry: i64, view: &Value, scope: &str) -> Result<String> {
        let p = json!({"entry_id":entry,"scope":scope,"token":view["token"],"path":"a.txt"});
        Ok(self.call("task_changes.diff", p)?["diff"]
            .as_str()
            .unwrap()
            .into())
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn paths(view: &Value) -> Vec<&str> {
    let files = view["files"].as_array().unwrap();
    files
        .iter()
        .map(|file| file["path"].as_str().unwrap())
        .collect()
}

#[test]
fn records_from_submit_to_stop_and_reviews_the_shown_revision() {
    let f = Fixture::new("");
    f.call("task_changes.settings", json!({"enabled":false}))
        .unwrap();
    assert_eq!(
        f.call("task_changes.settings", json!({})).unwrap()["enabled"],
        false
    );
    f.write("a.txt", "preexisting\n");
    let off = f.submit("t0");
    assert_eq!(f.list(off, "all")["status"], "unavailable");
    f.stop("t0");

    f.call("task_changes.settings", json!({"enabled":true}))
        .unwrap();
    let entry = f.submit("t1");
    let empty = f.list(entry, "all");
    assert_eq!(
        (&empty["status"], &empty["active"]),
        (&json!("ready"), &json!(true))
    );
    assert!(paths(&empty).is_empty());
    assert_eq!(f.list(entry, "since_review")["status"], "unavailable");

    f.write("a.txt", "reviewed\n");
    let view = f.list(entry, "all");
    assert_eq!(paths(&view), ["a.txt"]);
    assert!(
        !view.to_string().contains("preexisting"),
        "list has no diff text"
    );
    assert!(f
        .diff(entry, &view, "all")
        .unwrap()
        .contains("-preexisting"));

    f.write("a.txt", "after review\n");
    let p = json!({"entry_id":entry,"token":view["token"]});
    f.call("task_changes.review", p).unwrap();
    let newer = f.list(entry, "since_review");
    let text = f.diff(entry, &newer, "since_review").unwrap();
    assert!(text.contains("-reviewed") && text.contains("+after review"));

    f.write("b.txt", "new\n");
    f.stop("t1");
    assert_eq!(f.list(entry, "all")["active"], false);
    f.write("a.txt", "outside\n");
    let frozen = f.list(entry, "all");
    assert_eq!(paths(&frozen), ["a.txt", "b.txt"]);
    let text = f.diff(entry, &frozen, "all").unwrap();
    assert!(text.contains("+after review") && !text.contains("outside"));

    f.call("task_changes.settings", json!({"enabled":false}))
        .unwrap();
    f.call("task_changes.settings", json!({"enabled":true}))
        .unwrap();
    assert_eq!(f.list(entry, "all")["status"], "unavailable");
    let sql = "SELECT COUNT(*) FROM task_change_blobs";
    let blobs: i64 =
        f.db.lock()
            .unwrap()
            .query_row(sql, [], |r| r.get(0))
            .unwrap();
    assert_eq!(blobs, 0);
}

#[test]
fn rejects_stale_tokens_and_foreign_or_hidden_entries() {
    let f = Fixture::new("");
    let entry = f.submit("t1");
    f.write("a.txt", "one\n");
    let old = f.list(entry, "all");
    f.write("a.txt", "two\n");
    let new = f.list(entry, "all");
    assert_ne!(old["token"], new["token"]);
    let review = |view: &Value| {
        let p = json!({"entry_id":entry,"token":view["token"]});
        f.call("task_changes.review", p)
    };
    assert!(review(&old).is_err() && f.diff(entry, &old, "all").is_err());
    assert!(review(&new).is_ok());

    let foreign = json!({"workspace_id":"other","entry_id":entry});
    let not_found = |result: Result<Value>| assert_eq!(result.unwrap_err().to_string(), NOT_FOUND);
    not_found(rpc(&*f.db, "task_changes.list", &foreign));
    not_found(f.call("task_changes.list", json!({"entry_id":entry + 100})));
    let sql = "UPDATE input_history SET hidden_by='x' WHERE id=?";
    f.db.lock().unwrap().execute(sql, [entry]).unwrap();
    not_found(f.call("task_changes.list", json!({"entry_id":entry})));
}

#[test]
fn summary_returns_only_counts_and_never_writes() {
    let f = Fixture::new("");
    let entry = f.submit("t1");
    let summary = || {
        f.call("task_changes.summary", json!({"entry_id":entry}))
            .unwrap()
    };
    let stored = || -> String {
        let sql = "SELECT COALESCE((SELECT group_concat(kind||token||meta) FROM task_change_snapshots),'')
            || (SELECT group_concat(COALESCE(reviewed_at,'-')||phase) FROM task_change_runs)
            || (SELECT COUNT(*) FROM task_change_blobs)";
        let db = f.db.lock().unwrap();
        db.query_row(sql, [], |r| r.get(0)).unwrap()
    };
    let wait = |ready: &dyn Fn() -> bool| {
        let started = Instant::now();
        while !ready() && started.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(ready());
    };
    // 시작 저장이 끝날 때까지 기다린다.
    wait(&|| phase(&f.db.lock().unwrap(), entry).unwrap().as_deref() == Some("active"));
    f.write("a.txt", "one\ntwo\n");
    let before = stored();
    let live = summary();
    assert_eq!(
        (&live["status"], &live["active"], &live["file_count"]),
        (&json!("pending"), &json!(true), &Value::Null)
    );
    assert_eq!(stored(), before);

    f.stop("t1");
    wait(&|| summary()["status"] != "pending");
    let before = stored();
    assert_eq!(
        summary(),
        json!({"status":"ready","active":false,"overlap":false,
            "file_count":1,"additions":2,"deletions":1,"skipped":0})
    );
    assert_eq!(stored(), before);
    assert!(!before.contains("shown:"));

    let foreign = json!({"workspace_id":"other","entry_id":entry});
    assert!(rpc(&*f.db, "task_changes.summary", &foreign).is_err());
    let sql = "UPDATE input_history SET hidden_by='x' WHERE id=?";
    f.db.lock().unwrap().execute(sql, [entry]).unwrap();
    let hidden = f.call("task_changes.summary", json!({"entry_id":entry}));
    assert_eq!(hidden.unwrap_err().to_string(), NOT_FOUND);
}

#[test]
fn marks_concurrent_requests_as_overlapping() {
    let f = Fixture::new("");
    let (first, second) = (f.submit("t1"), f.submit("t2"));
    assert_eq!(f.list(first, "all")["overlap"], true);
    assert_eq!(f.list(second, "all")["overlap"], true);
    f.stop("t1");
    f.stop("t2");
    let third = f.submit("t3");
    assert_eq!(f.list(third, "all")["overlap"], false);
}

impl Fixture {
    /// Claude Write 도구의 PostToolUse를 hook 프로세스와 코어 순서로 처리한다.
    fn edit(&self, turn_id: &str, file: &Path) {
        let p = json!({"tool_name":"Write","tool_input":{"file_path":file,"content":"code"},
            "tool_response":{"filePath":file}});
        if let Some(edited) = evidence::edited("claude", &p) {
            evidence::record(&*self.db, self.turn(turn_id), &edited);
        }
    }

    fn marks(&self, view: &Value) -> Vec<(String, String, bool)> {
        let files = view["files"].as_array().unwrap();
        files
            .iter()
            .map(|f| {
                let path = f["path"].as_str().unwrap().to_owned();
                let kind = f["evidence"].as_str().unwrap().to_owned();
                (path, kind, f["concurrent_edit"].as_bool().unwrap())
            })
            .collect()
    }

    fn edits(&self) -> Vec<String> {
        let db = self.db.lock().unwrap();
        let mut query = db.prepare("SELECT path FROM task_change_edits").unwrap();
        let rows = query.query_map([], |r| r.get(0)).unwrap();
        rows.collect::<rusqlite::Result<_>>().unwrap()
    }
}

fn row(path: &str, kind: &str, concurrent: bool) -> (String, String, bool) {
    (path.into(), kind.into(), concurrent)
}

#[test]
fn edit_events_mark_only_the_signalled_paths_of_an_active_request() {
    let f = Fixture::new("");
    let entry = f.submit("t1");
    f.list(entry, "all");
    f.write("a.txt", "edited by tool\n");
    f.write("b.txt", "edited by shell\n");
    f.edit("t1", &f.dir.join("repo/a.txt"));
    f.edit("t9", &f.dir.join("repo/b.txt"));
    std::fs::create_dir_all(f.dir.join("other/.git")).unwrap();
    f.edit("t1", &f.dir.join("other/b.txt"));
    let view = f.list(entry, "all");
    let expected = [
        row("a.txt", "edit_event", false),
        row("b.txt", "interval", false),
    ];
    assert_eq!(f.marks(&view), expected);
    let stored = f.edits();
    assert_eq!(stored, ["a.txt"]);
    assert!(!view.to_string().contains(f.dir.to_str().unwrap()));
    f.stop("t1");
    f.edit("t1", &f.dir.join("repo/b.txt"));
    assert_eq!(
        f.marks(&f.list(entry, "all")),
        expected,
        "ended requests stay fixed"
    );

    f.call("task_changes.settings", json!({"enabled":false}))
        .unwrap();
    assert!(f.edits().is_empty());
}

#[test]
fn concurrent_edit_needs_the_same_path_from_two_overlapping_requests() {
    let f = Fixture::new("");
    let (first, second) = (f.submit("t1"), f.submit("t2"));
    for entry in [first, second] {
        let view = f.list(entry, "all");
        assert_eq!(view["status"], "ready", "{view}");
    }
    f.write("a.txt", "both\n");
    f.write("b.txt", "first only\n");
    f.edit("t1", &f.dir.join("repo/a.txt"));
    f.edit("t2", &f.dir.join("repo/a.txt"));
    f.edit("t1", &f.dir.join("repo/b.txt"));
    let first_rows = [
        row("a.txt", "edit_event", true),
        row("b.txt", "edit_event", false),
    ];
    assert_eq!(f.marks(&f.list(first, "all")), first_rows);
    let second_rows = [
        row("a.txt", "edit_event", true),
        row("b.txt", "interval", false),
    ];
    assert_eq!(f.marks(&f.list(second, "all")), second_rows);
    f.stop("t1");
    f.stop("t2");
    assert_eq!(f.list(first, "all")["active"], false);
    assert_eq!(f.list(second, "all")["active"], false);

    std::thread::sleep(Duration::from_millis(5));
    let later = f.submit("t3");
    f.list(later, "all");
    f.write("a.txt", "later\n");
    f.edit("t3", &f.dir.join("repo/a.txt"));
    let rows = f.marks(&f.list(later, "all"));
    assert_eq!(rows, [row("a.txt", "edit_event", false)]);
}

#[test]
fn refuses_a_subfolder_and_a_branch_switch() {
    let f = Fixture::new("sub");
    let view = f.list(f.submit("t1"), "all");
    assert_eq!(view["status"], "unavailable");
    assert!(capture_at(&f.dir.join("repo/sub")).is_err());

    let f = Fixture::new("");
    let entry = f.submit("t1");
    assert_eq!(f.list(entry, "all")["status"], "ready");
    f.git(&["checkout", "-q", "-b", "other"]);
    let view = f.list(entry, "all");
    assert_eq!(
        (&view["status"], &view["files"]),
        (&json!("unavailable"), &json!([]))
    );
}
