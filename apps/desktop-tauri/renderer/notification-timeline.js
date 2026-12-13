"use strict";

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
  const label=document.createElement("label");
  const check=document.createElement("input");
  check.type="checkbox";
  label.append(check,node("span",t("Unread only")));
  filters.append(period,label);
  list.before(filters);
  filters.hidden=true;
  period.onchange=()=>{age=period.value;pages=1;void refresh();};
  check.onchange=()=>{onlyUnread=check.checked;pages=1;void refresh();};
  async function mark(ids) {
    if (busy) return;
    busy=true;
    try {
      for (let i=0;i<ids.length;i+=250) {
        const batch=ids.slice(i,i+250);
        await request("notify.read_batch",{ids:batch});
        await dismiss(batch);
      }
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
    const params={unread_only:onlyUnread};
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
      const snapshot = JSON.stringify([rows,labels,more,age,onlyUnread,[...unreadByAge],Math.floor(now/60000),window.wincmuxI18n.language]);
      if (snapshot===lastSnapshot) return;
      const content = document.createDocumentFragment();
      let previous="";
      for (const [index,row] of rows.entries()) {
        const group=bucketFor(row,now);
        if(previous!==group.key) {
          previous=group.key;
          const header=node("header","");
          const ids=unreadByAge.get(group.key);
          header.append(node("strong",t(group.label)),node("small",t("Unread")+" "+ids.length));
          if(ids.length) {
            const read=node("button",t("Mark period read"));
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
        article.append(time,header,meta);
        if (row.body) article.append(node("p",row.body));
        const action = node("button", t(labels[index]));
        action.type = "button";
        action.className = "notif-open";
        action.onclick = async () => {
          action.disabled = true;
          try { await open(row); }
          catch (error) { window.wincmuxToast.show(error, "error"); }
          finally { action.disabled = false; }
        };
        article.append(action);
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
  function select(history) {
    active=history;
    generation++;
    groupTab.setAttribute("aria-pressed",String(!active));
    historyTab.setAttribute("aria-pressed",String(active));
    grouped.hidden=active;
    list.hidden=!active;
    filters.hidden=!active;
    if (active) void refresh();
  }
  groupTab.onclick=()=>select(false);
  historyTab.onclick=()=>select(true);
  window.addEventListener("wincmux:languagechange",refresh);
  const timer=setInterval(()=>{if(active && list.getClientRects().length) void refresh();},60000);
  window.addEventListener("pagehide",()=>clearInterval(timer),{once:true});
  return refresh;
}
