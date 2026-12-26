"use strict";
(() => {
  const tauri = window.__TAURI__;
  if (!tauri?.webviewWindow) return;
  const webview = tauri.webviewWindow.getCurrentWebviewWindow();
  const call = (op,data={}) => tauri.core.invoke("workspace_focus",{op,data});
  const t = s => window.wincmuxI18n.t(s);
  const desk=/^(remote-)?desk-/.test(webview.label);
  const updateCaption=window.wincmuxCaption.bind(call);
  function refreshCaption(){
    if(!adapter||webview.label==="main"||finishing)return;
    const own=windows.find(w=>w.label===webview.label);
    if(desk&&!own)return;
    void updateCaption({role:desk?"desk":null,serial:own?.serial,kind:adapter.kind,...adapter.caption()});
  }
  const owners = new Map();
  const marks = new Map();
  let adapter, windows=[], revision=-1, opening=false, btn, menu;
  function report(error) {
    console.error("Workspace window", error);
    let status=document.querySelector("#focusHostError");
    if(!status) {
      status=document.createElement("div");
      status.id="focusHostError";
      status.role="alert";
      document.body.append(status);
    }
    status.textContent=t(String(error?.message||error));
    clearTimeout(status.timer);
    status.timer=setTimeout(()=>status.remove(),6000);
  }
  const reveal = id => call("show",{label:owners.get(id),id}).catch(report);
  function mark(element,id) {
    if(!element)return;
    const old=element.querySelector(":scope > .focus-cover");
    if(!owners.has(id)){
      old?.remove();
      element.classList.remove("focus-away");
      marks.delete(element);
      return;
    }
    marks.set(element,id);
    if(old?.dataset.id===id)return;
    old?.remove();
    const cover=document.createElement("button");
    cover.type="button";
    cover.className="focus-cover";
    cover.dataset.id=id;
    cover.textContent=t("Open in terminal window")+"  ↗";
    cover.onclick=e=>{e.stopPropagation();reveal(id);};
    cover.onpointerdown=e=>e.stopPropagation();
    element.classList.add("focus-away");
    element.append(cover);
  }
  function applyOwners(next) {
    owners.clear();
    for(const [id,label] of next)owners.set(id,label);
    adapter.setOwners(new Map(owners));
    for(const [element,id] of marks){
      if(!element.isConnected)marks.delete(element);
      else mark(element,id);
    }
  }
  function catalog(message) {
    if(message.revision<revision)return;
    revision=message.revision;
    windows=message.windows;
    const next=new Map();
    for(const item of windows)if(!item.independent)for(const p of item.panes||[])next.set(p.id,item.label);
    applyOwners(next);
    for(const sid of statuses.keys())if(!findSession(sid))statuses.delete(sid);
    updateCount();
    if(desk)renderDeskList();
    document.querySelectorAll("[data-focus-key]").forEach(refreshShortcut);
    if(menu.matches(":popover-open"))renderMenu();
  }
  function renderDeskList(){
    const region=document.querySelector(".workspace-list-region, .workspace-sidebar");
    const current=windows.find(w=>w.label===webview.label);
    if(!region || !current)return;
    const list=document.getElementById("workspaceSiblings")||document.createElement("nav");
    list.id="workspaceSiblings";
    const heading=document.createElement("strong");
    heading.textContent=t("Workspace windows");
    list.replaceChildren(heading);
    const link=(text,label,detail)=>{
      const button=document.createElement("button");
      button.type="button";
      button.disabled=label===webview.label;
      if(button.disabled)button.setAttribute("aria-current","true");
      const name=document.createElement("span");
      name.textContent=text;
      const note=document.createElement("small");
      note.textContent=detail;
      button.append(name,note);
      button.onclick=()=>call("show",{label}).catch(report);
      list.append(button);
    };
    link(t("Main window"),current.host,"↗");
    for(const w of windows.filter(w=>w.key===current.key && w.host===current.host)){
      link("#"+w.serial+"  "+w.title,w.label,t("Panes")+" "+w.count);
    }
    if(!list.isConnected)region.append(list);
  }
  function updateCount(){
    btn.lastElementChild.textContent=windows.length;
    btn.title=t("Workspace windows")+" · "+windows.length;
    btn.setAttribute("aria-label",btn.title);
  }
  let lastInventory="",publishing=false,finishing=false;
  const inventory=()=>adapter.inventory();
  async function syncDesk(){
    if(!desk || publishing || finishing)return;
    refreshCaption();
    const panes=inventory(), signature=JSON.stringify(panes);
    if(signature===lastInventory)return;
    publishing=true;
    try{await call("deskState",{panes});lastInventory=signature;}
    finally{publishing=false;}
  }
  async function startDesk(){
    if(!desk)return;
    await syncDesk();
    setInterval(()=>syncDesk().catch(report),900);
  }
  function launchers(){
    if(adapter.kind==="local")return window.wincmuxLaunchProfiles.getAll().items;
    return window.wincmuxProviders.filter(p=>p.launcher&&p.uiEnabled!==false)
      .map(p=>({id:p.id,name:p.label}));
  }
  async function launchProfile(m){
    const profile=m.command!=null&&adapter.kind==="local"&&m.profile===""&&m.command.trim()
      &&m.command.length<=4096&&!/[\r\n\0]/.test(m.command)
      ? {command:m.command}:launchers().find(p=>p.id===m.profile);
    if(!profile)throw Error(t("Terminal unavailable"));
    let prompted=false;
    const showPrompt=e=>{
      if(e.newState!=="open"||!e.target.matches("#workspaceHookDialog,#localInstallDialog,#remoteHookDialog,#agentInstallDialog"))return;
      prompted=true;
      call("show",{label:webview.label}).catch(report);
    };
    document.addEventListener("beforetoggle",showPrompt,true);
    try{return await adapter.create(m.key,m.group,profile,m.account);}
    finally{
      document.removeEventListener("beforetoggle",showPrompt,true);
      if(prompted&&!document.querySelector("dialog[open]"))await call("show",{label:m.label}).catch(report);
    }
  }
  async function receive({payload:m}){
    if(desk && m.type==="close"){
      await syncDesk();
      return call("board",{labels:[webview.label]}).catch(report);
    }
    if(desk && m.type==="select"){adapter.select?.(m.id);return;}
    if(m.type==="catalog"){catalog(m);return;}
    if(m.type!=="request")return;
    let result,error;
    try{
      if(desk && m.action==="finishWorkspace"){
        const rows=inventory();
        if(finishing || rows.length!==m.ids.length ||
          rows.some((p,i)=>p.id!==m.ids[i] || p.session!==m.sessions[i]))throw Error("Workspace changed");
        finishing=true;
        try{await adapter.finish(m.mode,rows);}
        catch(e){finishing=false;throw e;}
      }
      else if(m.action==="saveLayout")await saveLayout(presetKey+".batch");
      else if(m.action==="restoreLayout")result=await restoreLayout(presetKey+".batch");
      else if(m.action==="mcpOpen"){
        const ctx=await adapter.resolve(m.key,m.group);
        if(!ctx||ctx.key!==m.key||(m.group&&ctx.group!==m.group))throw Error("Workspace or group unavailable");
        if(opening)throw Error("Window busy or changed. Review the selection.");
        if(m.mode==="pane"){
          if(owners.has(m.id)||!ctx.panes.some(p=>p.id===m.id&&p.session===m.session))
            throw Error("Pane changed or already detached. Check group_name and refresh list_terminals.");
          ctx.selected=m.id;
        }
        result=await open(m.mode,ctx);
      }
      else if(m.action==="acquire"){
        const next=new Map(owners);
        for(const p of m.panes){
          if(next.has(p.id)&&next.get(p.id)!==m.label)throw Error("Workspace changed");
          next.set(p.id,m.label);
        }
        applyOwners(next);
      }else if(m.action==="launchers"){
        const local=adapter.kind==="local";
        result={
          items:launchers().map(({id,name,icon,command})=>({id,name,icon:icon||id,command:command||id})),
          defaultId:local?window.wincmuxLaunchProfiles.getAll().defaultId:null,
          context:adapter.accountContext?.(m.key)
        };
        if(!local)result.items.push({id:"shell",name:t("Shell"),command:"shell",icon:"terminal"});
      }else if(m.action==="launcherTool" && m.tool==="inputs"){
        if(adapter.context()?.key!==m.key)throw Error("Workspace changed");
        adapter.openInputs();
        await call("show",{label:webview.label});
      }else if(m.action==="launcherTool"){
        if(adapter.context()?.key!==m.key)throw Error("Workspace changed");
        const local=adapter.kind==="local";
        const tool={manage:local?"launchSettingsBtn":null,accounts:local?"localAccountManager":"accountManager",
          history:local?"conversationBtn":"remoteConversationBtn",files:local?"workspaceViewerBtn":"toggleRemoteViewer"}[m.tool];
        if(typeof tool!=="string")throw Error("Terminal unavailable");
        await call("show",{label:webview.label});
        if(m.tool==="files"&&local)window.wincmuxWorkspaceViewer.open(m.tab==="git"?"git":"files");
        else document.getElementById(tool)?.click();
      }else if(m.action==="create"){
        result=m.profile!=null?await launchProfile(m):await adapter.create(m.key,m.group);
      }else{
        if(!["draft","snapshot"].includes(m.action)&&owners.get(m.pane.id)!==m.label)throw Error("Workspace changed");
        result=await adapter.handle(m.action,m.pane,m.payload||{});
        if(m.action==="openComparison")await call("show",{label:webview.label});
      }
    }catch(e){error=String(e?.message||e);}
    await call("reply",{token:m.token,result:result??null,error:error||null}).catch(report);
  }
  const presetKey="wincmux.focus.layout.v1."+webview.label;
  function saved(key=presetKey){
    try{
      const value=JSON.parse(localStorage.getItem(key));
      if(Array.isArray(value))return value;
    }catch{}
    return [];
  }
  async function saveLayout(key=presetKey){
    const local=windows.filter(item=>!item.independent && item.host===webview.label);
    if(!local.length)throw Error("Workspace changed");
    const rows=await Promise.all(local.map(async item=>({
      key:item.key, group:item.group, ids:item.panes.map(p=>p.id),
      bounds:await call("bounds",{label:item.label})
    })));
    localStorage.setItem(key,JSON.stringify(rows));
  }
  async function restoreLayout(key=presetKey){
    if(opening)throw Error("Window busy or changed. Review the selection.");
    opening=true;
    try{
      const used=new Set();
      let skipped=0;
      for(const record of saved(key)){
        const current=windows.find(w=>w.key===record.key&&w.group===record.group&&!used.has(w.label)
          &&w.panes.length===record.ids.length&&w.panes.every(p=>record.ids.includes(p.id)));
        if(current){
          used.add(current.label);
          await call("position",{label:current.label,bounds:record.bounds});
          continue;
        }
        const ctx=await adapter.resolve(record.key,record.group);
        if(!ctx||ctx.key!==record.key){skipped++;continue;}
        const panes=ctx.panes.filter(p=>record.ids.includes(p.id)&&!owners.has(p.id));
        if(panes.length!==record.ids.length){skipped++;continue;}
        const label=await call("open",{...ctx,panes,bounds:record.bounds});
        used.add(label);
      }
      if(skipped)report("Some saved terminals are unavailable. No commands were restarted.");
      return skipped;
    }finally{opening=false;}
  }
  function renderMenu(){
    const context=adapter.context();
    menu.replaceChildren();
    const title=document.createElement("strong");
    title.textContent=context?.title||t("Workspace windows");
    title.title=context?.path||title.textContent;
    title.dataset.i18nIgnore="";
    menu.append(title);
    function option(text,run,disabled=false){
      const b=document.createElement("button");
      b.type="button";b.role="menuitem";
      b.dataset.action=run.name;b.disabled=disabled;b.textContent=text;b.title=text;
      b.onclick=()=>{menu.hidePopover();Promise.resolve(run()).catch(report);};
      menu.append(b);
    }
    if(context){
      option(t("New workspace window"),()=>open("workspace"));
      if(!desk){
      const selected=context.panes.find(p=>p.id===context.selected);
      const moved=owners.has(context.selected);
      option(t(moved?"Go to terminal window":"Move selected terminal to new window"),()=>open("pane"),!selected&&!moved);
      option(t("Move group to new window"),()=>open("group"),!context.panes.some(p=>!owners.has(p.id)));
      option(t("Open empty terminal window"),()=>open("empty"));
      }
    }
    menu.append(document.createElement("hr"));
    const label=document.createElement("strong");
    label.textContent=t("Workspace windows")+" · "+windows.length;
    menu.append(label);
    for(const item of windows){
      option("#"+item.serial+"   "+item.title+"  ·  "+item.group+"  ("+item.count+")   ↗",()=>call("show",{label:item.label}));
    }
    option(t("Open window manager"),()=>call("board"));
    if(!desk)option(t("Save this environment’s layout"),saveLayout,!windows.some(w=>!w.independent&&w.host===webview.label));
    if(!desk)option(t("Restore this environment’s layout"),restoreLayout,!saved().length);
    if(windows.length>1)option(t("Arrange on this monitor"),()=>call("arrange"));
    window.focusActions({windows,host:windows.find(w=>w.label===webview.label)?.host||webview.label,context,option,board:data=>call("board",data)});
  }
  function showMenu(){
    renderMenu();
    if(menu.matches(":popover-open")){menu.hidePopover();return;}
    menu.showPopover();
    const r=btn.getBoundingClientRect();
    menu.style.left=Math.max(6,Math.min(innerWidth-menu.offsetWidth-6,r.left))+"px";
    menu.style.top=Math.max(6,Math.min(innerHeight-menu.offsetHeight-6,r.bottom+5))+"px";
    menu.querySelector("button:not(:disabled)")?.focus();
  }
  function refreshShortcut(button){
    const count=windows.filter(w=>w.key===button.dataset.focusKey).length;
    button.textContent=count?"⧉ "+count+" +":"⧉ +";
    button.title=t("New workspace window")+(count?" · "+count:"");
    button.setAttribute("aria-label",button.title+" · "+button.dataset.focusTitle);
  }
  function shortcut(key,title,resolve){
    const button=document.createElement("button");
    button.className="focus-shortcut";button.type="button";
    button.dataset.focusKey=key;
    button.dataset.focusTitle=title;
    refreshShortcut(button);
    button.onclick=e=>{
      e.stopPropagation();
      Promise.resolve().then(resolve).then(ctx=>{
        if(!ctx||ctx.key!==key)throw Error("Workspace changed");
        return open("workspace",ctx);
      }).catch(report);
    };
    return button;
  }
  async function open(mode="menu",context){
    if(mode==="menu")return showMenu();
    if(opening)return;
    const ctx=context||adapter.context();
    if(!ctx)throw Error("Workspace not found.");
    if(mode==="pane"&&owners.has(ctx.selected))return reveal(ctx.selected);
    opening=true;
    try {
      if(mode==="workspace"){
        const original=windows.find(w=>w.label===webview.label);
        return await call("desktop",{...ctx,source:ctx.source,connection:original?.connection??ctx.connection,container:original?.container??ctx.container,panes:[]});
      }
      const panes=mode==="empty"?[]:mode==="new"?[await adapter.create(ctx.key,ctx.group)]:
        ctx.panes.filter(p=>!owners.has(p.id)&&(mode==="group"||p.id===ctx.selected));
      if(!panes.length&&mode!=="empty")throw Error("Select a running terminal");
      return await call("open",{...ctx,panes});
    }finally{opening=false;}
  }
  async function register(value){
    adapter=value;
    btn=document.createElement("button");
    btn.id="workspaceFocusButton";
    btn.innerHTML='<svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="6" y="2" width="12" height="11" rx="1.5"/><path d="M4 7H2v11h12v-3"/></svg><span></span>';
    btn.type="button";
    btn.setAttribute("aria-haspopup","menu");
    btn.onclick=showMenu;
    updateCount();
    menu=document.createElement("div");
    menu.id="workspaceFocusMenu";
    menu.popover="auto";menu.role="menu";
    menu.onkeydown=e=>{
      if(!["ArrowDown","ArrowUp"].includes(e.key))return;
      e.preventDefault();
      const buttons=[...menu.querySelectorAll("button:enabled")];
      buttons[(buttons.indexOf(document.activeElement)+(e.key==="ArrowDown"?1:-1)+buttons.length)%buttons.length]?.focus();
    };
    document.body.append(menu);
    const attach=()=>{
      const target=adapter.mount();
      if(target&&btn.parentNode!==target)target.append(btn);
    };
    attach();
    window.addEventListener("wincmux:languagechange",()=>{
      updateCount();
      document.querySelectorAll("[data-focus-key]").forEach(refreshShortcut);
    });
    document.addEventListener("keydown",e=>{
      if(e.shiftKey&&e.key==="F10"&&!e.altKey&&!e.ctrlKey&&!document.querySelector("dialog[open]")){
        e.preventDefault();showMenu();
      }
    });
    await webview.listen("workspace-"+webview.label,receive);
    catalog(await call("list"));
    if(webview.label!=="main"){
      refreshCaption();
      window.addEventListener("wincmux:input-history-context",()=>queueMicrotask(refreshCaption));
      if(!desk)setInterval(refreshCaption,1000);
    }
    if(!btn.isConnected)window.addEventListener("load",attach,{once:true});
  }
  function findSession(session){
    if(!session)return;
    return windows.flatMap(w=>w.panes||[]).find(p=>p.session===session)?.id;
  }
  const statuses=new Map();
  function activity(session,status){
    if(!session||!status||statuses.get(session)===status||!findSession(session))return;
    statuses.set(session,status);
    void call("activity",{session,status}).catch(console.error);
  }
  window.wincmuxFocus={startDesk,activity,findSession,hasWorkspace:key=>windows.some(w=>w.key===key),register:ad=>register(ad).catch(report),owner:id=>owners.get(id),reveal,mark,open,shortcut,
    get windowSerial(){return desk?windows.find(w=>w.label===webview.label)?.serial:undefined;},
    output:(id,data,offset)=>{if(owners.has(id))void call("output",{id,data,offset}).catch(console.error);},
    ended:id=>{
      if(!owners.has(id))return;
      activity(windows.find(w=>w.label===owners.get(id))?.panes?.find(p=>p.id===id)?.session,"ended");
      void call("ended",{id}).catch(console.error);
    }
  };
})();
