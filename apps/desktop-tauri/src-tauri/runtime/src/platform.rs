use crate::{core::Core, store::Result, terminal::hidden_command};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    mem::size_of,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};
use windows::{
    core::{w, HSTRING, PCWSTR},
    Win32::{
        Foundation::{
            CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, HWND, LPARAM, LRESULT, WPARAM,
        },
        System::{
            Com::{
                CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
                COINIT_MULTITHREADED,
            },
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            LibraryLoader::GetModuleHandleW,
            Threading::{
                CreateMutexW, GetCurrentProcess, GetProcessTimes, OpenProcess,
                CREATE_BREAKAWAY_FROM_JOB, CREATE_NO_WINDOW, PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
        UI::{
            Shell::{
                ExtractIconExW, FOLDERID_Documents, SHGetKnownFolderPath, Shell_NotifyIconW,
                KF_FLAG_DONT_VERIFY, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE,
                NIM_MODIFY, NOTIFYICONDATAW,
            },
            WindowsAndMessaging::*,
        },
    },
};

static LOG_ROOT: OnceLock<PathBuf> = OnceLock::new();
static TRAY_ICON: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);
pub fn documents_folder() -> PathBuf {
    // Use the current Known Folder path, including OneDrive and group policy redirects.
    unsafe {
        if let Ok(folder) = SHGetKnownFolderPath(&FOLDERID_Documents, KF_FLAG_DONT_VERIFY, None) {
            if !folder.is_null() {
                let path = PathBuf::from(std::ffi::OsString::from_wide(folder.as_wide()));
                CoTaskMemFree(Some(folder.0.cast()));
                return path;
            }
        }
    }
    std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Documents")
}

#[derive(Clone)]
pub struct ProcessIdentity {
    pub parent: u32,
    pub started: u64,
    pub image: String,
    pub cursor_runtime: bool,
}

impl ProcessIdentity {
    pub fn prompt_agent(&self) -> crate::screen::PromptAgent {
        if self.cursor_runtime {
            crate::screen::PromptAgent::Cursor
        } else {
            crate::screen::PromptAgent::from_program(&self.image)
        }
    }
}

fn cursor_runtime_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let Some((_, versioned)) = lower.rsplit_once(r"\cursor-agent\versions\") else {
        return false;
    };
    versioned
        .split_once('\\')
        .is_some_and(|(version, file)| !version.is_empty() && file == "node.exe")
}

pub fn process_identity(pid: u32) -> Option<ProcessIdentity> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut found = None;
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                if entry.th32ProcessID == pid {
                    let len = entry
                        .szExeFile
                        .iter()
                        .position(|ch| *ch == 0)
                        .unwrap_or(entry.szExeFile.len());
                    found = Some((
                        entry.th32ParentProcessID,
                        String::from_utf16_lossy(&entry.szExeFile[..len]),
                    ));
                    break;
                }
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
        let (parent, image) = found?;
        open_identity(pid, parent, image)
    }
}

/// Completes a process-list entry with the details only the live process can give.
fn open_identity(pid: u32, parent: u32, image: String) -> Option<ProcessIdentity> {
    use windows::Win32::Foundation::FILETIME;
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let (mut created, mut exited, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        let ok =
            GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user).is_ok();
        let cursor_runtime = image.eq_ignore_ascii_case("node.exe") && {
            use windows::Win32::System::Threading::{
                QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
            };
            let mut buffer = [0u16; 1024];
            let mut size = buffer.len() as u32;
            QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(buffer.as_mut_ptr()),
                &mut size,
            )
            .is_ok()
                && cursor_runtime_path(&String::from_utf16_lossy(&buffer[..size as usize]))
        };
        let _ = CloseHandle(process);
        ok.then_some(ProcessIdentity {
            cursor_runtime,
            parent,
            started: ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64,
            image,
        })
    }
}

pub fn process_descends_from(pid: u32, ancestor: u32) -> bool {
    descends_from(pid, ancestor, process_identity)
}

fn descends_from(
    mut pid: u32,
    ancestor: u32,
    identify: impl Fn(u32) -> Option<ProcessIdentity>,
) -> bool {
    let mut child_started = u64::MAX;
    for _ in 0..24 {
        let Some(identity) = identify(pid) else {
            return false;
        };
        if identity.started > child_started {
            return false;
        }
        if pid == ancestor {
            return true;
        }
        if identity.parent == 0 || identity.parent == pid {
            return false;
        }
        child_started = identity.started;
        pid = identity.parent;
    }
    false
}

fn nearest_unique_descendant(
    root: u32,
    parents: &HashMap<u32, u32>,
    candidates: Vec<(u32, u64)>,
) -> Option<(u32, u64)> {
    let mut ranked = candidates
        .into_iter()
        .filter_map(|(pid, started)| {
            let mut cursor = pid;
            let mut depth = 0;
            while cursor != root && depth < 24 {
                cursor = *parents.get(&cursor)?;
                depth += 1;
            }
            (cursor == root).then_some((pid, started, depth))
        })
        .collect::<Vec<_>>();
    ranked.sort_by_key(|(_, _, depth)| *depth);
    let first = ranked.first()?;
    if ranked.get(1).is_some_and(|second| second.2 == first.2) {
        return None;
    }
    Some((first.0, first.1))
}

pub fn terminal_agent_anchor(root: u32) -> Option<(u32, u64)> {
    ProcessTable::capture()?.agent_anchor(root)
}

/// One system process list, shared by every lookup of a single request.
/// Start times and image paths are still read from the live processes.
pub struct ProcessTable {
    parents: HashMap<u32, u32>,
    images: HashMap<u32, String>,
    native: Vec<u32>,
    script_runners: Vec<u32>,
}

impl ProcessTable {
    pub fn capture() -> Option<Self> {
        let mut table = Self {
            parents: HashMap::new(),
            images: HashMap::new(),
            native: Vec::new(),
            script_runners: Vec::new(),
        };
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
            let mut entry = PROCESSENTRY32W {
                dwSize: size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            if Process32FirstW(snapshot, &mut entry).is_ok() {
                loop {
                    let len = entry
                        .szExeFile
                        .iter()
                        .position(|ch| *ch == 0)
                        .unwrap_or(entry.szExeFile.len());
                    table.insert(
                        entry.th32ProcessID,
                        entry.th32ParentProcessID,
                        String::from_utf16_lossy(&entry.szExeFile[..len]),
                    );
                    if Process32NextW(snapshot, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snapshot);
        }
        Some(table)
    }

    fn insert(&mut self, pid: u32, parent: u32, image: String) {
        let lower = image.to_ascii_lowercase();
        if crate::providers::native(&lower) {
            self.native.push(pid);
        } else if matches!(lower.as_str(), "node.exe" | "bun.exe") {
            self.script_runners.push(pid);
        }
        self.parents.insert(pid, parent);
        self.images.insert(pid, image);
    }

    pub fn identity(&self, pid: u32) -> Option<ProcessIdentity> {
        if pid == 0 {
            return None;
        }
        open_identity(
            pid,
            *self.parents.get(&pid)?,
            self.images.get(&pid)?.clone(),
        )
    }

    pub fn agent_anchor(&self, root: u32) -> Option<(u32, u64)> {
        self.agent_anchor_with(root, |pid| self.identity(pid))
    }

    fn agent_anchor_with(
        &self,
        root: u32,
        identify: impl Fn(u32) -> Option<ProcessIdentity>,
    ) -> Option<(u32, u64)> {
        let root_identity = identify(root)?;
        if self.native.contains(&root) {
            return Some((root, root_identity.started));
        }
        let anchors = |pids: &[u32]| -> Vec<(u32, u64)> {
            pids.iter()
                .copied()
                .filter(|pid| *pid != root && self.listed_below(*pid, root))
                .filter(|pid| descends_from(*pid, root, &identify))
                .filter_map(|pid| identify(pid).map(|identity| (pid, identity.started)))
                .collect()
        };
        let native = anchors(&self.native);
        if !native.is_empty() {
            return nearest_unique_descendant(root, &self.parents, native);
        }
        // npm-installed agents run under Node. Their MCP servers may start other
        // Node processes below them, so bind to the unique nearest runner.
        nearest_unique_descendant(root, &self.parents, anchors(&self.script_runners))
    }

    /// Cheap ancestry check that skips opening unrelated processes.
    fn listed_below(&self, mut pid: u32, root: u32) -> bool {
        for _ in 0..24 {
            if pid == root {
                return true;
            }
            match self.parents.get(&pid) {
                Some(&parent) if parent != 0 && parent != pid => pid = parent,
                _ => return false,
            }
        }
        false
    }
}

#[cfg(test)]
mod agent_process_tests {
    use super::*;

    #[test]
    fn cursor_uses_its_bundled_node_only() {
        assert!(cursor_runtime_path(
            r"C:\Apps\Cursor-Agent\versions\2026.12.15-99da7c2\node.exe"
        ));
        assert!(!cursor_runtime_path(r"C:\Program Files\nodejs\node.exe"));
        assert!(!cursor_runtime_path(
            r"C:\cursor-agent\versions\v1\other\node.exe"
        ));
    }

    #[test]
    fn nested_codex_helpers_keep_the_nearest_agent_anchor() {
        let parents = HashMap::from([
            (13876, 12492),
            (32676, 13876),
            (10208, 32676),
            (15096, 32676),
        ]);
        assert_eq!(
            nearest_unique_descendant(12492, &parents, vec![(32676, 1), (10208, 2), (15096, 3)]),
            Some((32676, 1))
        );
    }

    fn anchor(rows: &[(u32, u32, &str, u64)], root: u32) -> Option<(u32, u64)> {
        let mut table = ProcessTable {
            parents: HashMap::new(),
            images: HashMap::new(),
            native: Vec::new(),
            script_runners: Vec::new(),
        };
        for (pid, parent, image, _) in rows {
            table.insert(*pid, *parent, (*image).into());
        }
        table.agent_anchor_with(root, |pid| {
            rows.iter()
                .find(|row| row.0 == pid)
                .map(|row| ProcessIdentity {
                    parent: row.1,
                    started: row.3,
                    image: row.2.into(),
                    cursor_runtime: false,
                })
        })
    }

    #[test]
    fn one_table_finds_each_terminals_own_agent() {
        let rows = [
            (10, 1, "powershell.exe", 100),
            (11, 10, "node.exe", 110),
            (12, 11, "Codex.exe", 120),
            (20, 1, "powershell.exe", 100),
            (21, 20, "node.exe", 130),
            (22, 21, "node.exe", 140),
            (30, 1, "powershell.exe", 100),
            (40, 1, "codex.exe", 150),
            // The listed parent started later, so its PID was reused.
            (50, 1, "powershell.exe", 900),
            (51, 50, "codex.exe", 200),
        ];
        assert_eq!(anchor(&rows, 10), Some((12, 120)));
        assert_eq!(anchor(&rows, 20), Some((21, 130)));
        assert_eq!(anchor(&rows, 30), None);
        assert_eq!(anchor(&rows, 40), Some((40, 150)));
        assert_eq!(anchor(&rows, 50), None);
        assert_eq!(anchor(&rows, 99), None);
    }

    #[test]
    fn table_identity_matches_a_fresh_lookup() {
        let pid = std::process::id();
        let table = ProcessTable::capture().unwrap();
        let (shared, fresh) = (table.identity(pid).unwrap(), process_identity(pid).unwrap());
        assert_eq!(
            (shared.parent, shared.started, shared.image),
            (fresh.parent, fresh.started, fresh.image)
        );
        assert!(table.identity(0).is_none());
    }

    #[test]
    fn equally_near_agents_remain_ambiguous() {
        let parents = HashMap::from([(10, 1), (11, 1)]);
        assert_eq!(
            nearest_unique_descendant(1, &parents, vec![(10, 1), (11, 2)]),
            None
        );
    }
}
pub fn process_anchor(
    hook_pid: u32,
    hook_started: u64,
    root: u32,
    provider: &str,
) -> Option<(u32, u64)> {
    let first = process_identity(hook_pid)?;
    if first.started != hook_started || hook_pid == root {
        return None;
    }
    let mut child_started = first.started;
    let mut cursor = first.parent;
    let mut anchor = None;
    for _ in 0..24 {
        if cursor == 0 || cursor == hook_pid {
            return None;
        }
        let current = process_identity(cursor)?;
        if current.started > child_started {
            return None;
        }
        let image = current.image.to_ascii_lowercase();
        let recognized =
            image.contains(provider) || matches!(image.as_str(), "node.exe" | "bun.exe");
        if anchor.is_none() && recognized {
            anchor = Some((cursor, current.started));
        }
        if cursor == root {
            return anchor;
        }
        if current.parent == cursor {
            return None;
        }
        child_started = current.started;
        cursor = current.parent;
    }
    None
}
// RtlGetVersion reports the host build without application manifest version lies.
pub fn windows_pty() -> Value {
    #[repr(C)]
    struct Version {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }
    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(version: *mut Version) -> i32;
    }
    static BUILD: OnceLock<Option<u32>> = OnceLock::new();
    let build = BUILD.get_or_init(|| {
        let mut version = Version {
            size: size_of::<Version>() as u32,
            major: 0,
            minor: 0,
            build: 0,
            platform: 0,
            service_pack: [0; 128],
        };
        (unsafe { RtlGetVersion(&mut version) } == 0).then_some(version.build)
    });
    match build {
        Some(build) => json!({"backend":"conpty","buildNumber":build}),
        None => json!({"backend":"conpty"}),
    }
}
static LOG_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
const LOG_MAX_BYTES: u64 = 1024 * 1024;
const LOG_LINE_MAX: usize = 512;
const FAILURE_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);
pub fn set_log_root(path: PathBuf) {
    let _ = LOG_ROOT.set(path);
}
/// Fixed failure classes; the log never carries free-form external text for these.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Failure {
    FollowupAgentExit,
    FollowupQuery,
    FollowupDelivery,
    FollowupCleanup,
    QuotaReminder,
    ReminderScheduler,
    NotificationDelivery,
}
impl Failure {
    fn code(self) -> &'static str {
        match self {
            Self::FollowupAgentExit => "followup.agent_exit",
            Self::FollowupQuery => "followup.query",
            Self::FollowupDelivery => "followup.delivery",
            Self::FollowupCleanup => "followup.cleanup",
            Self::QuotaReminder => "reminder.quota",
            Self::ReminderScheduler => "reminder.scheduler",
            Self::NotificationDelivery => "notification.delivery",
        }
    }
}
/// Collapses repeats of one fixed task + cause inside a window and counts what was dropped.
/// Keys are fixed (task x cause label), so the table stays small and dynamic ids or paths
/// in the error text never split one repeating failure into separate entries.
#[derive(Default)]
struct FailureThrottle {
    seen: std::collections::HashMap<(Failure, &'static str), (std::time::Instant, u64)>,
}
impl FailureThrottle {
    /// Some(n) = emit now, n repeats were suppressed since the last emit; None = suppress.
    fn admit(
        &mut self,
        kind: Failure,
        cause: &'static str,
        now: std::time::Instant,
    ) -> Option<u64> {
        use std::collections::hash_map::Entry;
        match self.seen.entry((kind, cause)) {
            Entry::Vacant(slot) => {
                slot.insert((now, 0));
                Some(0)
            }
            Entry::Occupied(mut slot) => {
                let (at, missed) = *slot.get();
                if now.saturating_duration_since(at) >= FAILURE_WINDOW {
                    slot.insert((now, 0));
                    Some(missed)
                } else {
                    slot.get_mut().1 += 1;
                    None
                }
            }
        }
    }
    /// Takes the suppressed counts to summarize: those whose window has ended, or every
    /// one when `all` (normal shutdown). Ended entries are forgotten.
    fn drain(&mut self, now: std::time::Instant, all: bool) -> Vec<String> {
        let mut out = Vec::new();
        self.seen.retain(|&(kind, cause), (at, missed)| {
            let ended = now.saturating_duration_since(*at) >= FAILURE_WINDOW;
            if *missed > 0 && (all || ended) {
                out.push(failure_line(kind, cause, *missed, true));
                *missed = 0;
            }
            !ended
        });
        out.sort();
        out
    }
}
static FAILURES: std::sync::Mutex<Option<FailureThrottle>> = std::sync::Mutex::new(None);
fn with_failures<T>(f: impl FnOnce(&mut FailureThrottle) -> T) -> T {
    let mut guard = FAILURES.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(FailureThrottle::default))
}
fn failure_line(kind: Failure, cause: &str, missed: u64, summary: bool) -> String {
    let mut line = format!("fail {} cause={cause}", kind.code());
    if missed > 0 {
        line.push_str(&format!(" suppressed={missed}"));
    }
    if summary {
        line.push_str(" summary");
    }
    line
}
/// Maps error text to a fixed, safe cause label; the text itself is never kept.
fn failure_cause(text: &str) -> &'static str {
    let t = text.to_ascii_lowercase();
    if t.contains("timed out") || t.contains("timeout") {
        "timeout"
    } else if t.contains("permission")
        || t.contains("access is denied")
        || t.contains("access denied")
    {
        "permission"
    } else if t.contains("database is locked") || t.contains("busy") {
        "db_locked"
    } else if t.contains("not found") || t.contains("no such") || t.contains("cannot find") {
        "not_found"
    } else if t.contains("broken pipe") || t.contains("disconnected") || t.contains("closed") {
        "disconnected"
    } else {
        "unknown"
    }
}
/// Logs a classified failure. Only the task class and a fixed cause label are written,
/// never the error text itself.
pub fn log_failure(kind: Failure, err: &dyn std::fmt::Display) {
    let cause = failure_cause(&err.to_string());
    let now = std::time::Instant::now();
    if let Some(missed) = with_failures(|t| t.admit(kind, cause, now)) {
        log(&failure_line(kind, cause, missed, false));
    }
}
/// Writes every pending suppressed count; call on normal shutdown.
pub fn flush_failures() {
    let Some(root) = LOG_ROOT.get() else {
        return;
    };
    let now = std::time::Instant::now();
    let lines = with_failures(|t| t.drain(now, true));
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    for line in lines {
        write_log_line(root, &line);
    }
}
fn sanitize_line(message: &str) -> String {
    let mut out: String = message
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(LOG_LINE_MAX)
        .collect();
    if message.chars().count() > LOG_LINE_MAX {
        out.push_str("...");
    }
    out
}
fn write_log_line(root: &Path, message: &str) {
    use std::io::Write;
    let path = root.join("core.log");
    if path.metadata().is_ok_and(|m| m.len() > LOG_MAX_BYTES) {
        let _ = std::fs::rename(&path, root.join("core.previous.log"));
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let time = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let _ = writeln!(file, "{time} {}", sanitize_line(message));
    }
}
pub fn log(message: &str) {
    let Some(root) = LOG_ROOT.get() else {
        return;
    };
    // Counts whose window ended are summarized before the next line.
    let now = std::time::Instant::now();
    let summaries = with_failures(|t| t.drain(now, false));
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    for line in summaries {
        write_log_line(root, &line);
    }
    write_log_line(root, message);
}
#[cfg(test)]
mod log_tests {
    use super::*;
    use std::time::{Duration, Instant};
    #[test]
    fn throttle_collapses_repeats_and_reports_count() {
        let mut t = FailureThrottle::default();
        let t0 = Instant::now();
        assert_eq!(t.admit(Failure::FollowupQuery, "timeout", t0), Some(0));
        for i in 1..=5 {
            assert_eq!(
                t.admit(
                    Failure::FollowupQuery,
                    "timeout",
                    t0 + Duration::from_secs(i)
                ),
                None
            );
        }
        assert_eq!(t.admit(Failure::FollowupDelivery, "timeout", t0), Some(0));
        assert_eq!(t.admit(Failure::FollowupQuery, "db_locked", t0), Some(0));
        assert_eq!(
            t.admit(
                Failure::FollowupQuery,
                "timeout",
                t0 + FAILURE_WINDOW + Duration::from_secs(1)
            ),
            Some(5)
        );
    }
    #[test]
    fn dynamic_ids_in_text_share_one_key() {
        let mut t = FailureThrottle::default();
        let t0 = Instant::now();
        let mut emitted = 0;
        for i in 0..50 {
            let text = format!("followup {i} at C:\\Users\\u{i}\\db timed out token=s{i}");
            if t.admit(Failure::FollowupQuery, failure_cause(&text), t0)
                .is_some()
            {
                emitted += 1;
            }
        }
        assert_eq!(emitted, 1);
        assert_eq!(t.seen.len(), 1);
        assert_eq!(
            t.drain(t0, true),
            vec!["fail followup.query cause=timeout suppressed=49 summary".to_string()]
        );
    }
    #[test]
    fn drain_reports_ended_windows_and_all_on_shutdown() {
        let mut t = FailureThrottle::default();
        let t0 = Instant::now();
        t.admit(Failure::QuotaReminder, "unknown", t0);
        t.admit(Failure::QuotaReminder, "unknown", t0);
        t.admit(
            Failure::FollowupCleanup,
            "permission",
            t0 + Duration::from_secs(30),
        );
        t.admit(
            Failure::FollowupCleanup,
            "permission",
            t0 + Duration::from_secs(31),
        );
        // Next log after the first window: only the ended entry is summarized and forgotten.
        let later = t0 + FAILURE_WINDOW;
        assert_eq!(
            t.drain(later, false),
            vec!["fail reminder.quota cause=unknown suppressed=1 summary".to_string()]
        );
        assert!(!t.seen.contains_key(&(Failure::QuotaReminder, "unknown")));
        assert!(t.drain(later, false).is_empty());
        // Shutdown: the open window is summarized once, and nothing is reported twice.
        assert_eq!(
            t.drain(later, true),
            vec!["fail followup.cleanup cause=permission suppressed=1 summary".to_string()]
        );
        assert!(t.drain(later, true).is_empty());
        // A failure after its summary starts a fresh count.
        assert_eq!(t.admit(Failure::FollowupCleanup, "permission", later), None);
        assert_eq!(
            t.drain(later + FAILURE_WINDOW, false),
            vec!["fail followup.cleanup cause=permission suppressed=1 summary".to_string()]
        );
    }
    #[test]
    fn cause_is_fixed_label_without_text() {
        assert_eq!(failure_cause("database is locked: C:\\secret"), "db_locked");
        assert_eq!(failure_cause("Operation TIMED OUT token=abc"), "timeout");
        assert_eq!(failure_cause("token=abc"), "unknown");
        let line = failure_line(
            Failure::NotificationDelivery,
            failure_cause("token=abc C:\\secret"),
            3,
            false,
        );
        assert_eq!(
            line,
            "fail notification.delivery cause=unknown suppressed=3"
        );
    }
    #[test]
    fn sanitize_strips_control_and_truncates() {
        assert_eq!(sanitize_line("a\r\nb\x1b[0m"), "a  b [0m");
        assert!(sanitize_line(&"x".repeat(2000)).len() <= LOG_LINE_MAX + 3);
    }
    #[test]
    fn write_survives_missing_dir_and_rotates() {
        write_log_line(Path::new("Z:\\no\\such\\dir"), "ignored");
        let dir = std::env::temp_dir().join(format!("wincmux-log-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("core.log"), vec![b'x'; LOG_MAX_BYTES as usize + 1]).unwrap();
        write_log_line(&dir, "hello");
        assert!(dir.join("core.previous.log").exists());
        let fresh = std::fs::read_to_string(dir.join("core.log")).unwrap();
        assert!(fresh.trim_end().ends_with("hello"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

pub const APP_ID: &str = "ai.manaflow.wincmux.tauri";
pub struct Guard(HANDLE);
impl Drop for Guard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}
pub fn lock_name(root: &Path) -> Result<String> {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    root.canonicalize()?
        .to_string_lossy()
        .to_lowercase()
        .hash(&mut hash);
    Ok(format!(
        "Local\\WinCMux-Core-{}-{:x}",
        crate::pipe::current_user_sid()?,
        hash.finish()
    ))
}
pub fn single_instance(root: &Path) -> Result<Guard> {
    unsafe {
        let name = HSTRING::from(lock_name(root)?);
        let handle = CreateMutexW(None, false, PCWSTR(name.as_ptr()))?;
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = CloseHandle(handle);
            return Err("core already owns this data directory".into());
        }
        Ok(Guard(handle))
    }
}
pub fn job() -> Result<Guard> {
    unsafe {
        let handle = CreateJobObjectW(None, None)?;
        let guard = Guard(handle);
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            &info as *const _ as _,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )?;
        AssignProcessToJobObject(handle, GetCurrentProcess())?;
        Ok(guard)
    }
}
static TRAY_WINDOW: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);
static CORE: OnceLock<Arc<Core>> = OnceLock::new();
static UI: OnceLock<PathBuf> = OnceLock::new();
pub fn open_ui(core: &Arc<Core>, activation: Value) {
    core.activate(activation);
    if let Some(path) = UI.get() {
        use std::os::windows::process::CommandExt;
        let _ = hidden_command(&path.to_string_lossy())
            .creation_flags(CREATE_BREAKAWAY_FROM_JOB.0 | CREATE_NO_WINDOW.0)
            .spawn();
    }
}
pub fn start(core: Arc<Core>, ui: PathBuf) {
    let _ = CORE.set(core.clone());
    let _ = UI.set(ui);
    std::thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let _ = windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(PCWSTR(
            HSTRING::from(APP_ID).as_ptr(),
        ));
        let instance = GetModuleHandleW(None).unwrap_or_default();
        let class = w!("WinCMuxCoreTray");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: instance.into(),
            lpszClassName: class,
            ..Default::default()
        };
        RegisterClassW(&wc);
        let Ok(hwnd) = CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class,
            w!("WinCMux"),
            WINDOW_STYLE::default(),
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance.into()),
            None,
        ) else {
            return;
        };
        TRAY_WINDOW.store(hwnd.0 as isize, std::sync::atomic::Ordering::Release);
        if let Some(ui) = UI.get() {
            let path = HSTRING::from(ui.to_string_lossy().as_ref());
            let mut icon = HICON::default();
            if ExtractIconExW(PCWSTR(path.as_ptr()), 0, None, Some(&mut icon), 1) > 0
                && !icon.0.is_null()
            {
                TRAY_ICON.store(icon.0 as isize, std::sync::atomic::Ordering::Release);
            }
        }
        let _ = SetTimer(Some(hwnd), 1, 1000, None);
        update_tray(hwnd, NIM_ADD);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        update_tray(hwnd, NIM_DELETE);
        let icon = TRAY_ICON.swap(0, std::sync::atomic::Ordering::AcqRel);
        if icon != 0 {
            let _ = DestroyIcon(HICON(icon as *mut std::ffi::c_void));
        }
    });
}
unsafe fn update_tray(hwnd: HWND, action: windows::Win32::UI::Shell::NOTIFY_ICON_MESSAGE) {
    let icon = TRAY_ICON.load(std::sync::atomic::Ordering::Acquire);
    let mut data = NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd,
        uID: 1,
        uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
        uCallbackMessage: WM_APP + 1,
        hIcon: if icon != 0 {
            HICON(icon as *mut std::ffi::c_void)
        } else {
            LoadIconW(None, IDI_APPLICATION).unwrap_or_default()
        },
        ..Default::default()
    };
    let text = if let Some(core) = CORE.get() {
        let info = core.runtime_info();
        let count = core
            .rpc("agent.list", json!({}))
            .ok()
            .and_then(|r| {
                r["items"]
                    .as_array()
                    .map(|a| a.iter().filter(|s| s["state"] == "blocked").count())
            })
            .unwrap_or(0);
        format!(
            "WinCMux · 터미널 {} · 입력 대기 {count} · 예약 {}",
            info["terminal_count"], info["pending_reminders"]
        )
    } else {
        "WinCMux".into()
    };
    for (d, s) in data.szTip.iter_mut().take(127).zip(text.encode_utf16()) {
        *d = s;
    }
    let _ = Shell_NotifyIconW(action, &data);
}
unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if msg == WM_CLOSE {
        update_tray(hwnd, NIM_DELETE);
        let _ = DestroyWindow(hwnd);
        PostQuitMessage(0);
        return LRESULT(0);
    }
    if msg == WM_TIMER {
        update_tray(hwnd, NIM_MODIFY);
        return LRESULT(0);
    }
    if msg == WM_APP + 1 {
        if let Some(core) = CORE.get() {
            if l.0 as u32 == WM_LBUTTONUP {
                open_ui(core, json!({}));
            }
            if l.0 as u32 == WM_RBUTTONUP || l.0 as u32 == WM_CONTEXTMENU {
                if let Ok(menu) = CreatePopupMenu() {
                    let info = core.runtime_info();
                    let label =
                        HSTRING::from(format!("실행 중인 터미널 {}개", info["terminal_count"]));
                    let _ = AppendMenuW(menu, MF_STRING, 1, w!("WinCMux 열기"));
                    let _ = AppendMenuW(menu, MF_STRING | MF_DISABLED, 2, PCWSTR(label.as_ptr()));
                    let _ = AppendMenuW(menu, MF_SEPARATOR, 0, None);
                    let _ = AppendMenuW(menu, MF_STRING, 3, w!("모든 작업 종료 후 완전히 종료"));
                    let mut point = windows::Win32::Foundation::POINT::default();
                    let _ = GetCursorPos(&mut point);
                    let _ = SetForegroundWindow(hwnd);
                    let choice =
                        TrackPopupMenu(menu, TPM_RETURNCMD, point.x, point.y, None, hwnd, None).0;
                    let _ = DestroyMenu(menu);
                    if choice == 1 {
                        open_ui(core, json!({}));
                    }
                    if choice == 3 {
                        let text = HSTRING::from(format!(
                            "실행 중인 터미널 {}개와 모든 하위 작업을 종료할까요?",
                            info["terminal_count"]
                        ));
                        if MessageBoxW(
                            Some(hwnd),
                            PCWSTR(text.as_ptr()),
                            w!("WinCMux 완전히 종료"),
                            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
                        ) == IDYES
                        {
                            if let Err(error) =
                                core.rpc("runtime.shutdown_all", json!({"confirmed":true}))
                            {
                                let message = HSTRING::from(error.to_string());
                                MessageBoxW(
                                    Some(hwnd),
                                    PCWSTR(message.as_ptr()),
                                    w!("WinCMux를 종료하지 못했습니다"),
                                    MB_OK | MB_ICONERROR,
                                );
                            }
                        }
                    }
                }
            }
        }
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, w, l)
}
fn tag(id: &str) -> HSTRING {
    HSTRING::from(
        id.chars()
            .filter(char::is_ascii_alphanumeric)
            .take(16)
            .collect::<String>(),
    )
}
fn escape(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\r' | '\t'))
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn toast_text(notification: &Value) -> String {
    let title = escape(notification["title"].as_str().unwrap_or("WinCMux"));
    let body = notification["body"].as_str().unwrap_or("");
    if matches!(
        notification["kind"].as_str(),
        Some("task_done" | "agent_error")
    ) && notification["task_report"].is_string()
    {
        let lines = body
            .lines()
            .filter(|line| !line.is_empty())
            .take(2)
            .map(|line| format!("<text hint-maxLines=\"1\">{}</text>", escape(line)))
            .collect::<String>();
        format!("<text hint-maxLines=\"1\">{title}</text>{lines}")
    } else {
        format!("<text>{title}</text><text>{}</text>", escape(body))
    }
}

#[cfg(test)]
mod toast_tests {
    use super::*;

    #[test]
    fn task_toast_keeps_the_question_in_its_own_single_line() {
        let visual = toast_text(&json!({
            "kind":"task_done","task_report":"{}","title":"Claude Code · Completed · A & B",
            "body":"Question · Fix <file>…\nResponse · Done"
        }));
        assert_eq!(
            visual,
            concat!(
                "<text hint-maxLines=\"1\">Claude Code · Completed · A &amp; B</text>",
                "<text hint-maxLines=\"1\">Question · Fix &lt;file&gt;…</text>",
                "<text hint-maxLines=\"1\">Response · Done</text>"
            )
        );
    }
}
pub fn stop() {
    let value = TRAY_WINDOW.load(std::sync::atomic::Ordering::Acquire);
    if value != 0 {
        unsafe {
            SendMessageW(HWND(value as *mut _), WM_CLOSE, None, None);
        }
    }
}

pub fn notify(core: &Arc<Core>, n: Value) -> Result<()> {
    let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
    let result = notify_inner(core, n);
    if initialized {
        unsafe {
            CoUninitialize();
        }
    }
    result
}
fn notify_inner(core: &Arc<Core>, n: Value) -> Result<()> {
    use windows::{
        core::IInspectable,
        Data::Xml::Dom::XmlDocument,
        Foundation::TypedEventHandler,
        UI::Notifications::{ToastNotification, ToastNotificationManager},
    };
    let protocol = UI
        .get()
        .and_then(|path| path.parent())
        .is_some_and(|root| root.join("uninstall.exe").is_file());
    let activation = if protocol {
        format!(
            " activationType=\"protocol\" launch=\"wincmux://notification/{}\"",
            escape(n["id"].as_str().unwrap_or_default())
        )
    } else {
        String::new()
    };
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(format!("<toast{activation}><visual><binding template=\"ToastGeneric\">{}</binding></visual><audio silent=\"true\"/></toast>",toast_text(&n))))?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    toast.SetTag(&tag(n["id"].as_str().unwrap_or("")))?;
    toast.SetGroup(&HSTRING::from("WinCMux"))?;
    let core = core.clone();
    if !protocol {
        toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
            move |_, _| {
                open_ui(&core, json!({"notification_id":n["id"],"notification":n}));
                Ok(())
            },
        ))?;
    }
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID))?.Show(&toast)?;
    Ok(())
}
