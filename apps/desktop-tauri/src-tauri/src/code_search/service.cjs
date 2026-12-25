"use strict";

// One workflow for the settings dialog and for MCP. The adapter owns all CLI formats.
function executeSearch(request, store, adapter) {
  const { op, mcp, symbol, workspace_id } = request;
  const search = ["query", "callers", "impact"].includes(op);
  const lookup = mcp && search && request.lookup;
  const started = performance.now();
  const unavailable = reason => ({workspace_id, available: false, reason});
  const refresh = search || op === "sync";
  if (mcp && !search && op !== "sync" && op !== "status") {
    throw Error("This operation requires the workspace settings dialog.");
  }
  if (op === "disable") {
    store.disable();
    return { disabled: true };
  }

  return store.exclusive(() => {
    const state = store.current();
    if (lookup && !state.enabled) return unavailable("workspace_disabled");
    const checkEnabled = () => {
      const current = store.current();
      if (!current.enabled || current.generation !== state.generation) {
        throw Error("Code search is off or the workspace setting changed.");
      }
    };
    if (mcp || refresh || op === "init") checkEnabled();

    const users = mcp ? [] : store.users();
    if (op === "remove") {
      if (users.length) throw Error("Disable all workspaces before removal.");
      adapter.remove();
      return { removed: true };
    }
    if (op === "install" || op === "installEnable") adapter.install();

    const tool = adapter.probe({ searchOnly: mcp && search });
    const available = tool.available ?? !!tool.version;
    if (lookup && !available) return unavailable(tool.problem ? "cli_incompatible" : "cli_missing");
    if (lookup && !tool.indexed) return unavailable("index_missing");
    if (!available && (mcp || op !== "status")) {
      throw Error(tool.problem || "Search CLI not found.");
    }
    // Return the next UI step only after installation has been verified. This
    // allows closing the dialog before activation without losing the package.
    if (op === "installEnable") {
      return { next: "enable", indexed: tool.indexed, root: tool.root };
    }
    const enable = op === "enable";
    const creating = (enable || op === "init") && !tool.indexed;
    if (creating) adapter.init();
    let stats = available ? adapter.status() : null;
    if ((creating || enable || refresh || op === "init") && !stats) {
      throw Error("Search index unavailable. Create the index first.");
    }
    if (refresh) {
      checkEnabled();
      adapter.sync();
      stats = adapter.status();
      if (!stats) throw Error("Index unavailable after refresh.");
    }
    if (stats) {
      const { identity, ...summary } = stats;
      stats = { ...summary, lastSync: store.syncTime(identity, creating || refresh) };
    }
    const changes = stats?.pendingChanges;
    const pending = changes ? changes.added + changes.modified + changes.removed : null;
    let results;
    if (search) {
      if (pending !== 0) throw Error("Index still has pending changes. Refresh and retry.");
      checkEnabled();
      results = adapter.search(op, symbol, 20);
      if (JSON.stringify(results).length > 100000) throw Error("Too many results. Narrow the symbol.");
    }
    if (mcp || refresh) checkEnabled();
    if (mcp) {
      const searchMs = Math.round(performance.now() - started);
      store.recordAgent(search ? { operation: op, durationMs: searchMs } : null, request.client);
      return { workspace_id, operation: op, stats, results, ...(lookup ? {available:true} : {}) };
    }
    if (enable) store.enable();
    const enabled = enable || !!state.enabled;
    const indexed = tool.version ? !!stats : tool.indexed;
    const active = enable ? store.users() : users;
    const actions = ["status"];
    if (enabled) actions.push("disable");
    else if (tool.version) actions.push("enable");
    if (tool.canInstall && !tool.version) actions.push("install", "installEnable");
    if (tool.managed && !active.length) actions.push("remove");
    if (enabled && tool.version) actions.push(...(indexed ? ["sync", "query"] : ["init"]));
    return {
      ...tool, enabled, indexed, stats, results, users: active, actions,
      preview: search ? adapter.preview?.(results) : undefined,
      searches: store.searches?.(),
      lastAgent: store.lastAgent(), lastSearch: store.lastSearch?.(),
      indexState: !indexed ? "missing" : !stats ? "unverified" :
        pending === null ? "unknown" : pending ? "pending" : "ready"
    };
  });
}

module.exports = executeSearch;
