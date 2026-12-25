"use strict";
(async () => {
  const $=id=>document.getElementById(id);
  const t=text=>window.wincmuxI18n.t(text);
  const win=window.__TAURI__.webviewWindow.getCurrentWebviewWindow();
  const invoke=(op,data={})=>window.__TAURI__.core.invoke("workspace_focus",{op,data});
  const views=new Map();
  let entry, active, windows=[], revision=-1, enabled=false, busy=false, composing=false, closing=false;
  let rendering=Promise.resolve();
  const call=(op,data={})=>invoke(op,{generation:entry.generation,...data});
  const pane=(v,action,payload={})=>call("pane",{id:v.p.id,action,payload});
  const local=()=>entry.host==="main";
  function error(e){
    const message=t(String(e?.message||e));
    if($("closing").open){$("closeError").textContent=message;return;}
    const f=$("feedback");f.hidden=false;f.textContent=message;
    clearTimeout(f.timer);f.timer=setTimeout(()=>f.hidden=true,6500);
  }
  function task(fn){return ev=>{ev?.preventDefault(); Promise.resolve().then(fn).catch(error);};}
  const write=(term,data)=>new Promise(resolve=>term.write(data,resolve));
  function select(v,focus=false){
    if(!v||v.disposed||composing&&active!==v)return;
    active=v;
    for(const item of views.values())item.el.classList.toggle("current",v===item);
    $("activeName").textContent=v.p.name;
    $("message").value=v.text;
    $("message").disabled=$("submit").disabled=!!v.ended||!enabled;
    if(focus)v.term.focus();
  }
  function updateMenu(){
    const nav=$("windowList");
    nav.replaceChildren();
    function button(text,fn){
      const el=document.createElement("button");el.textContent=text;el.title=text;
      el.onclick=task(()=>{nav.hidePopover();return fn();});nav.append(el);
    }
    $("windowsButton").textContent="⧉ "+windows.filter(w=>w.ready!==false).length+" ▾";
    button(t("Open empty focus window"),()=>call("create",{separate:true}));
    button(t("Close workspace window"),askClose);
    button(t("Window overview"),()=>invoke("board"));
    window.focusActions({windows,current:entry,context:entry,host:entry.host,option:button,board:data=>invoke("board",data)});
    if(windows.length>1)button(t("Arrange on this monitor"),()=>invoke("arrange"));
    for(const item of windows)button((item.label===win.label?"● ":"↗ ")+"#"+item.serial+"  "+item.title+" · "+item.group+" ("+item.count+")",()=>invoke("show",{label:item.label}));
  }
  function grid(){
    const count=views.size;
    $("files").disabled=!count;
    $("workarea").hidden=$("panels").hidden=$("submit").parentElement.hidden=!count;
    $("blank").hidden=!!count;
    const cols=Math.min(Math.max(1,Math.floor(($("panels").clientWidth||innerWidth)/360)),Math.ceil(Math.sqrt(count))||1);
    $("panels").style.gridTemplateColumns="repeat("+cols+",minmax(0,1fr))";
  }
  async function restore(v){
    v.restoring=true;
    try{
      const s=await pane(v,"snapshot");
      if(v.disposed)return;
      v.term.reset();
      v.term.resize(s.cols,s.rows);
      if(local()){
        v.term.options.windowsPty=s.windows_pty??{backend:"conpty"};
        window.wincmuxHistoryOutput.clear(v.term);
        await new Promise(resolve=>window.wincmuxHistoryOutput.restore(v.term,s,resolve));
        v.offset=s.end_offset;
      }else{
        await write(v.term,s.ansi);
        v.offset=s.offset;
      }
    }finally{v.restoring=false;}
  }
  function queue(v,action){
    const current=v.work.then(()=>!v.disposed&&action());
    v.work=current.catch(error);
    return current;
  }
  function refresh(v){
    if(v.disposed||!enabled||document.hidden&&v.suspended)return;
    if(v.pumping){v.again=true;return;}
    v.pumping=true;
    queue(v,async()=>{
      do{
        v.again=false;
        if(local()){
          const tail=await pane(v,"tail",{offset:v.offset});
          if(tail.start_offset>v.offset){await restore(v);v.again=true;continue;}
          if(tail.output){
            await write(v.term,tail.output);v.offset=tail.end_offset;
            if(v.offset<tail.available_end_offset)v.again=true;
          }
        }else if(v.resync){
          v.resync=false;await restore(v);
        }else{
          const chunks=v.pending.splice(0);v.bytes=0;
          for(const packet of chunks){
            if(packet.offset<v.offset)continue;
            if(packet.offset!==v.offset){v.resync=true;v.again=true;break;}
            const raw=Uint8Array.from(atob(packet.data),ch=>ch.charCodeAt(0));
            await write(v.term,raw);v.offset+=raw.length;
          }
        }
      }while(v.again&&!v.disposed&&!v.suspended);
    }).catch(()=>{}).finally(()=>{v.pumping=false;if(v.again&&!v.disposed)refresh(v);});
  }
  function fit(v){
    clearTimeout(v.timer);
    v.timer=setTimeout(()=>{
      if(!enabled||busy||v.disposed||v.suspended||v.ended)return;
      const size=v.fit.proposeDimensions();
      if(!size||size.cols<2||size.rows<1||v.term.cols===size.cols&&v.term.rows===size.rows)return;
      queue(v,async()=>{
        await pane(v,"resize",size);
        v.term.resize(size.cols,size.rows);
        if(local())await restore(v);
      }).then(()=>refresh(v),()=>{});
    },80);
  }
  function draft(v){
    if(!v||v.disposed)return Promise.resolve();
    clearTimeout(v.delay);
    const buffer=v.term.buffer.active;
    const data={text:v.text,scroll:Math.max(0,buffer.baseY-buffer.viewportY)};
    return queue(v,()=>pane(v,"saveDraft",data));
  }
  function end(v){
    v.ended=true;v.status.textContent=t("Session ended");if(v===active)select(v);
  }
  let libraries;
  function loadTerminal(){
    return libraries??=Promise.all(["xterm","addon-fit","addon-unicode11"].map(name=>new Promise((resolve,reject)=>{
      const script=document.createElement("script");
      script.src="./vendor/"+name+".js";
      script.onload=resolve;
      script.onerror=()=>reject(Error("Terminal unavailable"));
      document.head.append(script);
    })));
  }
  async function add(p){
    await loadTerminal();
    const el=document.createElement("article");
    el.innerHTML='<header><strong data-i18n-ignore></strong><span data-i18n-ignore></span><button type="button">↙</button></header><div class="terminal-host" data-i18n-ignore></div>';
    el.dataset.pane=p.id;
    el.querySelector("strong").textContent=p.name;
    const term=new window.Terminal({...terminalDefaults(),allowProposedApi:true});
    const fitAddon=new window.FitAddon.FitAddon();
    term.loadAddon(fitAddon);applyTerminalUnicodeWidth(term);
    const v={el,p,term,fit:fitAddon,status:el.querySelector("span"),text:"",offset:0,work:Promise.resolve(),pending:[],bytes:0};
    views.set(p.id,v);
    $("panels").append(el);grid();
    term.open(el.lastElementChild);
    v.status.textContent=p.group;
    const button=el.querySelector("button");
    button.title=t("Return this pane");button.setAttribute("aria-label",button.title);
    button.onclick=task(()=>perform("return",[v]));
    el.onpointerdown=()=>{if(active!==v)select(v);};
    term.onFocus?.(()=>select(v));
    term.onData(data=>{
      if(enabled&&!v.restoring&&!busy&&!v.ended&&!v.disposed)queue(v,()=>pane(v,"input",{data})).catch(()=>{});
    });
    term.attachCustomKeyEventHandler(e=>{
      if(e.type==="keydown"&&e.ctrlKey&&e.shiftKey&&e.code==="KeyC"&&term.hasSelection()){
        navigator.clipboard.writeText(term.getSelection()).catch(error);return false;
      }
      return true;
    });
    v.observer=new ResizeObserver(()=>fit(v));v.observer.observe(el.lastElementChild);
    const [,d]=await Promise.all([restore(v),pane(v,"draft")]);
    v.text=d?.text||"";v.queued=d?.queued||0;v.singleLine=d?.shell;
    if(d?.scroll)term.scrollLines(-d.scroll);
    if(enabled){fit(v);refresh(v);}
    select(v);
  }
  function dispose(v){
    v.disposed=true;
    clearTimeout(v.timer);clearTimeout(v.delay);
    v.observer.disconnect();v.term.dispose();v.el.remove();
    views.delete(v.p.id);if(active===v)active=null;
  }
  async function render(msg){
    if(msg.revision<revision)return;
    const own=msg.windows.find(w=>w.label===win.label);
    if(!own)return;
    revision=msg.revision;entry=own;windows=msg.windows;
    $("environment").textContent=(local()?"Local":entry.host==="ssh-workspace"?"SSH":"Docker")+"  #"+entry.serial;
    $("workspaceTitle").textContent=entry.title;
    $("path").textContent=entry.path;
    $("workspaceTitle").title=$("path").title=entry.title+" · "+entry.path;
    updateMenu();
    for(const v of views.values())if(!own.panes.some(p=>p.id===v.p.id))dispose(v);
    for(const p of own.panes)if(!views.has(p.id))await add(p);
    if(!active&&views.size)select(views.values().next().value);
    grid();
  }
  function schedule(msg){
    rendering=rendering.catch(()=>{}).then(()=>render(msg));
    return rendering;
  }
  let reviewed;
  const identity=()=>JSON.stringify([...views.values()].map(v=>[v.p.id,v.p.session]));
  async function perform(action,list=[...views.values()],target=null,batch=false){
    if(busy||composing)return;
    if(!canLeave())throw Error("Save or discard changes in the open file first.");
    if($("closing").open && reviewed!==identity()){showChoices();return;}
    busy=true;
    $("closeError").textContent="";
    const failures=[];
    $("explorer").inert=true;
    try{
      for(const v of list)if(!v.ended)await draft(v);
      if(batch&&action==="move")return;
      if(target){await call("transfer",{label:target});return;}
      for(const v of list){
        try{await pane(v,action);}
        catch(e){failures.push(v.p.name+" · "+t(String(e))); }
      }
      await schedule(await invoke("list"));
      if(failures.length)throw Error(failures.join(" / "));
      if(batch)return;
      if(!entry.panes.length){await call("finish");return;}
      $("closing").close();
    }finally{
      busy=false;
      $("explorer").inert=false;
      if(failures.length&&$("closing").open)showChoices();
    }
  }
  function showChoices(){
    reviewed=identity();
    $("normalActions").hidden=false;$("confirmEnd").hidden=true;
    const dest=$("destinations");dest.replaceChildren();
    for(const item of windows.filter(w=>w.compatible)){
      const b=document.createElement("button");
      b.textContent=t("Move to window")+" #"+item.serial+" · "+item.group;
      b.onclick=task(()=>perform("return",undefined,item.label));dest.append(b);
    }
    $("summary").textContent=entry.title+" · "+t("Panes")+" "+views.size+" · "+t("Queued")+" "+[...views.values()].reduce((n,v)=>n+v.queued,0);
    $("targets").replaceChildren(...[...views.values()].map(v=>{
      const row=document.createElement("div");row.textContent=v.p.name+" · "+v.p.group+(v.text?" · "+t("Draft"):"");return row;
    }));
  }
  async function askClose(){
    if(!enabled||busy||composing||closing)return;
    if(!canLeave())return;
    if($("closing").open){$("closing").close();return;}
    closing=true;
    try{
      if(!views.size)return await call("finish");
      $("closeError").textContent="";
      showChoices();$("closing").showModal();$("restore").focus();
    }finally{closing=false;}
  }
  async function newShell(){
    if(!enabled||busy)return;
    busy=true;
    try{
      await call("create");
      await schedule(await invoke("list"));
    }finally{busy=false;if(active)fit(active);}
  }
  let explorer;
  const canLeave=()=>!explorer||explorer.canClose();
  function attach(path){
    const input=$("message");
    if(!active||input.disabled||input.readOnly||composing||busy||/[\r\n\0]/.test(path))return false;
    const start=input.selectionStart,end=input.selectionEnd;
    const ref=/[\s"']/u.test(path)?JSON.stringify(path):path;
    input.setRangeText((start?" ":"")+ref+(end<input.value.length?" ":""),start,end,"end");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    input.focus();
    return true;
  }
  async function request(payload){
    const v=active;
    if(!v||v.ended||v.disposed||busy)throw Error(t("Terminal unavailable"));
    try{return await pane(v,"files",payload);}
    catch(e){throw Error(t(String(e.message||e)));}
  }
  $("files").onclick=task(()=>{
    if(!explorer){
      const viewer=window.createFocusPreview({request,t,attach});
      explorer=window.createFocusExplorer({root:$("explorer"),trigger:$("files"),request,attach,viewer,t,
        storageKey:"wincmux.focus.explorer.v1."+entry.host+"."+entry.key});
    }
    if(!busy)explorer.toggle();
  });
  new ResizeObserver(()=>grid()).observe($("panels"));
  $("host").onclick=task(()=>invoke("show",{label:entry.host}));
  $("add").onclick=$("first").onclick=task(newShell);
  $("restore").onclick=task(()=>perform("return"));
  $("keep").onclick=task(()=>perform("background"));
  $("end").onclick=()=>{
    $("normalActions").hidden=true;$("confirmEnd").hidden=false;$("cancel").focus();
  };
  $("cancel").onclick=()=>{if(!busy)$("closing").close();};
  $("closing").oncancel=e=>{if(busy)e.preventDefault();};
  $("terminate").onclick=task(()=>perform("terminate"));
  $("message").oninput=e=>{
    const v=active;if(!v)return;
    if(v.singleLine&&/[\r\n]/.test(e.target.value)){
      e.target.value=v.text;
      error("Enter a single-line shell command.");
      return;
    }
    v.text=e.target.value;
    clearTimeout(v.delay);
    v.delay=setTimeout(()=>{if(!composing)draft(v).catch(error);},180);
  };
  $("message").oncompositionstart=()=>composing=true;
  $("message").oncompositionend=()=>composing=false;
  $("message").onkeydown=e=>{
    if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing&&!composing){e.preventDefault();$("submit").click();}
  };
  $("submit").onclick=task(async()=>{
    const v=active;
    if(!v?.text.trim()||v.ended||composing||busy||!enabled)return;
    busy=true;$("message").readOnly=true;
    try{
      await draft(v);
      await pane(v,"submit",{text:v.text});
      v.text="";if(v===active)$("message").value="";
      await draft(v);
    }finally{busy=false;$("message").readOnly=false;}
  });
  window.addEventListener("resize",grid);
  document.addEventListener("visibilitychange",()=>{
    for(const v of views.values()){
      v.suspended=document.hidden;
      if(!v.suspended){fit(v);refresh(v);}
    }
  });
  async function batchRequest(m){
    let failure;
    try{
      await rendering;
      if(!enabled||busy||composing||closing||$("closing").open||!canLeave()||
         entry.generation!==m.generation||JSON.stringify([...views.keys()])!==JSON.stringify(m.ids))
        throw Error("Window busy or changed. Review the selection.");
      await perform(m.action,[...views.values()],null,true);
    }catch(e){failure=String(e?.message||e);}
    await invoke("reply",{token:m.token,error:failure});
  }
  await win.listen("workspace-"+win.label,({payload:m})=>{
    if(m.type==="batch"){batchRequest(m).catch(error);return;}
    if(m.type==="catalog"){schedule(m).catch(error);return;}
    if(m.type==="select"){select(views.get(m.id),true);return;}
    if(m.type==="close"){askClose().catch(error);return;}
    const v=m.type==="local"?[...views.values()].find(i=>i.p.session===m.session):views.get(m.data?.id);
    if(!v)return;
    if(m.type==="ended"||m.method==="session.exit")end(v);
    if(m.type==="output"){
      v.bytes+=m.data.data.length;
      if(v.bytes>800000||v.suspended){v.pending=[];v.resync=true;v.bytes=0;}
      else v.pending.push(m.data);
    }
    refresh(v);
  });
  try{
    await schedule(await invoke("list"));
    await call("ready");
    enabled=true;
    for(const v of views.values()){
      if(!local())v.resync=true;
      refresh(v);fit(v);
    }
    if(active)select(active,true);
    document.body.dataset.ready="true";
  }catch(e){
    error(e);
    if(entry)await call("abort").catch(console.error);
  }
})();
