"use strict";
window.wincmuxRemoteAlerts = ({ request, localDocker, focusTarget, reportError, isLive }) => {
  const el = id => document.getElementById(id);
  const { core, event } = window.__TAURI__;
  const prefix = `remote:${localDocker ? "docker" : "ssh"}:`;
  const dialog = el("workspaceAlertDialog");
  const toggle = el("workspaceAlerts");
  const listeners = new Set();
  const opening = new Set();
  const actionLabel = row => notificationActionLabel(row, isLive(row));
  const refreshTimeline = notificationTimeline(el("workspaceAlertList"),request,()=>items,dismiss,openNotice,actionLabel);
  const remoteGroup = notificationGroupList();
  let items = [];
  let generation = 0;
  let timer;

  function dismiss(ids) {
    if (ids.length) void core.invoke("desktop_action", { action:"dismiss-notifications", params:{ ids } }).catch(() => {});
  }

  async function openNotice(row) {
    if (opening.has(row.id)) return;
    opening.add(row.id);
    dialog.close();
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
    const list = el("workspaceAlertList");
    list.replaceChildren();
    el("clearWorkspaceAlerts").disabled = !items.length;
    if (!items.length) {
      const empty = document.createElement("p");
      empty.textContent = "읽지 않은 알림이 없습니다.";
      list.append(empty);
    }
    const groups = new Map();
    for (const item of items) {
      const id = item.workspace_id;
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(item);
    }
    for (const [id,rows] of groups) {
      const group = remoteGroup(id,rows[0].workspace_name || id,rows,false);
      list.append(group.section);
      for (const item of rows) group.list.append(notice(item));
    }
  }

  function notice(item) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "workspace-alert-row";
      const title = document.createElement("strong");
      title.textContent = { task_done:"작업 완료", assistant_prompt:"입력 필요", agent_error:"작업 오류" }[item.kind] ?? item.title;
      const meta = document.createElement("small");
      meta.textContent = new Date(item.created_at).toLocaleString();
      card.append(title, meta);
      if (item.body && item.source_kind !== "osc7501") {
        const body = document.createElement("span");
        body.textContent = item.body;
        card.append(body);
      }
      const action = document.createElement("span");
      action.textContent = window.wincmuxI18n.t(actionLabel(item));
      card.append(action);
      card.addEventListener("click", () => void openNotice(item));
      return card;
  }

  async function refresh() {
    const requestId = ++generation;
    const result = await request("alert-list");
    if (requestId !== generation) return;
    items = result.items;
    el("workspaceAlertCount").textContent = items.length > 99 ? "99+" : String(items.length);
    el("workspaceAlertCount").hidden = !items.length;
    toggle.setAttribute("aria-label", items.length ? `읽지 않은 알림 ${items.length}개` : "알림");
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

  toggle.addEventListener("click", () => {
    dialog.showModal();
    render();
    void refresh().catch(reportError);
  });
  el("closeWorkspaceAlerts").addEventListener("click", () => dialog.close());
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
    for (const notify of listeners) notify(payload);
    if (payload.method === "notify.created" || payload.method === "notify.read_changed") schedule();
  }).catch(reportError);
  void event.listen("wincmux-remote-alert", () => void takeAlert().catch(reportError))
    .then(takeAlert).catch(reportError);
  window.addEventListener("focus", schedule);
  schedule();
  return handler => listeners.add(handler);
};
