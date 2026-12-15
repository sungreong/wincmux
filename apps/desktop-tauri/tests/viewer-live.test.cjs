const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = readFileSync(path.join(__dirname, "../renderer/viewer-live.js"), "utf8");

// Fake clock: only timers created by the scheduler, run manually.
function setup({ remote = false } = {}) {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  const listeners = new Map();
  const document = {
    hidden: false,
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); }
  };
  const window = {};
  const context = {
    window, document, console: { warn() {} },
    setTimeout(fn, ms) { const id = ++nextId; timers.set(id, { fn, at: now + ms, ms }); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  vm.runInNewContext(script, context);

  const disk = new Map(); // path -> stamp
  const calls = { probe: [], update: [] };
  const state = { snapshot: { key: "ws", dirs: [""], file: null }, probeError: null, updateError: null, probeGate: null };
  const live = window.wincmuxViewerLive({
    remote,
    snapshot: () => state.snapshot && { ...state.snapshot, dirs: [...state.snapshot.dirs] },
    probe: async (paths) => {
      calls.probe.push([...paths]);
      if (state.probeGate) await state.probeGate;
      if (state.probeError) throw state.probeError;
      return { stamps: paths.map((p) => (disk.has(p) ? disk.get(p) : null)) };
    },
    update: async ({ dirs, file, valid }) => {
      calls.update.push({ dirs: [...dirs], file, valid: valid() });
      if (state.updateError) throw state.updateError;
    }
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  // Run the single pending timer, then let the async tick settle.
  async function step() {
    assert.ok(timers.size <= 1, "never more than one timer");
    const [id, timer] = [...timers][0] || [];
    if (!timer) return null;
    timers.delete(id);
    now = timer.at;
    timer.fn();
    for (let i = 0; i < 5; i++) await flush();
    return timer.ms;
  }
  const pendingDelay = () => ([...timers.values()][0]?.ms ?? null);
  return { live, disk, calls, state, step, timers, document, listeners, pendingDelay, flush };
}

test("first registration updates once, unchanged probes do not update", async () => {
  const t = setup();
  t.disk.set("", "a1");
  t.disk.set("src/a.js", "f1");
  t.state.snapshot = { key: "ws", dirs: ["", "src"], file: "src/a.js" };
  t.live.start();
  t.live.start(); // ignored while running
  assert.equal(t.timers.size, 1);
  assert.equal(await t.step(), 0, "first probe runs right away");
  assert.deepEqual(t.calls.probe[0], ["src/a.js", "", "src"]);
  assert.deepEqual(t.calls.update, [{ dirs: ["", "src"], file: "src/a.js", valid: true }]);
  await t.step();
  await t.step();
  assert.equal(t.calls.update.length, 1, "no update without changes");
  assert.equal(t.calls.probe.length, 3);
});

test("only changed dirs and file are passed; deleted file keeps its path", async () => {
  const t = setup();
  t.disk.set("", "r1");
  t.disk.set("src", "s1");
  t.disk.set("a.txt", "f1");
  t.state.snapshot = { key: "ws", dirs: ["", "src"], file: "a.txt" };
  t.live.start();
  await t.step();
  t.disk.set("src", "s2");
  await t.step();
  assert.deepEqual(t.calls.update[1], { dirs: ["src"], file: null, valid: true });
  t.disk.delete("a.txt");
  await t.step();
  assert.deepEqual(t.calls.update[2], { dirs: [], file: "a.txt", valid: true });
  await t.step();
  assert.equal(t.calls.update.length, 3, "a deleted file is reported once");
});

test("idle backoff grows to the cap and resets after a change", async () => {
  const t = setup();
  t.disk.set("", "1");
  t.live.start();
  await t.step();
  assert.equal(t.pendingDelay(), 1500);
  const delays = [];
  for (let i = 0; i < 6; i++) { await t.step(); delays.push(t.pendingDelay()); }
  assert.ok(delays.every((ms, i) => ms >= 1500 && ms <= 5000 && (i === 0 || ms >= delays[i - 1])));
  assert.equal(delays.at(-1), 5000);
  t.disk.set("", "2");
  await t.step();
  assert.equal(t.pendingDelay(), 1500, "a change resets the interval");
});

test("remote timing is 3-10 seconds", async () => {
  const t = setup({ remote: true });
  t.live.start();
  await t.step();
  assert.equal(t.pendingDelay(), 3000);
  for (let i = 0; i < 8; i++) await t.step();
  assert.equal(t.pendingDelay(), 10000);
});

test("errors back off further and the same change is retried", async () => {
  const t = setup();
  t.disk.set("", "1");
  t.state.probeError = new Error("offline");
  t.live.start();
  await t.step();
  const first = t.pendingDelay();
  await t.step();
  const second = t.pendingDelay();
  assert.ok(first > 1500 && second > first && second <= 15000, `${first} ${second}`);
  assert.equal(t.calls.update.length, 0);
  t.state.probeError = null;
  t.state.updateError = new Error("render failed");
  await t.step();
  assert.equal(t.calls.update.length, 1);
  t.state.updateError = null;
  await t.step();
  assert.deepEqual(t.calls.update[1], { dirs: [""], file: null, valid: true }, "failed update is retried");
  await t.step();
  assert.equal(t.calls.update.length, 2);
});

test("null snapshot is inactive; key change re-registers paths", async () => {
  const t = setup();
  t.state.snapshot = null;
  t.live.start();
  await t.step();
  assert.equal(t.calls.probe.length, 0);
  assert.equal(t.timers.size, 1, "keeps checking for reactivation");
  t.state.snapshot = { key: "ws", dirs: [""], file: null };
  await t.step();
  await t.step();
  assert.equal(t.calls.update.length, 1);
  t.state.snapshot = { key: "ws|filter:md", dirs: [""], file: null };
  await t.step();
  assert.equal(t.calls.update.length, 2, "new workspace/filter key reports its paths again");
});

test("more than 64 paths: file first, folders rotate", async () => {
  const t = setup();
  const dirs = Array.from({ length: 100 }, (_, i) => `d${i}`);
  t.state.snapshot = { key: "ws", dirs, file: "x.md" };
  t.live.start();
  const seen = new Set();
  for (let i = 0; i < 3; i++) {
    await t.step();
    const paths = t.calls.probe.at(-1);
    assert.equal(paths.length, 64);
    assert.equal(paths[0], "x.md");
    paths.slice(1).forEach((p) => seen.add(p));
  }
  assert.equal(seen.size, 100, "every folder is eventually probed");
});

test("no overlapping probes, hidden pauses, visible resumes immediately, stop clears timer", async () => {
  const t = setup();
  let release;
  t.state.probeGate = new Promise((resolve) => { release = resolve; });
  t.live.start();
  await t.step();
  assert.equal(t.calls.probe.length, 1);
  assert.equal(t.timers.size, 0, "no timer while a probe is in flight");
  t.live.stop();
  t.live.start(); // restart while the old probe is still running
  assert.equal(t.timers.size, 0, "restart waits for the running probe");
  release();
  t.state.probeGate = null;
  for (let i = 0; i < 5; i++) await t.flush();
  assert.equal(t.calls.update.length, 0, "results from before stop() are dropped");
  assert.equal(t.timers.size, 1);
  t.document.hidden = true;
  t.listeners.get("visibilitychange")();
  assert.equal(t.timers.size, 0, "hidden document stops polling");
  t.document.hidden = false;
  t.listeners.get("visibilitychange")();
  assert.equal(t.pendingDelay(), 0, "visible again probes right away");
  await t.step();
  assert.equal(t.calls.probe.length, 2);
  t.live.stop();
  assert.equal(t.timers.size, 0);
  assert.equal(t.listeners.has("visibilitychange"), false);
});

test("valid() turns false when the selection moves on", async () => {
  const t = setup();
  const seen = [];
  const window = {};
  const context = { window, document: { hidden: false, addEventListener() {}, removeEventListener() {} }, console, setTimeout: (fn) => { Promise.resolve().then(fn); return 1; }, clearTimeout() {} };
  vm.runInNewContext(script, context);
  let snap = { key: "ws", dirs: [], file: "a.txt" };
  let live;
  live = window.wincmuxViewerLive({
    snapshot: () => snap,
    probe: async (paths) => ({ stamps: paths.map(() => "1") }),
    update: async ({ valid }) => { seen.push(valid()); snap = { key: "ws", dirs: [], file: "b.txt" }; seen.push(valid()); live.stop(); }
  });
  live.start();
  for (let i = 0; i < 10; i++) await t.flush();
  assert.deepEqual(seen, [true, false]);
});

test("update that bails out because valid() turned false does not commit stamps", async () => {
  const t = setup();
  t.disk.set("", "1");
  t.state.snapshot = { key: "ws", dirs: [""], file: null };
  let hideDuringUpdate = true;
  const window = {};
  const listeners = new Map();
  const document = { hidden: false, addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener() {} };
  const timers = [];
  vm.runInNewContext(script, { window, document, console: { warn() {} }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; } });
  const updates = [];
  const live = window.wincmuxViewerLive({
    snapshot: () => t.state.snapshot,
    probe: async (paths) => ({ stamps: paths.map((p) => t.disk.get(p) ?? null) }),
    update: async ({ dirs, valid }) => {
      if (hideDuringUpdate) { hideDuringUpdate = false; document.hidden = true; }
      if (!valid()) return; // hidden: the caller skips rendering
      updates.push([...dirs]);
    }
  });
  const run = async () => { const timer = timers.filter((x) => x.fn).pop(); const fn = timer.fn; timer.fn = null; fn(); for (let i = 0; i < 5; i++) await t.flush(); };
  live.start();
  await run();
  assert.deepEqual(updates, [], "update skipped while hidden");
  assert.equal(timers.filter((x) => x.fn).length, 0, "no polling while hidden");
  document.hidden = false;
  listeners.get("visibilitychange")();
  await run();
  assert.deepEqual(updates, [[""]], "the skipped change is reported after returning");
  live.stop();
});

test("stop then start resets state and reports shown paths again", async () => {
  const t = setup();
  t.disk.set("", "1");
  t.live.start();
  await t.step();
  await t.step();
  assert.equal(t.calls.update.length, 1);
  t.live.stop();
  t.live.start();
  assert.equal(t.pendingDelay(), 0);
  await t.step();
  assert.equal(t.calls.update.length, 2, "first registration after restart");
  assert.equal(t.pendingDelay(), 1500, "interval reset after restart");
});

test("snapshot() throwing in the timer callback is retried", async () => {
  const t = setup();
  t.disk.set("", "1");
  const window = {};
  const timers = [];
  vm.runInNewContext(script, { window, document: { hidden: false, addEventListener() {}, removeEventListener() {} }, console: { warn() {} }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; } });
  let broken = true;
  const updates = [];
  const live = window.wincmuxViewerLive({
    snapshot: () => { if (broken) throw new Error("tree not ready"); return { key: "ws", dirs: [""], file: null }; },
    probe: async (paths) => ({ stamps: paths.map(() => "1") }),
    update: async ({ dirs }) => { updates.push([...dirs]); }
  });
  const run = async () => { const timer = timers.filter((x) => x.fn).pop(); const fn = timer.fn; timer.fn = null; fn(); for (let i = 0; i < 5; i++) await t.flush(); return timer.ms; };
  live.start();
  await run();
  const pending = timers.filter((x) => x.fn);
  assert.equal(pending.length, 1, "rescheduled after snapshot() threw");
  assert.ok(pending[0].ms > 1500, "error backoff");
  broken = false;
  await run();
  assert.deepEqual(updates, [[""]]);
  live.stop();
});

test("valid() false after update means the same change is retried", async () => {
  const window = {};
  const timers = [];
  vm.runInNewContext(script, { window, document: { hidden: false, addEventListener() {}, removeEventListener() {} }, console: { warn() {} }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; } });
  let snap = { key: "ws", dirs: [], file: "a.txt" };
  const seen = [];
  let calls = 0;
  const live = window.wincmuxViewerLive({
    snapshot: () => snap,
    probe: async (paths) => ({ stamps: paths.map(() => "same") }),
    update: async ({ file, valid }) => {
      calls += 1;
      if (calls === 1) { snap = { key: "ws", dirs: [], file: "b.txt" }; return; } // user moved on mid-update
      seen.push([file, valid()]);
    }
  });
  const run = async () => { const timer = timers.filter((x) => x.fn).pop(); const fn = timer.fn; timer.fn = null; fn(); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  live.start();
  await run(); // a.txt update interrupted: stamp not recorded
  snap = { key: "ws", dirs: [], file: "a.txt" }; // back to a.txt, file unchanged on disk
  await run();
  assert.deepEqual(seen, [["a.txt", true]], "unchanged file is still reported because the first update did not complete");
  live.stop();
});

test("busy probe keeps stamps, does not update or warn, and retries next cycle", async () => {
  const window = {};
  const timers = [];
  const warnings = [];
  vm.runInNewContext(script, { window, document: { hidden: false, addEventListener() {}, removeEventListener() {} }, console: { warn: (...args) => warnings.push(args) }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; } });
  const disk = new Map([["", "1"], ["a.txt", "f1"]]);
  let busy = false;
  const probes = [];
  const updates = [];
  const live = window.wincmuxViewerLive({
    remote: true,
    snapshot: () => ({ key: "ws", dirs: [""], file: "a.txt" }),
    probe: async (paths) => { probes.push([...paths]); return busy ? { busy: true } : { stamps: paths.map((p) => disk.get(p) ?? null) }; },
    update: async ({ dirs, file }) => { updates.push({ dirs: [...dirs], file }); }
  });
  const run = async () => { const timer = timers.filter((x) => x.fn).pop(); const fn = timer.fn; timer.fn = null; fn(); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  const pending = () => timers.filter((x) => x.fn);
  live.start();
  await run();
  assert.equal(updates.length, 1, "first registration");
  const idleDelay = pending()[0].ms;
  busy = true;
  disk.set("a.txt", "f2");
  await run();
  assert.equal(updates.length, 1, "busy: no update");
  assert.equal(warnings.length, 0, "busy: no warning");
  assert.equal(pending().length, 1, "busy: next cycle scheduled");
  assert.ok(pending()[0].ms <= 10000 && pending()[0].ms >= idleDelay && pending()[0].ms < 6000, "busy is not an error backoff");
  busy = false;
  await run();
  assert.deepEqual(updates[1], { dirs: [], file: "a.txt" }, "only the change made while busy is reported");
  await run();
  assert.equal(updates.length, 2, "stamps were kept: unchanged folder is not re-reported");
  assert.equal(probes.length, 4);
  live.stop();
});

function manual(options) {
  const window = {};
  const timers = [];
  vm.runInNewContext(script, { window, document: { hidden: false, addEventListener() {}, removeEventListener() {} }, console: { warn() {} }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; } });
  const live = window.wincmuxViewerLive(options);
  const run = async () => { const timer = timers.filter((x) => x.fn).pop(); const fn = timer.fn; timer.fn = null; fn(); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  return { live, run };
}

test("update receives missing paths of this batch; changes are passed unchanged", async () => {
  const disk = new Map([["", "r1"], ["src", "s1"], ["gone", "g1"], ["a.txt", "f1"]]);
  const updates = [];
  const { live, run } = manual({
    snapshot: () => ({ key: "ws", dirs: ["", "src", "gone"], file: "a.txt" }),
    probe: async (paths) => ({ stamps: paths.map((p) => disk.get(p) ?? null) }),
    update: async ({ dirs, file, missing }) => { updates.push({ dirs: [...dirs], file, missing: [...missing].sort() }); }
  });
  live.start();
  await run();
  assert.deepEqual(updates[0], { dirs: ["", "src", "gone"], file: "a.txt", missing: [] });
  disk.delete("a.txt");
  disk.delete("gone");
  disk.set("src", "s2");
  await run();
  assert.deepEqual(updates[1], { dirs: ["src", "gone"], file: "a.txt", missing: ["a.txt", "gone"] });
  await run();
  assert.equal(updates.length, 2, "missing paths are reported once");
  live.stop();
});

test("a deleted file whose read fails does not stop folder refreshes", async () => {
  const disk = new Map([["", "r1"], ["a.txt", "f1"]]);
  const updates = [];
  const { live, run } = manual({
    snapshot: () => ({ key: "ws", dirs: [""], file: "a.txt" }),
    probe: async (paths) => ({ stamps: paths.map((p) => disk.get(p) ?? null) }),
    update: async ({ dirs, file }) => {
      updates.push({ dirs: [...dirs], file });
      if (file !== null && !disk.has(file)) throw new Error("read failed: file deleted");
    }
  });
  live.start();
  await run();
  disk.delete("a.txt");
  disk.set("", "r2"); // the folder changed too
  await run();
  assert.deepEqual(updates[1], { dirs: [""], file: "a.txt" }, "first report carries both");
  await run();
  assert.deepEqual(updates[2], { dirs: [""], file: null }, "retry refreshes the folder without the deleted file");
  disk.set("", "r3");
  await run();
  assert.deepEqual(updates[3], { dirs: [""], file: null }, "later folder changes keep flowing");
  live.stop();
});

test("remote batches stay within 16 KiB of UTF-8 and continue in the next round", async () => {
  // 3000-byte ASCII folders, 3000-byte Korean folders (3 bytes each) and a 4000-byte emoji folder.
  const dirs = [
    ...Array.from({ length: 6 }, (_, i) => `a${i}/` + "x".repeat(2997)),
    ...Array.from({ length: 3 }, (_, i) => `k${i}/` + "가".repeat(999)),
    "e/" + "😀".repeat(999)
  ];
  const file = "f/" + "y".repeat(998);
  const probes = [];
  const updated = new Set();
  const { live, run } = manual({
    remote: true,
    snapshot: () => ({ key: "ws", dirs, file }),
    probe: async (paths) => { probes.push([...paths]); return { stamps: paths.map(() => "1") }; },
    update: async ({ dirs: changed, file: changedFile }) => { changed.forEach((d) => updated.add(d)); if (changedFile) updated.add(changedFile); }
  });
  live.start();
  for (let i = 0; i < 4; i++) await run();
  for (const paths of probes) {
    const bytes = paths.reduce((sum, p) => sum + Buffer.byteLength(p, "utf8"), 0);
    assert.ok(bytes <= 16 * 1024, `batch of ${bytes} bytes`);
    assert.equal(paths[0], file, "file always first");
  }
  assert.ok(probes[0].length < dirs.length + 1, "the first batch is split");
  assert.equal(updated.size, dirs.length + 1, "every folder is probed within a few rounds");
  live.stop();
});

test("remote skips paths over 4096 bytes or with control characters without stalling", async () => {
  const good = ["", "src", "한글 폴더"];
  const bad = ["bad\nline", "tab\there", "del\u007f", "long/" + "z".repeat(4092), "emoji/" + "😀".repeat(1023)];
  assert.ok(Buffer.byteLength(bad[3]) > 4096 && Buffer.byteLength(bad[4]) > 4096);
  const atLimit = "edge/" + "w".repeat(4091);
  assert.equal(Buffer.byteLength(atLimit), 4096);
  let file = "bad\u0000name.txt";
  const disk = new Map([...good, atLimit].map((p) => [p, "1"]));
  const probes = [];
  const updates = [];
  const { live, run } = manual({
    remote: true,
    snapshot: () => ({ key: "ws", dirs: [...good, ...bad, atLimit], file }),
    probe: async (paths) => {
      probes.push([...paths]);
      if (paths.some((p) => /[\u0000-\u001f\u007f]/.test(p) || Buffer.byteLength(p) > 4096)) throw new Error("rejected by probe_paths");
      return { stamps: paths.map((p) => disk.get(p) ?? null) };
    },
    update: async ({ dirs, file: changedFile }) => { updates.push({ dirs: [...dirs], file: changedFile }); }
  });
  live.start();
  await run();
  assert.deepEqual(probes[0], [...good, atLimit], "invalid file and folders are not sent");
  assert.deepEqual(updates[0], { dirs: [...good, atLimit], file: null });
  disk.set("src", "2");
  await run();
  assert.deepEqual(updates[1], { dirs: ["src"], file: null }, "valid folders keep refreshing");
  file = "ok.txt";
  disk.set("ok.txt", "1");
  await run();
  assert.deepEqual(updates[2], { dirs: [], file: "ok.txt" });
  live.stop();
});

test("local mode keeps paths unfiltered and has no byte budget", async () => {
  const dirs = ["a\tb", "long/" + "z".repeat(5000), ...Array.from({ length: 10 }, (_, i) => `d${i}/` + "x".repeat(3000))];
  const probes = [];
  const { live, run } = manual({
    snapshot: () => ({ key: "ws", dirs, file: null }),
    probe: async (paths) => { probes.push([...paths]); return { stamps: paths.map(() => "1") }; },
    update: async () => {}
  });
  live.start();
  await run();
  assert.deepEqual(probes[0], dirs);
  live.stop();
});
