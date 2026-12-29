"use strict";

window.wincmuxFolderList = ({ el, environments, active, scope, icons }) => {
  const marks = window.wincmuxWorkspaceMarks;
  const list = el("environmentTabs"), filter = el("folderFavorites");
  const size = el("folderPageSize"), jump = el("folderCurrent");
  const prev = el("folderPrevious"), next = el("folderNext");
  let page = 0, favorites = false, pageSize = marks.pageSize(scope, 5);
  size.value = String(pageSize);
  const order = () => marks.pinnedFirst(
    marks.pinnedFirst(environments.values(), env => env.favorite), env => env.pinned
  );

  function bind(env) {
    const { project, tab } = env;
    env.markId = [scope, project.account_scope, project.container, project.path];
    env.pinned = marks.has("pin", env.markId);
    env.favorite = marks.has("favorite", env.markId);
    const badge = document.createElement("span");
    badge.className = "folder-marks";
    tab.querySelector(":scope > svg")?.replaceWith(badge);
    env.badge = badge;
    decorate(env);
  }

  function decorate(env) {
    const t = window.wincmuxI18n.t;
    const labels = [];
    if (env.pinned) labels.push(t("Pinned to top"));
    if (env.favorite) labels.push(t("Favorite"));
    env.badge.innerHTML = (env.pinned ? icons.pin : "") + (env.favorite ? icons.star : "") || icons.folder;
    env.badge.classList.toggle("wa-folder", !env.pinned && !env.favorite);
    env.badge.dataset.favorite = String(env.favorite);
    env.badge.dataset.pinned = String(env.pinned);
    env.badge.title = labels.join(" · ");
    env.tab.setAttribute("aria-label", [env.tab.title, ...labels].join(" · "));
  }

  function focusVisible() {
    const tab = active()?.tab;
    if (tab?.isConnected && !active().controls.hidden) tab.focus();
    else list.querySelector(".environment-tab:not([hidden]) > button")?.focus();
  }

  function render(reveal) {
    const all = order();
    const starred = all.filter(env => env.favorite);
    if (!starred.length || (reveal && !reveal.favorite)) favorites = false;
    filter.hidden = !starred.length;
    filter.setAttribute("aria-pressed", String(favorites));
    const rows = favorites ? starred : all;
    const count = Math.ceil(rows.length / pageSize);
    if (reveal && rows.includes(reveal)) page = Math.floor(rows.indexOf(reveal) / pageSize);
    page = Math.max(0, Math.min(page, count - 1));
    const shown = new Set(rows.slice(page * pageSize, (page + 1) * pageSize));
    // Keep the live row and its menu handlers when sorting or paging.
    let cursor = list.firstElementChild;
    for (const env of all) {
      if (env.controls !== cursor) list.insertBefore(env.controls, cursor);
      cursor = env.controls.nextElementSibling;
      env.controls.hidden = !shown.has(env);
    }
    list.hidden = !rows.length;
    el("openFolderCount").textContent = String(rows.length);
    el("folderPager").hidden = all.length <= marks.sizes[0];
    el("folderPageStatus").textContent = (page + 1) + " / " + Math.max(1, count);
    prev.disabled = page === 0;
    next.disabled = page + 1 >= count;
    const current = active();
    jump.hidden = !current || !all.includes(current) || shown.has(current);
    if (!jump.hidden) {
      jump.textContent = window.wincmuxI18n.t("Current: {name}").replace("{name}", () => current.tab.querySelector(".environment-label").textContent);
      jump.title = current.tab.title;
    }
    list.scrollTop = 0;
  }

  function toggle(env, kind) {
    if (environments.get(env.key) !== env) return;
    const focused = document.activeElement;
    const enabled = marks.toggle(kind, env.markId);
    if (kind === "pin") env.pinned = enabled;
    else env.favorite = enabled;
    decorate(env);
    render(favorites && !env.favorite ? null : env);
    if (env.controls.hidden) focusVisible();
    else if (env.controls.contains(focused)) focused.focus();
  }
  function actions(env) {
    return [
      { icon: "star", label: env.favorite ? "Remove favorite" : "Add favorite", run: () => toggle(env, "favorite") },
      { icon: "pin", label: env.pinned ? "Unpin from top" : "Pin to top", run: () => toggle(env, "pin") }
    ];
  }
  filter.onclick = () => { favorites = !favorites; page = 0; render(); };
  prev.onclick = () => { page--; render(); if (prev.disabled) next.focus(); };
  next.onclick = () => { page++; render(); if (next.disabled) prev.focus(); };
  size.onchange = () => {
    pageSize = marks.pageSize(scope, 5, size.value);
    page = 0;
    render(favorites && !active()?.favorite ? null : active());
  };
  jump.onclick = () => { render(active()); focusVisible(); };
  return { bind, render, order, actions, focusVisible };
};
