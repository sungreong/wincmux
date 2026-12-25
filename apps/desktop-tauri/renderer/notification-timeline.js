"use strict";

function historyHideButton(label, action) {
  const control = document.createElement("button");
  control.type = "button";
  control.className = "icon-control history-hide";
  const renderIcon = () => { control.innerHTML = paneIconMarkup("trash"); };
  if (typeof paneIconMarkup === "function") renderIcon();
  else document.addEventListener("DOMContentLoaded", renderIcon, { once: true });
  control.title = window.wincmuxI18n.t(label);
  control.setAttribute("aria-label", control.title);
  control.onclick = action;
  return control;
}

function historyVisibility(request, prefix, refresh, dismiss) {
  const feedback = document.createElement("div");
  feedback.className = "history-hide-feedback";
  feedback.hidden = true;
  const message = document.createElement("span");
  message.setAttribute("role", "status");
  const undo = document.createElement("button");
  undo.type = "button";
  feedback.append(message, undo);
  const batches = [];
  let busy = false;
  let version = 0;
  const text = key => window.wincmuxI18n.t(key);
  function render() {
    const next = batches.at(-1);
    feedback.hidden = !next;
    undo.textContent = text("Undo hide");
    message.textContent = next ? text(prefix==="notify" ? "Last hidden batch · {count} notifications" : "{count} items hidden").replace("{count}", next.count) : "";
  }
  async function change(action) {
    if (busy) return;
    busy = true;
    undo.disabled = true;
    try {
      await action();
      render();
      await refresh();
    } catch (error) {
      window.wincmuxToast.show(error, "error");
    } finally {
      busy = false;
      undo.disabled = false;
    }
  }
  undo.onclick = () => change(async () => {
    const batch = batches.at(-1);
    if (!batch) return;
    await request(prefix + ".restore", { batch_id: batch.batch_id, workspace_id: batch.workspace_id });
    if (batches.at(-1) === batch) batches.pop();
  });
  return {
    feedback,
    hide(params) {
      const current = version;
      return change(async () => {
        const result = await request(prefix + ".hide", params);
        if (!result.count) return;
        if (version === current) batches.push({ ...result, workspace_id: params.workspace_id });
        if (result.ids?.length) await dismiss?.(result.ids);
      });
    },
    restored(batchId){
      const index=batches.findIndex(batch=>batch.batch_id===batchId);
      if(index<0)return;
      if(--batches[index].count<=0)batches.splice(index,1);
      render();
    },
    reset() { version += 1; batches.length = 0; render(); }
  };
}

function notificationResumeContext(row) {
  try { return JSON.parse(row.resume_context) ?? null; }
  catch { return null; }
}

function notificationActionLabel(row, live) {
  if (!row.session_id) return "Open workspace";
  if (live) return "Go to terminal";
  return notificationResumeContext(row) ? "Resume conversation" : "Open conversation history";
}

function notificationTimeline(grouped, request, unread, dismiss, open, actionLabel) {
  const groupTab = document.getElementById("noticeGrouped");
  const historyTab = document.getElementById("noticeTimeline");
  const errorTab = document.getElementById("noticeErrors");
  const hiddenTab=document.createElement("button");
  hiddenTab.id="noticeHidden";
  hiddenTab.textContent="Hidden";
  hiddenTab.type="button";
  hiddenTab.setAttribute("aria-pressed","false");
  historyTab.after(hiddenTab);
  let hiddenOnly=false,searchTimer;
  const errors = document.getElementById("noticeErrorList");
  const list = document.getElementById("noticeTimelineList");
  let active = false, generation = 0, pages = 1, lastSnapshot = "";
  const t = text => window.wincmuxI18n.t(text);
  function node(tag,text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  const hour = 3600000;
  const buckets = [
    {key:"recent",label:"Less than an hour",min:0,max:hour},
    {key:"hours",label:"1 hour to 1 day",min:hour,max:24*hour},
    {key:"days",label:"1 day to 1 week",min:24*hour,max:168*hour},
    {key:"weeks",label:"1 week or older",min:168*hour,max:Infinity}
  ];
  let age = "", onlyUnread = false, busy = false;
  const bucketFor = (row,now) => buckets.find(b=>Math.max(0,now-Date.parse(row.created_at))<b.max) || buckets.at(-1);
  const filters=document.createElement("div");
  filters.className="notice-age-filters";
  const period=document.createElement("select");
  period.setAttribute("aria-label",t("Notification age"));
  for (const [value,label] of [["","All ages"],...buckets.map(b=>[b.key,b.label])]) period.add(new Option(t(label),value));
  period.title = period.selectedOptions[0].textContent;
  const label=document.createElement("label");
  const check=document.createElement("input");
  check.type="checkbox";
  label.append(check,node("span",t("Unread only")));
  const visibility = historyVisibility(request, "notify", refresh, dismiss);
  const hideAll=historyHideButton("Hide all notifications", () => visibility.hide({ all: true }));
  const search=document.createElement("input");
  search.type="search";
  search.placeholder=t("Search notifications");
  search.setAttribute("aria-label",search.placeholder);
  search.oninput=()=>{
    clearTimeout(searchTimer);
    generation++;
    pages=1;
    hideAll.hidden=hiddenOnly||!!search.value;
    searchTimer=setTimeout(refresh,180);
  };
  filters.append(period,label,hideAll,search);
  const review=node("button",t("Hidden"));
  review.type="button";
  review.onclick=()=>hiddenTab.click();
  visibility.feedback.append(review);
  groupTab.parentElement.after(visibility.feedback);
  list.before(filters);
  filters.hidden=true;
  period.onchange=()=>{period.title=period.selectedOptions[0].textContent;age=period.value;pages=1;void refresh();};
  check.onchange=()=>{onlyUnread=check.checked;pages=1;void refresh();};
  async function mark(ids) {
    if (busy) return;
    busy=true;
    try {
      await markNoticeIds(ids, request, dismiss);
    } catch(err) { list.prepend(node("p",String(err?.message || err))); }
    finally {busy=false;void refresh();}
  }
  function elapsed(date,now) {
    const minutes=Math.max(0,Math.floor((now-date)/60000));
    const unit=minutes<60?"minute":minutes<1440?"hour":"day";
    const count=unit==="minute"?minutes:unit==="hour"?Math.floor(minutes/60):Math.floor(minutes/1440);
    return new Intl.RelativeTimeFormat(window.wincmuxI18n.language,{numeric:"auto"}).format(-count,unit);
  }
  async function refresh() {
    if (!active) return;
    const ticket = ++generation;
    const rows = [];
    const now=Date.now();
    const bucket=buckets.find(b=>b.key===age);
    const params={unread_only:onlyUnread,hidden:hiddenOnly,search:search.value.trim()};
    if (bucket) {
      if (Number.isFinite(bucket.max)) params.after=new Date(now-bucket.max).toISOString();
      if (bucket.min) params.until=new Date(now-bucket.min).toISOString();
    }
    let more = false;
    try {
      for (let page=0;page<pages;page++) {
        const last = rows.at(-1);
        const result = await request("notify.history",{...params,...(last ? {before_time:last.created_at,before_id:last.id} : {})});
        if (ticket!==generation) return;
        rows.push(...result.items);
        more = result.has_more;
        if (!more) break;
      }
      const unreadByAge = new Map(buckets.map(b=>[b.key,[]]));
      for (const row of unread()) unreadByAge.get(bucketFor(row,now).key).push(row.id);
      const labels = rows.map(actionLabel);
      const snapshot = JSON.stringify([rows,labels,more,age,onlyUnread,hiddenOnly,[...unreadByAge],Math.floor(now/60000),window.wincmuxI18n.language]);
      if (snapshot===lastSnapshot) return;
      const content = document.createDocumentFragment();
      let previous="";
      for (const [index,row] of rows.entries()) {
        const group=bucketFor(row,now);
        if(previous!==group.key) {
          previous=group.key;
          const header=node("header","");
          const ids=unreadByAge.get(group.key);
          header.append(node("strong",t(group.label)));
          if(!hiddenOnly && !params.search)header.append(node("small",t("Unread")+" "+ids.length));
          if(!hiddenOnly && !params.search && ids.length) {
            const read=node("button","");
            read.className="icon-control period-read";
            read.title=t("Mark period read");
            read.setAttribute("aria-label",read.title);
            read.innerHTML=paneIconMarkup("readAll");
            read.type="button"; read.onclick=()=>void mark(ids);
            header.append(read);
          }
          content.append(header);
        }
        const article = document.createElement("article");
        article.dataset.noticeId = row.id;
        const header = node("strong",row.title);
        const date = new Date(row.created_at);
        const time = node("time",date.toLocaleString(window.wincmuxI18n.language));
        time.dateTime=row.created_at;
        const meta=node("small",[row.workspace_name,t(row.read_at ? "Read" : "Unread"),elapsed(date,now)].join(" · "));
        header.title = header.textContent;
        meta.title = meta.textContent;
        article.append(time,header,meta);
        if (row.body) article.append(window.wincmuxNotificationPanel.preview(row.body));
        const action = node("button", t(hiddenOnly?"Restore":labels[index]));
        action.type = "button";
        action.className = "notif-open";
        action.onclick = async () => {
          action.disabled = true;
          try {
            if(row.hidden_by){
              await request("notify.restore",{batch_id:row.hidden_by,notification_id:row.id});
              visibility.restored(row.hidden_by);
              await refresh();
            }else await open(row);
          }
          catch (error) { window.wincmuxToast.show(error, "error"); }
          finally { action.disabled = false; }
        };
        const actions = document.createElement("div");
        actions.className = "notification-history-actions";
        actions.append(action);
        if(!hiddenOnly)actions.append(historyHideButton("Hide notification", () => visibility.hide({ notification_id: row.id })));
        article.append(actions);
        content.append(article);
      }
      if (!rows.length) content.append(node("p",t("No notification history")));
      if (more) {
        const next=node("button",t("Load more"));
        next.type="button";
        next.onclick=()=>{next.disabled=true;pages++;void refresh();};
        content.append(next);
      }
      list.replaceChildren(content);
      lastSnapshot=snapshot;
    } catch (err) {
      if (ticket!==generation) return;
      lastSnapshot="";
      const retry=node("button",t("Retry"));
      retry.type="button";retry.onclick=refresh;
      list.replaceChildren(node("p",String(err?.message || err)),retry);
    }
  }
  function select(tab) {
    hiddenOnly=tab===hiddenTab;
    active=tab===historyTab||hiddenOnly;
    if(active){
      lastSnapshot="";
      list.replaceChildren();
      clearTimeout(searchTimer);
      pages=1;
      search.value="";
      hideAll.hidden=hiddenOnly;
      onlyUnread=check.checked=false;
      age=period.value="";
      period.title=period.selectedOptions[0].textContent;
    }
    generation++;
    for (const button of [groupTab, historyTab, errorTab, hiddenTab]) button.setAttribute("aria-pressed",String(tab === button));
    grouped.hidden=tab !== groupTab;
    grouped.dispatchEvent(new CustomEvent("notice-view",{detail:tab.id}));
    errors.hidden=tab !== errorTab;
    if (!errors.hidden) window.wincmuxErrors.render();
    list.hidden=!active;
    filters.hidden=!active;
    if (active) void refresh();
  }
  for (const tab of [groupTab, historyTab, errorTab, hiddenTab]) tab.onclick=()=>select(tab);
  window.addEventListener("wincmux:languagechange",refresh);
  const timer=setInterval(()=>{if(active && list.getClientRects().length) void refresh();},60000);
  window.addEventListener("pagehide",()=>clearInterval(timer),{once:true});
  refresh.hide = params => visibility.hide(params);
  return refresh;
}

async function markNoticeIds(ids, request, dismiss) {
  for (let i=0;i<ids.length;i+=250) {
    const batch=ids.slice(i,i+250);
    await request("notify.read_batch",{ids:batch});
    await dismiss(batch);
  }
}
