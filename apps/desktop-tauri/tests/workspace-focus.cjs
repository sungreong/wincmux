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
   console.log(mode,label,"ready");
   return p;
 }
 async function close(p,action){
   await p.eval("windowsButton.click();document.querySelectorAll('#windowList button')[1].click()");
   await until(()=>p.eval("document.querySelector('#closing').open"),"close dialog");
   
   await p.eval("document.querySelector("+str(action)+").click()").catch(()=>{});
 }
 async function common(host,kind){
   const ev=s=>host.eval(s);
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
   await g.eval("document.querySelector('#first').click()");
   await until(()=>g.eval("document.querySelectorAll('.xterm').length===1"),"created shell");
   await until(async()=> (await ev(list)).length===2,"two focus windows");
   const second=(await ev(list))[1];
   assert.notEqual(entry.panes[0].session,second.panes[0].session);
   if(process.argv.includes("--batch")||env.WINCMUX_BATCH_TEST==="1"){
     await ev("document.querySelector('#workspaceFocusButton').click();[...document.querySelectorAll('#workspaceFocusMenu button')].find(b=>b.textContent.startsWith(wincmuxI18n.t('Close all focus windows'))).click()");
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
     await review(host,"Close all focus windows");
     await mode("terminate");await click("apply");
     assert.equal((await ev(list)).length,2);
     await shot(board,kind+"-batch-end");
     await click("cancel");
     await click("batch");await mode("terminate");await click("apply");await click("apply");
     await tick(0);
     if(kind==="local"){
       await open(host,"new");await open(host,"new");
       const ids=(await ev(list)).flatMap(w=>w.panes.map(p=>p.session));
       await review(host,"Close all focus windows");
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
   if(!process.argv.includes("--remote")){
     if(env.WINCMUX_FOCUS_FILES==="1")require("./focus-files.cjs").fixture(temp,"local");
     fs.writeFileSync(path.join(temp,"wcm-focus.txt"),"focus-local");
     const {workspace}=await main.eval("rpc('workspace.create',"+str({name:"로컬 테스트",path:temp,backend:"custom"})+")");
     await main.eval("loadWorkspaces().then(()=>switchWorkspace("+str(workspace.id)+"))");
     await until(()=>main.eval("state.paneViews.size>0"),"view");
     await main.eval("startSessionForPane([...state.paneViews.keys()][0],"+str({force:true,hookPromptChecked:true,cmd:process.execPath,cwd:temp,focusTerm:false,
       args:["-e","process.stdin.setRawMode(true);process.stdin.on('data',d=>process.stdout.write(d)); console.log('Ready')"]})+")");
     await until(()=>main.eval("document.querySelector('.xterm-rows')?.innerText.includes('Ready')"),"initial session");
     if(process.argv.includes("--scale"))await scale();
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
