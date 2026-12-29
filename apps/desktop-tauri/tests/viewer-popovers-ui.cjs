const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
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
    const checkWindow = () => require("./check-hidden-window.cjs")(cdp,child);
    for (const mode of ['local','ssh','docker']) {
      const remote = mode !== 'local';
      if (remote) {
        const url = new URL('./ssh-workspace.html?mode='+mode, origin).href;
        await cdp.request('Page.navigate',{url});
        await until(()=>cdp.eval('location.href==='+JSON.stringify(url)+' && document.readyState==="complete" && !!window.wincmuxBindViewerFilters').catch(()=>false),mode+' load');
      }
      await checkWindow();
      if(remote){
        const checkRemoteSize = async (width,height) => {
          const frame=document.createElement("iframe");
          frame.style.cssText="position:fixed;inset:0;border:0;width:"+width+"px;height:"+height+"px";
          const loaded=new Promise(resolve=>frame.onload=resolve);
          const styles=[...document.querySelectorAll('link[rel="stylesheet"]')].map(link=>link.outerHTML).join("");
          const layout=document.body.cloneNode(true);
          layout.querySelectorAll("script,iframe").forEach(node=>node.remove());
          frame.srcdoc="<!doctype html>"+styles+layout.outerHTML;
          document.body.append(frame);
          try{
            await loaded;
            const doc=frame.contentDocument, id=key=>doc.getElementById(key);
            id("setup").hidden=true;
            doc.body.classList.toggle("workspace-child",width===400);
            id("workspaceSidebar").hidden=width===400;
            for(const key of ["workspace","workArea","remoteViewer","remoteViewerResize"])id(key).hidden=false;
            const panes=id("panes"), area=id("workArea");
            panes.innerHTML='<div class="pane-split"><div class="pane"></div><div class="pane-split-divider"></div><div class="pane"></div></div>';
            const action=doc.createElement("button");
            action.textContent="…";
            action.style.alignSelf="flex-end";
            panes.querySelector(".pane:last-child").append(action);
            const reachable=el=>{
              el.focus();
              const rect=el.getBoundingClientRect();
              const hit=doc.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
              return doc.activeElement===el && el.contains(hit);
            };
            area.scrollTop=area.scrollHeight;
            const viewer=id("remoteViewer").getBoundingClientRect().bottom<=height+1 && reachable(id("closeRemoteViewer"));
            panes.scrollLeft=panes.scrollWidth;
            const reach=reachable(action) && panes.querySelector(".pane:last-child").getBoundingClientRect().right<=panes.getBoundingClientRect().right+1;
            return {height:panes.clientHeight,reach,viewer};
          }finally{frame.remove();}
        };
        for(const size of [[400,280],[780,550],[800,550]]){
          const stats=await cdp.eval("("+checkRemoteSize+")("+size.join(",")+")");
          assert(stats.height>0 && stats.reach && stats.viewer,mode+" "+size+" "+JSON.stringify(stats));
        }
      }
      const setup = (remote,width,language) => {
        const id = name => document.getElementById(name);
        window.wincmuxI18n.setLanguage(language);
        const v = id(remote?'remoteViewer':'workspaceViewer');
        for(let node=v;node;node=node.parentElement) node.hidden=false;
        if(remote) id('setup').hidden=true;
        v.style.cssText='position:fixed;z-index:10;top:12px;right:12px;bottom:12px;width:'+width+'px';
        const show = ids => ids.forEach(key=>{id(key).hidden=false;id(key).disabled=false;});
        if(remote) {
          show(['previewHeader','remoteCopyOptions','downloadRemoteFile','searchForm']);
          id('previewTitle').textContent='.gitignore';
          id('language').textContent='bash';
        } else {
          show(['viewerLanguageSelect','viewerLanguageSearchBtn','viewerFindBar','viewerFolderBar','viewerSearchForm','viewerCopyOptions']);
          id('viewerLanguageSelect').options[0].textContent=language==='ko'?'언어 자동 · bash':'Automatic · bash';
          id('viewerPreviewTitle').textContent='.gitignore';
        }
        v.querySelector('.viewer-copy-path').textContent='folder/'.repeat(35)+'name.md';
        v.querySelector('#previewSizeMenu select').value='64';
        return v.offsetWidth;
      };
      const inspect=()=>{
        const menu=document.querySelector(':popover-open');
        if(!menu) return {error:'closed'};
        const b=menu.getBoundingClientRect();
        const clipped=[...menu.querySelectorAll('input,select,button,label,summary')].filter(el=>{
          const r=el.getBoundingClientRect();
          return r.width && (r.left<b.left-1 || r.right>b.right+1);
        }).map(el=>el.id||el.tagName);
        const v=menu.closest('section').getBoundingClientRect();
        const find=document.querySelector('#viewerFindBar');
        const splitArrows=find && Math.abs(find.querySelector('#viewerFindPrevious').getBoundingClientRect().y-find.querySelector('#viewerFindNext').getBoundingClientRect().y)>1;
        return {id:menu.id,x:b.x,y:b.y,w:b.width,h:b.height,clipped,overflow:menu.scrollWidth-menu.clientWidth,splitArrows,
          fitsViewer:b.left>=v.left-1 && b.right<=v.right+1,
          inside:b.left>=0 && b.top>=0 && b.right<=innerWidth+1 && b.bottom<=innerHeight+1 && b.width>0 && b.height>0};
      };
      for(const lang of ['ko','en']) for(const width of (remote?[300,320,524,760]:[320,524,760])) {
        await cdp.eval('('+setup+')('+[remote,width,JSON.stringify(lang)].join(',')+')');
        if(remote){
          const headerFits=await cdp.eval(`(()=>{
            const bar=document.querySelector("#remoteViewer > header").getBoundingClientRect();
            return [".remote-task-open","#closeRemoteViewer"].every(selector=>{
              const box=document.querySelector(selector)?.getBoundingClientRect();
              return box?.width>0 && box.left>=bar.left && box.right<=bar.right+1 &&
                box.top>=bar.top && box.bottom<=bar.bottom+1;
            });
          })()`);
          assert(headerFits,mode+" "+lang+" "+width+" viewer header buttons");
        }
        const folders=await cdp.eval(`(()=>{
          const commands=document.querySelector('.viewer-folder-commands');
          const hidden=commands.closest('[hidden]');
          if(hidden)hidden.hidden=false;
          const rect=commands.getBoundingClientRect();
          const search=document.querySelector('#searchForm .search-primary,#viewerSearchForm > .workspace-viewer-search-line');
          const buttons=[...commands.querySelectorAll('button:not([hidden])'),...search.querySelectorAll('button')];
          const icons=buttons.every(b=>b.title && b.getAttribute("aria-label") && b.querySelector('svg') &&
            b.offsetWidth>=32 && b.offsetHeight>=32 && !b.textContent.trim());
          const input=search.querySelector("input");
          const fits=rect.width>0 && commands.scrollWidth<=commands.clientWidth+1 && search.scrollWidth<=search.clientWidth+1 &&
            input.offsetWidth >= Math.min(96,search.clientWidth-1);
          const toggle=search.querySelector('[data-pane-icon=filter]');
          const content=document.querySelector('#viewerContentInput,#searchContent');
          content.value="sample";
          content.dispatchEvent(new Event("input",{bubbles:true}));
          const badge=toggle.dataset.count==="1" && toggle.title.includes("1") && !!toggle.querySelector("svg");
          content.value="";
          content.dispatchEvent(new Event("input",{bubbles:true}));
          if(hidden)hidden.hidden=true;
          return {icons,fits,badge,clear:!toggle.dataset.count,width:rect.width,input:input.offsetWidth,buttons:buttons.map(b=>[b.id,b.title,b.offsetWidth,b.offsetHeight])};
        })()`);
        assert(folders.icons && folders.fits && folders.badge && folders.clear,mode+" "+width+" folder commands "+JSON.stringify(folders));
        for(const selector of ['.preview-settings',remote?'#searchOptionsToggle':'#viewerSearchOptionsToggle',remote?'#remoteCopyOptions':'#viewerCopyOptions']){
          await cdp.eval('document.querySelector('+JSON.stringify(selector)+').click()');
          await new Promise(resolve=>setTimeout(resolve,100));
          const info=await cdp.eval('('+inspect+')()');
          const label=mode+' '+lang+' '+width+' '+selector;
          if(output && width!==760 && selector==='.preview-settings'){
            const clip=await cdp.eval('(()=>{const b=document.querySelector(".preview-settings").closest("section").getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:Math.min(320,b.height),scale:1}})()');
            const shot=await cdp.request('Page.captureScreenshot',{format:'png',fromSurface:true,clip});
            fs.writeFileSync(path.join(output,mode+'-'+lang+'-'+width+'.png'),Buffer.from(shot.data,'base64'));
          }
          assert(info.inside && info.overflow<=1 && !info.clipped.length && !info.splitArrows,label+JSON.stringify(info));
          if(selector==='.preview-settings') assert(info.fitsViewer,label+JSON.stringify(info));
          await cdp.eval('document.querySelector(":popover-open").hidePopover()');
        }
      }
      await cdp.eval('document.querySelector(".preview-settings").click()');
      await new Promise(resolve=>setTimeout(resolve,100));
      await cdp.eval(`(()=>{
        const v=document.querySelector(".preview-settings").closest("section");
        v.style.width="320px";
        v.style.top="calc(100vh - 155px)";
        v.style.bottom="auto";
        v.style.height="420px";
      })()`);
      await new Promise(resolve=>setTimeout(resolve,180));
      const flipped=await cdp.eval('('+inspect+')()');
      const anchor=await cdp.eval('document.querySelector(".preview-settings").getBoundingClientRect().top');
      assert(flipped.inside && flipped.fitsViewer && flipped.y+flipped.h<=anchor,mode+JSON.stringify({flipped,anchor}));
      await cdp.request('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await cdp.request('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await until(()=>cdp.eval('!document.querySelector(":popover-open")'),mode+' Escape closes menu');
      await checkWindow();
      console.log(mode+' passed popup checks, live resize, upward placement and Escape');
    }
  } finally {
    cdp?.close();
    child.kill();
  }
}

run().catch(error => { console.error(error); process.exitCode=1; });
