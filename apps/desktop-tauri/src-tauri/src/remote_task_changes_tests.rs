use super::*;
use std::process::{Command, Stdio};
use std::sync::Arc;

/// 원격 셸 대신 이 PC의 POSIX sh로 같은 스크립트를 임시 저장소에서 실행한다.
struct Local {
    sh: PathBuf,
    dir: PathBuf,
    path: std::ffi::OsString,
}

impl Runner for Local {
    fn run(&self, script: String, input: Option<Vec<u8>>, limit: usize) -> Reply {
        let mut command = Command::new(&self.sh);
        command
            .arg("-c")
            .arg(script)
            .current_dir(&self.dir)
            .env("PATH", &self.path);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let result = (|| {
            let mut child = command.spawn().map_err(|e| e.to_string())?;
            let mut stdin = child.stdin.take().unwrap();
            std::io::Write::write_all(&mut stdin, &input.unwrap_or_default())
                .map_err(|e| e.to_string())?;
            drop(stdin);
            let output = child.wait_with_output().map_err(|e| e.to_string())?;
            if !output.status.success() {
                return Err(String::from_utf8_lossy(&output.stderr).into_owned());
            }
            if output.stdout.len() > limit {
                return Err("limit".into());
            }
            Ok(output.stdout)
        })();
        Box::pin(async move { result })
    }
}

/// 실행한 스크립트를 기록하고 미리 정한 응답을 돌려준다.
struct Fake {
    seen: Arc<Mutex<Vec<String>>>,
    tree: Mutex<Vec<&'static str>>,
}

impl Runner for Fake {
    fn run(&self, script: String, _: Option<Vec<u8>>, _: usize) -> Reply {
        self.seen.lock().unwrap().push(script.clone());
        let output = if script.contains("ls-files") {
            b"B:refs/heads/main\na.rs\0.env\0node_modules/x.js\0".to_vec()
        } else if script.contains("write-tree") {
            match self.tree.lock().unwrap().pop() {
                Some("fail") | None => b"E:index".to_vec(),
                Some(tree) => format!("B:refs/heads/main\nT:{tree}\n").into_bytes(),
            }
        } else {
            b"B:refs/heads/main\nM\0a.rs\0WINCMUX-SPLIT\x002\t1\ta.rs\0".to_vec()
        };
        Box::pin(async move { Ok(output) })
    }
}

fn temp() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("wincmux-remote-task-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

const A: &str = "1111111111111111111111111111111111111111";
const B: &str = "2222222222222222222222222222222222222222";

#[tokio::test]
async fn incomplete_list_cannot_advance_review() {
    let dir = temp();
    let store = Store::new(&dir);
    let run = Fake {
        seen: Arc::default(),
        tree: Mutex::new(vec![A]),
    };
    store
        .update(|d| d.workspaces.entry("ws".into()).or_default().enabled = true)
        .unwrap();
    let id = begin(&store, &run, "ws", "s1", "claude", "partial".into())
        .await
        .unwrap()
        .unwrap();
    let key = ("ws".to_string(), id.clone(), "all".to_string());
    let partial = Shown {
        key: key.clone(),
        from: A.into(),
        target: B.into(),
        paths: BTreeSet::new(),
        truncated: true,
    };
    show(&key, Some(partial));
    let input = json!({"id":id,"scope":"all","token":B});
    assert!(handle(&store, &run, "ws", "review", &input).await.is_err());
    assert!(find(&store, "ws", &id).unwrap().0.reviewed.is_none());
    show(&key, None);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn excludes_secrets_build_output_and_unsafe_names() {
    for path in [
        ".env",
        "a/.env.local",
        "id_rsa",
        "k.pem",
        "node_modules/x.js",
        "x/target/a.rs",
        "service-account.json",
        "a\nb",
        "../x",
        "a//b",
    ] {
        assert!(excluded(path), "{path}");
    }
    for path in [
        "src/main.rs",
        "secret_handler.rs",
        "it's a file.txt",
        "한글.md",
    ] {
        assert!(!excluded(path), "{path}");
    }
    let mixed = "ab".repeat(20);
    assert!(hash(&mixed).is_ok() && hash("abc").is_err() && hash(&mixed.to_uppercase()).is_err());
    assert!(hash("ab; rm -rf /aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").is_err());
}

#[test]
fn parses_status_and_counts_without_confusing_a_split_named_path() {
    let (rows, truncated) = parse_changes(
        b"A\0new.txt\0M\0WINCMUX-SPLIT\0WINCMUX-SPLIT\x003\t0\tnew.txt\0-\t-\timg.bin\0",
    );
    assert!(!truncated);
    assert_eq!(
        rows[0],
        json!({"path":"new.txt","status":"A","additions":3,"deletions":0,"binary":false})
    );
    assert_eq!(rows[1]["binary"], true);
    assert_eq!(rows.len(), 2);
}

#[tokio::test]
async fn records_only_when_enabled_and_never_shows_a_failed_capture_as_empty() {
    let dir = temp();
    let store = Store::new(&dir);
    let seen = Arc::new(Mutex::new(Vec::new()));
    // pop()은 뒤에서부터 꺼낸다: 시작 A, 종료 B, 다음 시작 실패.
    let run = Fake {
        seen: seen.clone(),
        tree: Mutex::new(vec!["fail", B, A]),
    };
    assert_eq!(
        begin(&store, &run, "ws", "s1", "claude", "off".into())
            .await
            .unwrap(),
        None
    );
    assert!(
        seen.lock().unwrap().is_empty(),
        "disabled workspace must not touch the remote"
    );
    store
        .update(|d| d.workspaces.entry("ws".into()).or_default().enabled = true)
        .unwrap();

    let id = begin(&store, &run, "ws", "s1", "claude", "first".into())
        .await
        .unwrap()
        .unwrap();
    let input = seen
        .lock()
        .unwrap()
        .iter()
        .any(|s| s.contains("update-index --add -z --stdin"));
    assert!(input);
    let (record, _) = find(&store, "ws", &id).unwrap();
    assert_eq!(
        (
            record.state.as_str(),
            record.start.as_deref(),
            record.skipped
        ),
        ("active", Some(A), 2)
    );
    assert!(finish(&store, &run, "ws", |r| r.session == "s1", false)
        .await
        .unwrap());
    let result = compare(&store, &run, "ws", &json!({"id":id}))
        .await
        .unwrap();
    assert_eq!(
        (
            result["status"].as_str(),
            result["token"].as_str(),
            result["active"].as_bool()
        ),
        (Some("ready"), Some(B), Some(false))
    );
    assert_eq!(result["files"][0]["path"], "a.rs");

    let review = handle(&store, &run, "ws", "review", &json!({"id":id,"token":A})).await;
    assert!(
        review.is_err(),
        "a finished record accepts only its frozen end"
    );
    handle(&store, &run, "ws", "review", &json!({"id":id,"token":B}))
        .await
        .unwrap();

    let failed = begin(&store, &run, "ws", "s1", "claude", "second".into())
        .await
        .unwrap()
        .unwrap();
    let result = compare(&store, &run, "ws", &json!({"id":failed}))
        .await
        .unwrap();
    assert_eq!(result["status"], "unavailable");
    assert!(result["reason"].as_str().unwrap().contains("시작 시점"));
    assert!(result.get("files").is_none());

    handle(&store, &run, "other", "settings", &json!({"enabled":true}))
        .await
        .unwrap();
    assert_eq!(listing(&store, "other").unwrap()["records"], json!([]));
    handle(&store, &run, "ws", "settings", &json!({"enabled":false}))
        .await
        .unwrap();
    assert_eq!(listing(&store, "ws").unwrap()["records"], json!([]));
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_new_request_or_closed_terminal_closes_the_previous_one_as_failed() {
    let dir = temp();
    let store = Store::new(&dir);
    store
        .update(|d| d.workspaces.entry("ws".into()).or_default().enabled = true)
        .unwrap();
    let run = Fake {
        seen: Default::default(),
        tree: Mutex::new(vec![B, A]),
    };
    live("s2", true);
    let first = begin(&store, &run, "ws", "s2", "codex", "one".into())
        .await
        .unwrap()
        .unwrap();
    let second = begin(&store, &run, "ws", "s2", "codex", "two".into())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(find(&store, "ws", &first).unwrap().0.state, "failed");
    live("s2", false);
    let list = listing(&store, "ws").unwrap();
    assert_eq!(list["records"][0]["id"], second.as_str());
    assert_eq!(
        list["records"][0]["state"], "failed",
        "a closed terminal cannot freeze its end"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn diff_and_review_accept_only_what_compare_just_showed() {
    let dir = temp();
    let store = Store::new(&dir);
    store
        .update(|d| d.workspaces.entry("ws".into()).or_default().enabled = true)
        .unwrap();
    // pop() 순서: 시작 A, 진행 중 비교 B, 종료 A.
    let run = Fake {
        seen: Default::default(),
        tree: Mutex::new(vec![A, B, A]),
    };
    let id = begin(&store, &run, "ws", "s3", "claude", "one".into())
        .await
        .unwrap()
        .unwrap();
    let call = |op: &'static str, extra: Value| {
        let mut params = json!({"id":id,"token":B,"path":"a.rs"});
        for (key, value) in extra.as_object().unwrap() {
            params[key] = value.clone();
        }
        let (store, run) = (&store, &run);
        async move { handle(store, run, "ws", op, &params).await }
    };
    assert!(
        call("review", json!({})).await.is_err(),
        "nothing was shown yet"
    );
    assert!(call("compare", json!({"scope":"everything"}))
        .await
        .is_err());
    assert!(call("compare", json!({"scope":1})).await.is_err());
    assert_eq!(call("compare", json!({})).await.unwrap()["token"], B);
    call("diff", json!({})).await.unwrap();
    for bad in [
        json!({"token":A}),
        json!({"path":"other.rs"}),
        json!({"scope":"since_review"}),
        json!({"scope":"bad"}),
    ] {
        assert!(call("diff", bad.clone()).await.is_err(), "{bad}");
    }
    assert!(call("review", json!({"token":A})).await.is_err());
    assert!(call("review", json!({"scope":"since_review"}))
        .await
        .is_err());
    assert!(
        handle(&store, &run, "other", "review", &json!({"id":id,"token":B}))
            .await
            .is_err()
    );
    call("review", json!({})).await.unwrap();

    finish(&store, &run, "ws", |r| r.session == "s3", false)
        .await
        .unwrap();
    assert!(
        call("diff", json!({})).await.is_err(),
        "live token expires when the record ends"
    );
    assert!(call("review", json!({})).await.is_err());
    // 범위 없이 token만 보내는 review도 since_review 비교를 확인할 수 있다.
    assert_eq!(
        call("compare", json!({"scope":"since_review"}))
            .await
            .unwrap()["token"],
        A
    );
    call("review", json!({"token":A})).await.unwrap();

    // 종료 브랜치가 다르면 종료 비교를, 현재 브랜치가 다르면 진행 중 비교를 막는다.
    store
        .record("ws", &id, |r| {
            r.end_branch = Some("refs/heads/other".into())
        })
        .unwrap();
    let ended = call("compare", json!({})).await.unwrap();
    assert!(call("diff", json!({"token":A})).await.is_err());
    store
        .record("ws", &id, |r| {
            r.state = "active".into();
            r.branch = "refs/heads/other".into();
        })
        .unwrap();
    run.tree.lock().unwrap().push(B);
    let live_view = call("compare", json!({})).await.unwrap();
    for view in [ended, live_view] {
        assert_eq!(
            (view["status"].as_str(), view["reason"].as_str()),
            (Some("unavailable"), Some(OTHER_BRANCH))
        );
        assert!(view.get("files").is_none() && view.get("token").is_none());
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn snapshot_never_stores_private_keys_and_fails_over_the_total_limit() {
    let Some((sh, path)) = posix() else {
        eprintln!("POSIX sh가 없어 건너뜀");
        return;
    };
    let dir = temp();
    git(&dir, &["init", "-q"]);
    let body = format!("note\n  -----BEGIN OPENSSH {} KEY-----\nabc\n", "PRIVATE");
    std::fs::write(dir.join("it's a note.txt"), &body).unwrap();
    std::fs::write(dir.join("plain.txt"), "plain\n").unwrap();
    let run = Local {
        sh,
        dir: dir.clone(),
        path,
    };
    let snap = capture(&run).await.unwrap();
    let list = Command::new("git")
        .args(["ls-tree", "--name-only", &snap.tree])
        .current_dir(&dir)
        .output()
        .unwrap();
    assert_eq!(String::from_utf8_lossy(&list.stdout), "plain.txt\n");
    let blob = Command::new("git")
        .args(["hash-object", "it's a note.txt"])
        .current_dir(&dir)
        .output()
        .unwrap();
    let stored = Command::new("git")
        .args([
            "cat-file",
            "-e",
            String::from_utf8_lossy(&blob.stdout).trim(),
        ])
        .current_dir(&dir)
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(!stored.success(), "the key must not become a Git object");

    for index in 0..65 {
        std::fs::write(
            dir.join(format!("chunk{index}.txt")),
            vec![b'x'; 1024 * 1024],
        )
        .unwrap();
    }
    assert_eq!(capture(&run).await.err(), Some(reason("size")));
    std::fs::remove_dir_all(dir).unwrap();
}

fn posix() -> Option<(PathBuf, std::ffi::OsString)> {
    let original = std::env::var_os("PATH").unwrap_or_default();
    if cfg!(windows) {
        let usr = Path::new(r"C:\Program Files\Git\usr\bin");
        let sh = usr.join("sh.exe");
        sh.is_file().then(|| {
            let mut paths = vec![usr.to_path_buf()];
            paths.extend(std::env::split_paths(&original));
            (sh, std::env::join_paths(paths).unwrap())
        })
    } else {
        Some(("sh".into(), original))
    }
}

fn git(dir: &Path, args: &[&str]) {
    let status = Command::new("git")
        .args(args)
        .current_dir(dir)
        .stdout(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "{args:?}");
}

#[tokio::test]
async fn real_git_snapshot_keeps_the_user_index_and_skips_secrets_and_large_files() {
    let Some((sh, path)) = posix() else {
        eprintln!("POSIX sh가 없어 건너뜀");
        return;
    };
    let dir = temp();
    git(&dir, &["init", "-q"]);
    git(&dir, &["config", "user.email", "t@example.invalid"]);
    git(&dir, &["config", "user.name", "t"]);
    std::fs::write(dir.join("a.txt"), "one\n").unwrap();
    std::fs::write(dir.join("before.txt"), "old\n").unwrap();
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-qm", "init"]);
    std::fs::write(dir.join("before.txt"), "old\nuncommitted\n").unwrap();
    let run = Local {
        sh,
        dir: dir.clone(),
        path,
    };
    let index = std::fs::read(dir.join(".git/index")).unwrap();

    let start = capture(&run).await.unwrap();
    std::fs::write(dir.join("a.txt"), "one\ntwo\n").unwrap();
    std::fs::write(dir.join("it's new.txt"), "q\n").unwrap();
    std::fs::write(dir.join(".env"), "TOKEN=x\n").unwrap();
    std::fs::write(dir.join("big.txt"), "x".repeat(1100 * 1024)).unwrap();
    git(&dir, &["commit", "-qam", "during task"]);
    let end = capture(&run).await.unwrap();

    assert_eq!(start.branch, end.branch);
    assert!(end.skipped >= 1, ".env is skipped by name");
    let (rows, _) = changes(&run, &start.tree, &end.tree).await.unwrap();
    let paths: Vec<_> = rows
        .iter()
        .map(|r| (r["path"].as_str().unwrap(), r["status"].as_str().unwrap()))
        .collect();
    assert_eq!(
        paths,
        vec![("a.txt", "M"), ("it's new.txt", "A")],
        "commit during the task keeps the net change; prior edits and excluded files stay out"
    );
    let text = patch(&run, &start.tree, &end.tree, "it's new.txt")
        .await
        .unwrap();
    assert!(text.contains("+q"));
    assert!(patch(&run, &start.tree, &end.tree, ".env").await.is_err());
    assert!(changes(
        &run,
        &start.tree,
        "3333333333333333333333333333333333333333"
    )
    .await
    .unwrap_err()
    .contains("찾을 수 없습니다"));
    // 커밋으로 index는 바뀌지만 스냅샷 수집 자체는 사용자 index를 쓰지 않는다.
    let after_commit = std::fs::read(dir.join(".git/index")).unwrap();
    capture(&run).await.unwrap();
    assert_eq!(std::fs::read(dir.join(".git/index")).unwrap(), after_commit);
    assert_ne!(index, after_commit);

    std::fs::create_dir(dir.join("sub")).unwrap();
    let nested = Local {
        sh: run.sh.clone(),
        dir: dir.join("sub"),
        path: run.path.clone(),
    };
    assert_eq!(
        capture(&nested).await.err().as_deref(),
        Some("작업공간과 Git 저장소 루트가 다릅니다")
    );
    std::fs::remove_dir_all(dir).unwrap();
}

/// 시점 생성(write-tree)을 시험이 허용할 때까지 붙잡아 두는 원격.
struct Gate {
    entered: mpsc::UnboundedSender<()>,
    release: Arc<tokio::sync::Semaphore>,
}

impl Runner for Gate {
    fn run(&self, script: String, _: Option<Vec<u8>>, _: usize) -> Reply {
        let (entered, release) = (self.entered.clone(), self.release.clone());
        Box::pin(async move {
            if !script.contains("write-tree") {
                return Ok(b"B:refs/heads/main\na.rs\0".to_vec());
            }
            entered.send(()).unwrap();
            release.acquire().await.unwrap().forget();
            Ok(format!("B:refs/heads/main\nT:{A}\n").into_bytes())
        })
    }
}

struct Watched {
    dir: PathBuf,
    store: Store,
    events: mpsc::UnboundedSender<Event>,
    entered: mpsc::UnboundedReceiver<()>,
    release: Arc<tokio::sync::Semaphore>,
    worker: tokio::task::JoinHandle<()>,
}

impl Watched {
    /// `queued`는 작업자가 시작하기 전에 이미 밀려 있는 신호다.
    fn new(queued: Vec<Event>) -> Self {
        let dir = temp();
        let store = Store::new(&dir);
        store
            .update(|d| d.workspaces.entry("ws".into()).or_default().enabled = true)
            .unwrap();
        let (events, mut receiver) = mpsc::unbounded_channel();
        for event in queued {
            assert!(events.send(event).is_ok());
        }
        let (entered_sender, entered) = mpsc::unbounded_channel();
        let release = Arc::new(tokio::sync::Semaphore::new(0));
        let run = Gate {
            entered: entered_sender,
            release: release.clone(),
        };
        let owned = store.clone();
        let worker = tokio::spawn(async move {
            worker::drive(&owned, &run, "ws", "watched", "claude", &mut receiver).await;
        });
        Self {
            dir,
            store,
            events,
            entered,
            release,
            worker,
        }
    }

    fn send(&self, event: Event) {
        assert!(self.events.send(event).is_ok());
    }

    async fn capturing(&mut self) {
        tokio::time::timeout(Duration::from_secs(5), self.entered.recv())
            .await
            .expect("capture did not start")
            .unwrap();
    }

    fn records(&self) -> Vec<Record> {
        self.store
            .read(|data| data.workspaces["ws"].records.clone())
    }

    async fn settled(&self, title: &str, state: &str) -> Record {
        for _ in 0..500 {
            let found = self
                .records()
                .into_iter()
                .find(|r| r.title == title && r.state == state);
            if let Some(record) = found {
                return record;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("{title} never became {state}");
    }

    async fn start(&mut self, title: &str) {
        self.send(Event::Start(title.into()));
        self.capturing().await;
        self.release.add_permits(1);
        self.settled(title, "active").await;
    }

    async fn end(&mut self, title: &str) -> Record {
        self.send(Event::End(false));
        self.capturing().await;
        self.release.add_permits(1);
        self.settled(title, "done").await
    }

    async fn close(self) {
        drop(self.events);
        tokio::time::timeout(Duration::from_secs(5), self.worker)
            .await
            .expect("worker did not stop")
            .unwrap();
        std::fs::remove_dir_all(self.dir).unwrap();
    }
}

#[tokio::test]
async fn a_signal_during_start_capture_fails_that_request_only() {
    for (signal, why) in [
        (Event::End(false), "작업이 끝나"),
        (Event::Abandon, "세션이 끝났습니다"),
        (Event::Start("next".into()), "다음 요청"),
    ] {
        let next_starts = matches!(signal, Event::Start(_));
        let mut watched = Watched::new(Vec::new());
        watched.send(Event::Start("cut".into()));
        watched.capturing().await;
        watched.send(signal);
        let failed = watched.settled("cut", "failed").await;
        assert!(failed.reason.unwrap().contains(why), "{why}");
        assert!(failed.start.is_none() && failed.end.is_none());
        if next_starts {
            watched.capturing().await;
            watched.release.add_permits(1);
            watched.settled("next", "active").await;
        } else {
            // 중복·고아 종료는 아무 기록도 만들거나 바꾸지 않는다.
            watched.send(Event::End(false));
        }
        watched.start("later").await;
        watched.end("later").await;
        assert_eq!(watched.records().len(), 2 + usize::from(next_starts));
        watched.close().await;
    }
}

#[tokio::test]
async fn only_a_new_request_spoils_an_end_capture() {
    let mut watched = Watched::new(Vec::new());
    watched.start("kept").await;
    watched.send(Event::End(false));
    watched.capturing().await;
    watched.send(Event::End(true));
    watched.send(Event::Abandon);
    watched.release.add_permits(1);
    assert!(!watched.settled("kept", "done").await.error_end);

    watched.start("spoiled").await;
    watched.send(Event::End(false));
    watched.capturing().await;
    watched.send(Event::End(false));
    watched.send(Event::Start("next".into()));
    let spoiled = watched.settled("spoiled", "failed").await;
    assert!(spoiled.reason.unwrap().contains("종료 시점"));
    assert!(spoiled.end.is_none());
    watched.capturing().await;
    watched.release.add_permits(1);
    watched.settled("next", "active").await;
    watched.end("next").await;
    watched.close().await;
}

#[tokio::test]
async fn backlog_and_close_never_produce_a_done_record_or_touch_manual_ones() {
    let mut watched = Watched::new(vec![Event::Start("late".into()), Event::End(false)]);
    let failed = watched.settled("late", "failed").await;
    assert!(failed.start.is_none());
    assert!(
        watched.entered.try_recv().is_err(),
        "a finished request must not be captured"
    );

    let manual_run = Fake {
        seen: Default::default(),
        tree: Mutex::new(vec![A]),
    };
    let manual = begin(
        &watched.store,
        &manual_run,
        "ws",
        "manual:test",
        "manual",
        "by hand".into(),
    )
    .await
    .unwrap()
    .unwrap();
    watched.start("auto").await;
    watched.end("auto").await;

    watched.send(Event::Start("closing".into()));
    watched.capturing().await;
    drop(watched.events);
    watched.release.add_permits(1);
    watched.worker.await.unwrap();
    let records = watched
        .store
        .read(|data| data.workspaces["ws"].records.clone());
    assert!(records
        .iter()
        .any(|r| r.title == "closing" && r.state == "failed"));
    assert_eq!(
        find(&watched.store, "ws", &manual).unwrap().0.state,
        "active"
    );
    std::fs::remove_dir_all(watched.dir).unwrap();
}
