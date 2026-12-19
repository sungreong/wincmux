"use strict";

window.wincmuxRemoteDirectory = ({ el, button, guarded, rpc }) => {
  const dialog = el("directoryDialog"), list = el("directoryList");
  const search = el("browseFilter"), feedback = el("browseFeedback");
  const progress = el("browseProgress"), pick = el("browsePick");
  const t = window.wincmuxI18n.t;
  let currentPath, root;

  function filter() {
    if (!root || pick.disabled) return;
    const query = search.value.trim().toLowerCase();
    function visit(group, showChildren = false) {
      let found = false;
      for (const item of group.items) {
        const matches = item.name.includes(query);
        const descendant = item.children && visit(item.children, showChildren || matches);
        item.node.hidden = !showChildren && !descendant && !matches;
        found ||= !item.node.hidden;
        if (item.children) {
          item.children.node.hidden = !(item.expanded || (query && descendant && !matches && !showChildren));
          item.toggle.setAttribute("aria-expanded", String(!item.children.node.hidden));
        }
      }
      return found;
    }
    const found = visit(root);
    feedback.hidden = !query || found;
    if (!feedback.hidden) feedback.textContent = t("No matching folders.");
  }
  search.addEventListener("input", filter);

  function groupAt(path, depth) {
    const node = document.createElement("div");
    node.className = "directory-branch";
    node.style.setProperty("--indent", Math.min(depth, 8) * 14 + "px");
    return { node, path, depth, items: [] };
  }

  function addFolder(group, name) {
    const path = group.path.replace(/\/$/, "") + "/" + name;
    const node = document.createElement("div");
    const row = document.createElement("div");
    row.className = "directory-row";
    const toggle = button("", () => {
      if (item.children) {
        item.expanded = item.children.node.hidden;
        item.children.node.hidden = !item.expanded;
        toggle.setAttribute("aria-expanded", String(item.expanded));
        return;
      }
      item.children = groupAt(path, group.depth + 1);
      node.append(item.children.node);
      item.expanded = true;
      toggle.setAttribute("aria-expanded", "true");
      void load(item.children, 0);
    });
    const item = { node, toggle, name: name.toLowerCase(), expanded: false };
    toggle.className = "directory-toggle";
    toggle.title = t("{name} expand/collapse folder").replace("{name}", () => name);
    toggle.setAttribute("aria-label", toggle.title);
    toggle.setAttribute("aria-expanded", "false");
    toggle.innerHTML = paneIcon.expand;

    const open = button("", () => guarded(() => browse(path)));
    open.className = "directory-open";
    open.setAttribute("data-i18n-ignore", "");
    open.title = path;
    open.innerHTML = paneIcon.folder;
    const label = document.createElement("span");
    label.textContent = name;
    open.append(label);
    row.append(toggle, open);
    node.append(row);
    group.items.push(item);
    group.node.append(node);
  }

  async function load(group, page) {
    const initial = group === root && page === 0;
    const status = document.createElement("div");
    status.className = "directory-status";
    status.setAttribute("role", "status");
    status.textContent = t("Loading folders…");
    group.node.append(status);
    group.node.setAttribute("aria-busy", "true");
    let result;
    try {
      result = await rpc("browse", { path: group.path, page, container: el("container").value || null });
    } catch (error) {
      if (!dialog.open || !group.node.isConnected) return;
      status.textContent = String(error);
      status.append(button(t("Retry"), () => {
        status.remove();
        if (initial) guarded(() => browse(group.path));
        else void load(group, page);
      }));
      return;
    } finally {
      group.node.removeAttribute("aria-busy");
      if (initial && root === group) {
        list.removeAttribute("aria-busy");
        progress.hidden = true;
      }
    }
    if (!dialog.open || !group.node.isConnected) return;
    status.remove();
    group.path = result.path;
    if (initial) {
      currentPath = result.path;
      el("browsePath").textContent = el("browsePath").title = currentPath;
      pick.disabled = false;
      if (currentPath !== "/") {
        const parent = currentPath.slice(0, currentPath.lastIndexOf("/")) || "/";
        list.prepend(button(t("↑ Parent folder"), () => guarded(() => browse(parent))));
      }
    }
    for (const name of result.folders) addFolder(group, name);
    if (result.hasMore && page < 499) {
      const more = button(t("Load more"), () => {
        more.remove();
        void load(group, page + 1);
      });
      more.className = "directory-more";
      group.node.append(more);
    } else if (!group.items.length) {
      status.textContent = t("No subfolders.");
      group.node.append(status);
    }
    filter();
  }

  async function browse(path) {
    root = groupAt(path, 0);
    el("browsePath").textContent = el("browsePath").title = path;
    list.replaceChildren(root.node);
    list.scrollTop = 0;
    list.setAttribute("aria-busy", "true");
    search.value = "";
    pick.disabled = true;
    progress.hidden = false;
    feedback.hidden = true;
    if (!dialog.open) dialog.showModal();
    search.focus();
    await load(root, 0);
  }
  browse.path = () => currentPath;
  return browse;
};
