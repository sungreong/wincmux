const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve("../renderer/window-caption.js"), "utf8"), { window });
const { format } = window.wincmuxCaption;

test("window type and number distinguish identical long terminal names", () => {
  const name = "배포 확인".repeat(50);
  const base = { name, role: "focus", serial: 3, kind: "ssh", provider: "codex" };
  assert.equal(format(base), `터미널 창 #3 · SSH · ${name} · Codex`);
  assert.ok(format({ ...base, serial: 4 }).startsWith("터미널 창 #4 · "));
  assert.ok(format({ ...base, role: "desk" }).startsWith("워크스페이스 창 #3 · "));
  assert.ok(format(base, true).startsWith("Terminal window #3 · SSH · "));
  assert.ok(format({ ...base, role: "desk" }, true).startsWith("Workspace window #3 · "));
});

test("floating input identifies the pinned destination without exposing the draft", () => {
  const target = { role: "float", serial: 2, pinned: true, kind: "docker", name: "Cursor 리뷰",
    provider: "cursor-agent", workspace: "WinCMux", draft: "private", command: "secret" };
  assert.equal(format(target), "플로팅 입력창 #2 (고정) · Docker · Cursor 리뷰");
  assert.equal(format(target, true), "Floating input #2 (pinned) · Docker · Cursor 리뷰");
  assert.equal(format({ ...target, pinned: false, serial: undefined }), "플로팅 입력창 · Docker · Cursor 리뷰");
});
