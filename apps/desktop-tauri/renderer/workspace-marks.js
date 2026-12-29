"use strict";
window.wincmuxWorkspaceMarks = (() => {
  const storageKey = (kind, id) => "wincmux.sidebar." + kind + "." + JSON.stringify(id);
  const has = (kind, id) => localStorage.getItem(storageKey(kind, id)) === "1";
  function toggle(kind, id) {
    const enabled = !has(kind, id);
    const key = storageKey(kind, id);
    if (enabled) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
    return enabled;
  }
  const sizes = [5, 15, 30, 50];
  function pageSize(scope, fallback, value) {
    const key = storageKey("pageSize", scope);
    if (sizes.includes(Number(value))) localStorage.setItem(key, String(value));
    const saved = Number(localStorage.getItem(key));
    return sizes.includes(saved) ? saved : fallback;
  }
  // Keep manual order (or the chosen sort) within each section.
  function pinnedFirst(rows, isPinned) {
    const pinned = [], rest = [];
    for (const row of rows) (isPinned(row) ? pinned : rest).push(row);
    return pinned.concat(rest);
  }
  return { has, toggle, pageSize, pinnedFirst, sizes };
})();
