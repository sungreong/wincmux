"use strict";

window.wincmuxTaskHistory = function ({ picker, panel, load, workspace, selectHistory, request, dismiss = () => {} }) {
  const t = key => window.wincmuxI18n.t(key);
  const tab = document.createElement("button");
  tab.type = "button";
  picker.insertBefore(tab, picker.lastElementChild);
  const view = document.createElement("section");
  view.className = "activity-list task-history";
  view.hidden = true;
  panel.after(view);
  const element = (tag, name, text) => {
    const node = document.createElement(tag);
    node.className = name;
    if (text != null) node.textContent = text;
    return node;
  };
  const button = (name, text, click) => {
    const node = element("button", name, text);
    node.type = "button";
    node.onclick = click;
    return node;
  };
  const toolbar = element("div", "task-controls");
  const scope = element("div", "task-options task-scope");
  const grouping = element("div", "task-options task-grouping");
  const summary = element("div", "task-overview");
  const total = element("strong", "task-total");
  const unreadLabel = element("label", "task-filter");
  const unread = document.createElement("input");
  unread.type = "checkbox";
  const caption = document.createElement("span");
  unreadLabel.append(unread, caption);
  const markAll = button("task-read-all", "", () => acknowledge(pending));
  const clearRead = button("task-clear-read", "", () => removeRead({workspace_id:all ? null : selected}));
  const bulk = element("div", "task-bulk");
  bulk.append(markAll, clearRead);
  summary.append(total, unreadLabel);
  const list = element("div", "task-groups");
  const status = element("p", "task-status");
  status.setAttribute("role","status");
  const visibility = historyVisibility(request, "notify", () => refresh(true), dismiss);
  toolbar.append(scope, grouping, summary, bulk, visibility.feedback);
  view.append(toolbar, status, list);

  let all = false;
  let mode = "day";
  let generation = 0;
  let selected;
  let pending = [];
  let busy = false;
  let timer;
  const expanded = new Set();
  const loaded = new Map();
  const scopes = [["current","Current workspace"],["all","All workspaces"]];
  const modes = [["day","By date"],["workspace","By workspace"],["all","All"]];
  function options(container, choices, active, choose) {
    container.replaceChildren(...choices.map(([key, label]) => {
      const control = button("", t(label), () => {
        if (key !== active) choose(key);
      });
      control.title = control.textContent;
      control.dataset.value = key;
      control.setAttribute("aria-pressed", String(key === active));
      return control;
    }));
  }
  function labels() {
    tab.title = t("Completed task history");
    tab.textContent = t("Finished");
    tab.setAttribute("aria-label", tab.title);
    options(scope, scopes, all ? "all" : "current", key => {
      all = key === "all";
      void refresh(true);
    });
    options(grouping, modes, mode, key => {
      mode = key;
      void refresh(true);
    });
    markAll.textContent = t("Acknowledge all");
    markAll.title = t("Mark all completed tasks in this scope as read");
    unreadLabel.title = t("Unread only");
  }
  const countText = (count, key) => t(key).replace("{count}", count);
  function counters(count, ids) {
    pending = ids;
    total.textContent = countText(count, "{count} tasks");
    caption.textContent = countText(ids.length, "{count} unread");
    markAll.disabled = busy || !ids.length;
    const readCount = count - ids.length;
    clearRead.textContent = countText(readCount, "Delete read ({count})");
    clearRead.title = t("Delete acknowledged tasks from history");
    clearRead.disabled = busy || !readCount || unread.checked;
  }
  function removeRead({workspace_id, day}) {
    if (busy || unread.checked || (!workspace_id && !all)) return;
    return visibility.hide({completed_read:true, workspace_id, day, all:!workspace_id});
  }
  async function acknowledge(ids) {
    if (busy || !ids.length) return;
    busy = true;
    view.setAttribute("aria-busy","true");
    view.querySelectorAll(".task-read,.task-read-all,.task-clear-read,.task-heading .history-hide").forEach(control => control.disabled = true);
    try {
      await markNoticeIds(ids, request, dismiss);
    } catch (error) {
      window.wincmuxToast.show(error, "error");
    } finally {
      busy = false;
      view.removeAttribute("aria-busy");
      if (!view.hidden) void refresh(false);
    }
  }
  function readButton(ids, label) {
    const control = button("task-read", "", () => acknowledge(ids));
    control.disabled = busy;
    control.innerHTML = paneIconMarkup("readAll");
    control.title = label;
    control.setAttribute("aria-label", label);
    return control;
  }
  function card(item) {
    const entry = document.createElement("article");
    entry.className = "activity-agent-card";
    entry.dataset.noticeId = item.id;
    entry.dataset.unread = String(!item.read_at);
    const meta = document.createElement("small");
    const date = new Date(item.created_at);
    const locale = window.wincmuxI18n.language;
    const when = mode === "day" ? date.toLocaleTimeString(locale,{hour:"2-digit",minute:"2-digit"})
      : date.toLocaleString(locale,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
    meta.textContent = mode === "workspace" ? when : when + " · " + item.workspace_name;
    const title = document.createElement("strong");
    title.textContent = ({codex:"Codex",claude:"Claude Code"})[item.agent] || t(item.title);
    meta.title = item.workspace_name + " · " + date.toLocaleString(locale);
    title.title = title.textContent;
    const lines = [];
    if (item.request) lines.push(t("Task request") + " · " + item.request);
    lines.push(item.result || t(item.body || "Completed"));
    const actions = element("div", "task-actions");
    if (!item.read_at) actions.append(readButton([item.id], t("Acknowledge")));
    actions.append(historyHideButton("Hide completed task", () => visibility.hide({ notification_id: item.id })));
    entry.append(meta, title, window.wincmuxNotificationPanel.preview(...lines), actions);
    return entry;
  }

  function groupView(group, params, ticket, opening) {
    const key = group.group_key;
    const section = element("section", "task-group");
    section.dataset.key = key;
    const cards = element("div", "task-cards");
    const more = button("task-more", t("Load older tasks"), () => void page());
    let cursor, loading = false, started = false;
    async function page() {
      if (loading || ticket !== generation) return;
      loading = started = true;
      more.disabled = true;
      more.textContent = t("Loading task history…");
      try {
        const result = await load({...params, before_id:cursor?.id, before_time:cursor?.created_at});
        if (ticket !== generation) return;
        cards.append(...result.items.map(card));
        cursor = result.items.at(-1) || cursor;
        more.hidden = !result.has_more;
        more.textContent = t("Load older tasks");
        loaded.set(key, cards.childElementCount);
      } catch (error) {
        if (ticket !== generation) return;
        more.textContent = t("Retry");
        window.wincmuxToast.show(error, "error");
      } finally {
        more.disabled = loading = false;
      }
    }
    async function open() {
      const target = loaded.get(key) || 1;
      do {
        const before = cards.childElementCount;
        await page();
        if (before === cards.childElementCount) break;
      } while (!more.hidden && ticket === generation && cards.childElementCount < target);
    }
    if (mode === "all") {
      section.append(cards, more);
      opening.push(open());
      return section;
    }
    if (mode === "day") params.day = key;
    else params.workspace_id = key;
    const label = mode === "day" ? new Date(key + "T12:00:00").toLocaleDateString(window.wincmuxI18n.language,
      {year:"numeric",month:"short",day:"numeric",weekday:"short"}) : group.name;
    const heading = element("header", "task-heading");
    const toggle = button("task-toggle", "", () => {
      if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
      sync();
    });
    toggle.title = label;
    toggle.append(element("strong", "task-name", label),
      element("span", "task-count", countText(group.total,"{count} tasks")));
    if (group.unread.length) {
      toggle.append(element("span","task-unread", countText(group.unread.length,"{count} unread")));
    }
    heading.append(toggle);
    if (group.unread.length) heading.append(readButton(group.unread, t("Acknowledge all") + " · " + label));
    if (!unread.checked && group.total > group.unread.length) {
      const remove = historyHideButton("Delete acknowledged tasks from history", () => removeRead(params));
      remove.title += " · " + label + " (" + (group.total - group.unread.length) + ")";
      remove.setAttribute("aria-label", remove.title);
      remove.disabled = busy;
      heading.append(remove);
    }
    const body = element("div","task-group-body");
    body.append(cards,more);
    section.append(heading,body);
    function sync() {
      body.hidden = !expanded.has(key);
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      if (!body.hidden && !started) opening.push(open());
    }
    sync();
    return section;
  }

  async function refresh(reset) {
    clearTimeout(timer);
    const ticket = ++generation;
    selected = workspace();
    if (reset) {
      loaded.clear();
      expanded.clear();
      list.scrollTop = 0;
      labels();
    }
    const params = {workspace_id:all ? null : selected, unread_only:unread.checked};
    const scroll = list.scrollTop;
    const previous = new Set([...list.children].map(section => section.dataset.key));
    const openCards = new Set([...list.querySelectorAll('history-preview[aria-expanded="true"]')].map(el=>el.closest("article").dataset.noticeId));
    if (reset) list.replaceChildren();
    counters(0, []);
    status.replaceChildren(t("Loading task history…"));
    try {
      const { groups } = !all && !selected ? {groups:[]} : await load({...params, group_by:mode});
      if (ticket !== generation) return;
      counters(groups.reduce((sum,g)=>sum+g.total,0),groups.flatMap(g=>g.unread));
      const visible = groups.filter(g=>!unread.checked || g.unread.length);
      if (visible.length && (reset || !previous.has(visible[0].group_key))) expanded.add(visible[0].group_key);
      const opening = [];
      list.replaceChildren(...visible.map(group => groupView(group, {...params}, ticket, opening)));
      status.textContent = visible.length ? "" : t(groups.length ? "No unread completed tasks." : "No completed tasks yet.");
      if ((scroll || openCards.size) && !reset) {
        await Promise.all(opening);
        if (ticket !== generation) return;
        for (const article of list.querySelectorAll("article")) {
          if (openCards.has(article.dataset.noticeId)) article.querySelector("history-preview").setAttribute("aria-expanded","true");
        }
        list.scrollTop = scroll;
      }
    } catch (error) {
      if (ticket !== generation) return;
      list.replaceChildren();
      status.replaceChildren(String(error?.message || error),button("task-retry",t("Retry"),()=>void refresh(true)));
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (!view.hidden && !busy) timer = setTimeout(() => void refresh(false), 100);
  }
  unread.onchange = () => void refresh(true);
  tab.onclick = selectHistory;
  for (const event of ["wincmux:task-completed","wincmux:task-history-changed"]) window.addEventListener(event,schedule);
  window.addEventListener("wincmux:languagechange",()=>{labels(); if (!view.hidden) void refresh(true);});
  labels();
  return {
    show(on) {
      view.hidden = !on;
      tab.setAttribute("aria-pressed",String(on));
      if (on) void refresh(true);
      else { generation++; clearTimeout(timer); }
    },
    refresh() { if (!view.hidden && !all && selected !== workspace()) void refresh(true); }
  };
};
