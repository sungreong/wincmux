"use strict";
window.wincmuxDismissRemoteNotifications = ids => {
  if (ids.length) return window.__TAURI__.core.invoke("desktop_action", { action:"dismiss-notifications", params:{ ids } }).catch(() => {});
};
window.wincmuxRemoteAlerts = ({ request, localDocker, refreshActivity, currentWorkspace, focusTarget, reportError, isLive }) => {
  const el = id => document.getElementById(id);
  const { event } = window.__TAURI__;
  const prefix = `remote:${localDocker ? "docker" : "ssh"}:`;
  const dialog = el("workspaceAlertDialog");
  const toggle = el("workspaceAlerts");
  const panel = window.wincmuxNotificationPanel;
  const list = el("workspaceAlertList");
  const listeners = new Set();
  const opening = new Set();
  const actionLabel = row => notificationActionLabel(row, isLive(row));
  const dismiss = window.wincmuxDismissRemoteNotifications;
  const refreshTimeline = notificationTimeline(el("workspaceAlertList"),request,()=>items,dismiss,openNotice,actionLabel);
  const remoteGroup = notificationGroupList();
  let items = [];
  const updateNotices=window.wincmuxNoticeSummary({
    bell:toggle,list,show:()=>setOpen(true),open:openNotice,live:isLive,
    resolve:row=>({sessionId:row.session_id,paneId:row.pane_id})
  });
  let generation = 0;
  let timer;

  async function openNotice(row) {
    if (opening.has(row.id)) return;
    opening.add(row.id);
    panel.leave();
    try {
      const { notification } = await request("alert-get", { notification_id: row.id });
      await focusTarget(notification);
      await request("alert-read", { notification_id: row.id });
      dismiss([row.id]);
    } catch (error) {
      reportError(error);
      window.wincmuxToast.show(error, "warning");
    } finally {
      opening.delete(row.id);
      schedule();
    }
  }

  function render() {
    void refreshTimeline();
    const expanded = new Set([...list.querySelectorAll("details[open]")].map(node => node.parentElement.dataset.notificationId));
    updateWorkspaceButton();
    list.replaceChildren();
    el("clearWorkspaceAlerts").disabled = !items.length;
    if (!items.length) {
      const empty = document.createElement("li");
      empty.className = "notif-empty";
      empty.textContent = window.wincmuxI18n.t("No unread notifications");
      list.append(empty);
    }
    const groups = new Map();
    for (const item of items) {
      const id = item.workspace_id;
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(item);
    }
    for (const [id,rows] of groups) {
      const group = remoteGroup(id, rows[0].workspace_name || id, rows, refreshTimeline.hide);
      list.append(group.section);
      for (const item of rows) {
        const entry = notificationItem(item, new Date(item.created_at).toLocaleString(), expanded, actionLabel, refreshTimeline.hide);
        entry.querySelector(".notif-open").onclick = () => void openNotice(item);
        group.list.append(entry);
      }
    }
  }

  function updateWorkspaceButton() {
    const button = el("markLatestReadBtn");
    const row = items.find(item => item.workspace_id === currentWorkspace());
    panel.workspaceLabel(button, row?.workspace_name);
    button.disabled = !row;
  }
  async function markWorkspace(id) {
    const ids = items.filter(row => row.workspace_id === id).map(row => row.id);
    try {
      await markNoticeIds(ids, request, dismiss);
      await refresh();
    } catch (error) { reportError(error); }
  }
  list.addEventListener("click", event => {
    const button = event.target.closest(".notif-group-mark");
    if (button) void markWorkspace(button.dataset.workspaceId);
  });
  el("markLatestReadBtn").onclick = () => void markWorkspace(currentWorkspace());
  el("refreshUnreadBtn").onclick = () => void refresh().catch(reportError);
  window.addEventListener("wincmux:workspace-selected", updateWorkspaceButton);

  function updateCount() {
    const count = items.length + window.wincmuxErrors.count;
    el("workspaceAlertCount").textContent = count > 99 ? "99+" : String(count);
    el("workspaceAlertCount").hidden = !count;
    toggle.setAttribute("aria-label", count ? `읽지 않은 알림 ${count}개` : "알림");
  }
  window.wincmuxErrors.subscribe(updateCount);
  updateCount();

  async function refresh() {
    const requestId = ++generation;
    const result = await request("alert-list");
    if (requestId !== generation) return;
    items = result.items;
    updateNotices(items);
    updateCount();
    if (dialog.open) render();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh().catch(error => { if (dialog.open) reportError(error); }), 80);
  }

  async function takeAlert() {
    const row = await request("take-alert");
    if (row?.id) await openNotice(row);
  }

  const key = prefix + "alerts-open";
  panel.resize(localStorage.getItem("wincmux.rightWidth"), size => {
    dialog.parentElement.style.setProperty("--right-panel-width", size + "px");
  });
  function syncPanel() {
    toggle.setAttribute("aria-expanded", String(dialog.open));
    toggle.setAttribute("aria-pressed", String(dialog.open));
  }
  let compact = panel.compact.matches;
  function setOpen(open, remember = true) {
    compact = panel.compact.matches;
    if (remember && !panel.compact.matches) localStorage.setItem(key, open ? "1" : "0");
    if (!open) dialog.close();
    else if (!dialog.open) {
      const previous = document.activeElement;
      dialog.show();
      previous?.focus({preventScroll:true});
      refreshActivity();
      if (window.wincmuxErrors.count) window.wincmuxErrors.open();
      render();
      void refresh().catch(reportError);
    }
    syncPanel();
  }
  toggle.addEventListener("click", () => setOpen(!dialog.open));
  dialog.addEventListener("close", syncPanel);
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && !document.querySelector("dialog:modal")) {
      event.preventDefault();
      setOpen(false);
      toggle.focus();
    }
  });
  document.addEventListener("keydown", panel.shortcut);
  el("closeWorkspaceAlerts").onclick = () => setOpen(false);
  const restore = () => setOpen(!panel.compact.matches && localStorage.getItem(key) === "1", false);
  panel.compact.addEventListener("change", () => { if (compact !== panel.compact.matches) restore(); });
  queueMicrotask(restore);
  el("clearWorkspaceAlerts").addEventListener("click", async () => {
    const ids = items.map(item => item.id);
    el("clearWorkspaceAlerts").disabled = true;
    try {
      await request("alert-clear");
      dismiss(ids);
      await refresh();
    } catch (error) {
      reportError(error);
      el("clearWorkspaceAlerts").disabled = !items.length;
    }
  });
  void event.listen("wincmux-notify", ({ payload }) => {
    if (payload.method === "notify.created" && !payload.params?.notification?.workspace_id?.startsWith(prefix)) return;
    if (payload.method === "notify.created" && payload.params?.notification?.kind === "task_done") window.dispatchEvent(new Event("wincmux:task-completed"));
    if (["notify.history_changed","notify.read_changed"].includes(payload.method)) window.dispatchEvent(new Event("wincmux:task-history-changed"));
    for (const notify of listeners) notify(payload);
    if (["notify.created", "notify.read_changed", "notify.history_changed"].includes(payload.method)) schedule();
  }).catch(reportError);
  void event.listen("wincmux-remote-alert", () => void takeAlert().catch(reportError))
    .then(takeAlert).catch(reportError);
  window.addEventListener("focus", schedule);
  schedule();
  return handler => listeners.add(handler);
};
