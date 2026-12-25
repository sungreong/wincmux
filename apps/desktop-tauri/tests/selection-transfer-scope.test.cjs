"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {setImmediate: settle} = require("node:timers/promises");

const renderer = file => fs.readFileSync(path.join(__dirname, "../renderer", file), "utf8");
// The renderer uses classic scripts and private closures. Load their actual declarations
// without starting a desktop window, a PTY, or a network connection.
function declarations(file, ...names) {
  const lines = renderer(file).split(/\r?\n/);
  return names.map(name => {
    const start = lines.findIndex(line => line.trimStart().startsWith("function " + name + "("));
    assert.ok(start >= 0, file + " " + name);
    const end = lines.indexOf(lines[start].match(/^\s*/)[0] + "}", start + 1);
    assert.ok(end > start, name);
    return lines.slice(start, end + 1).join("\n");
  }).join("\n");
}
const group = renderer("group-status.js");
const code = [
  declarations("workspace-activity.js", "providerName"),
  group.slice(group.indexOf("  const providers ="), group.indexOf("  function tallyByTool")),
  declarations("renderer.shared.js", "selectedWorkspace", "leafPanes", "localTerminalSession", "localTerminalRows", "localGroupRows"),
  declarations("renderer.panes.js", "commandBaseNameForOverlay", "isLocalShellView", "localSelectionSource"),
  declarations("ssh-workspace.js", "remoteSelectionSource", "selectRemotePane"),
  declarations("terminal-copy.js", "chooseTarget"),
  "window.wincmuxGroupStatus = {classify}; window.wincmuxActivity.providerName = providerName;"
].join("\n");
const script = new vm.Script(code);
const raw = "한글 <&> $x\n  /test!";
function element(tag) {
  return {
    tag, children:[], style:{setProperty(){}},
    get textContent() { return this.text ?? this.children.map(child=>child.textContent).join(" "); },
    set textContent(value) { this.text = value === "" ? undefined : String(value); },
    append(...items) { this.children.push(...items); },
    setAttribute() {}, remove() {}, focus() {}, querySelector() { return null; },
    showModal() { this.open = true; }, close() { this.open = false; this.onclose?.(); }
  };
}
function fixture(mode) {
  const local = mode === "Local";
  const environment = id => ({
    id, name:"same name", activeGroup:{name:"group"},
    project:{path:"/project",container:mode==="Docker" ? id : null},
    tab:{querySelector:()=>({textContent:"same name"})}
  });
  const a = environment("A"), b = environment("B");
  const state = {
    selectedWorkspaceId:a.id, workspaces:[a,b], panes:[], paneSessions:{}, paneViews:new Map(),
    hiddenPanesByWorkspace:{}, sessionsById:new Map(), agentStates:new Map()
  };
  const panes = new Set(), inputs = new Map();
  const document = {body:element("body"),createElement:element};
  const context = vm.createContext({
    document, Event, state, panes, activeEnvironment:a, localDocker:mode==="Docker",
    terminalMetadata:new Map(), groupForPane:()=>a.activeGroup,
    loadAgentStates:async()=>{}, selectPane:async id=>{ state.selectedPaneId=id; },
    syncRemotePaneHighlight(){}, t:s=>s, tr:s=>s,
    window:{
      wincmuxProviders:require("../src-tauri/runtime/src/providers/catalog.json"),
      wincmuxActivity:{stateLabel:row=>row.state}, wincmuxI18n:{t:s=>s}, dispatchEvent(){},
      wincmuxInput:{mode:"dock",sync(){},current:()=>inputs.get(local
        ? state.paneSessions[state.selectedPaneId] : context.activeEnvironment?.focused?.id)}
    }
  });
  script.runInContext(context);
  function add(env,id,launch,ended=false) {
    const editor = {value:id+" draft",isConnected:true,focus(){},dispatchEvent(){},setSelectionRange(){}};
    const paneId = "pane-"+id;
    const input = {editor,key:JSON.stringify([env.id,paneId,id,false]),shell:launch==="shell"};
    inputs.set(id,input);
    const pane = {environment:env,group:env.activeGroup,id,launch,ended,baseName:id,inputState:()=>input};
    panes.add(pane);
    state.sessionsById.set(id,{workspace_id:env.id,status:ended?"exited":"running",spawn_cmd:launch+".exe"});
    state.agentStates.set(id,{agent_process_attached:!input.shell,agent_process_provider:launch,state:"idle"});
    state.paneViews.set(paneId,{paneId,sessionId:id});
    state.paneSessions[paneId]=id;
    if (env===a) state.panes.push({pane_id:paneId});
    return pane;
  }
  const origin=add(a,"from","codex"), target=add(a,"to","claude");
  add(a,"shell","shell");
  add(a,"ended","claude",true);
  add(b,"foreign","claude");
  const source = local ? context.localSelectionSource("A",state.paneViews.get("pane-from"))
    : context.remoteSelectionSource(origin);
  const drafts = () => Object.fromEntries(Array.from(inputs,([id,i])=>[id,i.editor.value]));
  let copied;
  async function open() {
    context.chooseTarget(source,raw,text=>{copied=text;});
    await settle();
    const dialog = document.body.children.at(-1);
    const list = dialog.children.find(child=>child.className==="transfer-targets");
    assert.equal(list.children.length,1,dialog.children[1].textContent);
    assert.match(list.children[0].textContent,/Claude Code/);
    return {dialog,click:()=>list.children[0].onclick()};
  }
  function switchTo(env) {
    context.activeEnvironment=env;
    state.selectedWorkspaceId=env?.id ?? null;
    state.panes=env ? [{pane_id:"pane-foreign"}] : [];
    if (!env) {
      state.workspaces=[b];
      for (const p of panes) if(p.environment===a) panes.delete(p);
    }
  }
  return {
    source, drafts, open, context, target, copied:()=>copied,
    switchWorkspace:()=>switchTo(b), closeWorkspace:()=>switchTo(null),
    end(){target.ended=true;state.sessionsById.get("to").status="exited";},
    replace(){
      const replacement=add(a,"replacement","claude");
      panes.delete(target);
      state.paneSessions["pane-to"]=replacement.id;
      state.paneViews.get("pane-to").sessionId=replacement.id;
    }
  };
}

async function blocked(f,change) {
  const {dialog,click}=await f.open();
  change(f);
  const before=f.drafts();
  await click();
  assert.deepEqual(f.drafts(),before);
  assert.equal(dialog.open,true);
  assert.match(dialog.children[1].textContent,/unavailable or changed/);
  await dialog.children.find(node=>node.textContent==="Copy").onclick();
  assert.equal(f.copied(),raw);
}
for (const mode of ["Local","SSH","Docker"]) {
  test(mode+" | only another live agent in this workspace receives the draft",async()=>{
    const f=fixture(mode);
    assert.deepEqual(Array.from(await f.source.targets(),row=>row.version),["to"]);
    const before=f.drafts();
    const {dialog,click}=await f.open();
    await click();
    assert.equal(dialog.open,false);
    const {to,...others}=f.drafts();
    delete before.to;
    assert.deepEqual(others,before);
    assert.ok(to.startsWith("to draft\n\nEnvironment: "+mode+"\n"));
    assert.ok(to.endsWith("\n\n"+raw));
  });
  for (const change of ["switchWorkspace","closeWorkspace","end","replace"]) {
    test(mode+" | reject stale choice after "+change,async()=>{
      const f=fixture(mode);
      await blocked(f,f[change]);
      const ids=Array.from(await f.source.targets(),r=>r.version);
      assert.ok(!ids.includes("to"));
      if (change!=="replace") assert.deepEqual(ids,[]);
    });
  }
  test(mode+" | cancel leaves every draft untouched",async()=>{
    const f=fixture(mode), before=f.drafts();
    const {dialog}=await f.open();
    dialog.children.find(node=>node.textContent==="Cancel").onclick();
    assert.equal(dialog.open,false);
    assert.deepEqual(f.drafts(),before);
  });
}
test("Local | switch while refreshing process presence",()=>blocked(fixture("Local"),f=>{
  f.context.loadAgentStates=async()=>{await settle();f.switchWorkspace();};
}));
test("Local | workspace closed during pane selection",()=>blocked(fixture("Local"),f=>{
  f.context.selectPane=async id=>{f.context.state.selectedPaneId=id;await settle();f.closeWorkspace();};
}));
test("SSH | disconnected after listing",()=>blocked(fixture("SSH"),f=>{f.target.disconnected=true;}));
test("Docker | container stopped after listing",()=>blocked(fixture("Docker"),f=>{f.target.stopped=true;}));

for (const mode of ["Local","SSH","Docker"]) {
  test(mode+" | file preview permits current and sibling agents only",async()=>{
    const f=fixture(mode);
    const file=mode==="Local" ? f.context.localSelectionSource("A") : f.context.remoteSelectionSource();
    const rows=await file.targets();
    assert.deepEqual(Array.from(rows,r=>r.version).sort(),["from","to"]);
    const before=f.drafts();
    f.switchWorkspace();
    assert.deepEqual(Array.from(await file.targets()),[]);
    assert.equal(await file.select(rows[0],()=>true),undefined);
    assert.deepEqual(f.drafts(),before);
  });
  test(mode+" | workspace changes before opening picker while old panes remain",async()=>{
    const f=fixture(mode);
    const before=f.drafts();
    if(mode==="Local") f.context.state.selectedWorkspaceId="B";
    else f.context.activeEnvironment=f.context.state.workspaces[1];
    assert.deepEqual(Array.from(await f.source.targets()),[]);
    f.context.chooseTarget(f.source,raw,()=>{});
    await settle();
    const dialog=f.context.document.body.children.at(-1);
    assert.match(dialog.children[1].textContent,/No other running agent/);
    assert.equal(dialog.children.find(node=>node.className==="transfer-targets").children.length,0);
    assert.deepEqual(f.drafts(),before);
  });
}
