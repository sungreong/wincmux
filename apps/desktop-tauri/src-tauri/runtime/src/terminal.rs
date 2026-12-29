use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::VecDeque,
    io::{Read, Write},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
};

const HISTORY_BYTES: usize = 600_000;
// Small PTY reads share one block instead of owning an allocation each.
const BLOCK_BYTES: usize = 16 * 1024;

#[derive(Default)]
pub struct History {
    chunks: VecDeque<String>,
    // Expired bytes still stored at the front of the first block.
    skip: usize,
    start: usize,
    end: usize,
    read_at: usize,
    screen: crate::screen::Screen,
    replies: String,
}

impl History {
    pub fn bracketed_paste(&self) -> bool {
        self.screen.bracketed_paste()
    }
    pub fn prompt_state(&self) -> crate::screen::PromptState {
        self.screen.prompt_state()
    }
    pub fn agent_prompt_state(
        &self,
        agent: crate::screen::PromptAgent,
    ) -> crate::screen::PromptState {
        self.screen.agent_prompt_state(agent)
    }
    pub fn append(&mut self, chunk: &str) -> usize {
        self.replies.push_str(&self.screen.process(chunk));
        self.end += chunk.len();
        match self.chunks.back_mut() {
            Some(last) if last.len() + chunk.len() <= BLOCK_BYTES => {
                if last.capacity() < last.len() + chunk.len() {
                    last.reserve_exact(BLOCK_BYTES - last.len());
                }
                last.push_str(chunk);
            }
            _ => self.chunks.push_back(chunk.into()),
        }
        let keep_from = self.end.saturating_sub(HISTORY_BYTES);
        while self.start < keep_from {
            let first = self.chunks.front().expect("history contains pending bytes");
            // Advance past expired bytes; moving the block on every read is wasteful.
            let skip = boundary_after(first, (self.skip + keep_from - self.start).min(first.len()));
            self.start += skip - self.skip;
            self.skip = skip;
            if skip == first.len() {
                self.chunks.pop_front();
                self.skip = 0;
            }
        }
        self.end
    }

    fn slice(&self, start: usize, end: usize) -> (String, usize) {
        let start = start.clamp(self.start, self.end);
        let end = end.clamp(start, self.end);
        let mut result = String::with_capacity(end - start);
        let mut offset = self.start - self.skip;
        let mut consumed = start;
        for chunk in &self.chunks {
            let next = offset + chunk.len();
            if next > start && offset < end {
                let lo = boundary_after(chunk, start.saturating_sub(offset));
                let hi = boundary_after(chunk, (end - offset).min(chunk.len()));
                result.push_str(&chunk[lo..hi]);
                consumed = offset + hi;
            }
            if next >= end {
                break;
            }
            offset = next;
        }
        (result, consumed)
    }

    pub fn tail(&self, limit: usize, after: Option<usize>) -> (String, usize) {
        let from = after
            .unwrap_or_else(|| self.end.saturating_sub(limit))
            .clamp(self.start, self.end);
        self.slice(
            from,
            self.end.min(from.saturating_add(limit)).max(self.start),
        )
    }

    pub fn snapshot(&self) -> serde_json::Value {
        self.screen.snapshot(self.end)
    }
    pub fn text_snapshot(&self) -> serde_json::Value {
        self.screen.text_snapshot()
    }

    pub fn end_offset(&self) -> usize {
        self.end
    }

    pub fn mark_input(&mut self) -> usize {
        self.screen.mark_input(self.end);
        self.end
    }

    pub fn read(&mut self, limit: usize) -> (String, usize) {
        let from = self.read_at.max(self.start);
        let result = self.slice(from, from.saturating_add(limit));
        self.read_at = result.1;
        result
    }
}

fn boundary_after(s: &str, mut index: usize) -> usize {
    while !s.is_char_boundary(index) {
        index += 1;
    }
    index
}

#[derive(Default)]
pub struct Utf8Decoder(Vec<u8>);

impl Utf8Decoder {
    pub fn push(&mut self, chunk: &[u8]) -> String {
        if self.0.is_empty() {
            if let Ok(text) = std::str::from_utf8(chunk) {
                return text.into();
            }
        }
        self.0.extend_from_slice(chunk);
        let mut rest = self.0.as_slice();
        let mut output = String::with_capacity(rest.len());
        loop {
            match std::str::from_utf8(rest) {
                Ok(text) => {
                    output.push_str(text);
                    rest = &[];
                    break;
                }
                Err(error) => {
                    let (valid, invalid) = rest.split_at(error.valid_up_to());
                    output.push_str(std::str::from_utf8(valid).expect("validated UTF-8 prefix"));
                    let Some(length) = error.error_len() else {
                        rest = invalid;
                        break;
                    };
                    output.push('\u{fffd}');
                    rest = &invalid[length..];
                }
            }
        }
        let consumed = self.0.len() - rest.len();
        self.0.drain(..consumed);
        output
    }
}

pub struct Terminal {
    pub pid: u32,
    pub workspace: String,
    pub history: Arc<Mutex<History>>,
    alive: AtomicBool,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

// Keep the probe and PTY on the same PATH, including Windows registry updates.
fn shell_builder(cmd: &str, named_profile: bool) -> CommandBuilder {
    let mut command = CommandBuilder::new(cmd);
    // Isolated WebView runs must resolve their own CLI fixtures before the
    // user's registry PATH, including when probing the environment account.
    let isolated = [
        "WINCMUX_TAURI_DATA_DIR",
        "WINCMUX_TAURI_PIPE",
        "WEBVIEW2_USER_DATA_FOLDER",
    ]
    .iter()
    .all(|key| std::env::var_os(key).is_some());
    if cfg!(windows) && (named_profile || isolated) {
        if let Some(path) = std::env::var_os("PATH") {
            command.env("PATH", path);
        }
    }
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let dir = std::path::PathBuf::from(local).join("cursor-agent");
            if dir.join("cursor-agent.cmd").is_file() {
                // Environment-default shells do not snapshot PATH first. Fall back to the
                // process PATH so appending cursor-agent does not wipe System32 and fixture dirs.
                let base = command
                    .get_env("PATH")
                    .map(|value| value.to_owned())
                    .or_else(|| std::env::var_os("PATH"))
                    .unwrap_or_default();
                let mut paths: Vec<_> = std::env::split_paths(&base).collect();
                if !paths.contains(&dir) {
                    paths.push(dir);
                    if let Ok(path) = std::env::join_paths(paths) {
                        command.env("PATH", path);
                    }
                }
            }
        }
    }
    command
}

pub fn shell_path(named_profile: bool) -> Vec<std::path::PathBuf> {
    let shell = shell_builder("powershell.exe", named_profile);
    let path = shell
        .get_env("PATH")
        .map(|value| value.to_owned())
        .or_else(|| std::env::var_os("PATH"))
        .unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .collect()
}

pub struct Spawned {
    pub terminal: Arc<Terminal>,
    reader: Box<dyn Read + Send>,
    child: Box<dyn Child + Send + Sync>,
}

impl Spawned {
    pub fn new(
        cmd: &str,
        args: &[String],
        cwd: &Path,
        workspace: &str,
        session_id: &str,
        hook_token: &str,
        hook_pipe: &str,
        profiles: &[(&str, std::path::PathBuf)],
    ) -> Result<Self, String> {
        let mut command = shell_builder(cmd, !profiles.is_empty());
        command.args(args);
        for (key, path) in profiles {
            for token in crate::account_profiles::inherited_tokens(key) {
                command.env_remove(*token);
            }
            crate::providers::prepare_session(key, path).map_err(|err| err.to_string())?;
            command.env(*key, path);
            if *key == "CURSOR_CONFIG_DIR" {
                command.env("APPDATA", path.join("roaming"));
                command.env("XDG_CONFIG_HOME", path.join("xdg"));
            }
        }
        command.cwd(cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("TERM_PROGRAM", "wincmux");
        command.env("WINCMUX_HOOK_SESSION_ID", session_id);
        command.env("WINCMUX_HOOK_TOKEN", hook_token);
        command.env("WINCMUX_HOOK_PIPE", hook_pipe);
        for (key, fallback) in [
            ("LANG", "ko_KR.UTF-8"),
            ("LC_ALL", "ko_KR.UTF-8"),
            ("LC_CTYPE", "ko_KR.UTF-8"),
            ("PYTHONUTF8", "1"),
            ("PYTHONIOENCODING", "utf-8"),
        ] {
            command.env(key, std::env::var(key).unwrap_or_else(|_| fallback.into()));
        }
        Self::spawn(command, workspace)
    }

    pub fn without_hooks(
        cmd: &str,
        args: &[String],
        cwd: &Path,
        remove_env: &[&str],
        env: &[(&str, &str)],
    ) -> Result<Self, String> {
        let mut command = CommandBuilder::new(cmd);
        command.args(args);
        command.cwd(cwd);
        for key in remove_env {
            command.env_remove(key);
        }
        for (key, value) in env {
            command.env(key, value);
        }
        Self::spawn(command, "")
    }

    fn spawn(command: CommandBuilder, workspace: &str) -> Result<Self, String> {
        let pair = native_pty_system()
            .openpty(size(120, 30))
            .map_err(string_error)?;
        let reader = pair.master.try_clone_reader().map_err(string_error)?;
        let writer = pair.master.take_writer().map_err(string_error)?;
        let child = pair.slave.spawn_command(command).map_err(string_error)?;
        let terminal = Arc::new(Terminal {
            pid: child.process_id().unwrap_or_default(),
            workspace: workspace.into(),
            history: Arc::default(),
            alive: AtomicBool::new(true),
            master: Mutex::new(Some(pair.master)),
            writer: Mutex::new(Some(writer)),
            killer: Mutex::new(child.clone_killer()),
        });
        Ok(Self {
            terminal,
            reader,
            child,
        })
    }

    pub fn run(
        self,
        mut on_output: impl FnMut(String, usize) + Send + 'static,
        on_exit: impl FnOnce(u32) + Send + 'static,
    ) {
        let Self {
            terminal,
            mut reader,
            mut child,
        } = self;
        let history = Arc::clone(&terminal.history);
        let input = Arc::clone(&terminal);
        let output = thread::spawn(move || {
            let mut buffer = [0; 16 * 1024];
            let mut decoder = Utf8Decoder::default();
            loop {
                let count = match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(n) => n,
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                };
                let text = decoder.push(&buffer[..count]);
                if !text.is_empty() {
                    let (end, replies) = {
                        let mut h = history.lock().unwrap();
                        let end = h.append(&text);
                        (end, std::mem::take(&mut h.replies))
                    };
                    if !replies.is_empty() {
                        let _ = input.write(&replies);
                    }
                    on_output(text, end);
                }
            }
        });
        thread::spawn(move || {
            let code = child.wait().map(|status| status.exit_code()).unwrap_or(1);
            terminal.alive.store(false, Ordering::Release);
            terminal.writer.lock().unwrap().take();
            // Drain the output on its dedicated thread while the pseudoconsole closes.
            let master = terminal.master.lock().unwrap().take();
            drop(master);
            let _ = output.join();
            on_exit(code);
        });
    }
}

// Hold one writer lock across the whole paste, including both bracket markers.
fn write_input(mut writer: impl Write, mut text: &str) -> std::io::Result<()> {
    const CHUNK: usize = 16 * 1024;
    while text.len() > CHUNK {
        let mut end = CHUNK;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        writer.write_all(&text.as_bytes()[..end])?;
        text = &text[end..];
    }
    writer.write_all(text.as_bytes())
}

impl Terminal {
    pub fn write(&self, text: &str) -> Result<(), String> {
        let mut writer = self.writer.lock().unwrap();
        write_input(writer.as_mut().ok_or("PTY session not attached")?, text).map_err(string_error)
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<usize, String> {
        crate::screen::Screen::validate_size(cols, rows)?;
        let master = self.master.lock().unwrap();
        let master = master.as_ref().ok_or("PTY session not attached")?;
        // Never hold the history lock during ResizePseudoConsole: Windows may
        // repaint more than a pipe buffer and need the reader to keep draining.
        let (previous, before_offset) = {
            let mut history = self.history.lock().unwrap();
            let previous = history.screen.size();
            history.screen.resize(cols, rows);
            (previous, history.end_offset())
        };
        let result = master.resize(size(cols, rows)).map_err(string_error);
        if result.is_err() {
            self.history
                .lock()
                .unwrap()
                .screen
                .resize(previous.0, previous.1);
        }
        result.map(|()| before_offset)
    }

    pub fn close(&self) {
        if !self.alive.swap(false, Ordering::AcqRel) {
            return;
        }
        #[cfg(windows)]
        if self.pid != 0
            && hidden_command("taskkill")
                .args(["/PID", &self.pid.to_string(), "/T", "/F"])
                .output()
                .is_ok_and(|result| result.status.success())
        {
            return;
        }
        let _ = self.killer.lock().unwrap().kill();
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

pub fn hidden_command(program: &str) -> std::process::Command {
    let mut command = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
}

fn string_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_prompt_writes_one_paste_with_complete_utf8_chunks() {
        #[derive(Default)]
        struct Sink(Vec<u8>, usize);
        impl Write for Sink {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                assert!(bytes.len() <= 16 * 1024 && std::str::from_utf8(bytes).is_ok());
                self.0.extend_from_slice(bytes);
                self.1 += 1;
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let text = format!("\x1b[200~{}\x1b[201~\r", "한🧪\n".repeat(131072));
        let mut sink = Sink::default();
        write_input(&mut sink, &text).unwrap();
        assert!(sink.1 > 1);
        assert_eq!(sink.0, text.as_bytes());
    }

    #[test]
    fn utf8_decoder_preserves_korean_spaces_and_vt_across_byte_boundaries() {
        let text = "한글  A   가가가 🧪\x1b[31m\r\n";
        let mut decoder = Utf8Decoder::default();
        let decoded: String = text
            .as_bytes()
            .iter()
            .map(|byte| decoder.push(&[*byte]))
            .collect();
        assert_eq!(decoded, text);
    }

    #[test]
    fn utf8_decoder_replaces_invalid_bytes_and_resumes_after_a_split() {
        let mut decoder = Utf8Decoder::default();
        assert_eq!(decoder.push(b"ok"), "ok");
        assert_eq!(decoder.push(b"a\xffb\xea"), "a\u{fffd}b");
        assert_eq!(decoder.push(b"\xb0\x80c"), "가c");
        assert_eq!(decoder.push(b"done"), "done");
    }

    #[test]
    fn small_reads_share_blocks_and_match_the_original_stream() {
        let mut history = History::default();
        let mut all = String::new();
        let pieces = ["a", "가나", "🧪 ", "\r\n", "0123456789"];
        let check = |history: &History, all: &str| {
            let start = boundary_after(all, all.len().saturating_sub(HISTORY_BYTES));
            assert_eq!((history.start, history.end), (start, all.len()));
            assert!(history.tail(HISTORY_BYTES, Some(0)).0 == all[start..]);
            for from in [start, start + 1, start + BLOCK_BYTES, all.len() - 7] {
                let lo = boundary_after(all, from);
                let hi = boundary_after(all, (from + 5000).min(all.len()));
                assert!(history.tail(5000, Some(from)) == (all[lo..hi].to_owned(), hi));
            }
        };
        // Fill to the limit, then trim with many tiny reads.
        let filler = "한글 output\r\n".repeat(700);
        while all.len() < HISTORY_BYTES {
            history.append(&filler);
            all.push_str(&filler);
        }
        for index in 0..6000 {
            let piece = pieces[index % pieces.len()];
            history.append(piece);
            all.push_str(piece);
            if index % 500 == 0 {
                check(&history, &all);
            }
        }
        check(&history, &all);
        assert!(history.chunks.len() <= 2 * HISTORY_BYTES / BLOCK_BYTES + 2);
        assert!(history.skip < history.chunks[0].len());
        let mut read = String::new();
        loop {
            let (part, _) = history.read(4096);
            if part.is_empty() {
                break;
            }
            read.push_str(&part);
        }
        assert!(read == all[history.start..]);
    }

    #[test]
    fn history_offsets_and_reads_stay_on_utf8_boundaries() {
        let mut history = History::default();
        assert_eq!(history.append("가나  🧪"), 12);
        assert_eq!(history.read(1), ("가".into(), 3));
        assert_eq!(history.read(3), ("나".into(), 6));
        assert_eq!(history.tail(5, None).0, " 🧪");
        assert_eq!(history.tail(8, Some(3)), ("나  🧪".into(), 12));
        history.append(&"가".repeat(HISTORY_BYTES / 3 + 2));
        assert_eq!(history.tail(HISTORY_BYTES, None).0.len(), HISTORY_BYTES);
    }
}
