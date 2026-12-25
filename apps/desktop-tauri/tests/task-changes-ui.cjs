// Real local runtime and WebView, deterministic CLI hook fixture and disposable Git repository.
const assert = require('node:assert/strict');
const {spawn, execFileSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {connect, portNumber, until} = require('./benchmark.cjs');
const hidden = require('./check-hidden-window.cjs');
async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'wmx-review-ui-'));
  const cwd = path.join(temp,'repo');
  fs.mkdirSync(cwd);
  execFileSync('git',['init','-q',cwd],{windowsHide:true});
  const write = n => fs.writeFileSync(path.join(cwd,'auth.ts'),'export const expiry = '+n+';\n');
  write(10);
  const git = (...args) => execFileSync('git',args,{cwd,windowsHide:true,encoding:'utf8'}).trim();
  git('config','core.autocrlf','false');
  git('add','auth.ts');
  git('-c','user.name=fixture','-c','user.email=fixture@invalid','commit','--no-gpg-sign','-qm','fixture');
  const debug = path.resolve(__dirname,'../src-tauri/target/debug');
  const port = await portNumber();
  const child = spawn(path.join(debug,'wincmux-tauri.exe'),['--benchmark-hidden'],{
    stdio:'ignore', windowsHide:true, env:{...process.env,
      WINCMUX_TAURI_PIPE:'\\\\.\\pipe\\wmx-review-ui-'+randomUUID(),
      WINCMUX_TAURI_DATA_DIR:path.join(temp,'data'),
      WINCMUX_TEST_CORE_EXE:path.join(debug,'wincmux-core.exe'),
      WINCMUX_TEST_CONVERSATION_ID:randomUUID(),
      WEBVIEW2_USER_DATA_FOLDER:path.join(temp,'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port+' --remote-debugging-address=127.0.0.1'
    }});
  let page;
  try {
    page = await connect(port,child);
    const ev = s => page.eval(s);
    const rpc = (m,p={}) => ev('rpc('+JSON.stringify(m)+','+JSON.stringify(p)+')');
    const wait = (s,label) => until(()=>ev(s),label,15000);
    const click = async selector => {
      const q = 'document.querySelector('+JSON.stringify(selector)+')';
      await wait(q+'?.getClientRects().length && !'+q+'.disabled',selector);
      await ev(q+'.click()');
    };
    await wait('typeof state !== "undefined" && state.bootstrapReady','bootstrap');
    await hidden(page,child);
    const info = await rpc('runtime.info');
    assert.ok(info.data_directory.includes(path.basename(temp)));
    const {workspace} = await rpc('workspace.create',{name:'Review fixture',path:cwd,backend:'custom'});
    const ws = workspace.id;
    await ev('loadWorkspaces().then(()=>switchWorkspace('+JSON.stringify(ws)+'))');
    const settings = () => rpc('task_changes.settings',{workspace_id:ws});
    assert.equal((await settings()).enabled,false);
    await ev('window.wincmuxWorkspaceViewer.open("git")');
    await click('.task-changes-worktree');
    await ev('document.querySelector(".task-changes-name").value="isolated"');
    await click('.task-changes-submit');
    const pathResult='document.querySelector(".task-changes-path input")?.value';
    await wait(pathResult,'worktree folder');
    const folder=await ev(pathResult);
    assert.equal(path.resolve(folder),path.join(temp,'repo-isolated'));
    assert.equal(git('-C',folder,'branch','--show-current'),'isolated');
    assert.equal(git('-C',folder,'rev-parse','HEAD'),git('rev-parse','HEAD'));
    await click('.task-changes-cancel');
    await click('.task-changes-toggle');
    await click('dialog.workspace-confirm[open] button:first-of-type');
    assert.equal((await settings()).enabled,false);
    await click('.task-changes-toggle');
    await click('dialog.workspace-confirm[open] button:last-of-type');
    await until(async ()=>(await settings()).enabled,'enable confirmed');
    const start = {force:true, cmd:process.execPath, cwd, focusTerm:false,
      args:[path.resolve(__dirname,'agent-fixture.cjs'),'--claude','--work-report','--claude-direct','--test-edit=auth.ts']};
    const sid = await ev('startSessionForPane(state.selectedPaneId,'+JSON.stringify(start)+')');
    await until(async ()=>(await rpc('session.tail',{session_id:sid})).output.includes('AGENT_FIXTURE_READY'),'fixture');
    for(const event of ['SessionStart','UserPromptSubmit']){
      await rpc('session.write',{session_id:sid,data:'#hook:'+event+'#'});
      await until(async ()=>(await rpc('agent.list')).items.find(a=>a.session_id===sid)?.hook?.last_event===event,event);
    }
    const row = await until(async ()=>(await rpc('input_history.groups',{workspace_id:ws,session_id:sid,entries_mode:true})).items[0],'history');
    const key = {workspace_id:ws,entry_id:row.id};
    await until(async ()=>(await rpc('task_changes.list',key)).status==='ready','initial snapshot');
    write(20);
    await rpc('session.write',{session_id:sid,data:'#hook:PostToolUse#'});
    await until(async ()=>(await rpc('task_changes.list', key)).files[0]?.evidence==='edit_event','edit signal');
    await ev('if(state.rightCollapsed) toggleNotificationPanel()');
    await ev('[...document.querySelectorAll("#activityPicker button")].find(b=>b.title===window.wincmuxI18n.t("Sent inputs")).click()');
    await ev('document.querySelectorAll("section.input-history .notice-view-tabs button")[0]?.click()');
    await new Promise(resolve=>setTimeout(resolve,1200));
    for(const sel of ['.input-history-card','.input-history-entry details']){
      await wait('!!document.querySelector("section.input-history '+sel+'")',sel);
      await ev('(()=>{const d=document.querySelector("section.input-history '+sel+'"); if(!d.open)d.querySelector("summary").click()})()');
    }
    await click('.task-changes-open');
    await click('.task-changes-file');
    assert.equal(await ev('document.querySelectorAll(".task-changes-badge").length'),1);
    assert.equal(await ev('document.querySelector(".task-changes-summary .task-changes-added").textContent'),'+1');
    const diff = 'document.querySelector(".workspace-viewer-diff")?.textContent';
    await wait(diff+'?.includes("expiry = 20")','current change');
    assert.match(await ev(diff),/expiry = 10/);
    write(30);
    await click('.task-changes-review');
    await wait('!document.querySelector(".task-changes-review").disabled','review acknowledged');
    await click('.task-changes-since');
    await click('.task-changes-file');
    await wait(diff+'?.includes("expiry = 30")','only new changes');
    assert.match(await ev(diff),/expiry = 20/);
    assert.doesNotMatch(await ev(diff),/expiry = 10/);
    assert.equal(await ev('!!document.querySelector(".task-changes-restore")'),false);
    await click('.task-changes-request');
    const preview=await ev('document.querySelector(".transfer-preview pre").textContent');
    assert.match(preview,/auth\.ts/);
    assert.match(preview,/expiry = 20/);
    assert.match(preview,/expiry = 30/);
    assert.doesNotMatch(preview,/expiry = 10/);
    await ev('document.querySelector("dialog.selection-transfer").close()');
    await hidden(page,child);
    const shot = await page.request('Page.captureScreenshot',{format:'png'});
    const dir = path.resolve(__dirname,'../../../artifacts/task-history');
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'review-active.png'),Buffer.from(shot.data,'base64'));
    await rpc('session.write',{session_id:sid,data:'#hook:Stop#'});
    await until(async ()=>{const v=await rpc('task_changes.list',key); return v.status==='ready'&&!v.active;},'frozen task');
    await click('#viewerRefresh');
    await click('.task-changes-restore');
    write(40);
    await click('.task-changes-submit');
    await wait('document.querySelector(".task-changes-dialog-error")?.textContent','later changes protected');
    const read = file=>fs.readFileSync(file,'utf8');
    assert.match(read(path.join(cwd,'auth.ts')),/expiry = 40/);
    write(30);
    await click('.task-changes-submit');
    await wait(pathResult,'restore backup');
    assert.match(read(await ev(pathResult)),/expiry = 30/);
    assert.match(read(path.join(cwd,'auth.ts')),/expiry = 20/);
    await click('.task-changes-cancel');
    const panes = await ev('splitPaneInternal(state.selectedPaneId,"horizontal",{autoStartIfMissing:false})');
    const reviewer = await ev('startSessionForPane('+JSON.stringify(panes.second)+','+JSON.stringify(start)+')');
    await until(async ()=>(await rpc('session.tail',{session_id:reviewer})).output.includes('AGENT_FIXTURE_READY'),'reviewer');
    await rpc('session.write',{session_id:reviewer,data:'#hook:SessionStart#'});
    await until(async ()=>(await rpc('agent.list')).items.find(a=>a.session_id===reviewer)?.hook?.active,'reviewer hook');
    await ev('loadAgentStates(true).then(()=>selectPane('+JSON.stringify(panes.second)+',{focusTerm:false}))');
    await wait('window.wincmuxInput.current()?.editor?.isConnected','draft ready');
    await ev('(()=>{const e=window.wincmuxInput.current().editor; e.value="existing draft"; e.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await ev('window.wincmuxWorkspaceViewer.openTaskChanges('+JSON.stringify(ws)+','+row.id+')');
    await click('.task-changes-file');
    await click('.task-changes-request');
    await click('.transfer-targets button');
    await wait('!document.querySelector("dialog.selection-transfer[open]")','draft inserted');
    const draft = await ev('window.wincmuxInput.current().editor.value');
    assert.match(draft,/^existing draft/);
    assert.match(draft,/auth\.ts/);
    assert.match(draft,/expiry = 30/);
    assert.doesNotMatch((await rpc('session.tail',{session_id:reviewer})).output,/RECEIVED:/);
    await click('.task-changes-back');
    await click('.task-changes-toggle');
    await click('dialog.workspace-confirm[open] button:last-of-type');
    await until(async ()=>!(await settings()).enabled,'disable confirmed');
    console.log('OK: worktree, diff, review, Stop, restore conflict, backup, draft without submission, disable');
  } finally {
    if(page) await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});
    page?.close();
    child.kill();
    try { fs.rmSync(temp,{recursive:true,force:true,maxRetries:5}); } catch { console.warn('Temporary directory still locked'); }
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
