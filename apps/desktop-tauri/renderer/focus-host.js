"use strict";
(() => {
  const tauri = window.__TAURI__;
  if (!tauri?.webviewWindow) return;
  const webview = tauri.webviewWindow.getCurrentWebviewWindow();
  const call = (op,data={}) => tauri.core.invoke("workspace_focus",{op,data});
  const t = s => window.wincmuxI18n.t(s);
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
    cover.textContent=t("Open in focus window")+"  ↗";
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
    for(const item of windows)for(const p of item.panes||[])next.set(p.id,item.label);
    applyOwners(next);
    for(const sid of statuses.keys())if(!findSession(sid))statuses.delete(sid);
    updateCount();
    document.querySelectorAll("[data-focus-key]").forEach(refreshShortcut);
    if(menu.matches(":popover-open"))renderMenu();
  }
  function updateCount(){
    btn.lastElementChild.textContent=windows.length;
    btn.title=t("Workspace windows")+" · "+windows.length;
    btn.setAttribute("aria-label",btn.title);
  }
  async function receive({payload:m}){
    if(m.type==="catalog"){catalog(m);return;}
    if(m.type!=="request")return;
    let result,error;
    try{
      if(m.action==="saveLayout")await saveLayout(presetKey+".batch");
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
      }else if(m.action==="create"){
        result=await adapter.create(m.key,m.group);
      }else{
        if(!["draft","snapshot"].includes(m.action)&&owners.get(m.pane.id)!==m.label)throw Error("Workspace changed");
        result=await adapter.handle(m.action,m.pane,m.payload||{});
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
    const local=windows.filter(item=>item.host===webview.label);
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
      const selected=context.panes.find(p=>p.id===context.selected);
      const moved=owners.has(context.selected);
      option(t(moved?"Go to focus window":"Move selected pane to new window"),()=>open("pane"),!selected&&!moved);
      option(t("Move group to new window"),()=>open("group"),!context.panes.some(p=>!owners.has(p.id)));
      option(t("New window with a shell"),()=>open("new"));
      option(t("Open empty focus window"),()=>open("empty"));
    }
    menu.append(document.createElement("hr"));
    const label=document.createElement("strong");
    label.textContent=t("Workspace windows")+" · "+windows.length;
    menu.append(label);
    for(const item of windows){
      option("#"+item.serial+"   "+item.title+"  ·  "+item.group+"  ("+item.count+")   ↗",()=>call("show",{label:item.label}));
    }
    option(t("Window overview"),()=>call("board"));
    option(t("Save this environment’s layout"),saveLayout,!windows.some(w=>w.host===webview.label));
    option(t("Restore this environment’s layout"),restoreLayout,!saved().length);
    if(windows.length>1)option(t("Arrange on this monitor"),()=>call("arrange"));
    window.focusActions({windows,host:webview.label,context,option,board:data=>call("board",data)});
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
    button.textContent=count?"⧉ "+count:"↗";
    button.title=t(count?"Go to focus window":"Open in focus window");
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
      const matches=windows.filter(w=>w.key===key);
      if(matches.length===1){call("show",{label:matches[0].label}).catch(report);return;}
      if(matches.length>1){showMenu();return;}
      Promise.resolve().then(resolve).then(ctx=>{
        if(!ctx||ctx.key!==key)throw Error("Workspace changed");
        return open(ctx.panes.length?"group":"empty",ctx);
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
  window.wincmuxFocus={activity,findSession,hasWorkspace:key=>windows.some(w=>w.key===key),register:ad=>register(ad).catch(report),owner:id=>owners.get(id),reveal,mark,open,shortcut,
    output:(id,data,offset)=>{if(owners.has(id))void call("output",{id,data,offset}).catch(console.error);},
    ended:id=>{
      if(!owners.has(id))return;
      activity(windows.find(w=>w.label===owners.get(id))?.panes?.find(p=>p.id===id)?.session,"ended");
      void call("ended",{id}).catch(console.error);
    }
  };
})();
