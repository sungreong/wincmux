const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const catalog = require('../src-tauri/runtime/src/providers/catalog.json');
const source = fs.readFileSync(path.join(__dirname,'../renderer/renderer.conversations.js'),'utf8');
const id = '12345678-1234-1234-1234-123456789abc';
function harness({ pane='pane', delayed=false }={}) {
  let complete;
  const calls=[];
  const context={ window:{wincmuxProviders:catalog,addEventListener:()=>{}},document:{getElementById:()=>null},
    state:{selectedWorkspaceId:'ws',selectedPaneId:pane,selectedGroupId:'group'},
    setStatus:()=>{},
    prepareTerminalInGroup:async(...args)=>{calls.push(['prepare',...args]);return pane??'new';},
    rpc:async(method,params)=>{calls.push(['rpc',method,params]);if(delayed)await new Promise(r=>{complete=r;});return {id,provider:params.provider||'claude',cwd:'C:/project',cwd_exists:true,resume_command:'UNTRUSTED; never run'};},
    startShellCommandForPane:async(...args)=>{calls.push(['start',...args]);return 'started';}
  };
  vm.createContext(context);vm.runInContext(source,context);
  return {api:context.window.wincmuxConversations,context,calls,complete:()=>complete()};
}
const selection={workspaceId:'ws',paneId:'pane',includeChildren:true};
for(const pane of ['pane',null])test(pane ? 'resume uses the prepared existing pane' : 'resume prepares a pane even when no pane is selected',async()=>{
  const h=harness({pane});
  assert.equal(await h.api.resume({provider:'claude',id},{...selection,paneId:pane}),'started');
  assert.deepEqual(h.calls.find(c=>c[0]==='prepare'),['prepare','group',pane,undefined]);
  const start=h.calls.find(c=>c[0]==='start');assert.equal(start[1],pane??'new');assert.equal(start[2],`claude --resume ${id}`);
  assert.equal(start[3].force,false);assert.equal(start[3].strictCwd,true);assert.equal(start[3].cwd,'C:/project');
});
test('notification resume passes the original profile and reuses its stopped pane',async()=>{
  const h=harness();
  const accountProfiles={claude:id};
  await h.api.resume({provider:'claude',id},{...selection,accountProfiles,restoreSessionId:'stopped'});
  assert.deepEqual(h.calls.find(c=>c[0]==='prepare'),['prepare','group','pane','stopped']);
  assert.equal(h.calls.find(c=>c[0]==='rpc')[2].account_profiles,accountProfiles);
  assert.equal(h.calls.find(c=>c[0]==='start')[3].accountProfiles,accountProfiles);
});
test('double click cannot launch twice and changing workspace aborts pending resume',async()=>{
  const h=harness({delayed:true});const first=h.api.resume({provider:'claude',id},selection);
  assert.equal(await h.api.resume({provider:'claude',id},selection),null);
  h.context.state.selectedWorkspaceId='other';h.complete();await assert.rejects(first,/프로젝트가 변경/);
  assert.equal(h.calls.filter(c=>c[0]==='start').length,0);
});
test('rejects injected identifiers and tool names before any RPC or shell command',async()=>{
  const h=harness();
  await assert.rejects(h.api.resume({provider:'claude',id:id+';whoami'},selection),/ID/);
  await assert.rejects(h.api.resume({provider:'powershell',id},selection),/ID/);
  assert.equal(h.calls.length,0);
});
test('cursor resume uses the catalog resume flag like Claude and Codex',async()=>{
  const h=harness();
  assert.equal(await h.api.resume({provider:'cursor-agent',id},selection),'started');
  assert.equal(h.calls.find(c=>c[0]==='start')[2],`cursor-agent --resume ${id}`);
});
test('enabled resume catalog includes Cursor beside Claude and Codex',()=>{
  const resumable=catalog.filter(p=>p.resume&&p.uiEnabled!==false).map(p=>p.id);
  assert.deepEqual(resumable,['claude','codex','cursor-agent']);
  assert.equal(catalog.find(p=>p.id==='cursor-agent').resume,'--resume');
});
