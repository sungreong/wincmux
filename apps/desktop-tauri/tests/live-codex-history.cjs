const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { connect, portNumber, until } = require("./benchmark.cjs");

const PROMPTS = [
  ["update", /update available|update now|skip until next version|new version/i],
  ["folder_trust", /trust (the )?(contents|files)|do you trust/i],
  ["hook_trust", /hook.{0,40}(trust|review|approve)|(trust|review|approve).{0,40}hook/i],
  ["login", /sign in|log ?in with|api key/i],
];
const plain = text => String(text ?? "").replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[()][0-9A-Za-z]/g, "");
const dense = text => plain(text).replace(/\s+/g, "");

function parseExplicitCwd(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cwd") return argv[i + 1] || "";
    if (arg.startsWith("--cwd=")) return arg.slice("--cwd=".length);
    if (!arg.startsWith("-")) return arg;
  }
  return "";
}

async function main() {
  const args = process.argv.slice(2);
  const explicitArg = parseExplicitCwd(args);
  const explicitCwd = explicitArg ? path.resolve(explicitArg) : "";
  if (explicitCwd) {
    assert.ok(fs.existsSync(explicitCwd) && fs.statSync(explicitCwd).isDirectory(), "explicit workspace directory must exist");
    assert.ok(fs.existsSync(path.join(explicitCwd, ".codex", "hooks.json")), "explicit workspace must already have .codex/hooks.json");
  }
  if (!args.includes("--live")) {
    console.log(JSON.stringify({
      skipped: true,
      reason: "pass --live to run a paid Codex request",
      workspaceMode: explicitCwd ? "explicit" : "temp",
    }));
    return;
  }
  const debug = path.resolve(__dirname, "../src-tauri/target/debug");
  const exe = process.env.WINCMUX_ACTIVITY_TEST_EXE || path.join(debug, "wincmux-tauri.exe");
  const core = process.env.WINCMUX_TEST_CORE_EXE || path.join(debug, "wincmux-core.exe");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-live-codex-"));
  const cwd = explicitCwd || path.join(temp, "workspace");
  if (!explicitCwd) fs.mkdirSync(cwd);
  const id = randomUUID().slice(0, 4);
  const answer = "TEST-" + id;
  const question = "Reply only with " + answer;
  const isDistinctReply = text => {
    const s = String(text ?? "").trim();
    return Boolean(s) && s.includes(answer) && s !== question && !/reply\s+only\s+with/i.test(s);
  };
  const port = await portNumber();
  const child = spawn(exe, ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
    ...process.env, WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wincmux-live-codex-" + randomUUID(),
    WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"), WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
    WINCMUX_TEST_CORE_EXE: core,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1"
  }});
  let page;
  let step = "bootstrap";
  try {
    page = await connect(port, child);
    await until(() => page.eval("typeof state !== 'undefined' && state.bootstrapReady"), "bootstrap", 60000);
    const rpc = (method, params) => page.eval("rpc(" + JSON.stringify(method) + "," + JSON.stringify(params) + ")");
    step = "hooks";
    const { workspace } = await rpc("workspace.create", { name: "Codex live history", path: cwd, backend: "custom" });
    if (!explicitCwd) {
      const hooks = await rpc("workspace.hooks.ensure", { workspace_id: workspace.id, provider: "codex" });
      assert.ok(hooks.registered && fs.existsSync(path.join(cwd, ".codex", "hooks.json")), "Codex hooks registered in temp project");
    }
    await page.eval("loadWorkspaces().then(()=>switchWorkspace(" + JSON.stringify(workspace.id) + "))");
    step = "launch";
    // Per-run override only: skips the update screen without installing or persisting anything.
    const command = "codex --no-daemon --enable hooks -c check_for_update_on_startup=false -s read-only -C \"" + cwd + "\"";
    const sid = await page.eval("startShellCommandForPane(state.selectedPaneId," + JSON.stringify(command) + ",{silent:true})");
    const tail = async () => plain((await rpc("session.tail", { session_id: sid })).output);
    const blocked = text => PROMPTS.find(([, re]) => re.test(text))?.[0];
    const agent = async () => (await rpc("agent.list", { include_process_presence: true, process_session_id: sid }))
      .items.find(row => row.session_id === sid);
    const brief = a => a && ({ state: a.state, source: a.source, provider: a.work_provider ?? a.agent_process_provider,
      attached: a.agent_process_attached, promptVisible: a.terminal_prompt_visible, ready: a.terminal_ready,
      promptEmpty: a.terminal_prompt_empty, followupReady: a.followup_ready, lastHook: a.hook?.last_event,
      hookCount: a.hook?.count ?? 0, hasConversation: Boolean(a.conversation_id) });
    const collect = async () => {
      const groups = (await rpc("input_history.groups", { workspace_id: workspace.id, session_id: sid, entries_mode: true })).items ?? [];
      const rows = [];
      for (const g of groups) {
        const page = await rpc("input_history.entries", { workspace_id: workspace.id, session_id: g.session_id, conversation_id: g.conversation_id ?? "", limit: 20 });
        rows.push(...(page.items ?? []).map(r => ({ ...r, conversation_id: g.conversation_id ?? "" })));
      }
      return { groups, rows };
    };

    step = "composer";
    const ready = await until(async () => {
      const a = await agent();
      if (a?.agent_process_provider === "codex" && a.terminal_prompt_visible && a.terminal_ready && a.terminal_prompt_empty) return "composer";
      return blocked(await tail());
    }, "Codex composer", 30000).catch(async error => {
      const promptType = blocked(await tail().catch(() => "")) ?? null;
      console.error(JSON.stringify({ step, agent: brief(await agent()), promptVisible: promptType, hookPermissionRequired: promptType === "hook_trust" }));
      throw error;
    });
    if (ready !== "composer") {
      console.error(JSON.stringify({ step, blocked: ready, hookPermissionRequired: ready === "hook_trust", action: "not answered; user approval required", agent: brief(await agent()) }));
      process.exitCode = 2;
      return;
    }

    step = "input";
    await rpc("session.write", { session_id: sid, data: question });
    await until(async () => {
      const [a, text] = await Promise.all([agent(), tail()]);
      return a?.terminal_prompt_empty === false && dense(text).includes(dense(answer));
    }, "composer echoed input and nonempty", 15000).catch(async error => {
      const promptType = blocked(await tail().catch(() => "")) ?? null;
      console.error(JSON.stringify({ step, agent: brief(await agent()), promptVisible: promptType, hookPermissionRequired: promptType === "hook_trust" }));
      throw error;
    });
    await new Promise(r => setTimeout(r, 1500));

    step = "submit";
    await rpc("session.write", { session_id: sid, data: "\r" });

    step = "task";
    let final;
    try {
      final = await until(async () => {
        const a = await agent();
        const { rows } = await collect();
        const row = rows.find(r => r.prompt === question);
        return row?.task?.state === "ended" && isDistinctReply(row.task.result_excerpt) && a?.hook?.last_event === "Stop" ? { a, row, rows } : null;
      }, "ended task with answer", 45000);
    } catch (error) {
      const { groups, rows } = await collect().catch(() => ({ groups: [], rows: [] }));
      const text = await tail().catch(() => "");
      const promptType = blocked(text) ?? null;
      console.error(JSON.stringify({ step, agent: brief(await agent()), groups: groups.length,
        rows: rows.map(r => ({
          promptMatched: r.prompt === question,
          state: r.task?.state ?? null,
          excerptHasDistinctReply: isDistinctReply(r.task?.result_excerpt),
          hasConversation: Boolean(r.conversation_id),
        })),
        promptVisible: promptType,
        hookPermissionRequired: promptType === "hook_trust" }));
      throw error;
    }
    assert.equal(final.rows.length, 1, "exactly one input history entry");
    assert.ok(final.row.conversation_id, "entry bound to a Codex conversation");
    assert.ok(isDistinctReply(final.row.task.result_excerpt), "result_excerpt contains distinct reply");
    console.log(JSON.stringify({
      step: "rpc",
      rpcEntries: final.rows.length,
      promptMatched: final.row.prompt === question,
      taskState: final.row.task.state,
      resultHasDistinctReply: isDistinctReply(final.row.task.result_excerpt),
      hasConversationId: Boolean(final.row.conversation_id),
      workReplyHasDistinctReply: isDistinctReply(final.a.work_reply ?? final.a.work_excerpt ?? ""),
      agent: brief(final.a),
    }));

    step = "ui";
    await page.eval("if(state.rightCollapsed) toggleNotificationPanel()");
    const opened = await page.eval(`(async()=>{for(const b of document.querySelectorAll('#activityPicker button')){b.click();await new Promise(r=>setTimeout(r,200));const v=document.querySelector('section.input-history');if(v&&!v.hidden)return true;}return false;})()`);
    assert.ok(opened, "input history view opened");
    await page.eval("document.querySelectorAll('section.input-history .notice-view-tabs button')[1]?.click()");
    await until(() => page.eval("document.querySelectorAll('section.input-history .input-history-card').length>0"), "history card", 20000);
    await page.eval("(()=>{const c=document.querySelector('section.input-history .input-history-card');if(c&&!c.open)c.querySelector('summary')?.click();})()");
    await until(() => page.eval("Boolean(document.querySelector('section.input-history .input-history-entry details summary'))"), "entry summary", 20000);
    await page.eval("(()=>{const d=document.querySelector('section.input-history .input-history-entry details');if(d&&!d.open)d.querySelector('summary')?.click();})()");
    await new Promise(r => setTimeout(r, 1000));
    const sel = "section.input-history .input-history-entry";
    const uiCheck = await until(async () => page.eval(`(()=>{
      const panel = document.querySelector('section.input-history');
      if (!panel) return null;
      const entries = Array.from(document.querySelectorAll(${JSON.stringify(sel)}));
      if (entries.length !== 1) return null;
      const entry = entries[0];
      const expanded = Boolean(
        panel.querySelector('.input-history-card')?.open &&
        entry.querySelector('details')?.open
      );
      if (!expanded) return null;
      const badge = entry.querySelector('[data-task-state="ended"]');
      const excerpt = entry.querySelector('pre.input-history-result');
      if (!badge || !excerpt) return null;
      const text = (excerpt.textContent || "").trim();
      const r = excerpt.getBoundingClientRect();
      const style = getComputedStyle(excerpt);
      const visible = r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      const matches = text === ${JSON.stringify(answer)};
      const clipRect = panel.getBoundingClientRect();
      if (!visible || !matches || clipRect.width <= 0 || clipRect.height <= 0) return null;
      return {
        uiEntries: entries.length,
        expanded,
        ended: true,
        visible,
        textMatched: matches,
        clip: {
          x: Math.max(0, Math.floor(clipRect.x)),
          y: Math.max(0, Math.floor(clipRect.y)),
          width: Math.ceil(clipRect.width),
          height: Math.ceil(clipRect.height),
          scale: 1
        }
      };
    })()`), "expanded entry with ended badge and exact pre.input-history-result answer", 20000);
    assert.equal(uiCheck.uiEntries, 1, "one UI entry");
    assert.ok(uiCheck.expanded, "history card and entry details must be expanded");
    assert.ok(uiCheck.ended && uiCheck.visible && uiCheck.textMatched, "ended badge and visible exact result must match");
    await page.eval("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const png = await page.request("Page.captureScreenshot", { format: "png", clip: uiCheck.clip });
    const shot = path.resolve(__dirname, "../../../artifacts/task-history/codex-panel.png");
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    fs.writeFileSync(shot, Buffer.from(png.data, "base64"));
    console.log(JSON.stringify({
      step: "ui",
      uiEntries: uiCheck.uiEntries,
      uiExpanded: uiCheck.expanded,
      uiEndedBadge: uiCheck.ended,
      uiExcerptVisible: uiCheck.visible,
      uiExactAnswerMatch: uiCheck.textMatched,
      clip: uiCheck.clip,
      capture: shot
    }));
  } catch (error) {
    console.error(JSON.stringify({ failedAt: step }));
    throw error;
  } finally {
    if (page) await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(() => {});
    page?.close(); child.kill();
  }
}
main().catch(e => { console.error(e.message || e); process.exitCode = 1; });
