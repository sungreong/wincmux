"use strict";

window.wincmuxPaneOverview = (() => {
  const local = document.getElementById("paneSurface");
  const surface = local || document.getElementById("panes");
  const anchor = document.getElementById(local ? "equalizePanesBtn" : "equalizeRemotePanes");
  const t = key => window.wincmuxI18n.t(key);
  const entries = new WeakMap();
  const glyph = {
    compact:"M3 4h18v16H3zM3 10h18M3 15h18M9 4v16",
    cards:"M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    restore:"M9 3v6H3m12-6v6h6M3 15h6v6m12-6h-6v6",
    expand:"M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6",
    close:"M6 6l12 12M6 18 18 6"
  };
  const statusIcon = {blocked:"!",error:"×",working:"◷",done:"✓",idle:"○",unknown:"–"};
  const priority = {blocked:0,error:1,done:2,working:3,idle:4,unknown:5};
  const modes = {cards:"Pane cards",table:"Pane table"};
  const orders = {priority:"Attention first",recent:"Latest response",fast:"Fastest response"};
  const durationHelp = "From request to completion, when both events were recorded";
  let layout = localStorage.getItem("wincmux.paneOverview") === "table" ? "table" : "cards";
  let zoom, returnToBoard, pending, sequence = 0, attentionOnly = false;
  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function icon(key) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 24 24");
    svg.setAttribute("aria-hidden","true");
    svg.classList.add("po-icon");
    svg.innerHTML = '<path d="'+glyph[key]+'"/>';
    return svg;
  }
  function label(button, title) {
    button.title = t(title);
    button.setAttribute("aria-label",t(title));
  }
  function button(cls, action) {
    const el = node("button",cls);
    el.type = "button";
    el.onclick = action;
    return el;
  }
  const trigger = button(local ? "toolbar-btn" : "icon-control", () => zoom ? restore(true) : show());
  trigger.id = "compactPanes";
  anchor.before(trigger);
  const board = node("dialog","pane-overview");
  board.setAttribute("aria-labelledby","paneOverviewTitle");
  board.dataset.i18nIgnore = "";
  document.body.append(board);
  const header = node("header");
  const title = node("h2");
  title.id = "paneOverviewTitle";
  const close = button("po-close",()=>board.close());
  close.append(icon("close"));
  header.append(title,close);
  const filters = node("div","po-filters");
  const viewButtons = Object.keys(modes).map(mode=>{
    const item = button("po-mode",()=>{
      layout = mode;
      localStorage.setItem("wincmux.paneOverview",layout);
      render();
    });
    item.dataset.view = mode;
    return item;
  });
  const attention = button("po-attention",()=>{ attentionOnly = !attentionOnly; render(); });
  const sort = node("select");
  sort.onchange = render;
  filters.append(...viewButtons,attention,sort);
  const content = node("div","po-content");
  const hint = node("small","po-hint");
  board.append(header,filters,content,hint);
  function triggerLabel() {
    trigger.replaceChildren(icon(zoom ? "restore" : "compact"));
    label(trigger,zoom ? "Restore split layout" : "Compact panes");
    if (zoom) trigger.removeAttribute("aria-haspopup");
    else trigger.setAttribute("aria-haspopup","dialog");
  }
  function labels() {
    triggerLabel();
    title.textContent = t("Compact panes");
    label(close,"Close");
    for (const item of viewButtons) {
      const mode = item.dataset.view;
      item.replaceChildren(icon(mode === "cards" ? "cards" : "compact"),t(modes[mode]));
    }
    const order = sort.value || "priority";
    sort.replaceChildren(...Object.entries(orders).map(([id,name])=>new Option(t(name),id)));
    sort.value = order;
    sort.setAttribute("aria-label",t("Sort"));
    refresh();
  }
  function summary(card) {
    const entry = entries.get(card);
    const {agent:a = {},name,provider,ended,automatic,open} = entry.read();
    const agent = a || {};
    const tool = agent.agent_process_provider || agent.work_provider || agent.hook?.provider || provider;
    const activity = window.wincmuxActivity;
    const toolName = activity.providerName(tool);
    const state = ended || !Object.hasOwn(priority,agent.state) ? "unknown" : agent.state;
    const steps = agent.source === "hook" ? agent.hook?.steps || [] : [];
    const start = steps.find(([code])=>code==="request")?.[1];
    const finish = steps.findLast(([code])=>code==="done")?.[1];
    const completed = state === "done" || state === "idle";
    const elapsed = completed && start && finish >= start ? finish-start : Infinity;
    const latest = completed ? finish || agent.completed_at_ms || 0 : 0;
    const changed = Math.max(steps.at(-1)?.[1] || 0,agent.changed_at_ms || 0,latest);
    const text = (completed ? agent.work_reply : agent.work_request) || agent.status_message || agent.work_excerpt || agent.work_request || "";
    const status = ended ? t("Session ended") : activity.stateLabel({state,source:agent.source});
    return {card,id:entry.id,name,open,automatic,tool,toolName,state,elapsed,latest,changed,text,status,ended};
  }
  function duration(ms) {
    if (!Number.isFinite(ms)) return "—";
    const ko = window.wincmuxI18n.language === "ko";
    const sec = ms / 1000;
    const seconds = ko ? "초" : "s";
    if (sec < 60) return (sec < .1 ? "<0.1" : sec.toFixed(1)) + seconds;
    return Math.floor(sec/60) + (ko ? "분 " : "m ") + Math.floor(sec%60) + seconds;
  }
  function clock(row) {
    if (!row.changed) return "—";
    return new Date(row.changed).toLocaleTimeString(window.wincmuxI18n.language,{hour:"2-digit",minute:"2-digit",second:"2-digit"});
  }
  function identity(row) {
    const box = node("span","po-person");
    const key = row.tool?.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
    const logo = node("span","po-logo");
    logo.setAttribute("aria-hidden","true");
    logo.innerHTML = Object.hasOwn(paneIcon,key) ? paneIcon[key] : paneIcon.modeTerminal;
    const name = node("strong","",row.name);
    name.title = row.name;
    box.append(logo,name);
    if (row.toolName) box.append(node("small","",row.toolName));
    return box;
  }
  function badge(row) {
    return node("span","po-status",statusIcon[row.state]+" "+row.status);
  }
  function fields(row, mini) {
    const preview = node("span","po-preview",row.text || "—");
    preview.title = row.text;
    const stamp = node("time","po-clock",clock(row));
    if (row.changed) stamp.title = new Date(row.changed).toLocaleString();
    const elapsed = node("span","po-duration",duration(row.elapsed));
    elapsed.title = t(durationHelp);
    if (mini && row.elapsed === Infinity) elapsed.hidden = true;
    return [identity(row),badge(row),preview,elapsed,stamp];
  }
  function render() {
    if (!board.open) return;
    let rows = [...surface.querySelectorAll(".terminal-pane-frame")].filter(card=>entries.has(card) && card.getClientRects().length).map(summary);
    const urgent = rows.filter(row=>priority[row.state]<2);
    attention.textContent = t("Needs attention")+" "+urgent.length;
    attention.setAttribute("aria-pressed",String(attentionOnly));
    for (const item of viewButtons) item.setAttribute("aria-pressed",String(item.dataset.view === layout));
    if (attentionOnly) rows = urgent;
    rows.sort((a,b)=>{
      if (sort.value === "fast" && a.elapsed !== b.elapsed) return a.elapsed-b.elapsed;
      if (sort.value === "recent" && a.latest !== b.latest) return b.latest-a.latest;
      return priority[a.state]-priority[b.state] || b.changed-a.changed;
    });
    const table = layout === "table";
    const list = node(table ? "table" : "div",table ? "po-table" : "po-cards");
    list.dataset.order = sort.value;
    const body = table ? list.createTBody() : list;
    if (table) {
      const head = list.createTHead().insertRow();
      for (const key of ["Terminal","Task status","Task or last reply","Response time","Last change"]) {
        const cell = node("th","",t(key));
        cell.scope = "col";
        head.append(cell);
      }
    }
    for (const row of rows) {
      const action = button("po-open",()=>expand(row,true));
      action.dataset.paneKey = row.id;
      action.setAttribute("aria-label",t("Expand terminal")+" · "+[row.name,row.toolName,row.status].filter(Boolean).join(" · "));
      const parts = fields(row,!table);
      if (sort.value === "fast" && Number.isFinite(row.elapsed) && row.elapsed === rows[0].elapsed) {
        parts[3].classList.add("po-first");
        parts[3].prepend("↑ ");
      }
      if (sort.value === "recent" && row.latest && row.latest === rows[0].latest) {
        parts[4].classList.add("po-first");
        parts[4].prepend("↑ ");
      }
      if (table) {
        const tr = body.insertRow();
        tr.dataset.status = row.state;
        tr.onclick = event=>{if (!action.contains(event.target)) action.click();};
        action.append(parts.shift());
        for (const part of [action,...parts]) tr.insertCell().append(part);
      } else {
        action.dataset.status = row.state;
        if (!row.text && !row.changed && !Number.isFinite(row.elapsed)) {
          action.dataset.empty = "true";
          action.append(parts[0],parts[1]);
        } else {
          action.append(...parts);
        }
        body.append(action);
      }
    }
    const before = document.activeElement?.dataset.paneKey;
    const offset = content.scrollTop;
    content.replaceChildren(rows.length ? list : node("p","po-empty",t(attentionOnly ? "No tasks need attention" : "No visible terminals")));
    content.scrollTop = offset;
    if (before) (content.querySelector('[data-pane-key="'+before+'"]') || attention).focus({preventScroll:true});
    hint.hidden = sort.value !== "fast" && !table;
    hint.textContent = t(durationHelp);
  }
  function show() {
    board.showModal();
    render();
    viewButtons.find(item=>item.dataset.view===layout).focus();
  }
  function expand(row,fromBoard) {
    if (!row.card.isConnected || !row.card.getClientRects().length) return refresh();
    if (board.open) board.close();
    zoom = row.card;
    returnToBoard = fromBoard;
    zoom.classList.add("po-expanded");
    triggerLabel();
    row.open();
    refresh();
  }
  function restore(back) {
    const previous = zoom;
    if (!previous) return;
    zoom = null;
    previous.classList.remove("po-expanded");
    triggerLabel();
    refresh();
    if (back && returnToBoard) {
      show();
      content.querySelector('[data-pane-key="'+entries.get(previous).id+'"]')?.focus();
    } else if (back) trigger.focus();
  }
  function update(card) {
    if (!card.isConnected) return;
    const entry = entries.get(card);
    const {clientWidth:w,clientHeight:h} = card;
    if (!w || !h) return;
    const row = summary(card);
    const small = row.automatic !== false && (w<500 || h<300);
    const mini = small && (w<280 || h<165 || (w<410 && h<260)) && row.toolName && !row.ended && card !== zoom;
    const size = mini ? "mini" : small ? "compact" : "normal";
    const hash = JSON.stringify([size,row.name,row.status,row.text,row.changed,row.toolName,row.elapsed,h<160]);
    if (entry.hash === hash) return;
    entry.hash = hash;
    card.dataset.paneSize = size;
    card.classList.toggle("po-short",h<160);
    const {tile,chip} = entry;
    chip.hidden = !small || !row.toolName;
    if (!chip.hidden) {
      chip.dataset.status = row.state;
      chip.replaceChildren(identity(row).firstChild,badge(row));
      chip.title = row.toolName+" · "+row.status;
    }
    if (mini) {
      tile.dataset.status = row.state;
      tile.replaceChildren(...fields(row,true),icon("expand"));
      tile.setAttribute("aria-label",t("Expand terminal")+" · "+row.name+" · "+row.toolName+" · "+row.status);
    } else tile.replaceChildren();
  }
  const observer = new ResizeObserver(records=>records.forEach(({target})=>update(target)));
  function attach(card,read) {
    const tile = button("po-mini",event=>{event.stopPropagation();expand(summary(card),false);});
    tile.dataset.i18nIgnore = "";
    tile.onpointerdown = e=>{e.preventDefault();e.stopPropagation();};
    tile.onfocusin = e=>e.stopPropagation();
    const chip = node("span","po-chip");
    chip.hidden = true;
    card.querySelector(".terminal-pane-header").firstElementChild.prepend(chip);
    card.append(tile);
    entries.set(card,{id:String(++sequence),tile,chip,read});
    observer.observe(card);
    refresh();
  }
  function refresh() {
    if (pending) return;
    pending = requestAnimationFrame(()=>{
      pending = null;
      if (zoom && (!zoom.isConnected || zoom.closest("[hidden]"))) restore(false);
      for (const card of surface.querySelectorAll(".terminal-pane-frame")) if (entries.has(card)) update(card);
      render();
    });
  }
  const tree = new MutationObserver(records=>{
    for (const item of records) {
      if (item.target!==surface && !item.target.matches(".pane-split,.environment-panes")) continue;
      for (const child of item.removedNodes) {
        if (child.nodeType !== 1 || child.isConnected) continue;
        if (entries.has(child)) observer.unobserve(child);
        for (const pane of child.querySelectorAll(".terminal-pane-frame")) observer.unobserve(pane);
      }
      if (zoom || board.open) refresh();
    }
  });
  tree.observe(surface,{childList:true,subtree:true});
  window.addEventListener("wincmux:languagechange",labels);
  labels();
  return {attach,refresh,selection(card){if (zoom && zoom!==card) restore(false);}};
})();
