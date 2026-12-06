const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawn} = require("node:child_process");
const {randomUUID} = require("node:crypto");
const {connect, portNumber, until} = require("./benchmark.cjs");

// Opt-in: uses a signed-in Claude CLI and a workspace with trusted WinCMux hooks.
async function main() {
  const cwd = process.argv[2];
  assert.ok(cwd && fs.existsSync(path.join(cwd,".claude","settings.local.json")));
  const executable = process.env.WINCMUX_ACTIVITY_TEST_EXE || path.resolve(__dirname,"../src-tauri/target/release/wincmux-tauri.exe");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),"wincmux-claude-desktop-"));
  const port = await portNumber();
  const id = randomUUID();
  const marker = "WINCMUX-"+id.slice(0,8);
  const child = spawn(executable,["--benchmark-hidden"],{windowsHide:true,stdio:"ignore",env:{
    ...process.env, WINCMUX_TAURI_PIPE:"\\\\.\\pipe\\wincmux-desktop-"+id,
    WINCMUX_TAURI_DATA_DIR:path.join(temp,"data"),WEBVIEW2_USER_DATA_FOLDER:path.join(temp,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port+" --remote-debugging-address=127.0.0.1"
  }});
  let page;
  try {
    page=await connect(port,child);
    await until(()=>page.eval("typeof state !== 'undefined' && state.bootstrapReady"),"bootstrap");
    const rpc=(m,p)=>page.eval("rpc("+JSON.stringify(m)+","+JSON.stringify(p)+")");
    const {workspace}=await rpc("workspace.create",{name:"Claude Desktop check",path:cwd,backend:"custom"});
    await page.eval("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(workspace.id)+"))");
    const sid=await page.eval("startShellCommandForPane(state.selectedPaneId,'claude --session-id "+id+"',{silent:true})");
    const screen=()=>rpc("session.screen_text",{session_id:sid});
    const write=data=>rpc("session.write",{session_id:sid,data});
    const agent=async()=>(await rpc("agent.list",{})).items.find(row=>row.session_id===sid);
    await until(async()=>(await screen()).lines.some(l=>l.includes("❯")),"Claude composer",60000);
    await write("\x1b[200~Reply only "+marker+". Do not use tools.\x1b[201~\r");
    await until(async()=>{const a=await agent();return a?.conversation_id===id && a.hook.last_event==="Stop" && a.work_excerpt.includes(marker);},"completed real turn",90000);
    if (process.argv.includes("--team")) {
      await page.eval("document.querySelector('#teamMode').click()");
      await until(()=>page.eval("document.querySelector('.team-detail')?.textContent.includes("+JSON.stringify(marker)+")"),"first Claude answer in team list");
      const next = "NEXT-" + randomUUID().slice(0,8);
      await write("\x1b[200~Reply only "+next+". Do not use tools.\x1b[201~\r");
      await until(()=>page.eval("document.querySelector('.team-detail')?.textContent.trim()==="+JSON.stringify(next)),"second Claude answer in team list",90000);
      const history = await rpc("activity.history",{workspace_id:workspace.id});
      assert.deepEqual(history.items.slice(0,2).map(row=>row.result),[next,marker]);
      console.log("Live Claude Code returned two separate results in the same pane.");
      return;
    }
    await page.eval("if(state.rightCollapsed) toggleNotificationPanel(); document.querySelector('#activityPicker button').click()");
    const button="document.querySelector('#activityList [data-app-id]')";
    await until(()=>page.eval(button+"?.title.includes("+JSON.stringify(id)+")"),"matching card");
    await write("draft");
    await until(async()=>(await screen()).lines.some(l=>l.includes("❯") && l.includes("draft")),"draft visible");
    await page.eval(button+".click()");
    await until(()=>page.eval("document.querySelector('#activityList .activity-recovery')?.textContent.includes('입력칸')"),"draft protected");
    await write("\x7f".repeat(5));
    await until(async()=>(await agent()).terminal_prompt_empty,"empty composer");
    await page.eval(button+".click()");
    await until(async()=>{const s=await screen();return s.lines.some(l=>l.includes("Opening this session in Claude Desktop")) && s.lines.some(l=>l.includes(id));},"same Claude confirmed Desktop handoff",45000);
    console.log(JSON.stringify({conversation:id, reply:marker, draftProtected:true, desktopHandoff:true}));
  } finally {
    if(page) await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});
    page?.close();child.kill();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
