//! Cursor's interactive /usage screen. Only normalized fields leave this adapter.
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use regex::Regex;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    process::Command,
    sync::{mpsc, LazyLock},
    thread,
    time::{Duration, Instant},
};

pub(super) fn parse(screen: &str) -> Option<Value> {
    static HEADER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?m)^[ \t]*Usage\s*[•·]\s*([\w +.-]{1,40}?)\s+Resets[ \t]+([\p{L}\d ,./:-]{1,48})",
        )
        .unwrap()
    });
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?m)^[ \t]*(Included|Auto|API|On-Demand)[ \t]+(\d{1,3}(?:\.\d+)?)%[ \t]+used\b",
        )
        .unwrap()
    });
    static EXTRA: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?m)^[ \t]*On-Demand[ \t]+(Disabled|Enabled|[$€£][0-9.,]+(?: / [$€£][0-9.,]+)?)\b",
        )
        .unwrap()
    });
    let header = HEADER.captures(screen)?;
    let mut windows = Vec::new();
    for row in ROW.captures_iter(screen) {
        let pct = row[2].parse::<f64>().ok()?;
        if pct > 100.0 || windows.iter().any(|w: &Value| w["name"] == row[1]) {
            return None;
        }
        windows.push(json!({"name":&row[1],"percent":pct}));
    }
    if !windows.iter().any(|w| w["name"] == "Included") {
        return None;
    }
    let extra = EXTRA
        .captures(screen)
        .map(|m| format!("On-Demand · {}", &m[1]));
    Some(
        json!({"state":"ok","windows":windows,"plan":header[1].trim(),"reset_label":header[2].trim(),"note":extra}),
    )
}

fn read_screen(
    mut reader: Box<dyn Read + Send>,
    mut input: Box<dyn Write + Send>,
) -> Option<Value> {
    let (tx, rx) = mpsc::sync_channel(32);
    thread::spawn(move || {
        let mut buf = [0; 8192];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut parser = crate::screen::Screen::default();
    parser.resize(128, 36);
    let mut typed = false;
    let mut submitted = false;
    while Instant::now() < deadline {
        let bytes = rx
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .ok()?;
        let reply = parser.process_bytes(&bytes);
        if !reply.is_empty() {
            input.write_all(reply.as_bytes()).ok()?;
        }
        let screen = parser.contents();
        if !typed && screen.contains("→ Plan, search, build anything") {
            input.write_all(b"/usage").ok()?;
            input.flush().ok()?;
            typed = true;
        } else if typed
            && !submitted
            && screen.contains("/usage")
            && screen.contains("Show plan and on-demand usage")
        {
            input.write_all(b"\r").ok()?;
            input.flush().ok()?;
            submitted = true;
        } else if submitted && screen.contains("Esc to close") {
            let Some(value) = parse(&screen) else {
                continue;
            };
            // Let the CLI flush its session before the bounded tree-kill fallback.
            for key in [b'\x1b', 3, 3] {
                if input.write_all(&[key]).is_err() {
                    break;
                }
                thread::sleep(Duration::from_millis(180));
            }
            let stop = Instant::now() + Duration::from_millis(950);
            while Instant::now() < stop
                && rx
                    .recv_timeout(stop.saturating_duration_since(Instant::now()))
                    .is_ok()
            {}
            return Some(value);
        }
    }
    None
}

pub(super) fn local(env: &Command) -> Option<Value> {
    // Never trust a user's project or send keystrokes to an existing pane.
    let dir = std::env::temp_dir().join(format!("wincmux-usage-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir).ok()?;
    let result = (|| {
        let mut cmd = CommandBuilder::new("powershell.exe");
        cmd.args([
            "-NoLogo",
            "-NoProfile",
            "-Command",
            "& cursor-agent --trust",
        ]);
        cmd.cwd(&dir);
        for (k, v) in env.get_envs() {
            match v {
                Some(v) => cmd.env(k, v),
                None => cmd.env_remove(k),
            }
        }
        cmd.env("NO_OPEN_BROWSER", "1");
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 36,
                cols: 128,
                pixel_width: 0,
                pixel_height: 0,
            })
            .ok()?;
        let reader = pair.master.try_clone_reader().ok()?;
        let writer = pair.master.take_writer().ok()?;
        let mut child = pair.slave.spawn_command(cmd).ok()?;
        drop(pair.slave);
        let value = read_screen(reader, writer);
        if matches!(child.try_wait(), Ok(None)) {
            if let Some(pid) = child.process_id() {
                let _ = crate::terminal::hidden_command("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .output();
            }
            let _ = child.kill();
        }
        let _ = child.wait();
        value
    })();
    let _ = fs::remove_dir(&dir);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn usage_rows() {
        let sample=" Usage • Pro    Resets 12월 28일\n Included  7% used ███\n  Auto 8% used\n  API 0% used\n On-Demand Disabled  —\n";
        let v = parse(sample).unwrap();
        assert_eq!(v["reset_label"], "12월 28일");
        assert_eq!(v["windows"][2]["percent"], 0.0);
        assert_eq!(v["note"], "On-Demand · Disabled");
        assert_eq!(
            parse(&sample.replace("12월 28일", "Dec 28")).unwrap()["plan"],
            "Pro"
        );
        assert!(parse(&sample.replace("7%", "101%")).is_none());
        assert!(parse("Loading usage data...").is_none());
    }
    #[test]
    #[ignore = "requires signed-in Cursor CLI"]
    fn live_usage() {
        let mut env = Command::new("powershell.exe");
        env.env(
            "PATH",
            std::env::join_paths(crate::terminal::shell_path(false)).unwrap(),
        );
        let value = local(&env).expect("Cursor /usage screen");
        println!("{value}");
        assert_eq!(value["state"], "ok");
    }
}
