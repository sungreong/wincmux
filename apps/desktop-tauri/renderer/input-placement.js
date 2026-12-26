"use strict";
window.wincmuxInput = (() => {
  const key = "wincmux.input.placement";
  const modes = { dock:"Below terminal", float:"Floating input", modal:"Open as dialog", off:"Hide input" };
  const t = text => window.wincmuxI18n.t(text);
  const pref = name => localStorage.getItem(key+"."+name) !== "off";
  const bridge = (op,data={}) => window.__TAURI__.core.invoke("input_bridge",{op,data});
  const report = error => { console.error(error); alert(String(error?.message || error)); };
  const read = () => {
    const saved = localStorage.getItem(key);
    return Object.hasOwn(modes,saved) ? saved : localStorage.getItem("wincmux.terminal.dockInput")==="off" ? "modal" : "dock";
  };
  let mode = read(), adapter, generation = 0, active = false, pinned = "", last = "", timer;
  const source = () => adapter?.current(pinned);
  const targetKey = () => source()?.key || "";
  function select(value) {
    const node = document.createElement("select");
    node.className = "placement-select";
    node.setAttribute("aria-label",t("Input position"));
    for (const [id,label] of Object.entries(modes)) node.add(new Option(t(label),id));
    node.value = mode;
    node.onchange = () => value(node.value);
    return node;
  }
  function apply() {
    mode = read();
    if (mode !== "float") { active=false; pinned=""; clearInterval(timer); }
    document.documentElement.classList.toggle("input-undocked",mode!=="dock");
    document.documentElement.dataset.inputMode = mode;
    for(const n of document.querySelectorAll(".placement-select")) n.value=mode;
    for(const n of document.querySelectorAll(".floating-opener")) {
      n.title=t(mode==="off" ? "Open floating input window" : "Open terminal input (Ctrl+Alt+Enter)");
      n.setAttribute("aria-label",n.title);
    }
    for(const n of document.querySelectorAll("[data-input-pref]")) n.checked=pref(n.dataset.inputPref);
    adapter?.closeDialog();
    window.dispatchEvent(new Event("wincmux:inputdock"));
  }
  function show(focus=true) {
    let bounds;
    try { bounds=JSON.parse(localStorage.getItem(key+".bounds")); } catch {}
    return bridge("show",{key:targetKey(),bounds,top:pref("top"),focus}).catch(report);
  }
  function change(next,open=true) {
    if(!Object.hasOwn(modes,next))return;
    const previous=mode;
    localStorage.setItem(key,next);
    for(const pop of document.querySelectorAll(".composer-options:popover-open")) pop.hidePopover();
    apply();
    if(previous==="float" && mode!=="float") void bridge("exit").catch(report);
    if(mode==="float") {
      const dialog=document.getElementById("terminalRendererDialog");
      if(dialog?.open)dialog.close();
      void show();
    }
    else if(mode==="modal" && open) requestAnimationFrame(()=>adapter?.open());
    else if(mode==="off") adapter?.focus();
  }
  function settings(page) {
    const row=document.createElement("div");
    row.className="terminal-font-setting composer-setting";
    const label=document.createElement("label");
    label.htmlFor="inputPlacement";
    label.innerHTML="<strong>Input position</strong>";
    const picker=select(v=>change(v,false));
    picker.id=label.htmlFor;
    row.append(label,picker);
    page.append(row);
    const options=document.createElement("div");
    options.className="floating-preferences";
    for(const [name,title] of [["auto","Open on startup"],["top","Always on top"],["remember","Remember position and size"]]) {
      const check=document.createElement("input");
      check.type="checkbox";
      check.dataset.inputPref=name;
      check.onchange=()=>{
        localStorage.setItem(key+"."+name,check.checked?"on":"off");
        if(name==="top") void bridge("top",{value:check.checked}).catch(report);
        if(name==="remember"&&!check.checked)localStorage.removeItem(key+".bounds");
      };
      const line=document.createElement("label");
      line.append(check,document.createTextNode(title));
      options.append(line);
    }
    page.append(options);
    apply();
  }
  function install(panel,options,choose) {
    const detach=document.createElement("button");
    detach.type="button";
    detach.className="composer-icon-button detach-input";
    detach.innerHTML=paneIcon.floatInput;
    detach.title=t("Move to floating input");
    detach.setAttribute("aria-label",detach.title);
    detach.onclick=()=>{choose?.();change("float");};
    const toolbar=panel.querySelector(".composer-toolbar-actions,.remote-composer-actions");
    toolbar.prepend(detach);
    if(!options) {
      const menu=select(next=>{choose?.();change(next);});
      menu.classList.add("shell-placement");
      menu.title=t("Input position");
      toolbar.append(menu);
    }
    if(options)window.wincmuxQuickRequests?.install(options,source,choose);
    if(options)options.append(select(next=>{choose?.();change(next);}));
  }
  function activate(){
    if(mode==="float" && adapter)void bridge("select",{key:targetKey()}).catch(console.error);
  }
  function open() {
    if(mode==="float")return show();
    if(mode==="off")return change("modal");
    return adapter?.open();
  }
  const queueNodes = root => Array.from(root?.querySelectorAll(".composer-queue-row") || []);
  const rowData = node => {
    const buttons=[...node.querySelectorAll("button")].map(b=>{
      const title=b.getAttribute("aria-label")||b.title||b.textContent;
      return {title,hint:b.title||title,icon:b.dataset.queueIcon,disabled:b.disabled};
    });
    const status=node.querySelector("strong")?.textContent || node.dataset.queueStatus || "";
    const cancelled=node.classList.contains("composer-cancelled-row");
    return {
      id:node.dataset.queueId || node.querySelector("[data-queue-item]")?.dataset.queueItem,
      text:[...node.querySelectorAll("strong,span,small")].map(el=>el.textContent).filter(Boolean).join(" · "),
      body:node.dataset.queueBody || node.querySelector("span")?.textContent || "",
      status:status.split(" · ").map(t).join(" · "),
      detail:node.querySelector("small")?.textContent || "",
      kind:cancelled ? "cancelled" : buttons.some(b=>b.icon==="start") ? "paused" : buttons.some(b=>b.icon==="insert") ? "failed" : "waiting",
      buttons
    };
  };
  let editId = "", lastGeneration = -1, lastSerial = 0, revision = 0;
  function sync(force=false) {
    if(!active || mode!=="float") return;
    const s=source();
    const data=s ? {
      key:s.key,info:s.info,windowSerial:window.wincmuxFocus?.windowSerial,text:s.editor.value,editId, shell:!!s.shell,
      busy:!!(s.editor.readOnly || s.editor.disabled || s.busy || s.attachments?.busy()),
      error:s.error?.hidden ? "" : s.error?.textContent,
      label:s.label?.textContent,command:s.commands?.mode()==="command",
      commandProvider:s.commands?.provider(),
      terminalActions:!!s.terminalActions,
      schedule:!!s.schedule,
      standalone:s.standalone ? {ready:s.standalone.ready(),unresolved:s.standalone.unresolved?.()} : null,
      quick:!!s.commands && !s.commands.modeBar.hidden, images:s.attachments?.list() || [],
      rows:queueNodes(s.queue).map(rowData)
    } : {key:""};
    const serialized=JSON.stringify(data);
    if(!force && last===serialized)return;
    last=serialized;
    void bridge("state",{generation,revision:++revision,...data}).catch(console.error);
  }
  const seen=new Set();
  async function perform(data, onDispatch) {
    const s=source();
    const valid=()=>active && mode==="float" && generation===data.generation && data.key===targetKey();
    if(!s || !valid() || s.busy || s.editor.disabled || s.editor.readOnly) throw Error(t("Input target changed"));
    const {action,text}=data;
    if(["edit","send","insert","singleLine","submitTerminal"].includes(action)){
      if(action==="singleLine" || action==="submitTerminal"){
        if(!s.terminalActions || data.command || data.due || s.editor.value!==text)throw Error(t("Input target changed"));
        if(action==="singleLine" ? !/[\n\t]/.test(text) : text!=="" || s.attachments?.hasImages())throw Error(t("Input target changed"));
      }
      if(action!=="edit" && action!=="submitTerminal" && !text?.trim() && !s.attachments?.hasImages())throw Error(t("Input target changed"));
      if(typeof text!=="string" || (s.shell && /[\r\n]/.test(text)))throw Error(t("Enter a single shell command."));
      if(action!=="edit" && (s.commands?.mode()==="command")!==data.command) throw Error(t("Input target changed"));
      // A delayed edit must never restore a draft after its send was accepted.
      if(lastGeneration!==generation){lastGeneration=generation;lastSerial=0;}
      if(!Number.isSafeInteger(data.serial) || data.serial<=lastSerial){
        if(action==="edit")return;
        throw Error(t("Input target changed"));
      }
      lastSerial=data.serial;
      s.editor.value=text;
      s.editor.dispatchEvent(new Event("input",{bubbles:true}));
      editId=data.id;
      if(action!=="edit") {
        if(!valid()) throw Error(t("Input target changed"));
        if(data.due){
          if(action!=="send" || !s.schedule || data.command || !Number.isFinite(data.due) || data.due<=Date.now())throw Error(t("현재 이후의 예약 시각을 선택하세요."));
          await s.schedule(data.due);
        }else await s.submit(action);
      }
    } else if(action==="request" && s.standalone && !s.shell && text?.trim()) {
      const same=()=>{
        const info=source()?.info;
        return valid() && info?.provider===data.provider &&
          (info?.conversation_id ?? null)===(data.conversation_id ?? null) &&
          (info?.request_epoch ?? 0)===(data.epoch ?? 0);
      };
      if(!same())throw Error(t("Input target changed"));
      if (data.intent && !s.standalone.unresolved) throw Error(t("Input target changed"));
      return s.standalone.request(text,{queue:data.queue===true,intent:data.intent,confirm(){
        if(!same())throw Error(t("Input target changed"));
        onDispatch();
      }});
    } else if(action==="queue"){
      const row=queueNodes(s.queue)[data.index];
      const current=row && rowData(row);
      const expected=data.expected;
      if(!current || current.id!==expected.id || current.text!==expected.text ||
        current.buttons.length!==expected.buttons.length || current.buttons.some((button,i)=>
          button.icon!==expected.buttons[i].icon || button.title!==expected.buttons[i].title || button.disabled!==expected.buttons[i].disabled
        ))throw Error(t("Input target changed"));
      // The refusal shown beside the docked queue is not visible in the floating window.
      if(current.buttons[data.button]?.icon==="insert" && s.editor.value.trim())throw Error(t("There is unsent text in the input. Check it before restoring."));
      row.querySelectorAll("button")[data.button]?.click();
    } else if(action==="skills" && s.commands && !s.commands.modeBar.hidden && ["claude","codex"].includes(data.provider)){
      const result=await window.wincmuxAgentCommandInput.workspaceLoader(data.provider);
      if(!valid())throw Error(t("Input target changed"));
      return result;
    } else if(action==="workspace-skills" && s.commands && !s.commands.modeBar.hidden){
      const button=document.getElementById("workspaceSkillsBtn");
      if(!button || button.disabled)throw Error(t("Input target changed"));
      button.click();
    } else if(action==="mode" && s.commands && !s.commands.modeBar.hidden){
      s.commands.modeBar.querySelector(data.command?'[value="command"]':'[value="message"]').click();
    } else if(action==="attach" && s.attachments) {
      const raw=atob(data.bytes);
      const file=new File([Uint8Array.from(raw,c=>c.charCodeAt(0))],data.name,{type:data.mime});
      await s.attachments.attachFile(file);
      if(s.error && !s.error.hidden && s.error.textContent)throw Error(s.error.textContent);
    } else if(action==="preview" && s.attachments){
      return s.attachments.preview(data.image);
    } else if(action==="image-read" && s.attachments){
      return s.attachments.read(data.image);
    } else if(action==="image-save" && s.attachments){
      return s.attachments.saveCopy(data.image,data.copy);
    } else if(action==="image-replace" && s.attachments){
      await s.attachments.replace(data.pairs);
    } else if(action==="image-delete" && s.attachments){
      await s.attachments.deleteFile(data.image);
    } else if(action==="remove") {
      s.attachments?.remove(data.image);
    } else throw Error(t("Input target changed"));
    if(s.error && !s.error.hidden && action==="send" && s.editor.value)throw Error(s.error.textContent);
    return null;
  }
  async function receive({payload:msg}) {
    if(msg.type==="return"){
      if(mode!==read())apply();
      if(msg.mode==="modal") adapter.open(); else adapter.focus();
      return;
    }
    if(msg.type==="refresh"){
      if(msg.generation<generation)return;
      generation=msg.generation;
      active=msg.active && mode==="float";
      const was=pinned;
      pinned=active && msg.pinned ? msg.key : "";
      if(was!==pinned)adapter.sync?.();
      clearInterval(timer);
      if(active){sync(true);timer=setInterval(sync,250);}
      return;
    }
    if(msg.type!=="action")return;
    const data=msg.data;
    if(seen.has(data.id))return;
    seen.add(data.id);
    if(seen.size>512)seen.delete(seen.values().next().value);
    const response={id:data.id,key:data.key};
    let dispatched=false;
    try{response.result=await perform(data,()=>{dispatched=true;});}
    catch(error){
      const message=String(error?.message||error);
      if(data.action==="request" && data.intent && !dispatched) response.result={status:"rejected",message};
      else response.error=message;
    }
    sync(true);
    void bridge("receipt",response).catch(console.error);
  }
  async function register(value){
    adapter=value;
    const webview=window.__TAURI__.webviewWindow.getCurrentWebviewWindow();
    await webview.listen("wincmux-input-"+webview.label,receive);
    const toolbar=document.getElementById("terminalRendererSettingsBtn");
    const opener=document.createElement("button");
    opener.type="button";
    opener.className=toolbar.className+" floating-opener";
    opener.innerHTML=paneIcon.edit;
    opener.title=t(mode==="off" ? "Open floating input window" : "Open terminal input (Ctrl+Alt+Enter)");
    opener.setAttribute("aria-label",opener.title);
    opener.onclick=()=>mode==="off" ? change("float") : open();
    toolbar.before(opener);
    if(adapter.local) opener.querySelector("svg").classList.add("toolbar-btn-icon");
    window.addEventListener("focus",activate);
    document.addEventListener("pointerdown",event=>{
      if(mode==="float" && event.button===0) setTimeout(activate,0);
    },true);
    window.addEventListener("wincmux:input-history-context",()=>queueMicrotask(()=>sync()));
    if(!adapter.local) document.addEventListener("keydown",e=>{
      if(e.key==="Enter" && e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && !e.defaultPrevented && !e.isComposing && e.keyCode!==229 && !e.repeat && !document.querySelector("dialog:modal")){
        e.preventDefault();
        open();
      }
    });
    if(mode==="float" && adapter.local && pref("auto"))void show(false);
  }
  window.addEventListener("storage",event=>{
    if(event.key===key && mode!==read())apply();
    else if(event.key?.startsWith(key+"."))for(const n of document.querySelectorAll("[data-input-pref]"))n.checked=pref(n.dataset.inputPref);
  });
  return { current:source, register, settings, install, change, open, activate, sync, select, pref, bridge, key,
    get mode(){return mode;},get pinned(){return pinned;} };
})();
