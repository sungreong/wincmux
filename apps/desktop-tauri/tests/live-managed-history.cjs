// Managed AI request tracking through the isolated MCP stdio server.
// Default: dry run against a stub core pipe (no app, no agent). Real run: pass --live.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { randomUUID, randomBytes } = require("node:crypto");

const LIVE = process.argv.includes("--live");
const provider = process.argv.find(a => a.startsWith("--provider="))?.slice(11) ?? "cursor-agent";
assert.ok(["cursor-agent","claude","codex"].includes(provider));
const cursor = provider === "cursor-agent";
const checkChanges = process.argv.includes("--changes");
const disposable = cursor || checkChanges;
const coldSandbox = checkChanges && provider === "codex";
const fixtureTool = coldSandbox && process.argv.includes("--fixture-tool");
const LIMIT_MS = coldSandbox ? 600000 : 300000;
const STEP_MS = checkChanges ? 120000 : 50000;
const SERVER = path.resolve(__dirname, "../../../bridge/mcp/server.cjs");
const DEFAULT_PIPES = ["\\\\.\\pipe\\wincmux-tauri-rpc", "\\\\.\\pipe\\wincmux-tauri-rpc-dev"];
const DELIVERY = ["queued", "submitted", "failed", "cancelled", "unknown"];
const STATES = ["accepted", "running", "blocked", "ended", "error", "unknown"];
const testExe = process.env.WINCMUX_ACTIVITY_TEST_EXE;
const testCore = process.env.WINCMUX_TEST_CORE_EXE;
let stage = "start";
let app;

function isolatedPipe(kind) {
  const pipe = "\\\\.\\pipe\\wincmux-managed-" + kind + "-" + randomUUID();
  assertIsolatedPipe(pipe);
  return pipe;
}
function assertIsolatedPipe(pipe) {
  const base = String(pipe).toLowerCase();
  assert.ok(base.startsWith("\\\\.\\pipe\\wincmux-managed-"), "pipe must be test-owned: " + pipe);
  for (const known of DEFAULT_PIPES) assert.ok(!base.startsWith(known), "default pipe is forbidden: " + pipe);
}
// Inherited WinCMux variables (e.g. when run inside a WinCMux pane) would reach the installed app.
function cleanEnv(extra) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^WINCMUX_/i.test(key)));
  return { ...env, ...extra };
}

const strip = text => String(text ?? "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\s+/g, "");
function nonce(label) {
  const a = label + randomBytes(3).toString("hex").toUpperCase();
  const b = "Z" + randomBytes(3).toString("hex").toUpperCase();
  const prompt = `Reply with only ${a} and ${b} joined by one hyphen. No other text and no tools.`;
  return { prompt, expected: a + "-" + b };
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw Error("Timed out: " + label);
    await sleep(500);
  }
}

function startMcp(pipe) {
  assertIsolatedPipe(pipe);
  const child = spawn(process.execPath, [SERVER], {
    cwd: path.dirname(SERVER), windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    env: cleanEnv({ WINCMUX_TAURI_PIPE: pipe })
  });
  let buffer = "", stderr = "", seq = 0;
  const pending = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.id == null) continue;
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-2000); });
  const request = (method, params = {}, timeout = 30000) => new Promise((resolve, reject) => {
    if (child.exitCode !== null) return reject(Error("MCP server exited: " + stderr));
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(Error("MCP timed out: " + method)); }, timeout);
    pending.set(id, message => {
      clearTimeout(timer);
      message.error ? reject(Error(message.error.message)) : resolve(message.result);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const mode = async (args, timeout) => {
    const result = await request("tools/call", { name: "wincmux_mode", arguments: args }, timeout);
    if (result.isError) throw Error(result.content?.[0]?.text || "MCP tool error");
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  return { child, request, mode, close() { child.stdin.end(); child.kill(); } };
}

// groups -> tools -> describe for every tool the test runs. Disabled tools are never bypassed.
async function discover(mcp) {
  const directory = await mcp.mode({ mode: "groups" });
  const catalog = new Map();
  for (const group of directory.groups) {
    if (!group.enabled || !group.available) continue;
    for (const row of (await mcp.mode({ mode: "tools", group: group.group })).tools) {
      catalog.set(row.name, { ...row, group: group.group });
    }
  }
  return { version: directory.version, catalog };
}
async function describe(mcp, catalog, name) {
  const row = catalog.get(name);
  assert.ok(row?.enabled, "MCP tool unavailable or disabled: " + name);
  const doc = await mcp.mode({ mode: "describe", group: row.group, tool: name });
  assert.equal(doc.enabled, true, name + " enabled in describe");
  return { name, group: row.group, read_only: row.read_only, schema: doc.inputSchema };
}
const findTaskStatus = catalog => [...catalog.values()].find(row => /task_status/.test(row.name)) ?? null;
const run = (mcp, tool, args, timeout) => mcp.mode({ mode: "run", group: tool.group, tool: tool.name, arguments: args }, timeout);
const supports = (tool, field) => Object.hasOwn(tool.schema?.properties ?? {}, field);

// Diagnostics carry flags, ids, states and counts only. Prompt text, excerpts and hook payloads never leave.
function readiness(item) {
  if (!item) return null;
  return { provider: item.agent_process_provider ?? null, attached: item.agent_process_attached ?? null,
    hookActive: item.hook?.active ?? null, hookProvider: item.hook?.provider ?? null,
    promptVisible: item.terminal_prompt_visible ?? null, ready: item.terminal_ready ?? null,
    promptEmpty: item.terminal_prompt_empty ?? null, status: item.status ?? null,
    lastEvent: item.hook?.last_event ?? null, followupReady: item.followup_ready ?? null };
}
// The MCP paste path compares the Cursor hook binding before and after a 150 ms gap, so the hook must be bound first.
const cursorComposer = item => item?.hook?.active === true && item.hook.provider === "cursor-agent"
  && item.followup_ready === true && item.terminal_prompt_visible === true && item.terminal_prompt_empty === true;
const cursorStopped = item => cursorComposer(item) && item.hook.last_event === "Stop";
function submitHooks(file) {
  try {
    const hooks = JSON.parse(fs.readFileSync(file, "utf8")).hooks ?? {};
    return { file: true, events: Object.keys(hooks), beforeSubmitPrompt: (hooks.beforeSubmitPrompt?.length ?? 0) > 0 };
  } catch (error) { return { file: fs.existsSync(file), error: error.code ?? "unreadable" }; }
}
function queueRows(items) {
  return (items ?? []).map(item => ({ id: item.id, status: item.status ?? null, delivery_mode: item.delivery_mode ?? null }));
}
function log(event, data) {
  console.error("LIVE " + JSON.stringify({ event, stage, ...data }));
}

// Never persist terminal text, paths or prompts in a diagnostic.
function editDiagnostic(content, expected, screen) {
  const flags = {
    sandboxError: /sandbox.{0,40}(?:failed|error|denied)|read ACL run had errors|SetSecurityInfo failed/i,
    permissionPrompt: /allow this|approve this|requesting permission/i,
    waiting: /working \(|setting up|reconnecting/i,
  };
  return {
    file: content === null ? "missing" : content === expected ? "matched" :
      content === "baseline" ? "unchanged" : "different",
    hints: Object.keys(flags).filter(k=>flags[k].test(screen))
  };
}

function checkStatusShape(status, workspaceId, taskId) {
  assert.equal(status.workspace_id, workspaceId);
  assert.equal(status.task_id, taskId);
  assert.ok(status.entry_id === null || Number.isSafeInteger(status.entry_id), "entry_id number|null");
  assert.equal(typeof status.session_id, "string");
  assert.ok(DELIVERY.includes(status.delivery), "delivery: " + status.delivery);
  assert.ok(STATES.includes(status.state), "state: " + status.state);
  assert.ok(status.updated_at === null || Number.isSafeInteger(status.updated_at), "updated_at ms|null");
}

async function dryRun() {
  stage = "dry: isolation guard";
  for (const bad of DEFAULT_PIPES) assert.throws(() => assertIsolatedPipe(bad));
  assert.ok(!Object.keys(cleanEnv({})).some(key => /^WINCMUX_/i.test(key)), "WINCMUX_* removed from child env");
  stage = "dry: nonce";
  const first = nonce("MG"), second = nonce("MQ");
  for (const n of [first, second]) assert.ok(!n.prompt.includes(n.expected), "answer must not be echoed by the prompt");
  assert.notEqual(first.expected, second.expected);
  assert.ok(strip("\x1b[1mMGA\r\n-B\x1b[0m").includes("MGA-B"));

  stage = "dry: diagnostics redact";
  const secret = first.prompt;
  const failed = editDiagnostic("baseline",first.expected,secret+" sandbox setup failed");
  assert.deepEqual(failed,{file:"unchanged",hints:["sandboxError"]});
  assert.equal(editDiagnostic(null,first.expected,"").file,"missing");
  assert.equal(editDiagnostic(first.expected,first.expected,"").file,"matched");
  assert.equal(editDiagnostic("wrong",first.expected,"").file,"different");
  const ready = readiness({ agent_process_provider: "cursor-agent", agent_process_attached: true, terminal_prompt_visible: true,
    terminal_ready: true, terminal_prompt_empty: false, hook: { active: true, provider: "cursor-agent", agent_id: secret, prompt: secret } });
  assert.equal(ready.ready, true);
  assert.equal(readiness(undefined), null);
  const row = { hook: { active: true, provider: "cursor-agent", last_event: "SessionStart" }, followup_ready: true,
    terminal_prompt_visible: true, terminal_prompt_empty: true };
  assert.equal(readiness(row).lastEvent, "SessionStart");
  assert.equal(readiness(row).followupReady, true);
  assert.ok(cursorComposer(row) && !cursorStopped(row));
  assert.ok(cursorStopped({ ...row, hook: { ...row.hook, last_event: "Stop" } }));
  for (const bad of [{ hook: { active: false, provider: "cursor-agent" } }, { hook: { ...row.hook, provider: "codex" } },
    { followup_ready: false }, { followup_ready: "true" }, { terminal_prompt_visible: false }, { terminal_prompt_empty: false }]) {
    assert.equal(cursorComposer({ ...row, ...bad }), false, JSON.stringify(bad));
  }
  assert.equal(cursorComposer(undefined), false);
  const rows = queueRows([{ id: "f1", status: "pending", delivery_mode: "when_ready", prompt: secret }]);
  assert.deepEqual(rows, [{ id: "f1", status: "pending", delivery_mode: "when_ready" }]);
  const hookDir = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-managed-dry-"));
  try {
    const hookPath = path.join(hookDir, "hooks.json");
    assert.deepEqual(submitHooks(hookPath), { file: false, error: "ENOENT" });
    fs.writeFileSync(hookPath, JSON.stringify({ hooks: { beforeSubmitPrompt: [{ command: secret }], stop: [] } }));
    assert.deepEqual(submitHooks(hookPath), { file: true, events: ["beforeSubmitPrompt", "stop"], beforeSubmitPrompt: true });
  } finally { fs.rmSync(hookDir, { recursive: true, force: true }); }
  assert.ok(!JSON.stringify([ready, rows]).includes(secret), "diagnostics never carry prompt text");

  stage = "dry: stub core";
  const pipe = isolatedPipe("dry");
  const seen = [];
  const core = net.createServer(socket => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const { id, method } = JSON.parse(buffer.slice(0, end));
      seen.push(method);
      const answers = { "mcp.settings.get": { enabled: true }, "mcp.activity.record": { ok: true } };
      const reply = method === "input_history.task_status" ? { error: { message: "Task not found" } }
        : answers[method] ? { result: answers[method] } : { error: { message: "method not found: " + method } };
      socket.end(JSON.stringify({ jsonrpc: "2.0", id, ...reply }) + "\n");
    });
  });
  await new Promise(resolve => core.listen(pipe, resolve));
  const mcp = startMcp(pipe);
  try {
    stage = "dry: MCP discovery";
    const init = await mcp.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "live-managed-dry", version: "1" } });
    assert.ok(init.serverInfo?.name === "wincmux");
    const { catalog } = await discover(mcp);
    const needed = ["wincmux_status", "wincmux_list_terminals", "wincmux_terminal_input", "wincmux_queue_followup",
      "wincmux_list_followups", "wincmux_list_sent_inputs"];
    const described = {};
    for (const name of needed) described[name] = await describe(mcp, catalog, name);
    assert.ok(supports(described.wincmux_terminal_input, "enter"));
    assert.ok(described.wincmux_queue_followup.schema.properties.delivery_mode.enum.includes("when_ready"));
    const taskRow = findTaskStatus(catalog);
    const report = { taskStatusTool: taskRow?.name ?? null,
      sentInputsIncludeStatus: supports(described.wincmux_list_sent_inputs, "include_status"),
      followupsIncludeStatus: supports(described.wincmux_list_followups, "include_status") };
    if (taskRow) {
      const taskTool = await describe(mcp, catalog, taskRow.name);
      assert.equal(taskTool.read_only, true, "task status is read-only");
      for (const field of ["workspace_id", "task_id", "include_excerpt"]) assert.ok(supports(taskTool, field), field);
      await assert.rejects(run(mcp, taskTool, { workspace_id: "w-dry", task_id: "followup:missing" }), /^Error: Task not found$|^Task not found$/);
    }
    stage = "dry: refresh";
    await mcp.mode({ mode: "refresh" });
    await discover(mcp);
    assert.ok(seen.includes("mcp.settings.get"), "MCP talked to the isolated stub pipe");
    console.log("DRY " + JSON.stringify({ ok: true, pipe: "isolated", coreMethods: [...new Set(seen)], ...report,
      pending: [!taskRow && "task status MCP tool", !report.sentInputsIncludeStatus && "list_sent_inputs include_status"].filter(Boolean) }));
  } finally {
    mcp.close();
    core.close();
  }
}

async function liveRun() {
  const { connect, portNumber } = require("./benchmark.cjs");
  const started = Date.now();
  const left = cap => Math.max(1000, Math.min(cap, LIMIT_MS - (Date.now() - started)));
  const debug = path.resolve(__dirname, "../src-tauri/target/debug");
  const exe = testExe || path.join(debug, "wincmux-tauri.exe");
  const coreExe = testCore || path.join(debug, "wincmux-core.exe");
  for (const file of [exe, coreExe]) assert.ok(fs.existsSync(file), "missing debug build: " + file);
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-live-managed-")));
  const project = process.argv.find(a => a.startsWith("--project="))?.slice(10);
  if (!disposable) assert.ok(project, "Specify --project=<already trusted project with WinCMux hooks>");
  // Reproduce a normal project outside Windows TEMP without writing to an existing checkout.
  const base = process.argv.find(a=>a.startsWith("--workspace-base="))?.slice("--workspace-base=".length);
  if (base) assert.ok(coldSandbox && !fixtureTool, "Only for native Codex edit tests");
  const fresh = base ? fs.mkdtempSync(path.join(fs.realpathSync(base),"wmx-review-")) : null;
  const cwd = fresh || (disposable ? path.join(temp, "workspace") : fs.realpathSync(project));
  const otherCwd = path.join(temp, "other");
  if (disposable && !fresh) fs.mkdirSync(cwd);
  fs.mkdirSync(otherCwd);
  if (disposable) execFileSync("git", ["init", "-q", cwd], { windowsHide: true, stdio: "ignore" });
  const pipe = isolatedPipe("live");
  const port = await portNumber();
  const child = app = spawn(exe, ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: cleanEnv({
    WINCMUX_TAURI_PIPE: pipe, WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"),
    WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"), WINCMUX_TEST_CORE_EXE: coreExe,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1"
  }) });
  let page, rpc, mcp, sid, workspace, lastTask = null, ok = false;
  const report = { provider, temp, observed: {} };
  const devClaude = provider === "claude" && !process.argv.includes("--project-hooks");
  const hookFile = path.join(devClaude ? otherCwd : cwd, cursor ? ".cursor" : "." + provider, provider === "claude" ? "settings.local.json" : "hooks.json");
  const step = name => { stage = name; log("step", { seconds: Math.round((Date.now() - started) / 1000) }); };
  const agentRow = async () => (await rpc("agent.list", { include_process_presence: true, process_session_id: sid }))
    .items.find(item => item.session_id === sid);
  // Two consecutive matching polls with the same hook agent id, so a late SessionStart cannot swap the binding mid-paste.
  const waitAgent = async (check, label) => {
    let previous;
    const item = await until(async () => {
      const a = await agentRow();
      const okNow = check(a) && (!cursor || /Plan, search, build anything|Add a follow-up/.test((await rpc("session.tail", { session_id: sid })).output));
      const stable = okNow && previous !== undefined && previous === (a.hook?.agent_id ?? null);
      previous = okNow ? a.hook?.agent_id ?? null : undefined;
      return stable ? a : null;
    }, label, left(STEP_MS));
    log("agent", { label, agent: readiness(item) });
    return item;
  };
  const snapshot = async () => {
    const out = {};
    if (!rpc || !sid) return out;
    out.agent = await agentRow().then(readiness).catch(e => ({ error: e.message }));
    out.queue = await rpc("followup.list", { session_id: sid }).then(r => queueRows(r.items)).catch(e => ({ error: e.message }));
    out.hooks = submitHooks(hookFile);
    if (lastTask) {
      out.task = await rpc("input_history.task_status", { workspace_id: workspace.id, task_id: lastTask, include_excerpt: false })
        .then(s => ({ task_id: s.task_id, entry_id: s.entry_id ?? null, state: s.state, delivery: s.delivery }))
        .catch(e => ({ task_id: lastTask, error: e.message }));
    }
    return out;
  };
  try {
    step("bootstrap");
    page = await connect(port, child);
    await until(() => page.eval("typeof state !== 'undefined' && state.bootstrapReady"), stage, left(STEP_MS));
    rpc = (method, params) => page.eval("rpc(" + JSON.stringify(method) + "," + JSON.stringify(params) + ")");
    const info = await rpc("runtime.info", {});
    assert.ok(path.resolve(String(info.data_directory).replace(/^\\\\\?\\/, "")).toLowerCase()
      .startsWith(temp.toLowerCase()), "core data directory is temporary");
    if (cursor) assert.ok((await rpc("agent.launch_status", { provider })).installed);
    else execFileSync("where.exe", [provider], { windowsHide:true, stdio:"ignore" });
    ({ workspace } = await rpc("workspace.create", { name: "Managed live history", path: cwd, backend: "custom" }));
    const other = (await rpc("workspace.create", { name: "Managed other", path: otherCwd, backend: "custom" })).workspace;
    await page.eval("loadWorkspaces().then(()=>switchWorkspace(" + JSON.stringify(workspace.id) + "))");

    step("hook registration");
    if (disposable || devClaude) {
      const hooks = await rpc("workspace.hooks.ensure", { workspace_id: devClaude ? other.id : workspace.id, provider });
      assert.equal(hooks.registered, true);
      assert.equal(path.resolve(hooks.path.replace(/^\\\\\?\\/, "")).toLowerCase(),
        hookFile.toLowerCase(), "hooks only in the temporary workspace");
    } else {
      for (const name of ["UserPromptSubmit","Stop"]) assert.ok(submitHooks(hookFile).events?.includes(name), "missing hook " + name);
    }
    log("hooks", submitHooks(hookFile));

    step("launch " + provider);
    const first = nonce("MG");
    const literal = v => {
      assert.doesNotMatch(v,/['\r\n]/);
      return "'"+v+"'";
    };
    const fixtureArgs = fixtureTool ? " -s read-only " + Object.entries({
      command:process.execPath,args:[path.join(__dirname,"review-file-tool.cjs"),cwd,first.expected],
      "tools.update_review_fixture.approval_mode":"approve"
    }).map(([k,v])=>"-c 'mcp_servers.review_fixture."+k+"="+(Array.isArray(v)?"["+v.map(literal).join(",")+"]":literal(v)).replaceAll("'","''")+"'").join(" ") : "";
    const command = cursor ? "cursor-agent --trust --workspace '" + cwd.replaceAll("'", "''") + "'"
      : provider === "codex" ? "codex --no-daemon --enable hooks -c check_for_update_on_startup=false " +
        (fixtureArgs || (checkChanges ? "-s workspace-write -a never -c 'model_reasoning_effort=\"low\"'" : "-s read-only"))
      : "claude " + (checkChanges ? "--tools Read,Edit --permission-mode acceptEdits" : "--tools ''") + " --strict-mcp-config" + (devClaude ? " --setting-sources user --settings '" + hookFile.replaceAll("'", "''") + "'" : "");
    sid = await page.eval("startShellCommandForPane(state.selectedPaneId," + JSON.stringify(command) + ",{silent:true,cwd:"
      + JSON.stringify(cwd) + ",strictCwd:true})");
    assert.ok(sid, "pane session started");
    const tail = async () => (await rpc("session.tail", { session_id: sid })).output;
    step("composer ready");
    if (cursor) await until(async () => /Plan, search, build anything|Add a follow-up/.test(await tail()), stage, left(STEP_MS));
    log("ready", await snapshot());

    step("MCP discovery");
    mcp = startMcp(pipe);
    await mcp.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "live-managed", version: "1" } });
    let { catalog } = await discover(mcp);
    const t = {};
    for (const name of ["wincmux_status", "wincmux_list_terminals", "wincmux_terminal_input", "wincmux_queue_followup",
      "wincmux_list_followups", "wincmux_list_sent_inputs"]) t[name.slice(8)] = await describe(mcp, catalog, name);
    const taskRow = findTaskStatus(catalog);
    assert.ok(taskRow, "task status MCP tool is not registered");
    t.task = await describe(mcp, catalog, taskRow.name);
    assert.equal(t.task.read_only, true);
    const status = await run(mcp, t.status, {});
    assert.equal(status.instance_id, info.instance_id, "MCP reached the isolated core only");

    step("MCP terminal inventory");
    const listed = await run(mcp, t.list_terminals, { workspace_id: workspace.id });
    const row = listed.workspaces[0].sessions.find(s => s.session_id === sid);
    assert.ok(row, "agent session visible through MCP");

    const taskStatus = (args, excerpt = true) => run(mcp, t.task, { workspace_id: workspace.id, ...args, include_excerpt: excerpt });
    const waitEnded = async (taskId, expected, label) => {
      const seen = report.observed[label] = { states: [], deliveries: [], last: null, excerptMatched: false };
      lastTask = taskId;
      return until(async () => {
        const s = await taskStatus({ task_id: taskId });
        if(checkChanges && provider==='codex' && s.state==='accepted'){
          seen.start ??= Date.now();
          if(label==="terminal_input" && Date.now()-seen.start>(seen.next??16000)){
            seen.next=(seen.next??16000)+25000;
            const lines=(await rpc('session.screen_text',{session_id:sid})).lines;
            log("waiting",{elapsedMs:Date.now()-seen.start,
              ...editDiagnostic(fs.existsSync(testFile)?fs.readFileSync(testFile,"utf8").trim():null,expected,lines.join("\n"))});
          }
        }
        checkStatusShape(s, workspace.id, taskId);
        if (!seen.states.includes(s.state)) seen.states.push(s.state);
        if (!seen.deliveries.includes(s.delivery)) seen.deliveries.push(s.delivery);
        if (seen.last?.state !== s.state || seen.last?.delivery !== s.delivery) log("task", { label, state: s.state, delivery: s.delivery });
        seen.last = { state: s.state, delivery: s.delivery, entry_id: s.entry_id };
        seen.excerptMatched = strip(s.result_excerpt).includes(expected);
        if (s.state === "error") throw Error(label + " task ended with error");
        // For the edit case the expected response is the file itself. Cursor
        // may emit Stop without afterAgentResponse for a tool-only answer.
        if (s.state !== "ended") return null;
        if (!checkChanges || label !== "terminal_input") return seen.excerptMatched ? s : null;
        const content = fs.existsSync(testFile) ? fs.readFileSync(testFile,"utf8").trim() : null;
        seen.edit = editDiagnostic(content, expected, String(s.result_excerpt ?? ""));
        if (seen.edit.file !== "matched") {
          const changes = await taskStatus({task_id:taskId,include_changes:true},false);
          log("edit-failed",{turnEnded:true,provider,fixtureTool,...seen.edit,changes:changes.changes});
          throw Error("Stop recognized, fixture edit failed: "+seen.edit.file);
        }
        return s;
      }, label + " ended with excerpt", left(coldSandbox && label === "terminal_input" ? 420000 : STEP_MS));
    };

    step(provider + " ready");
    if (checkChanges && !cursor) {
      const seen = new Set();
      let trusted = false;
      await until(async () => {
        const row = await agentRow();
        if (row?.terminal_prompt_visible && row?.terminal_prompt_empty && (row?.hook?.active || trusted && row.terminal_ready && (devClaude || seen.has("hook-review")))) return true;
        const screen = (await rpc('session.screen_text',{session_id:sid})).lines.join('\n');
        const compact = strip(screen).toLowerCase();
        if (!row?.agent_process_attached && /error (parsing|loading|reading)|invalid (value|type)|unexpected argument/i.test(screen)) throw Error('isolated CLI config failed');
        if (!trusted && compact.includes(strip(cwd).toLowerCase()) &&
            /yes,itrust|1\.trustandcontinue/.test(compact) && compact.includes('trust') &&
            fs.readdirSync(cwd).every(f=>['.git','.codex','.claude'].includes(f))) {
          trusted = true;
          if (devClaude && /[❯›>]\s*No, exit/.test(screen)) {
            await rpc('session.write',{session_id:sid,data:'\x1b[B'});
            await until(async ()=>(await rpc('session.screen_text',{session_id:sid})).lines.some(l=>/[❯›>]\s*Yes, I trust this folder/.test(l)),'fixture selected',3000);
          }
          await rpc('session.write',{session_id:sid,data:'\r'});
          return false;
        }
        if (trusted && provider==='codex' && compact.includes("trustallandcontinue") && !seen.has("hook-review")) {
          seen.add("hook-review");
          const hooks=JSON.parse(fs.readFileSync(hookFile,'utf8')).hooks;
          const events=['PermissionRequest','PostToolUse','SessionEnd','SessionStart','Stop','UserPromptSubmit'];
          assert.deepEqual(Object.keys(hooks).sort(),events);
          for (const name of events) {
            const commands=hooks[name].flatMap(r=>r.hooks.map(h=>h.command));
            assert.deepEqual(commands,["& '"+coreExe.replaceAll("'","''")+"' --agent-hook codex "+name+" --work-report | Out-Null"]);
          }
          assert.match(screen,/\b6 hooks are new or changed\./);
          assert.match(screen,/›\s*1\. Review hooks/);
          await rpc('session.write',{session_id:sid,data:'\x1b[B'});
          await until(async ()=>(await rpc('session.screen_text',{session_id:sid})).lines.some(l=>/›\s*2\. Trust all and continue/.test(l)),'test hooks selected',3000);
          await rpc('session.write',{session_id:sid,data:'\r'});
          return false;
        }
        const signals = ['trust', 'hooks', 'sandbox', 'sign in', 'login', 'update', 'press enter', 'permission','approve','error','continue','welcome','workspace'];
        const hint = signals.filter(s=>screen.toLowerCase().includes(s)).join(',');
        if(!seen.has(hint)){seen.add(hint);log('startup',{hint,trusted,dir:compact.includes(strip(cwd).toLowerCase()),agent:readiness(row)});}
        return false;
      },'isolated agent startup',left(STEP_MS));
    }
    await waitAgent(cursor ? cursorComposer : a => a?.agent_process_provider === provider &&
      (a.followup_ready || a.terminal_ready) && a.terminal_prompt_visible && a.terminal_prompt_empty, "empty visible composer");

    step("terminal_input enter");
    const testFile = path.join(cwd, "review-fixture.txt");
    if (checkChanges) {
      fs.writeFileSync(testFile, "baseline\n");
      await rpc("task_changes.settings", {workspace_id:workspace.id,enabled:true});
      first.prompt = 'Replace baseline in review-fixture.txt with the following exact value: ' +
        first.expected + '. Edit only this file, no shell commands. Reply only with the new value.';
      if(fixtureTool) first.prompt="Use only the update_review_fixture MCP test tool once to update the disposable test file. No other tools or shell. Reply only with the value it returns.";
    }
    report.observed.beforeSend = await snapshot();
    const sent = await run(mcp, t.terminal_input, { session_id: sid, text: first.prompt, enter: true });
    log("sent", { entered: sent.entered, bracketed_paste: sent.bracketed_paste, hasTaskId: typeof sent.task_id === "string" });
    assert.equal(sent.entered, true);
    // history_saved stays inside session.write; MCP exposes task_id only when the history was saved.
    assert.equal(typeof sent.task_id, "string", "task_id missing: history was not saved for this Enter");
    assert.ok(sent.task_id && !sent.task_id.startsWith("followup:"));
    const done1 = await waitEnded(sent.task_id, first.expected, "terminal_input");
    if (checkChanges) {
      step("real edit in task window");
      assert.equal(fs.readFileSync(testFile, "utf8").trim(), first.expected);
      const key = {workspace_id:workspace.id,entry_id:done1.entry_id};
      const result = await until(async () => {
        const changes = await rpc("task_changes.list",key);
        return changes.status === "ready" && !changes.active ? changes : null;
      },"frozen real change",10000);
      const change = result.files.find(f=>f.path==="review-fixture.txt");
      assert.equal(change?.status,"M");
      fs.writeFileSync(testFile,"outside the request\n");
      const {diff} = await rpc("task_changes.diff",{...key,token:result.token,path:change.path});
      assert.match(diff,/-baseline/);
      assert.ok(diff.includes("+" + first.expected));
      assert.doesNotMatch(diff,/outside the request/);
      report.realEdit = true;
      assert.ok(["interval","edit_event"].includes(change.evidence));
      const briefChanges=await taskStatus({task_id:sent.task_id,include_changes:true},false);
      assert.equal(briefChanges.changes.status,'ready');
      assert.equal(briefChanges.changes.file_count,result.files.length);
      assert.deepEqual(Object.keys(briefChanges.changes).sort(),['active','additions','deletions','file_count','overlap','skipped','status']);
      assert.ok(!JSON.stringify(briefChanges.changes).includes('review-fixture.txt'));
      assert.equal(change.concurrent_edit,false);
      log("verified",{realEdit:true,frozen:true,evidence:change.evidence});
    }
    assert.equal(done1.delivery, "submitted");
    assert.equal(done1.session_id, sid);
    assert.ok(Number.isSafeInteger(done1.entry_id), "entry_id for a submitted input");
    const brief = await taskStatus({ task_id: sent.task_id }, false);
    assert.ok(brief.result_excerpt == null, "excerpt only on request");
    const byEntry = await taskStatus({ entry_id: done1.entry_id });
    assert.equal(byEntry.task_id, sent.task_id, "entry_id resolves to the same task");
    const direct = await rpc("input_history.task_status", { workspace_id: workspace.id, task_id: sent.task_id, include_excerpt: true });
    for (const key of ["entry_id", "session_id", "delivery", "state"]) assert.equal(direct[key], done1[key], "RPC/MCP " + key);

    if (cursor) {
      step("Stop before empty Enter");
      await waitAgent(cursorStopped, "Stop + empty composer");
      step("empty Enter is not tracked");
      const empty = await run(mcp, t.terminal_input, { session_id: sid, text: "", enter: true });
      assert.ok(empty.task_id == null, "empty body has no task_id");
    }

    step("queue_followup when_ready");
    const second = nonce("MQ");
    report.observed.beforeQueue = await snapshot();
    const queued = await run(mcp, t.queue_followup, { session_id: sid, prompt: second.prompt, delivery_mode: "when_ready" });
    log("queued", { id: queued.id ?? null, status: queued.status ?? null, hasTaskId: typeof queued.task_id === "string" });
    assert.ok(queued.id, "follow-up id");
    assert.equal(queued.task_id, "followup:" + queued.id);
    const done2 = await waitEnded(queued.task_id, second.expected, "queue_followup");
    assert.equal(done2.delivery, "submitted");
    assert.equal(done2.session_id, sid);
    assert.ok(!strip(done2.result_excerpt).includes(first.expected), "follow-up excerpt is its own turn");
    const followups = await run(mcp, t.list_followups, { session_id: sid, workspace_id: workspace.id,
      ...(supports(t.list_followups, "include_status") ? { include_status: true } : {}) });
    const fu = followups.items.find(item => item.id === queued.id);
    assert.ok(fu, "follow-up listed after delivery");
    report.followupStatus = fu.status ?? null;
    if (supports(t.list_followups, "include_status")) assert.equal(fu.state, "ended");

    step("lists with status");
    const runtimeRows = (await rpc("input_history.groups", { workspace_id: workspace.id, session_id: sid,
      entries_mode: true, include_status: true })).items;
    const exactlyTwo = (rows, label) => {
      const ids = rows.map(r => r.task_id ?? null);
      report.observed[label] = { rows: rows.length, taskIds: ids };
      assert.equal(rows.length, 2, label + ": exactly two entries (empty Enter adds none)");
      assert.equal(new Set(ids).size, ids.length, label + ": duplicate task_id");
      assert.deepEqual([...ids].sort(), [sent.task_id, queued.task_id].sort(), label + ": task ids");
    };
    exactlyTwo(runtimeRows, "runtimeRows");
    for (const [taskId, done] of [[sent.task_id, done1], [queued.task_id, done2]]) {
      const item = runtimeRows.find(r => r.task_id === taskId);
      assert.ok(item, "runtime list has " + taskId);
      assert.equal(item.state, "ended");
      assert.ok(Number.isSafeInteger(item.updated_at));
      if (done.entry_id != null) assert.equal(item.id, done.entry_id);
    }
    const plain = (await rpc("input_history.groups", { workspace_id: workspace.id, session_id: sid, entries_mode: true })).items;
    assert.equal(plain.length, 2, "plain list: exactly two entries");
    assert.ok(plain.every(r => !("task_id" in r) && !("state" in r)), "status fields only with include_status");
    if (supports(t.list_sent_inputs, "include_status")) {
      const mcpRows = (await run(mcp, t.list_sent_inputs, { workspace_id: workspace.id, session_id: sid, include_status: true })).items;
      exactlyTwo(mcpRows, "mcpRows");
      for (const taskId of [sent.task_id, queued.task_id]) {
        assert.equal(mcpRows.find(r => r.task_id === taskId)?.state, "ended", "MCP list " + taskId);
      }
    } else report.pending = ["list_sent_inputs include_status"];

    step("cancel scheduled requests");
    for (const delivery_mode of ["at_time", "after_completion"]) {
      const pending = await run(mcp, t.queue_followup, { session_id:sid, prompt:nonce("CANCEL").prompt,
        delivery_mode, ...(delivery_mode === "at_time" ? { due_at:Math.floor(Date.now()/1000)+3600 } : {}) });
      assert.equal((await taskStatus({task_id:pending.task_id})).delivery,"queued");
      await rpc("followup.cancel", {id:pending.id});
      const cancelled = await taskStatus({task_id:pending.task_id});
      assert.equal(cancelled.delivery,"cancelled");
      assert.equal(cancelled.entry_id,null);
      assert.equal(cancelled.result_excerpt,null);
    }
    report.cancelled = 2;
    step("hidden or foreign tasks");
    const missing = await taskStatus({ task_id: "followup:" + randomUUID() }).then(() => null, e => e.message);
    const foreign = await run(mcp, t.task, { workspace_id: other.id, task_id: sent.task_id }).then(() => null, e => e.message);
    assert.equal(missing, "Task not found");
    assert.equal(foreign, missing, "same error for missing and other-workspace tasks");
    const hidden = await rpc("input_history.hide", { workspace_id:workspace.id, entry_id:done2.entry_id });
    assert.equal(hidden.count,1);
    for (const key of [{task_id:queued.task_id},{entry_id:done2.entry_id}]) {
      assert.equal(await taskStatus(key).then(()=>null,e=>e.message),missing);
    }
    const restored = await rpc("input_history.restore", { workspace_id:workspace.id, batch_id:hidden.batch_id });
    assert.equal(restored.count,1);
    assert.deepEqual(await taskStatus({task_id:queued.task_id}),done2);
    report.hiddenAndRestored = true;

    step("refresh");
    await mcp.mode({ mode: "refresh" });
    ({ catalog } = await discover(mcp));
    assert.ok(catalog.get(t.task.name)?.enabled, "task status still available after refresh");
    console.log(JSON.stringify({ ok: true, firstTask: sent.task_id, followupTask: queued.task_id, ...report,
      seconds: Math.round((Date.now() - started) / 1000) }));
    stage = "done";
    ok = true;
  } catch (error) {
    const diag = { stage, seconds: Math.round((Date.now() - started) / 1000), observed: report.observed };
    if (rpc && sid) {
      const out = await rpc("session.tail", { session_id: sid }).then(r => r.output).catch(() => "");
      const rows = await rpc("input_history.groups", { workspace_id: workspace.id, session_id: sid, entries_mode: true, include_status: true })
        .then(r => r.items).catch(() => []);
      Object.assign(diag, { entries: rows.length,
        rows: rows.map(r => ({ id: r.id ?? null, task_id: r.task_id ?? null, state: r.state ?? null, delivery: r.delivery ?? null })),
        tailComposer: /Plan, search, build anything|Add a follow-up/.test(out), tailLogin: /log ?in|sign ?in|authenticate/i.test(out),
        now: await snapshot().catch(e => ({ error: e.message })) });
    }
    console.error("FAILED at: " + stage + " " + JSON.stringify(diag));
    throw error;
  } finally {
    mcp?.close();
    if (page) await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(() => {});
    page?.close();
    child.kill();
    if (ok) {
      await sleep(1000);
      if (fresh) fs.rmSync(fresh, { recursive:true, force:true, maxRetries:5 });
      try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* Kept for inspection when locked. */ }
    }
  }
}

const guard = setTimeout(() => {
  console.error("FAILED at: " + stage + " (time limit)");
  app?.kill();
  process.exit(1);
}, LIVE ? LIMIT_MS + 20000 : 60000);
(LIVE ? liveRun() : dryRun())
  .catch(e => { console.error(e.message || e); process.exitCode = 1; })
  .finally(() => clearTimeout(guard));
