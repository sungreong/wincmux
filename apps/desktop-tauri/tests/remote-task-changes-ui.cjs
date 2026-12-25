// Called only from the isolated WinCMux SSH/Docker test fixture.
const assert = require('node:assert/strict');
const {until} = require('./benchmark.cjs');
module.exports = async function check(kind, ev, docker, cwd) {
  const sh = cmd => docker(['sh','-ec','cd '+cwd+'; '+cmd]);
  sh("git init -q; echo baseline > a.txt; git add a.txt; git -c user.name=test -c user.email=test@example.invalid commit -qm init; echo dirty >a.txt; echo initial >.env; ln -s a.txt link.txt");
  const original = sh("git rev-parse HEAD; git ls-files --stage");
  const call = params => ev("window.__TAURI__.core.invoke('ssh_workspace',"+JSON.stringify({action:'task-changes',params})+")");
  const {workspace_id,enabled} = await call({op:'open'});
  console.log(kind, 'workspace found');
  assert.equal(enabled,false);
  const run = (op,args={})=>call({workspace_id,op,...args});
  await assert.rejects(run('settings',{workspace_id:'foreign',enabled:true}));
  const click = async sel => {
    const q = 'document.querySelector('+JSON.stringify(sel)+')';
    await until(()=>ev(q+' && !'+q+'.disabled'),sel,20000);
    await ev(q+'.click()');
  };
  await click('.remote-task-open');
  await until(()=>ev('!!document.querySelector(".remote-task-where").textContent'),kind+' loaded');
  await click('.remote-task-toggle');
  await click('dialog.workspace-confirm[open] button:first-of-type');
  assert.equal((await run('open')).enabled,false);
  await click('.remote-task-toggle');
  await click('dialog.workspace-confirm[open] button:last-of-type');
  await until(async ()=>(await run('open')).enabled,'remote enable',20000);
  await ev('document.querySelector(".remote-task-label").value="검토"');
  await click('.remote-task-start');
  await until(()=>ev('!!document.querySelector(".remote-task-record")'),kind+' start',20000);
  const record=(await run('open')).records[0];
  assert.equal(record.state,'active',record.reason);
  const {id}=record;
  const compare=async (scope='all')=>{
    const list=await run('compare',{id,scope});
    assert.equal(list.status,'ready',list.reason);
    return list;
  };
  const diff=async (view,scope='all')=>(await run('diff',{id,scope,path:'a.txt',token:view.token})).diff;
  assert.equal((await compare()).files.length,0);
  sh("echo first > a.txt; echo private > .env; echo extra > '새 파일.txt'; echo ignored > ignored.tmp; echo ignored.tmp >> .git/info/exclude");
  const view=await compare();
  assert.deepEqual(view.files.map(f=>f.path).sort(),['a.txt','새 파일.txt']);
  assert.match(await diff(view),/-dirty/);
  await click('.remote-task-record');
  await click('.remote-task-file');
  await until(()=>ev('document.querySelector(".remote-task-diff").textContent.includes("+first")'),kind+' diff',20000);
  await assert.rejects(run('diff',{id,path:'../a.txt',token:view.token}));
  sh('echo second > a.txt');
  await click('.remote-task-tools button:nth-child(3)');
  await click('.remote-task-tools button:nth-child(2)');
  await click('.remote-task-file');
  await until(()=>ev('document.querySelector(".remote-task-diff").textContent.includes("+second")'),kind+' since review',20000);
  const delta=await compare('since_review');
  assert.equal(delta.files.length,1);
  assert.match(await diff(delta,'since_review'),/-first/);
  await click('.remote-task-tools button:nth-child(3)');
  await until(()=>ev('!!document.querySelector(".remote-task-empty")'),kind+' no unchecked changes',20000);
  const ended=await run('end',{id});
  assert.equal(ended.records[0].state,'done',ended.records[0].reason);
  await click('.remote-task-reload');
  await until(()=>ev('document.querySelector(".remote-task-tools button:nth-child(4)").hidden'),kind+' Stop refresh',20000);
  await click('.remote-task-close');
  sh("echo outside > a.txt");
  const frozen=await diff(await compare());
  assert.match(frozen,/\+second/);
  assert.doesNotMatch(frozen,/outside/);
  assert.equal(sh("git rev-parse HEAD; git ls-files --stage"),original);
  // Use the real PTY, hook commands, decoder and transport, but no external AI or account.
  const hook = await ev("window.__TAURI__.core.invoke('ssh_workspace',{action:'hooks-ensure',params:{provider:'claude'}})");
  assert.ok(hook.registered);
  // Only the disposable container's Git is slowed, and only for the first automatic capture.
  docker(['sh','-ec','cat >/usr/local/bin/git && chmod +x /usr/local/bin/git'],
    '#!/bin/sh\nif [ -f /tmp/slow-capture ]; then sleep 4; fi\nexec /usr/bin/git "$@"\n');
  const mock = `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture; exit 0; fi
python3 - <<'PY'
import json, subprocess, time, os
hooks = json.load(open('.claude/settings.local.json'))['hooks']
for i_event,event in enumerate(['SessionStart','UserPromptSubmit','Stop','UserPromptSubmit','Stop']):
    if i_event==1:
        open('/tmp/slow-capture','w').close()
    if i_event==3:
        os.unlink('/tmp/slow-capture')
    if i_event==4:
        for i in range(160):
            if os.path.exists('/tmp/finish-${kind}'): break
            time.sleep(.25)
        else: raise RuntimeError('no start')
        open('a.txt','w').write('from hook\\n')
    subprocess.run(hooks[event][-1]['hooks'][-1]['command'],shell=True,check=True,start_new_session=True,
       input=json.dumps(dict(prompt='automatic',last_assistant_message='done',session_id='turn-fixture')).encode())
    time.sleep(.4)
time.sleep(5)
PY
`;
  docker(['sh','-ec','cat >/usr/local/bin/claude && chmod +x /usr/local/bin/claude'],mock);
  await ev("document.querySelector('#newClaude').click()");
  const early=await until(async ()=>(await run('open')).records.find(r=>!r.manual&&r.state==='failed'),kind+' early Stop',20000);
  assert.match(early.reason,/수집 중 작업이 끝나/);
  assert.equal((await run('compare',{id:early.id})).status,'unavailable');
  const active=await until(async ()=>{
    const task=(await run('open')).records.find(r=>!r.manual&&r.id!==early.id);
    if(task?.state==='failed') throw Error(task.reason);
    return task?.state==='active'&&task;
  },kind+' automatic hook begin',25000);
  sh('touch /tmp/finish-'+kind);
  await until(async ()=>(await run('open')).records.find(r=>r.id===active.id)?.state==='done',kind+' automatic end',25000);
  const auto=await run('compare',{id:active.id});
  assert.deepEqual(auto.files.map(f=>f.path),['a.txt']);
  const actual=await run('diff',{id:active.id,token:auto.token,path:'a.txt'});
  assert.match(actual.diff,/-outside/);
  assert.match(actual.diff,/\+from hook/);
  console.log(kind,'PASS: automatic PTY hook start and end');
  assert.deepEqual((await run('settings',{enabled:false})).records,[]);
  await assert.rejects(run('compare',{id}));
  console.log(kind,'PASS: opt-in, dirty, scope, exclusions, review, frozen diff, unchanged HEAD/index, purge');
  return workspace_id;
};
