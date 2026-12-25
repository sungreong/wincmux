const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { connect, portNumber, until } = require("./benchmark.cjs");

const LIMIT_MS = 105000;
let stage = "start";
let app;

// Records only which shell ran the hook, its cwd and payload metadata; never prompt or response text.
const PROBE = String.raw`
const fs = require("node:fs"), path = require("node:path"), { execFileSync } = require("node:child_process");
const [, , out, event, form] = process.argv;
let meta = {};
try { const p = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  meta = { keys: Object.keys(p).sort(), hook_event_name: p.hook_event_name ?? null, status: p.status ?? null,
    conversation_id: !!p.conversation_id, generation_id: !!p.generation_id, workspace_roots: p.workspace_roots ?? null };
} catch (e) { meta = { stdinError: String(e.message).slice(0, 80) }; }
let chain = [];
try { chain = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command",
  "$p=" + process.ppid + ";$r=@();for($i=0;$i -lt 3 -and $p;$i++){$x=Get-CimInstance Win32_Process -Filter \"ProcessId=$p\";if(!$x){break};$r+=[pscustomobject]@{name=$x.Name;cmd=\"$($x.CommandLine)\".Substring(0,[Math]::Min(160,\"$($x.CommandLine)\".Length))};$p=$x.ParentProcessId};ConvertTo-Json -Compress @($r)"],
  { encoding: "utf8", timeout: 4000, windowsHide: true })); } catch (e) { chain = [{ error: String(e.message).slice(0, 80) }]; }
fs.writeFileSync(path.join(out, Date.now() + "-" + event + "-" + form + "-" + process.pid + ".json"), JSON.stringify({
  event, form, cwd: process.cwd(), parents: chain, meta, env: { hookSession: process.env.WINCMUX_HOOK_SESSION_ID || null,
    hookToken: !!process.env.WINCMUX_HOOK_TOKEN, hookPipe: !!process.env.WINCMUX_HOOK_PIPE, SHELL: process.env.SHELL || null,
    MSYSTEM: process.env.MSYSTEM || null, ComSpec: process.env.ComSpec || null } }));
`;

async function main() {
  if (!process.argv.includes("--live")) {
    console.log("Skipped: pass --live to run a real cursor-agent request.");
    return;
  }
  const started = Date.now();
  const left = cap => Math.max(1000, Math.min(cap, LIMIT_MS - (Date.now() - started)));
  const debug = path.resolve(__dirname, "../src-tauri/target/debug");
  const exe = process.env.WINCMUX_ACTIVITY_TEST_EXE || path.join(debug, "wincmux-tauri.exe");
  const core = process.env.WINCMUX_TEST_CORE_EXE || path.join(debug, "wincmux-core.exe");
  for (const file of [exe, core]) assert.ok(fs.existsSync(file), "missing build: " + file);
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-live-cursor-")));
  const cwd = path.join(temp, "workspace");
  fs.mkdirSync(cwd);
  execFileSync("git", ["init", "-q", cwd], { windowsHide: true, stdio: "ignore" });
  const probeOut = path.join(temp, "probe-out");
  fs.mkdirSync(probeOut);
  const probe = path.join(temp, "probe.cjs");
  fs.writeFileSync(probe, PROBE);
  const marker = "WINCMUX-" + randomUUID().slice(0, 8);
  const prompt = "reply only with " + marker;
  const port = await portNumber();
  const child = app = spawn(exe, ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
    ...process.env, WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wincmux-live-cursor-" + randomUUID(),
    WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"), WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
    WINCMUX_TEST_CORE_EXE: core,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1"
  }});
  let page, rpc, sid, workspace;
  const report = { temp };
  const probes = () => fs.readdirSync(probeOut).sort().map(f => JSON.parse(fs.readFileSync(path.join(probeOut, f), "utf8")));
  try {
    stage = "bootstrap";
    page = await connect(port, child);
    await until(() => page.eval("typeof state !== 'undefined' && state.bootstrapReady"), stage, 60000);
    rpc = (method, params) => page.eval("rpc(" + JSON.stringify(method) + "," + JSON.stringify(params) + ")");
    ({ workspace } = await rpc("workspace.create", { name: "Cursor live history", path: cwd, backend: "custom" }));
    await page.eval("loadWorkspaces().then(()=>switchWorkspace(" + JSON.stringify(workspace.id) + "))");

    stage = "hook registration";
    const hooks = await rpc("workspace.hooks.ensure", { workspace_id: workspace.id, provider: "cursor-agent" });
    assert.equal(hooks.registered, true, "cursor-agent hooks registered");
    const hookFile = path.join(cwd, ".cursor", "hooks.json");
    assert.equal(path.resolve(hooks.path.replace(/^\\\\\?\\/, "")).toLowerCase(), hookFile.toLowerCase(), "hooks only in the temporary workspace");
    const config = JSON.parse(fs.readFileSync(hookFile, "utf8"));
    const node = process.execPath.replaceAll("\\", "/"), probeArg = probe.replaceAll("\\", "/"), outArg = probeOut.replaceAll("\\", "/");
    for (const [event, list] of Object.entries(config.hooks)) list.push(
      { command: `& '${node}' '${probeArg}' '${outArg}' ${event} ps`, timeout: 10 });
    fs.writeFileSync(hookFile, JSON.stringify(config, null, 2));
    const status = await rpc("workspace.hooks.status", { workspace_id: workspace.id, provider: "cursor-agent" });
    assert.equal(status.registered, true, "official WinCMux hooks preserved next to probes");
    report.hooks = { registered: true, events: status.events, total: status.total, probeEvents: Object.keys(config.hooks) };

    stage = "launch cursor-agent in app PTY";
    sid = await page.eval("startShellCommandForPane(state.selectedPaneId," + JSON.stringify(
      "cursor-agent --trust --workspace '" + cwd.replaceAll("'", "''") + "'") + ",{silent:true,cwd:"
      + JSON.stringify(cwd) + ",strictCwd:true})");
    assert.ok(sid, "pane session started");
    const session = (await rpc("session.list", { workspace_id: workspace.id })).sessions?.find(s => s.id === sid);
    const spawnCwd = String(session?.spawn_cwd ?? "").replace(/^\\\\\?\\/, "");
    report.session = { cwd: spawnCwd || null, cwdMatches: path.resolve(spawnCwd || ".").toLowerCase() === cwd.toLowerCase(),
      shell: session?.spawn_cmd ?? null };
    console.log(JSON.stringify({ session: report.session, hooks: report.hooks }));
    const tail = async () => (await rpc("session.tail", { session_id: sid })).output;
    const agent = async () => (await rpc("agent.list", {})).items.find(row => row.session_id === sid);
    const groups = async () => (await rpc("input_history.groups", {
      entries_mode: true, workspace_id: workspace.id, session_id: sid
    })).items;
    const entries = async () => {
      const rows = [];
      for (const g of await groups()) rows.push(...(await rpc("input_history.entries", {
        workspace_id: workspace.id, session_id: g.session_id, conversation_id: g.conversation_id, limit: 10
      })).items);
      return rows;
    };

    stage = "composer ready";
    await until(async () => /Plan, search, build anything|Add a follow-up/.test(await tail()), stage, left(60000));
    stage = "typed prompt echoed";
    await rpc("session.write", { session_id: sid, data: prompt });
    await until(async () => (await tail()).includes(marker), stage, left(15000));
    await new Promise(r => setTimeout(r, 500));
    await rpc("session.write", { session_id: sid, data: "\r" });

    stage = "probe hook ran (beforeSubmitPrompt)";
    await until(() => probes().some(p => p.event === "beforeSubmitPrompt"), stage, left(30000));
    stage = "submission recognized (groups -> entries)";
    await until(async () => (await entries()).some(e => e.prompt?.includes(marker)), stage, left(30000));
    stage = "Stop recognized (agent.list + ended task)";
    await until(async () => {
      const a = await agent();
      return a?.hook?.last_event === "Stop"
        && (await entries()).some(e => e.task?.state === "ended" && e.task.result_excerpt?.includes(marker));
    }, stage, left(90000));

    const a = await agent();
    const rows = await entries();
    assert.equal(rows.length, 1, "exactly one input history entry");
    assert.equal(rows[0].prompt.trim(), prompt);
    assert.equal(rows[0].task.state, "ended");
    report.rpc = { lastHook: a.hook.last_event, hookCount: a.hook.count, groups: (await groups()).length, entries: rows.length,
      taskState: rows[0].task.state, excerptHasMarker: true, marker };
    console.log(JSON.stringify(report.rpc));

    stage = "history UI";
    await page.eval("if(state.rightCollapsed) toggleNotificationPanel()");
    const opened = await page.eval(`(async()=>{for(const b of document.querySelectorAll('#activityPicker button')){b.click();await new Promise(r=>setTimeout(r,200));const v=document.querySelector('section.input-history');if(v&&!v.hidden)return true;}return false;})()`);
    assert.ok(opened, "input history view opened");
    await page.eval("document.querySelectorAll('section.input-history .notice-view-tabs button')[1]?.click()");
    const mode = await until(async () => page.eval(`(()=>{
      if (document.querySelector('section.input-history .input-history-card')) return 'card';
      const btn = document.querySelector('section.input-history .input-history-archive-trigger');
      if (btn && !btn.hidden) return 'archive';
      return null;
    })()`), "history card or ended archive button", left(15000));
    if (mode === "card") {
      await page.eval("(()=>{const c=document.querySelector('section.input-history .input-history-card');if(c&&!c.open)c.querySelector('summary')?.click();})()");
      await until(() => page.eval("Boolean(document.querySelector('section.input-history .input-history-entry details summary'))"), "entry summary", left(10000));
      await page.eval("(()=>{const d=document.querySelector('section.input-history .input-history-entry details');if(d&&!d.open)d.querySelector('summary')?.click();})()");
    } else {
      await page.eval("document.querySelector('section.input-history .input-history-archive-trigger')?.click()");
      await until(() => page.eval("Boolean(document.querySelector('dialog.input-history-archive-dialog[open] .input-history-archive-question'))"), "archive question", left(10000));
      await page.eval("document.querySelector('dialog.input-history-archive-dialog[open] .input-history-archive-question')?.click()");
    }
    await new Promise(r => setTimeout(r, 1000));
    const expectedExcerpt = String(rows[0].task.result_excerpt || "").trim();
    const uiCheck = await until(async () => page.eval(`(()=>{
      const dialog = document.querySelector('dialog.input-history-archive-dialog[open]');
      const panel = document.querySelector('section.input-history');
      const root = dialog || panel;
      if (!root) return null;
      const expanded = dialog ? dialog.open === true : Boolean(
        panel.querySelector('.input-history-card')?.open &&
        panel.querySelector('.input-history-entry details')?.open
      );
      if (!expanded) return null;
      const badge = root.querySelector('[data-task-state="ended"]');
      const excerpt = root.querySelector('pre.input-history-result');
      if (!badge || !excerpt) return null;
      const text = (excerpt.innerText || excerpt.textContent || "").trim();
      const r = excerpt.getBoundingClientRect();
      const style = getComputedStyle(excerpt);
      const visible = r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      const matches = text.includes(${JSON.stringify(marker)}) && (${JSON.stringify(expectedExcerpt)} ? text === ${JSON.stringify(expectedExcerpt)} : true);
      const clipRect = root.getBoundingClientRect();
      if (!visible || !matches || clipRect.width <= 0 || clipRect.height <= 0) return null;
      return {
        visible,
        expanded,
        textMatched: matches,
        mode: ${JSON.stringify(mode)},
        clip: {
          x: Math.max(0, Math.floor(clipRect.x)),
          y: Math.max(0, Math.floor(clipRect.y)),
          width: Math.ceil(clipRect.width),
          height: Math.ceil(clipRect.height),
          scale: 1
        }
      };
    })()`), "expanded panel and visible response excerpt with marker", left(15000));
    assert.ok(uiCheck.expanded, "history card/dialog must be expanded");
    assert.ok(uiCheck.visible && uiCheck.textMatched, "response excerpt must be visible and match");
    await page.eval("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const png = await page.request("Page.captureScreenshot", { format: "png", clip: uiCheck.clip });
    const shot = path.resolve(__dirname, "../../../artifacts/task-history/cursor-panel.png");
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    fs.writeFileSync(shot, Buffer.from(png.data, "base64"));
    console.log(JSON.stringify({ uiMode: uiCheck.mode, uiExpanded: uiCheck.expanded, uiEndedBadge: true,
      uiExcerptVisible: true, uiTextMatched: uiCheck.textMatched, clip: uiCheck.clip, capture: shot,
      seconds: Math.round((Date.now() - started) / 1000) }));
    stage = "done";
  } catch (error) {
    const diag = { stage, seconds: Math.round((Date.now() - started) / 1000) };
    if (rpc && sid) {
      const a = await rpc("agent.list", {}).then(r => r.items.find(row => row.session_id === sid)).catch(() => null);
      const g = await rpc("input_history.groups", { entries_mode: true, workspace_id: workspace.id, session_id: sid })
        .then(r => r.items).catch(() => []);
      const rows = [];
      for (const x of g) rows.push(...await rpc("input_history.entries", { workspace_id: workspace.id, session_id: x.session_id,
        conversation_id: x.conversation_id, limit: 10 }).then(r => r.items).catch(() => []));
      const out = await rpc("session.tail", { session_id: sid }).then(r => r.output).catch(() => "");
      Object.assign(diag, { agentRow: !!a, lastHook: a?.hook?.last_event ?? null, hookCount: a?.hook?.count ?? 0,
        groups: g.map(x => ({ conversation: !!x.conversation_id, provider: x.provider ?? null })),
        entries: rows.length, promptRecorded: rows.some(r => r.prompt?.includes(marker)),
        states: rows.map(r => r.task?.state ?? null), excerptHasMarker: rows.some(r => r.task?.result_excerpt?.includes(marker)),
        tailMarkerCount: out.split(marker).length - 1, tailComposer: /Plan, search, build anything|Add a follow-up/.test(out),
        tailTrustPrompt: /trust/i.test(out), tailLogin: /log ?in|sign ?in|authenticate/i.test(out),
        tailNotFound: /not recognized|CommandNotFound/i.test(out), session: report.session });
    }
    console.error("FAILED at: " + stage + " " + JSON.stringify(diag));
    throw error;
  } finally {
    try {
      const list = probes();
      console.log("PROBES " + JSON.stringify({
        count: list.length,
        forms: [...new Set(list.map(p => p.event + ":" + p.form))],
        events: list.map(p => ({
          event: p.event,
          hook_event_name: p.meta?.hook_event_name ?? null,
          conversation_id: p.meta?.conversation_id ?? false,
          generation_id: p.meta?.generation_id ?? false,
          status: p.meta?.status ?? null,
          keys: p.meta?.keys ?? [],
          sessionMatches: p.env.hookSession === sid
        })),
      }));
    } catch (e) { console.log("PROBES unreadable: " + e.message); }
    if (page) await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(() => {});
    page?.close(); child.kill();
  }
}

const guard = setTimeout(() => { console.error("FAILED at: " + stage + " (115s limit)"); app?.kill(); process.exit(1); }, 115000);
main().catch(e => { console.error(e.message || e); process.exitCode = 1; }).finally(() => clearTimeout(guard));
