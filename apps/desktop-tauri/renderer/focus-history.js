"use strict";
window.wincmuxFocusHistory = ({ root, request, compare, t, remote, openWorkspace }) => {
  const node = (tag, cls) => Object.assign(document.createElement(tag), { className: cls || "" });
  const user = (el, text) => { el.setAttribute("data-i18n-ignore", ""); el.textContent = text; return el; };
  const button = (cls, key, action) => {
    const el = node("button", cls);
    el.type = "button";
    el.textContent = el.title = t(key);
    el.setAttribute("aria-label", el.title);
    el.onclick = action;
    return el;
  };
  const taskOf = window.wincmuxInputHistoryTask;
  const when = value => Number.isFinite(value) ? new Date(value).toLocaleString(window.wincmuxI18n.language, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit"
  }) : "";
  const panel = node("section", "fh-panel");
  const toolbar = node("div", "fh-toolbar");
  const refresh = button("fh-refresh", "Refresh", () => void load());
  const status = node("p", "fh-status");
  status.setAttribute("role", "status");
  const list = node("div", "fh-list");
  const pages = node("div", "fh-pages");
  const prev = button("fh-prev", "Previous page", () => void go(page - 1));
  const next = button("fh-next", "Next page", () => void go(page + 1));
  const indicator = node("span", "fh-page");
  indicator.setAttribute("aria-live", "polite");
  toolbar.append(button("fh-workspace","Open workspace input history",openWorkspace),refresh);
  pages.append(prev, indicator, next);
  panel.append(toolbar, status, list, pages);
  root.replaceChildren(panel);
  let snapshot, generation = 0, page = 0, cursors = [undefined], busy = false;
  const paintNav = () => {
    panel.setAttribute("aria-label", t("Sent inputs"));
    pages.setAttribute("aria-label", t("Input pages"));
    refresh.textContent = refresh.title = t("Refresh");
    refresh.setAttribute("aria-label", refresh.title);
    prev.textContent = prev.title = t("Previous page");
    prev.setAttribute("aria-label", prev.title);
    next.textContent = next.title = t("Next page");
    next.setAttribute("aria-label", next.title);
    indicator.textContent = t("History page {page}").replace("{page}", String(page + 1));
    prev.disabled = busy || page < 1;
    next.disabled = busy || page + 1 >= cursors.length;
    pages.hidden = cursors.length < 2;
  };
  const row = (item) => {
    const article = node("div", "fh-entry");
    const at = node("time", "fh-time");
    if (Number.isFinite(item.sent_at)) { at.dateTime = new Date(item.sent_at).toISOString(); at.textContent = when(item.sent_at); }
    article.append(user(node("span", "fh-prompt"), (item.prompt || "").slice(0,240)), at);
    const task = taskOf(item.task);
    if (task) {
      const badge = node("span", "fh-task");
      badge.dataset.taskState = task.state;
      badge.textContent = t(task.label);
      badge.title = t(task.state === "ended" ? "The response ended. This does not confirm the task succeeded." : task.label);
      article.append(badge);
      if (task.result_excerpt) article.append(user(node("pre", "fh-excerpt"), task.result_excerpt));
    }
    const details = node("details", "fh-details");
    const summary = node("summary");
    summary.textContent = t("Read input");
    details.append(summary, user(node("pre", "fh-body"), item.prompt || ""));
    if (item.truncated) { const note = node("small"); note.textContent = t("Only the beginning of this long input was saved."); details.append(note); }
    if (item.queued_at != null) { const queued = node("small"); queued.textContent = t("Queued at") + " · " + when(item.queued_at); details.append(queued); }
    if (task) {
      const meta = node("small");
      meta.textContent = t("Response status") + " · " + t(task.label) + " · " + when(task.updated_at);
      details.append(meta);
      if (task.state === "ended") { const ended = node("small"); ended.textContent = t("The response ended. This does not confirm the task succeeded."); details.append(ended); }
      if (task.result_excerpt) {
        const cap = node("small");
        cap.textContent = t("Response excerpt");
        details.append(cap, user(node("pre", "fh-result"), task.result_excerpt));
      }
    }
    article.append(details);
    if (!remote && task && typeof compare === "function") article.append(button("fh-compare", "View changes", () => compare(item.id)));
    return article;
  };
  async function fetchPage(before) {
    const ticket = ++generation;
    busy = true;
    paintNav();
    status.textContent = t("Loading sent inputs…");
    panel.setAttribute("aria-busy", "true");
    try {
      const result = await request("history", { before, snapshot });
      if (ticket !== generation) return;
      snapshot = result.snapshot;
      const items = Array.isArray(result?.items) ? result.items : [];
      list.replaceChildren(...items.map(row));
      status.textContent = items.length ? "" : t("No sent inputs yet.");
      return result;
    } catch {
      if (ticket === generation) { list.replaceChildren(); status.textContent = t("Could not load sent inputs."); }
    } finally {
      if (ticket === generation) { busy = false; panel.removeAttribute("aria-busy"); paintNav(); }
    }
  }
  async function go(index) {
    if (busy || index < 0 || index >= cursors.length) return;
    const result = await fetchPage(cursors[index]);
    if (!result) return;
    page = index;
    cursors.length = index + 1;
    if (result.next) cursors.push(result.next);
    paintNav();
  }
  async function load() { snapshot = undefined; page = 0; cursors = [undefined]; return go(0); }
  function dispose() { generation += 1; busy = false; root.replaceChildren(); }
  paintNav();
  return { load, dispose };
};
