"use strict";

window.wincmuxTaskHistory = function ({ picker, panel, load, workspace, selectHistory }) {
  const t = key => window.wincmuxI18n.t(key);
  const tab = document.createElement("button");
  tab.type = "button";
  picker.insertBefore(tab, picker.lastElementChild);
  const view = document.createElement("section");
  view.className = "activity-list task-history";
  view.hidden = true;
  panel.after(view);
  const scope = document.createElement("button");
  const list = document.createElement("div");
  const status = document.createElement("p");
  status.setAttribute("role","status");
  const more = document.createElement("button");
  scope.type = more.type = "button";
  view.append(scope, list, status, more);
  let all = false;
  let generation = 0;
  let selected;
  let cursor;
  let failed = false;

  function labels() {
    tab.textContent = t("Completed task history");
    scope.textContent = t("All workspaces");
    scope.setAttribute("aria-pressed", String(all));
    more.textContent = t(failed ? "Retry" : "Load older tasks");
  }
  function card(item) {
    const entry = document.createElement("article");
    entry.className = "activity-agent-card";
    const meta = document.createElement("small");
    meta.textContent = [item.workspace_name, new Date(item.created_at).toLocaleString(window.wincmuxI18n.language)].join(" · ");
    const title = document.createElement("strong");
    title.textContent = ({codex:"Codex",claude:"Claude Code"})[item.agent] || t(item.title);
    entry.append(meta,title);
    if (item.request) {
      const request = document.createElement("p");
      request.textContent = t("Task request") + " · " + item.request;
      entry.append(request);
    }
    const result = document.createElement("p");
    result.textContent = item.result || t(item.body || "Completed");
    entry.append(result);
    return entry;
  }
  async function fetchPage(reset) {
    const ticket = ++generation;
    const id = workspace();
    selected = id;
    if (reset) {
      cursor = null;
      list.replaceChildren();
    }
    failed = false;
    labels();
    more.hidden = true;
    status.textContent = t("Loading task history…");
    try {
      const page = !all && !id ? {items:[],has_more:false}
        : await load({workspace_id:all ? null : id,before_id:cursor?.id,before_time:cursor?.created_at});
      if (ticket !== generation) return;
      list.append(...page.items.map(card));
      cursor = page.items.at(-1) || cursor;
      more.hidden = !page.has_more;
      status.textContent = list.childElementCount ? "" : t("No completed tasks yet.");
    } catch (error) {
      if (ticket !== generation) return;
      failed = true;
      labels();
      status.textContent = String(error?.message || error);
      more.hidden = false;
    }
  }
  function show(on) {
    view.hidden = !on;
    tab.setAttribute("aria-pressed",String(on));
    if (on) void fetchPage(true);
    else generation++;
  }
  scope.onclick = () => { all = !all; void fetchPage(true); };
  more.onclick = () => void fetchPage(false);
  tab.onclick = selectHistory;
  window.addEventListener("wincmux:task-completed",()=>{if (!view.hidden) void fetchPage(true);});
  window.addEventListener("wincmux:languagechange",()=>{labels(); if (!view.hidden) void fetchPage(true);});
  labels();
  return {show, refresh(){if (!view.hidden && selected !== workspace()) void fetchPage(true);}};
};
