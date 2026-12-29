const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const fs = require("node:fs");
const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve("../renderer/remote-folders.js"), "utf8"), { window });

function fixture() {
  const data = new Map();
  const storage = {
    getItem: key => data.get(key),
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key)
  };
  const folders = window.wincmuxRemoteFolders(storage);
  const a = { project: { path: "/home/me", session_id: "private" } };
  const b = { project: { path: "/tmp" } };
  const c = { project: { path: "/tmp", container: "abc" } };
  const calls = [];
  const connect = (scope = "host1", missing = false) => {
    calls.length = 0;
    return folders.restore({ name: "dev", workspace_scope: scope, project: a.project }, {
      containers() { calls.push("containers"); },
      open(project, launch) {
        if (missing && project.container) throw Error("offline");
        calls.push([project.path, project.container || null, launch]);
        return { project };
      },
      select(env) { calls.push(["select", env.project.path, env.project.container]); },
      warn() { calls.push("warning"); }
    });
  };
  return { folders, a, b, c, connect, calls, data };
}

test("folders retain order and active identity across disconnect, including identical paths", async () => {
  const { folders, a, b, c, connect, calls, data } = fixture();
  await connect();
  folders.remember([a, b, c], c);
  folders.disconnect();
  folders.remember([], null);
  assert.ok(![...data.values()][0].includes("private"));
  await connect();
  assert.deepEqual(calls, ["containers", ["/home/me", null, false], ["/tmp", null, false],
    ["/tmp", "abc", false], ["select", "/tmp", "abc"]]);
  folders.remember([a, b], b);
  await connect();
  assert.deepEqual(calls, [["/home/me", null, false], ["/tmp", null, false], ["select", "/tmp", null]]);
});

test("an inaccessible container survives a successful partial restore", async () => {
  const { folders, a, c, connect, calls } = fixture();
  await connect();
  folders.remember([a, c], c);
  await connect("host1", true);
  assert.ok(calls.includes("warning"));
  folders.remember([a], a);
  await connect();
  assert.deepEqual(calls[2], ["/tmp", "abc", false]);
});

test("changed authority, malformed data and deletion fall back to the saved SSH project", async () => {
  const { folders, b, connect, calls, data } = fixture();
  await connect();
  folders.remember([b], b);
  await connect("host2");
  assert.deepEqual(calls, [["/home/me", null, true]]);
  data.set([...data.keys()][0], "{");
  await connect();
  assert.deepEqual(calls, [["/home/me", null, true]]);
  folders.forget("dev");
  assert.equal(data.size, 0);
});

test("Docker restores per engine and container, respects explicit close and handles offline containers", async () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  let folders = window.wincmuxRemoteFolders(storage, true);
  const a = { project: { path: "/app", container: "container-a" } };
  const b = { project: { path: "/app", container: "container-b" } };
  const events = [];
  const connect = async (scope, offline = false) => {
    events.length = 0;
    await folders.restore({workspace_scope:scope, project:scope === "one" ? a.project : null}, {
      containers() {},
      open(project, launch) {
        if (offline) throw Error("stopped");
        events.push([project.container, launch]);
        return {project};
      },
      select(env) { events.push(env.project.container); },
      warn() { events.push("warning"); }
    });
  };
  await connect("one");
  assert.deepEqual(events, [["container-a", true]]);
  folders.remember([a,b], b);
  folders = window.wincmuxRemoteFolders(storage, true);
  await connect("two");
  assert.deepEqual(events, []);
  await connect("one", true);
  assert.deepEqual(events, ["warning"]);
  await connect("one");
  assert.deepEqual(events, [["container-a", false], ["container-b", false], "container-b"]);
  folders.remember([], null);
  await connect("one");
  assert.deepEqual(events, []);
});
