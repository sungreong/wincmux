"use strict";
(() => {
  function createBar(bell, choose, t, countLabel) {
    const specs = ['waiting','error','done'];
    const group = document.createElement('div');
    group.className = 'nt-bar';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', t('Notifications'));

    const buttons = new Map();
    for (const key of specs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `nt-btn nt-${key}`;
      btn.hidden = true;
      btn.dataset.noticeType=key;
      btn.addEventListener('click', () => choose(key));
      group.appendChild(btn);
      buttons.set(key, btn);
    }
    bell.after(group);
    const toolbar=bell.closest(".toolbar,.top");
    function fit(){
      if(!toolbar || group.hidden)return;
      group.classList.remove("nt-empty");
      for(const btn of buttons.values())btn.classList.remove("nt-overflow");
      for(const btn of [...buttons.values()].reverse()){
        if(toolbar.scrollWidth<=toolbar.clientWidth+1)break;
        if(!btn.hidden)btn.classList.add("nt-overflow");
      }
      group.classList.toggle("nt-empty",![...buttons.values()].some(btn=>!btn.hidden&&!btn.classList.contains("nt-overflow")));
    }
    if(toolbar)new ResizeObserver(fit).observe(toolbar);

    return function update(model = {}) {
      let any = false;
      for (const [key, btn] of buttons) {
        const list = Array.isArray(model[key]) ? model[key] : [];
        btn.hidden = list.length === 0;
        if (!list.length) continue;
        any = true;
        const counts = new Map();
        for (const ev of list) {
          const name = ev?.workspace_name || t('Terminals');
          counts.set(name, (counts.get(name) || 0) + 1);
        }
        const text = countLabel(key,list.length);
        btn.textContent = text;
        btn.title = `${text}\n` + [...counts].map(([k, n]) => `${k}: ${n}`).join('\n');
      }
      group.hidden = !any;
      group.setAttribute("aria-label",t("Notifications"));
      fit();
    };
  }

  window.wincmuxNoticeHighlight = node => {
    if (!node) return;
    node.scrollIntoView({block:"nearest"});
    window.wincmuxInput?.activate();
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      node.animate([{outline:"2px solid var(--accent)",outlineOffset:"-3px"},
        {outline:"2px solid transparent",outlineOffset:"-3px"}],{duration:1400});
    }
  };
  window.wincmuxNoticeSummary = ({bell,list,show,open,resolve,live,localRows}) => {
    const t = key=>window.wincmuxI18n.t(key);
    const labels={all:"Unread",waiting:"Input needed",error:"Task errors",done:"Completed",other:"Other notices"};
    const countLabel=(key,n)=>t(labels[key])+" "+t(key==="waiting"?"{count} terminals":"{count} notices").replace("{count}",n);
    const nav=document.createElement("div"), results=document.createElement("div");
    nav.className="notice-types";
    nav.setAttribute("role","group");
    results.className="notice-matches";
    results.hidden=true;
    list.before(nav,results);
    let rows=[],model,selected="all",active=true,busy=false,last="",frame;
    let targets=new Map();
    const target=row=>targets.get(row.resumed_session_id)||targets.get(row.session_id);
    const usable=row=>{
      const info=target(row);
      if(info && (info.noticeWorkspace||info.workspaceId)!==row.workspace_id)return false;
      return !!info || live(row);
    };
    const controls=new Map();
    const bar=createBar(bell,choose,t,countLabel);
    for(const key of Object.keys(labels)){
      const button=document.createElement("button");
      button.type="button";
      button.dataset.noticeType=key;
      button.className="nt-"+key;
      button.onclick=()=>choose(key);
      nav.append(button);
      controls.set(key,button);
    }
    async function jump(row){
      if(busy)return;
      busy=true;
      try {
        await open(row);
      }
      catch(error){window.wincmuxToast.show(error,"warning");}
      finally{busy=false;}
    }
    function choose(key){
      update(rows);
      const matches=model[key];
      if(!matches.length && key!=="all")return;
      if(key!=="all" && matches.length===1 && usable(matches[0]))return void jump(matches[0]);
      show();
      document.querySelector("#activityPicker").lastElementChild.click();
      document.getElementById("noticeGrouped").click();
      selected=key;
      paint();
      results.scrollTop=0;
    }
    function describe(row){
      const info=target(row);
      const kind=row.workspace_id?.startsWith("remote:docker:")?"Docker":row.workspace_id?.startsWith("remote:ssh:")?"SSH":t("Local");
      return [kind,row.workspace_name||info?.workspaceName,info?.group,info?.paneLabel||info?.name||(row.session_id ? t("Terminal")+" "+row.session_id.slice(0,6) : "")].filter(Boolean).join(" · ");
    }
    function paint(){
      nav.hidden=!active;
      results.hidden=!active||selected==="all";
      list.hidden=!active||selected!=="all";
      nav.setAttribute("aria-label",t("Unread by type"));
      for(const [key,btn] of controls){
        const entries=model[key];
        btn.hidden=key==="other" && !entries.length;
        btn.disabled=key!=="all" && !entries.length;
        btn.setAttribute("aria-pressed",String(selected===key));
        btn.textContent=countLabel(key,entries.length);
        btn.title=btn.textContent+"\n"+(entries.length===1&&usable(entries[0])?t("Go to terminal")+" · "+describe(entries[0]):t("Open matching notifications"));
      }
      if(results.hidden)return;
      const content=document.createDocumentFragment();
      for(const row of model[selected]){
        const item=document.createElement("button");
        item.type="button";
        item.dataset.noticeId=row.id;
        const task=window.wincmuxActivity.taskNotice(row);
        const caption=task?.title||row.title||t(labels[selected]);
        const detail=task?.question||task?.body||(row.source_kind!=="osc7501"&&row.body)||"";
        for(const [tag,value] of [["small",describe(row)],["strong",caption],["span",detail]]){
          if(!value)continue;
          const node=document.createElement(tag);
          node.dataset.i18nIgnore="";
          node.textContent=value;
          item.append(node);
        }
        const action=document.createElement("small");
        action.textContent=new Date(row.created_at).toLocaleString(window.wincmuxI18n.language)+" · "+t(notificationActionLabel(row,usable(row)))+" →";
        item.append(action);
        item.title=[describe(row),caption,detail,action.textContent].join("\n");
        item.onclick=()=>jump(row);
        content.append(item);
      }
      results.replaceChildren(content);
    }
    function update(next){
      rows=next;
      const sessions=rows.length ? window.wincmuxActivity?.noticeRows?.()||[] : [];
      targets=new Map(sessions.map(item=>[item.id,item]));
      if(rows.length && localRows){
        for(const pane of localRows()){
          if(!pane.running || !pane.version)continue;
          const existing=targets.get(pane.version);
          targets.set(pane.version,{...existing,workspaceId:pane.workspaceId,group:pane.group,paneLabel:t(pane.name)});
        }
      }
      model=window.wincmuxNoticeModel(rows,resolve,row=>{
        const info=target(row);
        return usable(row) && (!info || [undefined,"blocked","unknown"].includes(info.state));
      });
      const snapshot=JSON.stringify([window.wincmuxI18n.language,window.wincmuxErrors.count,rows.map(r=>[r.id,describe(r),usable(r)]),model.waiting.map(r=>r.id)]);
      if(last===snapshot)return;
      last=snapshot;
      if(!model[selected].length)selected="all";
      bell.dataset.noticeSummary=[...Object.keys(labels).filter(key=>model[key].length).map(key=>countLabel(key,model[key].length)),t("App errors")+" "+window.wincmuxErrors.count].join("\n");
      bell.title=t("Notifications")+" (Ctrl+Shift+N)\n"+bell.dataset.noticeSummary;
      bar(model);
      paint();
    }
    list.addEventListener("notice-view",e=>{
      active=e.detail==="noticeGrouped";
      selected="all";
      if(model)paint();
    });
    function schedule(){
      if(frame)return;
      frame=requestAnimationFrame(()=>{frame=0;update(rows);});
    }
    bell.addEventListener("click",()=>{
      if(bell.getAttribute("aria-expanded")!=="true" && !window.wincmuxErrors.count){
        document.querySelector("#activityPicker").lastElementChild.click();
        document.getElementById("noticeGrouped").click();
      }
    },true);
    window.wincmuxErrors.subscribe(schedule);
    window.addEventListener("wincmux:notice-targets",schedule);
    window.addEventListener("wincmux:languagechange",()=>update(rows));
    update([]);
    return update;
  };
})();
