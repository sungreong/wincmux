"use strict";
(() => {
  // Both pane menus live in the top layer, outside the clipping pane.
  window.wincmuxPlacePaneMenu = (menu, anchor, pointer = null, alignEnd = false) => {
    const events = new AbortController();
    const { signal } = events;
    function place() {
      if (!anchor.getClientRects().length) return menu.hidePopover();
      const rect = anchor.getBoundingClientRect();
      const x = pointer ? pointer.clientX : alignEnd ? rect.right - menu.offsetWidth : rect.left;
      const top = pointer ? pointer.clientY : rect.top - 4;
      const bottom = pointer ? pointer.clientY : rect.bottom + 4;
      const below = innerHeight - bottom - 6;
      const above = top - 6;
      menu.style.maxHeight = "";
      const flip = menu.offsetHeight > below && above > below;
      const available = flip ? above : below;
      if (available >= 64) menu.style.maxHeight = available + "px";
      const y = flip ? top - menu.offsetHeight : bottom;
      menu.style.left = Math.max(6, Math.min(x, innerWidth - menu.offsetWidth - 6)) + "px";
      menu.style.top = Math.max(6, Math.min(y, innerHeight - menu.offsetHeight - 6)) + "px";
    }
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    menu.addEventListener("beforetoggle", event => {
      if (event.newState === "closed") {
        events.abort();
        observer.disconnect();
      }
    }, { signal });
    window.addEventListener("resize", place, { signal });
    document.addEventListener("scroll", event => {
      if (!menu.contains(event.target)) place();
    }, { capture: true, signal });
    place();
  };

  function metadata(storageKey) {
    let entries = {};
    try {
      if (storageKey) entries = JSON.parse(localStorage.getItem(storageKey)) || {};
    } catch { /* An unreadable entry has no activity history. */ }
    let timer;
    function save() {
      clearTimeout(timer);
      try { localStorage.setItem(storageKey, JSON.stringify(entries)); } catch { /* Keep the in-memory values. */ }
    }
    if (storageKey) window.addEventListener("pagehide", save);
    function forget(id) {
      if (!Object.hasOwn(entries, id)) return;
      delete entries[id];
      if (storageKey) save();
    }
    return {
      get: id => entries[id] ?? {},
      use(id) {
        entries[id] = { ...entries[id], usedAt: Date.now() };
        if (storageKey && !timer) timer = setTimeout(() => { timer = null; save(); }, 750);
      },
      toggle(id) {
        entries[id] = { ...entries[id], favorite: !entries[id]?.favorite };
        if (storageKey) save();
      },
      transfer(from, to) {
        if (from === to || !Object.hasOwn(entries, from)) return;
        entries[to] = entries[from];
        forget(from);
      },
      forget
    };
  }

  const t = text => window.wincmuxI18n.t(text);
  const formatted = (text, value) => t(text.replace(/\{(?:count|name)\}/g, () => value));
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  function button(label, run, className) {
    const node = element("button", className, label);
    node.type = "button";
    node.addEventListener("click", run);
    return node;
  }

  function setActionContent(control, label, iconHtml, shortcut) {
    const icon = element("span", "pane-btn-icon-svg");
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = iconHtml;
    control.dataset.hasIcon = "1";
    control.replaceChildren(icon, element("span", "pane-btn-label", label));
    if (shortcut) {
      control.dataset.shortcut = shortcut;
      control.append(element("span", "pane-btn-shortcut", shortcut));
    }
  }

  const menu = element("div", "terminal-context-menu");
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Terminal actions");
  document.body.append(menu);
  let menuTrigger;
  menu.addEventListener("toggle", () => {
    if (menu.matches(":popover-open")) return;
    menuTrigger?.setAttribute("aria-expanded", "false");
    menuTrigger = null;
  });
  menu.addEventListener("keydown", event => {
    if (event.key === "Escape" && menuTrigger && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      event.stopPropagation();
      const trigger = menuTrigger;
      menu.hidePopover();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
      return;
    }
    const items = [...menu.querySelectorAll("button:enabled")];
    const index = items.indexOf(document.activeElement);
    const next = { ArrowDown: (index + 1) % items.length, ArrowUp: (index - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  });
  function bindMenu(surface, anchor, actions, trigger) {
    anchor.setAttribute("aria-haspopup", "menu");
    anchor.setAttribute("aria-keyshortcuts", "Shift+F10");
    function show(event, atPointer, source = anchor) {
      event.preventDefault();
      event.stopPropagation();
      if (menu.matches(":popover-open")) {
        menu.hidePopover();
        if (source === trigger && menuTrigger === trigger) return;
      }
      const items = actions().filter(Boolean);
      if (!items.length) return;
      menuTrigger?.setAttribute("aria-expanded", "false");
      menuTrigger = source === trigger ? trigger : null;
      menu.replaceChildren(...items.map(({ label, run, disabled, danger, icon, shortcut }) => {
        const item = button(label, () => {
          menu.hidePopover();
          if (source.isConnected) source.focus({ preventScroll: true });
          run();
        }, danger ? "terminal-danger" : "");
        if (icon) {
          item.dataset.action = icon;
          setActionContent(item, t(label), paneIcon[icon], shortcut);
        }
        item.setAttribute("role", "menuitem");
        item.disabled = Boolean(disabled);
        return item;
      }));
      if (source === trigger && source?.dataset.action === "more" && source.closest(".remote-pane-actions") && window.wincmuxPaneHeader) {
        const heading = window.wincmuxPaneHeader.menuHeading(() => {
          menu.hidePopover();
          source.focus({preventScroll:true});
        });
        heading.querySelector("button").setAttribute("role","menuitem");
        const target = source.closest(".remote-pane-actions").parentElement?.querySelector(".pane-execution-target");
        window.wincmuxPaneHeader.setMenuContext(heading, source, window.wincmuxPaneHeader.executionContext(target));
        menu.prepend(heading);
      }
      menu.showPopover({ source });
      menu.scrollTop = 0;
      menuTrigger?.setAttribute("aria-expanded", "true");
      window.wincmuxPlacePaneMenu(menu, source, atPointer ? event : null, source === trigger);
      const sticky = menu.querySelector(".pane-menu-heading");
      menu.style.scrollPaddingTop = sticky ? `${sticky.offsetHeight + 4}px` : "";
      menu.querySelector(":scope > button:enabled")?.focus({ preventScroll: true });
    }
    surface.addEventListener("contextmenu", event => show(event, event.clientX !== 0 || event.clientY !== 0));
    anchor.addEventListener("keydown", event => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) show(event, false);
    });
    if (trigger) {
      trigger.setAttribute("aria-haspopup", "menu");
      trigger.setAttribute("aria-expanded", "false");
      trigger.addEventListener("click", event => show(event, false, trigger));
      trigger.addEventListener("keydown", event => {
        if (event.key === "ArrowDown") show(event, false, trigger);
      });
    }
  }

  const dialog = element("dialog", "terminal-management");
  dialog.setAttribute("aria-labelledby", "terminalManagementTitle");
  dialog.innerHTML = `
    <h2 id="terminalManagementTitle">Manage terminals</h2>
    <p class="terminal-management-scope" data-i18n-ignore></p>
    <div class="terminal-management-tools">
      <input type="search" aria-label="Search terminals" placeholder="Search terminals" autofocus>
      <select aria-label="Filter terminals">
        <option value="all">All terminals</option>
        <option value="favorites">Favorites only</option>
        <option value="ended">Ended or empty</option>
        <option value="hidden">Hidden terminals</option>
      </select>
      <select aria-label="Sort terminals">
        <option value="oldest">Last used · oldest first</option>
        <option value="latest">Last used · newest first</option>
        <option value="started">Started · oldest first</option>
        <option value="name">Terminal order</option>
      </select>
    </div>
    <div class="terminal-management-selection">
      <button type="button" data-select>Select shown except favorites</button>
      <button type="button" data-clear>Clear selection</button>
    </div>
    <p class="terminal-management-warning" hidden></p>
    <ul class="terminal-management-list" aria-label="Terminals"></ul>
    <p class="terminal-management-error" role="alert" hidden></p>
    <div class="terminal-management-move" hidden>
      <label><span>Destination group</span><select aria-label="Destination group" data-move-group></select></label>
      <button type="button" data-move>Move selected terminals</button>
    </div>
    <footer>
      <span role="status" class="terminal-management-count"></span>
      <button type="button" data-cancel>Cancel</button>
      <button type="button" data-review>Review closure</button>
      <button type="button" data-confirm class="terminal-danger" hidden>Close selected terminals</button>
    </footer>`;
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  const query = find("input");
  const [filter, sort] = dialog.querySelectorAll("select");
  const list = find("ul");
  const count = find("[role=status]");
  const warning = find(".terminal-management-warning");
  const error = find(".terminal-management-error");
  const moveBar = find(".terminal-management-move");
  const destination = find("[data-move-group]");
  const move = find("[data-move]");
  const [select, clear, cancel, review, confirm] = ["select", "clear", "cancel", "review", "confirm"].map(name => find(`[data-${name}]`));
  let context, reviewed;
  let pending = false;
  let shown = [];
  const selection = new Map();

  function matches(row) {
    const needle = query.value.trim().toLocaleLowerCase();
    if (needle && ![row.name, row.group, row.detail].some(value => value?.toLocaleLowerCase().includes(needle))) return false;
    return filter.value === "all" || (filter.value === "favorites" && row.favorite)
      || (filter.value === "ended" && !row.running) || (filter.value === "hidden" && row.hidden);
  }

  function sorted(rows) {
    if (sort.value === "name") return rows;
    const key = sort.value === "started" ? "startedAt" : "usedAt";
    const direction = sort.value === "latest" ? -1 : 1;
    return rows.sort((a, b) => {
      if (!a[key] || !b[key]) return Number(!a[key]) - Number(!b[key]);
      return direction * (a[key] - b[key]);
    });
  }

  function rowElement(row, isReview) {
    const item = element("li", "terminal-management-row");
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.checked = selection.has(row.id);
    checkbox.hidden = isReview;
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selection.set(row.id, row.version);
      else selection.delete(row.id);
      updateControls();
    });
    const label = element(isReview ? "div" : "label", "terminal-management-label");
    const description = element("span", "terminal-management-description");
    const title = element("strong", "", row.name);
    title.title = row.name;
    const detail = element("span", "terminal-management-detail");
    const identity = [row.group, row.detail].filter(Boolean).join(" · ");
    const state = [row.running ? "Running" : row.ended ? "Ended" : "Empty", row.hidden ? "Hidden" : ""].filter(Boolean).map(t).join(" · ");
    detail.textContent = [identity, state].filter(Boolean).join(" · ");
    detail.title = detail.textContent;
    const date = value => new Date(value).toLocaleString(document.documentElement.lang, { dateStyle: "short", timeStyle: "short" });
    const time = element("span", "terminal-management-time", row.usedAt ? formatted("Last used {name}", date(row.usedAt))
      : row.startedAt ? formatted("Started {name}", date(row.startedAt)) : t("No activity recorded"));
    description.append(title, detail);
    label.append(checkbox, description, time);
    item.append(label);
    if (!isReview) {
      const star = button(row.favorite ? "★" : "☆", () => {
        context.toggle(row);
        if (!row.favorite) selection.delete(row.id);
        render();
        list.querySelectorAll(".terminal-management-star")[shown.findIndex(item => item.id === row.id)]?.focus();
        if (!list.contains(document.activeElement)) filter.focus();
      }, "terminal-management-star");
      star.title = row.favorite ? "Remove favorite" : "Add favorite";
      star.setAttribute("aria-label", star.title);
      star.setAttribute("aria-pressed", String(Boolean(row.favorite)));
      item.append(star);
    } else if (row.favorite) {
      const star = element("span", "terminal-management-star", "★");
      star.title = "Favorite terminal";
      item.append(star);
    }
    return item;
  }

  function updateControls() {
    count.textContent = formatted("{count} terminals selected", selection.size);
    select.disabled = !shown.some(row => !row.favorite && !selection.has(row.id));
    clear.disabled = !selection.size;
    review.disabled = pending || !selection.size;
    const rows = context.move ? context.list().filter(row => selection.has(row.id) && selection.get(row.id) === row.version) : [];
    const hasMovableSelection = rows.length && rows.length === selection.size && rows.every(row => row.movable);
    const groups = context.groups?.() ?? [];
    const allowed = hasMovableSelection ? groups.filter(group => rows.some(row => row.groupId !== group.id)) : [];
    const previous = destination.value;
    destination.replaceChildren(new Option(t("Select destination group"), ""),
      ...allowed.map(group => {
        const option = new Option(group.name, group.id);
        option.dataset.i18nIgnore = "";
        return option;
      }));
    destination.value = allowed.some(group => group.id === previous) ? previous : allowed.length === 1 ? allowed[0].id : "";
    moveBar.hidden = Boolean(reviewed) || !context.move || groups.length < 2;
    destination.disabled = pending || !allowed.length;
    move.disabled = pending || !destination.value;
    move.title = rows.length && !hasMovableSelection ? t("Select visible terminals that have finished starting.") : "";
  }

  function render() {
    const rows = context.list();
    const current = new Map(rows.map(row => [row.id, row.version]));
    for (const [id, version] of selection) {
      if (!current.has(id) || current.get(id) !== version) selection.delete(id);
    }
    const isReview = Boolean(reviewed);
    shown = sorted(rows.filter(isReview ? row => selection.has(row.id) : matches));
    list.replaceChildren(...shown.map(row => rowElement(row, isReview)));
    if (!shown.length) list.append(element("li", "terminal-management-empty", "No matching terminals"));
    find(".terminal-management-tools").hidden = find(".terminal-management-selection").hidden = isReview;
    warning.hidden = !isReview;
    warning.textContent = isReview ? context.warning : "";
    review.hidden = isReview;
    confirm.hidden = !isReview;
    confirm.disabled = !shown.length || pending;
    cancel.textContent = isReview ? "Back" : "Cancel";
    updateControls();
  }

  for (const control of [query, filter, sort]) control.addEventListener(control === query ? "input" : "change", render);
  select.addEventListener("click", () => {
    for (const row of shown) if (!row.favorite) selection.set(row.id, row.version);
    render();
    (review.disabled ? clear : review).focus();
  });
  clear.addEventListener("click", () => { selection.clear(); render(); query.focus(); });
  review.addEventListener("click", () => {
    render();
    if (!selection.size) { query.focus(); return; }
    reviewed = new Map(selection);
    error.hidden = true;
    render();
    cancel.focus();
  });
  cancel.addEventListener("click", () => {
    if (!reviewed) { dialog.close(); return; }
    reviewed = null;
    render();
    review.focus();
  });
  dialog.addEventListener("cancel", event => { if (pending) event.preventDefault(); });
  destination.addEventListener("change", () => { move.disabled = !destination.value || pending; });
  move.addEventListener("click", async () => {
    const target = destination.value;
    const rows = context.list().filter(row => selection.has(row.id) && selection.get(row.id) === row.version);
    if (!target || !rows.length || selection.size !== rows.length || rows.some(row => !row.movable)) {
      error.textContent = t("The terminal list changed. Review the selection again.");
      error.hidden = false;
      render();
      return;
    }
    const moving = rows.filter(row => row.groupId !== target);
    pending = cancel.disabled = true;
    updateControls();
    try {
      await context.move(moving, target);
      dialog.close();
      context.report?.(formatted("{count} terminals moved", moving.length));
    } catch (cause) {
      error.textContent = t(String(cause?.message ?? cause));
      error.hidden = false;
    } finally {
      pending = cancel.disabled = false;
      if (dialog.open) render();
    }
  });
  confirm.addEventListener("click", async () => {
    const rows = context.list().filter(row => reviewed.has(row.id) && reviewed.get(row.id) === row.version);
    pending = confirm.disabled = cancel.disabled = true;
    try {
      if (rows.length !== reviewed.size) throw new Error("The terminal list changed. Review the selection again.");
      await context.close(rows);
      dialog.close();
      context.report?.(formatted("{count} terminals closed", rows.length));
    } catch (cause) {
      reviewed = null;
      render();
      error.textContent = t(String(cause?.message ?? cause));
      error.hidden = false;
      query.focus();
    } finally {
      pending = cancel.disabled = false;
      if (dialog.open) updateControls();
    }
  });

  function open(options, initial) {
    if (dialog.open) return;
    context = options;
    reviewed = null;
    query.value = "";
    filter.value = "all";
    sort.value = "oldest";
    destination.value = "";
    selection.clear();
    for (const row of options.list()) {
      if (initial === "all" || (initial === "unstarred" && !row.favorite) || row.id === initial) selection.set(row.id, row.version);
    }
    find(".terminal-management-scope").textContent = options.name;
    error.hidden = true;
    render();
    dialog.showModal();
  }

  window.wincmuxTerminalManagement = { metadata, bindMenu, open, setActionContent };
})();
