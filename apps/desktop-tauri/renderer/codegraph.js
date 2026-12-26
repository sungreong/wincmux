(() => {
  "use strict";
  const t=key=>window.wincmuxI18n.t(key);
  const invoke=params=>window.__TAURI__.core.invoke("codegraph_action",{params});
  const dialog=document.createElement("dialog");
  dialog.id="codegraphDialog";
  dialog.setAttribute("aria-labelledby","cg-title");
  dialog.innerHTML=`<header><strong id="cg-title">CodeGraph</strong>
    <button type="button" class="cg-back">Back to workspaces</button>
    <button class="cg-icon" type="button" title="Close" aria-label="Close">${paneIcon.close}</button></header>
    <div class="cg-layout">
      <section class="cg-browser" aria-labelledby="cg-list-heading">
        <div class="cg-heading"><strong id="cg-list-heading">Workspace list</strong><span class="cg-total"></span></div>
        <div class="cg-filter"><label>${paneIcon.search}<input type="search" placeholder="Search by name or path" aria-label="Search by name or path"></label>
          <select aria-label="Environment"></select></div>
        <table aria-labelledby="cg-list-heading"><thead><tr><th scope="col">Workspace</th><th scope="col">Search index</th></tr></thead><tbody></tbody></table>
        <p class="cg-none" hidden>No matching workspaces</p>
        <nav class="cg-pages" aria-label="Workspace list"></nav>
      </section>
      <section class="cg-detail" aria-label="Workspace details">
        <div class="cg-target" hidden><strong data-i18n-ignore></strong><span class="cg-env"></span>
          <small id="cg-path" data-i18n-ignore></small></div>
        <small class="cg-outside" hidden>Selected workspace is outside this page.</small>
        <div class="cg-body"></div>
        <div class="cg-feedback" role="status" aria-live="polite" data-i18n-ignore></div>
        <div class="cg-clock" role="timer" hidden></div><footer></footer>
      </section>
    </div>`;
  document.body.append(dialog);
  const find=selector=>dialog.querySelector(selector);
  const body=find(".cg-body"), feedback=find(".cg-feedback"), footer=find("footer");
  const browser=find(".cg-browser"), filter=find(".cg-filter input"), environment=find("select");
  const target=find(".cg-target"), back=find(".cg-back");
  const labels={missing:"No index",unverified:"Index not verified",unknown:"Changes unknown",
    pending:"Refresh needed",ready:"No changes detected"};
  const states=new Map();
  const pageSize=7;
  let items=[], selected, page=0, busy=false;
  const node=(parent,tag,text)=>{
    const el=document.createElement(tag);
    el.textContent=text;
    parent.append(el);
    return el;
  };
  const button=(parent,label,action)=>{
    const b=node(parent,"button",t(label));
    b.type=action?"button":"submit";
    b.dataset.command=label;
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
  function setBusy(value) {
    busy=value;
    dialog.setAttribute("aria-busy",String(value));
    browser.inert=value;
    back.disabled=value;
  }
  function paginate(nav,total,size,current,change) {
    const pages=Math.max(1,Math.ceil(total/size));
    const index=Math.min(current,pages-1);
    nav.replaceChildren();
    nav.hidden=pages===1;
    if(!nav.hidden){
      const step=(delta,label,icon)=>{
        const b=button(nav,label,()=>{
          change(index+delta);
          const buttons=nav.querySelectorAll("button");
          const next=buttons[delta>0?1:0];
          (next?.disabled?buttons[delta>0?0:1]:next)?.focus();
        });
        b.title=t(label);
        b.setAttribute("aria-label",b.title);
        b.className="cg-icon";
        b.innerHTML=icon;
        b.disabled=index+delta<0 || index+delta>=pages;
      };
      step(-1,"Previous page",paneIcon.pagePrevious);
      const count=node(nav,"span",(index+1)+" / "+pages);
      count.setAttribute("aria-live","polite");
      step(1,"Next page",paneIcon.pageNext);
    }
    return index;
  }
  const kind=w=>w.id.startsWith("remote:docker:")?"Docker":w.id.startsWith("remote:")?"SSH":"Local";
  function draw(){
    const q=filter.value.trim().toLowerCase();
    const matches=items.filter(w=>(!environment.value||kind(w)===environment.value)
      && (w.name+" "+w.path).toLowerCase().includes(q));
    find(".cg-total").textContent=matches.length===items.length?String(items.length):matches.length+" / "+items.length;
    const tbody=find("tbody");
    tbody.replaceChildren();
    find(".cg-none").hidden=!!matches.length;
    const size=pageSize;
    page=paginate(find(".cg-pages"),matches.length,size,page,next=>{page=next;draw();});
    const rows=matches.slice(page*size,(page+1)*size);
    find(".cg-outside").hidden=!selected||rows.includes(selected);
    for(const w of rows){
      const tr=node(tbody,"tr","");
      const name=node(tr,"td","");
      const pick=button(name,"",()=>choose(w));
      pick.dataset.id=w.id;
      pick.className="cg-pick";
      pick.setAttribute("aria-pressed",String(selected?.id===w.id));
      const subtitle=[t(kind(w)),w.path].join(" · ");
      pick.title=w.name+" · "+subtitle;
      node(pick,"strong",w.name).dataset.i18nIgnore="";
      node(pick,"small",subtitle).dataset.i18nIgnore="";
      const state=states.get(w.id);
      const status=node(tr,"td","");
      const badge=node(status,"span",t(state?(state.enabled?labels[state.indexState]||"Index not verified":"Off"):"Not checked"));
      badge.className="cg-badge"+(state?.enabled?" cg-"+state.indexState:"");
      tr.onclick=e=>{if(!pick.contains(e.target))pick.click();};
    }
  }
  function showUsers(users){
    const details=node(body,"details","");
    details.className="cg-users";
    node(details,"summary",t("Enabled workspaces")+" ("+users.length+")");
    const search=node(details,"input","");
    search.type="search";
    search.placeholder=t("Filter by path");
    search.setAttribute("aria-label",search.placeholder);
    search.hidden=users.length<=5;
    const list=node(details,"ol","");
    const nav=node(details,"nav","");
    nav.className="cg-pages";
    nav.setAttribute("aria-label",t("Enabled workspaces"));
    function show(current){
      const q=search.value.trim().toLowerCase();
      const roots=users.filter(root=>root.toLowerCase().includes(q));
      const start=paginate(nav,roots.length,5,current,show)*5;
      list.start=start+1;
      list.replaceChildren();
      for(const root of roots.slice(start,start+5))node(list,"li",root).dataset.i18nIgnore="";
      if(!roots.length)node(list,"li",t("No matching workspaces"));
    }
    search.oninput=()=>show(0);
    show(0);
  }
  function render(data) {
    root=data.root;
    path.textContent=root||selected.path;
    states.set(selected.id,{enabled:data.enabled,indexState:data.indexState});
    draw();
    body.replaceChildren(); footer.replaceChildren();
    const s=data.stats, changes=s?.pendingChanges;
    const can=op=>data.actions.includes(op);
    function confirmPlan(op,label,message){
      lockBody();
      footer.replaceChildren();
      feedback.textContent=[t(kind(selected)),selected.name,selected.path].join(" · ")+"\n"+message;
      button(footer,"Cancel",()=>{feedback.textContent="";render(data);body.querySelector("button")?.focus();}).focus();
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
    const status=row("Search index",t(labels[data.indexState]||"Index not verified"));
    status.className="cg-"+data.indexState;
    if(s){
      const metrics=node(body,"div","");
      metrics.className="cg-metrics";
      for(const [label,value] of [["Files",s.fileCount],["Nodes",s.nodeCount],["Edges",s.edgeCount],["Index size",(s.dbSizeBytes/1048576).toFixed(1)+" MiB"]]){
        const item=node(metrics,"div","");
        node(item,"span",t(label));
        node(item,"strong",(value??"—").toLocaleString());
      }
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
    if(data.users?.length)showUsers(data.users);
    const installation=node(body,"details","");
    installation.open=!data.version||!!data.problem;
    node(installation,"summary",t("Installation")+" · "+(data.version||t(data.problem?"Unavailable":"Not installed")));
    node(installation,"small",t("Execution environment")+" · "+data.platform+" · "+data.runtime);
    if(data.version)node(installation,"small",data.managed?"WinCMux":t("External installation"));
    if(data.file)node(installation,"small",data.file).dataset.i18nIgnore="";
    if(data.problem)node(installation,"small",data.problem);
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
    const ticket=++serial, workspace_id=selected.id;
    setBusy(true);
    const focused=document.activeElement?.dataset.command;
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
        find("#cg-symbol")?.focus();
        return;
      }
      if(focused){
        const replacement={"Turn off":"Turn on","Turn on":"Turn off"}[focused];
        const controls=[...dialog.querySelectorAll(".cg-body button, footer button")];
        const next=controls.find(b=>b.dataset.command===(replacement||focused));
        (next||footer.querySelector("button"))?.focus({preventScroll:true});
      }
    } catch(error){
      if(ticket!==serial)return;
      feedback.textContent=String(error);
      button(footer,"Recheck status",()=>run("status"));
      states.delete(workspace_id);
      draw();
    } finally {
      if(ticket===serial){
        stopTimer();
        setBusy(false);
        if(feedback.textContent)feedback.scrollIntoView({block:"nearest"});
      }
    }
  }
  function choose(w){
    if(busy)return;
    selected=w;
    root=undefined;
    symbol="main";
    dialog.classList.add("cg-selected");
    target.hidden=false;
    target.querySelector("strong").textContent=w.name;
    target.querySelector(".cg-env").textContent=t(kind(w));
    path.textContent=w.path;
    body.replaceChildren();
    draw();
    find(".cg-detail").scrollTop=0;
    run("status").then(()=>{
      if(!dialog.open||selected!==w||!dialog.classList.contains("cg-selected"))return;
      if(document.activeElement===document.body || document.activeElement===dialog){
        (back.offsetWidth?back:find('.cg-pick[aria-pressed="true"]')||footer.querySelector("button"))?.focus({preventScroll:true});
      }
    });
  }
  filter.oninput=environment.onchange=()=>{page=0;draw();};
  back.onclick=()=>{
    dialog.classList.remove("cg-selected");
    (find('.cg-pick[aria-pressed="true"]')||filter).focus();
  };
  find("header .cg-icon").onclick=()=>dialog.close();
  dialog.onclose=()=>{if(!dialog.open){serial++;stopTimer();}};
  async function open(id){
    const ticket=++serial;
    stopTimer();
    setBusy(false);
    selected=undefined;
    states.clear();
    filter.value="";
    page=0;
    target.hidden=browser.hidden=find(".cg-outside").hidden=true;
    dialog.scrollTop=0;
    browser.scrollTop=0;
    dialog.classList.remove("cg-multi","cg-selected");
    body.replaceChildren();footer.replaceChildren();
    feedback.textContent=t("Checking status…");
    dialog.showModal();
    try {
      const result=await invoke({op:"targets"});
      if(ticket!==serial)return;
      items=result.items.map(w=>{
        const suffix=" · "+w.path;
        return w.id.startsWith("remote:") && w.name.endsWith(suffix)
          ? {...w,name:w.name.slice(0,-suffix.length)} : w;
      });
      const multi=items.length>1;
      dialog.classList.toggle("cg-multi",multi);
      browser.hidden=!multi;
      const kinds=[...new Set(items.map(kind))];
      environment.replaceChildren(new Option(t("All environments"),""),
        ...kinds.map(k=>new Option(t(k),k)));
      environment.hidden=kinds.length<2;
      const w=id===undefined && items.length===1?items[0]:items.find(item=>item.id===id);
      if(w){
        page=Math.floor(items.indexOf(w)/pageSize);
        choose(w);
      } else {
        draw();
        feedback.textContent=t(items.length?"Select a connected workspace.":"No connected workspaces.");
        if(multi)filter.focus();
      }
    } catch(e){if(ticket===serial) feedback.textContent=String(e);}
  }
  const launch=button(document.querySelector(".settings-tools"),"CodeGraph",()=>open());
  launch.className="settings-tab";
  launch.insertAdjacentHTML("afterbegin",paneIcon.code);
  window.wincmuxGraph={open};
})();
