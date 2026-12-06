"use strict";

// The inactive workspace has no mounted terminal DOM. Resolve its layout and
// session bindings in that workspace's scope without selecting it.
function teamStructureCache(rpc) {
  const spaces = new Map();
  return {
    invalidate(id) { if (id) spaces.delete(id); else spaces.clear(); },
    read(workspaceId) {
      if (!spaces.has(workspaceId)) {
        const params = { workspace_id:workspaceId };
        const request = Promise.all(["layout.list","pane.session.bindings","group.list","session.group.list","hidden.list","session.list"].map(method => rpc(method,params)));
        spaces.set(workspaceId,request);
        request.catch(() => { if (spaces.get(workspaceId) === request) spaces.delete(workspaceId); });
      }
      return spaces.get(workspaceId);
    }
  };
}

async function localTeamWorkspace(workspace, { structure, hints, live, activity, metadata }) {
  const [layout, paneBindings, groupList, groupBindings, hidden, sessionList] = await structure.read(workspace.id);
  const sessions = new Map(paneBindings.bindings.map(item => [item.pane_id, item.session_id]));
  const running = new Set(sessionList.sessions.filter(session=>session.status === "running").map(session=>session.id));
  const assignments = new Map(groupBindings.bindings.map(item => [item.session_id, item.group_id]));
  const groups = groupList.groups.map(({ id, name }) => ({ id, name, members: [] }));
  const defaultGroup = groups.find(group => group.name === "Default") ?? groups[0];
  const workspaceGroups = new Map(groups.map(group => [group.id, group]));
  const attached = new Set();

  function add(paneId, sessionId, groupId, name, focused, isHidden) {
    if (sessionId && attached.has(sessionId)) return;
    const group = workspaceGroups.get(groupId) ?? defaultGroup;
    if (!group) return;
    if (sessionId) attached.add(sessionId);
    const agent = sessionId ? activity(sessionId) : null;
    group.members.push({
      id: sessionId, paneId, workspaceId: workspace.id, groupId: group.id,
      name, focused, running:running.has(sessionId), hidden: isHidden, ...metadata(sessionId ?? paneId), ...agent
    });
  }
  let number = 0;
  for (const pane of layout.panes) {
    if (pane.split) continue;
    const id = typeof pane === "string" ? pane : pane.pane_id;
    const mounted = live.get(id);
    const sid = mounted?.version ?? sessions.get(id) ?? null;
    number++;
    add(id, sid, assignments.get(sid) ?? hints[id], mounted?.name ?? "Terminal " + number, !!pane.is_focused, false);
  }
  for (const item of hidden.items) {
    add(item.id, item.session_id, item.group_id ?? assignments.get(item.session_id), item.label, false, true);
  }
  return { id: workspace.id, name: workspace.name, environment: "Local", groups };
}

if (typeof module !== "undefined") module.exports = { localTeamWorkspace, teamStructureCache };
