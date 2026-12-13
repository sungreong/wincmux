"use strict";

function notificationGroupList() {
  const expanded = new Set();
  const t = text => window.wincmuxI18n.t(text);
  function group(id, name, items, local) {
    const section = document.createElement(local ? "li" : "section");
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
    for (const [key,label,count] of [["unread","Unread",items.length],["waiting","Input needed",waiting],
      ["done","Completed",done],["error","Failed",errors],["other","Other notices",items.length-waiting-done-errors]]) {
      if (!count) continue;
      const badge = document.createElement("span");
      badge.dataset.kind = key;
      badge.textContent = t(label)+" "+count;
      summary.append(badge);
    }
    toggle.append(title,summary);
    header.append(toggle);
    const list = document.createElement(local ? "ul" : "div");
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
