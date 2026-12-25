const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { connect, portNumber, until } = require("./benchmark.cjs");

async function main() {
  if (!process.argv.includes("--live")) {
    console.log("Skipped: pass --live to run a paid Claude request.");
    return;
  }
  const debug = path.resolve(__dirname, "../src-tauri/target/debug");
  const exe = process.env.WINCMUX_ACTIVITY_TEST_EXE || path.join(debug, "wincmux-tauri.exe");
  const core = process.env.WINCMUX_TEST_CORE_EXE || path.join(debug, "wincmux-core.exe");
  const claude = execFileSync("where.exe", ["claude"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-live-claude-"));
  const cwd = path.join(temp, "workspace");
  fs.mkdirSync(cwd);
  const hook = event => ({ hooks: [{ type: "command", timeout: 10,
    command: "\"" + core.replaceAll("\\", "/") + "\" --agent-hook claude " + event + " --work-report" }] });
  const settings = path.join(temp, "claude-settings.json");
  fs.writeFileSync(settings, JSON.stringify({ hooks: { UserPromptSubmit: [hook("UserPromptSubmit")], Stop: [hook("Stop")] } }));
  const marker = "WINCMUX-" + randomUUID().slice(0, 8);
  const port = await portNumber();
  const child = spawn(exe, ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
    ...process.env, WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wincmux-live-claude-" + randomUUID(),
    WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"), WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
    WINCMUX_TEST_CORE_EXE: core,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1"
  }});
  let page;
  try {
    page = await connect(port, child);
    await until(() => page.eval("typeof state !== 'undefined' && state.bootstrapReady"), "bootstrap", 60000);
    const rpc = (method, params) => page.eval("rpc(" + JSON.stringify(method) + "," + JSON.stringify(params) + ")");
    const { workspace } = await rpc("workspace.create", { name: "Claude live history", path: cwd, backend: "custom" });
    await page.eval("loadWorkspaces().then(()=>switchWorkspace(" + JSON.stringify(workspace.id) + "))");
    const sid = (await rpc("session.run", { workspace_id: workspace.id, cmd: claude, cwd, args: [
      "-p", "Reply only with " + marker, "--settings", settings, "--tools", "", "--strict-mcp-config"
    ] })).session.session_id;
    const agent = async () => (await rpc("agent.list", {})).items.find(row => row.session_id === sid);
    const groups = async () => (await rpc("input_history.groups", {
      entries_mode: true, workspace_id: workspace.id, session_id: sid
    })).items;
    const entries = async () => {
      const list = await groups();
      const rows = [];
      for (const g of list) {
        const res = await rpc("input_history.entries", {
          workspace_id: workspace.id, session_id: g.session_id, conversation_id: g.conversation_id, limit: 10
        });
        rows.push(...res.items);
      }
      return rows;
    };
    try {
      await until(async () => (await entries()).some(e => e.task?.state === "ended" && e.task.result_excerpt?.includes(marker)),
        "ended task with marker", 35000);
    } catch (error) {
      const a = await agent();
      const g = await groups().catch(() => []);
      const rows = await entries().catch(() => []);
      console.error(JSON.stringify({ lastHook: a?.hook?.last_event, hookCount: a?.hook?.count,
        groups: g.length, rows: rows.length, states: rows.map(r => r.task?.state ?? null),
        tailHasMarker: (await rpc("session.tail", { session_id: sid })).output.includes(marker) }));
      throw error;
    }
    const rows = await entries();
    assert.equal(rows.length, 1, "exactly one input history entry");
    assert.equal(rows[0].task.state, "ended");
    assert.ok(rows[0].task.result_excerpt.includes(marker));
    console.log(JSON.stringify({ rpcEntries: rows.length, taskState: rows[0].task.state, excerptHasMarker: true, marker }));

    await page.eval("if(state.rightCollapsed) toggleNotificationPanel()");
    const opened = await page.eval(`(async()=>{for(const b of document.querySelectorAll('#activityPicker button')){b.click();await new Promise(r=>setTimeout(r,200));const v=document.querySelector('section.input-history');if(v&&!v.hidden)return true;}return false;})()`);
    assert.ok(opened, "input history view opened");
    await page.eval("document.querySelectorAll('section.input-history .notice-view-tabs button')[1]?.click()");
    const mode = await until(async () => page.eval(`(()=>{
      if (document.querySelector('section.input-history .input-history-card')) return 'card';
      const btn = document.querySelector('section.input-history .input-history-archive-trigger');
      if (btn && !btn.hidden) return 'archive';
      return null;
    })()`), "history card or ended archive button", 15000);
    if (mode === "card") {
      await page.eval("document.querySelector('section.input-history .input-history-card summary')?.click()");
      await until(() => page.eval("Boolean(document.querySelector('section.input-history .input-history-entry details summary'))"), "entry summary", 10000);
      await page.eval("document.querySelector('section.input-history .input-history-entry details summary')?.click()");
    } else {
      await page.eval("document.querySelector('section.input-history .input-history-archive-trigger')?.click()");
      await until(() => page.eval("Boolean(document.querySelector('dialog.input-history-archive-dialog[open] .input-history-archive-question'))"), "archive question", 10000);
      await page.eval("document.querySelector('dialog.input-history-archive-dialog[open] .input-history-archive-question')?.click()");
    }
    const uiCheck = await until(async () => page.eval(`(()=>{
      const root = document.querySelector('dialog.input-history-archive-dialog[open]') || document.querySelector('section.input-history');
      if (!root) return null;
      const badge = root.querySelector('[data-task-state="ended"]');
      const excerpt = root.querySelector('pre.input-history-result');
      if (!badge || !excerpt) return null;
      const text = excerpt.textContent || "";
      const r = excerpt.getBoundingClientRect();
      const visible = r.width > 0 && r.height > 0 && getComputedStyle(excerpt).visibility !== 'hidden';
      return text.includes(${JSON.stringify(marker)}) && visible ? { text, visible, mode: ${JSON.stringify(mode)} } : null;
    })()`), "visible response excerpt with marker", 15000);
    assert.ok(uiCheck.visible && uiCheck.text.includes(marker), "response excerpt must show marker");
    const png = await page.request("Page.captureScreenshot", { format: "png" });
    const outDir = path.resolve(__dirname, "../../../artifacts/task-history");
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const shot = path.join(outDir, "live-claude-history-" + stamp + ".png");
    fs.writeFileSync(shot, Buffer.from(png.data, "base64"));
    fs.writeFileSync(shot.replace(/\.png$/, ".json"), JSON.stringify({ marker, rpcEntries: rows.length,
      taskState: rows[0].task.state, excerptHasMarker: true, uiMode: uiCheck.mode, uiEndedBadge: true, uiExcerptVisible: true }, null, 2));
    console.log(JSON.stringify({ uiMode: uiCheck.mode, uiEndedBadge: true, uiExcerptVisible: true, capture: shot }));
  } finally {
    if (page) await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(() => {});
    page?.close(); child.kill();
  }
}
main().catch(e => { console.error(e.message || e); process.exitCode = 1; });
