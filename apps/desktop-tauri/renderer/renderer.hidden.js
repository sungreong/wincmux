const hiddenPaneHandlers = {
  restoreHiddenPane: async () => {},
  terminateHiddenPane: async () => {}
};

function hiddenPanesForWorkspace(workspaceId = state.selectedWorkspaceId) {
  if (!workspaceId) {
    return [];
  }
  return state.hiddenPanesByWorkspace[workspaceId] ?? [];
}

function hiddenSessionIdsForWorkspace(workspaceId = state.selectedWorkspaceId) {
  return new Set(hiddenPanesForWorkspace(workspaceId).map((item) => item.session_id));
}

function pushHiddenPaneItem(item) {
  if (!item?.workspace_id || !item?.session_id) {
    return;
  }
  const workspaceId = item.workspace_id;
  const rows = hiddenPanesForWorkspace(workspaceId).filter((row) => row.session_id !== item.session_id);
  rows.unshift(item);
  state.hiddenPanesByWorkspace[workspaceId] = rows;
  refreshHiddenPanesUi();
}

function removeHiddenPaneById(workspaceId, hiddenId) {
  if (!workspaceId || !hiddenId) {
    return null;
  }
  const rows = hiddenPanesForWorkspace(workspaceId);
  const index = rows.findIndex((row) => row.id === hiddenId);
  if (index < 0) {
    return null;
  }
  const [removed] = rows.splice(index, 1);
  state.hiddenPanesByWorkspace[workspaceId] = rows;
  refreshHiddenPanesUi();
  return removed;
}

function removeHiddenPaneBySessionId(workspaceId, sessionId) {
  if (!workspaceId || !sessionId) {
    return null;
  }
  const rows = hiddenPanesForWorkspace(workspaceId);
  const index = rows.findIndex((row) => row.session_id === sessionId);
  if (index < 0) {
    return null;
  }
  const [removed] = rows.splice(index, 1);
  state.hiddenPanesByWorkspace[workspaceId] = rows;
  refreshHiddenPanesUi();
  return removed;
}

function findHiddenPaneById(workspaceId, hiddenId) {
  if (!workspaceId || !hiddenId) {
    return null;
  }
  return hiddenPanesForWorkspace(workspaceId).find((row) => row.id === hiddenId) ?? null;
}

function clearHiddenPanesForWorkspace(workspaceId) {
  if (!workspaceId) {
    return;
  }
  delete state.hiddenPanesByWorkspace[workspaceId];
  refreshHiddenPanesUi();
}

function pruneHiddenPanesForWorkspace(workspaceId, runningSessionIds = new Set()) {
  if (!workspaceId) {
    return [];
  }
  const rows = hiddenPanesForWorkspace(workspaceId);
  const kept = [];
  const removed = [];
  for (const row of rows) {
    if (runningSessionIds.has(row.session_id)) {
      kept.push(row);
      continue;
    }
    removed.push(row);
  }
  state.hiddenPanesByWorkspace[workspaceId] = kept;
  if (removed.length > 0) {
    refreshHiddenPanesUi();
  }
  return removed;
}

function setHiddenPaneHandlers(handlers = {}) {
  if (typeof handlers.restoreHiddenPane === "function") {
    hiddenPaneHandlers.restoreHiddenPane = handlers.restoreHiddenPane;
  }
  if (typeof handlers.terminateHiddenPane === "function") {
    hiddenPaneHandlers.terminateHiddenPane = handlers.terminateHiddenPane;
  }
}

const { bindHiddenPaneUi, refreshHiddenPanesUi, closeHiddenPanesPopover } = window.wincmuxHiddenTerminalPicker({
  hiddenPanesBtn, hiddenPanesPopover, hiddenPaneHandlers, hiddenPanesForWorkspace,
  selected: () => state.selectedWorkspaceId,
  groupOf: row => paneGroupById(row.group_id) ?? groupForSession(row.session_id) ?? defaultPaneGroup(),
  label: setToolbarBtnLabel, report: error => setStatus(String(error), true)
});

globalThis.setHiddenPaneHandlers = setHiddenPaneHandlers;
globalThis.bindHiddenPaneUi = bindHiddenPaneUi;
globalThis.refreshHiddenPanesUi = refreshHiddenPanesUi;
globalThis.pruneHiddenPanesForWorkspace = pruneHiddenPanesForWorkspace;
globalThis.clearHiddenPanesForWorkspace = clearHiddenPanesForWorkspace;
globalThis.pushHiddenPaneItem = pushHiddenPaneItem;
globalThis.findHiddenPaneById = findHiddenPaneById;
globalThis.removeHiddenPaneById = removeHiddenPaneById;
globalThis.hiddenPanesForWorkspace = hiddenPanesForWorkspace;
globalThis.hiddenSessionIdsForWorkspace = hiddenSessionIdsForWorkspace;
globalThis.closeHiddenPanesPopover = closeHiddenPanesPopover;
