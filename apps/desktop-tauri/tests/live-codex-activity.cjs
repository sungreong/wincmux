const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { connect, portNumber, until } = require("./benchmark.cjs");

async function main() {
  const cwd = process.argv[2];
  if (!cwd || !fs.existsSync(path.join(cwd, ".codex/hooks.json"))) {
    throw Error("Pass a workspace with registered and approved Codex hooks.");
  }
  const exe = process.env.WINCMUX_ACTIVITY_TEST_EXE || path.resolve(__dirname, "../src-tauri/target/release/wincmux-tauri.exe");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-live-codex-"));
  const port = await portNumber();
  const child = spawn(exe, ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
    ...process.env, WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wincmux-live-"+randomUUID(),
    WINCMUX_TAURI_DATA_DIR: path.join(temp,"data"), WEBVIEW2_USER_DATA_FOLDER: path.join(temp,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port="+port+" --remote-debugging-address=127.0.0.1"
  }});
  let page;
  try {
    page = await connect(port, child);
    await until(()=>page.eval("typeof state !== 'undefined' && state.bootstrapReady"),"bootstrap");
    const rpc=(method,params)=>page.eval("rpc("+JSON.stringify(method)+","+JSON.stringify(params)+")");
    const {workspace}=await rpc("workspace.create",{name:"Codex live verification",path:cwd,backend:"custom"});
    await page.eval("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(workspace.id)+"))");
    const sid=await page.eval("startShellCommandForPane(state.selectedPaneId,'codex',{silent:true})");
    const agent=async()=>(await rpc("agent.list",{})).items.find(row=>row.session_id===sid);
    await until(async()=>(await rpc("session.tail",{session_id:sid})).output.includes("for shortcuts"),"real Codex composer",60000);
    const marker="WINCMUX-"+randomUUID().slice(0,8);
    await rpc("session.write",{session_id:sid,data:"Reply only "+marker+". Do not use tools."});
    await until(async()=>(await rpc("session.tail",{session_id:sid})).output.includes(marker),"composer echoed input");
    await new Promise(r=>setTimeout(r,500));
    await rpc("session.write",{session_id:sid,data:"\r"});
    try {
      await until(async()=>{const a=await agent();return a?.hook.last_event==="Stop" && a.work_excerpt?.includes(marker);},"real Codex Stop and result",90000);
    } catch (error) {
      const a = await agent();
      console.error("Last hook", a.hook.last_event, "Result", a.work_excerpt);
      throw error;
    }
    const result=await agent();
    assert.ok(result.conversation_id);
    await page.eval("if(state.rightCollapsed) toggleNotificationPanel(); document.querySelector('#activityPicker button').click()");
    await until(()=>page.eval("Array.from(document.querySelectorAll('#activityList article')).some(c=>c.textContent.includes("+JSON.stringify(marker)+") && c.querySelector('[data-app-id]')?.title.includes("+JSON.stringify(result.conversation_id)+"))"),"matching result and desktop button");
    if (process.argv.includes("--history")) {
      const next = "SECOND-"+randomUUID().slice(0,8);
      const prompt = "Reply only "+next+". Do not use tools.";
      await rpc("session.write",{session_id:sid,data:prompt});
      await until(async()=>(await rpc("session.tail",{session_id:sid})).output.includes(next),"second input");
      await new Promise(r=>setTimeout(r,500));
      await rpc("session.write",{session_id:sid,data:"\r"});
      await until(async()=>(await rpc("activity.history",{workspace_id:workspace.id})).items.some(x=>x.result?.includes(next)),"second completion",90000);
      await rpc("session.close",{session_id:sid});
      await rpc("notify.clear",{workspace_id:workspace.id});
      await page.eval("Array.from(document.querySelectorAll('#activityPicker button')).find(b=>b.textContent==='완료 이력').click()");
      const entries = await until(async()=>{
        const rows = await page.eval("Array.from(document.querySelectorAll('.task-history article'),n=>n.textContent)");
        return rows.length >= 2 && rows;
      },"closed pane history");
      assert.equal(entries.length,2,"startup prompt is not a completed task");
      assert.ok(entries[0].includes(prompt) && entries[0].includes(next));
      assert.ok(entries[1].includes(marker));
      const history = (await rpc("activity.history",{workspace_id:workspace.id})).items;
      assert.deepEqual(history.filter(r=>r.agent==="codex").map(r=>r.result),[next,marker]);
      const other = (await rpc("workspace.create",{name:"Other project",path:cwd,backend:"custom"})).workspace;
      await rpc("notify.push",{workspace_id:other.id,kind:"task_done",title:"Completed",body:"other project result"});
      await page.eval("document.querySelector('.task-scope [data-value=all]').click()");
      await until(()=>page.eval("document.querySelector('.task-history').textContent.includes('other project result')"),"all-workspace history");
      await page.eval("document.querySelector('.task-scope [data-value=current]').click()");
      await until(()=>page.eval("document.querySelectorAll('.task-history article').length===2"),"selected workspace only");
      const png = await page.request("Page.captureScreenshot",{format:"png"});
      const shot = path.join(temp,"task-history.png");
      fs.writeFileSync(shot,Buffer.from(png.data,"base64"));
      console.log("Closed terminal history", shot);
    }
    if (process.argv.includes("--open-desktop")) {
      await page.eval("document.querySelector('#teamMode').click()");
      const action="document.querySelector('.team-identity [data-team-key$=app]')";
      await until(()=>page.eval(action+" && !"+action+".disabled"),"Codex team app action");
      await page.eval(action+".click()");
      const notice=await until(()=>page.eval("document.querySelector('#teamView [role=status]')?.textContent"),"Windows thread link result");
      assert.match(notice,/열기를 요청|open request sent/i);
    }
    console.log(JSON.stringify({hookCount:result.hook.count,conversationId:result.conversation_id,result:result.work_excerpt}));
  } finally {
    if(page) await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});
    page?.close();child.kill();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
