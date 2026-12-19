const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, connect, portNumber } = require("./benchmark.cjs");
const checkHidden = require("./check-hidden-window.cjs");
const assert = require("node:assert/strict");
const {setTimeout: sleep} = require("node:timers/promises");
const flows = [
  ["compactPanes","dialog.pane-overview[open]"],
  ["mcpSettingsBtn","#mcpSettingsDialog[open]"],
  ["terminalRendererSettingsBtn","#terminalRendererDialog[open]"],
  ["agentCommandManagerBtn",".agent-command-manager[open]"],
  ["launchSettingsBtn","#launchSettingsDialog[open]"],
  ["reminderBtn","#reminderDialog[open]"],
  ["workspaceSkillsBtn","#workspaceSkillsDialog[open]"],
  ["shortcutHelpBtn","#shortcutOverlay"],
  ["workspaceViewerBtn","#workspaceViewer","workspaceViewerBtn"],
  ["teamMode","#teamView","terminalMode"]
];
async function main(){
  const dir=process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"wincmux-screen-"));
  const port=await portNumber();
  const app=spawn(path.resolve(__dirname,"../src-tauri/target/release/wincmux-tauri.exe"),["--benchmark-hidden"],{
    windowsHide:true,stdio:"ignore",env:{...process.env,
      WINCMUX_TAURI_DATA_DIR:path.join(temp,"data"),WEBVIEW2_USER_DATA_FOLDER:path.join(temp,"web"),
      WINCMUX_TAURI_PIPE:"\\\\.\\pipe\\wincmux-screen-"+randomUUID(),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port+" --remote-debugging-address=127.0.0.1"
    }
  });
  let page, original;
  const results=[];
  const run=code=>page.eval(code);
  const visible=q=>run("!!document.querySelector("+JSON.stringify(q)+")?.checkVisibility()");
  async function click(id){
    const pt=await run(`(()=>{const el=document.getElementById('${id}'); if (!el || el.disabled || !el.checkVisibility()) return null;
      el.scrollIntoView({block:"nearest",inline:"nearest"});
      const b=el.getBoundingClientRect(),x=b.left+b.width/2,y=b.top+b.height/2;
      return {x,y,hit:el.contains(document.elementFromPoint(x,y))};})()`);
    assert.ok(pt?.hit,id+" button hidden, disabled or covered");
    for(const type of ["mousePressed","mouseReleased"])await page.request("Input.dispatchMouseEvent",{type,x:pt.x,y:pt.y,button:"left",clickCount:1});
  }
  async function shot(name){
    if(!dir)return;
    const img=await page.request("Page.captureScreenshot",{format:"png"});
    fs.writeFileSync(path.join(dir,name+".png"),Buffer.from(img.data,"base64"));
  }
  try {
    page=await connect(port,app);
    await until(()=>run("typeof state !== 'undefined' && state.bootstrapReady"),"bootstrap");
    original=await checkHidden(page,app);
    const project=path.join(temp,"sample");
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project,"sample.md"),"# Sample");
    await run(`(async()=>{const {workspace}=await rpc("workspace.create",{name:"UI sample",path:${JSON.stringify(project)},backend:"custom"});
      await loadWorkspaces();await runWorkspaceTransition(workspace.id,{autoSession:false});
      window.auditErrors=[];
      addEventListener("error",e=>auditErrors.push(e.message));
      addEventListener("unhandledrejection",e=>auditErrors.push(String(e.reason)));})()`);
    for(const [w,h,lang] of [[1280,800,"ko"],[800,550,"ko"],[1024,680,"en"]]){
      await checkHidden(page,app,[w,h]);
      await run(`wincmuxI18n.setLanguage('${lang}')`);
      await sleep(150);
      for(const [id,selector,back] of flows){
        const name=w+"-"+lang+"-"+id;
        try{
          if(id==="agentCommandManagerBtn") {
            await click("terminalRendererSettingsBtn");
            await until(()=>visible("#terminalRendererDialog[open]"),"terminal preferences");
          }
          await click(id);
          await until(()=>visible(selector),name+" open",2500);
          if(id==="workspaceSkillsBtn") await until(()=>run("!document.querySelector('#workspaceSkillsDialog').hasAttribute('aria-busy')"),"skill inventory ready");
          await sleep(160);
          const issue=await run(`(()=>{
            const root=document.querySelector('${selector}'), r=root.getBoundingClientRect(),errors=auditErrors.splice(0);
            if(r.width<1||r.height<1||r.left< -1||r.top< -1||r.right>innerWidth+1||r.bottom>innerHeight+1) errors.push('outside window '+[r.x,r.y,r.width,r.height]);
            if(root.scrollWidth>root.clientWidth+2)errors.push('horizontal overflow '+(root.scrollWidth-root.clientWidth));
            const buttons=[...root.querySelectorAll("button:not(:disabled)")].filter(el=>el.checkVisibility() && el.offsetWidth>0);
            for(const button of buttons) {
              const b=button.getBoundingClientRect();
              if(b.width<12 || b.height<12 || b.top<r.top || b.bottom>r.bottom || b.left<r.left || b.right>r.right)continue;
              const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
              if(hit && !button.contains(hit) && hit.closest('button') && hit.closest('button')!==button) errors.push('overlap '+(button.id||button.className));
              if(!(button.innerText.trim()||button.title||button.getAttribute('aria-label')||button.getAttribute('aria-labelledby')))errors.push('unnamed '+(button.id||button.className));
            }
            return errors;
          })()`);
          if(w===800||issue.length) await shot(name);
          if(back) await click(back);
          else for(const type of ["keyDown","keyUp"]) await page.request("Input.dispatchKeyEvent",{type,key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
          await until(async()=>!await visible(selector),name+" return",1800);
          await sleep(120);
          assert.ok(await visible("#paneSurface")&&!await visible(selector),"terminal not restored");
          assert.deepEqual(issue,[]);
          results.push({name,ok:true});
        }catch(e){
          results.push({name,ok:false,error:e.message});
          await shot(name+"-failed");
          await run(`document.querySelectorAll("dialog[open]").forEach(d=>d.close());if(!document.getElementById('shortcutOverlay').hidden)toggleShortcutHelp();
            if(!document.getElementById('teamView').hidden)document.getElementById('terminalMode').click();
            if(!document.getElementById('workspaceViewer').hidden)document.getElementById('workspaceViewerBtn').click()`);
        }
        console.log(JSON.stringify(results.at(-1)));
      }
      await checkHidden(page,app);
    }
    if(results.some(item=>!item.ok))process.exitCode=1;
  }finally{
    try{if(original)await checkHidden(page,app,original);}
    finally{
      if(page)await run("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});
      page?.close();
      if(app.exitCode===null)app.kill();
    }
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
