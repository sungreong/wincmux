"use strict";
window.wincmuxNotificationPanel = (() => {
  const remote = document.getElementById("workspaceAlertDialog");
  const panel = remote || document.getElementById("notificationPanel");
  panel.insertAdjacentHTML("beforeend", `
          <div id="activityPicker" class="activity-picker"><button type="button">Activity</button><button type="button">Alerts</button></div>
          <div id="activityList" class="activity-list" hidden></div>
          <div class="notif-actions">
            <button id="reminderPanelBtn" aria-label="예약 알림 등록 및 관리" title="예약 알림 등록 및 관리"><svg class="control-icon" data-pane-icon="clock" aria-hidden="true"></svg><span class="visually-hidden">＋ 예약</span></button>
            <button id="refreshUnreadBtn" title="Refresh notifications" aria-label="Refresh notifications"><svg class="control-icon" data-pane-icon="refresh" aria-hidden="true"></svg></button>
            <button id="${remote ? "clearWorkspaceAlerts" : "clearUnreadBtn"}" title="Mark all read" aria-label="Mark all read"><svg class="control-icon" data-pane-icon="readAll" aria-hidden="true"></svg></button>
            <button id="markLatestReadBtn" title="Mark unread notifications in the selected workspace as read">Read workspace</button>
          </div>
        <section id="noticeViews">
          <nav class="notice-view-tabs" aria-label="알림 보기">
            <button type="button" id="noticeGrouped" title="By workspace" aria-pressed="true">워크스페이스별</button>
            <button type="button" id="noticeTimeline" title="Timeline" aria-pressed="false">전체 이력</button>
          </nav>
          <ul id="${remote ? "workspaceAlertList" : "notificationList"}"></ul>
          <div id="noticeTimelineList" hidden></div>
        </section>
  `);
  const observer = new ResizeObserver(entries => {
    for (const { target } of entries) target.updatePreview();
  });
  customElements.define("history-preview", class extends HTMLElement {
    connectedCallback() {
      observer.observe(this);
      this.onclick = () => {
        if (!this.hasAttribute("aria-expanded")) return;
        this.setAttribute("aria-expanded", String(this.getAttribute("aria-expanded") !== "true"));
        this.updatePreview();
      };
      this.onkeydown = event => {
        if (!["Enter", " "].includes(event.key) || event.isComposing || event.keyCode === 229) return;
        // Plain text leaves these keys alone, except repeats of the press that just collapsed it.
        const held = event.repeat && this.heldKey === event.key;
        if (!this.hasAttribute("aria-expanded") && !held) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        this.heldKey = event.key;
        this.click();
      };
      this.onkeyup = () => { this.heldKey = null; };
      this.onblur = () => {
        this.heldKey = null;
        // A window losing focus also fires blur, but this element is still the one to return to.
        if (document.activeElement === this || this.hasAttribute("aria-expanded")) return;
        this.removeAttribute("tabindex");
      };
    }
    disconnectedCallback() { observer.unobserve(this); }
    updatePreview() {
      if (!this.clientWidth) return;
      const expanded = this.getAttribute("aria-expanded") === "true";
      if (!expanded && !Array.from(this.children).some(line => line.scrollHeight > line.clientHeight + 1 || line.scrollWidth > line.clientWidth + 1)) {
        for (const name of ["role","aria-expanded","title"]) this.removeAttribute(name);
        // Removing tabindex from the focused element would drop focus to the body; blur cleans it up.
        if (document.activeElement === this) this.tabIndex = -1;
        else this.removeAttribute("tabindex");
        return;
      }
      this.tabIndex = 0;
      this.setAttribute("role", "button");
      this.setAttribute("aria-expanded", String(expanded));
      this.title = window.wincmuxI18n.t(expanded ? "Collapse text" : "Show full text");
    }
  });
  function preview(...lines) {
    const content = document.createElement("history-preview");
    for (const line of lines) {
      const part = document.createElement("span");
      part.textContent = line;
      content.append(part);
    }
    return content;
  }
  const compact = matchMedia("(max-width: 900px)");
  const width = value => Math.max(240, Math.min(520, Number(value) || 280));
  function resize(current, apply) {
    const handle = document.getElementById("rightResizeHandle");
    handle.tabIndex = 0;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("aria-controls", panel.id);
    handle.setAttribute("aria-label", handle.title);
    handle.setAttribute("aria-valuemin", "240");
    handle.setAttribute("aria-valuemax", "520");
    let size = width(current);
    function change(next) {
      size = width(next);
      handle.setAttribute("aria-valuenow", String(size));
      apply(size);
    }
    function save() { localStorage.setItem("wincmux.rightWidth", String(size)); }
    change(size);
    handle.addEventListener("keydown", event => {
      const next = { ArrowLeft: size + 10, ArrowRight: size - 10, Home: 240, End: 520 }[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      change(next);
      save();
    });
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const start = size + event.clientX;
      handle.onpointermove = move => change(start - move.clientX);
      handle.onlostpointercapture = () => { handle.onpointermove = null; save(); };
    });
  }
  function shortcut(event) {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.isComposing ||
        event.defaultPrevented || document.querySelector("dialog:modal")) return false;
    const key = event.code || "Key" + event.key.toUpperCase();
    if (!["KeyN", "KeyH"].includes(key)) return false;
    const button = document.getElementById(key === "KeyN" ? (remote ? "workspaceAlerts" : "toggleNotificationPanelBtn")
      : key === "KeyH" ? (remote ? "hiddenRemotePanes" : "hiddenPanesBtn") : "");
    if (!button?.getClientRects().length) return false;
    event.preventDefault();
    if (!event.repeat) button.click();
    return true;
  }
  function workspaceLabel(button, name) {
    const t = window.wincmuxI18n.t;
    const action = document.createElement("span");
    action.textContent = name ? " · " + t("Read all") : t("Read workspace");
    const workspace = document.createElement("span");
    workspace.textContent = name || "";
    if (name) button.replaceChildren(workspace, action);
    else button.replaceChildren(action);
    button.title = button.textContent;
  }
  function leave() { if (compact.matches) remote?.close(); }
  return { compact, resize, shortcut, leave, width, preview, workspaceLabel };
})();
