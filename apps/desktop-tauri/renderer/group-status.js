(() => {
  "use strict";
  const key = "wincmux.groupStatus.v1";
  const modes = {summary:"Summary and details", tools:"Tools and counts", dots:"Pane dots", count:"Numbers only", off:"Off"};
  const t = text => window.wincmuxI18n.t(text);
  const node = (tag, cls, text="") => Object.assign(document.createElement(tag), {className:cls,textContent:text});
  const providers = id => window.wincmuxActivity.providerName(id);
  const known = id => id && providers(id) ? id : null;
  function classify(row) {
    const a = row.activity;
    const active = row.running && !row.disconnected && !row.stopped;
    const attached = a?.agent_process_attached;
    const tool = row.shellReady ? null : known(attached && a.agent_process_provider)
      || known(a?.hook?.active && a.hook.provider)
      || known(row.launch) || known(attached && a.work_provider) || known(row.fallback);
    const kind = row.stopped ? "stopped" : row.disconnected ? "disconnected"
      : row.ended ? "ended" : !active ? (row.version ? "unknown" : "empty")
      : row.shellReady ? "shell" : a && a.source !== "none" && a.state ? a.state : tool ? "unknown" : "running";
    const labels = {running:"Running",stopped:"Container is no longer running", disconnected:"Terminal disconnected",
      ended:"Ended", empty:"Empty", shell:"Agent exited · Shell", unknown:"Status unavailable"};
    let label = labels[kind] ? t(labels[kind]) : window.wincmuxActivity.stateLabel({...a,state:kind});
    if (kind==="unknown" && active) label=t("Running")+" · "+label;
    if (kind==="ended" && Number.isInteger(row.exit)) label+=" ("+row.exit+")";
    return {...row,active,kind,label,provider:tool,tool:providers(tool) || t("Shell")};
  }
  function tallyByTool(rows) {
    const tally = new Map();
    for (const r of rows) if (r.active) tally.set(r.tool,(tally.get(r.tool)||0)+1);
    return [...tally];
  }
  function counts(rows) {
    return tallyByTool(rows).map(([name,n])=>name+" "+n).join(" · ");
  }
  const pop = node("section","gs-pop");
  pop.popover="auto";
  pop.setAttribute("data-i18n-ignore","");
  pop.setAttribute("role","dialog");
  const top=node("div","gs-head"), title=node("strong","gs-title"), close=node("button","gs-close","×");
  const tools=node("div","gs-tools"), list=node("div","gs-list"), manage=node("button","gs-manage");
  close.innerHTML = paneIcon.close;
  top.append(title,close);
  pop.append(top,tools,list,manage);
  document.body.append(pop);
  let current=null, signature="", mode, select;
  const visible=()=>pop.matches(":popover-open");
  function hide() { if (visible()) pop.hidePopover(); }
  function dismiss() {
    const target=current?.tab;
    hide();
    target?.focus({preventScroll:true});
  }
  close.onclick=dismiss;
  pop.onkeydown=e=>{
    if (e.key==="Escape") {e.preventDefault();dismiss();}
    if (["ArrowDown","ArrowUp"].includes(e.key)) {
      e.preventDefault();
      const items=Array.from(list.children);
      const index=items.indexOf(document.activeElement);
      items[(index+(e.key==="ArrowDown"?1:-1)+items.length)%items.length]?.focus();
    }
  };
  manage.onclick=()=>{hide();current?.manage();};
  pop.addEventListener("toggle",()=>{if (!visible()) current=null;});
  function position() {
    const box=current.badge.getBoundingClientRect();
    const x=Math.max(6,Math.min(innerWidth-pop.offsetWidth-6,box.left));
    const y=box.bottom+5+pop.offsetHeight<innerHeight ? box.bottom+5 : Math.max(5,box.top-5-pop.offsetHeight);
    pop.style.left=x+"px";
    pop.style.top=y+"px";
  }
  window.addEventListener("resize",hide);
  function updatePopup(binding,rows) {
    const next=JSON.stringify([t("Close"),binding.name(),rows.map(r=>[r.id,r.version,r.name,r.tool,r.label,r.hidden,r.selected,r.active])]);
    if (signature===next) return;
    signature=next;
    const previous=document.activeElement?.dataset.gsId;
    title.textContent=t(binding.name());
    pop.setAttribute("aria-label",title.textContent);
    close.setAttribute("aria-label",t("Close"));
    tools.textContent=counts(rows) || t("No running terminals");
    manage.textContent=t("Manage group terminals");
    list.replaceChildren();
    for (const row of rows) {
      const button=node("button","gs-item");
      button.dataset.gsId=row.id;
      button.dataset.kind=row.kind;
      if (row.selected) button.setAttribute("aria-current","true");
      const label=node("span","gs-name",t(row.name));
      label.title=row.name;
      const detail=[row.active && !row.shellReady && !row.name.startsWith(row.tool+" ") && row.tool,
        row.label,row.hidden && t("Hidden")].filter(Boolean).join(" · ");
      label.append(node("small","",detail));
      button.append(node("i","gs-dot"),label);
      if (row.selected) button.append(node("span","gs-here",t("Selected pane")));
      button.onclick=()=>{
        const live=binding.rows().find(r=>r.id===row.id && r.version===row.version);
        hide();
        if (live) binding.jump(live);
      };
      list.append(button);
      if (previous===row.id) button.focus({preventScroll:true});
    }
    if (visible()) position();
  }
  function show(binding) {
    if (visible() && current===binding) return dismiss();
    hide();
    current=binding;
    signature="";
    updatePopup(binding,binding.rows().map(classify));
    pop.showPopover();
    position();
    (list.querySelector("[aria-current]") || list.firstChild || manage).focus({preventScroll:true});
    binding.probe?.();
  }
  const bindings=new WeakMap();
  function render(badge) {
    const b=bindings.get(badge);
    if (!b) return;
    const rows=b.rows().map(classify);
    if (visible() && current?.key===b.key) {
      if (current!==b) signature="";
      current=b;
      updatePopup(b,rows);
    }
    const ratio=rows.filter(r=>r.active).length+"/"+rows.length;
    const description=[t(b.name()),ratio,counts(rows),...rows.map(r=>
      (r.selected?"✓ ":"")+t(r.name)+" · "+(r.active && !r.name.startsWith(r.tool+" ") ? r.tool+" · " : "")+r.label+(r.hidden?" · "+t("Hidden"):""))].filter(Boolean).join("\n");
    const fingerprint=JSON.stringify([mode,description,rows.map(r=>r.kind)]);
    if (b.last===fingerprint) return;
    b.last=fingerprint;
    badge.title=description;
    badge.dataset.ratio=ratio;
    badge.setAttribute("aria-label",description);
    badge.dataset.mode=mode;
    badge.replaceChildren();
    if (mode==="off") return;
    if (mode==="dots" && rows.length) {
      for (const row of rows.slice(0,5)) {
        const dot=node("i","gs-dot");
        dot.dataset.kind=row.kind;
        dot.title=row.name+" · "+row.tool+" · "+row.label;
        if (row.selected) dot.setAttribute("aria-current","true");
        badge.append(dot);
      }
      if (rows.length>5) badge.append("+"+(rows.length-5));
    } else if (mode==="tools" && counts(rows)) {
      const tally=tallyByTool(rows);
      for (const [name,n] of tally.slice(0,2)) {
        const item=node("span","gs-counts");
        item.title=name+" "+n;
        const id=rows.find(r=>r.active && r.tool===name).provider;
        const icon=id==="cursor-agent" ? "cursorAgent" : id;
        if (icon && Object.hasOwn(paneIcon,icon)) item.innerHTML=paneIcon[icon];
        else item.textContent=icon ? name[0] : "$";
        item.append(String(n));
        badge.append(item);
      }
      if (tally.length>2) badge.append("+"+(tally.length-2));
    } else {
      if (mode==="summary") {
        const icons={disconnected:"?",stopped:"!",error:"×",blocked:"!",working:"◷",done:"✓"};
        const state=Object.keys(icons).find(kind=>rows.some(r=>r.kind===kind || (kind==="error" && r.ended && r.exit)));
        if (state) {
          const mark=node("span","activity-badge",icons[state]);
          mark.dataset.state=state;
          badge.append(mark);
        }
      }
      badge.append(ratio);
    }
  }
  function bind(b) {
    const {badge,tab}=b;
    bindings.set(badge,b);
    badge.className="gs-badge";
    badge.setAttribute("data-i18n-ignore","");
    badge.setAttribute("role","img");
    tab.setAttribute("aria-keyshortcuts","Alt+ArrowDown");
    tab.addEventListener("keydown",e=>{
      if (e.altKey && e.key==="ArrowDown") {e.preventDefault();e.stopPropagation();show(b);}
    });
    let closing=false;
    badge.onpointerdown=()=>{closing=visible() && current===b;};
    badge.onclick=e=>{
      e.stopPropagation();
      if (closing && e.detail) hide();
      else show(b);
      closing=false;
    };
    badge.ondblclick=e=>e.stopPropagation();
    render(badge);
  }
  function refresh() {
    for (const badge of document.querySelectorAll(".gs-badge")) render(badge);
    if (current && !current.badge.isConnected) hide();
  }
  function load() {
    const stored=localStorage.getItem(key);
    mode=Object.hasOwn(modes,stored) ? stored : "summary";
    if (select) select.value=mode;
    refresh();
  }
  load();
  window.addEventListener("storage",e=>{if (!e.key || e.key===key) load();});
  window.addEventListener("wincmux:languagechange",refresh);
  window.addEventListener("wincmux:input-history-context",refresh);
  window.wincmuxSettings.register({id:"groups",label:"Groups and panes",icon:"group",build(page){
    const label=node("label","gs-setting","Group status");
    select=node("select","gs-mode");
    for (const [value,name] of Object.entries(modes)) select.add(new Option(name,value));
    select.value=mode;
    select.onchange=()=>{localStorage.setItem(key,select.value);load();};
    label.append(select);
    page.append(label,node("p","gs-help","The count shows running panes out of all panes, including hidden ones."),
      node("p","gs-help","Click the badge or press Alt+Down on a group to view tools and select a pane."));
  }});
  window.wincmuxGroupStatus={bind,render,refresh,classify,needsTools:()=>mode==="tools" || visible()};
})();
