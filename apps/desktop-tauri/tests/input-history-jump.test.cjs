"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function load() {
  const window = {};
  vm.runInNewContext(
    readFileSync(path.join(__dirname, "../renderer/input-history-jump.js"), "utf8"),
    { window, setTimeout, clearTimeout, WeakMap,
      WheelEvent: class { constructor(type, options) { Object.assign(this, options, { type }); } } }
  );
  return { ...window, wincmuxFindInputLine(...args) {
    const match = window.wincmuxFindInputLine(...args);
    return match && { ...match };
  } };
}

test("a live pane with the exact PTY remains eligible while its conversation hook is unreported", () => {
  const window = {};
  vm.runInNewContext(readFileSync(path.join(__dirname, "../renderer/input-history.js"), "utf8"), { window });
  const row = { session_id: "pty", provider: "claude", conversation_id: "saved" };
  const open = { session_id: "pty", conversation_id: null };
  assert.equal(window.wincmuxInputHistoryTarget(row, [open]), open);
  assert.equal(window.wincmuxInputHistoryTarget(row, [{ ...open, provider: "claude", conversation_id: "different" }]), undefined);
});

function cellsFor(text) {
  const cells = [];
  for (const char of text) {
    if (/[가-힣]/.test(char)) {
      cells.push({ char, width: 2 });
      cells.push({ char: "", width: 0 });
    } else {
      cells.push({ char, width: 1 });
    }
  }
  return cells;
}

function mockLine(text, wrapped = false) {
  const cells = cellsFor(text);
  return {
    isWrapped: wrapped,
    length: Math.max(cells.length, text.length),
    translateToString() { return text; },
    getCell(column) {
      const cell = cells[column];
      if (!cell) return { getChars: () => "", getWidth: () => 0 };
      return { getChars: () => cell.char, getWidth: () => cell.width };
    }
  };
}

function mockTerm(rows, { cols = 40, baseY = 0 } = {}) {
  const lines = rows.map(row => typeof row === "string"
    ? mockLine(row, false)
    : mockLine(row.text, Boolean(row.wrapped)));
  const normal = {
    type: "normal",
    length: lines.length,
    baseY,
    cursorY: Math.max(0, lines.length - 1 - baseY),
    viewportY: baseY,
    getLine(y) { return lines[y]; }
  };
  const decorations = [];
  const term = {
    cols,
    rows: 24,
    scrolled: null,
    selection: null,
    buffer: { active: normal, normal },
    scrollToLine(line) { this.scrolled = line; },
    select(column, row, length) { this.selection = { column, row, length }; },
    clearSelection() { this.selection = null; },
    registerMarker(offset) {
      const line = normal.baseY + normal.cursorY + offset;
      return { line, isDisposed: false, dispose() { this.isDisposed = true; } };
    },
    registerDecoration(options) {
      const decoration = {
        options,
        disposed: false,
        onRender(listener) { this.render = listener; },
        dispose() { this.disposed = true; }
      };
      decorations.push(decoration);
      return decoration;
    }
  };
  return { term, decorations, lines };
}

test("Claude full-screen scroll seeks past a pinned question and stops on user input", async () => {
  const { wincmuxFindInputLine, wincmuxInputNavigator } = load();
  const { term, lines } = mockTerm(["answer", "more", "end"]);
  term.buffer.active.type = "alternate";
  term.modes = { mouseTrackingMode: "any" };
  const listeners = new Map();
  const wheels = [];
  const screen = {
    isConnected: true,
    getBoundingClientRect: () => ({ width: 400, height: 300, left: 0, top: 0 }),
    dispatchEvent(event) {
      listeners.get("wheel")(event);
      wheels.push(Math.sign(event.deltaY));
      if (wheels.length === 2) lines[0] = mockLine("❯ 안녕");
      if (wheels.length === 3) {
        lines[0] = mockLine("before");
        lines[1] = mockLine("❯ 안녕");
      }
    }
  };
  term.element = {
    querySelector: () => screen,
    addEventListener: (k, fn) => listeners.set(k, fn),
    removeEventListener: k => listeners.delete(k)
  };
  const find = () => wincmuxFindInputLine(term, "안녕", { markedOnly: true, visibleScreen: true });
  await wincmuxInputNavigator(term, "claude", "안녕").seek(find, () => true, true);
  assert.deepEqual(wheels, [1, 1, -1]);
  assert.equal(find().line, 1);
  assert.equal(listeners.size, 0);
  screen.dispatchEvent = () => listeners.get("keydown")({});
  assert.equal(await wincmuxInputNavigator(term, "claude", "안녕").seek(() => null, () => true, false), "superseded");
  assert.equal(listeners.size, 0);
  term.modes.mouseTrackingMode = "none";
  screen.dispatchEvent = () => assert.fail("no mouse protocol");
  await wincmuxInputNavigator(term, "claude", "안녕").seek(() => null, () => true, false);
});

test("a pinned Claude prompt remains aligned through a blank redraw and moves down the grid", async () => {
  const { wincmuxRevealInput } = load();
  const { term } = mockTerm(["❯ 안녕"]);
  term.buffer.active.type = "alternate";
  let shift, repaint, current = { line: 0 };
  term.element = {
    querySelector: () => ({ getBoundingClientRect: () => ({ height: term.rows * 20 }) }),
    style: { setProperty: (_, value) => { shift = value; }, removeProperty: () => { shift = null; } },
    classList: { add() {}, remove() {} },
    addEventListener() {}, removeEventListener() {}
  };
  term.onWriteParsed = fn => { repaint = fn; return { dispose() { repaint = null; } }; };
  wincmuxRevealInput(term, current, () => true, () => current);
  current = null;
  repaint();
  current = { line: 6 };
  repaint();
  await new Promise(resolve => setTimeout(resolve, 110));
  assert.equal(shift, "-120px");
  current = null;
  repaint();
  await new Promise(resolve => setTimeout(resolve, 110));
  assert.equal(shift, null);
  assert.equal(repaint, null);
});

test("the shared navigator rejects live drafts, preserves exact prompt matching and scopes wheel support", () => {
  const { wincmuxInputNavigator } = load();
  for (const [provider, prefix] of [["claude", "❯"], ["codex", "›"]]) {
    const { term } = mockTerm([prefix + " one", "  two", "• response", prefix + " one", "  two"]);
    term.buffer.active.cursorX = 5;
    const nav = wincmuxInputNavigator(term, provider, "one\ntwo");
    assert.equal(nav.find({}).line, 0);
    assert.equal(nav.needsSeek(null), false);
    term.buffer.active.type = "alternate";
    term.modes = { mouseTrackingMode: "any" };
    assert.equal(nav.needsSeek(nav.find({visibleScreen:true})), true);
    assert.equal(nav.needsSeek({line:1}), false);
    assert.equal(wincmuxInputNavigator(term, "shell", "one").needsSeek(null), false);
  }
});

test("Codex ignores startup art beyond the split pane and cancels when the active grid changes", async () => {
  const { wincmuxInputNavigator } = load();
  const { term, lines } = mockTerm(["", "› hello   ⣿⣿⣿", "", "› draft"], {cols:10});
  lines[1].translateToString = (_, start, end) => "› hello   ⣿⣿⣿".slice(start, end);
  lines[1].isWrapped = true;
  lines[2] = mockLine("• answer", true);
  term.buffer.active.type = "alternate";
  term.modes = {mouseTrackingMode:"any"};
  const nav = wincmuxInputNavigator(term, "codex", "hello");
  assert.equal(nav.find({visibleScreen:true}).line, 1);
  let interrupt, disposed = 0;
  term.buffer.onBufferChange = fn => { interrupt = fn; return { dispose() { disposed++; } }; };
  term.element = {
    querySelector: () => ({isConnected:true, getBoundingClientRect:()=>({width:100,height:100}), dispatchEvent:()=>interrupt()}),
    addEventListener() {}, removeEventListener() {}
  };
  assert.equal(await nav.seek(()=>null, ()=>true, false), "superseded");
  assert.equal(disposed, 1);
  term.element.querySelector = () => ({isConnected:true, getBoundingClientRect:()=>({width:100,height:100}), dispatchEvent(){}});
  assert.equal(await nav.seek(()=>({line:0}), ()=>true, false), "position_unavailable");
});

test("painted Codex rows rejoin only the full submitted body", () => {
  const { wincmuxInputNavigator } = load();
  const { term } = mockTerm(["› 첫 질문  ", "  이어진 부분 ", "• 응답"]);
  term.buffer.active.type = "alternate";
  const find = text => wincmuxInputNavigator(term, "codex", text).find({visibleScreen:true});
  assert.equal(find("첫 질문 이어진 부분").endLine, 1);
  assert.equal(find("첫 질문 이어진"), null);
  assert.equal(find("첫 질문 이어진 부분 응답"), null);
});

test("Cursor accepts a padded sent message, not an indented reply or the arrow composer", () => {
  const { wincmuxInputNavigator } = load();
  const { term, lines } = mockTerm(["", "  질문    ", "", "  질문", "", "  → 질문", "  Auto"]);
  const cell = lines[1].getCell;
  lines[1].getCell = x => ({ ...cell(x), getBgColorMode: () => 1, getBgColor: () => 123 });
  for (const provider of ["cursor", "cursor-agent"]) {
    const nav = wincmuxInputNavigator(term, provider, "질문");
    assert.equal(nav.find({}).line, 1);
    assert.equal(nav.find({anchorLine:5, exactAnchor:true}), null);
    assert.equal(nav.find({anchorLine:3, exactAnchor:true}), null);
  }
});

test("unique Korean prompt after Claude marker resolves exactly once", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm([
    "output above",
    "❯ 한글 고유 질문입니다",
    "assistant reply"
  ]);
  const match = wincmuxFindInputLine(term, "한글 고유 질문입니다");
  assert.deepEqual(match, { line: 1, column: 2, length: 20, endLine: 1 });
  assert.equal(wincmuxFindInputLine(term, "고유"), null);
});

test("identical duplicates stay ambiguous without an anchor and resolve after distinct anchors", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm([
    "❯ same prompt",
    "reply one",
    "❯ same prompt",
    "reply two"
  ]);
  assert.equal(wincmuxFindInputLine(term, "same prompt"), null);
  assert.deepEqual(
    wincmuxFindInputLine(term, "same prompt", { anchorLine: 0, nextAnchorLine: 2 }),
    { line: 0, column: 2, length: 11, endLine: 0 }
  );
  assert.deepEqual(
    wincmuxFindInputLine(term, "same prompt", { anchorLine: 2, previousAnchorLine: 0 }),
    { line: 2, column: 2, length: 11, endLine: 2 }
  );
  assert.equal(wincmuxFindInputLine(term, "same prompt", { anchorLine: 1 }), null);
});

test("Codex and Cursor markers match while mid-line substrings do not", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm([
    "› codex task",
    "  → cursor task",
    "please run codex task later"
  ]);
  assert.deepEqual(wincmuxFindInputLine(term, "codex task"), { line: 0, column: 2, length: 10, endLine: 0 });
  assert.deepEqual(
    wincmuxFindInputLine(term, "cursor task", { anchorLine: 0 }),
    { line: 1, column: 4, length: 11, endLine: 1 }
  );
  assert.equal(wincmuxFindInputLine(term, "run codex"), null);
});

test("multiline Claude continuation lines match as one prompt", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm([
    "──────────────",
    "❯ 첫 줄",
    "  둘째 줄",
    "──────────────"
  ]);
  assert.deepEqual(
    wincmuxFindInputLine(term, "첫 줄\n둘째 줄"),
    { line: 1, column: 2, length: 12, endLine: 2 }
  );
  assert.equal(wincmuxFindInputLine(term, "첫 줄\n둘째 줄", { anchorLine: 2, exactAnchor: true }).line, 1);
  assert.equal(wincmuxFindInputLine(term, "첫 줄\n둘째 줄", { anchorLine: 3, exactAnchor: true }), null);
});

test("expired prompts that left the retained buffer return null", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm(["❯ still here"]);
  assert.equal(wincmuxFindInputLine(term, "scrolled away"), null);
  assert.equal(wincmuxFindInputLine(term, ""), null);
  assert.equal(wincmuxFindInputLine({ buffer: { normal: { length: 0, getLine() {} } } }, "still here"), null);
});

test("a repainted duplicate above its restored anchor requires every occurrence and the right order", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm(["❯ same", "", "reply one", "❯ same", "", "reply two"]);
  const options = { markedOnly: true, anchorLine: 5, anchorAfterInput: true, occurrence: 2, occurrenceCount: 2 };
  assert.equal(wincmuxFindInputLine(term, "same", options).line, 3);
  assert.equal(wincmuxFindInputLine(term, "same", { ...options, occurrence: 1 }), null);
  assert.equal(wincmuxFindInputLine(term, "same", { ...options, occurrenceCount: 3 }), null);
});

test("anchors do not jump to a distant repeat or to an alternate buffer", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm([...Array(35).fill("output"), "❯ same prompt"]);
  assert.equal(wincmuxFindInputLine(term, "same prompt", { anchorLine: 0 }), null);
  term.buffer.active = { type: "alternate" };
  assert.equal(wincmuxFindInputLine(term, "same prompt"), null);
});

test("visible alternate-screen questions can be found without using an anchor", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm(["Claude Code", "  › 안녕", "● 응답", "  › 머해", "● 다른 응답"]);
  term.buffer.active.type = "alternate";
  const options = { markedOnly: true, visibleScreen: true };
  assert.equal(wincmuxFindInputLine(term, "머해", options).line, 3);
  assert.equal(wincmuxFindInputLine(term, "응답", options), null);
});

test("an anchored prompt can sit inside a leftover TUI border", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm(["│ ❯ 같은 질문 입력 위치───", "new output", "❯ 같은 질문 입력 위치"]);
  assert.equal(wincmuxFindInputLine(term, "같은 질문 입력 위치", { anchorLine: 0, nextAnchorLine: 2 }).line, 0);
  assert.equal(wincmuxFindInputLine(term, "같은 질문 입력 위치 다음", { anchorLine: 0 }), null);
  assert.equal(wincmuxFindInputLine(term, "같은 질문 입력 위치", { anchorLine: 2, previousAnchorLine: 0 }).line, 2);
});

test("repaint fallback accepts a unique marked prompt and ignores unmarked output", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm([
    ...Array(20).fill("painted over"), "안녕 하세요", "│ ❯ 안녕 하세요───", "● 답변"
  ]);
  assert.equal(wincmuxFindInputLine(term, "안녕 하세요", { anchorLine: 0 }), null);
  assert.equal(wincmuxFindInputLine(term, "안녕 하세요", { markedOnly: true }).line, 21);
  assert.equal(wincmuxFindInputLine(term, "안녕", { markedOnly: true }), null);
  const duplicate = mockTerm(["❯ 안녕 하세요", "│ ❯ 안녕 하세요───"]);
  assert.equal(wincmuxFindInputLine(duplicate.term, "안녕 하세요", { markedOnly: true }), null);
});

test("a shell's directory-only prompt still finds each submitted command", () => {
  const { wincmuxFindInputLine } = load();
  const { term } = mockTerm(["/tmp/project # echo ready", "ready", "/tmp/project # echo ready"]);
  assert.equal(wincmuxFindInputLine(term, "echo ready", { anchorLine: 0, nextAnchorLine: 2 }).line, 0);
  assert.equal(wincmuxFindInputLine(term, "echo ready", { anchorLine: 2, previousAnchorLine: 0 }).line, 2);
});

test("wrapped rows and a reflowed wrap still locate the same prompt start", () => {
  const { wincmuxFindInputLine } = load();
  const prompt = "긴 한글 프롬프트를 줄바꿈해도 찾습니다";
  const wrapped = mockTerm([
    { text: "❯ 긴 한글 프롬프트를 ", wrapped: false },
    { text: "줄바꿈해도 찾습니다", wrapped: true }
  ]);
  const first = wincmuxFindInputLine(wrapped.term, prompt);
  assert.equal(first.line, 0);
  assert.equal(first.column, 2);
  assert.ok(first.length > 10);

  const reflow = mockTerm([
    { text: "❯ 긴 한글 프롬프트를 줄바꿈해도 ", wrapped: false },
    { text: "찾습니다", wrapped: true }
  ]);
  const second = wincmuxFindInputLine(reflow.term, prompt);
  assert.equal(second.line, 0);
  assert.equal(second.column, 2);
  assert.equal(second.length, first.length);
});

test("reveal scrolls to the row and highlights without sending keys", () => {
  const { wincmuxFindInputLine, wincmuxRevealInput } = load();
  const { term, decorations } = mockTerm([
    "noise",
    "❯ reveal me",
    "more"
  ]);
  const match = wincmuxFindInputLine(term, "reveal me");
  const writes = [];
  term.input = (...args) => writes.push(args);
  wincmuxRevealInput(term, match);
  assert.equal(term.scrolled, 1);
  assert.equal(term.selection, null);
  assert.equal(decorations.length, 1);
  assert.equal(decorations[0].options.backgroundColor, "#765a22");
  assert.equal(decorations[0].options.x, 0);
  assert.deepEqual(writes, []);
});

test("reveal keeps a recent question at the top during output and resize, then restores normal scrolling", async () => {
  const { wincmuxFindInputLine, wincmuxRevealInput } = load();
  const { term } = mockTerm(["header", "earlier output", "❯ recent question", "● recent reply"], { baseY: 1 });
  const values = new Map();
  const listeners = new Map();
  const classes = new Set();
  let height = 480;
  let scroll;
  const resizeListeners = new Set();
  term.onScroll = handler => { scroll = handler; return { dispose() {} }; };
  term.onResize = handler => {
    resizeListeners.add(handler);
    return { dispose() { resizeListeners.delete(handler); } };
  };
  term.element = {
    querySelector: () => ({ getBoundingClientRect: () => ({ height }) }),
    style: {
      setProperty: (key, value) => values.set(key, value),
      removeProperty: key => values.delete(key)
    },
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
    addEventListener: (type, handler) => listeners.set(type, handler),
    removeEventListener: type => listeners.delete(type)
  };
  wincmuxRevealInput(term, wincmuxFindInputLine(term, "recent question"));
  assert.equal(term.scrolled, 2);
  assert.equal(values.get("--input-history-shift"), "-20px");
  assert.ok(classes.has("input-history-top-aligned"));
  term.buffer.active.viewportY = 2;
  scroll();
  assert.equal(values.get("--input-history-shift"), "0px");
  term.buffer.active.viewportY = 1;
  height = 600;
  for (const resize of resizeListeners) resize();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(values.get("--input-history-shift"), "-25px");
  listeners.get("wheel")();
  assert.equal(classes.size + values.size + listeners.size, 0);
});

test("a resize during navigation keeps the marked row visible while the pane is current", async () => {
  const { wincmuxFindInputLine, wincmuxRevealInput } = load();
  const { term, decorations } = mockTerm(["header", "❯ reveal me", "reply"]);
  let resize;
  let current = true;
  term.onResize = handler => { resize = handler; return { dispose() {} }; };
  wincmuxRevealInput(term, wincmuxFindInputLine(term, "reveal me"), () => current);
  decorations[0].options.marker.line = 5;
  resize();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(term.scrolled, 5);
  current = false;
  decorations[0].options.marker.line = 8;
  resize();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(term.scrolled, 5);
});
