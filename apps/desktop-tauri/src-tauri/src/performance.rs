use std::sync::atomic::AtomicU32;
pub static CORE_PID: AtomicU32 = AtomicU32::new(0);

#[tauri::command]
pub async fn resource_usage() -> Result<serde_json::Value, String> {
    #[cfg(windows)]
    {
        sample().map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    Err("Unavailable".into())
}

#[cfg(windows)]
fn sample() -> windows::core::Result<serde_json::Value> {
    use std::{collections::HashSet, mem::size_of, sync::atomic::Ordering};
    use windows::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE},
        System::{Diagnostics::ToolHelp::*, ProcessStatus::*, Threading::*},
    };
    struct Owned(HANDLE);
    impl Drop for Owned {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    fn ticks(t: FILETIME) -> u64 {
        (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime)
    }

    let mut ids = HashSet::from([std::process::id()]);
    let mut edges = Vec::new();
    let core = CORE_PID.load(Ordering::Relaxed);
    let mut rows = Vec::new();
    // Count only our own WebView tree. Shells and agents are independent workloads.
    unsafe {
        let snap = Owned(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?);
        let mut item = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        Process32FirstW(snap.0, &mut item)?;
        loop {
            let name = String::from_utf16_lossy(
                item.szExeFile.split(|&v| v == 0).next().unwrap_or_default(),
            );
            if name.eq_ignore_ascii_case("msedgewebview2.exe") {
                edges.push((item.th32ParentProcessID, item.th32ProcessID));
            } else if item.th32ProcessID == core && name.to_ascii_lowercase().starts_with("wincmux")
            {
                ids.insert(core);
            }
            if Process32NextW(snap.0, &mut item).is_err() {
                break;
            }
        }
        loop {
            let count = ids.len();
            for &(parent, child) in &edges {
                if ids.contains(&parent) {
                    ids.insert(child);
                }
            }
            if ids.len() == count {
                break;
            }
        }
        for pid in ids {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                continue;
            };
            let process = Owned(handle);
            let [mut start, mut exit, mut kernel, mut user] = [FILETIME::default(); 4];
            if GetProcessTimes(process.0, &mut start, &mut exit, &mut kernel, &mut user).is_err() {
                continue;
            }
            let mut mem = PROCESS_MEMORY_COUNTERS_EX2 {
                cb: size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32,
                ..Default::default()
            };
            GetProcessMemoryInfo(process.0, std::ptr::addr_of_mut!(mem).cast(), mem.cb)?;
            rows.push(serde_json::json!([
                format!("{}-{}", pid, ticks(start)),
                (ticks(kernel) + ticks(user)) / 10000,
                mem.PrivateWorkingSetSize
            ]));
        }
    }
    Ok(
        serde_json::json!({"rows":rows,"cores":std::thread::available_parallelism().map_or(1,usize::from)}),
    )
}
