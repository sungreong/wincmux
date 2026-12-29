"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {randomUUID} = require("node:crypto");
const {spawn,execFileSync} = require("node:child_process");
const {setTimeout: sleep} = require("node:timers/promises");
const {until, portNumber, connect} = require("./benchmark.cjs");

async function dockerRegistration(main, port, child) {
  const container = "wincmux-builtin-" + randomUUID();
  const docker = (...args) => execFileSync("docker",args,{encoding:"utf8",windowsHide:true});
  docker("run","--pull=never","-d","--rm","--name",container,"python:3.12-slim","sleep","150");
  let remote;
  try {
    docker("exec",container,"sh","-c","mkdir -p /project/.agents/skills/wincmux-summary && echo original >/project/.agents/skills/wincmux-summary/SKILL.md");
    await main.eval('window.__TAURI__.core.invoke("open_docker_workspace")');
    remote = await connect(port,child,target=>target.url.includes("ssh-workspace.html"));
    const ev = s => remote.eval(s);
    await until(()=>ev('[...document.getElementById("container").options].some(o=>o.textContent.includes("'+container+'"))').catch(()=>false),"Docker fixture");
    await ev('var select=document.getElementById("container"); select.value=[...select.options].find(o=>o.textContent.includes("'+container+'")).value; select.dispatchEvent(new Event("change",{bubbles:true})); document.getElementById("directory").value="/project"; document.getElementById("targetForm").requestSubmit()');
    await until(()=>ev('!document.getElementById("workArea").hidden'),"Docker workspace");
    await ev('document.getElementById("workspaceSkillsBtn").click()');
    await until(()=>ev('document.querySelectorAll("[data-register-builtin]").length===6 && !document.querySelector("#workspaceSkillsDialog[aria-busy=true]")'),"Docker inventory");
    await ev('document.querySelector("[data-skill-view=builtins]").click()');
    assert.ok(await ev('document.querySelector("[data-register-builtin=wincmux-summary]").disabled'));
    await ev('document.querySelector("[data-register-builtin=wincmux-review]").click()');
    await until(()=>ev('document.querySelector("[data-register-builtin=wincmux-review]").disabled'),"Docker registration");
    assert.match(docker("exec",container,"cat","/project/.agents/skills/wincmux-review/SKILL.md"),/name: wincmux-review/);
    assert.equal(docker("exec",container,"cat","/project/.agents/skills/wincmux-summary/SKILL.md").trim(),"original");
    console.log("Docker registration and name conflict passed");
  } finally {
    if(remote){
      await remote.eval("window.__TAURI__.window.getCurrentWindow().close()",1500).catch(()=>{});
      remote.close();
    }
    docker("rm","-f",container);
  }
}

async function main() {
  assert.ok(globalThis.WebSocket,"Use Node 22+ or --experimental-websocket"); const port = await portNumber();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-builtin-"));
  const artifacts = path.resolve(__dirname, "../../../artifacts/builtin-skills");
  fs.mkdirSync(artifacts, {recursive:true});
  const exe = process.env.WINCMUX_ACTIVITY_TEST_EXE || path.resolve(__dirname, "../src-tauri/target/debug/wincmux-tauri.exe");
  const child = spawn(exe, ["--benchmark-hidden"], {windowsHide:true, stdio:"ignore", env:{
    ...process.env, WINCMUX_TEST_CORE_EXE:path.join(path.dirname(exe),"wincmux-core.exe"), LOCALAPPDATA:temp, CODEX_HOME:path.join(temp,"codex"), CLAUDE_CONFIG_DIR:path.join(temp,"claude"),
    WINCMUX_TAURI_DATA_DIR:path.join(temp,"data"), WINCMUX_TAURI_PIPE:"\\\\.\\pipe\\transfer-"+randomUUID(),
    WEBVIEW2_USER_DATA_FOLDER:path.join(temp,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-address=127.0.0.1 --remote-debugging-port="+port+" --disable-background-timer-throttling --disable-renderer-backgrounding"
  }});
  let page;
  const ev = async s => {
    try { return await page.eval(s); }
    catch (error) { throw new Error(s.slice(0,120) + " — " + error.message); }
  };
  const shot = async name => fs.writeFileSync(path.join(artifacts,name+".png"),
    Buffer.from((await page.request("Page.captureScreenshot",{format:"png"})).data,"base64"));
  try {
    const startup = setTimeout(()=>child.kill(),30000);
    try { page = await connect(port,child); } finally { clearTimeout(startup); }
    console.log("Connected to isolated WebView");
    await page.request("Runtime.enable");
    await until(()=>ev('typeof state!=="undefined" && state.bootstrapReady'),"bootstrap");
    assert.equal(await ev("window.__TAURI__.window.getCurrentWindow().isVisible()"),false);
    const ws = await ev("rpc('workspace.create',"+JSON.stringify({name:"Builtin QA",path:temp,backend:"custom"})+")");
    await ev("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(ws.workspace.id)+"))");
    const initial = await until(()=>ev("state.paneViews.keys().next().value"),"pane");
    const guarded = process.argv.includes("--guard");
    if (guarded || process.argv.includes("--transport")) {
      for (const [provider,label] of [["cursor-agent","Cursor"],["codex","Codex"],["claude","Claude Code"]]) {
        const cmd = path.join(temp,provider+".exe");
        fs.copyFileSync(process.execPath,cmd);
        const file = path.join(temp,provider+".log");
        const options = {cmd,args:[path.resolve(__dirname,"quick-request-pty.cjs"),provider,file,guarded?"blocked":"normal"],
          cwd:temp,force:true,focusTerm:false,hookPromptChecked:true};
        const sid = await ev("startSessionForPane("+JSON.stringify(initial)+","+JSON.stringify(options)+")");
        assert.ok(sid);
        await until(()=>ev("rpc('agent.list',{include_process_presence:true}).then(r=>r.items.some(x=>x.session_id==="+JSON.stringify(sid)+" && x.agent_process_provider==="+JSON.stringify(provider)+" && x.terminal_prompt_empty && x.terminal_ready))"),provider+" ready");
        await ev("loadAgentStates(true)");
        await ev('document.querySelector("#terminalPromptOptionsButton").click();document.querySelector("#terminalPromptOptions .quick-requests-open").click()');
        assert.ok((await ev('document.querySelector(".quick-requests[open] .quick-requests-target").textContent')).includes(label));
        const body = await ev('document.querySelector(".quick-requests-preview").textContent');
        assert.ok(body.length>100);
        await ev('document.querySelector(".quick-requests-send").click()');
        if (guarded) {
          await until(()=>fs.existsSync(file) && fs.readFileSync(file,"utf8").includes(body),provider+" paste");
          const interrupt = provider !== "codex";
          if (interrupt) await ev("rpc('session.write',"+JSON.stringify({session_id:sid,data:"x"})+")");
          const result = await until(()=>ev("rpc('followup.list',{session_id:"+JSON.stringify(sid)+"}).then(r=>r.items.find(x=>x.status==='failed')?.result)"),provider+" stopped");
          assert.match(result,interrupt ? /input interrupted/ : /draft echo not confirmed/);
          await sleep(500);
          const raw = fs.readFileSync(file,"utf8");
          assert.equal(raw.split(body).length,2);
          assert.equal(raw.includes("\r"),false);
          if (interrupt) assert.ok(raw.endsWith("x"));
          console.log(provider,"blocked Enter and duplicate paste:",result);
          await ev("rpc('session.close',{session_id:"+JSON.stringify(sid)+"})");
          await sleep(600);
          continue;
        }
        await until(()=>fs.existsSync(file) && fs.readFileSync(file,"utf8").endsWith("\r"),provider+" Enter");
        await sleep(500);
        const bytes = fs.readFileSync(file,"utf8");
        // Windows console input can consume both VT paste delimiters.
        assert.equal(bytes,bytes.startsWith("\x1b[200~") ? "\x1b[200~"+body+"\x1b[201~\r" : body+"\r");
        console.log(provider,"one exact paste and Enter passed");
        await ev("rpc('session.close',{session_id:"+JSON.stringify(sid)+"})");
        await sleep(600);
      }
      return;
    }
    const fixture = path.join(temp,"fixture.cjs");
    fs.writeFileSync(fixture, 'process.stdin.setRawMode(true); process.stdin.on("data",d=>require("fs").appendFileSync(process.argv[2],d)); console.log("READY");');
    // Real PTYs with deterministic agent process names and a byte-for-byte input receipt.
    async function start(pane,tool,receipt) {
      const cmd = path.join(temp,tool+".exe");
      if (!fs.existsSync(cmd)) fs.copyFileSync(process.execPath,cmd);
      const options = {cmd,args:[fixture,path.join(temp,receipt)],cwd:temp,force:true,focusTerm:false,hookPromptChecked:true};
      const id = await ev("startSessionForPane("+JSON.stringify(pane)+","+JSON.stringify(options)+")");
      assert.ok(id);
      await until(()=>ev("state.paneViews.get("+JSON.stringify(pane)+").term.element.textContent.includes('READY')"),"fixture "+tool);
      return id;
    }
    const {first,second} = await ev("splitPaneInternal("+JSON.stringify(initial)+",'horizontal',{autoStartIfMissing:false})");
    await start(first,"codex","source.log");
    const target = await start(second,"claude","target.log");
    await ev("loadAgentStates(true)");
    const choose = pane => ev("selectPane("+JSON.stringify(pane)+",{focusTerm:false})");
    await choose(second);
    await ev('window.qaEditor=document.getElementById("terminalPromptText");window.qaDraft=s=>{qaEditor.value=s;qaEditor.dispatchEvent(new Event("input",{bubbles:true}))};qaDraft("existing");');
    await ev('(()=>{const dt=new DataTransfer(),c=document.createElement("canvas");dt.items.add(new File([Uint8Array.from(atob(c.toDataURL().split(",")[1]),x=>x.charCodeAt(0))],"sample.png",{type:"image/png"}));const f=document.getElementById("terminalImageFiles");f.click=()=>{f.files=dt.files;f.dispatchEvent(new Event("change"))};document.getElementById("terminalImageAdd").click()})()');
    await until(()=>ev('!!document.querySelector("#terminalImages .attachment-preview")'),"attachment");
    const before = await ev("qaEditor.value");
    const click = selector => ev('document.querySelector('+JSON.stringify(selector)+').click()');
    const open = async()=> {
      await ev("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      await click("#terminalPromptOptionsButton");
      await click("#terminalPromptOptions .quick-requests-open");
      assert.ok(await ev('!!document.querySelector(".quick-requests[open]")'));
    };
    await open();
    assert.match(await ev('document.querySelector(".quick-requests-target").textContent'),/Claude Code/);
    assert.ok(!fs.existsSync(path.join(temp,".agents/skills/wincmux-summary")));
    assert.equal(await ev('document.querySelectorAll(".quick-requests-choice").length'),6);
    await shot("preview");
    const prompt = await ev('document.querySelector(".quick-requests-preview").textContent');
    assert.ok(prompt.length>50);
    await choose(first);
    await click(".quick-requests-send");
    assert.ok(await ev('document.querySelector(".quick-requests-send").disabled'));
    await click(".quick-requests-dismiss");
    await choose(second);
    await open();
    await click(".quick-requests-actions button");
    assert.equal(await ev("qaEditor.value"),before+"\n\n"+prompt);
    await open();
    await click(".quick-requests-send");
    await until(()=>ev('!document.querySelector(".quick-requests[open]")'),"submission");
    const queue = await ev("rpc('followup.list',{session_id:"+JSON.stringify(target)+"})");
    assert.equal(queue.items.filter(x=>x.prompt===prompt).length,1);
    assert.equal(await ev("qaEditor.value"),before+"\n\n"+prompt);
    assert.ok(await ev('!!document.querySelector("#terminalImages .attachment-preview")'));
    assert.ok(!fs.existsSync(path.join(temp,"source.log")));
    console.log("Preview, target switch, append, standalone queue, draft and attachment passed");
    assert.equal(path.resolve(await ev("selectedWorkspace().path")),path.resolve(temp),"registration is restricted to the temporary project");
    await click("#workspaceSkillsBtn");
    await until(()=>ev('document.querySelectorAll("[data-register-builtin]").length===6 && !document.querySelector("#workspaceSkillsDialog[aria-busy=true]")'),"inventory");
    await click('[data-skill-view="builtins"]');
    await shot("register");
    for(const [provider,dir] of [["codex",".agents"],["claude",".claude"],["cursor",".cursor"]]){
      await ev('var picker=document.querySelector("[data-builtin-provider]");picker.value="'+provider+'";picker.dispatchEvent(new Event("change"));void 0');
      await click('[data-register-builtin="wincmux-summary"]');
      await until(()=>ev('document.querySelector("[data-register-builtin=wincmux-summary]").disabled && !document.querySelector("#workspaceSkillsDialog[aria-busy=true]")'),provider);
      const root=path.join(temp,dir,"skills/wincmux-summary");
      assert.match(fs.readFileSync(path.join(root,"SKILL.md"),"utf8"),provider==="codex"?/name: wincmux-summary/:/disable-model-invocation: true/);
      if(provider==="codex")assert.match(fs.readFileSync(path.join(root,"agents/openai.yaml"),"utf8"),/allow_implicit_invocation: false/);
      await click('[data-register-builtin="wincmux-codegraph"]');
      await until(()=>ev('document.querySelector("[data-register-builtin=wincmux-codegraph]").disabled && !document.querySelector("#workspaceSkillsDialog[aria-busy=true]")'),provider+" code search");
      const graph=path.join(temp,dir,"skills/wincmux-codegraph");
      const content=fs.readFileSync(path.join(graph,"SKILL.md"),"utf8");
      assert.match(content,/codegraph_lookup/);
      assert.doesNotMatch(content,/disable-model-invocation: true/);
      if(provider==="codex")assert.match(fs.readFileSync(path.join(graph,"agents/openai.yaml"),"utf8"),/allow_implicit_invocation: true/);
    }
    console.log("Built-in project registration passed");
    if(process.argv.includes("--docker")) await dockerRegistration(page,port,child);
  } catch(error) {
    if(page) {
      console.error(await ev('({dialog:document.querySelector("dialog[open]")?.innerText,focus:document.activeElement.className,panes:[...state.paneViews.values()].map(v=>[v.sessionId,v.term.element.innerText.slice(-100)])})').catch(()=>null));
      await shot("failure").catch(()=>{});
    }
    throw error;
  } finally {
    if(page) {
      await page.eval("rpc('runtime.shutdown_all',{confirmed:true})",3000).catch(()=>{});
      await page.eval("window.__TAURI__.window.getCurrentWindow().close()",1500).catch(()=>{});
      page.close();
    }
    await sleep(500);
    if(child.exitCode===null) child.kill();
    if(path.dirname(temp)===os.tmpdir() && path.basename(temp).startsWith("wincmux-builtin-"))
      try {fs.rmSync(temp,{recursive:true,force:true,maxRetries:4,retryDelay:300});} catch(e){console.warn(e.message)}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});




