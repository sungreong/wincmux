(() => {
  "use strict";
  const t=key=>window.wincmuxI18n.t(key);
  const invoke=params=>window.__TAURI__.core.invoke("codegraph_action",{params});
  const dialog=document.createElement("dialog");
  dialog.id="codegraphDialog";
  dialog.setAttribute("aria-labelledby","cg-title");
  dialog.innerHTML=`<header><strong id="cg-title">CodeGraph</strong><button type="button" aria-label="Close">×</button></header>
    <select aria-label="Workspace" aria-describedby="cg-path"></select>
    <small id="cg-path" data-i18n-ignore></small><div class="cg-body"></div>
    <div class="cg-feedback" role="status" aria-live="polite" data-i18n-ignore></div>
    <div class="cg-clock" role="timer" hidden></div><footer></footer>`;
  document.body.append(dialog);
  const select=dialog.querySelector("select"), body=dialog.querySelector(".cg-body"),
    feedback=dialog.querySelector(".cg-feedback"), footer=dialog.querySelector("footer");
  const node=(parent,tag,text)=>{
    const el=document.createElement(tag);
    el.textContent=text;
    parent.append(el);
    return el;
  };
  const button=(parent,label,action)=>{
    const b=node(parent,"button",t(label));
    b.type=action?"button":"submit";
    if(action)b.onclick=action;
    return b;
  };
  const stamp=value=>value?new Date(value).toLocaleString():t("Not recorded");
  const path=dialog.querySelector("#cg-path"), clock=dialog.querySelector(".cg-clock");
  let serial=0, timer, symbol="main", root;
  function stopTimer(){
    clearInterval(timer);
    clock.hidden=true;
  }
  function startTimer(){
    const start=performance.now();
    const tick=()=>{clock.textContent=t("Elapsed time")+" · "+Math.floor((performance.now()-start)/1000)+" s";};
    tick();
    clock.hidden=false;
    timer=setInterval(tick,1000);
  }
  function lockBody(){
    body.querySelectorAll("button,input").forEach(control=>control.disabled=true);
  }
  const row=(label,value)=>{
    const line=node(body,"div","");
    line.className="cg-row";
    node(line,"span",t(label));
    return node(line,"strong",value);
  };
  function render(data) {
    root=data.root;
    body.replaceChildren(); footer.replaceChildren();
    const s=data.stats, changes=s?.pendingChanges;
    const can=op=>data.actions.includes(op);
    row("Execution environment",data.platform+" · "+data.runtime);
    row("Installation",data.version?data.version+" · "+(data.managed?"WinCMux":t("External installation")):
      t(data.problem?"Unavailable":"Not installed"));
    if(data.file) node(body,"small",data.file);
    if(data.problem) node(body,"small",data.problem);
    function confirmPlan(op,label,message){
      lockBody();
      footer.replaceChildren();
      feedback.textContent=message;
      button(footer,"Cancel",()=>{feedback.textContent="";render(data);select.focus();}).focus();
      button(footer,label,()=>run(op));
    }
    const plan=t("Create the search index in this folder?")+" "+data.indexPath;
    const mode=row("Use in this workspace",data.enabled?t("On demand"):t("Off"));
    if(can("disable")){
      button(mode,"Turn off",()=>run("disable"));
      node(body,"small",t("Turning off stops WinCMux requests only. Existing files and external MCP settings are kept."));
    } else if(can("enable")) {
      button(mode,"Turn on",()=>data.indexed?run("enable"):confirmPlan("enable","Create and enable",plan));
    }
    if(can("install")){
      const message=t(data.installPrompt)+" "+data.package+" → "+data.target+
        (data.container?" "+t("Container files may be lost when recreated."):"");
      button(footer,"Install only",()=>confirmPlan("install","Install only",message));
      if(can("installEnable")) button(footer,"Install and enable",()=>confirmPlan("installEnable","Install and enable",message+(data.indexed?"":"\n"+plan)));
    }
    if(!data.version && data.prerequisite) node(body,"small",t(data.prerequisite));
    const labels={missing:"No index",unverified:"Index not verified",unknown:"Changes unknown",
      pending:"Refresh needed",ready:"No changes detected"};
    const status=row("Search index",t(labels[data.indexState]));
    status.className="cg-"+data.indexState;
    if(s){
      row("Files · nodes · edges",[s.fileCount,s.nodeCount,s.edgeCount].join(" · ")+"  ("+(s.dbSizeBytes/1048576).toFixed(1)+" MiB)");
      if(changes) row("Added · modified · removed",[changes.added,changes.modified,changes.removed].join(" · "));
      row("Last WinCMux sync",stamp(s.lastSync));
    }
    row("Last MCP request",stamp(data.lastAgent));
    const searches=data.searches??(data.lastSearch?[data.lastSearch]:[]);
    if(searches.length){
      const describe=({client,operation,durationMs,time})=>
        [client && client!=="other"?client:t("Other client"),operation,durationMs+" ms",stamp(time)].join(" · ");
      row("Last MCP search",describe(searches[0]));
      const history=node(body,"details","");
      node(history,"summary",t("Latest search by client"));
      for(const item of searches) node(history,"small",describe(item));
      node(history,"small",t("Client names are self-reported. Status checks, refreshes and manual tests are excluded."));
    }
    if(data.users.length){
      const details=node(body,"details","");
      node(details,"summary",t("Enabled workspaces")+" ("+data.users.length+")");
      for(const root of data.users) node(details,"small",root);
    }
    if(can("remove"))
      button(footer,"Uninstall",()=>confirmPlan("remove","Uninstall",t("Remove the managed installation only?")+" "+data.target));
    button(footer,"Recheck status",()=>run("status"));
    if(can("query")){
      const form=node(body,"form","");
      const label=node(form,"label",t("Symbol name"));
      label.htmlFor="cg-symbol";
      const input=node(form,"input","");
      input.id=label.htmlFor;
      input.value=symbol;
      input.required=true;
      input.autocomplete="off";
      input.spellcheck=false;
      input.oninput=()=>{symbol=input.value;input.setCustomValidity("");feedback.textContent="";};
      button(form,"Search test");
      form.onsubmit=event=>{
        event.preventDefault();
        symbol=input.value.trim();
        if(!symbol||symbol.startsWith("-")||/\p{Cc}/u.test(symbol)||new TextEncoder().encode(symbol).length>256){
          input.setCustomValidity(t("Enter a symbol of up to 256 bytes that does not start with a hyphen."));
          input.reportValidity();
          return;
        }
        run("query");
      };
    }
    if(can("sync")) button(footer,"Refresh now",()=>run("sync")).className="cg-primary";
    if(can("init")) button(footer,"Create index",()=>confirmPlan("init","Create index",plan));
  }
  async function run(op){
    const ticket=++serial, workspace_id=select.value;
    select.disabled=true;
    const focused=document.activeElement?.textContent;
    footer.replaceChildren();
    lockBody();
    feedback.textContent=t(({sync:"Refreshing index…",install:"Installing and verifying…",installEnable:"Installing and verifying…",
      init:"Creating index…",enable:"Preparing index…",query:"Testing search…"})[op]||"Checking status…");
    if(op==="installEnable") feedback.textContent+=" "+t("Closing before installation finishes skips activation.");
    if(["install","installEnable","enable","init","query","sync"].includes(op))startTimer();
    try {
      let data=await invoke({workspace_id,op,expectedRoot:op==="status"?undefined:root,symbol:op==="query"?symbol:undefined});
      if(ticket!==serial)return;
      if(op==="installEnable" && data.next==="enable"){
        if(!dialog.open)return;
        feedback.textContent=t(data.indexed?"Preparing index…":"Creating index…");
        data=await invoke({workspace_id,op:data.next,expectedRoot:data.root});
        if(ticket!==serial)return;
      }
      if(data.disabled || data.removed) data=await invoke({workspace_id,op:"status"});
      if(ticket!==serial)return;
      render(data);
      feedback.textContent=op==="sync"?t("Sync finished. Status rechecked."):"";
      if(op==="query"){
        const hit=data.preview;
        feedback.textContent="“"+symbol+"” · "+(data.results.length?
          t("{count} matches shown").replace("{count}",data.results.length)+(hit?"\n"+hit.name+" · "+hit.path+":"+hit.line:""):
          t("No matches. Try a symbol defined in this workspace."));
        body.querySelector("input")?.focus();
        return;
      }
      [...dialog.querySelectorAll("button")].find(b=>b.textContent===focused)?.focus();
    } catch(error){
      if(ticket!==serial)return;
      feedback.textContent=String(error);
      button(footer,"Recheck status",()=>run("status"));
      if(op==="status")button(footer,"Turn off",()=>run("disable"));
    } finally {
      if(ticket===serial){
        stopTimer();
        select.disabled=false;
        if(feedback.textContent)feedback.scrollIntoView({block:"nearest"});
      }
    }
  }
  select.onchange=()=>{
    root=undefined;
    path.textContent=select.selectedOptions[0]?.title||"";
    symbol="main";
    body.replaceChildren();
    run("status");
  };
  dialog.querySelector("header button").onclick=()=>dialog.close();
  dialog.onclose=()=>{serial++;stopTimer();};
  async function open(id){
    const ticket=++serial;
    stopTimer();path.textContent="";
    select.disabled=false;select.replaceChildren(); body.replaceChildren();footer.replaceChildren();
    feedback.textContent=t("Checking status…");
    dialog.showModal();
    try {
      const {items}=await invoke({op:"targets"});
      if(ticket!==serial)return;
      const placeholder=new Option(t("Select a connected workspace."),"");
      placeholder.disabled=true;
      select.add(placeholder);
      for(const w of items){
        const remote=w.id.startsWith("remote:");
        const parts=w.path.split(/[\\/]/).filter(Boolean);
        const tail=parts.slice(-2).join("/");
        const local=[t("Local"),tail,parts.at(-1)!==w.name?w.name:""].filter(Boolean).join(" · ");
        const option=new Option(remote?w.name:local,w.id);
        option.title=remote?w.name:w.path;
        option.dataset.i18nIgnore="";
        select.add(option);
      }
      if(id===undefined){select.value="";feedback.textContent="";return;}
      select.value=id;
      if(!select.value)throw Error(t("Select a connected workspace."));
      select.onchange();
    } catch(e){if(ticket===serial) feedback.textContent=String(e);}
  }
  const launch=button(document.querySelector(".settings-tools"),"CodeGraph",()=>open());
  launch.className="settings-tab";
  launch.insertAdjacentHTML("afterbegin",paneIcon.code);
  window.wincmuxGraph={open};
})();
