const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { until, portNumber, connect } = require('./benchmark.cjs');

async function run() {
  const root = path.resolve(__dirname, '../../..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-viewer-'));
  const port = await portNumber();
  const executable = process.env.WINCMUX_VIEWER_TEST_EXE || path.join(root, 'apps/desktop-tauri/src-tauri/target/release/wincmux-tauri.exe');
  const child = spawn(executable, ['--benchmark-hidden'], {
    windowsHide: true, stdio: 'ignore', env: {
      ...process.env,
      WINCMUX_TAURI_DATA_DIR: path.join(temp, 'data'),
      WINCMUX_TAURI_PIPE: '\\\\.\\pipe\\wincmux-viewer-' + randomUUID(),
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling`
    }
  });
  let cdp;
  try {
    cdp = await connect(port, child);
    await until(() => cdp.eval('typeof window.wincmuxTerminalLinks === "object" && state.bootstrapReady').catch(() => false), 'main page loaded', 30000);
    const output = process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
    if (output) fs.mkdirSync(output, {recursive:true});
    const origin = await cdp.eval('location.href');
    const checkWindow = async (resize=null) => {
      const native = execFileSync('python', ['-c', `
import ctypes as c, sys
from ctypes import wintypes as w
u=c.windll.user32
u.SetProcessDPIAware()
@c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
def visit(hwnd,_):
    pid=w.DWORD()
    u.GetWindowThreadProcessId(hwnd,c.byref(pid))
    if pid.value==int(sys.argv[1]):
        rect=w.RECT()
        u.GetClientRect(hwnd,c.byref(rect))
        if rect.right>300 and rect.bottom>200:
            if int(sys.argv[2]) and not u.IsWindowVisible(hwnd):
                outer=w.RECT()
                u.GetWindowRect(hwnd,c.byref(outer))
                u.SetWindowPos(hwnd,None,0,0,int(sys.argv[2])+outer.right-outer.left-rect.right,int(sys.argv[3])+outer.bottom-outer.top-rect.bottom,0x16)
                u.GetClientRect(hwnd,c.byref(rect))
            print(rect.right,rect.bottom,u.IsWindowVisible(hwnd))
    return True
u.EnumWindows(visit,0)
`, String(child.pid),...(resize||[0,0]).map(String)], {windowsHide:true, encoding:'utf8'});
      await new Promise(r=>setTimeout(r,250));const [width,height] = await cdp.eval("[innerWidth*devicePixelRatio,innerHeight*devicePixelRatio]");
      const windows=native.trim().split(/\r?\n/).map(line=>line.split(" ").map(Number));
      assert(windows.some(([w,h,visible])=>!visible && Math.abs(w-width)<=1 && Math.abs(h-height)<=1),
        JSON.stringify({windows,width,height}));
      return [Math.round(width),Math.round(height)];
    };
    const original=await checkWindow();
    const failures=[];
    try {
    for (const mode of ['local','ssh','docker']) {
      await checkWindow([800,550]);
      const remote = mode !== 'local';
      if (remote) {
        const url = new URL('./ssh-workspace.html?mode='+mode, origin).href;
        await cdp.request('Page.navigate',{url});
        await until(()=>cdp.eval('location.href==='+JSON.stringify(url)+' && document.readyState==="complete" && !!window.wincmuxBindViewerFilters').catch(()=>false),mode+' load');
      }
      await checkWindow();
      const scan = (mode,lang) => {
        window.wincmuxI18n.setLanguage(lang);
        const errors=[];
        const clear = document.querySelector("#input-history-filters > button");
        if (!clear?.querySelector("svg") || !clear.getAttribute("aria-label") || clear.textContent.trim()) {
          errors.push(["date reset icon",clear?.textContent]);
        }
        const controls=[];
        const check=(d,label)=>{
          const b=d.getBoundingClientRect();
          if (!b.width) return;
          if (b.left< -1 || b.right>innerWidth+1 || b.top< -1 || b.bottom>innerHeight+1 || d.scrollWidth>d.clientWidth+2) errors.push([label,Math.round(b.left),Math.round(b.right),Math.round(b.bottom),d.scrollWidth-d.clientWidth]);
          for (const el of d.querySelectorAll("button,select,input,textarea,summary")){
            const r=el.getBoundingClientRect();
            if(!r.width||!r.height||!el.checkVisibility())continue;
            if(el.tagName==="BUTTON"||el.tagName==="SUMMARY"){
              const svg=el.querySelector(":scope > svg:only-child");
              const rect=svg?.getBoundingClientRect();
              const round=n=>Math.round(n*10)/10;
              const icon=rect?.width>0 && !el.textContent.trim();
              const dx=icon?round(rect.x+rect.width/2-r.x-r.width/2):null;
              const dy=icon?round(rect.y+rect.height/2-r.y-r.height/2):null;
              const name=el.id || el.className || el.getAttribute("aria-label") || el.tagName;
              controls.push({label,name,w:round(r.width),h:round(r.height),dx,dy});
            }
            if(r.left<b.left-2||r.right>b.right+2||el.tagName==="BUTTON"&&el.scrollWidth>el.clientWidth+3&&getComputedStyle(el).textOverflow!=="ellipsis")errors.push([label,el.id||el.className||el.textContent.slice(0,20),Math.round(r.width),el.scrollWidth-el.clientWidth]);
          }
        };
        const dialogs=[];
        for(const d of document.querySelectorAll("dialog:not([open]):not(#wsInfoOverlay):not(#shortcutOverlay)")){
          d.showModal();check(d,d.id||d.className);
          for(const tab of d.querySelectorAll("#activityPicker button")){
            if(tab.scrollWidth>tab.clientWidth)errors.push([tab.textContent,tab.scrollWidth,tab.clientWidth]);
          }
          dialogs.push(d.id||d.className||d.getAttribute("aria-label"));
          d.close();
        }
        for (const el of document.querySelectorAll(".panel-left,.panel-right,.top,.toolbar,#connectionForm,#setup,.terminal-launch"))check(el,el.id||el.className);
        const host=document.createElement("div");
        host.style.cssText="position:fixed;left:5px;top:50px;width:225px;height:160px;overflow:hidden;background:#111;z-index:99999";
        document.body.append(host);
        window.wincmuxTerminalSearch({loadAddon(){}},host);
        const bar=host.querySelector(".terminal-search");bar.hidden=false;
        bar.querySelector(".terminal-search-count").textContent="123/1500";
        const widths={};
        for(const size of [160,225,320,480]){
          host.style.width=size+"px";
          check(host,"terminal-search "+size);
          const w=bar.querySelector("input[type=search]").offsetWidth;
          widths[size]=w;
          if(w<100 || bar.scrollWidth>bar.clientWidth+1 || bar.scrollHeight>bar.clientHeight+1)errors.push(["search field",size,w]);
        }
        host.style.width="225px";
        host.id="audit-search";
        const anchor=document.createElement("button");
        anchor.style.cssText="position:fixed;bottom:16px;right:16px;width:32px;height:32px";
        document.body.append(anchor);
        window.wincmuxPaneHeader.openSettings(anchor,[{id:"test",label:"Test"}]);
        const menu=document.querySelector(".pane-pin-popover");
        if(menu.getBoundingClientRect().bottom>anchor.getBoundingClientRect().top) errors.push(["menu overlap"]);
        menu.hidePopover();
        window.wincmuxTerminalManagement.bindMenu(anchor,anchor,()=>[{label:"Test",run(){}}]);
        anchor.dispatchEvent(new KeyboardEvent("keydown",{key:"F10",shiftKey:true,bubbles:true}));
        const context=document.querySelector(".terminal-context-menu");
        if(!context.matches(":popover-open")||context.getBoundingClientRect().bottom>anchor.getBoundingClientRect().top)errors.push(["context menu"]);
        context.hidePopover();anchor.remove();
        if(mode!=="local"){
          const options=document.querySelector("#connectionOptions");
          options.hidden=false;
          options.open=true;
          check(options.querySelector("div"),"connection menu");
          options.open=false;
          options.hidden=true;
        }
        if(mode==="local"){
          document.querySelector("#appGrid").classList.remove("left-collapsed","right-collapsed");
          const rect=q=>document.querySelector(q).getBoundingClientRect();
          const side=rect(".panel-right"), toolbar=rect(".panel-center > .toolbar");
          if(innerWidth<=900 && (side.top<toolbar.bottom||side.top>toolbar.bottom+12))errors.push(["overlay",side.top,toolbar.bottom,side.bottom,rect("#appGrid").bottom]);
        }
        for(const tab of document.querySelectorAll("#activityPicker button")){
          if(tab.scrollWidth>tab.clientWidth)errors.push([tab.textContent,tab.scrollWidth,tab.clientWidth]);
        }
        if(mode==="ssh"){
          const manual=document.querySelector("#newSshMode");
          const alias=document.querySelector("#windowsSshMode");
          const initial=manual.getAttribute("aria-pressed")==="true"?manual:alias;
          for(const tab of [alias,manual]){
            tab.click();
            const boxes = (tab===alias?["alias","editSshConfig","refreshAliases"]:["host","user","port"])
              .map(id=>document.getElementById(id).getBoundingClientRect());
            if(boxes.some(r=>!r.width||Math.abs(r.bottom-boxes[0].bottom)>1))
              errors.push(["SSH fields",tab.id,boxes.map(b=>b.bottom)]);
            const actions = ["connect","testConnect"].map(id=>document.getElementById(id).getBoundingClientRect());
            if(actions.some(b=>!b.width||b.bottom>innerHeight+1||Math.abs(b.top-actions[0].top)>1))
              errors.push(["SSH actions",tab.id,actions.map(b=>b.bottom)]);
          }
          initial.click();
        }
        return {mode,lang,n:dialogs.length,dialogs,widths,width:innerWidth,height:innerHeight,errors,controls};
      };
      for (const size of [[800,550],[1024,680]]) {
        await checkWindow(size);
        for(const lang of ["ko","en"]){
          const report=await cdp.eval("("+scan+")("+JSON.stringify(mode)+","+JSON.stringify(lang)+")");
          if(output)fs.writeFileSync(path.join(output,mode+"-"+lang+"-"+size[0]+"-controls.json"),JSON.stringify(report.controls,null,2));
          const offCenter=report.controls.filter(c=>Math.abs(c.dx)>1 || Math.abs(c.dy)>1);
          console.log(JSON.stringify({...report,controls:report.controls.length,offCenter}));
          if(offCenter.length)failures.push({mode,lang,size,offCenter});
          if(report.errors.length)failures.push(report);
          if(output && size[0]===800){
            const clip={x:5,y:50,width:225,height:82,scale:2};
            const shot=await cdp.request("Page.captureScreenshot",{format:"png",fromSurface:true,clip});
            fs.writeFileSync(path.join(output,mode+"-"+lang+"-search.png"),Buffer.from(shot.data,"base64"));
          }
          await cdp.eval('document.getElementById("audit-search").remove()');
          if(output && mode==="local"){
            const clip=await cdp.eval('(()=>{const b=document.querySelector("#activityPicker").getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height,scale:2}})()');
            assert(clip.width>0);
            const shot=await cdp.request("Page.captureScreenshot",{format:"png",fromSurface:true,clip});
            fs.writeFileSync(path.join(output,lang+"-"+size[0]+"-tabs.png"),Buffer.from(shot.data,"base64"));
          }
        }
        await checkWindow();
      }
      if (!remote) {
        // Use the actual renderer with synthetic queue records. Never submit a follow-up.
        const queueProbe = async lang => {
          window.wincmuxI18n.setLanguage(lang);
          const composer = document.getElementById("terminalComposer");
          const queue = composer.querySelector(".pane-followup-queue");
          const previous = rpc;
          const details = queue.closest("details");
          const wasOpen = details.open;
          const oldStyle = composer.style.cssText;
          const hidden = composer.hidden;
          const errors = [];
          try {
            composer.hidden = false;
            composer.style.cssText = "position:fixed;top:0;left:0;display:block;z-index:9999";
            rpc = async (method, params) => {
              if (method !== "followup.list" || params.session_id !== "audit") return previous(method, params);
              return { items: [
                {id:"a",status:"pending",delivery_mode:"when_ready",prompt:"Test question ".repeat(12)},
                {id:"b",status:"failed",delivery_mode:"when_ready",result:"E".repeat(100),prompt:"Retry"}
              ] };
            };
            window.wincmuxFollowups.bindComposer("audit","audit");
            await window.wincmuxFollowups.refresh();
            await new Promise(resolve => setTimeout(resolve,50));
            if (!details.open) details.querySelector("summary").click();
            if (!details.open || !queue.getClientRects().length) errors.push({lang,action:"expand queue"});
            for (const width of [180,220,260,380,540]) {
              composer.style.width = width + "px";
              const prompt = queue.querySelector(".pane-followup-queue-row span");
              if (queue.children.length !== 2 || prompt?.clientWidth < 64 || !prompt?.title ||
                  queue.scrollWidth > queue.clientWidth + 1) {
                errors.push({lang,width,available:queue.clientWidth,content:queue.scrollWidth,question:prompt?.clientWidth});
              }
              for (const button of queue.querySelectorAll("button")) {
                button.focus();
                const bounds = button.getBoundingClientRect();
                const panel = queue.getBoundingClientRect();
                if (document.activeElement !== button || bounds.left < panel.left-1 || bounds.right > panel.right+1) {
                  errors.push({lang,width,action:button.title||button.textContent,active:document.activeElement.id,disabled:button.disabled,open:document.querySelector("dialog[open]")?.id, left:bounds.left,right:bounds.right,container:[panel.left,panel.right]});
                }
              }
            }
          } finally {
            window.wincmuxFollowups.bindComposer(null,null);
            rpc = previous;
            details.open = wasOpen;
            composer.hidden = hidden;
            composer.style.cssText = oldStyle;
          }
          return errors;
        };
        for (const lang of ["ko","en"]) {
          const errors = await cdp.eval("("+queueProbe+")("+JSON.stringify(lang)+")");
          failures.push(...errors);
          console.log("queue",lang,JSON.stringify(errors));
        }
      }
    }
    } finally { await checkWindow(original); }
    assert.deepEqual(failures,[]);
  }finally{cdp?.close();child.kill();}
}
run().catch(e=>{console.error(e);process.exitCode=1});
