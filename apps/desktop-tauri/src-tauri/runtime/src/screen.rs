use regex::Regex;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    hash::{Hash, Hasher},
    num::NonZeroU16,
    sync::LazyLock,
};

const SCROLL_BYTES: usize = 256 * 1024;
static DONE_LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bfor\s+\d+(?:\.\d+)?\s*s\s*[·•]\s*done(?:\s|$)").unwrap());
#[derive(Default)]
struct Callbacks {
    rows: VecDeque<(String, Option<usize>)>,
    bytes: usize,
    replies: String,
}
impl vt100::Callbacks for Callbacks {
    fn on_scroll(&mut self, row: vt100::capture::RowContents<'_>, alternate: bool) {
        if alternate {
            return;
        }
        let mut text = String::from("\x1b[0m");
        let _ = row.write_formatted_basic(&mut text, &mut Default::default());
        text.push_str("\x1b[0m\r\n");
        self.bytes += text.len();
        self.rows.push_back((text, row.input_offset()));
        while self.bytes > SCROLL_BYTES {
            self.bytes -= self.rows.pop_front().unwrap().0.len();
        }
    }
    fn unhandled_csi(
        &mut self,
        screen: &mut vt100::Screen,
        i: Option<u8>,
        _: Option<u8>,
        p: &[&[u16]],
        c: char,
    ) {
        let first = p.first().and_then(|p| p.first()).copied().unwrap_or(0);
        match (i, c, first) {
            (None, 'n', 6) => {
                let (r, c) = screen.cursor_position();
                self.replies.push_str(&format!("\x1b[{};{}R", r + 1, c + 1));
            }
            (Some(b'?'), 'n', 6) => {
                let (r, c) = screen.cursor_position();
                self.replies
                    .push_str(&format!("\x1b[?{};{}R", r + 1, c + 1));
            }
            (None, 'n', 5) => self.replies.push_str("\x1b[0n"),
            (None, 'c', 0) => self.replies.push_str("\x1b[?1;2c"),
            (Some(b'>'), 'c', 0) => self.replies.push_str("\x1b[>0;276;0c"),
            _ => {}
        }
    }
}
pub struct Screen {
    parser: vt100::Parser<Callbacks>,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum PromptAgent {
    #[default]
    Unknown,
    Claude,
    Codex,
    Gemini,
    Cursor,
}

impl PromptAgent {
    pub fn from_program(program: &str) -> Self {
        crate::providers::program(program)
    }
}

#[derive(Clone, Copy, Default)]
pub struct PromptState {
    pub visible: bool,
    pub empty: bool,
    pub agent_composer: bool,
    pub startup_ready: bool,
    pub gemini_composer: bool,
    pub completion_visible: bool,
    pub completion_fingerprint: Option<u64>,
    pub draft_fingerprint: Option<u64>,
}
// A late first redraw must not immediately trigger Enter while the CLI is
// still consuming paste chunks. Ignore unrelated output (spinners, timers).
#[derive(Default)]
pub struct DraftEcho(Option<(u64, std::time::Instant)>);

impl DraftEcho {
    pub fn settled(&mut self, prompt: PromptState, now: std::time::Instant) -> bool {
        let Some(hash) = prompt.draft_fingerprint else {
            self.0 = None;
            return false;
        };
        if let Some((previous, since)) = self.0 {
            if previous == hash {
                return now.duration_since(since) >= std::time::Duration::from_millis(150);
            }
        }
        self.0 = Some((hash, now));
        false
    }
}

impl Default for Screen {
    fn default() -> Self {
        Self {
            parser: vt100::Parser::new_with_callbacks(
                NonZeroU16::new(30).unwrap(),
                NonZeroU16::new(120).unwrap(),
                0,
                Callbacks::default(),
            ),
        }
    }
}
impl Screen {
    pub fn process(&mut self, text: &str) -> String {
        self.process_bytes(text.as_bytes())
    }
    pub(crate) fn contents(&self) -> String {
        self.parser.screen().contents()
    }
    pub(crate) fn process_bytes(&mut self, bytes: &[u8]) -> String {
        self.parser.process(bytes);
        std::mem::take(&mut self.parser.callbacks_mut().replies)
    }
    pub fn validate_size(cols: u16, rows: u16) -> Result<(), String> {
        // Two fixed-size cell grids plus serialization must fit the 8 MiB budget.
        if cols == 0 || rows == 0 || (cols as usize) * (rows as usize) > 32_768 {
            return Err("terminal screen exceeds the 8 MiB state budget".into());
        }
        Ok(())
    }
    pub fn size(&self) -> (u16, u16) {
        let (rows, cols) = self.parser.screen().size();
        (cols.get(), rows.get())
    }
    /// Text of the logical line that holds the cursor.
    pub fn cursor_line(&self) -> String {
        let screen = self.parser.screen();
        let (row, _) = screen.cursor_position();
        let mut first = row;
        while first > 0 && screen.row_wrapped(first - 1) {
            first -= 1;
        }
        let (_, cols) = screen.size();
        screen
            .rows(0, cols.get())
            .skip(first as usize)
            .take((row - first + 1) as usize)
            .collect()
    }
    pub fn bracketed_paste(&self) -> bool {
        self.parser.screen().bracketed_paste()
    }
    pub fn prompt_state(&self) -> PromptState {
        self.agent_prompt_state(PromptAgent::Unknown)
    }

    /// First visible character of a screen row (as `trim_start` sees it) is a prompt marker.
    fn row_starts_with_prompt(&self, row: usize) -> bool {
        let screen = self.parser.screen();
        let (_, cols) = screen.size();
        for col in 0..cols.get() {
            let Some(cell) = screen.cell(row as u16, col) else {
                return false;
            };
            // Empty cells (blank or wide-char continuation) render as whitespace.
            let Some(first) = cell.contents().chars().next() else {
                continue;
            };
            if first.is_whitespace() {
                continue;
            }
            return matches!(first, '›' | '❯' | '>');
        }
        false
    }

    /// Every visible character after the first is dim or colored. The first one
    /// is skipped because a CLI may draw its own cursor over it.
    fn styled_after_first(&self, row: usize, col: usize) -> bool {
        let screen = self.parser.screen();
        let (_, cols) = screen.size();
        let mut visible = (col..cols.get() as usize)
            .filter_map(|col| screen.cell(row as u16, col as u16))
            .filter(|cell| cell.contents().chars().any(|ch| !ch.is_whitespace()))
            .skip(1)
            .peekable();
        visible.peek().is_some()
            && visible.all(|cell| cell.dim() || cell.fgcolor() != vt100::Color::Default)
    }

    pub fn agent_prompt_state(&self, agent: PromptAgent) -> PromptState {
        // Framed composers can span multiple logical lines.
        if matches!(agent, PromptAgent::Unknown | PromptAgent::Gemini) {
            let screen = self.parser.screen();
            let mut at = screen.cursor_position().0 as usize;
            while at > 0 && screen.row_wrapped((at - 1) as u16) {
                at -= 1;
            }
            if !self.row_starts_with_prompt(at) {
                return PromptState::default();
            }
        }
        self.agent_prompt_state_full(agent)
    }

    fn agent_prompt_state_full(&self, agent: PromptAgent) -> PromptState {
        let screen = self.parser.screen();
        let (cursor_row, cursor_col) = screen.cursor_position();
        let (_, cols) = screen.size();
        let rows: Vec<String> = screen.rows(0, cols.get()).collect();
        if agent == PromptAgent::Cursor {
            return crate::providers::cursor::composer(&rows).unwrap_or_default();
        }
        let cursor = cursor_row as usize;
        if agent == PromptAgent::Codex && crate::providers::codex::selection_dialog(&rows, cursor) {
            return PromptState::default();
        }
        let mut frame = agent.frame(&rows, cursor);
        // Only for a known Claude whose cursor is not on some other prompt row.
        if frame.is_none() && agent == PromptAgent::Claude && !self.row_starts_with_prompt(cursor) {
            frame = crate::providers::claude::anchored_frame(&rows);
        }
        let mut at = frame.map_or(cursor, |(start, _)| start);
        if frame.is_none() {
            while at > 0 && screen.row_wrapped((at - 1) as u16) {
                at -= 1;
            }
        }
        let Some(line) = rows.get(at) else {
            return PromptState::default();
        };
        let trimmed = line.trim_start();
        let suffix = trimmed
            .strip_prefix('›')
            .or_else(|| trimmed.strip_prefix('❯'))
            .or_else(|| trimmed.strip_prefix('>'));
        match suffix {
            Some(rest) => {
                let mut last = at;
                let mut text = rest.to_owned();
                let frame_end = frame.map_or(at, |(_, end)| end);
                while last + 1 < rows.len() && (last < frame_end || screen.row_wrapped(last as u16))
                {
                    last += 1;
                    text.push_str(&rows[last]);
                }
                let placeholder_at_cursor = at == cursor
                    && cursor_col as usize
                        <= line.chars().take_while(|ch| ch.is_whitespace()).count() + 2;
                let text = text.trim();
                let (composer, suggestion) = agent.composer(&rows, at, last, text);
                let placeholder = placeholder_at_cursor && suggestion;
                let prompt_text_col = line.chars().take_while(|ch| ch.is_whitespace()).count()
                    + 1
                    + rest.chars().take_while(|ch| ch.is_whitespace()).count();
                let dim_suggestion = composer
                    && placeholder_at_cursor
                    && screen
                        .cell(at as u16, prompt_text_col as u16)
                        .is_some_and(|cell| cell.dim());
                let gemini_composer =
                    placeholder_at_cursor && text == "Type your message or @path/to/file";
                // Without the cursor, styling tells a suggestion from typed text.
                let styled_suggestion = agent == PromptAgent::Claude
                    && composer
                    && suggestion
                    && self.styled_after_first(at, prompt_text_col);
                let empty = text.is_empty()
                    || placeholder
                    || gemini_composer
                    || dim_suggestion
                    || styled_suggestion;
                let done_lines: Vec<_> = rows
                    .iter()
                    .take(at)
                    .enumerate()
                    .filter(|(_, row)| DONE_LINE.is_match(row))
                    .collect();
                let completion_fingerprint = (!done_lines.is_empty()).then(|| {
                    let mut hasher = std::collections::hash_map::DefaultHasher::new();
                    for (index, line) in &done_lines {
                        index.hash(&mut hasher);
                        line.hash(&mut hasher);
                    }
                    hasher.finish()
                });
                PromptState {
                    visible: true,
                    empty,
                    agent_composer: composer || gemini_composer,
                    startup_ready: empty && composer,
                    gemini_composer,
                    completion_visible: completion_fingerprint.is_some(),
                    completion_fingerprint,
                    draft_fingerprint: (!empty).then(|| {
                        let mut hash = std::collections::hash_map::DefaultHasher::new();
                        // Preserve row boundaries even when an edit only adds a blank line.
                        rows[at..=last].hash(&mut hash);
                        hash.finish()
                    }),
                }
            }
            None => PromptState::default(),
        }
    }
    pub fn resize(&mut self, cols: u16, rows: u16) {
        self.parser.set_size(
            NonZeroU16::new(rows).unwrap(),
            NonZeroU16::new(cols).unwrap(),
        );
    }
    pub fn mark_input(&mut self, offset: usize) {
        self.parser.screen_mut().wincmux_mark_input(offset);
    }

    pub fn snapshot(&self, end: usize) -> Value {
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let mut history = String::new();
        let mut history_anchors = Vec::new();
        for (row, offset) in &self.parser.callbacks().rows {
            if let Some(offset) = offset {
                history_anchors.push((*offset, history.len()));
            }
            history.push_str(row);
        }
        // Push retained lines into xterm's scrollback before painting its viewport.
        if !history.is_empty() {
            history.push_str(&"\r\n".repeat(rows.get() as usize));
        }
        let screen_anchors: Vec<_> = screen.wincmux_input_rows().collect();
        json!({"screen":screen.wincmux_snapshot(),"history":history,"rows":rows.get(),"cols":cols.get(),"end_offset":end,
            "history_anchors":history_anchors,"screen_anchors":screen_anchors})
    }
    pub fn text_snapshot(&self) -> Value {
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let (cursor_row, cursor_col) = screen.cursor_position();
        let lines: Vec<String> = screen
            .rows(0, cols.get())
            .map(|row| row.trim_end().to_owned())
            .collect();
        json!({
            "lines":lines,
            "rows":rows.get(),
            "cols":cols.get(),
            "cursor_row":cursor_row,
            "cursor_col":cursor_col,
            "bracketed_paste":screen.bracketed_paste(),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_tracks_duplicate_inputs_as_distinct_rows_and_discards_expired_anchors() {
        let mut screen = Screen::default();
        screen.resize(60, 3);
        screen.mark_input(10);
        screen.process("❯ 같은 질문\r\n답변 1\r\n");
        screen.mark_input(90);
        screen.process("❯ 같은 질문\r\n답변 2");
        let snapshot = screen.snapshot(140);
        assert_eq!(snapshot["history_anchors"], json!([[10, 0]]));
        assert_eq!(snapshot["screen_anchors"], json!([[90, 1]]));
        screen.process(&format!("\r\n{}", "다음 출력\r\n".repeat(30_000)));
        assert_eq!(screen.snapshot(900_000)["history_anchors"], json!([]));
        screen.process("\x1b[?1049h");
        screen.mark_input(910_000);
        screen.process("\x1b[?1049l");
        assert_eq!(screen.snapshot(920_000)["screen_anchors"], json!([]));
    }
    fn same(a: PromptState, b: PromptState) -> bool {
        (
            a.visible,
            a.empty,
            a.agent_composer,
            a.startup_ready,
            a.gemini_composer,
        ) == (
            b.visible,
            b.empty,
            b.agent_composer,
            b.startup_ready,
            b.gemini_composer,
        ) && a.completion_visible == b.completion_visible
            && a.completion_fingerprint == b.completion_fingerprint
    }
    #[test]
    fn prompt_fast_path_matches_full_scan() {
        let inputs = [
            "plain output\r\nmore text",
            "> hello",
            "   ❯ indented",
            "› codex\r\n",
            "한글 출력 > not a prompt",
            "\x1b[2J\x1b[H> typed",
            "done for 3s · done\r\n> ",
            "",
            "line\r\n\r\n   ",
            "> wrapped prompt text that is longer than the width of the narrow screen ok",
        ];
        for width in [20u16, 120] {
            for input in inputs {
                let mut s = Screen::default();
                s.resize(width, 8);
                s.process(input);
                for agent in [
                    PromptAgent::Unknown,
                    PromptAgent::Codex,
                    PromptAgent::Gemini,
                    PromptAgent::Claude,
                    PromptAgent::Cursor,
                ] {
                    assert!(
                        same(
                            s.agent_prompt_state(agent),
                            s.agent_prompt_state_full(agent)
                        ),
                        "{input:?} width {width}"
                    );
                }
            }
        }
    }
    /// Run with `cargo test --lib prompt_state_bench -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn prompt_state_bench() {
        let mut s = Screen::default();
        for i in 0..40 {
            s.process(&format!("log line {i} with some ordinary output text\r\n"));
        }
        for (name, full) in [("fast", false), ("full", true)] {
            let start = std::time::Instant::now();
            for _ in 0..20_000 {
                let state = if full {
                    s.agent_prompt_state_full(PromptAgent::Unknown)
                } else {
                    s.agent_prompt_state(PromptAgent::Unknown)
                };
                std::hint::black_box(state.visible);
            }
            println!("{name}: {:?}", start.elapsed());
        }
    }
    #[test]
    fn restores_both_buffers_modes_and_korean() {
        let mut s = Screen::default();
        s.process("normal 한글  A\x1b[?1049h\x1b[31mALT\x1b[?2004h");
        let snapshot = s.snapshot(42);
        let mut t = Screen::default();
        t.process(snapshot["screen"].as_str().unwrap());
        assert!(t.parser.screen().alternate_screen());
        assert!(t.parser.screen().bracketed_paste());
        assert_eq!(t.parser.screen().contents(), s.parser.screen().contents());
        s.process("\x1b[?1049l");
        t.process("\x1b[?1049l");
        assert_eq!(t.parser.screen().contents(), s.parser.screen().contents());
    }
    #[test]
    fn queries_work_without_viewer_and_sizes_are_bounded() {
        let mut s = Screen::default();
        assert_eq!(s.process("\x1b[6n"), "\x1b[1;1R");
        assert!(Screen::validate_size(32767, 32767).is_err());
        for _ in 0..12000 {
            s.process("line 한글\r\n");
        }
        assert!(s.parser.callbacks().bytes <= SCROLL_BYTES);
    }
    #[test]
    fn codex_selection_cannot_fall_back_to_a_single_line_draft() {
        let mut screen = Screen::default();
        screen.process("\x1b[6;1H› 1. Switch to gpt-6-luna\x1b[7;1H  2. Keep current model\x1b[8;1H  3. Keep current model (never show again)\x1b[10;1H  enter select · esc back\x1b[6;3H");
        let state = screen.agent_prompt_state(PromptAgent::Codex);
        assert!(!state.visible && state.draft_fingerprint.is_none());
    }

    #[test]
    fn codex_blank_paragraph_edit_restarts_the_echo_timer() {
        let mut screen = Screen::default();
        let mut echo = DraftEcho::default();
        let now = std::time::Instant::now();
        let later = now + std::time::Duration::from_millis(200);
        screen.process(
            "\x1b[6;1H› first\x1b[7;1H  next\x1b[10;1H  GPT-6.3-Astra medium · project\x1b[6;8H",
        );
        let first = screen.agent_prompt_state(PromptAgent::Codex);
        assert!(!echo.settled(first, now));
        assert!(echo.settled(first, later));
        screen.process("\x1b[7;1H\x1b[2K\x1b[8;1H  next\x1b[6;8H");
        let changed = screen.agent_prompt_state(PromptAgent::Codex);
        assert!(changed.draft_fingerprint.is_some());
        assert!(!echo.settled(changed, later));
    }

    #[test]
    fn cursor_without_a_visible_composer_cannot_submit_shell_text() {
        let mut screen = Screen::default();
        screen.process("\x1b[3;1H› stale input");
        assert!(!screen.agent_prompt_state(PromptAgent::Cursor).visible);
    }

    #[test]
    fn codex_explicit_paragraphs_require_a_live_composer() {
        let mut screen = Screen::default();
        screen.process(
            "\x1b[8;1H› 첫 문단\x1b[10;1H  다음 문단\x1b[13;1H  ? for shortcuts\x1b[10;12H",
        );
        let draft = screen.agent_prompt_state(PromptAgent::Codex);
        assert!(draft.visible && !draft.empty && draft.draft_fingerprint.is_some());
        screen.process("!");
        assert_ne!(
            draft.draft_fingerprint,
            screen
                .agent_prompt_state(PromptAgent::Codex)
                .draft_fingerprint
        );
        screen.process("\x1b[9;1H• 답변\x1b[10;12H");
        assert!(!screen.agent_prompt_state(PromptAgent::Codex).visible);
        screen.process("\x1b[9;1H\x1b[2K\x1b[13;1H\x1b[2K\x1b[10;12H");
        assert!(!screen.agent_prompt_state(PromptAgent::Codex).visible);
        screen.process("\x1b[12;1H  GPT-6.3-Astra medium · project\x1b[10;12H");
        let status_only = screen.agent_prompt_state(PromptAgent::Codex);
        assert!(status_only.visible && status_only.draft_fingerprint.is_some());
    }

    #[test]
    fn claude_startup_suggestion_is_an_empty_composer_not_a_typed_draft() {
        let mut screen = Screen::default();
        screen.process("\x1b[?2004h\x1b[1;1HClaude Code v2.1.326\x1b[10;1H────────────────────\x1b[11;1H❯ Try \"write a test for <filepath>\"\x1b[12;1H────────────────────\x1b[13;1H  ▸▸ auto mode on (shift+tab to cycle)\x1b[11;3H");
        let prompt = screen.prompt_state();
        assert!(prompt.visible && prompt.empty && prompt.startup_ready);
        screen.process("\x1b[11;1H\x1b[2K❯ 내가 입력한 글");
        let draft = screen.prompt_state();
        assert!(draft.visible && !draft.empty && !draft.startup_ready);
        screen.process("\x1b[11;1H\x1b[2K❯ Try \"write a test for <filepath>\"");
        assert!(
            !screen.prompt_state().empty,
            "typed placeholder text remains a draft"
        );
    }
    #[test]
    fn claude_logo_and_nonbreaking_space_still_identify_the_initial_composer() {
        let mut screen = Screen::default();
        screen.process("\x1b[?2004h\x1b[1;1H ▐▛███▛█   Claude Code v2.1.326\x1b[10;1H────────────────────\x1b[11;1H❯\u{a0}Try \"edit <filepath> to…\"\x1b[12;1H────────────────────\x1b[13;1H  ⏵⏵ auto mode on (shift+tab to cycle)\x1b[11;3H");
        let prompt = screen.prompt_state();
        assert!(prompt.visible && prompt.empty && prompt.startup_ready);
    }
    // Reconstructed from a reported screen: the cursor is left on an animation row.
    fn claude_animated(input: &str, footer: &str) -> Screen {
        let mut screen = Screen::default();
        screen.process(&format!(
            "\x1b[?2004h\x1b[3;9H*\x1b[7;1H  /snow to turn off\x1b[10;1H────────────────────\x1b[11;1H❯\u{a0}{input}\x1b[12;1H────────────────────\x1b[13;1H{footer}\x1b[3;10H"
        ));
        screen
    }
    const AUTO_MODE: &str = "  ⏵⏵ auto mode on (shift+tab to cycle)";

    #[test]
    fn claude_composer_is_found_when_animation_moves_the_cursor_away() {
        for suggestion in [
            "\x1b[2mTry \"edit <filepath> to…\"\x1b[22m",
            "\x1b[7mT\x1b[27m\x1b[2mry \"edit <filepath> to…\"\x1b[22m",
            "\x1b[38;5;246mTry \"edit <filepath> to…\"\x1b[39m",
            "",
        ] {
            let screen = claude_animated(suggestion, AUTO_MODE);
            let prompt = screen.agent_prompt_state(PromptAgent::Claude);
            assert!(
                prompt.visible && prompt.empty && prompt.startup_ready,
                "{suggestion:?}"
            );
            for other in [
                PromptAgent::Unknown,
                PromptAgent::Codex,
                PromptAgent::Gemini,
                PromptAgent::Cursor,
            ] {
                assert!(!screen.agent_prompt_state(other).visible);
            }
        }
    }

    #[test]
    fn claude_layout_fallback_keeps_drafts_dialogs_and_busy_screens_closed() {
        for draft in [
            "내가 작성한 초안",
            "Try \"내가 직접 입력한 글\"",
            "\x1b[2mdim text that is not a known suggestion\x1b[22m",
        ] {
            let prompt = claude_animated(draft, AUTO_MODE).agent_prompt_state(PromptAgent::Claude);
            assert!(prompt.visible && !prompt.empty, "{draft:?}");
            assert!(prompt.draft_fingerprint.is_some());
        }
        for (input, footer) in [
            ("", ""),
            ("", "  Do you want to proceed?"),
            ("1. Yes", "  Enter to confirm · Esc to cancel"),
            (
                "",
                "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt",
            ),
        ] {
            let prompt = claude_animated(input, footer).agent_prompt_state(PromptAgent::Claude);
            assert!(!prompt.visible, "{input:?} {footer:?}");
        }
        // A selection drawn under an older composer owns the input.
        let mut screen = claude_animated("", AUTO_MODE);
        screen.process("\x1b[16;1H❯ 1. Yes\x1b[17;1H  2. No\x1b[16;3H");
        assert!(
            !screen
                .agent_prompt_state(PromptAgent::Claude)
                .agent_composer
        );
    }

    #[test]
    fn narrow_codex_footer_wrap_does_not_make_empty_composer_look_typed() {
        let mut screen = Screen::default();
        screen.resize(61, 35);
        screen.process("\x1b[?2004h\x1b[31;1H› Ask Codex to do anything\x1b[35;1H  ← for agents · ? for shortcuts   ⚠ 7 warnings · f2 to view\x1b[31;3H");
        let prompt = screen.prompt_state();
        assert!(prompt.visible && prompt.empty && prompt.startup_ready);
        screen.process("\x1b[31;1H\x1b[2K› 내가 작성한 내용\x1b[31;12H");
        assert!(!screen.prompt_state().empty);
    }
    #[test]
    fn known_codex_with_wrapped_placeholder_does_not_need_shortcuts_footer() {
        let mut screen = Screen::default();
        screen.resize(24, 15);
        screen.process(
            "\x1b[?2004h\x1b[8;1H› Ask Codex to do anything\x1b[12;1HModel ready\x1b[8;3H",
        );
        assert!(screen.agent_prompt_state(PromptAgent::Codex).empty);
        assert!(!screen.prompt_state().empty);
        screen.process("\x1b[8;1H\x1b[2K› 실제로 작성한 초안\x1b[8;3H");
        assert!(!screen.agent_prompt_state(PromptAgent::Codex).empty);
    }
    #[test]
    fn codex_dim_recommendation_is_empty_but_the_same_typed_text_is_not() {
        let mut screen = Screen::default();
        screen
            .process("\x1b[?2004h\x1b[23;1H❯\u{a0}\x1b[2mstream 호출 테스트해줘\x1b[22m\x1b[23;3H");
        let suggestion = screen.agent_prompt_state(PromptAgent::Codex);
        assert!(suggestion.visible && suggestion.empty && suggestion.startup_ready);
        screen.process("\x1b[23;1H\x1b[2K❯\u{a0}stream 호출 테스트해줘\x1b[23;14H");
        let typed = screen.agent_prompt_state(PromptAgent::Codex);
        assert!(typed.visible && !typed.empty && !typed.startup_ready);
    }
    #[test]
    fn claude_dim_recommendation_is_empty_but_the_same_typed_text_is_not() {
        let mut screen = Screen::default();
        screen.process("\x1b[?2004h\x1b[21;1H────────────────────\x1b[22;1H❯\u{a0}\x1b[2mstream 호출 테스트해줘\x1b[22m\x1b[23;1H────────────────────\x1b[24;1H  ⏵⏵ auto mode on\x1b[22;3H");
        let suggestion = screen.agent_prompt_state(PromptAgent::Claude);
        assert!(suggestion.visible && suggestion.empty && suggestion.startup_ready);
        screen.process("\x1b[22;1H\x1b[2K❯\u{a0}stream 호출 테스트해줘\x1b[22;14H");
        let typed = screen.agent_prompt_state(PromptAgent::Claude);
        assert!(typed.visible && !typed.empty && !typed.startup_ready);
    }
    #[test]
    fn gemini_placeholder_is_empty_but_a_typed_draft_is_not() {
        let mut screen = Screen::default();
        screen.process("\x1b[?2004h\x1b[10;1H>   Type your message or @path/to/file\x1b[10;3H");
        let prompt = screen.prompt_state();
        assert!(prompt.visible && prompt.empty && prompt.gemini_composer);
        screen.process("\x1b[10;1H\x1b[2K> Review changes\x1b[10;17H");
        let draft = screen.prompt_state();
        assert!(draft.visible && !draft.empty && !draft.gemini_composer);
    }
    #[test]
    fn text_snapshot_reports_the_visible_grid_and_input_mode() {
        let mut screen = Screen::default();
        screen.process("\x1b[?2004h\x1b[3;1Hanswer\x1b[10;1H> ready\x1b[10;3H");
        let text = screen.text_snapshot();
        assert_eq!(text["lines"][2], "answer");
        assert_eq!(text["lines"][9], "> ready");
        assert_eq!(text["cursor_row"], 9);
        assert_eq!(text["bracketed_paste"], true);
    }
    #[test]
    fn visible_claude_completion_is_detected_next_to_the_composer() {
        let mut screen = Screen::default();
        screen.process("\x1b[?2004h\x1b[8;1H✻ Crunched for 1s · done 오후 8:36\x1b[10;1H────────────────────\x1b[11;1H❯ \x1b[12;1H────────────────────\x1b[11;3H");
        assert!(screen.prompt_state().completion_visible);
    }
}
