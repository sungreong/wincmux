use super::*;

struct Repo(PathBuf);

impl Repo {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("wincmux-changes-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        let repo = Repo(path);
        repo.git(&["init", "-q", "-b", "main"]);
        repo.git(&["config", "user.name", "fixture"]);
        repo.git(&["config", "user.email", "fixture@invalid"]);
        repo.git(&["config", "core.autocrlf", "false"]);
        repo.git(&["config", "commit.gpgsign", "false"]);
        repo.git(&["config", "core.hooksPath", "no-hooks"]);
        repo
    }

    fn git(&self, args: &[&str]) {
        let status = Command::new("git")
            .args(args)
            .current_dir(&self.0)
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    fn write(&self, path: &str, content: impl AsRef<[u8]>) {
        let path = self.0.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    fn commit(&self) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "--allow-empty", "-m", "fixture"]);
    }

    fn snapshot(&self) -> Snapshot {
        capture(&self.0).unwrap()
    }
}

impl Drop for Repo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn summary(changes: &[Change]) -> Vec<(&str, &str, usize, usize)> {
    changes
        .iter()
        .map(|c| (c.path.as_str(), c.status.as_str(), c.additions, c.deletions))
        .collect()
}

#[test]
fn shows_only_edits_after_the_dirty_baseline_even_across_commits() {
    let repo = Repo::new();
    repo.write("a.txt", "one\ntwo\n");
    repo.commit();
    repo.write("a.txt", "one\ntwo\ndirty\n");
    repo.write("new.txt", "untracked\n");
    let before = repo.snapshot();
    repo.write("a.txt", "one\ntwo\ndirty\nlater\n");
    repo.commit();
    let changes = compare(&before, &repo.snapshot()).unwrap();
    assert_eq!(summary(&changes), [("a.txt", "M", 1, 0)]);
    assert_eq!(
        changes[0].diff,
        "--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,4 @@\n one\n two\n dirty\n+later\n"
    );
}

#[test]
fn refuses_parent_repository_and_reports_additions_and_deletions_at_root() {
    let repo = Repo::new();
    repo.write("sub/old file.txt", "gone\n");
    repo.write("swap", "file\n");
    repo.commit();
    assert!(capture(&repo.0.join("sub")).is_err());
    let before = repo.snapshot();
    fs::remove_file(repo.0.join("sub/old file.txt")).unwrap();
    fs::remove_file(repo.0.join("swap")).unwrap();
    repo.write("swap/inner", "x");
    repo.write("한글.txt", "");
    let changes = compare(&before, &repo.snapshot()).unwrap();
    assert_eq!(
        summary(&changes),
        [
            ("sub/old file.txt", "D", 0, 1),
            ("swap", "D", 0, 1),
            ("swap/inner", "A", 1, 0),
            ("한글.txt", "A", 0, 0),
        ]
    );
    assert!(changes[0]
        .diff
        .contains("+++ /dev/null\n@@ -1,1 +0,0 @@\n-gone\n"));
    assert!(changes[2].diff.contains("\n\\ No newline at end of file\n"));
}

#[test]
fn excludes_secrets_binaries_large_files_and_build_output() {
    let repo = Repo::new();
    let before = repo.snapshot();
    let key = format!("-----BEGIN {} KEY-----\n", "PRIVATE");
    for path in [
        ".env",
        "config/.env.local",
        "server.pem",
        "credentials.json",
        "node_modules/x.js",
        "target/out.rs",
    ] {
        repo.write(path, "value\n");
    }
    repo.write("notes.md", key);
    repo.write("image.png", [0u8, 1, 2]);
    repo.write("latin1.txt", [0xe9u8]);
    repo.write("large.txt", vec![b'a'; MAX_FILE_BYTES as usize + 1]);
    repo.write("src/credentials.rs", "fn main() {}\n");
    let after = repo.snapshot();
    assert_eq!(after.skipped, 10);
    assert_eq!(
        summary(&compare(&before, &after).unwrap()),
        [("src/credentials.rs", "A", 1, 0)]
    );
}

#[test]
fn newly_excluded_or_ignored_files_are_not_reported_as_deleted_or_added() {
    let repo = Repo::new();
    repo.write("turns-binary", "text\n");
    repo.write("logs/run.log", "text\n");
    repo.write("local.txt", "text\n");
    let before = repo.snapshot();
    repo.write("turns-binary", [0u8]);
    repo.write(".gitignore", "logs/\nlocal.txt\n");
    let after = repo.snapshot();
    let only_ignore_file = [(".gitignore", "A", 2, 0)];
    assert_eq!(
        summary(&compare(&before, &after).unwrap()),
        only_ignore_file
    );
    assert_eq!(
        summary(&compare(&after, &before).unwrap()),
        [(".gitignore", "D", 0, 2)]
    );
}

#[test]
fn refuses_another_branch_commit_or_repository() {
    let repo = Repo::new();
    repo.commit();
    let main = repo.snapshot();
    repo.git(&["checkout", "-q", "-b", "other"]);
    assert!(compare(&main, &repo.snapshot()).is_err());
    repo.git(&["checkout", "-q", "--detach"]);
    let detached = repo.snapshot();
    repo.commit();
    assert!(compare(&detached, &repo.snapshot()).is_err());
    let other = Repo::new();
    assert!(compare(&main, &other.snapshot()).is_err());
}

#[test]
fn rejects_folders_outside_git_without_leaking_the_path() {
    let path = std::env::temp_dir().join(format!("wincmux-plain-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&path).unwrap();
    let error = capture(&path).err().unwrap();
    fs::remove_dir(&path).unwrap();
    assert!(!error.contains("wincmux-plain"));
}

#[test]
fn leaves_the_repository_untouched_and_survives_serialization() {
    let repo = Repo::new();
    repo.write("a.txt", "a\n");
    repo.commit();
    repo.write("a.txt", "b\n");
    let index = fs::read(repo.0.join(".git/index")).unwrap();
    let before = repo.snapshot();
    let json = serde_json::to_string(&before).unwrap();
    let restored: Snapshot = serde_json::from_str(&json).unwrap();
    assert!(compare(&restored, &repo.snapshot()).unwrap().is_empty());
    assert_eq!(fs::read(repo.0.join(".git/index")).unwrap(), index);
}

#[cfg(windows)]
#[test]
fn does_not_follow_junctions() {
    let repo = Repo::new();
    let outside = Repo::new();
    outside.write("data/file.txt", "outside\n");
    repo.write("linked/file.txt", "inside\n");
    repo.commit();
    let before = repo.snapshot();
    fs::remove_dir_all(repo.0.join("linked")).unwrap();
    let status = Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(repo.0.join("linked"))
        .arg(outside.0.join("data"))
        .stdout(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success());
    let after = repo.snapshot();
    fs::remove_dir(repo.0.join("linked")).unwrap();
    assert!(!after.files.values().any(|text| text == "outside\n"));
    assert!(compare(&before, &after).unwrap().is_empty());
}

#[test]
fn head_file_matches_git_for_unborn_branch_and_detached_heads() {
    let repo = Repo::new();
    let check = || {
        let identity = identify(&repo.0).unwrap();
        let read = read_head(Path::new(&identity.git_dir)).unwrap();
        assert_eq!(read, query_head(&repo.0).unwrap());
        assert_eq!(read, identity.branch);
        read
    };
    assert_eq!(check(), "refs/heads/main");
    repo.commit();
    repo.git(&["checkout", "-q", "-b", "feature/한글"]);
    assert_eq!(check(), "refs/heads/feature/한글");
    repo.git(&["checkout", "-q", "--detach"]);
    assert!(check().starts_with("detached:"));
}

#[test]
fn captures_a_linked_worktree_and_refuses_its_subfolder() {
    let repo = Repo::new();
    repo.write("sub/a.txt", "a\n");
    repo.commit();
    let linked = Repo(repo.0.with_extension("linked"));
    let path = linked.0.to_str().unwrap();
    repo.git(&["worktree", "add", "-q", "-b", "linked", path]);
    assert!(linked.0.join(".git").is_file());
    let before = linked.snapshot();
    assert_eq!(before.identity.branch, "refs/heads/linked");
    assert_ne!(before.identity.git_dir, repo.snapshot().identity.git_dir);
    assert!(capture(&linked.0.join("sub")).is_err());
    linked.write("sub/a.txt", "b\n");
    let changes = compare(&before, &linked.snapshot()).unwrap();
    assert_eq!(summary(&changes), [("sub/a.txt", "M", 1, 1)]);
}

#[cfg(windows)]
#[test]
fn skips_the_git_for_windows_shim() {
    let root = Repo::new();
    let [cmd, real, other] = ["cmd", "mingw64/bin", "other"].map(|dir| root.0.join(dir));
    for dir in [&cmd, &real, &other] {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("git.exe"), "").unwrap();
    }
    let pick = |dir: &PathBuf| real_git([PathBuf::from("."), dir.clone()].into_iter()).unwrap();
    assert_eq!(pick(&cmd), real.join("git.exe"));
    assert_eq!(pick(&real), real.join("git.exe"));
    assert_eq!(pick(&other), other.join("git.exe"));
}

/// 시간 측정용. `cargo test -- --ignored --nocapture`로 직접 실행한다.
#[test]
#[ignore]
fn measures_capture_time_for_three_files() {
    let repo = Repo::new();
    for path in ["a.txt", "b.txt", "c.txt"] {
        repo.write(path, "value\n");
    }
    repo.commit();
    let mut times: Vec<Duration> = (0..15)
        .map(|_| {
            let started = Instant::now();
            // service의 시작 수집과 같이 identify 뒤 capture를 실행한다.
            identify(&repo.0).unwrap();
            repo.snapshot();
            started.elapsed()
        })
        .collect();
    times.sort();
    println!(
        "min {:?} median {:?} max {:?}",
        times[0], times[7], times[14]
    );
}

#[test]
fn line_diff_reconstructs_both_sides() {
    // 작은 입력 전체 조합으로 hunk의 줄 수와 내용을 확인한다.
    let inputs: Vec<String> = (0..81)
        .map(|mut n| {
            (0..4)
                .map(|_| {
                    let line = ["", "a\n", "b\n"][n % 3];
                    n /= 3;
                    line
                })
                .collect()
        })
        .collect();
    for old in &inputs {
        for new in &inputs {
            let result = diff::unified("f", Some(old), Some(new));
            let side = |skip: char| -> String {
                result
                    .text
                    .lines()
                    .skip(3)
                    .filter(|line| !line.starts_with(skip) && !line.starts_with('@'))
                    .map(|line| format!("{}\n", &line[1..]))
                    .collect()
            };
            if old != new {
                assert_eq!(&side('+'), old);
                assert_eq!(&side('-'), new);
            }
            assert_eq!(
                old.lines().count() + result.additions,
                new.lines().count() + result.deletions
            );
        }
    }
}
