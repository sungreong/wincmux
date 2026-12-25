const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

const exe = path.resolve(process.env.WINCMUX_HOOK_CORE_EXE || path.join(__dirname, '../src-tauri/target/release/wincmux-core.exe'));
async function until(fn, label, timeout = 12000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const result = await fn(); if (result) return result; await sleep(60); }
  throw Error(`timed out: ${label}`);
}
async function connect(pipe) {
  const socket = net.createConnection(pipe).setEncoding('utf8');
  await new Promise((resolve, reject) => socket.once('connect', resolve).once('error', reject));
  let sequence = 0, buffer = '';
  const pending = new Map();
  socket.on('error', () => {});
  socket.on('data', data => {
    buffer += data;
    let pos;
    while ((pos = buffer.indexOf('\n')) >= 0) {
      const packet = JSON.parse(buffer.slice(0, pos)); buffer = buffer.slice(pos + 1);
      if (packet.id && pending.has(packet.id)) { pending.get(packet.id)(packet); pending.delete(packet.id); }
    }
  });
  return { close: () => socket.destroy(), rpc: (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`RPC timeout: ${method}`)); }, 10000);
    pending.set(id, packet => { clearTimeout(timer); packet.error ? reject(Error(packet.error.message)) : resolve(packet.result); });
    socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  }) };
}

test('workspace hook registration merges existing settings and avoids duplicates', { timeout: 20000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-hook-workspace-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-hook-data-'));
  const pipe = '\\\\.\\pipe\\wincmux-hook-workspace-' + randomUUID();
  fs.mkdirSync(path.join(root, '.claude'));
  const claude = path.join(root, '.claude', 'settings.local.json');
  fs.writeFileSync(claude, JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo existing' }] }] } }));
  const core = spawn(exe, ['--data-dir', data, '--pipe', pipe, '--no-tray'], { windowsHide: true, stdio: 'ignore' });
  let client;
  try {
    client = await until(() => connect(pipe).catch(() => null), 'core');
    const id = (await client.rpc('workspace.create', { name: 'Hook workspace', path: root, backend: 'custom' })).workspace.id;
    assert.equal((await client.rpc('workspace.hooks.status', { workspace_id: id, provider: 'claude' })).registered, false);
    assert.equal((await client.rpc('workspace.hooks.ensure', { workspace_id: id, provider: 'claude' })).changed, true);
    assert.equal((await client.rpc('workspace.hooks.ensure', { workspace_id: id, provider: 'claude' })).changed, false);
    assert.equal((await client.rpc('workspace.hooks.ensure', { workspace_id: id, provider: 'codex' })).registered, true);
    const saved = JSON.parse(fs.readFileSync(claude, 'utf8'));
    assert.deepEqual(saved.permissions.allow, ['Bash(ls)']);
    assert.equal(saved.hooks.Stop.length, 2);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.codex', 'hooks.json'), 'utf8')).hooks.Stop.length, 1);
    const params = { workspace_id:id, provider:'claude' };
    const note = saved.hooks.Notification[0];
    note.matcher = 'idle_prompt';
    const user = { type:'command', command:'echo keep' };
    note.hooks.push(user);
    saved.hooks.Stop[1].hooks[0].command = path.join(root, 'old', 'wincmux-core.exe');
    fs.writeFileSync(claude,JSON.stringify(saved));
    const stale = await client.rpc('workspace.hooks.status',params);
    assert.equal(stale.registered,false);
    assert.equal(stale.events,6);
    assert.equal((await client.rpc('workspace.hooks.ensure',params)).registered,true);
    const fixed = JSON.parse(fs.readFileSync(claude,'utf8'));
    assert.deepEqual(fixed.hooks.Notification[0],{matcher:'idle_prompt', hooks:[user]});
    assert.equal(fixed.hooks.Notification[1].matcher,'permission_prompt');
    assert.equal(fixed.hooks.Stop[1].hooks[0].command.toLowerCase(),exe.toLowerCase());
    assert.equal((await client.rpc('workspace.hooks.ensure',params)).changed,false);
    await client.rpc('runtime.shutdown');
  } finally {
    client?.close();
    if (core.exitCode === null) {
      core.kill();
      await new Promise(resolve => core.once('exit', resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

for (const provider of ['codex', 'gemini']) test(provider + ' hook delivers both work excerpts', { timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-codex-report-'));
  const pipe = '\\\\.\\pipe\\wincmux-report-' + randomUUID();
  const core = spawn(exe, ['--data-dir', root, '--pipe', pipe, '--no-tray'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, WINCMUX_TEST_CORE_EXE:exe, WINCMUX_TEST_CONVERSATION_ID:'5aa68522-d211-4803-b291-357338a846ad' } });
  let client;
  try {
    client = await until(() => connect(pipe).catch(() => null), 'core');
    const workspace = (await client.rpc('workspace.create', { name: 'Report', path: root, backend: 'custom' })).workspace;
    if (provider === 'gemini') {
      await assert.rejects(client.rpc('workspace.hooks.ensure',{workspace_id:workspace.id,provider}),/disabled/);
    } else await client.rpc('workspace.hooks.ensure', { workspace_id: workspace.id, provider });
    const session = (await client.rpc('session.run', {
      workspace_id: workspace.id, cmd: process.execPath, cwd: root,
      args: [path.resolve(__dirname, 'agent-fixture.cjs'), '--work-report', ...(provider === 'gemini' ? [] : ['--registered-command']), '--' + provider]
    })).session.session_id;
    const rpc = (method, params = {}) => client.rpc(method, { session_id: session, ...params });
    await until(async () => (await rpc('session.tail')).output.includes('AGENT_FIXTURE_READY'), 'terminal fixture');
    const history = () => rpc('input_history.entries', { workspace_id: workspace.id,
      conversation_id: '5aa68522-d211-4803-b291-357338a846ad' }).then(result => result.items);
    assert.deepEqual(await history(), []);
    for (const [event, excerpt] of [['UserPromptSubmit', 'Run checks'], ['Stop', 'All checks passed']]) {
      const raw = provider === 'gemini' ? ({ UserPromptSubmit: 'BeforeAgent', Stop: 'AfterAgent' })[event] : event;
      await rpc('session.write', { data: '#hook:' + raw + '#' });
      await until(async () => (await client.rpc('agent.list')).items.some(
        item => item.session_id === session && item.hook.last_event === event && item.work_excerpt === excerpt
          && item.conversation_id === '5aa68522-d211-4803-b291-357338a846ad'
      ), event + ' through registered command');
    }
    const completed = await until(async () => (await client.rpc("notify.unread", { workspace_id: workspace.id }))
      .items.find(item => item.kind === "task_done"), "completion notification");
    assert.equal(completed.title, (provider === "codex" ? "Codex" : "Gemini CLI") + " · Completed · Report");
    assert.deepEqual(completed.body.split("\n"), ["Question · Run checks More text", "Response · All checks passed"]);
    assert.deepEqual((await history()).map(row => row.prompt), ['Run checks\nMore text']);
    await rpc('session.write', { data: '\r', history: { event_id: randomUUID(), provider, prompt: 'Run checks\nMore text' } });
    const receipt = (await rpc('agent.list')).items.find(item => item.session_id === session).hook.count;
    const promptEvent = provider === 'gemini' ? 'BeforeAgent' : 'UserPromptSubmit';
    await rpc('session.write', { data: '#hook:' + promptEvent + '#' });
    await until(async () => (await rpc('agent.list')).items.some(
      item => item.session_id === session && item.hook.count === receipt + 1
    ), 'managed send acknowledged');
    assert.deepEqual((await history()).map(row => row.prompt), ['Run checks\nMore text', 'Run checks\nMore text']);
  } finally {
    if (client) await client.rpc('runtime.shutdown_all', { confirmed: true }).catch(() => {});
    client?.close();
    if (core.exitCode === null) core.kill();
  }
});

test('Claude permission notification changes status and clears after tool use', { timeout: 20000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-claude-hook-notice-'));
  const pipe = '\\\\.\\pipe\\wincmux-claude-hook-notice-' + randomUUID();
  const core = spawn(exe, ['--data-dir', root, '--pipe', pipe, '--no-tray'], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, WINCMUX_TEST_CORE_EXE: exe }
  });
  let client;
  try {
    client = await until(() => connect(pipe).catch(() => null), 'core');
    const ws = (await client.rpc('workspace.create', { name: 'Claude notices', path: root, backend: 'custom' })).workspace.id;
    const sid = (await client.rpc('session.run', { workspace_id: ws, cmd: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], cwd: root })).session.session_id;
    const script = path.resolve(__dirname, 'agent-fixture.cjs').replaceAll("'", "''");
    await client.rpc('session.write', { session_id: sid, data: `& '${process.execPath.replaceAll("'", "''")}' '${script}' --claude --work-report\r` });
    const tail = async () => (await client.rpc('session.tail', { session_id: sid })).output;
    await until(async () => (await tail()).includes('AGENT_FIXTURE_READY'), 'Claude fixture');
    const signal = async event => {
      const marker = `HOOK_EXIT:${event}:0`;
      const before = (await tail()).split(marker).length - 1;
      await client.rpc('session.write', { session_id: sid, data: `#hook:${event}#` });
      await until(async () => (await tail()).split(marker).length - 1 > before, event);
    };
    const state = async () => (await client.rpc('agent.list')).items.find(item => item.session_id === sid);
    await signal('SessionStart');
    await signal('UserPromptSubmit');
    assert.equal((await state()).work_excerpt, 'Run checks');
    await signal('Notification');
    assert.equal((await state()).state, 'blocked');
    assert.equal((await client.rpc('notify.unread', { workspace_id: ws })).items.filter(row => row.session_id === sid && row.source_kind === 'hook' && row.kind === 'assistant_prompt').length, 1);
    await signal('PostToolUse');
    assert.equal((await state()).state, 'working');
    assert.equal((await client.rpc('notify.unread', { workspace_id: ws })).items.filter(row => row.session_id === sid && row.source_kind === 'hook' && row.kind === 'assistant_prompt').length, 0);
    await signal('Stop');
    assert.equal((await state()).state, 'done');
    assert.equal((await state()).work_excerpt, 'All checks passed');
    await signal('UserPromptSubmit');
    await signal('StopFailure');
    assert.equal((await state()).state, 'error');
    assert.equal((await client.rpc('notify.unread', { workspace_id: ws })).items.filter(row => row.session_id === sid && row.kind === 'agent_error').length, 1);
    await client.rpc('session.close', { session_id: sid });
    await client.rpc('runtime.shutdown');
  } finally {
    client?.close();
    if (core.exitCode === null) core.kill();
  }
});

for (const linked of [true, false]) test('Claude Code 2.1.358 direct input ' + (linked
  ? 'links Submit and Stop by prompt_id to its input history task'
  : 'without prompt_id keeps input history without a task'), { timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-claude-task-'));
  const pipe = '\\\\.\\pipe\\wincmux-claude-task-' + randomUUID();
  const conversation = randomUUID();
  const core = spawn(exe, ['--data-dir', root, '--pipe', pipe, '--no-tray'], { windowsHide: true, stdio: 'ignore',
    env: { ...process.env, WINCMUX_TEST_CORE_EXE: exe, WINCMUX_TEST_CONVERSATION_ID: conversation } });
  let client;
  try {
    client = await until(() => connect(pipe).catch(() => null), 'core');
    const ws = (await client.rpc('workspace.create', { name: 'Claude tasks', path: root, backend: 'custom' })).workspace.id;
    const sid = (await client.rpc('session.run', { workspace_id: ws, cmd: process.execPath, cwd: root, args: [
      path.resolve(__dirname, 'agent-fixture.cjs'), '--claude', '--work-report', '--claude-direct', ...(linked ? [] : ['--without-prompt-id'])
    ] })).session.session_id;
    const tail = async () => (await client.rpc('session.tail', { session_id: sid })).output;
    await until(async () => (await tail()).includes('AGENT_FIXTURE_READY'), 'Claude direct fixture');
    const state = async () => (await client.rpc('agent.list')).items.find(item => item.session_id === sid);
    const history = async () => (await client.rpc('input_history.entries', { workspace_id: ws, session_id: sid,
      conversation_id: conversation })).items;
    const row = async turn => (await history()).find(item => item.prompt === `Claude request ${turn}\nMore text`);
    const signal = async event => {
      const count = (await state()).hook.count;
      await client.rpc('session.write', { session_id: sid, data: `#hook:${event}#` });
      await until(async () => (await state()).hook.count > count, event + ' accepted').catch(async error => {
        throw Error(`${error.message}; state=${JSON.stringify(await state())}; tail=${JSON.stringify(await tail())}`);
      });
    };
    await signal('SessionStart');
    for (const turn of [1, 2]) {
      await signal('UserPromptSubmit');
      const submitted = await until(() => row(turn), `request ${turn} recorded`);
      if (linked) assert.equal(submitted.task?.state, 'accepted', `request ${turn} task: ${JSON.stringify(submitted)}`);
      else assert.equal(submitted.task, undefined);
      await signal('Stop');
      assert.equal((await state()).conversation_id, conversation);
      assert.equal((await state()).work_excerpt, `Claude result ${turn}`);
    }
    const rows = await history();
    assert.equal(rows.length, 2);
    for (const turn of [1, 2]) {
      const item = await row(turn);
      if (!linked) { assert.equal(item.task, undefined, JSON.stringify(item)); continue; }
      assert.equal(item.task?.state, 'ended', `request ${turn} task: ${JSON.stringify(item)}`);
      assert.equal(item.task.result_excerpt, `Claude result ${turn}`);
      assert.equal(typeof item.task.updated_at, 'number');
    }
    await client.rpc('session.close', { session_id: sid });
    await client.rpc('runtime.shutdown');
  } finally {
    client?.close();
    if (core.exitCode === null) core.kill();
  }
});

test('task changes follow real hook RPCs, review the displayed revision and freeze at Stop', { timeout: 60000 }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wmx-task-diff-'));
  const root = path.join(tmp, 'repo 한글');
  const other = path.join(tmp, 'other');
  for (const dir of [root, other]) fs.mkdirSync(dir);
  const git = (...args) => require('node:child_process').execFileSync('git', args,
    { cwd: root, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (file, value) => fs.writeFileSync(path.join(root, file), value + '\n');
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.hooksPath', path.join(tmp, 'no-hooks'));
  const commit = () => git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    'commit', '--no-gpg-sign', '-qm', 'fixture');
  write('a.txt', 'committed');
  git('add', 'a.txt');
  commit();
  write('a.txt', 'preexisting');
  write('.env.local', 'OLD=1');
  const conversation = randomUUID(), pipe = '\\\\.\\pipe\\wmx-task-diff-' + randomUUID();
  const core = spawn(exe, ['--data-dir', path.join(tmp, 'data'), '--pipe', pipe, '--no-tray'], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, WINCMUX_TEST_CORE_EXE: exe, WINCMUX_TEST_CONVERSATION_ID: conversation }
  });
  let client;
  t.after(async () => {
    client?.close();
    if (core.exitCode === null) {
      const exit = new Promise(resolve => core.once('exit', resolve));
      core.kill();
      await exit;
    }
    fs.rmSync(tmp, { recursive:true, force:true, maxRetries:5 });
  });
  client = await until(() => connect(pipe).catch(() => null), 'isolated core');
  const { rpc } = client;
  const workspace = async dir => (await rpc('workspace.create', { name:path.basename(dir), path:dir, backend:'custom' })).workspace.id;
  const ws = await workspace(root), foreign = await workspace(other);
  const settings = enabled => rpc('task_changes.settings', {workspace_id:ws, enabled});
  assert.equal((await settings()).enabled, false);
  assert.equal((await settings(true)).enabled, true);
  const sid = (await rpc('session.run', {workspace_id:ws, cwd:root, cmd:process.execPath,
    args:[path.resolve(__dirname,'agent-fixture.cjs'), '--claude','--work-report','--claude-direct','--test-edit=a.txt']})).session.session_id;
  const scope = { workspace_id:ws, session_id:sid, conversation_id:conversation };
  await until(async () => (await rpc('session.tail',{session_id:sid})).output.includes('AGENT_FIXTURE_READY'), 'agent ready');
  const signal = async (event, session_id=sid) => {
    await rpc('session.write', {session_id, data:'#hook:' + event + '#'});
    await until(async () => (await rpc('agent.list')).items.find(a=>a.session_id===session_id)?.hook?.last_event === event,event);
  };
  await signal('SessionStart');
  await signal('UserPromptSubmit');
  const entry_id = (await rpc('input_history.entries',scope)).items[0].id;
  const key = {workspace_id:ws, entry_id};
  const list = (scope='all') => rpc('task_changes.list', {...key,scope});
  const ready = async active => until(async () => {
    const r = await list();
    return r.status==='ready' && r.active===active && r;
  },'snapshot ready, active=' + active);
  assert.deepEqual((await ready(true)).files,[]);
  write('a.txt','reviewed');
  write('.env.local','NEW=2');
  const view = await ready(true);
  assert.deepEqual(view.files.map(f=>f.path),['a.txt']);
  assert.equal(view.overlap,false);
  assert.equal(view.files[0].evidence,'interval');
  await signal('PostToolUse');
  assert.equal((await list()).files[0].evidence,'edit_event');
  const diff = async (r,scope='all') => (await rpc('task_changes.diff',{...key,token:r.token,scope,path:'a.txt'})).diff;
  assert.match(await diff(view), /-preexisting/);
  await assert.rejects(rpc('task_changes.diff',{...key,token:view.token,path:'../a.txt'}));
  await assert.rejects(rpc('task_changes.review',{...key,token:'unrelated'}));
  await assert.rejects(rpc('task_changes.list',{...key,workspace_id:foreign}),/Task not found/i);
  write('a.txt','after review');
  await rpc('task_changes.review',{...key,token:view.token});
  const newer = await list('since_review');
  assert.match(await diff(newer,'since_review'),/-reviewed/);
  const second = (await rpc('session.run',{workspace_id:ws,cmd:process.execPath,cwd:root,
    args:[path.resolve(__dirname,'agent-fixture.cjs'),'--claude','--work-report','--claude-direct','--test-edit=a.txt']})).session.session_id;
  await until(async ()=>(await rpc('session.tail',{session_id:second})).output.includes('AGENT_FIXTURE_READY'),'parallel session');
  await signal('SessionStart',second);
  await signal('UserPromptSubmit',second);
  const secondId = (await rpc('input_history.entries',{...scope,session_id:second})).items.find(i=>i.id!==entry_id).id;
  await until(async ()=>(await rpc('task_changes.list',{workspace_id:ws,entry_id:secondId})).overlap,'second task overlap');
  assert.equal((await list()).files[0].concurrent_edit,false);
  await signal('PostToolUse',second);
  await signal('Stop',second);
  git('add','a.txt');
  commit();
  write('새 파일.txt','untracked');
  await signal('Stop');
  const final = await ready(false);
  assert.equal(final.overlap,true);
  assert.equal(final.files.find(f=>f.path==='a.txt').concurrent_edit,true);
  assert.deepEqual(final.files.map(f=>f.path).sort(),['a.txt','새 파일.txt']);
  write('a.txt','outside the task');
  const frozen = await diff(await list());
  assert.match(frozen,/\+after review/);
  assert.doesNotMatch(frozen,/outside the task|committed/);
  const hidden = await rpc('input_history.hide',key);
  await assert.rejects(list(),/Task not found/i);
  await rpc('input_history.restore',{workspace_id:ws,batch_id:hidden.batch_id});
  await settings(false);
  await settings(true);
  assert.equal((await list()).status,'unavailable');
  await rpc('session.close',{session_id:second});
  await rpc('session.close',{session_id:sid});
});

test('hook receipt is process-bound and follow-up submits once only after hook-confirmed completion', { timeout: 60000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-agent-'));
  const pipe = '\\\\.\\pipe\\wincmux-agent-' + randomUUID();
  const core = spawn(exe, ['--data-dir', root, '--pipe', pipe, '--no-tray'], {
    windowsHide: true, stdio: ['ignore','pipe','pipe'], env: { ...process.env, WINCMUX_TEST_CORE_EXE: exe }
  });
  let errors = '';
  let lastConnectError = '';
  core.stderr.on('data', data => { errors += data; });
  let client;
  try {
    client = await until(() => connect(pipe).catch(err => { lastConnectError = String(err); return null; }), 'core').catch(err => {
      throw Error(`${err.message}; pipe=${JSON.stringify(pipe)}; connect=${lastConnectError}; exit=${core.exitCode}; stderr=${errors}; log=${fs.existsSync(path.join(root,'core.log')) ? fs.readFileSync(path.join(root,'core.log'),'utf8') : 'none'}`);
    });
    const ws = (await client.rpc('workspace.create', { name: 'Agent fixture', path: root, backend: 'custom' })).workspace.id;
    const shell = await client.rpc('session.run', { workspace_id: ws, cmd: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], cwd: root });
    const sid = shell.session.session_id;
    const fixture = path.resolve(__dirname, 'agent-fixture.cjs').replaceAll("'", "''");
    const node = process.execPath.replaceAll("'", "''");
    await client.rpc('session.write', { session_id: sid, data: `& '${node}' '${fixture}'\r` });
    const tail = async () => (await client.rpc('session.tail', { session_id: sid })).output;
    await until(async () => (await tail()).includes('AGENT_FIXTURE_READY'), 'fixture');
    const signal = async event => {
      const marker = `HOOK_EXIT:${event}:0`;
      const before = (await tail()).split(marker).length - 1;
      await client.rpc('session.write', { session_id: sid, data: `#hook:${event}#` });
      await until(async () => (await tail()).split(marker).length - 1 > before, event);
    };
    const state = async () => (await client.rpc('agent.list')).items.find(item => item.session_id === sid);
    assert.equal((await state()).hook.received, false);
    await assert.rejects(client.rpc('agent.hook', { session_id: sid, token: 'wrong', provider: 'codex', event: 'Stop', hook_pid: process.pid, hook_started: 0 }), /invalid session binding/);
    await signal('SessionStart');
    await signal('UserPromptSubmit');
    assert.equal((await state()).state, 'working');
    assert.equal((await state()).source, 'hook');
    assert.equal((await state()).hook.provider, 'codex');
    assert.ok(!JSON.stringify(await state()).includes('must never reach WinCMux'));
    await client.rpc('session.write', { session_id: sid, data: '#paste-on#' });
    await until(async () => (await tail()).includes('PASTE_MODE_ON'), 'paste mode');
    const due = Math.floor(Date.now() / 1000) + 1;
    await assert.rejects(client.rpc('followup.schedule', { session_id: sid, prompt: '!echo unsafe', due_at: due }), /cannot start with/);
    const first = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Follow up once', delivery_mode: 'after_completion' });
    const second = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Second follow-up', due_at: due });
    assert.equal((await client.rpc('followup.list', { session_id: sid })).items.length, 2);
    await signal('PermissionRequest');
    await sleep(2300);
    let rows = (await client.rpc('followup.list')).items;
    assert.equal(rows.find(row => row.id === first.id).status, 'pending');
    assert.equal((await state()).state, 'blocked');
    assert.equal((await client.rpc('notify.unread', { workspace_id: ws })).items.filter(row => row.session_id === sid && row.source_kind === 'hook' && row.kind === 'assistant_prompt').length, 1);
    await signal('PostToolUse');
    assert.equal((await state()).state, 'working');
    assert.equal((await client.rpc('notify.unread', { workspace_id: ws })).items.filter(row => row.session_id === sid && row.source_kind === 'hook' && row.kind === 'assistant_prompt').length, 0);
    await signal('Stop');
    await until(async () => (await client.rpc('followup.list')).items.find(row => row.id === first.id)?.status === 'sent', 'first delivery', 8000).catch(async err => {
      throw Error(`${err.message}; rows=${JSON.stringify((await client.rpc('followup.list')).items)}; state=${JSON.stringify(await state())}; tail=${JSON.stringify(await tail())}; log=${fs.readFileSync(path.join(root,'core.log'),'utf8')}`);
    });
    await until(async () => (await tail()).includes(`RECEIVED:${Buffer.from('Follow up once').toString('base64')}`), 'submitted prompt');
    rows = (await client.rpc('followup.list')).items;
    assert.equal(rows.find(row => row.id === second.id).status, 'pending');
    await signal('Stop');
    await sleep(2200);
    assert.equal((await client.rpc('followup.list')).items.find(row => row.id === second.id).status, 'pending');
    await signal('UserPromptSubmit');
    await signal('Stop');
    await until(async () => (await client.rpc('followup.list')).items.find(row => row.id === second.id)?.status === 'sent', 'timed delivery');
    await signal('UserPromptSubmit');
    await signal('Stop');
    const third = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Wait for another completion', delivery_mode: 'after_completion' });
    await signal('Stop');
    await sleep(2200);
    assert.equal((await client.rpc('followup.list')).items.find(row => row.id === third.id).status, 'pending');
    await client.rpc('followup.pause', { id: third.id });
    assert.equal((await client.rpc('followup.list')).items.find(row => row.id === third.id).status, 'paused');
    await client.rpc('followup.resume', { id: third.id });
    await client.rpc('followup.cancel', { id: third.id });
    assert.equal((await client.rpc('followup.list')).items.find(row => row.id === third.id).status, 'cancelled');
    assert.equal((await state()).state, 'done');
    assert.equal((await tail()).split('RECEIVED:').length - 1, 2);
    const fourth = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Never submit after exit', due_at: Math.floor(Date.now()/1000)+60 });
    await signal('SessionEnd');
    assert.equal((await client.rpc('followup.list')).items.find(row => row.id === fourth.id).status, 'failed');
    assert.equal((await state()).hook.active, false);
    await signal('SessionStart');
    const fifth = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Never submit after process exit', due_at: Math.floor(Date.now()/1000)+60 });
    await client.rpc('session.write', { session_id: sid, data: '#exit#' });
    await until(async () => (await client.rpc('followup.list')).items.find(row => row.id === fifth.id)?.status === 'failed', 'agent process exit');
    assert.equal((await state()).hook.active, false);
    await client.rpc('session.close', { session_id: sid });
    assert.equal((await client.rpc('followup.list')).items.find(row => row.id === fourth.id).status, 'failed');
    await client.rpc('runtime.shutdown');
  } finally {
    client?.close();
    if (core.exitCode === null) core.kill();
  }
});

test('a fresh Claude composer sends a queued prompt before any completion', { timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-claude-start-'));
  const pipe = '\\\\.\\pipe\\wincmux-claude-start-' + randomUUID();
  const agent = path.join(root, 'claude.exe');
  fs.copyFileSync(process.execPath, agent);
  const core = spawn(exe, ['--data-dir', root, '--pipe', pipe, '--no-tray'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  let client;
  try {
    client = await until(() => connect(pipe).catch(() => null), 'core');
    const ws = (await client.rpc('workspace.create', { name: 'Claude startup', path: root, backend: 'custom' })).workspace.id;
    const sid = (await client.rpc('session.run', { workspace_id: ws, cmd: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], cwd: root })).session.session_id;
    const script = path.resolve(__dirname, 'terminal-followup-fixture.cjs').replaceAll("'", "''");
    await client.rpc('session.write', { session_id: sid, data: `& '${agent.replaceAll("'", "''")}' '${script}' --startup-claude\r` });
    const tail = async () => (await client.rpc('session.tail', { session_id: sid })).output;
    await until(async () => (await tail()).includes('Claude Code v'), 'Claude initial screen');
    const row = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Hello on startup', delivery_mode: 'when_ready' });
    const status = async () => (await client.rpc('followup.list', { session_id: sid })).items.find(item => item.id === row.id)?.status;
    await until(async () => (await status()) === 'sent', 'first prompt sent without Stop', 12000).catch(async error => {
      throw Error(`${error.message}; status=${await status()}; agent=${JSON.stringify(await client.rpc('agent.list'))}; tail=${JSON.stringify(await tail())}`);
    });
    await until(async () => (await tail()).includes(`RECEIVED:${Buffer.from('Hello on startup').toString('base64')}`), 'Claude received first prompt');
    await client.rpc('session.close', { session_id: sid });
    await client.rpc('runtime.shutdown');
  } finally {
    client?.close();
    if (core.exitCode === null) core.kill();
  }
});

test('Codex queues through a pasted draft redraw and waits until the next turn', { timeout: 25000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-codex-redraw-'));
  const pipe = '\\\\.\\pipe\\wincmux-codex-redraw-' + randomUUID();
  const agent = path.join(root, 'codex.exe');
  fs.copyFileSync(process.execPath, agent);
  const core = spawn(exe, ['--data-dir', root, '--pipe', pipe, '--no-tray'], { windowsHide: true, stdio: 'ignore' });
  let client;
  try {
    client = await until(() => connect(pipe).catch(() => null), 'core');
    const ws = (await client.rpc('workspace.create', { name: 'Codex redraw', path: root, backend: 'custom' })).workspace.id;
    const sid = (await client.rpc('session.run', {
      workspace_id: ws, cmd: agent, args: [path.join(__dirname, 'terminal-followup-fixture.cjs'), '--osc-codex'], cwd: root
    })).session.session_id;
    const call = (method, params = {}) => client.rpc(method, { session_id: sid, ...params });
    const schedule = prompt => call('followup.schedule', { prompt, delivery_mode: 'when_ready' });
    const receipt = async prompt => (await call('session.tail')).output.includes('RECEIVED:' + Buffer.from(prompt).toString('base64'));
    const status = async id => (await call('followup.list')).items.find(item => item.id === id);
    const first = await schedule('First Codex input');
    const second = await schedule('Second Codex input');
    await until(async () => {
      const row = await status(first.id);
      if (row?.status === 'failed') throw Error(row.result);
      return await receipt('First Codex input');
    }, 'first Codex input accepted after the paste redraw').catch(async error => {
      const agent = (await call('agent.list')).items.find(item => item.session_id === sid);
      throw Error(`${error.message}; detector=${JSON.stringify(agent)}; status=${(await status(first.id))?.status}; tail=${JSON.stringify((await call('session.tail')).output.slice(-1500))}`);
    });
    assert.equal((await status(second.id)).status, 'pending');
    assert.equal(await receipt('Second Codex input'), false);
    await call('session.write', { data: '#finish#' });
    await until(() => receipt('Second Codex input'), 'second Codex input accepted after idle');
    await call('session.close');
    await client.rpc('runtime.shutdown');
  } finally {
    client?.close();
    if (core.exitCode === null) core.kill();
  }
});

for (const launch of ['native', 'npm-wrapper']) {
  test(`Gemini ${launch} queues at startup and sends the next prompt after Ready`, { timeout: 45000 }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `wincmux-gemini-${launch}-`));
    const pipe = '\\\\.\\pipe\\wincmux-gemini-' + randomUUID();
    const fixture = path.resolve(__dirname, 'terminal-followup-fixture.cjs').replaceAll("'", "''");
    const node = process.execPath.replaceAll("'", "''");
    const agent = path.join(root, 'gemini.exe');
    let launchCommand;
    if (launch === 'native') {
      fs.copyFileSync(process.execPath, agent);
      launchCommand = `& '${agent.replaceAll("'", "''")}' '${fixture}' --startup-gemini\r`;
    } else {
      const wrapper = path.join(root, 'gemini.ps1');
      fs.writeFileSync(wrapper, `& '${node}' '${fixture}' --startup-gemini --mcp-child\n`);
      launchCommand = `& '${wrapper.replaceAll("'", "''")}'\r`;
    }
    const core = spawn(exe, ['--data-dir', root, '--pipe', pipe, '--no-tray'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    let client;
    try {
      client = await until(() => connect(pipe).catch(() => null), 'core');
      const ws = (await client.rpc('workspace.create', { name: 'Gemini fixture', path: root, backend: 'custom' })).workspace.id;
      const sid = (await client.rpc('session.run', { workspace_id: ws, cmd: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], cwd: root })).session.session_id;
      await client.rpc('session.write', { session_id: sid, data: launchCommand });
      const tail = async () => (await client.rpc('session.tail', { session_id: sid })).output;
      const state = async () => (await client.rpc('agent.list')).items.find(item => item.session_id === sid);
      const status = async id => (await client.rpc('followup.list', { session_id: sid })).items.find(item => item.id === id)?.status;
      await until(async () => (await tail()).includes('Type your message or @path/to/file'), 'Gemini composer');
      if (launch === 'npm-wrapper') await until(async () => (await tail()).includes('MCP_CHILD_READY'), 'nested MCP process');
      const first = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Gemini first', delivery_mode: 'when_ready' });
      await until(async () => (await status(first.id)) === 'sent', 'Gemini startup delivery', 12000).catch(async error => {
        throw Error(`${error.message}; state=${JSON.stringify(await state())}; tail=${JSON.stringify(await tail())}`);
      });
      await until(async () => (await tail()).includes(`RECEIVED:${Buffer.from('Gemini first').toString('base64')}`), 'first Gemini prompt');
      const second = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Gemini second', delivery_mode: 'after_completion' });
      await sleep(2200);
      assert.equal(await status(second.id), 'pending', 'Working title must hold the next prompt');
      await client.rpc('session.write', { session_id: sid, data: '#finish##draft#' });
      await until(async () => (await state()).terminal_completed_count > 0, 'Gemini Ready transition');
      await until(async () => (await status(second.id)) === 'sent', 'Gemini sends after completion', 12000).catch(async error => {
        throw Error(`${error.message}; state=${JSON.stringify(await state())}; tail=${JSON.stringify(await tail())}`);
      });
      await until(async () => (await tail()).includes(`RECEIVED:${Buffer.from('Gemini second').toString('base64')}`), 'second Gemini prompt');
      await client.rpc('session.close', { session_id: sid });
      await client.rpc('runtime.shutdown');
    } finally {
      client?.close();
      if (core.exitCode === null) core.kill();
    }
  });
}

test('a running Codex terminal accepts a follow-up without hook setup and submits after readiness', { timeout: 45000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-terminal-followup-'));
  const pipe = '\\\\.\\pipe\\wincmux-terminal-followup-' + randomUUID();
  const agent = path.join(root, 'codex.exe');
  fs.copyFileSync(process.execPath, agent);
  const core = spawn(exe, ['--data-dir', root, '--pipe', pipe, '--no-tray'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  let client;
  let stderr = '';
  core.stderr.on('data', chunk => { stderr += chunk; });
  try {
    client = await until(() => connect(pipe).catch(() => null), 'core');
    const ws = (await client.rpc('workspace.create', { name: 'No-hook follow-up', path: root, backend: 'custom' })).workspace.id;
    const sid = (await client.rpc('session.run', { workspace_id: ws, cmd: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], cwd: root })).session.session_id;
    const script = path.resolve(__dirname, 'terminal-followup-fixture.cjs').replaceAll("'", "''");
    await client.rpc('session.write', { session_id: sid, data: `& '${agent.replaceAll("'", "''")}' '${script}'\r` });
    const tail = async () => (await client.rpc('session.tail', { session_id: sid })).output;
    await until(async () => (await tail()).includes('Codex task running'), 'agent started');
    const state = async () => (await client.rpc('agent.list')).items.find(item => item.session_id === sid);
    assert.equal((await state()).hook.received, false);
    const followup = await client.rpc('followup.schedule', { session_id: sid, prompt: 'No hook needed', delivery_mode: 'after_completion' }).catch(error => { throw Error(`native schedule: ${error}; log=${fs.readFileSync(path.join(root, 'core.log'), 'utf8')}`); });
    const row = async () => (await client.rpc('followup.list', { session_id: sid })).items.find(item => item.id === followup.id);
    assert.equal((await row()).provider, 'terminal');
    await sleep(2200);
    assert.equal((await row()).status, 'pending', 'working task must not receive the prompt');
    await client.rpc('session.write', { session_id: sid, data: '#finish#' });
    await until(async () => (await state()).terminal_completed_count > 0, 'redrawn Codex completion');
    await client.rpc('session.write', { session_id: sid, data: '#draft#' });
    await until(async () => (await state()).terminal_prompt_visible && !(await state()).terminal_prompt_empty, 'CLI draft visible');
    await until(async () => (await row()).status === 'sent', 'follow-up clears Codex draft and submits', 10000).catch(async error => {
      throw Error(`${error.message}; row=${JSON.stringify(await row())}; state=${JSON.stringify(await state())}; tail=${JSON.stringify(await tail())}; stderr=${stderr}; log=${fs.readFileSync(path.join(root, 'core.log'), 'utf8')}`);
    });
    await until(async () => (await tail()).includes(`RECEIVED:${Buffer.from('No hook needed').toString('base64')}`), 'prompt submitted');
    await client.rpc('session.write', { session_id: sid, data: '#finish#' });
    await until(async () => (await state()).terminal_ready === true, 'agent ready for immediate delivery', 10000);
    const immediate = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Send while idle', delivery_mode: 'when_ready' });
    await until(async () => (await client.rpc('followup.list', { session_id: sid })).items.find(item => item.id === immediate.id)?.status === 'sent', 'idle agent immediate submission', 10000);
    await until(async () => (await tail()).includes(`RECEIVED:${Buffer.from('Send while idle').toString('base64')}`), 'immediate prompt submitted');
    const future = await client.rpc('followup.schedule', { session_id: sid, prompt: 'Do not send after exit', due_at: Math.floor(Date.now()/1000)+60 }).catch(error => { throw Error(`future schedule: ${error}; log=${fs.readFileSync(path.join(root, 'core.log'), 'utf8')}`); });
    await client.rpc('session.write', { session_id: sid, data: '#exit#' });
    await until(async () => (await client.rpc('followup.list', { session_id: sid })).items.find(item => item.id === future.id)?.status === 'failed', 'agent exit cancels future delivery');
    await client.rpc('session.close', { session_id: sid });
    const nodeSession = (await client.rpc('session.run', { workspace_id: ws, cmd: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], cwd: root })).session.session_id;
    await client.rpc('session.write', { session_id: nodeSession, data: `& '${process.execPath.replaceAll("'", "''")}' '${script}'\r` });
    const nodeTail = async () => (await client.rpc('session.tail', { session_id: nodeSession })).output;
    await until(async () => (await nodeTail()).includes('Codex task running'), 'Node-launched agent started');
    const nodeFollowup = await client.rpc('followup.schedule', { session_id: nodeSession, prompt: 'Node agent follow-up', delivery_mode: 'after_completion' }).catch(error => { throw Error(`node schedule: ${error}; log=${fs.readFileSync(path.join(root, 'core.log'), 'utf8')}`); });
    await client.rpc('session.write', { session_id: nodeSession, data: '#finish#' });
    await until(async () => (await client.rpc('followup.list', { session_id: nodeSession })).items.find(item => item.id === nodeFollowup.id)?.status === 'sent', 'Node-launched agent follow-up', 10000).catch(async error => {
      throw Error(`${error.message}; row=${JSON.stringify((await client.rpc('followup.list', { session_id: nodeSession })).items.find(item => item.id === nodeFollowup.id))}; state=${JSON.stringify((await client.rpc('agent.list')).items.find(item => item.session_id === nodeSession))}; tail=${JSON.stringify(await nodeTail())}; log=${fs.readFileSync(path.join(root, 'core.log'), 'utf8')}`);
    });
    await until(async () => (await nodeTail()).includes(`RECEIVED:${Buffer.from('Node agent follow-up').toString('base64')}`), 'Node agent prompt submitted');
    await client.rpc('session.close', { session_id: nodeSession });
    await client.rpc('runtime.shutdown');
  } finally {
    client?.close();
    if (core.exitCode === null) core.kill();
  }
});
