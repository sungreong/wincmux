"use strict";
(async () => {
  const $=id=>document.getElementById(id);
  const t=text=>window.wincmuxI18n.t(text);
  const win=window.__TAURI__.webviewWindow.getCurrentWebviewWindow();
  const invoke=(op,data={})=>window.__TAURI__.core.invoke("workspace_focus",{op,data});
  const views=new Map();
  const blank=$("blank");
  blank.remove();
  let entry, active, windows=[], revision=-1, enabled=false, busy=false, composing=false, closing=false;
  let rendering=Promise.resolve();
  const call=(op,data={})=>invoke(op,{generation:entry.generation,...data});
  const pane=(v,action,payload={})=>call("pane",{id:v.p.id,action,payload});
  const local=()=>entry.host==="main";
  const updateCaption=window.wincmuxCaption.bind(invoke);
  function refreshCaption(){
    if(!entry)return;
    void updateCaption({role:"focus",serial:entry.serial,workspace:entry.title,
      kind:local()?"local":entry.host==="ssh-workspace"?"ssh":"docker",
      name:active?.p.name,provider:active?.ended?null:active?.provider});
  }
  function error(e){
    const message=t(String(e?.message||e));
    if($("closing").open){$("closeError").textContent=message;return;}
    const f=$("feedback");f.hidden=false;f.textContent=message;
    clearTimeout(f.timer);f.timer=setTimeout(()=>f.hidden=true,6500);
  }
  function task(fn){return ev=>{ev?.preventDefault(); Promise.resolve().then(fn).catch(error);};}
  const write=(term,data)=>new Promise(resolve=>term.write(data,resolve));
  const activity=$("focusActivity"),root=$("focusActivityBody");
  let activityOwner, activityPage;
  function dismissActivity(){
    activityOwner=null;
    activityPage?.dispose();
    activityPage=null;
    if(activity.open)activity.close();
  }
  $("closeActivity").onclick=dismissActivity;
  activity.oncancel=dismissActivity;
  $("focusHistory").onclick=()=>{
    const v=active;
    if(!v || v.disposed || !enabled)return;
    activityOwner=v;
    const remote=!local();
    const request=(action,data)=>pane(v,action,data);
    async function openFull(entry_id){
      try {
        await request("openComparison",{entry_id});
        if(activityOwner===v)dismissActivity();
      }catch(e){
        if(activityOwner===v){dismissActivity();error(e);}
      }
    }
    async function openWorkspace(){
      try{
        await call("launcherTool",{tool:"inputs"});
        if(activityOwner===v)dismissActivity();
      }catch(e){
        if(activityOwner===v){dismissActivity();error(e);}
      }
    }
    function display(entryId){
      if(activityOwner!==v)return;
      activityPage?.dispose();
      $("focusActivityHeading").textContent=t(entryId?"Task changes":"Sent inputs");
      activityPage=entryId
        ?window.wincmuxFocusComparison({root,request,t,entryId,back:()=>display(),full:()=>openFull(entryId)})
        :window.wincmuxFocusHistory({root,request,t,remote,compare:display,openWorkspace});
      void activityPage.load();
    }
    $("focusRemoteChanges").hidden=!remote;
    $("focusRemoteChanges").onclick=()=>openFull();
    $("focusActivityName").textContent=v.p.name;
    display();
    activity.showModal();
  };
  function select(v,focus=false){
    if(!v||v.disposed||composing&&active!==v)return;
    if(activityOwner && activityOwner!==v)dismissActivity();
    active=v;
    $("focusHistory").disabled=false;
    refreshCaption();
    for(const item of views.values())item.el.classList.toggle("current",v===item);
    $("activeName").title=$("activeName").textContent=v.p.name;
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
    button(t("Open empty terminal window"),()=>call("create",{separate:true}));
    button(t("Close terminal window"),askClose);
    button(t("Open window manager"),()=>invoke("board"));
    window.focusActions({windows,current:entry,context:entry,host:entry.host,option:button,board:data=>invoke("board",data)});
    if(windows.length>1)button(t("Arrange on this monitor"),()=>invoke("arrange"));
    for(const item of windows)button((item.label===win.label?"● ":"↗ ")+"#"+item.serial+"  "+item.title+" · "+item.group+" ("+item.count+")",()=>invoke("show",{label:item.label}));
  }
  function grid(){
    const count=views.size+Number(blank.isConnected);
    $("files").disabled=!views.size;
    $("submit").parentElement.hidden=!views.size;
    blank.querySelector("#dismissLauncher").hidden=!views.size;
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
    return libraries??=Promise.all(["xterm","addon-fit","addon-unicode11","addon-search"].map(name=>new Promise((resolve,reject)=>{
      const script=document.createElement("script");
      script.src="./vendor/"+name+".js";
      script.onload=resolve;
      script.onerror=()=>reject(Error("Terminal unavailable"));
      document.head.append(script);
    })));
  }
  const copyText=text=>navigator.clipboard.writeText(text);
  function selectionSource(origin){
    const key=origin?.p.key??entry.key;
    const live=v=>enabled&&!v.disposed&&!v.ended&&v.ready&&views.get(v.p.id)===v&&v.p.key===key;
    async function target(v){
      if(v===origin||!live(v))return;
      const agent=await pane(v,"draft",{selectionTarget:true}).catch(()=>null);
      if(agent?.provider&&agent.session===v.p.session&&live(v))
        return {...agent,v,name:v.p.name,group:v.p.group};
    }
    return {
      fields:[["Environment",local()?"Local":entry.host==="ssh-workspace"?"SSH":"Docker"],
        ["Workspace",entry.title],["Terminal",origin?.p.name],["Agent",origin?.provider]],
      async targets(){
        return (await Promise.all([...views.values()].map(target))).filter(Boolean);
      },
      async select(row,pending){
        const current=await target(row.v);
        if(!current||!pending()||busy||closing||composing||current.provider!==row.provider||
          current.conversation!==row.conversation||current.epoch!==row.epoch)return;
        select(row.v);
        const editor=$("message");
        return {editor,focusDraft:()=>editor.focus()};
      }
    };
  }
  function paneTools(v,back){
    const {el,term}=v,host=el.querySelector(".terminal-host");
    const search=window.wincmuxTerminalSearch(term,host);
    const jump=window.wincmuxTerminalScrollJump(term,host,()=>v.provider);
    const menu=document.createElement("nav");
    menu.popover="auto";menu.className="focus-pane-menu";
    el.appendChild(menu);
    const icon=(name,label,fn)=>{
      const b=document.createElement("button");
      b.type="button";b.innerHTML=paneIcon[name];b.title=t(label);
      b.setAttribute("aria-label",b.title);b.onclick=task(fn);
      back.before(b);return b;
    };
    const edit=()=>{select(v);if(active===v)$("message").focus();};
    const input=icon("edit","Open terminal input (Ctrl+Alt+Enter)",edit);
    const font=delta=>{term.options.fontSize=clampPaneFontSize(term.options.fontSize+delta);fit(v);};
    const actions={find:search.open,fontDown:()=>font(-1),fontUp:()=>font(1),
      files:()=>$("files").click(),hidePane:()=>perform("background",[v]),
      closePane:()=>{
        if(!canLeave())return;
        const d=document.createElement("dialog");
        const name=document.createElement("strong");name.textContent=v.p.name;
        const note=document.createElement("p");note.textContent=t("Running commands will stop. Drafts and queued inputs may be lost. The workspace and its files will stay.");
        const cancel=document.createElement("button");cancel.textContent=t("Cancel");cancel.onclick=()=>d.close();
        const end=document.createElement("button");end.className="danger";end.textContent=t("Close Pane");
        end.onclick=task(()=>{d.close();if(!v.disposed)return perform("terminate",[v]);});
        d.append(name,note,cancel,end);d.onclose=()=>d.remove();document.body.append(d);d.showModal();
      }};
    const meta=window.wincmuxPaneHeader;
    const pins=new Map();
    const more=icon("more","More actions (Ctrl+Alt+M)",open);
    more.setAttribute("aria-haspopup","true");
    menu.append(meta.menuHeading(()=>{menu.hidePopover();more.focus();}));
    for(const [id,run] of Object.entries(actions)){
      const {icon:name,label,shortcut}=meta.actions[id];
      const b=icon(name,label,run);more.before(b);pins.set(id,b);
      const row=document.createElement("button");row.textContent=t(label)+(shortcut?"   "+shortcut:"");
      row.onclick=task(()=>{menu.hidePopover();return run();});
      menu.append(row);
    }
    function layout(){
      input.hidden=el.clientWidth<220;
      const shown=meta.visible([...pins.keys()],back.parentElement,{fixed:4,gap:3,titleMin:126});
      for(const [id,b] of pins)b.hidden=!shown.includes(id);
    }
    function open(){
      if(menu.matches(":popover-open"))return menu.hidePopover();
      menu.showPopover();
      const rect=more.getBoundingClientRect();
      menu.style.left=Math.max(0,rect.right-menu.offsetWidth)+"px";
      menu.style.top=Math.max(0,Math.min(rect.bottom,innerHeight-menu.offsetHeight))+"px";
      menu.querySelector(":scope > button").focus();
    }
    const shortcuts={KeyM:open,Enter:edit,KeyW:actions.hidePane,KeyQ:actions.closePane};
    v.shortcut=e=>{
      if(!e.ctrlKey||e.shiftKey||e.isComposing)return false;
      const fn=e.altKey?shortcuts[e.code]:({KeyF:search.open,Minus:actions.fontDown,Equal:actions.fontUp})[e.code];
      if(!fn)return false;
      e.preventDefault();if(e.type==="keydown"&&!e.repeat)task(fn)();return true;
    };
    const observer=new ResizeObserver(layout);observer.observe(el);
    window.addEventListener(meta.EVENT,layout);layout();
    v.disposeTools=()=>{observer.disconnect();window.removeEventListener(meta.EVENT,layout);search.dispose();menu.remove();};
    pane(v,"draft",{selectionTarget:true}).then(agent=>{if(!v.disposed){v.provider=agent?.provider;jump.refresh();if(active===v)refreshCaption();}}).catch(()=>{});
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
    button.title=t("Move this terminal back to the original workspace");button.setAttribute("aria-label",button.title);
    button.onclick=task(()=>perform("return",[v]));
    button.before(window.wincmuxTerminalCopy.button(()=>term,copyText));
    window.wincmuxTerminalCopy.bindDragCopy(term,copyText,undefined,()=>selectionSource(v));
    paneTools(v,button);
    el.onpointerdown=()=>{if(active!==v)select(v);};
    term.onFocus?.(()=>select(v));
    term.onData(data=>{
      if(enabled&&!v.restoring&&!busy&&!v.ended&&!v.disposed)queue(v,()=>pane(v,"input",{data})).catch(()=>{});
    });
    term.attachCustomKeyEventHandler(e=>{
      if(v.shortcut(e))return false;
      if(e.ctrlKey&&!e.altKey&&e.code==="KeyC"&&(e.shiftKey||term.hasSelection())){
        e.preventDefault();
        if(e.type==="keydown"&&term.hasSelection())copyText(term.getSelection()).catch(error);
        return false;
      }
      return true;
    });
    v.observer=new ResizeObserver(()=>fit(v));v.observer.observe(el.querySelector(".terminal-host"));
    const [,d]=await Promise.all([restore(v),pane(v,"draft")]);
    v.text=d?.text||"";v.queued=d?.queued||0;v.singleLine=d?.shell;
    v.ready=true;
    if(d?.scroll)term.scrollLines(-d.scroll);
    if(enabled){fit(v);refresh(v);}
    select(v);
  }
  function dispose(v){
    v.disposed=true;
    clearTimeout(v.timer);clearTimeout(v.delay);
    v.observer.disconnect();v.disposeTools();v.term.dispose();v.el.remove();
    if(activityOwner===v)dismissActivity();
    views.delete(v.p.id);if(active===v){active=null;$("focusHistory").disabled=true;}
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
    refreshCaption();
    if(enabled&&!views.size&&!blank.isConnected)await showLauncher();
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
    $("summary").textContent=entry.title+" · "+t("Terminals")+" "+views.size+" · "+t("Queued")+" "+[...views.values()].reduce((n,v)=>n+v.queued,0);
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
  function dismissLauncher(){
    blank.remove();grid();active?.term.focus();
  }
  blank.querySelector("#dismissLauncher").onclick=dismissLauncher;
  blank.onkeydown=e=>{if(e.key==="Escape"&&views.size&&!busy)dismissLauncher();};
  async function showLauncher(){
    if(!enabled||busy)return;
    const profiles=await call("launchers");
    const overlayEl=blank.querySelector(".pane-terminal-overlay");
    const overlayLaunchEl=blank.querySelector(".pane-launch-profiles");
    const tool=(name,tab)=>call("launcherTool",{tool:name,tab}).catch(error);
    const launch=(id,account)=>newShell(!local()&&id==="shell"?undefined:id,account).catch(error);
    const account=(profile,card)=>{
      const provider=workspaceHookProvider(profile.command);
      if(!profiles.context||!window.wincmuxProviders.some(p=>p.id===provider&&p.account))return;
      const accounts=window.wincmuxAccounts,ctx=profiles.context;
      const pair=document.createElement("div");
      pair.className="account-launch-pair";
      const btn=accounts.button("▾",task(()=>accounts.choose(ctx,provider,accounts.defaults(ctx)[provider],
        (_,id)=>launch(profile.id,{id}),false,btn,()=>tool("accounts"))));
      btn.className="account-trigger";btn.title=profile.name+" 프로필 선택";
      btn.setAttribute("aria-label",btn.title);pair.append(card,btn);return pair;
    };
    window.wincmuxLaunchProfiles.render({overlayEl,overlayLaunchEl},{
      profiles,launch,account,manage:local()?()=>tool("manage"):false,history:()=>tool("history"),
      viewer:tab=>{
        if(!views.size)return tool("files",tab);
        if(!explorer?.isOpen())$("files").click();
        queueMicrotask(()=>$(tab==="git"?"explorerGitTab":"explorerFilesTab")?.click());
      }
    });
    const recent=blank.querySelector(".pane-terminal-overlay-recent");
    recent.hidden=!local();
    if(local()&&!recent.querySelector("form")){
      recent.append(window.wincmuxLaunchProfiles.commandForm(cmd=>newShell("",null,cmd).catch(error)));
    }
    blank.hidden=false;$("panels").append(blank);grid();
    blank.scrollIntoView({block:"nearest"});
  }
  window.addEventListener("storage",e=>{
    if(blank.isConnected&&e.key==="wincmux.launchProfiles.v1")showLauncher().catch(error);
  });
  async function newShell(profile,account,command){
    if(!enabled||busy)return;
    busy=true;
    blank.inert=$("add").disabled=true;
    try{
      const created=await call("create",{profile,account,command});
      if(!created)return false;
      blank.querySelector("form")?.remove();
      blank.remove();
      await schedule(await invoke("list"));
      select(views.get(created.id),true);
      return true;
    }finally{
      blank.inert=$("add").disabled=false;
      busy=false;if(active)fit(active);
    }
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
      const viewer=window.createFocusPreview({request,t,attach,selectionSource:()=>selectionSource(null)});
      explorer=window.createFocusExplorer({root:$("explorer"),trigger:$("files"),request,attach,viewer,t,
        storageKey:"wincmux.focus.explorer.v1."+entry.host+"."+entry.key});
    }
    if(!busy)explorer.toggle();
  });
  new ResizeObserver(()=>grid()).observe($("panels"));
  $("host").onclick=task(()=>invoke("show",{label:entry.host}));
  $("add").onclick=task(showLauncher);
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
    if(!views.size)await showLauncher();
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
