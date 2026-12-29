"use strict";

// Persist folder identities only. Session IDs, account choices and commands
// belong to their respective owners and must never be replayed here.
window.wincmuxRemoteFolders = (storage, localDocker = false) => {
  const key = name => (localDocker ? "wincmux.docker.openFolders." : "wincmux.ssh.openFolders.") + name;
  const identity = ({ path, container }) => JSON.stringify([container || null, path]);
  const valid = item => typeof item?.path === "string" && item.path.startsWith("/") &&
    !item.path.includes("\0") && (item.container == null || typeof item.container === "string");
  const folder = ({ path, container }) => ({ path, container: container || null });
  let connection = null;
  let pending = [];

  function remember(environments, active) {
    if (!connection) return;
    const { name, scope } = connection;
    const folders = Array.from(environments, env => folder(env.project));
    const opened = new Set(folders.map(identity));
    pending = pending.filter(item => !opened.has(identity(item)));
    const selected = active && opened.has(identity(active.project)) ? identity(active.project) : null;
    try {
      storage.setItem(key(name), JSON.stringify({ scope, folders: folders.concat(pending), selected }));
    } catch { /* Storage limits must not prevent opening a folder. */ }
  }

  async function restore(result, { containers, open, select, warn }) {
    const { workspace_scope: scope, project } = result;
    const name = localDocker ? scope : result.name;
    connection = null;
    pending = [];
    let saved;
    try { saved = JSON.parse(storage.getItem(key(name))); } catch { /* legacy connection */ }
    const known = scope && saved?.scope === scope && Array.isArray(saved.folders) &&
      saved.folders.every(item => valid(item) && (!localDocker || item.container));
    const folders = known ? saved.folders.map(folder) : [];
    const bind = () => { if (scope && name) connection = { name, scope }; };
    if (!folders.length) {
      bind();
      if (localDocker && (known || !project?.container)) return;
      if (project?.container) await containers();
      return open(project || { path: ".", container: null }, true);
    }
    if (folders.some(item => item.container)) {
      try { await containers(); } catch { /* SSH folders remain usable. */ }
    }
    let selected, first;
    for (const item of folders) {
      try {
        const env = await open(item, false);
        first ??= env;
        if (identity(item) === saved.selected) selected = env;
      } catch {
        pending.push(item);
      }
    }
    bind();
    if (pending.length) warn();
    if (first) return select(selected || first);
    if (localDocker) return;
    return open(project && !project.container ? project : { path: ".", container: null }, true);
  }

  return {
    restore, remember,
    disconnect() { connection = null; pending = []; },
    forget(name) { storage.removeItem(key(name)); }
  };
};
