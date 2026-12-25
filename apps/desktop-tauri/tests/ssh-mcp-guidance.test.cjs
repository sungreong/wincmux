"use strict";
// Loads the real MCP launch code from ssh-workspace.js. No window, PTY or connection is started.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "../renderer", file), "utf8").replace(/\r\n/g, "\n");
const source = read("ssh-workspace.js");
function between(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}
const launchCode = between("  function sshMcpAgentReady(", "  for (const [id, launch] of Object.entries(launchButtons))");
// Everything openTerminal does before it creates a pane.
const openCode = between("  async function openTerminal(", "    const containerName = dockerItems.find(") + "    started.push({ launch, placement }); return {};\n  }\n";
const script = new vm.Script(`${launchCode}\n${openCode}
  this.block = sshMcpStartBlock;
  this.set = values => { for (const [key, value] of Object.entries(values)) eval(key + " = value"); };`);

const catalogScope = { window: {} };
vm.runInNewContext(read("i18n.catalog.js"), catalogScope);
const catalog = catalogScope.window.wincmuxTranslations;

function setup(options = {}) {
  const nodes = {};
  const el = id => nodes[id] ??= { id };
  Object.assign(el("sshMcpDialog"), { open: false, showModal() { this.open = true; }, close() { this.open = false; } });
  el("sshMcpAgent").options = [{ value: "claude" }, { value: "codex" }];
  const group = { name: "Default" };
  const project = { path: "/srv/app", container: options.container ?? null };
  const environment = { key: "one", project, groups: [group], activeGroup: group };
  const pane = { id: "terminal-1", environment, group, ended: false };
  const context = {
    el, group, environment, pane, started: [], toasts: [], hooks: [], onHook: null,
    busy: false, connected: true, target: project, activeEnvironment: environment, localDocker: false,
    environments: new Map([["one", environment]]), panes: new Set([pane]),
    providers: new Map(["claude", "codex"].map(id => [id, { launcher: true, hookPath: "hooks.json" }])),
    accounts: { selection: () => ({}) }, accountContext: () => ({}), restorePane() {},
    environmentLocation: item => item.path,
    async promptRemoteHook(launch, env, from) { context.hooks.push(from?.id); return await context.onHook?.() ?? "fallback"; },
    async guarded(work) { if (context.busy) return; context.busy = true; try { return await work(); } finally { context.busy = false; } },
    window: { wincmuxToast: { show: (text, severity) => context.toasts.push([text, severity]) } }
  };
  vm.createContext(context);
  script.runInContext(context);
  context.start = () => el("sshMcpStart").onclick();
  context.allow = async () => { el("sshMcpAllow").onclick(); await new Promise(resolve => setImmediate(resolve)); };
  return context;
}
function assertBlocked(context, pattern) {
  assert.equal(context.started.length, 0, "nothing starts");
  assert.equal(context.toasts.length, 1, "exactly one visible notice");
  const [text, severity] = context.toasts[0];
  assert.match(text, pattern);
  assert.equal(severity, "warning");
  assert.ok(catalog[text], "Korean text: " + text);
  assert.match(text, /\. |Try again/, "says what to do next");
}

test("every blocked start explains the cause and next step instead of doing nothing", () => {
  const end = extra => c => Object.assign(c.pane, { ended: true }, extra);
  const cases = [
    ["busy", c => { c.busy = true; }, /in progress/],
    ["disconnected", c => { c.connected = false; }, /needs a connection/],
    ["no folder", c => { c.activeEnvironment = null; }, /needs an open folder/],
    ["no target", c => { c.target = null; }, /needs an open folder/],
    ["no terminal", c => c.panes.clear(), /needs a running terminal/],
    ["exited terminal", end({}), /needs a running terminal/],
    ["terminal starting", c => { c.pane.id = undefined; }, /still starting/],
    ["SSH lost", end({ disconnected: true }), /connection was lost.*disconnect and reconnect/],
    ["Docker lost", c => { c.localDocker = true; end({ disconnected: true })(c); }, /connection was lost.*container is running/],
    ["container stopped", end({ disconnected: true, stopped: true }), /container has stopped/]
  ];
  for (const [name, change, pattern] of cases) {
    const context = setup();
    change(context);
    context.start();
    assert.equal(context.el("sshMcpDialog").open, false, name);
    assertBlocked(context, pattern);
  }
});

test("a terminal in another folder is never used as the source", () => {
  const context = setup();
  context.pane.environment = { key: "two" };
  context.start();
  assertBlocked(context, /needs a running terminal/);
});

test("unavailable agents are reported", () => {
  const context = setup();
  for (const provider of context.providers.values()) provider.uiEnabled = false;
  context.start();
  assert.equal(context.el("sshMcpDialog").open, false);
  assert.match(context.toasts[0][0], /Claude Code or Codex/);
  assert.ok(catalog[context.toasts[0][0]]);
});

test("an unchanged approval starts once with the approved terminal and minimum grant", async () => {
  const context = setup();
  context.start();
  assert.equal(context.el("sshMcpDialog").open, true);
  assert.equal(context.el("sshMcpShell").checked, false);
  await context.allow();
  assert.deepEqual(context.toasts, []);
  assert.deepEqual(context.hooks, ["terminal-1"], "hook setup is bound to the approved terminal");
  assert.equal(context.started.length, 1);
  const { launch, placement } = context.started[0];
  assert.equal(launch, "claude");
  assert.equal(placement.terminal, "terminal-1");
  assert.equal(placement.environment, context.environment);
  assert.equal(placement.group, context.group);
  assert.equal(placement.sshMcp, true);
  assert.equal(placement.allowShell, false);
});

const changes = [
  ["connection", c => { c.connected = false; }, /connection, folder or group changed/],
  ["reconnected folder", c => { c.activeEnvironment = { ...c.environment }; c.environments.set("one", c.activeEnvironment); }, /connection, folder or group changed/],
  ["closed folder", c => c.environments.delete("one"), /connection, folder or group changed/],
  ["path", c => { c.environment.project = { ...c.environment.project, path: "/other" }; }, /connection, folder or group changed/],
  ["container", c => { c.environment.project = { ...c.environment.project, container: "b" }; }, /connection, folder or group changed/],
  ["group", c => { c.environment.activeGroup = { name: "Other" }; }, /connection, folder or group changed/],
  ["deleted group", c => { c.environment.groups.length = 0; }, /connection, folder or group changed/],
  ["ended terminal", c => { c.pane.ended = true; }, /source terminal closed/],
  ["removed terminal", c => c.panes.clear(), /source terminal closed/],
  // A second live terminal must not silently inherit the approval.
  ["replaced terminal", c => { c.panes.clear(); c.panes.add({ ...c.pane, id: "terminal-2" }); }, /source terminal closed/],
  ["reused terminal", c => { c.pane.id = "terminal-2"; }, /source terminal closed/]
];
for (const [name, change, pattern] of changes) {
  test(`${name} change during approval blocks the launch`, async () => {
    const context = setup();
    context.start();
    change(context);
    await context.allow();
    assert.equal(context.el("sshMcpDialog").open, false);
    assert.deepEqual(context.hooks, []);
    assertBlocked(context, pattern);
  });
  test(`${name} change during hook setup blocks the launch`, async () => {
    const context = setup();
    context.onHook = () => change(context);
    context.start();
    await context.allow();
    assert.equal(context.hooks.length, 1);
    assertBlocked(context, pattern);
  });
}

test("another operation or a disabled agent at approval time blocks the launch", async () => {
  const context = setup();
  context.start();
  context.busy = true;
  await context.allow();
  assertBlocked(context, /in progress/);
  const disabled = setup();
  disabled.start();
  for (const provider of disabled.providers.values()) provider.uiEnabled = false;
  await disabled.allow();
  assert.equal(disabled.started.length, 0);
  assert.match(disabled.toasts[0][0], /Claude Code or Codex/);
  const selected = setup();
  selected.start();
  selected.providers.get("claude").uiEnabled = false;
  await selected.allow();
  assertBlocked(selected, /selected agent is no longer available/);
});

test("a stale approval cannot be replayed without its bound target", async () => {
  const context = setup();
  await vm.runInContext(`openTerminal("claude", null, null, null, null, false, {}, null,
    { environment, group, terminal: "terminal-1", sshMcp: true })`, context);
  assertBlocked(context, /connection, folder or group changed/);
});

test("repeated approval clicks start one session and one approval cannot be reused", async () => {
  const context = setup();
  context.start();
  const click = context.el("sshMcpAllow").onclick;
  click();
  click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.started.length, 1);
  click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.started.length, 1, "a finished approval stays spent");
  assert.deepEqual(context.toasts, []);
  const cancelled = setup();
  cancelled.start();
  cancelled.el("sshMcpCancel").onclick();
  await cancelled.allow();
  assert.equal(cancelled.started.length, 0, "a cancelled approval cannot start");
});
