use super::*;

// 고정 hook 제한 시간 안에 수집하도록 fixture의 hook은 하나씩 실행한다.
static HOOK: Mutex<()> = Mutex::new(());

struct Fixture {
    dir: PathBuf,
    db: Arc<Mutex<Connection>>,
    workspace: String,
}

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("wincmux-actions-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("repo/sub")).unwrap();
        let db = crate::store::open(Path::new(":memory:")).unwrap();
        let p = json!({"name":"w","path":dir.join("repo"),"backend":"custom"});
        let created = crate::store::dispatch(&db, "workspace.create", &p).unwrap();
        let f = Fixture {
            workspace: created["workspace"]["id"].as_str().unwrap().into(),
            db: Arc::new(Mutex::new(db)),
            dir,
        };
        f.git(&["init", "-q", "-b", "main"]);
        f.git(&["config", "core.autocrlf", "false"]);
        f.write("a.txt", "start\r\n");
        f.write("sub/gone.txt", "gone\n");
        f.git(&["add", "-A"]);
        let who = ["-c", "user.name=f", "-c", "user.email=f@invalid"];
        f.git(&[&who[..], &["commit", "-q", "--no-gpg-sign", "-m", "f"][..]].concat());
        f
    }

    fn repo(&self) -> PathBuf {
        self.dir.join("repo")
    }

    fn git(&self, args: &[&str]) {
        let mut git = Command::new("git");
        git.args(args).current_dir(self.repo());
        assert!(git.stdout(Stdio::null()).status().unwrap().success());
    }

    fn write(&self, path: &str, text: &str) {
        fs::write(self.repo().join(path), text).unwrap();
    }

    fn read(&self, path: &str) -> String {
        fs::read_to_string(self.repo().join(path)).unwrap()
    }

    fn call(&self, method: &str, mut p: Value) -> Result<Value> {
        p["workspace_id"] = json!(self.workspace);
        rpc(&*self.db, method, &p)
    }

    fn turn(&self) -> Turn<'_> {
        Turn {
            workspace_id: &self.workspace,
            session_id: "s",
            provider: "claude",
            conversation_id: "c",
            turn_id: "t",
        }
    }

    /// 변경 기록을 켜고 요청 하나를 시작한다.
    fn submit(&self) -> i64 {
        self.call("task_changes.settings", json!({"enabled":true}))
            .unwrap();
        let entry = {
            let db = self.db.lock().unwrap();
            let p = json!({"workspace_id":self.workspace,"session_id":"s","event_id":"e",
                "provider":"claude","conversation_id":"c","prompt":"p"});
            crate::input_history::record(&db, &p).unwrap();
            assert!(crate::task_history::submitted(&db, self.turn(), Some("e"), 1).unwrap());
            db.query_row("SELECT id FROM input_history", [], |r| r.get(0))
                .unwrap()
        };
        let _slot = HOOK.lock().unwrap_or_else(|p| p.into_inner());
        hook(&self.db, self.turn(), "UserPromptSubmit");
        self.settle(entry, "active");
        entry
    }

    fn stop(&self, entry: i64) {
        {
            let db = self.db.lock().unwrap();
            let observed =
                crate::task_history::observed(&db, self.turn(), "Stop", None, false, 2).unwrap();
            assert!(observed);
        }
        let _slot = HOOK.lock().unwrap_or_else(|p| p.into_inner());
        hook(&self.db, self.turn(), "Stop");
        self.settle(entry, "ended");
    }

    fn settle(&self, entry: i64, expected: &str) {
        let started = Instant::now();
        while phase(&self.db.lock().unwrap(), entry).unwrap().as_deref() != Some(expected) {
            assert!(started.elapsed() < Duration::from_secs(20), "{expected}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn token(&self, entry: i64, scope: &str) -> String {
        let p = json!({"entry_id":entry,"scope":scope});
        let view = self.call("task_changes.list", p).unwrap();
        assert_eq!(view["status"], "ready", "{view}");
        view["token"].as_str().unwrap().into()
    }

    fn restore(&self, entry: i64, token: &str, path: &str) -> Result<Value> {
        let p = json!({"entry_id":entry,"scope":"all","token":token,"path":path});
        self.call("task_changes.restore", p)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn error(result: Result<Value>) -> String {
    result.unwrap_err().to_string()
}

fn backup(value: &Value) -> String {
    fs::read_to_string(value["backup"].as_str().unwrap()).unwrap()
}

#[test]
fn restores_modified_added_and_deleted_files_with_backups() {
    let f = Fixture::new();
    let entry = f.submit();
    let live = f.token(entry, "all");
    assert!(error(f.restore(entry, &live, "a.txt")).contains("종료된 작업"));
    f.write("a.txt", "end\n");
    f.write("new.txt", "added\n");
    fs::remove_dir_all(f.repo().join("sub")).unwrap();
    f.stop(entry);

    assert!(f.restore(entry, &live, "a.txt").is_err());
    let token = f.token(entry, "all");
    assert!(f.restore(entry, "other", "a.txt").is_err());
    assert!(f.restore(entry, &token, "../a.txt").is_err());
    assert!(f.restore(entry, &token, "missing.txt").is_err());

    let modified = f.restore(entry, &token, "a.txt").unwrap();
    assert_eq!(modified["path"], "a.txt");
    assert_eq!(f.read("a.txt"), "start\r\n");
    assert_eq!(backup(&modified), "end\n");
    // 두 번째 복구는 현재 내용이 종료 상태가 아니므로 거부한다.
    assert_eq!(error(f.restore(entry, &token, "a.txt")), CHANGED);

    let added = f.restore(entry, &token, "new.txt").unwrap();
    assert!(!f.repo().join("new.txt").exists());
    assert_eq!(backup(&added), "added\n");

    let deleted = f.restore(entry, &token, "sub/gone.txt").unwrap();
    assert!(deleted["backup"].is_null());
    assert_eq!(f.read("sub/gone.txt"), "gone\n");
}

#[test]
fn refuses_later_edits_other_branches_and_stale_review_base() {
    let f = Fixture::new();
    let entry = f.submit();
    f.write("a.txt", "end\n");
    fs::remove_file(f.repo().join("sub/gone.txt")).unwrap();
    f.stop(entry);
    let token = f.token(entry, "all");

    f.write("a.txt", "user edit\n");
    assert_eq!(error(f.restore(entry, &token, "a.txt")), CHANGED);
    assert_eq!(f.read("a.txt"), "user edit\n");
    f.write("sub/gone.txt", "recreated\n");
    assert_eq!(error(f.restore(entry, &token, "sub/gone.txt")), CHANGED);
    assert_eq!(f.read("sub/gone.txt"), "recreated\n");

    f.write("a.txt", "end\n");
    f.git(&["checkout", "-q", "-b", "other"]);
    assert!(error(f.restore(entry, &token, "a.txt")).contains("브랜치"));
    assert_eq!(f.read("a.txt"), "end\n");
    f.git(&["checkout", "-q", "main"]);

    // 확인 시점이 현재 종료 상태가 되면 그 이후 변경은 없다.
    f.write("a.txt", "end\n");
    f.call(
        "task_changes.review",
        json!({"entry_id":entry,"token":token}),
    )
    .unwrap();
    let since = f.token(entry, "since_review");
    let p = json!({"entry_id":entry,"scope":"since_review","token":since,"path":"a.txt"});
    assert_eq!(error(f.call("task_changes.restore", p)), "File not found");
}

#[cfg(windows)]
#[test]
fn does_not_follow_a_junction() {
    let f = Fixture::new();
    let entry = f.submit();
    f.write("sub/gone.txt", "end\n");
    f.stop(entry);
    let token = f.token(entry, "all");

    let outside = f.dir.join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("gone.txt"), "end\n").unwrap();
    fs::remove_dir_all(f.repo().join("sub")).unwrap();
    let linked = Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .arg(f.repo().join("sub"))
        .arg(&outside)
        .stdout(Stdio::null())
        .status()
        .unwrap();
    assert!(linked.success());
    assert_eq!(error(f.restore(entry, &token, "sub/gone.txt")), UNSAFE);
    assert_eq!(
        fs::read_to_string(outside.join("gone.txt")).unwrap(),
        "end\n"
    );
    fs::remove_dir(f.repo().join("sub")).unwrap();
}

#[test]
fn creates_a_sibling_worktree_from_head_without_touching_the_source() {
    let f = Fixture::new();
    f.write("a.txt", "uncommitted\n");
    fs::write(
        f.repo().join(".git/hooks/post-checkout"),
        "#!/bin/sh\necho ran > hook-ran\n",
    )
    .unwrap();
    let made = f
        .call("task_changes.worktree", json!({"name":"feature-1"}))
        .unwrap();
    assert_eq!(made["branch"], "feature-1");
    let path = PathBuf::from(made["path"].as_str().unwrap());
    assert!(!made["path"].as_str().unwrap().starts_with(r"\\?\"));
    assert_eq!(
        fs::canonicalize(&path).unwrap(),
        fs::canonicalize(f.dir.join("repo-feature-1")).unwrap()
    );
    assert_eq!(fs::read_to_string(path.join("a.txt")).unwrap(), "start\r\n");
    assert!(!path.join("hook-ran").exists());
    assert_eq!(f.read("a.txt"), "uncommitted\n");
    assert_eq!(identify(&path).unwrap().branch, "refs/heads/feature-1");
}

#[test]
fn rejects_conflicting_and_unsafe_worktree_requests() {
    let f = Fixture::new();
    let make = |name: &str| f.call("task_changes.worktree", json!({"name":name}));
    f.git(&["branch", "Taken"]);
    f.git(&["branch", "group/one"]);
    for name in ["taken", "main", "group"] {
        assert!(error(make(name)).contains("브랜치"), "{name}");
        assert!(!f.dir.join(format!("repo-{name}")).exists());
    }
    fs::create_dir(f.dir.join("repo-empty")).unwrap();
    fs::write(f.dir.join("repo-file"), "keep").unwrap();
    for name in ["empty", "file"] {
        assert!(error(make(name)).contains("이미 있습니다"), "{name}");
    }
    assert_eq!(fs::read_to_string(f.dir.join("repo-file")).unwrap(), "keep");
    for name in [
        "", "..", "a/b", r"a\b", "-x", ".x", "x.", "x.lock", "a b", "nul", "COM1", "a@{1}",
    ] {
        assert!(make(name).is_err(), "{name}");
    }

    // 워크스페이스가 Git 최상위가 아니면 거절한다.
    let p = json!({"name":"s","path":f.repo().join("sub"),"backend":"custom"});
    let sub = crate::store::dispatch(&f.db.lock().unwrap(), "workspace.create", &p).unwrap();
    let p = json!({"workspace_id":sub["workspace"]["id"],"name":"fine"});
    assert!(rpc(&*f.db, "task_changes.worktree", &p).is_err());
}
