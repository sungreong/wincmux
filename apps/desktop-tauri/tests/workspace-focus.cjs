const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {randomUUID}=require("node:crypto");
const {spawn,execFileSync}=require("node:child_process");
const {connect,until,portNumber}=require("./benchmark.cjs");
process.env.WINCMUX_TEST_TRACE="1";
const out=path.resolve(__dirname,"../../../artifacts/workspace-focus");
fs.mkdirSync(out,{recursive:true});
const env=process.env;
const exe=env.WINCMUX_ACTIVITY_TEST_EXE||path.resolve(__dirname,"../src-tauri/target/debug/wincmux-tauri.exe");
const temp=fs.mkdtempSync(path.join(os.tmpdir(),"workspace-focus-"));
const str=JSON.stringify;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const list="window.__TAURI__.core.invoke('workspace_focus',{op:'list',data:{}}).then(r=>r.windows)";
async function shot(page,name){
 const {data}=await page.request("Page.captureScreenshot",{format:"png",fromSurface:true});
 fs.writeFileSync(path.join(out,name+".png"),Buffer.from(data,"base64"));
}
async function run(){
 const port=await portNumber();
 const pipeName="\\\\.\\pipe\\wcm-focus-"+randomUUID();
 const app=spawn(exe,["--benchmark-hidden"],{windowsHide:true,stdio:"ignore",env:{...env,
   WINCMUX_TAURI_PIPE:pipeName,
   ...(process.argv.includes("--history")?{WINCMUX_TEST_CONVERSATION_ID:randomUUID()}:{}),
   WINCMUX_TEST_CORE_EXE:path.join(path.dirname(exe),"wincmux-core.exe"),
   WINCMUX_TAURI_DATA_DIR:path.join(temp,"data"),WEBVIEW2_USER_DATA_FOLDER:path.join(temp,"webview"),
   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port+" --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling"}});
 const pages=[];
 async function attach(matches){
   const p=await connect(port,app,matches);pages.push(p);await p.request("Runtime.enable");return p;
 }
 let main;
 async function open(host,mode){
   const before=await fetch("http://127.0.0.1:"+port+"/json/list").then(r=>r.json());
   const known=new Set(before.map(item=>item.id));
   const label=await host.eval("wincmuxFocus.open("+str(mode)+")");
   assert.match(label,/^focus-/);
   const p=await attach(t=>t.url.includes("focus.html")&&!known.has(t.id));
   await until(()=>p.eval("document.body?.dataset.ready==='true'"),"focus ready "+mode);
   assert.equal(await p.eval("window.__TAURI__.webviewWindow.getCurrentWebviewWindow().label"),label);
   assert.equal(await p.eval("typeof state"),"undefined");
   assert.equal(await p.eval("window.__TAURI__.core.invoke('rpc',{method:'session.list',params:{}}).then(()=>false,()=>true)"),true);
   await until(()=>p.eval("/^(터미널 창|Terminal window) #[0-9]+ · /.test(document.title)"),"focus window title");
   console.log(mode,label,"ready",await p.eval("document.title"));
   return p;
 }
 async function close(p,action){
   await p.eval("windowsButton.click();document.querySelectorAll('#windowList button')[1].click()");
   await until(()=>p.eval("document.querySelector('#closing').open"),"close dialog");
   
   await p.eval("document.querySelector("+str(action)+").click()").catch(()=>{});
 }
 async function common(host,kind){
   const ev=s=>host.eval(s);
   if(kind!=="local"&&env.WINCMUX_FOCUS_CLI==="1"){
     const id=env.WINCMUX_ACTIVITY_CONTAINER;
     const f=await open(host,"empty");
     for(const tool of ["claude","codex","cursor-agent"]){
       const script="#!/bin/sh\necho "+tool+" \"$@\" >>/tmp/fixture-launched\n[ -t 1 ] || exit 0\ncase \"$*\" in *--help*|*--version*|-v) echo test; exit 0;; esac\necho CLI_READY_"+tool+"\nexec sleep 120\n";
       execFileSync("docker",["exec","-i",id,"sh","-c","cat >/usr/local/bin/"+tool+" && chmod +x /usr/local/bin/"+tool],{input:script});
       await f.eval("if(!document.querySelector('#blank'))document.querySelector('#add').click()");
       await until(()=>f.eval("!!document.querySelector('#blank [data-profile-id="+tool+"]')"),"remote CLI cards");
       await f.eval("document.querySelector('#blank [data-profile-id="+tool+"]').click()");
       await until(()=>ev("document.querySelector('#remoteHookDialog').open"),kind+" hook choice "+tool,12000);
       await ev("document.querySelector('#remoteHookWithout').click()");
       try{await until(()=>f.eval("document.querySelector('#panels').innerText.includes("+str("CLI_READY_"+tool)+")"),kind+" output "+tool,10000);}
       catch(e){
         console.log(await ev("[...document.querySelectorAll('.xterm-rows')].map(el=>el.textContent.slice(0,160))"));
         console.log(execFileSync("docker",["exec",id,"sh","-c","cat /tmp/fixture-launched; which codex; ps -o pid,comm | head -30"],{encoding:"utf8"}));
         throw e;
       }
       console.log(kind,"CLI process output",tool);
     }
     await shot(f,kind+"-cli-running");
     if(env.WINCMUX_FOCUS_HISTORY==="1"){
       await f.eval("document.getElementById('focusHistory').click()");
       await until(()=>f.eval("document.querySelector('#focusActivity[open] .fh-panel')?.getAttribute('aria-busy')===null && !!document.querySelector('.fh-panel')"),kind+" remote history");
       assert.equal(await f.eval("document.querySelector('.fh-status').textContent===wincmuxI18n.t('No sent inputs yet.') || !!document.querySelector('.fh-entry')"),true);
       await f.eval("document.getElementById('focusRemoteChanges').click()");
       await until(()=>ev("document.querySelector('#remoteTaskChangesDialog')?.open"),kind+" remote changes");
       await until(()=>f.eval("!document.getElementById('focusActivity').open"),kind+" dialog returned");
       await ev("document.getElementById('remoteTaskChangesDialog').close()");
       await f.eval("document.getElementById('focusHistory').click()");
       await until(()=>f.eval("!!document.querySelector('#focusActivity[open] .fh-workspace')"),kind+" history reopened");
       await f.eval("document.querySelector('.fh-workspace').click()");
       await until(()=>ev("!!document.querySelector('#workspaceAlertDialog[open] section.input-history:not([hidden])')"),kind+" workspace history");
       console.log(kind,"history and remote comparison passed");
     }
     return;
   }
   if(env.WINCMUX_DESK_TEST==="1")return require("./workspace-desk.cjs")({host,kind,attach,until,shot,list,delay,port,temp,id:env.WINCMUX_ACTIVITY_CONTAINER});
   if(env.WINCMUX_VIEWER_EDIT==="1"){
     await require("./viewer-editor.cjs")({host,kind,temp,shot,id:env.WINCMUX_ACTIVITY_CONTAINER});
     if(env.WINCMUX_FOCUS_FILES!=="1")return;
   }
   await until(()=>ev("!!document.querySelector('#workspaceFocusButton')"),"focus toolbar");
   if(env.WINCMUX_FOCUS_MCP==="1"){
     await main.eval("rpc('mcp.settings.save',{enabled:true})");
     return require("./focus-mcp.cjs")({pipeName,kind,ev,page:host,list,attach,until,shot});
   }
   await ev("document.querySelector('#workspaceFocusButton').click()");
   console.log(kind,await ev("document.querySelector('#workspaceFocusMenu').innerText"));
   await shot(host,kind+"-menu");
   await ev("document.querySelector('#workspaceFocusMenu').hidePopover()");
   const f=await open(host,"pane");
   const [entry]=await ev(list);
   assert.equal(entry.count,1);
   await until(()=>ev("document.querySelectorAll('.focus-cover').length===1"),"source locked");
   await delay(400);
   const message="wcm"+randomUUID().replaceAll("-","").slice(0,9);
   const send=kind==="local"?message:"echo "+message;
   await f.eval("(()=>{const m=document.getElementById('message');m.value="+str(send)+";m.dispatchEvent(new Event('input'));document.getElementById('submit').click()})()");
   await until(()=>f.eval("document.querySelector('.xterm-rows').innerText.includes("+str(message)+")"),"output in "+kind);
   await until(()=>f.eval("!document.getElementById('message').readOnly && !document.getElementById('message').value"),"submission acknowledged");
   await f.eval("document.getElementById('message').value='초안 테스트';document.getElementById('message').dispatchEvent(new Event('input'))");
   await delay(300);
   if(env.WINCMUX_FOCUS_FILES==="1"){
     await require("./focus-files.cjs").check({f,host,kind,temp,id:env.WINCMUX_ACTIVITY_CONTAINER,shot,list,attach});
     await close(f,"#restore");
     await until(async()=> !(await ev(list)).length,"returned files");
     const reopened=await open(host,"pane");
     await reopened.eval("document.getElementById('files').click()");
     await until(()=>reopened.eval("document.getElementById('explorer').dataset.side==='left'&&document.getElementById('explorer').clientWidth>320"),"width and side persist");
     await close(reopened,"#restore");
     await until(async()=> !(await ev(list)).length,"reopened returned");
     console.log(kind,"panel preferences OK");
     return;
   }
   await shot(f,kind+"-pane");
   await f.eval("document.querySelector('#files').click()");
   await until(()=>f.eval("Array.from(document.querySelectorAll('#listing button')).some(b=>b.textContent.includes('wcm-focus.txt'))"),"workspace files "+kind);
   await f.eval("Array.from(document.querySelectorAll('#listing button')).find(b=>b.textContent.includes('wcm-focus.txt')).click()");
   await until(()=>f.eval("document.querySelector('#preview').textContent.includes('focus-"+kind+"')"),"text preview "+kind);
   await f.eval("document.querySelector('#dismiss').click()");
   if(kind==="local"){
     const other=path.join(temp,"other");
     fs.mkdirSync(other);
     const {workspace}=await ev("rpc('workspace.create',"+str({name:"두 번째",path:other,backend:"custom"})+")");
     const switchTo=id=>ev("loadWorkspaces().then(()=>switchWorkspace("+str(id)+"))");
     await switchTo(workspace.id);
     const extra=await open(host,"new");
     const inventory=await ev(list);
     assert.equal(inventory.length,2);
     assert.equal(inventory[1].key,workspace.id);
     assert.equal(inventory[0].key,entry.key);
     await close(f,"#cancel");
     assert.equal(await f.eval("document.querySelectorAll('#destinations button').length"),0);
     assert.equal(await f.eval("window.__TAURI__.core.invoke('workspace_focus',{op:'transfer',data:{label:"+str(inventory[1].label)+",generation:"+entry.generation+"}}).then(()=>false,()=>true)"),true);
     await close(extra,"#restore");
     await until(async()=> (await ev(list)).length===1,"second workspace returned");
     await switchTo(entry.key);
     await until(()=>ev("!!document.querySelector('.focus-cover')"),"revisited workspace remains locked");
     console.log("independent workspace windows and rejected cross-workspace move OK");
   }
   const g=await open(host,"empty");
   await g.eval("document.querySelector('#blank [data-profile-id="+(kind==="local"?"powershell":"shell")+"]').click()");
   await until(()=>g.eval("document.querySelectorAll('.xterm').length===1"),"created shell");
   await until(async()=> (await ev(list)).length===2,"two focus windows");
   const second=(await ev(list))[1];
   assert.notEqual(entry.panes[0].session,second.panes[0].session);
   if(process.argv.includes("--batch")||env.WINCMUX_BATCH_TEST==="1"){
     await ev("document.querySelector('#workspaceFocusButton').click();[...document.querySelectorAll('#workspaceFocusMenu button')].find(b=>b.textContent.startsWith(wincmuxI18n.t('Close all workspace windows'))).click()");
   }else await ev("window.__TAURI__.core.invoke('workspace_focus',{op:'board',data:{}})");
   const board=await attach(t=>t.url.includes("focus-board.html"));
   await until(()=>board.eval("document.querySelectorAll('#inventory section').length===2"),"board");
   assert.equal(await board.eval("typeof Terminal"),"undefined");
   if(process.argv.includes("--batch")||env.WINCMUX_BATCH_TEST==="1"){
     await until(()=>board.eval("document.getElementById('review').open"),"cold batch");
     await board.eval("document.getElementById('cancel').click()");
   }
   await ev("wincmuxFocus.activity("+str(entry.panes[0].session)+",'working')");
   await until(()=>board.eval("!!document.querySelector('[data-state=working]')"),"board activity");
   await shot(board,kind+"-board");
   await ev("wincmuxFocus.activity("+str(entry.panes[0].session)+",'idle')");
   if(process.argv.includes("--batch")||env.WINCMUX_BATCH_TEST==="1"){
     const b=s=>board.eval(s);
     const click=id=>b("document.getElementById("+str(id)+").click()");
     const tick=async count=>until(()=>b("document.querySelectorAll('#inventory section').length==="+count+"&&document.getElementById('batch').disabled&&!document.getElementById('review').open"),"board count "+count);
     const review=async(page,name)=>{
       const mainMenu=page===host;
       const btn=mainMenu?"workspaceFocusButton":"windowsButton";
       const sel=mainMenu?"#workspaceFocusMenu button":"#windowList button";
       const cmd="(()=>{document.getElementById("+str(btn)+").click();const buttons=[...document.querySelectorAll("+str(sel)+")]; const match=buttons.find(x=>x.textContent.startsWith(wincmuxI18n.t("+str(name)+"))); if(!match)return buttons.map(x=>x.textContent);match.click();return true})()";
       assert.equal(await page.eval(cmd),true,name);
       await until(()=>b("document.getElementById('review').open"),"open "+name);
     };
     const mode=value=>b("document.querySelector('input[value="+value+"]').click()");
     const targetCount=()=>b("document.querySelectorAll('#targets>div').length");
     await review(f,"Close other windows");
     assert.equal(await targetCount(),1);
     assert(await b("document.querySelector('#targets').textContent.includes('#"+second.serial+" ')"));
     await click("cancel");
     await review(host,kind==="local"?"Close windows in this workspace":kind==="ssh"?"Close windows on this SSH connection":"Close windows in this container");
     assert.equal(await targetCount(),2);
     await shot(board,kind+"-batch");
     await click("cancel");
     const extra=await open(host,"empty");
     const stale=await ev(list);
     const invokeBatch=data=>"window.__TAURI__.core.invoke('workspace_focus',{op:'batch',data:"+str(data)+"}).then(()=>false,()=>true)";
     const target={label:entry.label,ids:entry.panes.map(p=>p.id),generation:entry.generation,action:"return"};
     assert.equal(await ev(invokeBatch(target)),true,"host cannot bypass board");
     assert.equal(await b(invokeBatch({...target,ids:[]})),true,"stale pane set");
     assert.equal(await b(invokeBatch({...target,generation:0})),true,"stale generation");
     await f.eval("windowsButton.click();document.querySelectorAll('#windowList button')[1].click()");
     await until(()=>f.eval("document.getElementById('closing').open"),"individual review");
     assert.equal(await b(invokeBatch(target)),true,"individual review takes priority");
     await f.eval("document.getElementById('cancel').click()");
     assert.equal((await ev(list)).length,stale.length);
     await b("document.querySelectorAll('[data-pick]:checked').forEach(box=>box.click())");
     await until(()=>b("document.querySelectorAll('[data-pick]').length===3"),"third");
     await b("document.querySelectorAll('[data-pick]')[0].click();document.querySelectorAll('[data-pick]')[2].click()");
     await click("batch");
     await mode("move");
     assert.equal(await b("document.querySelectorAll('#destination option').length"),1);
     await click("apply");
     await tick(1);
     await until(()=>g.eval("document.querySelectorAll('.xterm').length===2"),"multiple transfers");
     assert.deepEqual((await ev(list))[0].panes.map(p=>p.session),[second.panes[0].session,entry.panes[0].session]);
     await open(host,"empty");
     await review(host,"Save layout and close all");
     assert.equal(await b("document.getElementById('save').checked"),true);
     assert.equal(await targetCount(),2);
     await click("apply");
     await tick(0);
     await click("last");
     await until(async()=> (await ev(list)).length===2,"restore all");
     await until(()=>b("!document.getElementById('last').disabled"),"layout complete");
     assert.deepEqual((await ev(list)).flatMap(w=>w.panes.map(p=>p.session)).sort(),[second.panes[0].session,entry.panes[0].session].sort());
     await review(host,"Close all workspace windows");
     await mode("terminate");await click("apply");
     assert.equal((await ev(list)).length,2);
     await shot(board,kind+"-batch-end");
     await click("cancel");
     await click("batch");await mode("terminate");await click("apply");await click("apply");
     await tick(0);
     if(kind==="local"){
       await open(host,"new");await open(host,"new");
       const ids=(await ev(list)).flatMap(w=>w.panes.map(p=>p.session));
       await review(host,"Close all workspace windows");
       await mode("background");await click("apply");await tick(0);
       const hidden=await ev("rpc('hidden.list',{workspace_id:"+str(entry.key)+"})");
       assert(ids.every(s=>hidden.items.some(i=>i.session_id===s)));
     }
     console.log(kind,"batch close, scope, cancel, move, save, restore, terminate OK");
     return;
   }
   await close(f,"#destinations button");
   await until(async()=> (await ev(list)).length===1,"merged windows");
   await until(()=>g.eval("document.querySelectorAll('.xterm').length===2"),"two panes");
   assert.equal((await ev(list))[0].panes[1].session,entry.panes[0].session);
   await until(()=>g.eval("document.getElementById('message').value==='초안 테스트'"),"draft restored");
   await shot(g,kind+"-merged");
   await close(g,"#cancel");
   assert.equal((await ev(list))[0].count,2);
   const layout=action=>ev("(()=>{document.querySelector('#workspaceFocusButton').click();document.querySelector('[data-action="+action+"]' ).click()})()");
   await layout("saveLayout");
   await until(()=>ev("Object.keys(localStorage).some(k=>k.startsWith('wincmux.focus.layout.v1.'))"),"layout saved");
   const original=(await ev(list))[0].panes.map(p=>p.session).sort();
   await close(g,"#restore");
   await until(async()=>!(await ev(list)).length,"all returned");
   await until(()=>ev("!document.querySelector('.focus-cover')"),"unlocked");
   await until(()=>board.eval("document.querySelectorAll('#inventory section').length===0"),"board empty");
   await layout("restoreLayout");
   await until(async()=> (await ev(list)).length===1,"layout restored");
   const restored=await attach(t=>t.url.includes("focus.html"));
   await until(()=>restored.eval("document.querySelectorAll('.xterm').length===2"),"restored terminals");
   assert.deepEqual((await ev(list))[0].panes.map(p=>p.session).sort(),original);
   await close(restored,"#restore");
   await until(async()=>!(await ev(list)).length,"returned layout");
   console.log(kind,"board and layout OK");
   if(kind==="local"){
     const ids=original;
     const currentSessions=()=>ev("rpc('session.list',{workspace_id:"+str(entry.key)+"}).then(r=>r.sessions.filter(s=>s.status==='running').map(s=>s.id).sort())");
     assert.deepEqual(await currentSessions(),ids);
     for(let i=0;i<10;i++){
       const page=await open(host,"group");
       assert.deepEqual((await ev(list))[0].panes.map(p=>p.session).sort(),ids);
       await close(page,"#restore");
       await until(async()=>!(await ev(list)).length,"returned "+i);
       assert.deepEqual(await currentSessions(),ids);
     }
     console.log("10 round trips retained both terminal IDs");
   }
   const h=await open(host,"group");
   assert.equal((await ev(list))[0].count,2);
   await close(h,"#end");
   await shot(h,kind+"-confirm");
   await h.eval("document.querySelector('#terminate').click()").catch(()=>{});
   await until(async()=>!(await ev(list)).length,"terminate group");
   if(kind==="local"){
     const workspace=entry.key;
     const parked=await open(host,"new");
     const parkedId=(await ev(list))[0].panes[0].session;
     await close(parked,"#keep");
     await until(async()=>!(await ev(list)).length,"parked window closed");
     const check=method=>ev("rpc("+str(method)+",{workspace_id:"+str(workspace)+"})");
     assert((await check("hidden.list")).items.some(item=>item.session_id===parkedId));
     assert((await check("session.list")).sessions.some(item=>item.id===parkedId&&item.status==="running"));
     console.log("hidden session still running",parkedId);
   }
   console.log(kind,"move, startup, input, new shell, transfer, draft, cancel, return, group shutdown OK");
 }
 async function scale(){
   const windows=[];
   const samples=[];
   async function measure(count){
     await delay(1500);
     const ps=[
       "$p=Get-CimInstance Win32_Process",
       "$ids=@("+app.pid+")",
       "do { $old=$ids.Count; $ids+=@($p | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object { $_.ProcessId }) } while ($old -lt $ids.Count)",
       "$live=Get-Process -Id $ids -ErrorAction SilentlyContinue",
       "[pscustomobject]@{privateMiB=[math]::Round(($live | Measure-Object PrivateMemorySize64 -Sum).Sum/1MB,1);processes=$live.Count;webviews=@($live|Where-Object ProcessName -eq 'msedgewebview2').Count}|ConvertTo-Json -Compress"
     ].join(";");
     const usage=JSON.parse(execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",ps],{windowsHide:true,encoding:"utf8"}));
     const catalog=await main.eval(list);
     assert.equal(catalog.length,count);
     const sessions=await main.eval("rpc('session.list',{workspace_id:state.selectedWorkspaceId}).then(r=>r.sessions.filter(s=>s.status==='running').length)");
     assert.equal(sessions,1);
     samples.push({count,...usage,sessions});
     console.log("hidden window sample",samples.at(-1));
   }
   await measure(0);
   for(let i=1;i<=10;i++){
     const p=await open(main,"empty");
     windows.push(p);
     assert.equal(await p.eval("document.querySelectorAll('.xterm').length"),0);
     if([1,4,10].includes(i))await measure(i);
   }
   while(windows.length){
     const page=windows.pop();
     await page.eval("windowsButton.click();document.querySelectorAll('#windowList button')[1].click()").catch(()=>{});
     await until(async()=>(await main.eval(list)).length===windows.length,"close empty window");
   }
   await measure(0);
   fs.writeFileSync(path.join(out,"memory.log"),JSON.stringify({exe,samples},null,2));
 }
 try{
   main=await attach();
   await until(()=>main.eval("typeof state!=='undefined' && state.bootstrapReady"),"main");
   if(process.argv.includes("--history")){
     const cwd=path.join(temp,"history-repo");
     fs.mkdirSync(cwd);
     const git=(...args)=>execFileSync("git",args,{cwd,windowsHide:true});
     const write=n=>fs.writeFileSync(path.join(cwd,"auth.ts"),`export const expiry = ${n};\n`);
     git("init","-q");
     git("config","core.autocrlf","false");
     write(10);
     git("add","auth.ts");
     git("-c","user.name=fixture","-c","user.email=fixture@invalid","commit","--no-gpg-sign","-qm","fixture");
     const ev=s=>main.eval(s);
     const rpc=(m,p={})=>ev(`rpc(${str(m)},${str(p)})`);
     const click=async(p,sel)=>{
       const q=`document.querySelector(${str(sel)})`;
       await until(()=>p.eval(`${q}?.getClientRects().length && !${q}.disabled`),sel);
       await p.eval(`${q}.click()`);
     };
     const {workspace}=await rpc("workspace.create",{name:"History",path:cwd,backend:"custom"});
     const ws=workspace.id;
     await ev(`loadWorkspaces().then(()=>switchWorkspace(${str(ws)}))`);
     await until(()=>ev("state.paneViews.size>0"),"history pane");
     await ev('window.wincmuxWorkspaceViewer.open("git")');
     await click(main,".task-changes-toggle");
     await click(main,"dialog.workspace-confirm[open] button:last-of-type");
     await until(async()=>(await rpc("task_changes.settings",{workspace_id:ws})).enabled,"tracking");
     const start={force:true,cmd:process.execPath,cwd,focusTerm:false,
       args:[path.resolve(__dirname,"agent-fixture.cjs"),"--claude",
         "--work-report","--claude-direct","--test-edit=auth.ts"]};
     const sid=await ev(`startSessionForPane(state.selectedPaneId,${str(start)})`);
     const send=event=>rpc("session.write",{session_id:sid,data:`#hook:${event}#`});
     await until(async()=>(await rpc("session.tail",{session_id:sid})).output.includes("AGENT_FIXTURE_READY"),"fixture");
     for(const event of ["SessionStart","UserPromptSubmit"]){
       await send(event);
       await until(async()=>(await rpc("agent.list")).items.find(a=>a.session_id===sid)?.hook?.last_event===event,event);
     }
     const row=await until(async()=>(await rpc("input_history.groups",
       {workspace_id:ws,session_id:sid,entries_mode:true})).items[0],"history");
     const changes=()=>rpc("task_changes.list",{workspace_id:ws,entry_id:row.id});
     await until(async()=>(await changes()).status==="ready","snapshot");
     write(20);
     await send("PostToolUse");
     await until(async()=>(await changes()).files.some(x=>x.evidence==="edit_event"),"edit");
     const f=await open(main,"group");
     await click(f,"#focusHistory");
     await until(()=>f.eval("document.querySelector('#focusActivity')?.open"),"history dialog");
     const body="#focusActivityBody";
     await until(()=>f.eval(`document.querySelector('${body}')?.innerText.includes("Claude request 1")`),"task entry");
     await click(f,body+" .fh-compare");
     await click(f,".fc-file");
     const diff="document.querySelector('.fc-diff')?.textContent";
     await until(()=>f.eval(`${diff}?.includes("expiry = 20")`),"focus diff");
     assert.match(await f.eval(diff),/expiry = 10/);
     await shot(f,'history-diff');
     await click(f,'.fc-back');
     await until(()=>f.eval("!!document.querySelector('.fh-compare')"),"history restored");
     await shot(f,'history-entries');
     await f.request("Emulation.setDeviceMetricsOverride",{width:360,height:540,deviceScaleFactor:1,mobile:false});
     try{
       await until(()=>f.eval("innerWidth===360"),"narrow layout");
       assert.equal(await f.eval("document.querySelector('#focusActivity').scrollWidth<=document.querySelector('#focusActivity').clientWidth"),true);
       await click(f,".fh-compare");
       await until(()=>f.eval("!!document.querySelector('.fc-diff')"),"narrow comparison");
       assert.equal(await f.eval("document.querySelector('#focusActivity').scrollWidth<=document.querySelector('#focusActivity').clientWidth"),true);
       await shot(f,"history-narrow");
     }finally{await f.request("Emulation.clearDeviceMetricsOverride");}
     await click(f,'#closeActivity');
     assert.equal(await f.eval("document.querySelector('#focusActivity').open"),false);
     await click(f,"#focusHistory");
     await click(f,".fh-workspace");
     await until(()=>ev("!!document.querySelector('section.input-history:not([hidden]) .input-history-card')"),"workspace history");
     await until(()=>f.eval("!document.getElementById('focusActivity').open"),"returned to workspace");
     await click(f,"#focusHistory");
     await click(f,".fh-compare");
     await click(f,".fc-full");
     await until(()=>ev("!!document.querySelector('.task-changes-file')"),"full host comparison");
     console.log("focus history and comparison passed");
     return;
   }
   if(!process.argv.includes("--remote")){
     if(env.WINCMUX_FOCUS_FILES==="1")require("./focus-files.cjs").fixture(temp,"local");
     fs.writeFileSync(path.join(temp,"wcm-focus.txt"),"focus-local");
     const {workspace}=await main.eval("rpc('workspace.create',"+str({name:"로컬 테스트",path:temp,backend:"custom"})+")");
     await main.eval("loadWorkspaces().then(()=>switchWorkspace("+str(workspace.id)+"))");
     await until(()=>main.eval("state.paneViews.size>0"),"view");
     await main.eval("startSessionForPane([...state.paneViews.keys()][0],"+str({force:true,hookPromptChecked:true,cmd:process.execPath,cwd:temp,focusTerm:false,
       args:["-e","process.stdin.setRawMode(true);process.stdin.on('data',d=>process.stdout.write(d)); console.log('Ready')"]})+")");
     await until(()=>main.eval("document.querySelector('.xterm-rows')?.innerText.includes('Ready')"),"initial session");
     if(process.argv.includes("--cli-versions")){
       const f=await open(main,"empty"),ev=s=>f.eval(s);
       await shot(f,"launcher-default");
       for(const tool of ["claude","codex","cursor-agent"]){
         await ev("if(!document.querySelector('#blank'))document.querySelector('#add').click()");
         await until(()=>ev("!!document.querySelector('#blank .pane-terminal-overlay-command-input')"),"command box");
         const command="Write-Output ('"+tool+":' + ((& "+tool+" --version | Out-String).Trim()))";
         await ev("(()=>{const input=document.querySelector('#blank .pane-terminal-overlay-command-input');input.value="+str(command)+";input.dispatchEvent(new Event('input',{bubbles:true}));input.form.requestSubmit()})()");
         const output=await until(()=>ev("[...document.querySelectorAll('#panels .xterm-rows')].map(x=>x.innerText.trim()).find(s=>s.startsWith('"+tool+":')&&/[0-9]/.test(s.slice(0,60)))"),"installed "+tool,20000);
         console.log(output.split("\n")[0].slice(0,72));
       }
       await shot(f,"cli-versions");
     }else if(process.argv.includes("--cli")){
       const tools=["claude","codex","cursor-agent"];
       const config=await main.eval("wincmuxLaunchProfiles.getAll()");
       fs.writeFileSync(path.join(temp,"agent.cjs"),"console.log('CLI_READY_'+process.argv[2]);process.stdin.resume()");
       for(const tool of tools){
         const cmd=path.join(temp,tool+".exe");
         fs.copyFileSync(process.execPath,cmd);
         config.items.find(p=>p.id===tool).command="& '"+cmd.replaceAll("'","''")+"' agent.cjs "+tool;
       }
       await main.eval("wincmuxLaunchProfiles.save("+str(config)+")");
       const f=await open(main,"empty"),ev=s=>f.eval(s);
       const pick=async tool=>{
         await ev("if(!document.querySelector('#blank'))document.querySelector('#add').click()");
         await until(()=>ev("document.querySelectorAll('#blank .launch-profile-card').length>=4"),"CLI cards");
         assert.deepEqual(await ev("[...document.querySelectorAll('#blank .launch-profile-card')].map(b=>b.dataset.profileId)"),config.items.map(p=>p.id));
         assert.equal(await ev("[...document.querySelectorAll('#blank .launch-profile-card')].every(b=>b.offsetWidth===44&&b.offsetHeight===44)"),true);
         if(tool==="claude")await shot(f,"cli-launcher");
         await shot(f,"cli-menu");
         await ev("document.querySelector('#blank [data-profile-id="+tool+"]').click()");
         await until(()=>main.eval("document.querySelector('#workspaceHookDialog').open"),"hook choice "+tool);
       };
       await pick("claude");
       await main.eval("document.querySelector('#workspaceHookCancel').click()");
       await until(()=>ev("!document.querySelector('#add').disabled"),"cancel launch");
       assert.equal((await main.eval(list))[0].count,0);
       for(const tool of tools){
         await pick(tool);
         await main.eval("document.querySelector('#workspaceHookWithout').click()");
         await until(()=>ev("document.querySelector('#panels').innerText.includes("+str("CLI_READY_"+tool)+")"),"process output "+tool,18000);
         console.log("CLI process output",tool);
       }
       assert.equal((await main.eval(list))[0].count,3);
       await shot(f,"cli-running");
     }else if(process.argv.includes("--desk-parity")){
       const label=await main.eval("wincmuxFocus.open('workspace')");
       assert.match(label,/^desk-/);
       const desk=await attach(t=>t.url.includes("workspaceWindow="));
       await until(()=>desk.eval("window.workspaceWindowId && typeof state!=='undefined' && state.bootstrapReady && state.paneViews.size>0"),"full workspace",20000);
       const controls="Array.from(document.querySelectorAll('.toolbar button[id],.pane button[aria-label],.terminal-copy-button'),b=>b.id||b.getAttribute('aria-label')).filter(Boolean)";
       const expected=await main.eval(controls);
       const actual=await desk.eval(controls);
       assert.ok(expected.length>=5);
       assert.deepEqual(expected.filter(id=>!actual.includes(id)),[]);
       assert.equal(await desk.eval("state.selectedWorkspaceId"),workspace.id);
       assert.equal(await desk.eval("state.workspaces.length"),1);
       await until(()=>desk.eval("/^(워크스페이스 창|Workspace window) #[0-9]+ · /.test(document.title)"),"independent window title");
       console.log("desk native title",await desk.eval("document.title"));
       assert.equal(await desk.eval("!!document.querySelector('.terminal-copy-button')"),true);
       assert.equal(await desk.eval("typeof window.wincmuxTerminalCopy.bindDragCopy"),"function");
       await shot(desk,"desk-parity");
       console.log("workspace controls present",actual.length);
     }else if(process.argv.includes("--selection")){
       fs.writeFileSync(path.join(temp,"sample.md"),"# Preview\n\n**Selected paragraph**");
       const cmd=path.join(temp,"claude.exe"),log=path.join(temp,"input.log");
       fs.copyFileSync(process.execPath,cmd);
       const {second}=await main.eval("splitPaneInternal([...state.paneViews.keys()][0],'horizontal',{autoStartIfMissing:false})");
       await main.eval("startSessionForPane("+str(second)+","+str({cmd,cwd:temp,force:true,hookPromptChecked:true,focusTerm:false,
         args:["-e","process.stdin.setRawMode(true);process.stdin.on('data',d=>require('fs').appendFileSync(process.argv[1],d)); console.log('AgentReady')",log]})+")");
       await until(()=>main.eval("document.body.innerText.includes('AgentReady')"),"agent PTY");
       const f=await open(main,"group"),ev=s=>f.eval(s);
       await until(()=>ev("document.querySelectorAll('article .terminal-copy-button').length===2"),"copy buttons");
       await until(()=>ev("document.querySelector('#panels').innerText.includes('AgentReady')"),"rendered agent");
       await ev("window.dstPane=[...document.querySelectorAll('#panels>article')].find(a=>a.innerText.includes('AgentReady'));window.srcPane=[...document.querySelectorAll('#panels>article')].find(a=>a!==dstPane);navigator.clipboard.writeText=async text=>{window.copied=text};srcPane.querySelector('.terminal-copy-button').click()");
       assert.match(await ev("window.copied||''"),/Ready/);
       await ev("dstPane.dispatchEvent(new PointerEvent('pointerdown'));message.value='existing';message.dispatchEvent(new Event('input'))");
       async function drag(){
         const p=await ev("(()=>{const r=srcPane.querySelector('.xterm-screen').getBoundingClientRect();return {x:r.left+1,y:r.top+9}})()");
         for(const type of ["mousePressed","mouseMoved","mouseReleased"])
           await f.request("Input.dispatchMouseEvent",{type,x:p.x+(type==="mousePressed"?0:58),y:p.y,button:"left",buttons:type==="mouseReleased"?0:1,clickCount:1});
         await until(()=>ev("!!document.querySelector('.terminal-selection-transfer:popover-open')"),"drag menu",3000);
       }
       await delay(750);
       await drag();
       await shot(f,"selection");
       await ev("window.copied='';document.querySelector('.terminal-selection-copy').click()");
       assert.equal((await ev("copied")).trim(),"Ready");
       await drag();
       await ev("document.querySelector('.terminal-selection-transfer').click()");
       await until(()=>ev("document.querySelectorAll('.transfer-targets button').length===1"),"agent target",5000);
       await shot(f,"targets");
       await ev("document.querySelector('.transfer-targets button').click()");
       await until(()=>ev("message.value.startsWith('existing')&&message.value.includes('Ready')&&document.activeElement===message"),"draft appended");
       await delay(300);
       assert.equal(fs.existsSync(log),false);
       await ev("srcPane.querySelector('header [aria-haspopup]').click()");
       await until(()=>ev("!!document.querySelector('.focus-pane-menu:popover-open')"),"actions menu");
       await ev("srcPane.querySelector('.focus-pane-menu button').click()");
       await until(()=>ev("!!srcPane.querySelector('.terminal-search:not([hidden])')"),"search open");
       await ev("srcPane.querySelector('[data-search=close]').click();files.click()");
       await until(()=>ev("Array.from(document.querySelectorAll('#listing button')).some(b=>b.textContent.includes('wcm-focus.txt'))"),"file browser");
       await ev("Array.from(document.querySelectorAll('#listing button')).find(b=>b.textContent.includes('wcm-focus.txt')).click()");
       await until(()=>ev("!!document.querySelector('.fp-code code')"),"file text");
       await ev("window.getSelection().selectAllChildren(document.querySelector('.fp-code code'))");
       await until(()=>ev("!!document.querySelector('.fp-bar .viewer-selection-actions:not([hidden])')"),"file selection");
       await ev("document.querySelector('.fp-bar .viewer-selection-actions button:last-child').click()");
       await until(()=>ev("document.querySelectorAll('.transfer-targets button').length===1"),"file agent");
       await ev("document.querySelector('.transfer-targets button').click()");
       await until(()=>ev("message.value.includes('wcm-focus.txt')&&message.value.includes('focus-local')&&message.value.startsWith('existing')"),"file draft");
       await ev("document.querySelector('#up').click()");
       await until(()=>ev("!document.querySelector('#listing').hidden&&Array.from(document.querySelectorAll('#listing button')).some(b=>b.textContent.includes('sample.md'))"),"markdown listed");
       await ev("Array.from(document.querySelectorAll('#listing button')).find(b=>b.textContent.includes('sample.md')).click()");
       await until(()=>ev("!!document.querySelector('.fp-document .workspace-viewer-markdown p')"),"markdown rendered");
       await ev("window.getSelection().selectAllChildren(document.querySelector('.fp-document .workspace-viewer-markdown p'))");
       await until(()=>ev("!!document.querySelector('.fp-bar .viewer-selection-actions:not([hidden])')"),"markdown selection");
       await shot(f,"markdown-selection");
       await ev("document.querySelector('.fp-bar .viewer-selection-actions button:last-child').click()");
       await until(()=>ev("document.querySelectorAll('.transfer-targets button').length===1"),"markdown agent");
       await ev("document.querySelector('.transfer-targets button').click()");
       await until(()=>ev("message.value.includes('sample.md')&&message.value.includes('Selected paragraph')&&message.value.includes('focus-local')"),"markdown draft");
       assert.equal(fs.existsSync(log),false);
       console.log("focus header copy, drag copy, search, terminal/file/Markdown drafts and no auto-send OK");
     }else if(process.argv.includes("--scale"))await scale();
     else await common(main,"local");
   }else{
     const id=env.WINCMUX_ACTIVITY_CONTAINER;
     assert.match(id,/^[0-9a-f]{64}$/);
     assert.match(execFileSync("docker",["inspect","--format","{{.Name}}",id],{encoding:"utf8"}),/^\/wincmux-team-[a-f0-9]{32}\s*$/);
     execFileSync("docker",["exec",id,"sh","-c","echo focus-docker >/tmp/wcm-focus.txt;echo focus-ssh >/root/wcm-focus.txt"]);
     for(const kind of ["docker","ssh"]){
       if(env.WINCMUX_FOCUS_FILES==="1")require("./focus-files.cjs").fixture(temp,kind,id);
       await main.eval("window.__TAURI__.core.invoke('open_"+kind+"_workspace')");
       const host=await attach(t=>t.url.includes("ssh-workspace.html")&&(kind==="docker"?t.url.includes("docker"):!t.url.includes("docker")));
       const ev=s=>host.eval(s);
       if(kind==="docker"){
         await until(()=>ev("Array.from(document.querySelector('#container')?.options??[]).some(o=>o.value==="+str(id)+")"),"Docker container");
         await ev("document.querySelector('#container').value="+str(id)+";document.querySelector('#container').dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#directory').value='/tmp';document.querySelector('#targetForm').requestSubmit()");
       }else{
         await until(()=>ev("!!document.querySelector('#aliasHint')?.textContent"),"SSH form");
         const profile={host:"127.0.0.1",user:"root",port:env.WINCMUX_ACTIVITY_SSH_PORT,identity:env.WINCMUX_ACTIVITY_SSH_KEY};
         await ev("document.querySelector('#newSshMode').click();for(const [k,v] of Object.entries("+str(profile)+"))document.getElementById(k).value=v;document.querySelector('#connectionForm').requestSubmit()");
         await until(()=>ev("document.querySelector('#authDialog').open || !document.querySelector('#workspace').hidden"),"SSH connected");
         if(await ev("document.querySelector('#authDialog').open")){
           assert.ok(env.WINCMUX_ACTIVITY_SSH_FINGERPRINTS.split(" ").includes(await ev("document.querySelector('#authFingerprint').textContent")));
           await ev("document.querySelector('#authSubmit').click()");
         }
       }
       await until(()=>ev("!!document.querySelector('.pane .xterm-helper-textarea')"),kind+" terminal");
       await delay(700);
       await common(host,kind);
       assert.equal(execFileSync("docker",["inspect","--format","{{.State.Running}}",id],{encoding:"utf8"}).trim(),"true");
     }
   }
 }catch(err){
   for(const p of pages)console.error(await p.eval("({url:location.href,loaded:[typeof state,typeof bootstrap,typeof wincmuxFocus,typeof wincmuxI18n,document.readyState],screen:document.body.innerText.slice(-480),files:document.getElementById('listing')?.textContent,error:document.getElementById('feedback')?.textContent,summary:document.getElementById('closeError')?.textContent})",700).catch(String));
   throw err;
 }finally{
   await main?.eval("rpc('runtime.shutdown_all',{confirmed:true})",2000).catch(()=>{});
   for(const p of pages)p.close();
   if(app.exitCode===null)app.kill();
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});
