"use strict";
(() => {
  function bindDivider(handle, move, step) {
    let active;
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || active !== undefined) return;
      active = event.pointerId;
      handle.setPointerCapture(active);
      event.preventDefault();
    });
    handle.addEventListener("pointermove", event => {
      if (event.pointerId === active) move(event);
    });
    handle.addEventListener("lostpointercapture", event => {
      if (event.pointerId === active) active = undefined;
    });
    if (step) {
      handle.addEventListener("keydown", event => {
        const delta = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
        if (!delta) return;
        event.preventDefault();
        step(delta * 24);
      });
    }
  }

  function setOpen({ button, content, panel, divider }, open) {
    content.classList.toggle("viewer-open", open);
    panel.hidden = !open;
    divider.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    button.setAttribute("aria-pressed", String(open));
  }

  function bindViewerWidth(content, panel, divider, refit) {
    const resize = width => {
      const max = Math.max(260, content.clientWidth - 300);
      content.style.setProperty("--viewer-width", `${Math.round(Math.min(Math.max(width, 260), max))}px`);
      refit?.();
    };
    bindDivider(divider, event => resize(content.getBoundingClientRect().right - event.clientX),
      delta => resize(panel.getBoundingClientRect().width - delta));
  }

  // Terminal-path reveal shared by the local and SSH/Docker viewers.
  // The newest click wins. A click is also dropped when the user closes the viewer, switches
  // workspace/tab or picks another item (any change in intent()). List refreshes are not intent:
  // the tree is rendered again instead of silently losing the click.
  function revealGate() {
    let latest = 0;
    return intent => {
      const id = ++latest;
      let base = intent();
      const same = () => {
        const now = intent();
        return Object.keys(base).every(key => Object.is(base[key], now[key]));
      };
      return { current: () => id === latest && same(), rebase() { base = intent(); } };
    };
  }

  const within = (path, base) => !base || path === base || path.startsWith(base + "/");

  // Link parsing already removed line numbers and decoded file URIs.
  function fallbackFileName(path) {
    const name = path.replaceAll("\\", "/").replace(/\/+$/, "").split("/").at(-1).trim();
    return /^(?:\.{1,2}|[a-z]:)$/i.test(name) ? "" : window.wincmuxTerminalLinks.searchName(name);
  }

  // Folders to open and [parent, child] steps from the visible root down to `relative`.
  function planReveal(relative, directory, savedPaths, focus) {
    const savedRoot = savedPaths.filter(base => within(relative, base)).sort((a, b) => b.length - a.length)[0];
    const focusRoot = within(relative, focus) ? focus : "";
    const root = savedRoot ?? focusRoot;
    const open = directory && relative !== root ? [relative] : [];
    const steps = [];
    for (let item = relative; item !== root;) {
      const slash = item.lastIndexOf("/");
      const parent = slash < 0 ? "" : item.slice(0, slash);
      steps.push([parent, item]);
      if (parent !== root) open.push(parent);
      item = parent;
    }
    return { savedRoot, focusRoot, root, open, steps };
  }

  // render(first) -> { row, stale }; stale means a newer list replaced this render.
  // Resolves the row, or null when the click was superseded; throws when the row cannot be shown.
  async function renderReveal(ticket, render, failure, attempts = 3) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const { row, stale } = await render(attempt === 0);
      if (!ticket.current()) return null;
      if (row) return row;
      if (!stale) break;
    }
    throw Error(failure);
  }

  window.wincmuxViewerPanel = { setOpen, bindDivider, bindViewerWidth, revealGate, planReveal, renderReveal, within, fallbackFileName };
})();
