"use strict";
(async()=>{
  const win=window.__TAURI__.webviewWindow.getCurrentWebviewWindow();
  const call=(op,data={})=>window.__TAURI__.core.invoke("workspace_focus",{op,data});
  const inventory=document.getElementById("inventory");
  void window.wincmuxCaption.bind(call)({role:"board"});
  const t=label=>window.wincmuxI18n.t(label);
  const states={working:"Working",blocked:"Needs input",done:"Completed",error:"Error",idle:"Idle",ended:"Session ended"};
  const $=id=>document.getElementById(id);
  const selected=new Set();
  const preset="wincmux.focus.batch.v1";
  const names={"main":"Local","ssh-workspace":"SSH","docker-workspace":"Docker"};
  const describe=w=>"#"+w.serial+" · "+t(names[w.host])+" · "+w.title+" · "+w.group;
  const ids=w=>w.tasks.map(p=>p.id);
  const mode=()=>document.querySelector("input[name=mode]:checked").value;
  let catalog, review=[], confirmed=false, busy=false;
  function controls(){
    $("batch").disabled=!selected.size||busy;
    $("batch").textContent=t("Close selected")+" ("+selected.size+")";
    $("all").checked=!!selected.size&&selected.size===catalog.windows.length;
    $("all").indeterminate=!!selected.size&&!$("all").checked;
    $("all").disabled=!catalog.windows.length||busy;
    $("last").hidden=!localStorage.getItem(preset);
    $("last").disabled=busy;
  }
  function updateMode(){
    const end=mode()==="terminate";
    $("destination").hidden=mode()!=="move";
    $("warning").hidden=!end;
    $("choices").hidden=confirmed;
    $("apply").classList.toggle("danger",end);
    $("apply").textContent=t(confirmed?"End these terminals":end?"Review termination":mode()==="move"?"Move to window":"Close selected")+" ("+(confirmed?review.reduce((sum,w)=>sum+w.count,0):review.length)+")";
  }
  function start(save=false){
    if(busy)return;
    review=catalog.windows.filter(w=>selected.has(w.label));
    if(!review.length)return;
    const panes=review.flatMap(w=>w.tasks);
    $("totals").textContent=t("Selected windows")+" "+review.length+" · "+t("Terminals")+" "+panes.length+" · "+t("Working")+" "+panes.filter(p=>p.status==="working").length;
    $("remoteNote").hidden=review.every(w=>w.host==="main");
    $("targets").replaceChildren(...review.map(w=>{
      const row=document.createElement("div");
      row.textContent=[describe(w),w.tasks.map(p=>p.name).join(", ")].filter(Boolean).join(" — ");
      return row;
    }));
    const dest=catalog.windows.filter(w=>!w.independent&&!selected.has(w.label)&&review.every(other=>!other.independent&&other.key===w.key&&other.host===w.host));
    const remoteChild=review.some(w=>w.independent&&w.host!=="main");
    if(remoteChild && review.some(w=>!w.independent || w.host==="main")){
      $("notice").textContent=t("Remote workspace windows require terminal shutdown. Review them separately.");
      return;
    }
    for(const input of document.querySelectorAll('input[name="mode"]'))input.disabled=remoteChild&&input.value!=="terminate";
    $("save").disabled=review.some(w=>w.independent);
    $("destination").replaceChildren(...dest.map(w=>new Option(describe(w),w.label)));
    $("moveRow").hidden=!dest.length;
    $("save").checked=save&&!$("save").disabled;
    $("apply").hidden=false;
    document.querySelector(remoteChild?'input[value="terminate"]':'input[value="return"]').checked=true;
    $("problem").textContent=$("notice").textContent="";
    confirmed=false;
    updateMode();
    $("review").showModal();
    $("cancel").focus();
  }
  function lock(value){
    busy=value;
    $("apply").disabled=$("cancel").disabled=$("choices").disabled=value;
    controls();
  }
  $("all").onchange=()=>{
    selected.clear();
    if($("all").checked)for(const w of catalog.windows)selected.add(w.label);
    render(catalog);
  };
  $("batch").onclick=()=>start();
  $("choices").onchange=updateMode;
  $("cancel").onclick=()=>$("review").close();
  $("review").oncancel=e=>{if(busy)e.preventDefault();};
  $("last").onclick=async()=>{
    lock(true);
    try{
      const errors=[];
      for(const label of JSON.parse(localStorage.getItem(preset))){
        try{
          if(await call("layout",{label,action:"restoreLayout"}))errors.push(names[label]+" · "+t("Some saved terminals are unavailable. No commands were restarted."));
        }catch(e){errors.push(names[label]+" · "+t(String(e)));}
      }
      $("notice").textContent=errors.join(" / ")||t("Check the restored windows in each environment.");
    }catch(e){$("notice").textContent=t(String(e));}
    finally{lock(false);}
  };
  $("apply").onclick=async()=>{
    if(busy)return;
    const action=mode();
    if(action==="terminate"&&!confirmed){
      confirmed=true;updateMode();$("cancel").focus();return;
    }
    lock(true);
    const failures=[];
    try{
      const fresh=await call("list");
      if(review.some(w=>{
        const current=fresh.windows.find(c=>c.label===w.label);
        return !current||current.generation!==w.generation||JSON.stringify(ids(current))!==JSON.stringify(ids(w));
      }))throw Error("Window busy or changed. Review the selection.");
      if($("save").checked){
        const hosts=[...new Set(fresh.windows.map(w=>w.host))];
        for(const label of hosts)await call("layout",{label,action:"saveLayout"});
        localStorage.setItem(preset,JSON.stringify(hosts));
      }
      const destination=$("destination").value;
      for(const w of review){
        try{
          await call("batch",{label:w.label,ids:ids(w),generation:w.generation,action,destination});
          selected.delete(w.label);
        }catch(e){failures.push("#"+w.serial+" "+t(String(e)));}
      }
      $("review").close();
      render(await call("list"));
      $("notice").textContent=[t("Windows closed")+" "+(review.length-failures.length)+" / "+review.length,...failures].join(" · ");
    }catch(e){
      $("problem").textContent=t(String(e.message||e));
      $("apply").hidden=true;
    }finally{lock(false);}
  };
  $("review").onclose=()=>{$("apply").hidden=false;};
  async function intent(){
    const request=await call("intent");
    if(!request||busy||$("review").open)return;
    if(request.restore){await $("last").onclick();return;}
    selected.clear();
    for(const label of request.labels)selected.add(label);
    render(await call("list"));
    start(request.save);
  }
  function render(data){
    if(!data||data.revision<catalog?.revision)return;
    catalog=data;
    for(const id of selected)if(!data.windows.some(w=>w.label===id))selected.delete(id);
    controls();
    const focused=document.activeElement?.dataset?.pick;
    const nodes=[];
    const total=data.windows.length;
    document.getElementById("total").textContent=String(total);
    document.getElementById("arrange").disabled=total<2;
    for(const item of data.windows){
      const group=document.createElement("section");
      const heading=document.createElement("button");
      heading.textContent="#"+item.serial+"   "+item.title+"   ↗";
      heading.title=heading.textContent;
      heading.onclick=()=>call("show",{label:item.label});
      const pick=document.createElement("div");
      pick.className="pick";
      const check=document.createElement("input");
      check.type="checkbox";check.dataset.pick=item.label;
      check.setAttribute("aria-label",describe(item));
      check.checked=selected.has(item.label);
      check.onchange=()=>{if(check.checked)selected.add(item.label);else selected.delete(item.label);controls();};
      heading.textContent=heading.title=describe(item)+" ↗";
      pick.append(check,heading);
      group.append(pick);
      for(const pane of item.tasks){
        const row=document.createElement("button");
        row.dataset.state=pane.status;
        const name=document.createElement("span");
        name.textContent=pane.name;
        name.title=pane.name;
        const badge=document.createElement("small");
        badge.textContent=t(states[pane.status]||"Terminal");
        row.append(name,badge);
        row.onclick=()=>call("show",{label:item.label,id:pane.id});
        group.append(row);
      }
      nodes.push(group);
    }
    inventory.replaceChildren(...nodes);
    if(focused)inventory.querySelector('[data-pick="'+focused+'"]')?.focus({preventScroll:true});
    if(!total)inventory.textContent=t("No windows are open.");
  }
  document.getElementById("arrange").onclick=()=>call("arrange");
  await win.listen("workspace-"+win.label,({payload})=>payload.type==="intent"?intent():render(payload));
  render(await call("list"));
  await intent();
  window.addEventListener("wincmux:languagechange",()=>render(catalog));
})();
