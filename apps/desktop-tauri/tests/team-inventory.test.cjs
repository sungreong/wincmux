const { test } = require("node:test");
const assert = require("node:assert/strict");
const { localTeamWorkspace, teamStructureCache } = require("../renderer/team-inventory.js");
const agentReport = require("../renderer/agent-report.js");

test("team report preserves the reported outcome and failed verification", () => {
  const reply = "작업 내역입니다.\n- 포커스 처리를 수정했습니다.\n- SSH 연결 테스트는 실패했습니다.";
  assert.equal(agentReport(reply),"포커스 처리를 수정했습니다. SSH 연결 테스트는 실패했습니다.");
  assert.equal(agentReport(""),"");
  assert.equal(Array.from(agentReport("가".repeat(180))).length,150);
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
