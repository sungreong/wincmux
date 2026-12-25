"use strict";

function workspaceStore(home, root, workspaceId) {
  const fs = require("node:fs");
  const path = require("node:path");
  const { createHash, randomUUID } = require("node:crypto");
  const hash = key => createHash("sha256").update(key).digest("hex");
  // Preserve existing settings. Two workspaces may share an index, never the enable switch.
  const file = path.join(home, hash(JSON.stringify([workspaceId, root])) + ".json");
  const history = file + ".mcp";
  const stamp = path.join(home, hash(root) + ".sync");
  const lock = path.join(home, "busy");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });

  function read(name) {
    try { return JSON.parse(fs.readFileSync(name, "utf8")); }
    catch (error) {
      if (error.code === "ENOENT") return {};
      throw error;
    }
  }
  function save(name, data) {
    const tmp = name + "." + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, name);
  }
  function exclusive(work) {
    const previous = fs.statSync(lock, { throwIfNoEntry: false });
    if (previous && Date.now() - previous.mtimeMs > 120000) fs.rmSync(lock, { force: true });
    try { fs.closeSync(fs.openSync(lock, "wx")); }
    catch (error) {
      if (error.code === "EEXIST") throw Error("Code search busy. Retry shortly.");
      throw error;
    }
    try { return work(); }
    finally { fs.unlinkSync(lock); }
  }
  return {
    exclusive,
    current: () => read(file),
    enable: () => save(file, { enabled: true, root, generation: randomUUID() }),
    disable: () => save(file, { enabled: false, root }),
    users: () => fs.readdirSync(home).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
      .map(name => read(path.join(home, name))).filter(item => item.enabled).map(item => item.root),
    recordAgent(search, client) {
      const time = Date.now();
      const previous = read(history);
      if (!search) return save(history, { ...previous, time });
      const family = ["Claude", "Codex", "Cursor"].includes(client) ? client : "other";
      const latest = { ...search, time, client: family };
      const searches = [latest, ...(previous.searches || []).filter(item => item.client !== family)];
      save(history, { time, search: latest, searches });
    },
    searches: () => read(history).searches,
    lastSearch: () => read(history).search,
    lastAgent: () => read(history).time,
    syncTime(identity, updated) {
      if (updated) save(stamp, { time: Date.now(), created: identity });
      const record = read(stamp);
      return record.created === identity ? record.time : null;
    }
  };
}
