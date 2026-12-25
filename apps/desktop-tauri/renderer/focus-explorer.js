"use strict";
// Docked file explorer for workspace focus windows. The host owns layout and data access;
// this module only renders the panel and never sends file contents on its own.
(() => {
  const MIN = 220, MAX = 720, DEFAULT = 320, KEEP = 320, STEP = 16, PAGE = 200;
  const MIME = "application/x-wincmux-path";

  window.createFocusExplorer = ({ root, trigger, request, attach, viewer, t = text => text, storageKey = "wincmux.focus.explorer" }) => {
    const make = (tag, props = {}, ...children) => {
      const node = Object.assign(document.createElement(tag), props);
      node.append(...children);
      return node;
    };
    const button = (label, icon, onclick, props = {}) => make("button", {
      type: "button", title: t(label), ariaLabel: t(label), textContent: icon, onclick, ...props
    });
    const saved = (() => { try { return JSON.parse(localStorage.getItem(storageKey) || "{}"); } catch { return {}; } })();
    const prefs = { side: saved.side === "left" ? "left" : "right", width: Number(saved.width) || DEFAULT };
    const store = () => { try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch {} };
    let open = false, tab = "files", path = "", page = 0, gitPage = 0, file = null, ticket = 0, viewing = false;

    root.classList.add("focus-explorer");
    root.hidden = true;
    root.setAttribute("aria-label", t("Workspace files"));
    if (!root.id) root.id = "explorer";
    trigger?.setAttribute("aria-controls", root.id);
    trigger?.setAttribute("aria-expanded", "false");

    const filesTab = make("button", { type: "button", role: "tab", textContent: t("Files"), id: "explorerFilesTab" });
    const gitTab = make("button", { type: "button", role: "tab", textContent: t("Changes"), id: "explorerGitTab" });
    const tabs = make("div", { role: "tablist", className: "fx-tabs" }, filesTab, gitTab);
    tabs.setAttribute("aria-label", t("Explorer view"));
    const side = button("Move panel to the other side", "⇄", () => setSide(prefs.side === "left" ? "right" : "left"));
    const dismiss = button("Close", "×", () => close(), { id: "dismiss" });
    const up = button("Parent folder", "↑", () => back(), { id: "up" });
    const location = make("span", { className: "fx-location" });
    const attachBtn = button("Insert path into message", "📎", () => file && insertReference(file.path), { hidden: true });

    const openBtn = button("Open file", "▤", () => file && showFile(file.path), { hidden: true });
    const listing = make("div", { id: "listing", role: "list", className: "fx-list" });
    const preview = make("div", { id: "preview", className: "fx-preview", hidden: true, tabIndex: -1 });
    const status = make("div", { className: "fx-status", role: "status" });
    const body = make("div", { className: "fx-body", role: "tabpanel" }, listing, preview);
    const handle = make("div", { className: "fx-handle", role: "separator", tabIndex: 0, title: t("Resize file panel") });
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("aria-label", t("Resize file panel"));
    handle.setAttribute("aria-valuemin", String(MIN));
    root.replaceChildren(
      handle,
      make("div", { className: "fx-head" }, tabs, side, dismiss),
      make("div", { className: "fx-nav" }, up, location, openBtn, attachBtn),
      body, status
    );
    for (const control of [listing, preview]) control.setAttribute("data-i18n-ignore", "");
    location.setAttribute("data-i18n-ignore", "");

    function limit() {
      const parent = root.parentElement?.clientWidth || window.innerWidth;
      return Math.max(MIN, Math.min(MAX, parent - KEEP));
    }
    function narrow() {
      return (root.parentElement?.clientWidth || window.innerWidth) < MIN + KEEP;
    }
    function layout() {
      const overlay = open && narrow();
      root.classList.toggle("fx-overlay", overlay);
      root.dataset.side = prefs.side;
      const width = Math.round(Math.min(Math.max(prefs.width, MIN), limit()));
      root.style.width = overlay ? "" : `${width}px`;
      if (overlay) {
        const rect = root.parentElement?.getBoundingClientRect() ?? { top: 0, height: window.innerHeight, left: 0, right: window.innerWidth };
        Object.assign(root.style, { top: `${rect.top}px`, height: `${rect.height}px`,
          left: prefs.side === "left" ? `${rect.left}px` : "", right: prefs.side === "right" ? `${window.innerWidth - rect.right}px` : "" });
      } else {
        Object.assign(root.style, { top: "", height: "", left: "", right: "" });
      }
      handle.hidden = overlay;
      handle.setAttribute("aria-valuemax", String(limit()));
      handle.setAttribute("aria-valuenow", String(width));
      side.textContent = prefs.side === "left" ? "⇥" : "⇤";
    }
    function setSide(next) {
      prefs.side = next;
      store();
      layout();
      side.focus();
    }
    function resize(width) {
      prefs.width = Math.round(Math.min(Math.max(width, MIN), limit()));
      store();
      layout();
    }
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const startX = event.clientX, start = root.getBoundingClientRect().width;
      const move = e => resize(start + (prefs.side === "left" ? e.clientX - startX : startX - e.clientX));
      const end = () => {
        handle.removeEventListener("pointermove", move);
        root.classList.remove("fx-dragging");
      };
      root.classList.add("fx-dragging");
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", end, { once: true });
      handle.addEventListener("pointercancel", end, { once: true });
    });
    handle.addEventListener("keydown", event => {
      const grow = prefs.side === "left" ? 1 : -1;
      const step = event.shiftKey ? STEP * 4 : STEP;
      const current = root.getBoundingClientRect().width;
      const next = { ArrowLeft: current - step * grow, ArrowRight: current + step * grow, Home: MIN, End: limit() }[event.key];
      if (next == null) return;
      event.preventDefault();
      resize(next);
    });
    new ResizeObserver(() => open && layout()).observe(root.parentElement ?? document.body);
    window.addEventListener("resize", () => open && layout());

    function busy(target, label) {
      target.setAttribute("aria-busy", "true");
      target.replaceChildren(make("div", { className: "fx-empty", textContent: t(label) }));
    }
    function failure(target, error, retry) {
      target.removeAttribute("aria-busy");
      target.replaceChildren(make("div", { className: "fx-empty fx-error", role: "alert", textContent: String(error?.message ?? error) }),
        button("Retry", t("Retry"), retry, { className: "fx-retry" }));
    }
    function leaveFile() {
      if (viewing && viewer?.canClose?.() === false) return false;
      if (viewing) viewer?.dispose?.();
      viewing = false;
      file = null;
      preview.hidden = true;
      preview.replaceChildren();
      listing.hidden = false;
      for (const control of [attachBtn, openBtn]) control.hidden = true;
      status.textContent = "";
      return true;
    }
    function selectTab(next, focus = false) {
      if (file && !leaveFile()) return;
      tab = next;
      for (const [control, id] of [[filesTab, "files"], [gitTab, "git"]]) {
        control.setAttribute("aria-selected", String(tab === id));
        control.tabIndex = tab === id ? 0 : -1;
      }
      body.setAttribute("aria-labelledby", tab === "files" ? filesTab.id : gitTab.id);
      void (tab === "files" ? list(path, page) : changes(gitPage));
      if (focus) (tab === "files" ? filesTab : gitTab).focus();
    }
    filesTab.onclick = () => selectTab("files");
    gitTab.onclick = () => selectTab("git");
    tabs.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      selectTab(event.key === "Home" ? "files" : event.key === "End" ? "git" : tab === "files" ? "git" : "files", true);
    });

    function row(label, detail, onOpen, target = null) {
      const main = make("button", { type: "button", className: "fx-open", title: target ?? label, onclick: onOpen },
        make("span", { className: "fx-name", textContent: label }));
      if (detail) main.prepend(make("span", { className: "fx-badge", textContent: detail }));
      const item = make("div", { role: "listitem", className: "fx-row" }, main);
      if (target) {
        item.draggable = true;
        item.dataset.path = target;
        item.addEventListener("dragstart", event => {
          event.dataTransfer.setData(MIME, target);
          event.dataTransfer.setData("text/plain", reference(target));
          event.dataTransfer.effectAllowed = "copy";
        });
        main.addEventListener("keydown", event => {
          if (event.key === "Enter" && event.shiftKey) {
            event.preventDefault();
            insertReference(target);
          }
        });
        item.append(button("Insert path into message", "📎", () => insertReference(target), { className: "fx-attach" }));
      }
      listing.append(item);
      return main;
    }
    function pager(previous, next) {
      if (!previous && !next) return;
      const nav = make("div", { className: "fx-pager" });
      if (previous) nav.append(button("Previous page", t("Previous page"), previous));
      if (next) nav.append(button("Next page", t("Next page"), next));
      listing.append(nav);
    }
    function setLocation(label) {
      location.textContent = label;
      location.title = label;
    }

    async function list(target = path, nextPage = 0) {
      const request_ = ++ticket;
      path = target;
      page = nextPage;
      up.disabled = !path;
      setLocation(path || t("Workspace root"));
      busy(listing, "Loading…");
      try {
        const result = await request({ op: "list", path, page });
        if (request_ !== ticket) return;
        listing.removeAttribute("aria-busy");
        listing.replaceChildren();
        const items = (result?.items ?? []).filter(item => typeof (item.relativePath ?? item.relative) === "string");
        const server = typeof result?.hasMore === "boolean";
        const shown = server ? items : items.slice(page * PAGE, page * PAGE + PAGE);
        for (const item of shown) {
          const target = item.relativePath ?? item.relative;
          const folder = item.directory || item.kind === "directory";
          const name = item.name || target.split("/").at(-1);
          if (folder) row(`${name}/`, "▸", () => leaveFile() && list(target, 0)).classList.add("fx-folder");
          else row(name, "", () => showFile(target), target);
        }
        if (!shown.length) listing.append(make("div", { className: "fx-empty", textContent: t("Empty folder") }));
        const more = server ? result.hasMore : items.length > (page + 1) * PAGE;
        pager(page > 0 && (() => list(path, page - 1)), more && (() => list(path, page + 1)));
        status.textContent = result?.truncated ? t("Some entries are not shown.") : "";
      } catch (error) {
        if (request_ === ticket) failure(listing, error, () => list(path, page));
      }
    }

    async function changes(nextPage = 0) {
      const request_ = ++ticket;
      gitPage = nextPage;
      up.disabled = true;
      setLocation(t("Git changes"));
      busy(listing, "Loading…");
      try {
        const result = await request({ op: "git", page: gitPage });
        if (request_ !== ticket) return;
        listing.removeAttribute("aria-busy");
        listing.replaceChildren();
        if (result?.branch) setLocation(`${t("Git changes")} · ${result.branch}`);
        for (const item of result?.items ?? []) {
          const sectionName = { staged: t("Staged"), unstaged: t("Unstaged"), untracked: t("Untracked") }[item.section] ?? item.section;
          const main = row(item.relativePath, item.status, () => showDiff(item), item.relativePath);
          main.title = `${item.relativePath} · ${sectionName}`;
          main.closest(".fx-row").dataset.state = item.status.includes("D") ? "deleted"
            : item.section === "untracked" || item.status.includes("A") ? "added" : "modified";
        }
        if (!result?.items?.length) listing.append(make("div", { className: "fx-empty", textContent: t("No changes") }));
        pager(gitPage > 0 && (() => changes(gitPage - 1)), result?.hasMore && (() => changes(gitPage + 1)));
      } catch (error) {
        if (request_ === ticket) failure(listing, error, () => changes(gitPage));
      }
    }

    function showDetail(target) {
      if (!leaveFile()) return false;
      file = { path: target };
      listing.hidden = true;
      preview.hidden = false;
      up.disabled = false;
      setLocation(target);
      for (const control of [attachBtn]) control.hidden = false;
      return true;
    }
    async function showFile(target) {
      if (!showDetail(target)) return;
      const request_ = ++ticket;
      busy(preview, "Loading…");
      try {
        const result = await request({ op: "preview", path: target });
        if (request_ !== ticket) return;
        preview.removeAttribute("aria-busy");
        preview.replaceChildren();
        if (viewer?.open) {
          viewing = true;
          await viewer.open(preview, target, result);
        } else {
          fallback(result);
        }
        preview.focus({ preventScroll: true });
      } catch (error) {
        if (request_ === ticket) failure(preview, error, () => showFile(target));
      }
    }
    async function showDiff(item) {
      if (item.section === "untracked") return showFile(item.relativePath);
      if (!showDetail(item.relativePath)) return;
      openBtn.hidden = item.status.includes("D");
      const request_ = ++ticket;
      busy(preview, "Loading…");
      try {
        const result = await request({ op: "diff", path: item.relativePath, section: item.section });
        if (request_ !== ticket) return;
        preview.removeAttribute("aria-busy");
        if (result?.kind !== "text") {
          preview.replaceChildren(make("div", { className: "fx-empty", textContent: t(result?.kind === "large" ? "Diff is too large to show." : "Diff unavailable") }));
          return;
        }
        const pre = make("pre", { className: "fx-diff" });
        for (const line of String(result.text).split("\n")) {
          const kind = line.startsWith("@@") ? "hunk" : line.startsWith("+") && !line.startsWith("+++") ? "add"
            : line.startsWith("-") && !line.startsWith("---") ? "del" : "";
          pre.append(make("span", { className: kind, textContent: `${line}\n` }));
        }
        preview.replaceChildren(pre);
        preview.focus({ preventScroll: true });
      } catch (error) {
        if (request_ === ticket) failure(preview, error, () => showDiff(item));
      }
    }
    function fallback(result) {
      if (result?.kind === "image" && result.dataUrl) {
        preview.append(make("img", { src: result.dataUrl, alt: file?.path ?? "" }));
      } else if (typeof result?.text === "string") {
        preview.append(make("pre", { textContent: result.text }));
      } else {
        preview.append(make("div", { className: "fx-empty", textContent: t(result?.kind === "large" ? "File is too large to preview." : "Text preview unavailable") }));
      }
    }

    function back() {
      if (file) {
        if (leaveFile()) void (tab === "files" ? list(path, page) : changes(gitPage));
        return;
      }
      if (tab === "files" && path) void list(path.split("/").slice(0, -1).join("/"), 0);
    }

    function reference(target) {
      return /[\s"']/u.test(target) ? JSON.stringify(target) : target;
    }
    function insertReference(target) {
      if(attach(target)!==false)status.textContent=t("Path inserted into message.");
    }
    const message = document.getElementById("message");
    message?.addEventListener("dragover", event => {
      if (!event.dataTransfer?.types.includes(MIME)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    });
    message?.addEventListener("drop", event => {
      const target = event.dataTransfer?.getData(MIME);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      insertReference(target);
    });

    root.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        if (file) back();
        else close();
        return;
      }
      if (event.altKey && event.key === "ArrowUp" && !up.disabled) {
        event.preventDefault();
        back();
        return;
      }
      if (!listing.contains(event.target) || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const rows = [...listing.querySelectorAll(".fx-open")];
      if (!rows.length) return;
      event.preventDefault();
      const index = rows.indexOf(event.target.closest(".fx-row")?.querySelector(".fx-open"));
      const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: rows.length - 1 }[event.key];
      rows[Math.max(0, Math.min(rows.length - 1, next))].focus();
    });

    function show() {
      open = true;
      root.hidden = false;
      trigger?.setAttribute("aria-expanded", "true");
      layout();
      if (!file) selectTab(tab);
      requestAnimationFrame(() => (root.querySelector(".fx-open") ?? (tab === "files" ? filesTab : gitTab)).focus());
    }
    function close() {
      if (!open) return true;
      if (!leaveFile()) return false;
      ticket++;
      open = false;
      root.hidden = true;
      root.classList.remove("fx-overlay");
      trigger?.setAttribute("aria-expanded", "false");
      if (root.contains(document.activeElement) || document.activeElement === document.body) trigger?.focus();
      return true;
    }
    function reset() {
      if (viewing && viewer?.canClose?.() === false) return false;
      if (viewing) viewer?.dispose?.();
      viewing = false;
      file = null;
      ticket++;
      path = "";
      page = 0;
      gitPage = 0;
      preview.hidden = true;
      preview.replaceChildren();
      listing.hidden = false;
      listing.replaceChildren();
      status.textContent = "";
      for (const control of [attachBtn, openBtn]) control.hidden = true;
      if (open) selectTab(tab);
    }

    selectTabState();
    function selectTabState() {
      filesTab.setAttribute("aria-selected", "true");
      gitTab.setAttribute("aria-selected", "false");
      gitTab.tabIndex = -1;
      body.setAttribute("aria-labelledby", filesTab.id);
    }
    layout();
    return {
      toggle: () => (open ? close() : (show(), true)),
      isOpen: () => open,
      canClose: () => !viewing || viewer?.canClose?.() !== false,
      reset
    };
  };
})();
