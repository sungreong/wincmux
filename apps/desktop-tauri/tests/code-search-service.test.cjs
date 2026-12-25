"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const execute = require("../src-tauri/src/code_search/service.cjs");

// A provider with no npm dependency or CLI. The service must not need either.
function fixture(enabled = true) {
  const calls = [];
  let state = { enabled, generation: 1 };
  let lastAgent;
  const store = {
    exclusive: work => work(),
    current: () => state,
    enable: () => { state = { enabled: true, generation: state.generation + 1 }; },
    disable: () => { state = { enabled: false }; },
    users: () => state.enabled ? ["project"] : [],
    lastAgent: () => lastAgent,
    recordAgent: () => { lastAgent = 100; },
    syncTime: (id, updated) => updated ? 90 : 20
  };
  const adapter = {
    probe: () => ({ version: "test", indexed: true, managed: true }),
    status: () => ({ identity: "revision", pendingChanges: { added: 0, modified: 0, removed: 0 } }),
    sync: () => {},
    search: (op, symbol, limit) => [{ op, symbol, limit }]
  };
  const tracked = new Proxy(adapter, {
    get(target, key) {
      if (!(key in target)) return undefined;
      return (...args) => { calls.push(key); return target[key](...args); };
    }
  });
  const run = (op, mcp = false) => execute({ op, mcp, workspace_id: "A", symbol: "entry" }, store, tracked);
  return { store, adapter: tracked, calls, run };
}

test("UI and MCP use the same refresh and search sequence and share one verified status", () => {
  for (const op of ["query", "callers", "impact", "sync"]) {
    for (const mcp of [false, true]) {
      const { run, calls, store } = fixture();
      const response = run(op, mcp);
      assert.deepEqual(calls, ["probe", "status", "sync", "status", ...(op === "sync" ? [] : ["search"])]);
      assert.equal(response.stats.lastSync, 90);
      assert.equal(response.stats.identity, undefined);
      if (op !== "sync") assert.deepEqual(response.results, [{ op, symbol: "entry", limit: 20 }]);
      assert.equal(store.lastAgent(), mcp ? 100 : undefined);
      if (mcp) assert.equal(response.users, undefined);
    }
  }
});

test("combined lookup gates the fast probe on workspace consent and index availability", () => {
  const { adapter, store, calls } = fixture(false);
  const lookup = () => execute({op:"query", mcp:true, lookup:true, symbol:"entry", workspace_id:"A"},store,adapter);
  assert.equal(lookup().reason,"workspace_disabled");
  assert.deepEqual(calls,[]);
  store.enable();
  adapter.probe = ({searchOnly}) => {
    assert.equal(searchOnly,true);
    return { available:false };
  };
  assert.equal(lookup().reason,"cli_missing");
  adapter.probe = () => ({available:true,indexed:false});
  assert.equal(lookup().reason,"index_missing");
  assert.ok(!calls.includes("sync"));
  assert.equal(store.lastAgent(),undefined);
  adapter.probe = () => ({available:true,indexed:true});
  assert.equal(lookup().available,true);
  assert.deepEqual(calls.slice(-4),["status","sync","status","search"]);
});

test("status reports changes without syncing, stale or unknown changes block search", () => {
  for (const changes of [null, { added: 0, modified: 1, removed: 0 }]) {
    const { run, calls, adapter, store } = fixture();
    adapter.status = () => ({ identity: 1, pendingChanges: changes });
    assert.equal(run("status").indexState, changes ? "pending" : "unknown");
    assert.deepEqual(calls, ["probe", "status"]);
    assert.throws(() => run("query", true), /pending/);
    assert.ok(!calls.includes("search"));
    assert.equal(store.lastAgent(), undefined);
  }
});

test("MCP cannot manage installations or start a disabled workspace", () => {
  const { run, calls } = fixture(false);
  for (const op of ["enable", "disable", "init", "install", "installEnable", "remove", "sync", "status", "query"]) {
    assert.throws(() => run(op, true));
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(run("status").actions, ["status", "enable", "remove"]);
  assert.ok(!run("enable").actions.includes("remove"));
  assert.throws(() => run("remove"), /Disable/);
});

test("failed index creation keeps the workspace off and the installed tool reusable", () => {
  const { run, adapter, store } = fixture(false);
  let installed = false;
  adapter.probe = () => ({ canInstall: !installed, version: installed ? "test" : null, indexed: false });
  adapter.install = () => { installed = true; };
  adapter.init = () => {};
  adapter.status = () => null;
  assert.ok(run("status").actions.includes("installEnable"));
  const plan = run("installEnable");
  assert.equal(plan.next, "enable");
  assert.equal(store.current().enabled, false);
  assert.throws(() => run(plan.next), /unavailable/);
  assert.equal(store.current().enabled, false);
  assert.deepEqual(run("status").actions, ["status", "enable"]);
});

test("turning off during refresh discards the response before a search can run", () => {
  const { run, adapter, store, calls } = fixture();
  adapter.sync = store.disable;
  assert.throws(() => run("query", true), /setting changed/);
  assert.ok(!calls.includes("search"));
  assert.equal(store.lastAgent(), undefined);
});
