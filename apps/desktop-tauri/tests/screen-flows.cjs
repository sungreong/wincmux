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
  ["auditWorkspaceDetails","#wsInfoOverlay"],
  ["workspaceViewerBtn","#workspaceViewer","workspaceViewerBtn"],
  ["teamMode","#teamView","terminalMode"]
];
async function main(){
  const dir=process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"wincmux-screen-"));
  const port=await portNumber();
  const app=spawn(process.env.WINCMUX_VIEWER_TEST_EXE||path.resolve(__dirname,"../src-tauri/target/release/wincmux-tauri.exe"),["--benchmark-hidden"],{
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
    for(const [w,h,lang] of [[1280,800,"ko"],[800,550,"ko"],[1024,680,"en"],[640,600,"ko"]]){
      await checkHidden(page,app,[w,h]);
      await run(`wincmuxI18n.setLanguage('${lang}')`);
      await sleep(150);
      for(const [id,selector,back] of flows){
        const review=["shortcutHelpBtn","launchSettingsBtn","agentCommandManagerBtn","compactPanes","reminderBtn"].includes(id);
        if(w===640 && id!=="terminalRendererSettingsBtn" && !review)continue;
        const name=w+"-"+lang+"-"+id;
        try{
          if(id==="agentCommandManagerBtn") {
            await click("terminalRendererSettingsBtn");
            await until(()=>visible("#terminalRendererDialog[open]"),"terminal preferences");
          }
          if(id==="auditWorkspaceDetails"){
            if(!await visible(".panel-left")){
              await click("toggleWorkspacePanelBtn");
              await until(()=>visible(".panel-left"),"open workspace panel");
            }
            await run(`(()=>{
              const info=document.querySelector(".ws-info-btn[data-workspace-id='"+state.selectedWorkspaceId+"']");
              if(info.closest(".ws-actions").hidden) info.closest("li").querySelector(".ws-actions-toggle").click();
              info.id="auditWorkspaceDetails";
            })()`);
          }
          await click(id);
          await until(()=>visible(selector),name+" open",2500);
          if(id==="terminalRendererSettingsBtn") {
            assert.ok(await run(`(()=>{
              const tabs=document.querySelector(".settings-tabs");
              const horizontal=tabs.getAttribute("aria-orientation")==="horizontal";
              const [first,second]=tabs.querySelectorAll('[role=tab]');
              const press=(tab,key)=>tab.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true,cancelable:true}));
              press(first,"Home");
              if(!press(first,horizontal?"ArrowDown":"ArrowRight") || first.tabIndex!==0)return false;
              press(first,horizontal?"ArrowRight":"ArrowDown");
              const switched=document.activeElement===second && second.getAttribute("aria-selected")==="true";
              press(second,"Home");
              return switched && document.activeElement===first;
            })()`),"settings follows tab orientation");
          }
          if(id==="workspaceSkillsBtn") await until(()=>run("!document.querySelector('#workspaceSkillsDialog').hasAttribute('aria-busy')"),"skill inventory ready");
          await sleep(160);
          if(review) await shot(name);
          if(id==="compactPanes"){
            assert.ok(await run(`(()=>{
              const card=document.querySelector(".po-cards .po-open");
              return card && card.offsetHeight>=32 && card.offsetHeight<=80 &&
                card.querySelector(".po-status") && card.querySelector(".po-person") &&
                !card.querySelector(".po-preview,.po-clock,.po-duration");
            })()`),"empty terminal shows identity and status without placeholder rows");
          }
          if(id==="reminderBtn" && w>=800){
            assert.deepEqual(await run(`(()=>{
              const form=document.getElementById("reminderEditor");
              return [form.elements.title.labels[0].textContent.trim(),form.querySelector('[data-action="delete"]').textContent.trim()];
            })()`),lang==="ko"?["제목","삭제"]:["Title","Delete"]);
            assert.ok(await run(`(()=>{
              const form=document.getElementById("reminderEditor");
              const save=form.querySelector(".reminder-save");
              const visible=el=>{
                const r=el.getBoundingClientRect();
                return [r.top+2,r.bottom-2].every(y=>el.contains(document.elementFromPoint(r.left+r.width/2,y)));
              };
              if(!visible(save)||!visible(form.elements.title))return false;
              const body=form.elements.body;
              body.focus();
              body.scrollIntoView({block:"nearest"});
              return visible(body) && visible(save);
            })()`),"reminder title, body and submit stay accessible");
            if(w===800)await shot(name+"-body");
          }
          if(id==="launchSettingsBtn"){
            assert.ok(await run(`["save","cancel"].every(action=>{
              const button=document.querySelector('#launchSettingsDialog [data-action='+action+']');
              const r=button.getBoundingClientRect();
              return r.height>=32 && button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
            })`),"save and cancel visible on opening");
            if(w===800){
              assert.ok(await run(`(()=>{
                const dialog=document.getElementById("launchSettingsDialog");
                const exposed=el=>{
                  const r=el.getBoundingClientRect();
                  return [r.top+2,r.bottom-2].every(y=>el.contains(document.elementFromPoint(r.left+r.width/2,y)));
                };
                if(!exposed(dialog.querySelector(".launch-delete")))return false;
                dialog.querySelector('[data-action="add"]').click();
                dialog.querySelector(".launch-save").click();
                return [".launch-settings-error",".launch-save",".launch-delete"].every(sel=>exposed(dialog.querySelector(sel)));
              })()`),"validation keeps error, save and delete in view");
              await shot(name+"-error");
            }
          }
          if(id==="shortcutHelpBtn"){
            assert.ok(await run(`(()=>{
              const grid=document.querySelector(".shortcut-grid");
              const [first,second]=grid.children;
              const descriptions=[...grid.querySelectorAll("dd")];
              const aligned=new Set(descriptions.map(el=>el.getBoundingClientRect().left)).size;
              return (first.offsetTop===second.offsetTop)===${w>=800} &&
                aligned===${w>=800?2:1} &&
                [grid,...grid.querySelectorAll("dt,dd")].every(el=>el.scrollWidth<=el.clientWidth+1);
            })()`),"responsive shortcut columns and uncut key names");
          }
          if(id==="auditWorkspaceDetails"){
            await until(()=>run("!!document.getElementById('wsScanBtn')"),"workspace session summary");
            const labels=await run(`[...document.querySelectorAll("#wsScanBtn, .ws-section-none, #wsQuickActions button:last-child")].map(el=>el.textContent.trim())`);
            assert.ok(labels.includes(lang==="ko"?"1,000줄 넘는 파일 찾기":"Scan long files (>1000 lines)"),JSON.stringify(labels));
            assert.ok(labels.includes(lang==="ko"?"+ 터미널 추가":"+ Terminal"),JSON.stringify(labels));
            assert.ok(!labels.includes("none") && labels.every(text=>lang==="ko"?/[가-힣]/.test(text):!/[가-힣]/.test(text)),JSON.stringify(labels));
          }
          const modalFocus=id==="shortcutHelpBtn"||id==="auditWorkspaceDetails";
          if(modalFocus){
            assert.ok(await run(`document.querySelector("${selector}").matches(":modal")`),"missing modal");
            for(const modifiers of [8,0,0]){
              for(const type of ["keyDown","keyUp"])await page.request("Input.dispatchKeyEvent",{type,key:"Tab",code:"Tab",windowsVirtualKeyCode:9,modifiers});
              assert.ok(await run(`document.querySelector("${selector}").contains(document.activeElement)`),"Tab escaped modal");
            }
          }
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
          if(id==="auditWorkspaceDetails"){
            const measure=()=>run(`(()=>{
              const panel=document.querySelector("#wsInfoPanel");
              const box=selector=>panel.querySelector(selector)?.getBoundingClientRect();
              const quick=box("#wsQuickActions");
              const list=box(".input-assets-layout");
              const buttons=[...panel.querySelectorAll("#wsQuickActions button")];
              const rows=new Set(buttons.map(el=>Math.round(el.getBoundingClientRect().y))).size;
              return {width:innerWidth,height:innerHeight,rows,quickHeight:quick.height,
                header:Math.round(quick.bottom-panel.getBoundingClientRect().top),
                listHeight:Math.round(list?.height||0),assetTools:box(".input-asset-toolbar")?.height,
                overflow:panel.scrollWidth-panel.clientWidth,
                iconOnly:buttons.filter(btn=>btn.querySelector("span")?.offsetWidth===0).length,
                missing:buttons.filter(btn=>!btn.title || !btn.getAttribute("aria-label")).length};
            })()`);
            const summary=await measure();
            await run('document.querySelector("#wsQuickActions button:nth-child(7)").click()');
            await until(()=>visible("#wsInputAssets .input-assets-layout"),"asset toolbar");
            await sleep(100);
            const assets=await measure();
            console.log("geometry",JSON.stringify({lang,summary,assets}));
            await shot(name+"-assets");
            await run('document.querySelector("#wsQuickActions button:nth-child(7)").click()');
            await sleep(80);
            {
              for(const view of [summary,assets]){
                assert.equal(view.rows,1,"workspace actions stay on one line");
                assert.equal(view.missing,0,"all workspace actions have accessible labels");
                assert.ok(view.overflow<=1&&view.header<=86,JSON.stringify(view));
              }
              assert.ok(assets.listHeight>assets.height*.46,JSON.stringify(assets));
            }
          }
          if(!review && (w===800||issue.length)) await shot(name);
          if(back) await click(back);
          else for(const type of ["keyDown","keyUp"]) await page.request("Input.dispatchKeyEvent",{type,key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
          await until(async()=>!await visible(selector),name+" return",1800);
          await sleep(120);
          assert.ok(await visible("#paneSurface")&&!await visible(selector),"terminal not restored");
          if(modalFocus)assert.equal(await run("document.activeElement.id"),id,"focus after Escape");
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
