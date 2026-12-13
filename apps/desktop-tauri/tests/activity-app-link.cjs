const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, connect, portNumber } = require("./benchmark.cjs");

async function run() {
  const executable = process.env.WINCMUX_ACTIVITY_TEST_EXE || path.resolve(__dirname, "../src-tauri/target/release/wincmux-tauri.exe");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-app-link-"));
  const port = await portNumber();
  const id = randomUUID();
  const logs = path.join(temp, ".claude/projects/test");
  const cwd = path.join(temp, "workspace");
  for (const folder of [logs, cwd]) fs.mkdirSync(folder, {recursive:true});
  const live=process.argv.includes("--live-claude");
  if(live) {
    const marker="WINCMUX-"+id.slice(0,8);
    const reply=require("node:child_process").execFileSync("claude.exe",["-p","--session-id",id,"Reply only "+marker+". Do not use tools."],{cwd,encoding:"utf8",timeout:90000,windowsHide:true});
    assert.ok(reply.includes(marker),"real Claude conversation created");
  } else fs.writeFileSync(path.join(logs, id + ".jsonl"), JSON.stringify({type:"user",sessionId:id,cwd,message:{content:"test"}}));
  const child = spawn(executable, ["--benchmark-hidden"], {windowsHide:true, stdio:"ignore", env:{
    ...process.env, ...(live ? {} : {CLAUDE_CONFIG_DIR:path.join(temp,".claude")}),
    WINCMUX_TEST_CORE_EXE:path.join(path.dirname(executable),"wincmux-core.exe"),
    WINCMUX_TEST_CONVERSATION_ID:id, WINCMUX_TAURI_DATA_DIR:path.join(temp,"data"),
    WINCMUX_TAURI_PIPE:"\\\\.\\pipe\\wincmux-link-"+id, WEBVIEW2_USER_DATA_FOLDER:path.join(temp,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port+" --remote-debugging-address=127.0.0.1"
  }});
  let page;
  try {
    page=await connect(port, child);
    await until(()=>page.eval("typeof state !== 'undefined' && state.bootstrapReady"),"bootstrap");
    const workspace=await page.eval("rpc('workspace.create',"+JSON.stringify({name:"Desktop handoff", path:cwd, backend:"custom"})+").then(r=>r.workspace.id)");
    await page.eval("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(workspace)+"))");
    const pane=await page.eval("state.selectedPaneId || state.paneViews.keys().next().value");
    const params={force:true,cmd:process.execPath,args:[path.join(__dirname,"agent-fixture.cjs"),"--claude","--work-report"],cwd,focusTerm:false};
    const sid=await page.eval("startSessionForPane("+JSON.stringify(pane)+","+JSON.stringify(params)+")");
    const rpc=(method,params)=>page.eval("rpc("+JSON.stringify(method)+","+JSON.stringify({session_id:sid,...params})+")");
    await until(async()=>(await rpc("session.tail",{})).output.includes("AGENT_FIXTURE_READY"),"PTY ready");
    // Model a detected Codex process awaiting its first hook, using the real workspace and hook installer.
    await page.eval(`if(state.rightCollapsed) toggleNotificationPanel();
      document.querySelector('#activityPicker button').click();
      applyAgentState({...state.agentStates.get(${JSON.stringify(sid)}),session_id:${JSON.stringify(sid)},workspace_id:${JSON.stringify(workspace)},agent_process_provider:'codex',work_provider:null,state:'idle',hook:{received:false}});
      window.refreshLocalActivity();`);
    await until(()=>page.eval("!!document.querySelector('#activityList [data-setup-id]')"),"unregistered Codex hook");
    await page.eval("document.querySelector('#activityList [data-setup-id]').click()");
    await until(()=>page.eval("document.querySelector('#workspaceHookDialog').open"),"activity opens hook registration");
    assert.equal(await page.eval("document.querySelector('#workspaceViewer').hidden"),true);
    await page.eval("document.querySelector('#workspaceHookRegister').click()");
    const feedback = "document.querySelector('.activity-recovery[role=status]')";
    await until(()=>page.eval(feedback+"?.textContent.includes('훅 등록됨') && !document.querySelector('[data-setup-id]')"),"Codex approval guidance");
    const hookFile = path.join(cwd,".codex","hooks.json");
    assert.ok(JSON.parse(fs.readFileSync(hookFile,"utf8")).hooks.Stop.length);
    for (const event of ["SessionStart","Stop","SessionEnd"]) {
      await rpc("session.write",{data:"#hook:"+event+"#"});
      await until(async()=>(await rpc("session.tail",{})).output.includes("HOOK_EXIT:"+event+":0"),event);
    }
    await page.eval("if(state.rightCollapsed) toggleNotificationPanel(); document.querySelector('#activityPicker button').click()");
    await until(()=>page.eval("!!document.querySelector('#activityList [data-app-id]')"),"app action");
    const button=await page.eval("document.querySelector('#activityList [data-app-id]').title");
    assert.ok(button.includes(id),"hook conversation in the button");
    if(live) {
      await page.eval("document.querySelector('#teamMode').click()");
      const app="document.querySelector('.team-identity button[data-team-key$=app]')";
      await until(()=>page.eval(app+" && !"+app+".disabled"),"team conversation button");
      await page.eval(app+".click()");
      const response=await until(()=>page.eval("document.querySelector('#teamView [role=status]')?.textContent"),"Claude native handoff",65000);
      assert.match(response,/열기를 요청|open request sent/i);
      console.log("Native Claude team handoff accepted, marker WINCMUX-"+id.slice(0,8));
      return;
    }
    await page.eval("document.querySelector('#activityList [data-app-id]').click()");
    await until(()=>page.eval("document.querySelector('.activity-recovery[role=status]').textContent.includes('연결 실패') || document.querySelector('.activity-recovery[role=status]').textContent.includes('앱을 열 수 없습니다')"),"desktop failure shown next to activity controls",55000);
    const failure = await page.eval(feedback+".textContent");
    assert.match(failure,/종료 코드|설치/);
    assert.ok(await page.eval(feedback+".querySelector('button') !== null"));
    const capture = await page.request("Page.captureScreenshot",{format:"png"});
    const screenshot = path.join(temp,"activity-feedback.png");
    fs.writeFileSync(screenshot,Buffer.from(capture.data,"base64"));
    console.log(failure, screenshot);
    await page.eval(feedback+".querySelector('button').click()");
    await until(()=>page.eval("document.activeElement?.classList.contains('xterm-helper-textarea') && state.paneSessions[state.selectedPaneId] === "+JSON.stringify(sid)), "fallback focuses the same terminal");
    const stale={workspaceId:workspace,sessionId:sid,provider:"claude",conversationId:randomUUID(),accountProfiles:{}};
    assert.match(await page.eval("window.__TAURI__.core.invoke('open_activity_conversation',"+JSON.stringify(stale)+").then(()=>'',String)"),/작업이 변경/);
    console.log("Codex registration, approval guidance, inline Claude feedback, terminal fallback and stale target rejection verified.");
  } finally {
    if(page) await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});
    page?.close(); child.kill();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1});
