const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = readFileSync(path.join(__dirname, "../renderer/workspace-viewer-panel.js"), "utf8");
const load = () => {
  const window = {};
  vm.runInNewContext(readFileSync(path.join(__dirname, "../renderer/terminal-links.js"), "utf8"), { window });
  vm.runInNewContext(script, { window });
  return window.wincmuxViewerPanel;
};
// vm arrays come from another realm; compare as plain JSON.
const plain = value => JSON.parse(JSON.stringify(value));

test("terminal search uses only the last name and never searches for a root or parent", () => {
  const { fallbackFileName } = load();
  assert.equal(fallbackFileName("C:\\repo\\old\\결과 보고서.html"), "결과 보고서.html");
  assert.equal(fallbackFileName("/repo/runs/reports/final/summary.html"), "summary.html");
  assert.equal(fallbackFileName("src/.env"), ".env");
  assert.equal(fallbackFileName("src/reports/"), "reports");
  assert.equal(fallbackFileName("src/summary.html입니다"), "summary.html");
  assert.equal(fallbackFileName("src/결과.jsonlSee"), "결과.jsonl");
  assert.equal(fallbackFileName("src/보고서.final.xlsx를"), "보고서.final.xlsx");
  for (const file of ["app.jsx", "data.jsonc", "archive.tar.gz", "index.html", "a.d.ts", "결과파일.py"])
    assert.equal(fallbackFileName(file), file);
  for (const path of ["", "/", "C:\\", "src/..", "./"]) assert.equal(fallbackFileName(path), "");
});

test("planReveal opens ancestors from the visible root and keeps saved/focus roots", () => {
  const { planReveal } = load();
  const flat = planReveal("src/app/main.rs", false, [], "docs");
  assert.equal(flat.focusRoot, "");
  assert.equal(flat.root, "");
  assert.deepEqual(plain(flat.open), ["src/app", "src"]);
  assert.deepEqual(plain(flat.steps), [["src/app", "src/app/main.rs"], ["src", "src/app"], ["", "src"]]);

  const focused = planReveal("src/app/main.rs", false, [], "src");
  assert.equal(focused.focusRoot, "src");
  assert.deepEqual(plain(focused.open), ["src/app"]);

  const saved = planReveal("src/app/lib", true, ["src", "src/app", "srcx"], "");
  assert.equal(saved.savedRoot, "src/app");
  assert.deepEqual(plain(saved.open), ["src/app/lib"]);
  assert.deepEqual(plain(saved.steps), [["src/app", "src/app/lib"]]);

  assert.equal(planReveal("Src/a.txt", false, ["src"], "").savedRoot, undefined, "case-sensitive prefix match");
  assert.deepEqual(plain(planReveal("", true, [], "").steps), []);
});

test("revealGate keeps only the newest click and respects intent changes", () => {
  const { revealGate } = load();
  const begin = revealGate();
  const state = { open: false, pick: null };
  const intent = () => ({ ...state });
  const first = begin(intent);
  const second = begin(intent);
  assert.equal(first.current(), false, "newer click wins");
  assert.equal(second.current(), true);

  state.open = true; // the reveal opens the viewer itself
  assert.equal(second.current(), false);
  second.rebase();
  assert.equal(second.current(), true, "own changes accepted after rebase");

  state.pick = "files:other.txt"; // user picked another item
  assert.equal(second.current(), false);
});

test("renderReveal retries list refreshes instead of dropping the click", async () => {
  const { revealGate, renderReveal } = load();
  const ticket = revealGate()(() => ({}));
  const row = { id: "row" };
  let calls = 0;
  const result = await renderReveal(ticket, async first => {
    calls++;
    assert.equal(first, calls === 1);
    return calls < 3 ? { stale: true, row: null } : { stale: false, row };
  }, "not shown");
  assert.equal(result, row);
  assert.equal(calls, 3);
});

test("renderReveal reports a missing row and stays silent when superseded", async () => {
  const { revealGate, renderReveal } = load();
  const begin = revealGate();
  const ticket = begin(() => ({}));
  await assert.rejects(renderReveal(ticket, async () => ({ stale: false, row: null }), "not shown"), /not shown/);
  await assert.rejects(renderReveal(ticket, async () => ({ stale: true, row: null }), "still stale"), /still stale/);

  const older = begin(() => ({}));
  const pending = renderReveal(older, async () => {
    begin(() => ({})); // a newer click arrives while this one renders
    return { stale: false, row: { id: "old" } };
  }, "not shown");
  assert.equal(await pending, null);
});
