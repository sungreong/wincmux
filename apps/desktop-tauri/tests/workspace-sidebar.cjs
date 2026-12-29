const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { until, portNumber, connect } = require('./benchmark.cjs');

async function run() {
  const root = path.resolve(__dirname, '../../..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-sidebar-'));
  const first = path.join(temp, 'project-a', 'duplicate');
  const second = path.join(temp, 'project-b', 'duplicate');
  const third = path.join(temp, 'project-c', 'duplicate');
  const other = path.join(temp, 'project-b', 'different');
  for (const folder of [first, second, third, other]) fs.mkdirSync(folder, { recursive: true });
  const port = await portNumber();
  const pipe = '\\\\.\\pipe\\wincmux-sidebar-' + randomUUID();
  const child = spawn(process.env.WINCMUX_ACTIVITY_TEST_EXE || path.join(root, 'apps/desktop-tauri/src-tauri/target/release/wincmux-tauri.exe'), ['--benchmark-hidden'], {
    windowsHide: true, stdio: 'ignore', env: {
      ...process.env,
      ...(process.argv.includes("--codegraph-onboarding") ? {
        [Object.keys(process.env).find(key=>key.toUpperCase()==="PATH")]:[path.dirname(process.execPath),path.join(process.env.SystemRoot,"System32"),process.env.SystemRoot].join(";")
      } : {}),
      WINCMUX_TAURI_DATA_DIR: path.join(temp, 'data'),
      WINCMUX_TAURI_PIPE: pipe,
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling`
    }
  });
  let cdp;
  try {
    cdp = await connect(port, child);
    await until(() => cdp.eval('typeof state!=="undefined" && state.bootstrapReady===true'), 'sidebar bootstrap');
    if(process.argv.includes("--codegraph")) return await require("./codegraph-ui.cjs")(cdp,first,pipe);
    if(process.argv.includes("--codegraph-onboarding")) return await require("./codegraph-onboarding.cjs")(cdp,first,second,temp);
    if(process.argv.includes("--groups")) return await require("./group-status.cjs")(cdp,"local",first);
    if(process.argv.includes("--appearance")) return await require("./workspace-appearance.cjs")(cdp,first,second);
    if(process.argv.includes("--clone")) return await require("./workspace-clone.cjs")(cdp,temp);
    for (const mode of ['simple', 'compact', 'detail']) {
      const layout = await cdp.eval(`(() => {
        appGrid.style.setProperty('--left-panel-width','220px');
        workspaceList.style.maxHeight='150px';
        const rows=Array.from({length:10},(_,i)=>renderWorkspaceRow({
          id:'actions-'+i,name:['WinCMux','WinCMux MCP Verification','AI Monitoring'][i] || 'Project '+i,path:'project-'+i
        },i,new Map(), '${mode}'));
        workspaceList.replaceChildren(...rows);
        const row=rows[1], toggle=row.querySelector('.ws-actions-toggle');
        toggle.click();
        const bounds=row.getBoundingClientRect(), next=rows[2].getBoundingClientRect();
        const buttons=[...row.querySelectorAll('.ws-actions button')];
        const visible=buttons.every((button,index)=>{
          const b=button.getBoundingClientRect();
          return button.title && button.getAttribute('aria-label') && button.querySelector('svg') &&
            b.width>=24 && b.height>=30 &&
            (!index ? b.bottom+2<=buttons[1].getBoundingClientRect().top :
              b.top===buttons[1].getBoundingClientRect().top &&
              (index===1 || b.left>=buttons[index-1].getBoundingClientRect().right+2)) &&
            b.top>=toggle.getBoundingClientRect().bottom &&
            b.bottom<=bounds.bottom && b.bottom<=next.top &&
            b.left>=bounds.left && b.right<=bounds.right &&
            button.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
        });
        return {count:buttons.length,visible,rects:buttons.map(b=>[b.className,b.getBoundingClientRect().left,b.offsetWidth,b.getBoundingClientRect().top])};
      })()`);
      assert.equal(layout.count,7,mode);
      assert.ok(layout.visible,mode+" "+JSON.stringify(layout.rects));
      if (mode==='simple') {
        const shot=await cdp.request('Page.captureScreenshot',{format:'png',fromSurface:true});
        fs.mkdirSync(path.join(root,'artifacts'),{recursive:true});
        fs.writeFileSync(path.join(root,'artifacts','workspace-actions.png'),Buffer.from(shot.data,'base64'));
      }
      const closed = await cdp.eval(`(() => {
        const row=workspaceList.children[1], toggle=row.querySelector('.ws-actions-toggle');
        row.querySelector('.ws-profile-btn').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        const restored=row.querySelector('.ws-actions').hidden && toggle.getAttribute('aria-expanded')==='false' && document.activeElement===toggle;
        workspaceList.style.removeProperty('max-height');
        appGrid.style.removeProperty('--left-panel-width');
        renderWorkspaces();
        return restored;
      })()`);
      assert.equal(closed,true,mode+' menu closes on Escape');
    }
    assert.equal(await cdp.eval('document.getElementById("shutdownAllBtn")'), null);
    assert.equal(await cdp.eval('document.getElementById("workspaceNotepad").hidden'), true);
    await cdp.eval('document.getElementById("workspaceNotepadToggle").click()');
    assert.equal(await cdp.eval('document.getElementById("workspaceNotepadToggle").getAttribute("aria-expanded")'), 'true');
    await cdp.eval(`(() => {const el=document.getElementById('workspaceNotepad');el.value='saved note';el.dispatchEvent(new Event('input'));})()`);
    await until(() => cdp.eval('Object.values(state.workspaceNotes).includes("saved note")'), 'note saved');
    await cdp.eval('document.getElementById("workspaceNotepadToggle").click()');
    assert.equal(await cdp.eval('document.getElementById("workspaceNotepad").hidden'), true);

    const ids = {};
    for (const [name, folder] of [['first', first], ['second', second], ['other', other]]) {
      ids[name] = (await cdp.eval(`rpc('workspace.create',${JSON.stringify({ name, path: folder, backend: 'custom' })})`)).workspace.id;
    }
    await cdp.eval('loadWorkspaces()');
    const group = () => cdp.eval('document.querySelector(".ws-folder-header .ws-folder-title")?.textContent');
    assert.equal(await group(), 'duplicate');
    assert.equal(await cdp.eval('document.querySelectorAll(".ws-folder-member").length'), 2);
    assert.equal(await cdp.eval('state.workspaceListMode'), 'compact');
    const toggleTop = () => cdp.eval(`(() => {
      const actions=document.getElementById("ws-actions-"+${JSON.stringify(ids.second)});
      actions.parentElement.querySelector(".ws-actions-toggle").click();
      actions.querySelector(".ws-pin-btn").click();
    })()`);
    await toggleTop();
    await cdp.eval("loadWorkspaces()");
    assert.equal(await cdp.eval('workspaceList.querySelector(".ws-title").textContent'), "second");
    assert.equal(await cdp.eval('workspaceList.querySelector(".ws-favorite-btn").getAttribute("aria-pressed")'), "false");
    await toggleTop();
    assert.equal(await group(), "duplicate");
    await cdp.eval(`(()=>{const input=document.getElementById('workspaceSearchInput');input.value='project-a';input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    assert.equal(await cdp.eval('document.querySelectorAll("#workspaceList li:not(.ws-empty)").length'), 1);
    await cdp.eval(`workspaceSearchInput.value='unmatched-90218';workspaceSearchInput.dispatchEvent(new Event("input"))`);
    assert.ok(await cdp.eval('!!document.querySelector(".ws-empty") && !!document.querySelector(".ws-reset-filters")?.offsetHeight'));
    await cdp.eval('document.querySelector(".ws-reset-filters").click()');
    assert.ok(await cdp.eval('!workspaceSearchInput.value && document.activeElement===workspaceSearchInput && !document.querySelector(".ws-empty")'));
    await cdp.eval(`(()=>{const input=document.getElementById('workspaceSearchInput');input.value='';input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await cdp.eval(`(async()=>{await rpc('workspace.pin',{id:${JSON.stringify(ids.other)},pinned:true});await loadWorkspaces()})()`);
    await cdp.eval('document.getElementById("workspaceFavoriteOnly").click()');
    assert.equal(await cdp.eval('document.querySelectorAll("#workspaceList li:not(.ws-empty)").length'), 1);
    assert.equal(await cdp.eval('document.querySelector("#workspaceList .ws-title").textContent'), 'other');
    assert.equal(await cdp.eval('document.querySelector("#workspaceList .ws-favorite-btn").getAttribute("aria-pressed")'), 'true');
    assert.equal(await cdp.eval('document.querySelector("#workspaceList .ws-pinned-mark")'), null);
    assert.equal(await cdp.eval('document.querySelector("#workspaceList .ws-actions").contains(document.querySelector("#workspaceList .ws-favorite-btn"))'), false);
    await cdp.eval('document.querySelector("#workspaceList .ws-favorite-btn").focus();document.activeElement.click()');
    await until(()=>cdp.eval('!!document.querySelector(".ws-empty") && document.activeElement===workspaceSearchInput'),"last favorite returns to search");
    await cdp.eval(`(async()=>{await rpc('workspace.pin',{id:${JSON.stringify(ids.other)},pinned:true});await loadWorkspaces()})()`);
    await cdp.eval('document.getElementById("workspaceFavoriteOnly").click()');
    const toggleOtherFavorite = `([...document.querySelectorAll('#workspaceList li')].find(row=>row.querySelector('.ws-title')?.textContent==='other').querySelector('.ws-favorite-btn').click())`;
    await cdp.eval('document.querySelector("#workspaceList .ws-favorite-btn[aria-pressed=true]").focus()');
    await cdp.eval(toggleOtherFavorite);
    await until(() => cdp.eval(`state.workspaces.find(ws=>ws.id===${JSON.stringify(ids.other)})?.pinned===0`), 'favorite removed by star');
    assert.equal(await cdp.eval("document.activeElement.dataset.workspaceId"),ids.other);
    assert.equal(await cdp.eval(`([...document.querySelectorAll('#workspaceList li')].find(row=>row.querySelector('.ws-title')?.textContent==='other').querySelector('.ws-favorite-btn').getAttribute('aria-pressed'))`), 'false');
    await cdp.eval(toggleOtherFavorite);
    await until(() => cdp.eval(`state.workspaces.find(ws=>ws.id===${JSON.stringify(ids.other)})?.pinned===1`), 'favorite restored by star');
    await cdp.eval('document.getElementById("workspaceSortSelect").value="name";document.getElementById("workspaceSortSelect").dispatchEvent(new Event("change"))');
    assert.equal(await cdp.eval('state.workspaceSidebarOptions.sort'), 'name');
    await cdp.eval('document.getElementById("workspaceSortSelect").value="manual";document.getElementById("workspaceSortSelect").dispatchEvent(new Event("change"))');
    const narrowLayout = await cdp.eval(`(() => {
      const row=renderWorkspaceRow({id:'layout-fixture',name:'markdown-pattern-studio',path:'C:\\\\Users\\\\demo-user\\\\Documents\\\\ProjectCode\\\\markdown-pattern-studio',pinned:1,running_count:3},0,new Map([['layout-fixture',5]]),'compact');
      const unpinned=renderWorkspaceRow({id:'layout-other',name:'WinTodoList',path:'C:\\\\app\\\\WinTodoList',pinned:0,running_count:0},1,new Map(),'compact');
      workspaceList.replaceChildren(row,unpinned);
      const result=[];
      for (const width of [220,260,320]) {
        appGrid.style.setProperty('--left-panel-width',width+'px');
        const box=selector=>row.querySelector(selector).getBoundingClientRect();
        const title=box('.ws-title'), favorite=box('.ws-favorite-btn'), toggle=box('.ws-actions-toggle'), unread=box('.ws-unread-badge');
        const path=box('.ws-path'), running=box('.ws-running-badge');
        const before={width,titleClear:title.right<=favorite.left && favorite.right<=toggle.left,pathClear:path.right<=running.left && running.right<=unread.left,rowFits:box('.ws-title-row').right<=box('.ws-meta-row').right,starsAligned:Math.abs(favorite.left-unpinned.querySelector('.ws-favorite-btn').getBoundingClientRect().left)<1};
        row.querySelector('.ws-actions-toggle').click();
        const actions=box('.ws-actions');
        result.push({...before,actionsBelow:actions.top>=title.bottom,actionsFit:actions.right<=row.getBoundingClientRect().right});
        row.querySelector('.ws-actions-toggle').click();
      }
      appGrid.style.removeProperty('--left-panel-width');
      renderWorkspaces();
      return result;
    })()`);
    assert.deepEqual(narrowLayout, [220,260,320].map(width=>({width,titleClear:true,pathClear:true,rowFits:true,starsAligned:true,actionsBelow:true,actionsFit:true})));
    await cdp.eval(`(() => {
      const row=renderWorkspaceRow({id:'narrow-preview',name:'markdown-pattern-studio',path:'C:\\\\Users\\\\demo-user\\\\Documents\\\\ProjectCode\\\\markdown-pattern-studio',pinned:1,running_count:3},0,new Map([['narrow-preview',5]]),'compact');
      workspaceList.replaceChildren(row);
      appGrid.style.setProperty('--left-panel-width','220px');
      row.querySelector('.ws-actions-toggle').click();
    })()`);
    const narrowShot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'artifacts', 'workspace-narrow-0.2.125.png'), Buffer.from(narrowShot.data, 'base64'));
    await cdp.eval("appGrid.style.removeProperty('--left-panel-width');renderWorkspaces()");
    await cdp.eval(`(()=>{const real=state.workspaces;state.workspaces=[...Array.from({length:14},(_,i)=>({id:'fake-'+i,name:'fake-'+i,path:'C:\\\\unique-'+i,pinned:0,running_count:0})),...real];workspaceLastRenderedSelection=null;renderWorkspaces()})()`);
    assert.equal(await cdp.eval('document.getElementById("workspacePager").hidden'), false);
    const sizes = await cdp.eval(`(()=>{
      const pager=document.getElementById("workspacePager");
      const original=pager.style.cssText, results=[];
      for(const width of [220,240,320]){
        pager.style.width=width+"px";
        const rects=[...pager.children].map(el=>el.getBoundingClientRect());
        const centers=rects.map(b=>b.top+b.height/2);
        const arrows=[...pager.querySelectorAll("button svg")].map(svg=>{
          const p=svg.parentNode.getBoundingClientRect(),r=svg.getBoundingClientRect();
          return Math.abs(r.y+r.height/2-p.y-p.height/2);
        });
        results.push({width,heights:rects.slice(1).map(b=>b.height),delta:Math.max(...centers)-Math.min(...centers),arrows,overflow:pager.scrollWidth-pager.clientWidth});
      }
      pager.style.cssText=original;
      return results;
    })()`);
    console.log("Pager measurements",sizes);
    for(const line of sizes){
      assert.deepEqual(line.heights,[32,32,32]);
      assert(line.delta<=1 && line.arrows.length===2 && line.arrows.every(v=>v<=1) && line.overflow<=1,JSON.stringify(line));
    }
    if(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR){
      const {data}=await cdp.request("Page.captureScreenshot",{format:"png",fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,"workspace-pager.png"),Buffer.from(data,"base64"));
    }
    assert.equal(await cdp.eval('state.workspaceSidebarOptions.page'), 1, 'selected grouped workspace is shown on its page');
    assert.equal(await cdp.eval('document.querySelectorAll(".ws-folder-member").length'), 2);
    await cdp.eval('document.getElementById("workspacePagePrevious").click()');
    assert.equal(await cdp.eval('document.getElementById("workspaceCurrentJump").hidden'), false);
    await cdp.eval('document.getElementById("workspaceCurrentJump").click()');
    assert.equal(await cdp.eval('state.workspaceSidebarOptions.page'), 1);
    await cdp.eval('loadWorkspaces()');
    const navigatorShot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'artifacts', 'workspace-navigator-0.2.123.png'), Buffer.from(navigatorShot.data, 'base64'));
    await cdp.eval('document.getElementById("toggleWorkspaceCreateBtn").click()');
    assert.equal(await cdp.eval('!!document.querySelector("#pickFolderBtn svg") && !document.getElementById("pickFolderBtn").textContent.trim()'), true);
    assert.equal(await cdp.eval('!!document.querySelector("#createWorkspaceBtn svg") && !document.getElementById("createWorkspaceBtn").textContent.trim()'), true);
    assert.equal(await cdp.eval('document.getElementById("pickFolderBtn").getAttribute("aria-label")'), '폴더 찾아보기');
    assert.equal(await cdp.eval('document.getElementById("wsPathInput").getBoundingClientRect().width > document.getElementById("wsNameInput").getBoundingClientRect().width'), true);
    assert.equal(await cdp.eval('document.querySelector(".ws-folder-member .ws-path").textContent'), first);
    assert.equal(await cdp.eval('getComputedStyle(document.querySelector(".ws-folder-member .ws-path")).whiteSpace'), 'nowrap');
    assert.equal(await cdp.eval('document.querySelector(".ws-folder-member .ws-path").tagName'), 'BUTTON');
    await cdp.eval('document.getElementById("workspaceDetailBtn").click()');
    assert.equal(await cdp.eval('document.querySelectorAll(".ws-detail-expanded").length'), 1);
    assert.equal(await cdp.eval('getComputedStyle(document.querySelector(".ws-detail-expanded .ws-path")).whiteSpace'), 'normal');
    assert.equal(await cdp.eval('document.querySelector(".ws-folder-member .ws-actions").hidden'), true);
    await cdp.eval('document.querySelector(".ws-folder-member .ws-actions-toggle").click()');
    assert.equal(await cdp.eval('document.querySelector(".ws-folder-member .ws-actions-toggle").getAttribute("aria-expanded")'), 'true');
    assert.equal(await cdp.eval('!!document.querySelector(".ws-folder-member .ws-actions .ws-info-btn")'), true);
    await cdp.eval('document.querySelector(".ws-folder-member .ws-info-btn").click()');
    assert.equal(await cdp.eval('document.getElementById("wsInfoPath").value'), first);
    await cdp.eval('document.getElementById("wsInfoCloseBtn").click()');
    await cdp.eval('document.querySelector(".ws-folder-toggle").click()');
    assert.equal(await cdp.eval('document.querySelectorAll(".ws-folder-member[hidden]").length'), 2);
    await cdp.eval('document.getElementById("workspaceSimpleBtn").click()');
    assert.equal(await cdp.eval('state.workspaceListMode'), 'simple');
    assert.equal(await cdp.eval('document.querySelector("#workspaceList li.ws-simple .ws-path") !== null'), true);
    assert.equal(await cdp.eval('getComputedStyle(document.querySelector("#workspaceList li.ws-simple .ws-path")).display'), 'none');
    await cdp.eval('document.querySelector(".ws-folder-member .ws-info-btn").click()');
    assert.equal(await cdp.eval('document.getElementById("wsInfoPath").value'), first);
    assert.equal(await cdp.eval('document.getElementById("wsInfoCopyPath").getAttribute("aria-label")'), '폴더 경로 복사');
    await cdp.eval('document.getElementById("wsInfoCloseBtn").click()');
    const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'artifacts', 'workspace-sidebar-0.2.92.png'), Buffer.from(screenshot.data, 'base64'));
    await cdp.eval('document.querySelector(".ws-folder-toggle").click()');
    assert.equal(await cdp.eval('document.querySelectorAll(".ws-folder-member[hidden]").length'), 0);
    const expanded = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(root, 'artifacts', 'workspace-sidebar-expanded-0.2.92.png'), Buffer.from(expanded.data, 'base64'));
    await cdp.eval('document.querySelector(".ws-folder-toggle").click()');

    const count = await cdp.eval('state.workspaces.length');
    const prepareDuplicate = `wsPathInput.value=${JSON.stringify(first)};wsNameInput.value='duplicate again';`;
    await cdp.eval(`(()=>{wsPathInput.value=${JSON.stringify(third)};wsNameInput.value='same folder name';document.getElementById('createWorkspaceBtn').click()})()`);
    await until(() => cdp.eval('document.getElementById("workspaceDuplicateDialog").open'), 'same-name duplicate dialog opens');
    assert.equal(await cdp.eval('document.getElementById("workspaceDuplicateNewPath").textContent'), third);
    assert.equal(await cdp.eval('document.querySelectorAll("#workspaceDuplicateExisting li").length'), 2);
    assert.match(await cdp.eval('document.getElementById("workspaceDuplicateExisting").textContent'), /project-a/);
    assert.equal(await cdp.eval('state.workspaces.length'), count);
    const duplicateScreenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(root, 'artifacts', 'workspace-duplicate-0.2.92.png'), Buffer.from(duplicateScreenshot.data, 'base64'));
    await cdp.eval('document.querySelector("#workspaceDuplicateDialog [value=cancel]").click()');
    await until(() => cdp.eval('!document.getElementById("workspaceDuplicateDialog").open && !document.getElementById("createWorkspaceBtn").disabled'), 'same-name duplicate canceled');
    assert.equal(await cdp.eval('state.workspaces.length'), count);
    await cdp.eval(`(()=>{${prepareDuplicate}document.getElementById('createWorkspaceBtn').click()})()`);
    await until(() => cdp.eval('document.getElementById("workspaceDuplicateDialog").open'), 'same-path duplicate dialog opens');
    assert.equal(await cdp.eval('document.getElementById("workspaceDuplicateNewPath").textContent'), first);
    assert.equal(await cdp.eval('state.workspaces.length'), count);
    await cdp.eval('document.querySelector("#workspaceDuplicateDialog [value=create]").click()');
    await until(() => cdp.eval(`state.workspaces.length === ${count + 1}`), 'confirmed duplicate created');
    assert.equal(await cdp.eval('state.workspaces.length'), count + 1);
    assert.equal(await cdp.eval('document.querySelectorAll(".ws-folder-member").length'), 3);

    await cdp.eval('window.__sidebarReloadMarker=true');
    await cdp.request('Page.reload');
    await until(() => cdp.eval('window.__sidebarReloadMarker!==true && typeof state!=="undefined" && state.bootstrapReady===true').catch(() => false), 'sidebar reload');
    assert.equal(await cdp.eval('state.workspaceListMode'), 'simple');
    assert.equal(await cdp.eval('document.getElementById("workspaceNotepad").hidden'), true);
    assert.equal(await cdp.eval('document.querySelectorAll(".ws-folder-member[hidden]").length'), 3);
    await cdp.eval(`(async()=>{window.__deletePrompt='';window.confirm=message=>{window.__deletePrompt=message;return false};await deleteWorkspaceById(${JSON.stringify(ids.other)})})()`);
    assert.equal(await cdp.eval('window.__deletePrompt'), '', 'empty workspace deletes without asking');
    assert.equal(await cdp.eval(`state.workspaces.some(workspace=>workspace.id===${JSON.stringify(ids.other)})`), false);

    const started = await cdp.eval(`rpc('session.run',${JSON.stringify({ workspace_id: ids.first, cmd: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: first })})`);
    await cdp.eval('loadWorkspaces()');
    assert.equal(await cdp.eval(`state.workspaces.find(ws=>ws.id===${JSON.stringify(ids.first)}).running_count`), 1);
    const sessionId = started.session.session_id;
    const terminalPid = started.session.pid;
    const denied = await cdp.eval(`rpc('workspace.delete',{id:${JSON.stringify(ids.first)}}).then(()=>'',error=>String(error))`);
    assert.match(denied, /confirmation required/);
    await cdp.eval(`(async()=>{window.__deletePrompt='';window.confirm=message=>{window.__deletePrompt=message;return false};await deleteWorkspaceById(${JSON.stringify(ids.first)})})()`);
    assert.match(await cdp.eval('window.__deletePrompt'), /터미널 1개가 실행 중/);
    assert.equal((await cdp.eval(`rpc('session.list',{workspace_id:${JSON.stringify(ids.first)}})`)).sessions.find(session => session.id === sessionId).status, 'running');
    await cdp.eval(`(async()=>{window.confirm=()=>true;await deleteWorkspaceById(${JSON.stringify(ids.first)})})()`);
    assert.equal(await cdp.eval(`state.workspaces.some(workspace=>workspace.id===${JSON.stringify(ids.first)})`), false);
    await until(() => { try { process.kill(terminalPid, 0); return false; } catch { return true; } }, 'deleted workspace terminal exits');
    console.log(JSON.stringify({ notesCollapsed: true, exactFolderGrouping: true, duplicateConfirmation: true, compactIconButtons: true, visibleFolderPath: true, simpleMode: true, persisted: true, emptyWorkspaceDelete: true, runningWorkspaceConfirmation: true, terminalClosed: true }));
  } finally {
    if (cdp) { await cdp.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(() => {}); cdp.close(); }
    if (child.exitCode === null) child.kill();
  }
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
