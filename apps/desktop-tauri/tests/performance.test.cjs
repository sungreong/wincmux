const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

function preferences() {
  const data = new Map();
  const context = vm.createContext({
    Event, localStorage: {
      getItem: k => data.get(k) ?? null,
      setItem: (k,v) => data.set(k,v)
    },
    document: {documentElement:{}},
    getComputedStyle: () => ({getPropertyValue: () => ""}),
    addEventListener() {}, dispatchEvent() {}
  });
  context.window = context;
  for (const f of ["performance.js", "terminal-defaults.js"]) {
    vm.runInContext(readFileSync(join(__dirname,"../renderer",f),"utf8"),context);
  }
  return context;
}

test("balanced defaults, explicit preferences and safe scrollback for existing views", () => {
  const context = preferences();
  const config = context.wincmuxPerformance;
  assert.equal(config.mode(),"balanced");
  assert.equal(config.pollMs(false),3000);
  assert.equal(config.pollMs(true),12000);
  const current = context.terminalDefaults();
  config.set("mode","fast");
  assert.equal(config.saveHidden(),false);
  config.set("hidden",true);
  config.set("cleanup",false);
  config.set("mode","eco");
  assert.equal(config.saveHidden(),true);
  assert.equal(config.cleanup(),false);
  assert.equal(config.pollMs(true),30000);
  config.set("lines",2000);
  assert.equal(current.scrollback,5000);
  assert.equal(context.terminalDefaults().scrollback,2000);
  config.set("lines",-100);
  config.set("mode","invalid");
  assert.equal(context.terminalDefaults().scrollback,5000);
  assert.equal(config.mode(),"balanced");
});

test("agent probes share requests only within a selection and ignore stale results", async () => {
  const js = readFileSync(join(__dirname,"../renderer/renderer.js"),"utf8");
  const requests = [], seen = [], frames = [];
  const state = {agentStates:new Map(),paneSessions:{a:1,b:2},selectedPaneId:"a"};
  const context = vm.createContext({
    state, window:{wincmuxGroupStatus:{needsTools:()=>false}},
    rpc:()=>new Promise(resolve=>requests.push(resolve)),
    applyAgentState:row=>seen.push(row.session_id),
    requestAnimationFrame:cb=>frames.push(cb)
  });
  vm.runInContext(js.slice(js.indexOf("let pendingAgents"),js.indexOf("async function acknowledgePaneAgent")),context);
  const a = context.loadAgentStates();
  const b = context.loadAgentStates();
  assert.equal(requests.length,1);
  state.selectedPaneId = "b";
  const c = context.loadAgentStates();
  requests[1]({items:[{session_id:2}]});
  await c;
  requests[0]({items:[{session_id:1}]});
  await Promise.all([a,b]);
  assert.deepEqual(seen,[2]);
  assert.equal(frames.length,1);
});
