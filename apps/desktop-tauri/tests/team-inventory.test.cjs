const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { localTeamWorkspace, teamStructureCache } = require("../renderer/team-inventory.js");
const agentReport = require("../renderer/agent-report.js");
const catalog = require("../src-tauri/runtime/src/providers/catalog.json");

function loadActivity() {
  const context = {
    window: { wincmuxProviders: catalog, wincmuxI18n: { t: value => value, language: "en" } },
    document: { createElement: () => ({}) },
    localStorage: { getItem: () => null, setItem() {} }
  };
  context.window.window = context.window;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../renderer/workspace-activity.js"), "utf8"), context);
  return context.window.wincmuxActivity;
}

test("team report preserves the reported outcome and failed verification", () => {
  const reply = "작업 내역입니다.\n- 포커스 처리를 수정했습니다.\n- SSH 연결 테스트는 실패했습니다.";
  assert.equal(agentReport(reply),"포커스 처리를 수정했습니다. SSH 연결 테스트는 실패했습니다.");
  assert.equal(agentReport(""),"");
  assert.equal(Array.from(agentReport("가".repeat(180))).length,150);
});

test("cursor agent rows keep catalog tool identity for team filters and never open as Claude", () => {
  const activity = loadActivity();
  const tools = activity.toolChoices().map(([id]) => id);
  assert.ok(tools.includes("cursor-agent"));
  assert.ok(!tools.includes("gemini"));
  assert.equal(activity.providerName("cursor-agent"), "Cursor");
  assert.equal(activity.activityTool({ provider: "cursor-agent" }), "cursor-agent");
  assert.equal(activity.matchesActivity({ provider: "cursor-agent", state: "working" }, { tool: "cursor-agent", status: "all" }), true);
  assert.equal(activity.matchesActivity({ provider: "cursor-agent", state: "working" }, { tool: "other", status: "all" }), false);
  assert.equal(activity.conversationOpenLabel({ conversationId: "c1", conversationProvider: "cursor-agent" }), null);
  assert.equal(activity.conversationOpenLabel({ conversationId: "c1", conversationProvider: "claude" }), "Open in Claude Desktop");
  assert.equal(activity.conversationOpenLabel({ conversationId: "c1", conversationProvider: "codex" }), "Open in Codex");
  assert.equal(activity.conversationOpenLabel({ conversationId: "c1", conversationProvider: "cursor-agent", remoteConversation: true }), "Open conversation in remote CLI");
});

test("cursor activity metadata is preserved on team members for name and session jump", async () => {
  const inputs = {
    "session.list": {sessions:[{id:"cursor-sid",status:"running"}]},
    "layout.list": {panes:[{pane_id:"p"}]},
    "pane.session.bindings": {bindings:[{pane_id:"p",session_id:"cursor-sid"}]},
    "group.list": {groups:[{id:"g",name:"Default"}]},
    "session.group.list": {bindings:[{session_id:"cursor-sid",group_id:"g"}]},
    "hidden.list": {items:[]}
  };
  const structure = teamStructureCache(async method => inputs[method]);
  const ws = await localTeamWorkspace({id:"local-cursor",name:"Cursor WS"}, {
    structure,
    hints: {},
    live: new Map([["p",{id:"p",version:"cursor-sid",name:"Cursor"}]]),
    metadata: () => ({}),
    activity: () => ({
      state: "working",
      provider: "cursor-agent",
      conversationId: "cursor-chat",
      conversationProvider: "cursor-agent",
      message: "Editing files",
      changedAt: 100
    })
  });
  const member = ws.groups[0].members[0];
  assert.equal(member.provider, "cursor-agent");
  assert.equal(member.conversationProvider, "cursor-agent");
  assert.equal(member.conversationId, "cursor-chat");
  assert.equal(member.running, true);
  assert.equal(member.paneId, "p");
});

test("duplicate names stay in their workspace, hidden sessions keep their group, and empty groups remain selectable", async () => {
  const inputs = {
    "session.list": {sessions:[{id:"sid",status:"running"},{id:"sid2",status:"dormant"}]},
    "layout.list": {panes:[{pane_id:"split",split:"vertical"},{pane_id:"p"},{pane_id:"empty"}]},
    "pane.session.bindings": {bindings:[{pane_id:"p",session_id:"sid"}]},
    "group.list": {groups:[{id:"g",name:"Default"},{id:"checks",name:"Checks"},{id:"new",name:"Unstaffed"}]},
    "session.group.list": {bindings:[{session_id:"sid",group_id:"checks"}]},
    "hidden.list": {items:[{id:"hidden",session_id:"sid2",group_id:"g",label:"Hidden shell"}]}
  };
  const structure = teamStructureCache(async method => inputs[method]);
  const options = { structure, hints:{empty:"checks"}, live:new Map(), metadata:()=>({}), activity:()=>({state:"idle"}) };
  for (const id of ["local-a","local-b"]) {
    const ws = await localTeamWorkspace({id,name:"Same"},options);
    assert.deepEqual(ws.groups.flatMap(group=>group.members.map(item=>item.running)),[false,true,false]);
    assert.deepEqual(ws.groups.map(group => group.members.map(item => [item.workspaceId,item.paneId,item.id])),[
      [[id,"hidden","sid2"]],[[id,"p","sid"],[id,"empty",null]],[]
    ]);
  }
});

test("work updates reuse the topology until that workspace changes, and a failed read is retryable", async () => {
  let label = "Before", reject = false, reads = 0;
  const cache = teamStructureCache(async method => {
    if (method === "group.list") { reads++; if (reject) throw Error("offline"); return {groups:[{name:label}]}; }
    return {};
  });
  await Promise.all([cache.read("a"),cache.read("a"),cache.read("b")]);
  assert.equal(reads,2);
  label = "After";
  cache.invalidate("a");
  reject = true;
  await assert.rejects(cache.read("a"),/offline/);
  reject = false;
  assert.equal((await cache.read("a"))[2].groups[0].name,"After");
  assert.equal((await cache.read("b"))[2].groups[0].name,"Before");
});
