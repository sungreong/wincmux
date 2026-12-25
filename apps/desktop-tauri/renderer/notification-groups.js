"use strict";

function notificationGroupList() {
  const expanded = new Set();
  const t = text => window.wincmuxI18n.t(text);
  function group(id, name, items, hide) {
    const section = document.createElement("li");
    section.className = "notif-group notification-workspace";
    section.dataset.workspaceId = id;
    const header = document.createElement("div");
    header.className = "notification-group-heading";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "notification-group-toggle";
    const title = document.createElement("strong");
    title.className = "notif-group-title";
    title.textContent = name;
    title.title = name;
    const summary = document.createElement("span");
    summary.className = "notification-group-counts";
    const counts = new Map();
    for (const row of items) counts.set(row.kind,(counts.get(row.kind) || 0)+1);
    const waiting = counts.get("assistant_prompt") || 0;
    const done = counts.get("task_done") || 0;
    const errors = counts.get("agent_error") || 0;
    for (const [key,label,count] of [["unread","Unread",items.length],["waiting","Input requests",waiting],
      ["done","Completed",done],["error","Failed",errors],["other","Other notices",items.length-waiting-done-errors]]) {
      if (!count) continue;
      const badge = document.createElement("span");
      badge.dataset.kind = key;
      badge.textContent = t(label)+" "+t("{count} notices").replace("{count}",count);
      summary.append(badge);
    }
    toggle.append(title,summary);
    header.append(toggle);
    const markBtn = document.createElement("button");
    markBtn.className = "notif-group-mark";
    markBtn.type = "button";
    markBtn.dataset.workspaceId = id;
    const markLabel = window.wincmuxI18n.t("Mark all read") + " · " + name;
    if (typeof paneIcon !== "undefined" && paneIcon.readAll) markBtn.innerHTML = paneIcon.readAll;
    else markBtn.textContent = "Read all";
    markBtn.title = markLabel;
    markBtn.setAttribute("aria-label", markLabel);

    header.append(markBtn, historyHideButton("Hide workspace notifications", () => hide({ workspace_id: id })));
    const list = document.createElement("ul");
    list.className = "notification-group-items";
    function display() {
      list.hidden = !expanded.has(id);
      toggle.setAttribute("aria-expanded",String(!list.hidden));
    }
    toggle.onclick = () => {
      if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
      display();
    };
    display();
    section.append(header,list);
    return {section,header,list};
  }
  return group;
}

function notificationItem(n, metaText, expanded, actionLabel, hide) {
  const li = document.createElement("li");
  li.dataset.notificationId = n.id;
  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "notif-open";
  const label = actionLabel(n);
  openBtn.title = window.wincmuxI18n.t(label);

  const titleEl = document.createElement("span");
  titleEl.className = "notif-title";
  const task = window.wincmuxActivity.taskNotice(n);
  titleEl.textContent = task?.title ?? (n.kind === "task_done" ? "작업 완료" : n.kind === "assistant_prompt" ? "입력 필요" : n.kind === "agent_error" ? "작업 오류" : n.title);

  const metaEl = document.createElement("span");
  metaEl.className = "notif-meta muted";
  metaEl.textContent = metaText;

  const internalStatus = n.source_kind === "osc7501" || /^Program reported status/.test(n.body ?? "");
  const bodyText = task ? task.body : internalStatus ? "" : n.source_kind === "hook"
    ? n.kind === "assistant_prompt" ? "승인을 기다리고 있습니다." : n.kind === "task_done" ? "에이전트 응답이 완료됐습니다." : n.kind === "agent_error" ? "에이전트 작업이 오류로 종료됐습니다." : n.body
    : n.body;
  const bodyEl = window.wincmuxNotificationPanel.preview(bodyText);
  bodyEl.className = "notif-body muted";
  bodyEl.hidden = !bodyText;

  const details = document.createElement("details");
  details.open = expanded.has(n.id);
  const summary = document.createElement("summary");
  summary.append(titleEl, metaEl);
  if (task?.question) {
    const preview = document.createElement("span");
    preview.className = "notif-question";
    preview.textContent = preview.title = task.question;
    summary.append(preview);
  }
  details.append(summary, bodyEl);
  openBtn.textContent = window.wincmuxI18n.t(label);
  const actions = document.createElement("div");
  actions.className = "notification-history-actions";
  actions.append(openBtn, historyHideButton("Hide notification", () => hide({ notification_id: n.id })));
  details.append(actions);
  li.append(details);
  return li;
}
