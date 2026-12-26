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
    const workspace = (await rpc('workspace.create', { name:process.argv.includes('--summary')?'알림 테스트':'Notification restore', path:project, backend:'custom' })).workspace.id;
    await cdp.eval(`loadWorkspaces().then(()=>switchWorkspace(${JSON.stringify(workspace)}))`);
    await cdp.eval(`document.querySelector(".group-add").click(); const form=document.querySelector(".group-create-inline");form.querySelector("input").value=${JSON.stringify(process.argv.includes("--summary")?"개발":"Restore group")};form.requestSubmit()`);
    const group = await until(() => cdp.eval('paneGroupById(state.selectedGroupId)?.name==='+JSON.stringify(process.argv.includes('--summary')?'개발':'Restore group')+' && state.selectedGroupId'), 'custom group');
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
    if(process.argv.includes("--summary")){
      const ev=s=>cdp.eval(s);
      const push=async (kind,title)=>(await rpc("notify.push",{...session,kind,title,body:kind==="assistant_prompt"?"":title+" detail",dedup_key:randomUUID()})).notification;
      const first=await push("assistant_prompt","First approval");
      const latest=await push("assistant_prompt","Second approval");
      await ev("loadUnread()");
      const count=key=>ev('document.querySelector(".notice-types .nt-"+'+JSON.stringify(key)+').textContent');
      assert.match(await count("waiting"),/1/);
      assert.match(await count("done"),/3/);
      await ev('document.querySelector(".nt-bar .nt-done").click()');
      await until(()=>ev('document.querySelectorAll(".notice-matches button").length===3 && document.querySelector(".notice-matches").offsetHeight>0'),"filtered list");
      fs.mkdirSync(path.resolve(__dirname,'../../../artifacts/notification-summary'),{recursive:true});
      const capture=async(name,selector)=>{
        const rect=await ev('(()=>{const {x,y,width,height}=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x,y,width,height,scale:1}})()');
        fs.writeFileSync(path.resolve(__dirname,"../../../artifacts/notification-summary/"+name+".png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip:rect})).data,"base64"));
      };
      await capture("summary","#notificationPanel");
      await capture("toolbar",".panel-center > .toolbar");
      assert.ok(await ev('document.querySelector(".nt-bar .nt-waiting").offsetWidth > 0'), "waiting shortcut stays visible beside the notification bell");
      assert.equal(await ev('document.querySelector(".notice-matches").innerText.includes("Second approval")'),false);
      await ev('document.querySelector(".notice-types .nt-all").click()');
      await ev('document.querySelector(".nt-bar .nt-waiting").click()');
      await until(async()=>!!(await rpc("notify.get",{notification_id:latest.id})).notification.read_at,"one click jump");
      await ev("loadUnread()");
      assert.match(await count("waiting"),/0/);
      assert.equal((await rpc("notify.get",{notification_id:first.id})).notification.read_at,null);
      const failed=await push("agent_error","Failed build");
      await ev("loadUnread()");
      assert.match(await count("error"),/1/);
      await ev('document.querySelector(".notice-types .nt-error").click()');
      await until(async()=>!!(await rpc("notify.get",{notification_id:failed.id})).notification.read_at,"error jump");
      assert.equal(await ev('(()=>{const bar=document.querySelector(".panel-center > .toolbar");return bar.scrollWidth<=bar.clientWidth+1})()'),true);
      await rpc("notify.hide",{workspace_id:workspace});
      await ev('document.getElementById("noticeHidden").click()');
      const query='document.querySelector("#noticeTimelineList .notif-open")';
      await until(()=>ev(query+'?.textContent.match(/복원|Restore/)'),"hidden view");
      await ev('(()=>{const search=document.querySelector(".notice-age-filters input[type=search]");search.value="Second approval";search.dispatchEvent(new Event("input"))})()');
      await until(()=>ev('document.querySelectorAll("#noticeTimelineList article").length===1 && document.querySelector("#noticeTimelineList").innerText.includes("Second approval")'),"hidden text search");
      await ev(query+'.click()');
      await until(async()=> (await rpc("notify.history",{})).items.some(n=>n.id===latest.id),"restore only selected hidden row");
      assert.ok((await rpc("notify.history",{hidden:true})).items.some(n=>n.id===first.id));
      const split=await ev("splitPaneInternal("+JSON.stringify(pane)+",'horizontal',{autoStartIfMissing:false})");
      const secondSession=await ev("startSessionForPane("+JSON.stringify(split.second)+","+JSON.stringify({
        cmd:process.execPath,args:["-e","setInterval(()=>{},1000)"],cwd:project,focusTerm:false
      })+")");
      await ev("selectPane("+JSON.stringify(split.second)+",{persist:false,focusTerm:false})");
      const approval=await push("assistant_prompt","변경 파일을 저장할까요?");
      const other=await rpc("notify.push",{...session,session_id:secondSession,kind:"assistant_prompt",title:"테스트를 실행할까요?",dedup_key:randomUUID()});
      await ev("loadUnread()");
      assert.match(await count("waiting"),/2/);
      await ev('document.querySelector(".notice-types .nt-waiting").click()');
      await until(()=>ev('document.querySelectorAll(".notice-matches button").length===2'),"two waiting sessions");
      await capture("waiting","#notificationPanel");
      await ev("document.querySelector("+JSON.stringify('.notice-matches [data-notice-id="'+approval.id+'"]')+").click()");
      await until(()=>ev("state.paneSessions[state.selectedPaneId]==="+JSON.stringify(sid)),"select correct pane");
      await until(async()=>!!(await rpc("notify.get",{notification_id:approval.id})).notification.read_at,"read chosen item");
      assert.equal((await rpc("notify.get",{notification_id:other.notification.id})).notification.read_at,null);
      console.log("Notification counts, dedup, category filter, single-target open, multi-target navigation, hidden search and individual restore verified");
      return;
    }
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
