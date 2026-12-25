"use strict";
// Loads the real renderer declarations with a minimal DOM. No app window, PTY or network is used.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {setImmediate: settle} = require("node:timers/promises");

const renderer = file => fs.readFileSync(path.join(__dirname, "../renderer", file), "utf8");
function declaration(file, name) {
  const lines = renderer(file).split(/\r?\n/);
  const start = lines.findIndex(line => line.trimStart().startsWith("function " + name + "("));
  assert.ok(start >= 0, name);
  const end = lines.indexOf(lines[start].match(/^\s*/)[0] + "}", start + 1);
  return lines.slice(start, end + 1).join("\n");
}

function element(tag) {
  return {
    tag, children: [], style: {setProperty() {}},
    get textContent() { return this.text ?? this.children.map(child => child.textContent).join(" "); },
    set textContent(value) { this.text = value === "" ? undefined : String(value); },
    append(...items) { this.children.push(...items); },
    before() {}, setAttribute() {}, remove() {}, focus() {},
    showModal() { this.open = true; }, close() { this.open = false; this.onclose?.(); }
  };
}

async function choose(draft, raw, limit) {
  const document = {body: element("body"), createElement: element};
  const editor = {value: draft, isConnected: true, dispatchEvent() {}, setSelectionRange() {}, focus() {}};
  let sent = 0;
  const context = vm.createContext({
    document, Event, Blob, tr: text => text,
    window: {wincmuxInput: {mode: "dock", sync() {}, open() {}, send() { sent += 1; }}}
  });
  vm.runInContext(declaration("terminal-copy.js", "chooseTarget"), context);
  context.chooseTarget({
    fields: [["File", "a.js"]], limit, tooLong: "too long", preview: true,
    targets: async () => [{name: "Reviewer", group: "g", tool: "Codex", provider: "codex"}],
    select: async () => ({editor})
  }, raw, () => {});
  await settle();
  const dialog = document.body.children[0];
  const find = node => node.className === "transfer-targets" ? node : node.children?.map(find).find(Boolean);
  await find(dialog).children[0].onclick();
  return {editor, dialog, sent: () => sent};
}

test("appends to the existing draft without sending", async () => {
  const {editor, dialog, sent} = await choose("작성 중", "diff 내용", 1000);
  assert.equal(editor.value, "작성 중\n\nFile: a.js\n\ndiff 내용");
  assert.equal(dialog.open, false);
  assert.equal(sent(), 0);
});

test("over the byte limit keeps the draft and adds nothing", async () => {
  const {editor, dialog} = await choose("작성 중", "가".repeat(100), 200);
  assert.equal(editor.value, "작성 중");
  assert.equal(dialog.open, true);
  assert.ok(dialog.textContent.includes("too long"));
});

test("review request carries only the shown file diff, whole", async () => {
  let request;
  const context = vm.createContext({
    Blob, DRAFT_LIMIT: 128 * 1024, t: key => key, scope: "all",
    target: () => ({workspaceId: "w"}),
    result: {session_id: "self"},
    localSelectionSource: id => ({fields: [["Workspace", id]], targets: async () => [{version:"self"},{version:"other"}]}),
    host: {showError: message => { request = {error: message}; }},
    window: {wincmuxTerminalCopy: {chooseTarget: (source, raw) => { request = {source, raw}; }}}
  });
  vm.runInContext(declaration("task-changes.js", "requestReview"), context);

  const diff = "--- a/a.md\n+++ b/a.md\n+```js\n";
  context.requestReview("a.md", diff, () => true);
  assert.deepEqual(await request.source.targets(), [{version:"other"}]);
  assert.ok(request.raw.includes("````diff\n" + diff + "````"));
  assert.equal(JSON.stringify(request.source.fields),
    JSON.stringify([["Workspace", "w"], ["File", "a.md"], ["Comparison", "All changes"]]));

  context.requestReview("big", "+" + "x".repeat(128 * 1024), () => true);
  assert.ok(request.error && !request.source);

  request = undefined;
  context.requestReview("a.md", diff, () => false);
  assert.equal(request, undefined);
});
