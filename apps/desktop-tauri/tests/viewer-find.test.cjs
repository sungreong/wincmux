// Unit tests for renderer/viewer-find.js with a minimal DOM and manual timers.
// VIEWER_FIND_BASELINE=1 runs the same checks against the committed version for comparison.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const file = path.join(__dirname, "../renderer/viewer-find.js");
const source = process.env.VIEWER_FIND_BASELINE
  ? execFileSync("git", ["show", "HEAD:apps/desktop-tauri/renderer/viewer-find.js"], { cwd: path.join(__dirname, ".."), encoding: "utf8" })
  : fs.readFileSync(file, "utf8");

function element(id) {
  const listeners = {};
  return {
    id, value: "", textContent: "",
    addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
    fire(type, extra = {}) {
      const event = { type, key: extra.key, shiftKey: Boolean(extra.shiftKey), preventDefault() {}, stopPropagation() {} };
      for (const fn of listeners[type] ?? []) fn(event);
    }
  };
}

function setup(lines) {
  const elements = new Map();
  const bar = element("viewerFindBar");
  Object.defineProperty(bar, "innerHTML", {
    set(html) { for (const [, id] of html.matchAll(/id="([^"]+)"/g)) elements.set(id, element(id)); }
  });
  elements.set("viewerFindBar", bar);
  const timers = new Map();
  let nextTimer = 1;
  const paints = [];
  const context = {
    document: { getElementById: id => elements.get(id) ?? null },
    setTimeout: (fn) => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
    window: {}
  };
  context.window.wincmuxViewerHighlighter = {
    paint: (code, text, tokens, active) => {
      paints.push({ line: code.line, active: active ? { ...active } : null });
      code.marked = Boolean(active);
    }
  };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: file });
  const viewer = {
    findMatches: [], findIndex: -1,
    codeLines: lines.map((text, index) => {
      const code = { line: index + 1, marked: false, querySelector: () => (code.marked ? { scrollIntoView() {} } : null) };
      return { row: { scrollIntoView() {} }, code, text, line: index + 1, tokens: null, lower: null };
    })
  };
  const api = context.window.wincmuxViewerFind(viewer);
  const $ = id => elements.get(id);
  return {
    viewer, api, paints, $,
    type(value) { $("viewerFindInput").value = value; $("viewerFindInput").fire("input"); },
    flushTimers() { const pending = [...timers.values()]; timers.clear(); for (const fn of pending) fn(); },
    pendingTimers: () => timers.size,
    current: () => viewer.findMatches[viewer.findIndex]
  };
}

test("moving between matches on the same line paints the line once", () => {
  const find = setup(["foo foo foo", "bar"]);
  find.type("foo");
  assert.equal(find.$("viewerFindCount").textContent, "1/3");
  find.paints.length = 0;
  find.$("viewerFindNext").fire("click");
  assert.equal(find.$("viewerFindCount").textContent, "2/3");
  assert.deepEqual(find.paints, [{ line: 1, active: { start: 4, length: 3 } }]);
});

test("moving to another line clears the old mark and paints the new one", () => {
  const find = setup(["foo", "bar", "foo"]);
  find.type("foo");
  find.paints.length = 0;
  find.$("viewerFindNext").fire("click");
  assert.deepEqual(find.paints, [{ line: 1, active: null }, { line: 3, active: { start: 0, length: 3 } }]);
  find.paints.length = 0;
  find.$("viewerFindNext").fire("click");
  assert.equal(find.current().line, 1, "wraps to the first match");
  assert.deepEqual(find.paints.map(paint => paint.line), [3, 1]);
});

test("re-searching onto the same line does not clear it first", () => {
  const find = setup(["alpha beta", "gamma"]);
  find.type("alpha");
  find.paints.length = 0;
  find.type("beta");
  assert.deepEqual(find.paints, [{ line: 1, active: { start: 6, length: 4 } }]);
});

test("clearing the query removes the mark", () => {
  const find = setup(["foo"]);
  find.type("foo");
  find.paints.length = 0;
  find.type("");
  assert.deepEqual(find.paints, [{ line: 1, active: null }]);
  assert.equal(find.$("viewerFindCount").textContent, "0/0");
  assert.equal(find.viewer.findIndex, -1);
});

const large = () => {
  const lines = Array.from({ length: 2000 }, (_, index) => `line ${index}`);
  lines[10] = "old match";
  lines[20] = "old match";
  lines[1500] = "new target";
  lines[1600] = "new target";
  return lines;
};

for (const [label, press] of [
  ["next button", find => find.$("viewerFindNext").fire("click")],
  ["previous button", find => find.$("viewerFindPrevious").fire("click")],
  ["Enter", find => find.$("viewerFindInput").fire("keydown", { key: "Enter" })]
]) {
  test(`${label} during a pending large search uses the new query, not the previous results`, () => {
    const find = setup(large());
    find.type("old");
    find.flushTimers();
    assert.equal(find.current().line, 11);
    find.type("target");
    assert.equal(find.pendingTimers(), 1);
    press(find);
    assert.equal(find.current().line, 1501);
    assert.equal(find.$("viewerFindCount").textContent, "1/2");
    assert.equal(find.pendingTimers(), 0, "the pending search does not run a second time");
    assert.ok(find.paints.some(paint => paint.line === 11 && paint.active === null), "the old mark is cleared");
  });
}

test("a live refresh while typing keeps the pending search", () => {
  const find = setup(large());
  find.type("target");
  find.api.findInPreview(1, { scroll: false });
  assert.equal(find.pendingTimers(), 1);
  find.flushTimers();
  assert.equal(find.current().line, 1501);
});

test("moving through many matches on one line paints once per move", () => {
  const find = setup(["x ".repeat(500)]);
  find.type("x");
  find.paints.length = 0;
  for (let step = 0; step < 499; step++) find.$("viewerFindNext").fire("click");
  assert.equal(find.paints.length, 499);
  assert.equal(find.$("viewerFindCount").textContent, "500/500");
});
