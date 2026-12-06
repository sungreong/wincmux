"use strict";

// Each webview owns its terminal handles. Ask the owner to resolve a session again before focusing it.
window.wincmuxActivityWindows = function ({ list, current, jump, report, changed }) {
  const owner = crypto.randomUUID();
  const channel = new BroadcastChannel("wincmux-workspace-activity-v1");
  const peers = new Map();
  const pending = new Map();
  let back = null;
  let snapshot = "";

  function publish(force = false) {
    const rows = list();
    const serialized = JSON.stringify(rows);
    if (force || serialized !== snapshot) {
      snapshot = serialized;
      channel.postMessage({ type: "rows", owner, rows });
    }
  }
  function request() {
    channel.postMessage({ type: "request", owner });
  }
  async function arrive(target, origin) {
    await jump(target, () => window.__TAURI__.core.invoke("focus_activity_window"));
    back = origin;
    changed();
  }
  async function go(target, origin = current()) {
    const from = origin && { ...origin, owner };
    if (target.owner === owner) return arrive(target, from);
    const ticket = crypto.randomUUID();
    await new Promise((resolve, reject) => {
      const timeout = target.setup ? null : setTimeout(() => {
        pending.delete(ticket);
        peers.delete(target.owner);
        changed();
        reject(new Error(window.wincmuxI18n.t("Terminal is no longer available.")));
      }, target.openApp ? 60000 : 5000);
      pending.set(ticket, error => {
        clearTimeout(timeout);
        pending.delete(ticket);
        if (error) reject(new Error(error));
        else resolve();
      });
      pending.get(ticket).owner = target.owner;
      channel.postMessage({ type: "jump", owner, target, from, ticket });
    });
  }
  channel.onmessage = async ({ data }) => {
    if (data.type === "request") publish(true);
    if (data.type === "rows") {
      peers.set(data.owner, data.rows);
      changed();
    }
    if (data.type === "gone") {
      peers.delete(data.owner);
      for (const settle of pending.values()) if (settle.owner === data.owner) settle(window.wincmuxI18n.t("Terminal is no longer available."));
      changed();
    }
    if (data.type === "jump" && data.target.owner === owner) {
      let error;
      try { await arrive(data.target, data.from); }
      catch (cause) { error = String(cause); }
      channel.postMessage({ type: "result", ticket: data.ticket, error });
    }
    if (data.type === "result") pending.get(data.ticket)?.(data.error);
  };
  window.addEventListener("pagehide", () => {
    channel.postMessage({ type: "gone", owner });
    channel.close();
  }, { once: true });
  return {
    owner, publish, request, go,
    rows() {
      return [...new Map([[owner, list()], ...peers])].flatMap(([windowId, rows]) =>
        rows.map(row => ({ ...row, owner: windowId })));
    },
    hasBack: () => Boolean(back),
    hasTeamOrigin: () => back?.teamView === true,
    async returnToPrevious() {
      if (!back) return;
      const destination = back;
      back = null;
      try { await go(destination, null); return true; }
      catch (error) { report(error); return false; }
      finally { changed(); }
    }
  };
};
