"use strict";
// 로컬·SSH·Docker pane 헤더가 함께 쓰는 고정 동작 설정과 폭 계산.
// 복사와 더보기는 항상 헤더에 있고, 나머지는 사용자가 고른 동작만 공간이 허락하는 만큼 앞에 둔다.
window.wincmuxPaneHeader = (() => {
  const KEY = "wincmux.paneHeader.pinned.v1";
  const EVENT = "wincmux:paneheaderchange";
  const actions = {
    quick: { label: "Quick command", icon: "quick" },
    fontDown: { label: "Decrease font size", icon: "fontDown", shortcut: "Ctrl+-" },
    fontUp: { label: "Increase font size", icon: "fontUp", shortcut: "Ctrl+=" },
    splitRight: { label: "Split right", icon: "splitRight", shortcut: "Ctrl+Alt+\\" },
    splitDown: { label: "Split down", icon: "splitDown", shortcut: "Ctrl+Alt+-" },
    movePane: { label: "Move terminal", icon: "movePane", shortcut: "Ctrl+Alt+P" },
    hidePane: { label: "Hide terminal (keep running)", icon: "hidePane", shortcut: "Ctrl+Alt+W" },
    find: { label: "Search terminal output", icon: "search", shortcut: "Ctrl+F" },
    closePane: { label: "Close Pane", icon: "closePane", shortcut: "Ctrl+Alt+Q" },
    files: { label: "File viewer", icon: "files" }
  };
  const tr = text => window.wincmuxI18n?.t(text) || text;
  const read = () => {
    try {
      const value = JSON.parse(localStorage.getItem(KEY) ?? '["quick"]');
      return Array.isArray(value) ? value.filter(id => typeof id === "string") : [];
    } catch { return []; }
  };
  let pinned = read();
  const pinnedIds = () => [...pinned];
  function save(ids) {
    pinned = [...new Set(ids)];
    try { localStorage.setItem(KEY, JSON.stringify(pinned)); } catch {}
    window.dispatchEvent(new CustomEvent(EVENT));
  }
  window.addEventListener("storage", event => {
    if (event.key !== KEY) return;
    pinned = read();
    window.dispatchEvent(new CustomEvent(EVENT));
  });

  // 제목에 최소 폭을 남기고 들어갈 수 있는 고정 버튼 수. 복사·더보기 자리는 항상 뺀다.
  function capacity(header, { item = 32, gap = 4, titleMin = 120, fixed = 2 } = {}) {
    const style = getComputedStyle(header);
    const width = header.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0);
    return Math.max(0, Math.floor((width - titleMin - gap - fixed * (item + gap)) / (item + gap)));
  }

  // 현재 폭에서 헤더에 둘 id 목록(선택한 순서대로, 넘치면 뒤쪽부터 더보기로 보낸다).
  function visible(ids, header, options) {
    const selected = ids.filter(id => pinned.includes(id));
    return selected.slice(0, capacity(header, options));
  }

  function menuHeading(dismiss, label = "Terminal actions", closeLabel = "Close menu") {
    const heading = document.createElement("div");
    heading.className = "pane-menu-heading";
    const title = document.createElement("strong");
    title.textContent = tr(label);
    const close = document.createElement("button");
    close.type = "button";
    close.title = tr(closeLabel);
    close.setAttribute("aria-label", close.title);
    close.innerHTML = paneIcon.close;
    close.onclick = dismiss;
    heading.append(title, close);
    return heading;
  }

  // Facts the header hides when narrow. Pass an empty text to remove the line; focus stays where it is.
  function setMenuContext(heading, trigger, text = "") {
    if (text) trigger?.setAttribute("aria-description", text);
    else trigger?.removeAttribute("aria-description");
    let context = heading?.querySelector(".pane-menu-context");
    if (!heading || !text) return context?.remove();
    if (!context) {
      context = document.createElement("small");
      context.className = "pane-menu-context";
      context.dataset.i18nIgnore = "";
      heading.insertBefore(context, heading.lastElementChild);
    }
    if (context.textContent !== text) context.textContent = text;
  }

  // "Docker · name" from the visible target label. Its title holds a path and is left out.
  function executionContext(target) {
    const name = target?.textContent.trim() ?? "";
    const kind = target?.dataset.environment ?? "";
    return kind && name && kind !== name ? `${kind} · ${name}` : name || kind;
  }

  let popover;
  let owner;
  let restoreFocus = false;
  function ensurePopover() {
    if (popover) return popover;
    popover = document.createElement("div");
    popover.className = "pane-pin-popover";
    popover.setAttribute("popover", "auto");
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", tr("Pinned header actions"));
    popover.addEventListener("keydown", event => {
      if (event.key === "Escape") restoreFocus = true;
    });
    popover.addEventListener("toggle", () => {
      if (popover.matches(":popover-open")) return;
      const anchor = owner;
      owner = null;
      anchor?.setAttribute("aria-expanded", "false");
      if (restoreFocus && anchor?.isConnected && anchor.getClientRects().length) anchor.focus({ preventScroll: true });
    });
    document.body.append(popover);
    return popover;
  }

  // items: [{id, label}] 현재 pane에서 고를 수 있는 동작. 체크 변경은 포커스를 옮기지 않고 즉시 저장한다.
  function openSettings(anchor, items) {
    const box = ensurePopover();
    if (box.matches(":popover-open")) box.hidePopover();
    owner = anchor;
    restoreFocus = false;
    const heading = menuHeading(() => { restoreFocus = true; box.hidePopover(); }, "Pinned header actions", "Close settings");
    const hint = document.createElement("small");
    hint.textContent = tr("Changes are saved immediately. Close remains in More even when pinned.");
    const rows = items.map(({ id, label, node }) => {
      const row = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = pinned.includes(id);
      input.addEventListener("change", () => save(input.checked ? [...pinned, id] : pinned.filter(value => value !== id)));
      const text = document.createElement("span");
      text.textContent = label;
      // 실제 툴바 버튼의 현재 SVG를 복제한다. 장식용이라 접근성 이름에서 제외한다.
      const source = node?.querySelector?.("svg");
      if (source) {
        const icon = source.cloneNode(true);
        icon.removeAttribute("id");
        icon.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
        icon.setAttribute("aria-hidden", "true");
        icon.setAttribute("focusable", "false");
        icon.classList.add("pane-pin-icon");
        row.append(input, icon, text);
      } else row.append(input, text);
      return row;
    });
    box.replaceChildren(heading, hint, ...rows);
    box.scrollTop = 0;
    anchor.setAttribute("aria-expanded", "true");
    box.showPopover({ source: anchor });
    window.wincmuxPlacePaneMenu(box, anchor, null, true);
    box.querySelector("input")?.focus({ preventScroll: true });
  }

  return { EVENT, menuHeading, setMenuContext, executionContext, actions, pinnedIds, save, capacity, visible, openSettings };
})();
