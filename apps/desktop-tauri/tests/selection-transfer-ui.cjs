"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {randomUUID} = require("node:crypto");
const {spawn} = require("node:child_process");
const {setTimeout: sleep} = require("node:timers/promises");
const {until, portNumber, connect} = require("./benchmark.cjs");
const {executable: exe, injectSource, isolatedAccounts, injectSourceAssets} = require("./selection-transfer-assets.cjs");

async function main() {
  const port = await portNumber();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-transfer-"));
  const artifacts = path.resolve(__dirname, "../../../artifacts/selection-transfer");
  fs.mkdirSync(artifacts, {recursive:true});
  const accounts = isolatedAccounts(temp);
  const child = spawn(exe, ["--benchmark-hidden"], {windowsHide:true, stdio:"ignore", env:{
    ...accounts.env, WINCMUX_TEST_CORE_EXE:path.join(path.dirname(exe),"wincmux-core.exe"),
    WINCMUX_TAURI_DATA_DIR:path.join(temp,"data"), WINCMUX_TAURI_PIPE:"\\\\.\\pipe\\transfer-"+randomUUID(),
    WEBVIEW2_USER_DATA_FOLDER:path.join(temp,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-address=127.0.0.1 --remote-debugging-port="+port+" --disable-background-timer-throttling --disable-renderer-backgrounding"
  }});
  let page, assets, host;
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
    console.log((injectSource ? "NOT A RELEASE CHECK: injected source into " : "Embedded UI: ")+exe);
    if (injectSource) {
      assets = await injectSourceAssets(port);
      await until(()=>page.eval('!window.qaStalePage && typeof state!=="undefined" && state.bootstrapReady && !!window.wincmuxTerminalCopy').catch(()=>false),"reload");
      assets.check();
    }
    await until(accounts.checked,"isolated Cursor sign-in check",20000);
    assert.equal(await ev("window.__TAURI__.window.getCurrentWindow().isVisible()"),false);
    const ws = await ev("rpc('workspace.create',"+JSON.stringify({name:"Transfer QA",path:temp,backend:"custom"})+")");
    await ev("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(ws.workspace.id)+"))");
    if (process.argv.includes("--desk")) {
      host = page;
      const label = await ev("wincmuxFocus.open('workspace')");
      assert.match(label, /^desk-/);
      page = await connect(port,child,target=>target.url.includes("workspaceWindow="));
      await page.request("Runtime.enable");
      await until(()=>ev('typeof state!=="undefined" && state.bootstrapReady'),"desk bootstrap",20000);
      assert.equal(await ev("state.selectedWorkspaceId"),ws.workspace.id);
      assert.equal(await ev("window.__TAURI__.webviewWindow.getCurrentWebviewWindow().label"),label);
      console.log("Testing independent workspace window");
    }
    const initial = await until(()=>ev("state.paneViews.keys().next().value"),"pane");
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
    await choose(first);
    const sourceLabel = await ev('state.paneMeta.get(state.selectedPaneId).idEl.textContent.replace(/^터미널 /,"Terminal ")');
    assert.match(sourceLabel, /^Terminal \d+$/);
    await ev('qaDraft("source draft");window.wincmux.clipboardWrite=async text=>{window.qaCopy=text};window.qaTerm=state.paneViews.get(state.selectedPaneId).term;void 0');
    const raw = "한글 <&> $x\n  /test!";
    const key = async (key,code) => {
      for (const type of ["keyDown","keyUp"]) await page.request("Input.dispatchKeyEvent",{type,key,code:key,windowsVirtualKeyCode:code,...(key==="Enter" && type==="keyDown"?{text:"\r"}:{})});
    };
    async function drag() {
      await choose(first);
      await sleep(180);
      const p = await ev('(async()=>{const t=qaTerm;await new Promise(r=>t.write("\\r\\nOUTSIDE\\r\\n한글 <&> $x\\r\\n  /test!\\r\\nOUTSIDE",r));t.scrollToBottom();const b=t.buffer.active,r=t.element.querySelector(".xterm-screen").getBoundingClientRect(),h=r.height/t.rows;return {x:r.left+1,y:r.top+(b.baseY+b.cursorY-b.viewportY-1.5)*h,end:r.left+8*r.width/t.cols,h}})()');
      for (const type of ["mousePressed","mouseMoved","mouseReleased"]) {
        const down = type==="mousePressed";
        await page.request("Input.dispatchMouseEvent",{type,x:down?p.x:p.end,y:down?p.y:p.y+p.h,button:"left",buttons:type==="mouseReleased"?0:1,clickCount:1});
      }
      await until(()=>ev('!!document.querySelector(".terminal-selection-transfer:popover-open")'),"transfer action",3000);
      assert.equal(await ev('qaTerm.getSelection().replaceAll("\\r","")'),raw);
      assert.equal(await ev('(()=>{const a=document.querySelector(".terminal-selection-copy").getBoundingClientRect(),b=document.querySelector(".terminal-selection-transfer").getBoundingClientRect();return a.right<=b.left && b.right<=innerWidth && a.top===b.top})()'),true);
    }
    async function picker() {
      await drag();
      await ev('document.querySelector(".terminal-selection-transfer").click()');
      await until(()=>ev('document.querySelectorAll(".transfer-targets button").length===1'),"one eligible agent",4000);
      assert.match(await ev('document.querySelector(".transfer-targets button").textContent'),/Claude Code/);
    }
    await drag();
    await shot("actions");
    await ev('document.querySelector(".terminal-selection-copy").click()');
    assert.equal(await ev('qaCopy.replaceAll("\\r","")'),raw);
    await picker();
    await shot("picker");
    await key("Escape",27);
    assert.equal(await ev('!!document.querySelector(".selection-transfer[open]")'),false);
    await choose(second);
    assert.equal(await ev("qaEditor.value"),before);
    await drag();
    await key("Tab",9);
    await key("Tab",9);
    assert.equal(await ev("document.activeElement.className"),"terminal-selection-transfer");
    await key("Enter",13);
    await until(()=>ev('!!document.querySelector(".transfer-targets button")'),"keyboard dialog");
    await ev('qaTerm.clearSelection();document.querySelector(".transfer-targets button").focus()');
    await key("Enter",13);
    await until(()=>ev('qaEditor.value.includes("/test!")'),"editable draft",3500);
    const value = await ev("qaEditor.value");
    console.log(value);
    assert.ok(value.startsWith(before+"\n\n") && value.endsWith("\n\n"+raw));
    for (const field of ["Transfer QA",sourceLabel,"Codex",temp]) assert.ok(value.includes(field),field);
    assert.match(value,/Local|로컬/);
    assert.doesNotMatch(value,/OUTSIDE|source\.log|fixture\.cjs/);
    assert.equal(await ev('document.activeElement===qaEditor && !qaEditor.readOnly && !qaEditor.disabled && qaEditor.offsetHeight>0'),true);
    assert.equal(await ev('document.querySelectorAll("#terminalImages .attachment-preview").length'),1);
    await shot("draft");
    await ev('qaDraft(qaEditor.value+" edited")');
    await choose(first);
    assert.equal(await ev("qaEditor.value"),"source draft");
    await choose(second);
    assert.equal(await ev("qaEditor.value"),value+" edited");
    const snippet = '  const 설명 = "<&>";\n\n\treturn 설명;';
    const pathToCode = path.join(temp,"example.js");
    fs.writeFileSync(pathToCode,[snippet,"// OMIT",snippet,"// OMIT"].join("\n").replaceAll("\n","\r\n"));
    await ev("window.wincmuxWorkspaceViewer.revealPath("+JSON.stringify(pathToCode)+",state.selectedWorkspaceId,5)");
    await until(()=>ev('document.querySelectorAll("#viewerPreview .workspace-viewer-code-text").length===8'),"file preview");
    await sleep(450);
    await ev(`(()=>{
      const rows=document.querySelectorAll("#viewerPreview .workspace-viewer-code-text");
      const selection=window.getSelection();
      selection.setBaseAndExtent(rows[6],rows[6].childNodes.length,rows[4],0);
    })()`);
    const actions = ".viewer-selection-actions:not([hidden])";
    await until(()=>ev('!!document.querySelector("'+actions+'")'),"file actions");
    await shot("code-selection");
    await ev('document.querySelector("'+actions+' button").click()');
    assert.equal(await ev("qaCopy"),snippet);
    await ev('document.querySelector("'+actions+' button:last-child").click()');
    await until(()=>ev('document.querySelectorAll(".transfer-targets button").length===2'),"all workspace agents");
    await until(()=>ev('document.activeElement.className==="transfer-search"'),"search focus",3000);
    await page.request("Input.insertText",{text:"claude"});
    assert.equal(await ev('document.querySelectorAll(".transfer-targets button:not([hidden])").length'),1);
    await key("Enter",13);
    await until(()=>ev('qaEditor.value.includes("example.js")'),"code draft",3500);
    const code = await ev("qaEditor.value");
    assert.ok(code.startsWith(value+" edited\n\n"));
    assert.ok(code.endsWith("\n\n"+snippet));
    assert.match(code,/5–7/);
    assert.doesNotMatch(code,/OMIT/);
    assert.equal(await ev('document.querySelectorAll("#terminalImages .attachment-preview").length'),1);
    await shot("code-draft");
    await ev(`(()=>{
      const cell=document.querySelectorAll("#viewerPreview .workspace-viewer-code-text")[6];
      const walker=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT);
      let node;
      while ((node=walker.nextNode())) {
        const start=node.data.indexOf("return");
        if(start<0) continue;
        window.getSelection().setBaseAndExtent(node,start+1,node,start+5);
        return;
      }
      throw Error("Highlighted source token missing");
    })()`);
    await until(()=>ev('!!document.querySelector("'+actions+'")'),"partial selection actions");
    await ev('document.querySelector("'+actions+' button:last-child").click()');
    await until(()=>ev('document.querySelectorAll(".transfer-targets button").length===2'),"second file picker");
    await ev("window.wincmuxWorkspaceViewer.revealPath("+JSON.stringify(fixture)+",state.selectedWorkspaceId,1)");
    await until(()=>ev('document.getElementById("viewerPreviewTitle").textContent.includes("fixture.cjs")'),"replacement file");
    await ev('[...document.querySelectorAll(".transfer-targets button")].find(b=>b.textContent.includes("Claude")).click()');
    await until(()=>ev('document.querySelector(".selection-transfer [role=status]")?.textContent.match(/available to copy|복사할 수/)?.length'),"reject replaced file");
    await ev('document.querySelector(".selection-transfer > button").click()');
    await until(()=>ev('qaCopy==="etur"'),"partial original text retained");
    assert.equal(await ev("qaEditor.value"),code);
    await key("Escape",27);
    const doc = path.join(temp,"selection.md");
    fs.writeFileSync(doc,"# Notes\n\n**Markdown selection**");
    await ev("window.wincmuxWorkspaceViewer.revealPath("+JSON.stringify(doc)+",state.selectedWorkspaceId)");
    await until(()=>ev('!!document.querySelector("#viewerPreview .workspace-viewer-markdown p")'),"Markdown preview");
    await ev('getSelection().selectAllChildren(document.querySelector("#viewerPreview .workspace-viewer-markdown p"))');
    await until(()=>ev('!!document.querySelector("'+actions+'")'),"Markdown controls");
    await ev('document.querySelector("'+actions+' button").click()');
    assert.equal(await ev("qaCopy"),"Markdown selection");
    await ev('document.querySelector("'+actions+' button:last-child").click()');
    await until(()=>ev('document.querySelectorAll(".transfer-targets button").length===2'),"Markdown picker");
    await ev('[...document.querySelectorAll(".transfer-targets button")].find(b=>b.textContent.includes("Claude")).click()');
    await until(()=>ev('qaEditor.value.includes("selection.md") && qaEditor.value.endsWith("Markdown selection")'),"Markdown draft");
    assert.ok((await ev("qaEditor.value")).startsWith(code));
    console.log("PASS rendered Markdown copy and transfer");
    await ev('document.getElementById("viewerClose").click()');
    console.log("PASS selected code, repeated lines, indentation, file path, same-agent draft");
    await sleep(350);
    assert.equal(fs.existsSync(path.join(temp,"target.log")),false);
    assert.equal(fs.existsSync(path.join(temp,"source.log")),false);
    await ev("rpc('session.write',"+JSON.stringify({session_id:target,data:"CONTROL"})+")");
    await until(()=>fs.existsSync(path.join(temp,"target.log")),"receipt positive control");
    assert.equal(fs.readFileSync(path.join(temp,"target.log"),"utf8"),"CONTROL");
    await picker();
    await ev("rpc('session.close',"+JSON.stringify({session_id:target})+")");
    await ev('window.qaCopy=null;document.querySelector(".transfer-targets button").click()');
    await until(()=>ev('document.querySelector(".selection-transfer [role=status]")?.textContent.match(/available to copy|복사할 수/)?.length'),"stale target");
    await ev('document.querySelector(".selection-transfer > button").click()');
    assert.equal(await ev('qaCopy.replaceAll("\\r","")'),raw);
    assert.equal(await ev("qaEditor.value"),"source draft");
    console.log("PASS copy, cancel, keyboard, source, draft isolation, attachment, no PTY input, closed target");
  } catch(error) {
    console.error(error);
    if(page) {
      console.error(await ev('({dialog:document.querySelector("dialog[open]")?.innerText,focus:document.activeElement.className,panes:[...state.paneViews.values()].map(v=>[v.sessionId,v.term.element.innerText.slice(-100)])})').catch(()=>null));
      await shot("failure").catch(()=>{});
    }
    throw error;
  } finally {
    if(page) {
      const root = host || page;
      await root.eval("rpc('runtime.shutdown_all',{confirmed:true})",3000).catch(()=>{});
      await root.eval("window.__TAURI__.window.getCurrentWindow().close()",1500).catch(()=>{});
      if (page !== root) page.close();
      root.close();
      assets?.close();
    }
    await sleep(500);
    if(child.exitCode===null) child.kill();
    if(path.dirname(temp)===os.tmpdir() && path.basename(temp).startsWith("wincmux-transfer-"))
      fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});

