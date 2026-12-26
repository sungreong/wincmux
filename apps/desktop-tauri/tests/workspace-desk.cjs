const assert=require("node:assert/strict");
module.exports=async({host,kind,attach,until,shot,list,delay,port,temp,id})=>{
  const local=kind==="local";
  const read=page=>page.eval(local?'JSON.stringify([state.selectedWorkspaceId,leafPanes().map(p=>[p.pane_id,state.paneSessions[p.pane_id]])])':'JSON.stringify([...document.querySelectorAll(".pane")].map(p=>p.querySelector("strong")?.textContent))');
  const original=await read(host);
  const open=async(n)=>{
    const known=new Set((await fetch("http://127.0.0.1:"+port+"/json/list").then(r=>r.json())).map(x=>x.id));
    const selector=local?'[data-focus-key="'+JSON.parse(original)[0]+'"]':'.environment-tab [data-focus-key]';
    await host.eval('document.querySelector('+JSON.stringify(selector)+').click()');
    const child=await attach(t=>!known.has(t.id)&&t.url.includes(local?'workspaceWindow=':'independent=1'));
    await until(async()=> (await host.eval(list)).length===n,"window ready "+kind,20000);
    await until(()=>child.eval('!!document.querySelector(".xterm-rows") && !!document.querySelector("#workspaceFocusButton")'),"shell UI");
    assert.equal(await child.eval('document.querySelectorAll(".focus-cover").length'),0);
    if(local)assert.equal(await child.eval('state.selectedWorkspaceId'),JSON.parse(original)[0]);
    if(local){
      await shot(child,"local-workspace-launcher");
      assert.equal(await child.eval('document.querySelectorAll(".launch-profile-card").length>=3'),true);
      await child.eval('document.querySelector(".launch-profile-card[data-profile-id=powershell]").click()');
      await until(async()=> (await host.eval(list))[n-1]?.count===1,"launcher session");
    }
    console.log(kind,n,await read(child));
    return child;
  };
  const a=await open(1),b=await open(2);
  await until(()=>b.eval('document.querySelectorAll("#workspaceSiblings button").length===3'),"main and two windows listed");
  const inventory=await host.eval(list);
  assert.ok(inventory.every(w=>w.independent&&w.count===1));
  assert.equal(new Set(inventory.map(w=>w.panes[0].session)).size,2);
  assert.equal(await read(host),original);
  assert.equal(await host.eval('document.querySelectorAll(".focus-cover").length'),0);
  const before=await read(b);
  const hasQuick='!!document.querySelector(".quickcmd-toggle:not([disabled])")?.getClientRects().length';
  for(const page of [host,a,b])await until(()=>page.eval(hasQuick),"visible quick action on all windows");
  const quickRun=async(page,other,letter)=>{
    const command=local?"Write-Output ('WCM_"+letter+"_' + (3+4))":"echo WCM_"+letter+"_$((3+4))";
    const output='document.querySelector(".xterm-rows").innerText.includes("WCM_'+letter+'_7")';
    await page.eval('document.querySelector(".quickcmd-toggle").click()');
    await until(()=>page.eval('!!document.querySelector(".quickcmd-popover.open .quickcmd-preview")'),"Quick panel open");
    assert.equal(await other.eval('!!document.querySelector(".quickcmd-popover.open")'),false);
    await page.eval('(()=>{const box=document.querySelector(".quickcmd-popover.open"),get=s=>box.querySelector(s);get(".quickcmd-titlebar [aria-controls]").click();get(".quickcmd-editor .quickcmd-input").value="Test '+letter+'";get(".quickcmd-template").value='+JSON.stringify(command)+';get(".quickcmd-editor .quickcmd-manage-actions button").click();get(".quickcmd-titlebar [aria-controls]").click()})()');
    assert.equal(await page.eval('document.querySelector(".quickcmd-popover.open .quickcmd-preview").value'),command);
    if(!local)await page.eval('document.querySelector(".ui-toast button")?.click()');
    if(letter==="A")await shot(page,kind+"-desk-quick");
    await page.eval('document.querySelector(".quickcmd-popover.open .quickcmd-run").click()');
    await until(()=>page.eval(output),"Quick result "+letter);
    assert.equal(await other.eval(output),false);
    assert.equal(await host.eval(output),false);
  };
  await quickRun(a,b,"A");
  await quickRun(b,a,"B");
  console.log(kind,"Quick commands executed only in the targeted independent window PASS");
  for (const [tag,view] of [["main",host],["a",a],["b",b]]) {
    if(!local)await view.eval('document.querySelector(".ui-toast button")?.click()');
    await shot(view,kind+"-desk-output-"+tag);
  }
  const menu=local?".pane-overflow-btn":".pane [data-action=more]";
  const menuOpen=()=>a.eval('document.querySelector('+JSON.stringify(menu)+').click()');
  await menuOpen();
  await delay(250);
  await shot(a,kind+"-desk-actions");
  if(local){
    const meta='state.paneMeta.get(state.selectedPaneId)';
    const keys=["autoResizeBtn","fontDownBtn","fontUpBtn","splitHBtn","splitVBtn","startBtn","sessionPickerBtn","closeBtn","movePaneBtn","hidePaneBtn","searchBtn","pinSettingsBtn"];
    assert.deepEqual(await a.eval(JSON.stringify(keys)+'.filter(k=>!'+meta+'[k]?.getClientRects().length)'),[]);
    await a.eval(meta+'.pinSettingsBtn.click()');
    await until(()=>a.eval('!!document.querySelector(".pane-pin-popover:popover-open")'),"header settings");
    await a.eval('document.querySelector(".pane-pin-popover input").click();document.querySelector(".pane-pin-popover").hidePopover()');
    await until(()=>b.eval('!!state.paneMeta.get(state.selectedPaneId).fontDownBtn.getClientRects().length'),"pin preference shared");
    await menuOpen();
    await a.eval(meta+'.searchBtn.click()');
    await until(()=>a.eval('!!document.querySelector(".terminal-search:not([hidden])")'),"search opened in child");
    assert.equal(await b.eval('!!document.querySelector(".terminal-search:not([hidden])")'),false);
    await a.eval('document.querySelector(".terminal-search input").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    console.log("local menu actions, header pin synchronization and window-specific search PASS");
  }else{
    await a.eval('document.querySelector(":popover-open [role=menuitem][data-action=search]").click()');
    await until(()=>a.eval('!!document.querySelector(".terminal-search:not([hidden])")'),"remote search");
    assert.equal(await b.eval('!!document.querySelector(".terminal-search:not([hidden])")'),false);
    await a.eval('document.querySelector(".terminal-search [data-search=close]").click()');
    await menuOpen();
    await a.eval('document.querySelector(":popover-open [role=menuitem][data-action=more]").click()');
    await until(()=>a.eval('!!document.querySelector(".pane-pin-popover:popover-open")'),"remote pin dialog");
    const pinned=await a.eval('document.querySelector(".pane-pin-popover input").checked');
    await a.eval('document.querySelector(".pane-pin-popover input").click();document.querySelector(".pane-pin-popover").hidePopover()');
    await until(async()=>await b.eval('!!document.querySelector(".pane [data-action=fontDown]")?.getClientRects().length')!==pinned,"remote pin shared");
    console.log(kind,"header pin synchronization and window-specific search PASS");
  }

  if (process.env.WINCMUX_DESK_FILES==="1") {
    await require("./viewer-editor.cjs")({host:b,kind,temp,id,shot});
    assert.equal(await read(host),original);
  }
  if(local){
    await menuOpen();
    await a.eval('state.paneMeta.get(state.selectedPaneId).splitHBtn.click()');
    await until(()=>a.eval('leafPanes().length===2 && !!state.paneMeta.get(state.selectedPaneId)?.quickBtn && !state.paneSessions[state.selectedPaneId]'),"split from menu");
    const second=await a.eval('state.selectedPaneId');
    const fs=require("node:fs"),path=require("node:path");
    const stub=path.join(temp,"codex.cmd"),log=path.join(temp,"codex-args.txt");
    fs.writeFileSync(stub,'@echo off\r\nif "%1"=="--help" (echo --no-daemon& exit /b 0)\r\necho %*>"%~dp0codex-args.txt"\r\n');
    const command="& '"+stub.replaceAll("'","''")+"'";
    await a.eval('startShellCommandForPane('+JSON.stringify(second)+','+JSON.stringify(command)+',{silent:true,focusTerm:false,accountProfiles:{}}).then(()=>true)');
    await until(()=>fs.existsSync(log),"Codex launch fixture");
    assert.equal(fs.readFileSync(log,"utf8").trim(),"--no-daemon");
    console.log("local Codex fixture received --no-daemon");
  }else{
    await menuOpen();
    await a.eval('document.querySelector(":popover-open [role=menuitem][data-action=splitDown]").click()');
    await until(()=>a.eval('document.getElementById("splitLauncher").open'),"split menu");
    await a.eval('document.querySelector("[data-split-launch=shell]").click()');
  }
  await until(()=>a.eval('document.querySelectorAll(".xterm").length>=2'),"split");
  await delay(1200);
  assert.equal(await read(host),original);
  assert.equal(await read(b),before);
  await shot(a,kind+"-workspace-new");
  await shot(host,kind+"-workspace-original");
  if(local){
    const [first,second]=JSON.parse(await read(a))[1];
    const select=async id=>a.eval('paneApi.selectPane('+JSON.stringify(id)+',{persist:true,focusTerm:false}).then(()=>true)');
    const action=async(id,name)=>{
      await select(id);
      await a.eval('(()=>{const m=state.paneMeta.get(state.selectedPaneId);m.actionsOverflowBtn.click();m.'+name+'.click()})()');
    };
    await action(first[0],"sessionPickerBtn");
    await until(()=>a.eval('!!document.querySelector(".session-picker-dropdown")'),"session picker");
    await a.eval('document.body.dispatchEvent(new MouseEvent("click",{bubbles:true}))');
    await action(first[0],"movePaneBtn");
    await until(()=>a.eval('state.paneMove.sourcePaneId===state.selectedPaneId'),"move mode");
    await a.eval('swapPanePositions(...'+JSON.stringify([first[0],second[0]])+')');
    assert.equal(await read(host),original);
    assert.equal(await read(b),before);
    await action(first[0],"startBtn");
    const sid=async id=>a.eval('state.paneSessions['+JSON.stringify(id)+']');
    const changed=await until(async()=>{const s=await sid(first[0]);return s&&s!==first[1]?s:null},"restart");
    await action(second[0],"closeBtn");
    await until(async()=>!(await sid(second[0])),"close session without closing pane");
    assert.equal(await sid(first[0]),changed);
    await action(first[0],"hidePaneBtn");
    await until(()=>a.eval('leafPanes().length===1'),"hide restarted pane");
    assert.ok(await host.eval('rpc("hidden.list",{workspace_id:state.selectedWorkspaceId}).then(r=>r.items.some(p=>p.session_id==='+JSON.stringify(changed)+'))'));
    await until(async()=>(await host.eval(list))[0].count===0,"updated inventory");
    console.log("local session picker, move, restart, close session and hide live terminal PASS");
  }
  if(local)await a.eval('window.__TAURI__.webviewWindow.getCurrentWebviewWindow().close()');
  else await a.eval('window.__TAURI__.core.invoke("workspace_focus",{op:"board",data:{labels:[window.__TAURI__.webviewWindow.getCurrentWebviewWindow().label]}})');
  const board=await attach(t=>t.url.includes("focus-board.html"));
  const close=async(mode)=>{
    const w=(await host.eval(list))[0];
    await board.eval('window.__TAURI__.core.invoke("workspace_focus",{op:"batch",data:'+JSON.stringify({label:w.label,ids:w.panes.map(p=>p.id),generation:w.generation,action:mode})+'})');
  };
  await until(()=>board.eval('document.getElementById("review")?.open'),"review selected window");
  assert.equal(await board.eval('document.getElementById("targets").children.length'),1);
  await board.eval('document.querySelector("input[value=terminate]").click();document.getElementById("apply").click()');
  assert.equal((await host.eval(list)).length,2);
  await shot(board,kind+"-workspace-confirm");
  await board.eval('document.getElementById("apply").click()');
  await until(async()=>(await host.eval(list)).length===1,"first closed");
  assert.equal(await read(host),original);
  assert.equal(await read(b),before);
  await close(local?"return":"terminate");
  await until(async()=>(await host.eval(list)).length===0,"second closed");
  if(local)await until(async()=>(await read(host)).includes(inventory[1].panes[0].session),"session rejoined");
  else assert.equal(await read(host),original);
  if(local){
    const rejoined=await read(host);
    await open(1);
    const sid=(await host.eval(list))[0].panes[0].session;
    await close("background");
    await until(async()=>(await host.eval(list)).length===0,"background window closed");
    assert.equal(await read(host),rejoined);
    assert.ok(await host.eval('rpc("hidden.list",{workspace_id:state.selectedWorkspaceId}).then(r=>r.items.some(p=>p.session_id==='+JSON.stringify(sid)+'))'));
    console.log("local X confirmation, return and keep in background PASS");
  }
  console.log(kind,"two independent windows, original layout, split, close and sibling survival PASS");
};
