const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { until, portNumber, connect } = require('./benchmark.cjs');

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-notification-restore-'));
  const project = path.join(temp, 'project');
  const data = path.join(temp, 'data');
  const profile = randomUUID(), conversation = randomUUID();
  const records = path.join(data, 'accounts', 'claude', profile, 'projects', 'fixture');
  const command = path.join(temp, 'claude-fixture.cmd');
  fs.mkdirSync(records, { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(records, conversation + '.jsonl'), JSON.stringify({
    type: 'user', cwd: project, sessionId: conversation, message: { content: 'Notification restore fixture' }
  }) + '\n');
  fs.writeFileSync(command, '@echo off\r\necho RESUMED:%*\r\necho PROFILE:%CLAUDE_CONFIG_DIR%\r\n');
  const executable = process.env.WINCMUX_VIEWER_TEST_EXE || path.join(__dirname, '../src-tauri/target/release/wincmux-tauri.exe');
  const pipe = '\\\\.\\pipe\\wincmux-notification-restore-' + randomUUID();
  let app, cdp;
  async function launch() {
    const port = await portNumber();
    app = spawn(executable, ['--benchmark-hidden'], { windowsHide:true, stdio:'ignore', env:{
      ...process.env, WINCMUX_TAURI_DATA_DIR:data, WINCMUX_TAURI_PIPE:pipe,
      CLAUDE_CONFIG_DIR:path.join(temp,'default-claude'), CODEX_HOME:path.join(temp,'default-codex'),
      WEBVIEW2_USER_DATA_FOLDER:path.join(temp,'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port
    } });
    cdp = await connect(port, app);
    await until(() => cdp.eval('typeof state!=="undefined" && state.bootstrapReady'), 'app initialized');
    const fixture = "function global:claude { & '" + command.replaceAll("'", "''") + "' @args }; ";
    await cdp.eval(`(() => {
      window.wincmuxHookRegistration.promptForLaunch = async () => "fallback";
      const shellArgs = overlayShellArgs;
      overlayShellArgs = (shell, command) => shellArgs(shell, ${JSON.stringify(fixture)} + command);
    })()`);
  }
  const rpc = (method, args={}) => cdp.eval(`rpc(${JSON.stringify(method)},${JSON.stringify(args)})`);
  const clickHistory = notice => cdp.eval(`document.querySelector(${JSON.stringify('#noticeTimelineList [data-notice-id="' + notice.id + '"] .notif-open')}).click()`);
  const historySelector = notice => '#noticeTimelineList [data-notice-id="' + notice.id + '"] .notif-open';
  async function historyReady(notice, pattern) {
    await until(() => cdp.eval(`${pattern}.test(document.querySelector(${JSON.stringify(historySelector(notice))})?.textContent)`), 'history action for ' + notice.title);
  }
  try {
    await launch();
    const workspace = (await rpc('workspace.create', { name:'Notification restore', path:project, backend:'custom' })).workspace.id;
    await cdp.eval(`loadWorkspaces().then(()=>switchWorkspace(${JSON.stringify(workspace)}))`);
    await cdp.eval(`document.querySelector(".group-add").click(); const form=document.querySelector(".group-create-inline");form.querySelector("input").value="Restore group";form.requestSubmit()`);
    const group = await until(() => cdp.eval('paneGroupById(state.selectedGroupId)?.name==="Restore group" && state.selectedGroupId'), 'custom group');
    const pane = await cdp.eval(`prepareTerminalInGroup(${JSON.stringify(group)})`);
    const sid = await cdp.eval(`startSessionForPane(${JSON.stringify(pane)},${JSON.stringify({
      cmd:process.execPath, args:['-e','console.log("ORIGINAL");setInterval(()=>{},1000)'], cwd:project
    })})`);
    const session = { workspace_id:workspace, session_id:sid, kind:'task_done' };
    const saved = (await rpc('notify.push', { ...session, title:'Saved conversation',
      resume_context:{ provider:'claude', id:conversation, profile_id:profile } })).notification;
    const legacy = (await rpc('notify.push', { ...session, title:'Older notification' })).notification;
    const missing = (await rpc('notify.push', { ...session, title:'Missing conversation',
      resume_context:{ provider:'claude', id:randomUUID(), profile_id:profile } })).notification;
    await cdp.eval('document.getElementById("noticeTimeline").click()');
    await historyReady(saved, '/터미널로 이동|Go to terminal/');
    await clickHistory(saved);
    await until(async () => (await rpc('notify.get', {notification_id:saved.id})).notification.read_at, 'live notification opens its terminal');
    const originalRuntime = await rpc('runtime.info');
    await rpc('runtime.shutdown_all', {confirmed:true}).catch(() => {});
    cdp.close(); cdp = null;
    await until(() => app.exitCode !== null || app.signalCode !== null, 'isolated app shuts down');
    await until(() => {try {process.kill(originalRuntime.pid,0);return false;} catch {return true;}}, 'old core exits');
    await launch();
    assert.notEqual((await rpc('runtime.info')).instance_id, originalRuntime.instance_id);
    assert.equal((await rpc('runtime.info')).terminal_count, 0, 'nothing restarts automatically');
    await until(() => cdp.eval(`state.selectedGroupId===${JSON.stringify(group)}
      && state.dormantPaneSessions[${JSON.stringify(pane)}]?.session_id===${JSON.stringify(sid)}
      && state.paneViews.has(${JSON.stringify(pane)})`), 'stopped pane reopened in original group');
    await cdp.eval('if (document.getElementById("noticeTimelineList").hidden) document.getElementById("noticeTimeline").click()');
    await historyReady(legacy, '/대화 이력 열기|Open conversation history/');
    await clickHistory(legacy);
    await until(() => cdp.eval('document.getElementById("conversationDialog")?.open'), 'legacy alert opens conversation list');
    assert.equal((await rpc('runtime.info')).terminal_count, 0);
    await cdp.eval('document.getElementById("conversationDialog").close()');
    await historyReady(missing, '/대화 재개|Resume conversation/');
    await clickHistory(missing);
    await until(() => cdp.eval('document.getElementById("conversationDialog")?.open'), 'missing saved transcript falls back to the conversation list');
    assert.equal((await rpc('runtime.info')).terminal_count, 0, 'missing transcript does not launch a CLI');
    await cdp.eval('document.getElementById("conversationDialog").close()');
    await historyReady(saved, '/대화 재개|Resume conversation/');
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
      const shot = await cdp.request('Page.captureScreenshot', {format:'png',fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'notifications-after-restart.png'),Buffer.from(shot.data,'base64'));
    }
    await clickHistory(saved);
    const resumed = await until(() => cdp.eval(`state.paneSessions[${JSON.stringify(pane)}]`), 'resume uses the stopped pane');
    await until(async () => {
      const result = await rpc('session.tail', {session_id:resumed});
      return result.output.includes('RESUMED:--resume ' + conversation) && result.output.includes(profile);
    }, 'exact transcript and original account launched together');
    await historyReady(saved, '/터미널로 이동|Go to terminal/');
    await clickHistory(saved);
    await until(() => cdp.eval(`state.paneSessions[state.selectedPaneId] === ${JSON.stringify(resumed)}`), 'same alert points to the resumed terminal');
    assert.equal((await rpc('runtime.info')).terminal_count, 1, 'reopening the alert does not launch another terminal');
    const runningCore = (await rpc('runtime.info')).instance_id;
    await cdp.eval('window.__TAURI__.window.getCurrentWindow().close()').catch(() => {});
    cdp.close(); cdp = null;
    await until(() => app.exitCode !== null || app.signalCode !== null, 'only the UI closes');
    await launch();
    assert.equal((await rpc('runtime.info')).instance_id, runningCore);
    await cdp.eval('if (document.getElementById("noticeTimelineList").hidden) document.getElementById("noticeTimeline").click()');
    await historyReady(saved, '/터미널로 이동|Go to terminal/');
    await clickHistory(saved);
    assert.equal((await rpc('runtime.info')).terminal_count, 1, 'the association survives restarting the UI');
    console.log('Notification history restored the stopped group, fell back for old/missing records, and resumed and reused the original profile and conversation.');
  } finally {
    if (cdp) { await rpc('runtime.shutdown_all',{confirmed:true}).catch(()=>{}); cdp.close(); }
    if (app?.exitCode === null) app.kill();
  }
}
run().catch(error => { console.error(error); process.exitCode=1; });
