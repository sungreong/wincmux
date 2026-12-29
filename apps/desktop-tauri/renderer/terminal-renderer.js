(() => {
  const key = "wincmux.terminal.webgl";
  const live = new Map();
  let enabled = localStorage.getItem(key) === "1";

  function hiddenSaving() {
    return window.wincmuxPerformance?.saveHidden?.() !== false;
  }

  function isShown(entry) {
    if (typeof document !== "undefined" && document.hidden === true) return false;
    const el = entry.term.element;
    if (!el) return true;
    if (el.isConnected === false) return false;
    // checkVisibility() returns false for our own content-visibility:hidden.
    // Inspect the parent while suspended so that we can wake on a tab switch.
    const target = entry.sleeping && el.parentElement?.checkVisibility ? el.parentElement : el;
    if (typeof target.checkVisibility === "function") {
      try {
        return target.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
      } catch (error) {
        console.error(error);
      }
    }
    for (let node = el; node; node = node.parentElement) {
      if (node.hidden) return false;
      const style = node.style;
      if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    }
    return entry.intersecting !== false;
  }

  function sleeping(entry) {
    return !isShown(entry);
  }

  function pauseDrawing(entry) {
    if (entry.sleeping) return;
    entry.sleeping = true;
    const term = entry.term;
    if (term.options && "cursorBlink" in term.options) {
      entry.prevCursorBlink = term.options.cursorBlink;
      term.options.cursorBlink = false;
    }
    const style = term.element?.style;
    if (style) {
      entry.prevContentVisibility = style.contentVisibility;
      style.contentVisibility = "hidden";
    }
  }

  function resumeDrawing(entry) {
    if (!entry.sleeping) return;
    entry.sleeping = false;
    const term = entry.term;
    if (term.options && entry.prevCursorBlink !== undefined) {
      term.options.cursorBlink = entry.prevCursorBlink;
      entry.prevCursorBlink = undefined;
    }
    const style = term.element?.style;
    if (style) {
      style.contentVisibility = entry.prevContentVisibility ?? "";
      entry.prevContentVisibility = undefined;
    }
    const rows = Number(term.rows);
    if (typeof term.refresh === "function" && Number.isFinite(rows) && rows > 0) {
      try { term.refresh(0, rows - 1); } catch (error) { console.error(error); }
    }
  }

  function release(entry) {
    const addon = entry.addon;
    if (!addon) return;
    entry.addon = null;
    entry.lossListener?.dispose();
    entry.lossListener = null;
    const canvas = entry.term.element?.querySelector(".xterm-screen > canvas:not([class])");
    const gl = canvas?.getContext("webgl2");
    try {
      addon.dispose();
    } finally {
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }

  function attach(entry) {
    if (entry.addon) return;
    let addon;
    try {
      addon = new window.WebglAddon.WebglAddon();
      entry.term.loadAddon(addon);
      entry.addon = addon;
      entry.lossListener = addon.onContextLoss(() => {
        if (entry.addon !== addon) return;
        release(entry);
        entry.report("WebGL 화면 연결이 끊겨 기본 렌더러로 전환했습니다.");
      });
    } catch (error) {
      try { addon?.dispose(); } catch (disposeError) { console.error(disposeError); }
      entry.report(`WebGL을 사용할 수 없어 기본 렌더러로 표시합니다: ${error?.message ?? error}`);
    }
  }

  function apply(entry) {
    if (live.get(entry.term) !== entry) return;
    const hide = sleeping(entry);
    const pause = hide && hiddenSaving();
    if (pause) pauseDrawing(entry);
    else resumeDrawing(entry);
    if (!enabled || (hide && (window.wincmuxPerformance?.cleanup?.() ?? hiddenSaving()))) {
      release(entry);
      return;
    }
    if (!pause) attach(entry);
  }

  function unwatch(entry) {
    entry.io?.disconnect();
    entry.io = null;
    entry.mo?.disconnect();
    entry.mo = null;
    entry.watchRoot = null;
  }

  function watch(entry) {
    unwatch(entry);
    const el = entry.term.element;
    if (!el) return;
    entry.watchRoot = el.parentElement ?? el;
    if (typeof IntersectionObserver === "function") {
      entry.io = new IntersectionObserver(records => {
        const last = records[records.length - 1];
        entry.intersecting = last ? Boolean(last.isIntersecting && last.intersectionRatio > 0) : true;
        apply(entry);
      });
      try { entry.io.observe(el); } catch (error) { console.error(error); }
    }
    if (typeof MutationObserver === "function") {
      entry.mo = new MutationObserver(() => {
        if (live.get(entry.term) !== entry) return;
        if ((el.parentElement ?? el) !== entry.watchRoot) watch(entry);
        apply(entry);
      });
      const observe = node => {
        try {
          entry.mo.observe(node, { attributes: true, attributeFilter: ["hidden", "style", "class"] });
        } catch (error) { console.error(error); }
      };
      observe(el);
      for (let node = el.parentElement; node; node = node.parentElement) observe(node);
    }
  }

  function refreshControls() {
    const toggle = document.getElementById("terminalWebglEnabled");
    if (toggle) toggle.checked = enabled;
    const state = document.getElementById("terminalWebglState");
    if (state) state.textContent = enabled ? "켜짐" : "꺼짐";
  }

  function applyAll() {
    for (const entry of live.values()) apply(entry);
  }

  function update(value, save) {
    enabled = Boolean(value);
    if (save) localStorage.setItem(key, enabled ? "1" : "0");
    refreshControls();
    applyAll();
  }

  function sync() {
    const saved = localStorage.getItem(key) === "1";
    if (saved !== enabled) update(saved, false);
    else applyAll();
  }

  window.addEventListener("storage", event => {
    if (event.key === key) sync();
  });
  window.addEventListener("focus", sync);
  window.addEventListener("wincmux:performancechange", applyAll);
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", applyAll);
  }

  const dialog = document.getElementById("terminalRendererDialog");
  document.getElementById("terminalRendererSettingsBtn").addEventListener("click", () => {
    sync();
    dialog.showModal();
  });
  document.getElementById("terminalRendererClose").addEventListener("click", () => dialog.close());
  document.getElementById("terminalWebglEnabled").addEventListener("change", event => update(event.target.checked, true));
  refreshControls();

  window.wincmuxTerminalRenderer = {
    isEnabled: () => enabled,
    setEnabled: value => update(value, true),
    register(term, report) {
      const entry = {
        term, report, addon: null, lossListener: null,
        io: null, mo: null, watchRoot: null, intersecting: true,
        sleeping: false, prevCursorBlink: undefined, prevContentVisibility: undefined
      };
      if (live.has(term)) this.unregister(term);
      live.set(term, entry);
      watch(entry);
      apply(entry);
    },
    unregister(term) {
      const entry = live.get(term);
      if (!entry) return;
      live.delete(term);
      unwatch(entry);
      resumeDrawing(entry);
      release(entry);
    }
  };
})();
