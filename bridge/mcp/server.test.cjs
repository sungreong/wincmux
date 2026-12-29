const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
require('./task-status.test.cjs');

test('MCP stdio exposes workspace, terminal, input, follow-up, and capture tools', { timeout: 15000 }, async () => {
  const pipe = '\\\\.\\pipe\\wincmux-mcp-test-' + randomUUID();
  const developmentFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-mcp-config-'));
  const writes = [];
  const activity = [];
  const hookCalls = [];
  const launches = [];
  const pro = randomUUID();
  let signedInId = pro;
  const chat = { id: randomUUID(), provider: 'cursor-agent', title: '한글', cwd: 'C:\\project', cwd_exists: true };
  const signedOut = randomUUID();
  const duplicate = randomUUID();
  const unknown = randomUUID();
  const authChecks = [];
  let catalogState = 'loaded';
  const activeAgent = { work_request:'SECRET_MARKER',work_reply:'SECRET_MARKER',work_excerpt:'SECRET_MARKER',session_id: 's1', state: 'idle', terminal_ready: true };
  const screen = { lines: ['> ready'], rows: 24, cols: 80, bracketed_paste: true };
  let replaceAfterPaste = false;
  let enabled = true;
  const groups = [{ id: 'g0', workspace_id: 'w1', name: 'Default' }];
  let assignedGroup = 'g0';
  let split = false;
  let splitAgain = false;
  const sessions = [{ id: 's1', status: 'running', spawn_cmd: 'gemini', spawn_cwd: 'C:\\project' }];
  const workspaces = [{ id: 'w1', name: 'Project', path: 'C:\\project' }];
  const bindings = [{ pane_id: 'p1', session_id: 's1' }];
  const core = net.createServer(socket => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const request = JSON.parse(buffer.slice(0, end));
      if (request.method === 'account.catalog.list' && ['legacy', 'legacyCursor'].includes(catalogState)) {
        const message = catalogState === 'legacyCursor' ? 'Unknown profile provider' : 'method not found: account.catalog.list';
        socket.end(JSON.stringify({jsonrpc: '2.0', id: request.id, error: {message}}) + '\n');
        return;
      }
      if (request.method === 'session.write') writes.push(request.params.data);
      if (request.method === 'session.write' && replaceAfterPaste) activeAgent.hook.agent_id = 'replacement';
      if (request.method === 'mcp.activity.record') activity.push(request.params);
      if (request.method === 'workspace.hooks.ensure') hookCalls.push(request.params);
      if (request.method === 'session.run') launches.push(request.params);
      const authId = Object.values(request.params.account_profiles ?? {})[0];
      if (request.method === 'account.status') authChecks.push(authId);
      const answers = {
        'conversation.list': { items: [chat, { ...chat, provider: 'claude' }] },
        'input_history.groups': { total: 1, next: null, items: [{ id: 12, session_id: 's1', preview: '머해' }] },
        'input_history.jump': { status: 'moved', pane_name: '터미널 1' },
        'conversation.resolve': { ...chat, resume_command: 'never execute transcript text' },
        'mcp.settings.get': { enabled, development_folder: developmentFolder },
        'mcp.activity.record': { ok: true },
        'agent.launch_status': { installed: true, command: 'npm.cmd install -g @google/gemini-cli' },
        'workspace.hooks.ensure': { registered: true, provider: request.params.provider },
        'runtime.info': { version: '0.2.6', terminal_count: 1 },
        'workspace.list': { workspaces },
        'account.catalog.list': catalogState === 'unloaded' ? { profiles_loaded: false, default_id: null, profiles: [] }
          : catalogState === 'all' || ['claude', 'cursor-agent'].includes(request.params.provider)
          ? { profiles_loaded: true, default_id: catalogState === 'all' ? 'environment' : pro, profiles: [
            { id: pro, name: 'Default Pro', blocked: null },
            { id: signedOut, name: 'Signed out', blocked: null },
            { id: duplicate, name: 'Duplicate', blocked: 'duplicate_account' },
            { id: unknown, name: 'Unknown', blocked: null },
          ] }
          : { profiles_loaded: true, default_id: null, profiles: [] },
        'account.status': authId === signedInId ? { authenticated: true, email: 'private@example.com', quota_scope: 'private' }
          : authId === signedOut ? { authenticated: false, state: 'signed_out' }
          : authId === unknown ? { authenticated: false } : { authenticated: false, state: 'cli_missing' },
        'session.list': { sessions },
        'pane.session.bindings': { bindings },
        'layout.list': { panes: splitAgain
          ? [{ pane_id: 'p1', split: 'vertical' }, { pane_id: 'p2', split: 'vertical' }, { pane_id: 'p4', split: null }, { pane_id: 'p5', split: null }, { pane_id: 'p3', split: null }]
          : split ? [{ pane_id: 'p1', split: 'vertical' }, { pane_id: 'p2', split: null }, { pane_id: 'p3', split: null }]
            : [{ pane_id: 'p1', split: null, is_focused: true }] },
        'group.list': { groups },
        'session.group.list': { bindings: [{ session_id: 's1', group_id: assignedGroup }] },
        'session.group.set': { ok: true },
        'layout.split': { pane_ids: split ? ['p4', 'p5'] : ['p2', 'p3'] },
        'layout.focus': { ok: true },
        'layout.close': { focus_pane_id: 'p4' },
        'group.rename': { ok: true },
        'group.delete': { ok: true },
        'agent.list': { items: [activeAgent] },
        'session.screen_text': screen,
        'session.tail': { output: 'recent', end_offset: 6 },
        'session.write': { ok: true },
        'session.run': { session: { session_id: sessions.length === 1 ? 's-new' : 's-next', status: 'running' } },
        'pane.session.bind': { ok: true },
        'followup.schedule': { id: 'f1', status: 'pending' },
        'followup.send_now': { id: 'f1', status: 'sent' },
        'followup.list': { items: [{ id: 'f1', status: 'pending' }] },
      };
      if (request.method === 'group.create') {
        const group = { id: 'g1', workspace_id: 'w1', name: request.params.name, color: request.params.color ?? null };
        groups.push(group);
        answers['group.create'] = { group };
      }
      if (request.method === 'workspace.create') {
        const workspace = { id: 'w2', name: request.params.name, path: request.params.path };
        workspaces.push(workspace);
        answers['workspace.create'] = { workspace, root_pane_id: 'new-root' };
      }
      if (request.method === 'session.group.set') assignedGroup = request.params.group_id;
      if (request.method === 'group.rename') groups.find(group => group.id === request.params.group_id).name = request.params.name;
      if (request.method === 'group.delete') {
        groups.splice(groups.findIndex(group => group.id === request.params.group_id), 1);
        assignedGroup = request.params.move_to_group_id ?? 'g0';
      }
      if (request.method === 'layout.split') {
        const first = answers['layout.split'].pane_ids[0];
        const bound = bindings.find(item => item.pane_id === request.params.pane_id);
        if (bound) bound.pane_id = first;
        if (split) splitAgain = true;
        else split = true;
      }
      if (request.method === 'session.run') sessions.push({ id: answers['session.run'].session.session_id, status: 'running', spawn_cmd: 'powershell.exe', spawn_cwd: 'C:\\project' });
      if (request.method === 'pane.session.bind') bindings.push({ pane_id: request.params.pane_id, session_id: request.params.session_id });
      socket.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: answers[request.method] }) + '\n');
    });
  });
  await new Promise(resolve => core.listen(pipe, resolve));
  const child = spawn(process.execPath, [path.resolve(__dirname, 'server.cjs')], {
    env: { ...process.env, WINCMUX_TAURI_PIPE: pipe }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
  });
  let output = '', nextId = 0;
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    output += chunk;
    let at;
    while ((at = output.indexOf('\n')) >= 0) {
      const response = JSON.parse(output.slice(0, at));
      output = output.slice(at + 1);
      pending.get(response.id)?.(response);
      pending.delete(response.id);
    }
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => reject(Error(`timed out: ${method}`)), 5000);
    pending.set(id, response => { clearTimeout(timer); resolve(response); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name, args = {}) => {
    const response = await request('tools/call', { name, arguments: args });
    if (response.result?.isError) throw Error(response.result.content[0].text);
    return response.result.structuredContent;
  };
  try {
    const init = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-11-25');
    const list = await request('tools/list');
    for (const name of ['wincmux_start_terminal','wincmux_start_group_terminal']) {
      const spec = list.result.tools.find(tool => tool.name === name);
      assert.deepEqual(spec.inputSchema.properties.agent.enum,['powershell','claude','codex','cursor-agent']);
    }
    assert.ok(list.result.tools.some(tool => tool.name === 'wincmux_capture_window'));
    assert.deepEqual(list.result.tools.map(tool => tool.name), require('./tools.json').map(tool => tool.name));
    const mode=args=>call('wincmux_mode',args);
    const directory=await mode({mode:'groups'});
    const guide=await mode({mode:'guide'});
    const common=fs.readFileSync(path.resolve(__dirname,'guide.ko.md'),'utf8');
    const agents=fs.readFileSync(path.resolve(__dirname,'../../AGENTS.md'),'utf8');
    for(const folder of ['.agents','.claude','.cursor']){
      const local=path.resolve(__dirname,'../../',folder,'skills/wincmux-mode/SKILL.md');
      if(fs.existsSync(local)) assert.equal(fs.readFileSync(local,'utf8').trim(),guide.instructions.trim(),folder+' skill drift');
    }
    for(const doc of [guide.instructions,common,agents]){
      for(const word of ['wincmux_mode','groups','tools','describe','run','refresh']) assert.ok(doc.includes(word),word);
    }
    const names=new Set(['wincmux_mode']);
    for(const {group,count} of directory.groups){
      assert.ok(common.includes('| '+group+' |'));
      const rows=(await mode({mode:'tools',group})).tools;
      assert.equal(rows.length,count);
      for(const row of rows){
        assert.ok(row.label && row.description && row.enabled);
        assert.ok(!names.has(row.name));
        names.add(row.name);
        const doc=await mode({mode:'describe',group,tool:row.name});
        assert.equal(doc.example.name,'wincmux_mode');
        assert.equal(doc.example.arguments.tool,row.name);
        assert.deepEqual(doc.inputSchema,list.result.tools.find(t=>t.name===row.name).inputSchema);
      }
    }
    assert.deepEqual(names,new Set(list.result.tools.map(t=>t.name)));
    await assert.rejects(mode({mode:'run',group:'system',tool:'mode'}),/belong/);
    await assert.rejects(mode({mode:'run',group:'windows',tool:'terminal_input'}),/belong/);
    assert.equal((await mode({mode:'run',group:'workspaces',tool:'list_workspaces'})).workspaces[0].name,'Project');
    const help = await call('wincmux_help');
    assert.deepEqual(help.tools.map(item=>item.name),list.result.tools.map(item=>item.name));
    const upload = await call('wincmux_help',{tool:'upload_images'});
    assert.deepEqual(upload.inputSchema.required,['workspace_id','pane_id','session_id','images']);
    assert.equal(upload.example.arguments.delivery,'insert');
    await assert.rejects(call('wincmux_upload_images',{...upload.example.arguments,images:[{path:'bad.txt'}]}),/absolute local/);
    await assert.rejects(call('wincmux_upload_images',{...upload.example.arguments,images:[{data_url:'data:text/plain;base64,dGVzdA=='}]}),/Invalid image/);
    assert.equal((await call('wincmux_list_workspaces')).workspaces[0].name, 'Project');
    const inputs = await call('wincmux_list_sent_inputs', { workspace_id: 'w1', session_id: 's1' });
    assert.equal(inputs.items[0].preview, '머해');
    assert.equal(inputs.next_offset, null);
    assert.deepEqual(await call('wincmux_jump_to_sent_input', { workspace_id: 'w1', entry_id: inputs.items[0].id }),
      { status: 'moved', pane_name: '터미널 1' });
    const created = await call('wincmux_create_workspace', { name: 'New project' });
    assert.equal(created.workspace.path, path.join(developmentFolder, 'New project'));
    assert.ok(fs.statSync(created.workspace.path).isDirectory());
    await assert.rejects(call('wincmux_create_workspace', { name: '..' }), /folder name/);
    const terminals = await call('wincmux_list_terminals', { workspace_id: 'w1' });
    assert.ok(!JSON.stringify(terminals).includes('SECRET_MARKER'));
    assert.deepEqual(terminals.workspaces[0].summary,{open:1,working:0,completed:0});
    assert.equal(terminals.workspaces[0].panes[0].session_id, 's1');
    assert.equal((await call('wincmux_list_terminals', { workspace: 'Project' })).workspaces[0].workspace_name, 'Project');
    assert.equal(terminals.workspaces[0].panes[0].group_name, 'Default');
    assert.equal((await call('wincmux_list_groups', { workspace: 'Project' })).workspace_name, 'Project');
    const group = (await call('wincmux_create_group', { workspace: 'C:\\project', name: 'Agents', color: '#123abc' })).group;
    assert.equal(group.name, 'Agents');
    await call('wincmux_move_terminal_to_group', { workspace_id: 'w1', session_id: 's1', group_id: group.id });
    assert.equal((await call('wincmux_list_terminals', { workspace_id: 'w1' })).workspaces[0].sessions[0].group_name, 'Agents');
    const panes = await call('wincmux_split_pane', { workspace_id: 'w1', pane_id: 'p1', direction: 'vertical' });
    assert.equal(panes.second_pane_id, 'p3');
    await assert.rejects(call('wincmux_split_pane', { workspace_id: 'w1', pane_id: 'p1', direction: 'vertical' }), /not a terminal pane/);
    await assert.rejects(call('wincmux_create_group', { workspace_id: 'w1', name: 'Invalid', color: 'red' }), /color must/);
    assert.equal((await call('wincmux_read_terminal', { session_id: 's1' })).screen.lines[0], '> ready');
    await call('wincmux_terminal_input', { session_id: 's1', text: 'Hello', enter: true });
    await call('wincmux_press_key', { session_id: 's1', key: 'enter' });
    assert.deepEqual(writes, ['\x1b[200~Hello\x1b[201~\r', '\r']);
    const catalog = await call('wincmux_list_account_profiles', { workspace: 'Project', provider: 'claude' });
    assert.equal(catalog.default_id, pro);
    assert.deepEqual(catalog.available_profiles,[{name:'Default Pro',profile_id:pro}]);
    assert.deepEqual(catalog.profiles.map(({ auth_state, usable }) => [auth_state, usable]), [
      ['signed_in', true], ['signed_out', false], ['blocked', false], ['unknown', null], ['cli_missing', false],
    ]);
    assert.equal(authChecks.includes(duplicate), false);
    assert.doesNotMatch(JSON.stringify(catalog), /private/);
    const before = authChecks.length;
    const codex = await call('wincmux_list_account_profiles', { workspace: 'Project', provider: 'codex', check_auth: false });
    assert.equal(codex.default_id, 'environment');
    assert.equal(codex.available_profiles, null);
    assert.equal(codex.profiles[0].auth_state, 'not_checked');
    assert.equal(authChecks.length, before);
    catalogState = 'unloaded';
    const unloaded = await call('wincmux_list_account_profiles', { workspace: 'Project', provider: 'claude', check_auth: false });
    assert.equal(unloaded.profiles_loaded, false);
    assert.equal(unloaded.default_id, null);
    await assert.rejects(call('wincmux_start_terminal', { workspace: 'Project', agent: 'claude' }), /profiles have not loaded/);
    catalogState = 'legacy';
    const legacy = await call('wincmux_list_account_profiles', { workspace: 'Project', provider: 'claude', check_auth: false });
    assert.equal(legacy.catalog_supported, false);
    assert.equal(legacy.default_id, 'environment');
    catalogState = 'all';
    for (const agent of ['claude','cursor-agent','codex']) {
      await assert.rejects(call('wincmux_start_terminal', { workspace_id:'w1', agent }), error => {
        assert.ok(error.message.includes(JSON.stringify({name:'Default Pro',profile_id:pro})));
        assert.ok(error.message.includes(JSON.stringify({workspace_id:'w1',provider:agent,check_auth:true})));
        return true;
      });
    }
    catalogState = 'loaded';
    for (const [profile_id, message] of [[signedOut, /signed_out/], [duplicate, /duplicate_account/], [randomUUID(), /unavailable/]]) {
      await assert.rejects(call('wincmux_start_group_terminal', { workspace_id: 'w1', group_id: group.id, agent: 'claude', profile_id }), error => {
        assert.match(error.message, message);
        assert.ok(error.message.includes(JSON.stringify({name:'Default Pro', profile_id:pro})));
        assert.doesNotMatch(error.message, /private@example|quota_scope|Unknown/);
        return true;
      });
    }
    assert.equal(launches.length, 0);
    assert.equal(hookCalls.length, 0);
    const fresh = await call('wincmux_start_terminal', { workspace_id: 'w1', pane_id: 'p3', group_id: group.id, agent: 'claude' });
    assert.equal(fresh.session_id, 's-new');
    assert.deepEqual(fresh.hook_registration, { registered: true, provider: 'claude' });
    assert.deepEqual(hookCalls, [{ workspace_id: 'w1', provider: 'claude' }]);
    assert.match(writes[2], /^claude --session-id [0-9a-f-]{36}\r$/);
    assert.deepEqual(launches[0].account_profiles, { claude: pro });
    assert.equal(fresh.profile.source, 'workspace_default');
    assert.equal(fresh.profile.auth_state, 'signed_in');
    const automatic = await call('wincmux_start_group_terminal', { workspace_id: 'w1', group_id: group.id });
    assert.equal(automatic.session_id, 's-next');
    assert.equal(automatic.pane_id, 'p5');
    assert.equal(automatic.split_from_pane_id, 'p2');
    assert.equal(automatic.launched, 'powershell');
    assert.equal((await call('wincmux_focus_pane', { workspace_id: 'w1', pane_id: 'p5' })).ok, true);
    assert.equal((await call('wincmux_rename_group', { workspace_id: 'w1', group_id: group.id, name: 'Team' })).name, 'Team');
    assert.equal((await call('wincmux_delete_group', { workspace_id: 'w1', group_id: group.id })).move_to_group_id, 'g0');
    assert.equal((await call('wincmux_list_terminals', { workspace_id: 'w1' })).workspaces[0].sessions[0].group_name, 'Default');
    bindings.splice(bindings.findIndex(item => item.pane_id === 'p5'), 1);
    const visible = await call('wincmux_start_terminal', { workspace: 'Project', agent: 'claude', profile_id: 'environment' });
    assert.equal(visible.pane_id, 'p5', 'MCP terminals reuse a visible empty pane by default');
    assert.equal(visible.workspace_name, 'Project');
    assert.equal(visible.profile.source, 'explicit');
    assert.equal(launches.at(-1).account_profiles, undefined);
    await assert.rejects(call('wincmux_delete_group', { workspace_id: 'w1', group_id: 'g0' }), /Default group/);
    assert.equal((await call('wincmux_queue_followup', { session_id: 's1', prompt: 'Next' })).id, 'f1');
    assert.equal((await call('wincmux_list_followups', { session_id: 's1' })).items[0].status, 'pending');
    assert.equal((await call('wincmux_send_followup_now', { id: 'f1' })).status, 'sent');
    const invalid = await request('tools/call', { name: 'wincmux_terminal_input', arguments: { session_id: 's1', text: 'bad\x1b' } });
    assert.equal(invalid.result.isError, true);
    assert.equal(writes.length, 4);
    bindings.splice(bindings.findIndex(item => item.pane_id === 'p5'), 1);
    await assert.rejects(call('wincmux_start_group_terminal',{workspace_id:'w1',group_id:group.id,agent:'gemini'}),/disabled|invalid agent/);
    for (const profile_id of [pro, undefined]) {
      await assert.rejects(call('wincmux_start_terminal', {workspace_id:'w1',agent:'gemini',profile_id}),/disabled|invalid agent/);
    }
    assert.equal(writes.length, 4);
    const cursor = { workspace_id: 'w1', agent: 'cursor-agent' };
    const accounts = await call('wincmux_list_account_profiles', { workspace_id: 'w1', provider: cursor.agent });
    assert.equal(accounts.default_id, pro);
    const launchCount = launches.length;
    await assert.rejects(call('wincmux_start_terminal', { ...cursor, profile_id: signedOut }), error => {
      assert.match(error.message, /signed_out/);
      assert.ok(error.message.includes(JSON.stringify({name:'Default Pro', profile_id:pro})));
      assert.ok(error.message.includes(JSON.stringify({workspace_id:'w1',provider:'cursor-agent',check_auth:true})));
      assert.doesNotMatch(error.message,/private@example|quota_scope|Unknown|Duplicate/);
      return true;
    });
    signedInId = null;
    await assert.rejects(call('wincmux_list_conversations', { ...cursor, profile_id: signedOut }), error => {
      assert.match(error.message, /wincmux_list_account_profiles/);
      assert.ok(!error.message.includes(pro));
      return true;
    });
    signedInId = pro;
    assert.equal(launches.length, launchCount);
    const saved = await call('wincmux_list_conversations', cursor);
    assert.deepEqual(saved.items, [{ id: chat.id, title: chat.title, cwd_exists: true }]);
    await assert.rejects(call('wincmux_start_terminal', { ...cursor, conversation_id: 'bad; exit' }), /Invalid conversation/);
    await assert.rejects(call('wincmux_start_terminal', { ...cursor, conversation_id: randomUUID() }), /does not match/);
    const started = await call('wincmux_start_terminal', { ...cursor, profile_id: pro, conversation_id: chat.id });
    assert.equal(started.profile.source, 'explicit');
    assert.deepEqual(launches.at(-1).account_profiles, { 'cursor-agent': pro });
    assert.ok(writes.at(-1).includes('cursor-agent.cmd --resume ' + chat.id));
    assert.doesNotMatch(writes.at(-1), /never execute/);
    activeAgent.hook = { active: true, provider: cursor.agent, agent_id: 'chat' };
    const full = '한🧪\n'.repeat(131072);
    const beforeFull = writes.length;
    await call('wincmux_terminal_input', { session_id: 's1', text: full, enter: true });
    assert.deepEqual(writes.slice(beforeFull), ['\x1b[200~' + full + '\x1b[201~', '\r']);
    assert.equal((await mode({ mode: 'run', group: 'followups', tool: 'queue_followup',
      arguments: { session_id: 's1', prompt: full } })).id, 'f1');
    await assert.rejects(call('wincmux_terminal_input', { session_id: 's1', text: full + 'x' }), /1 MiB/);
    await assert.rejects(call('wincmux_queue_followup', { session_id: 's1', prompt: full + 'x' }), /1 MiB/);
    assert.equal(writes.length, beforeFull + 2);
    const text = '한글 채팅 요청 '.repeat(30) + '\n다음 줄';
    await call('wincmux_terminal_input', { session_id: 's1', text, enter: true });
    assert.deepEqual(writes.slice(-2), ['\x1b[200~' + text + '\x1b[201~', '\r']);
    await call('wincmux_terminal_input', { session_id: 's1', text: 'draft', enter: false });
    assert.equal(writes.at(-1), '\x1b[200~draft\x1b[201~');
    replaceAfterPaste = true;
    await assert.rejects(call('wincmux_terminal_input', { session_id: 's1', text, enter: true }), /session changed/);
    assert.ok(writes.at(-1).endsWith('\x1b[201~'));
    replaceAfterPaste = false;
    activeAgent.hook = { active: false };
    activeAgent.agent_process_attached = true;
    screen.lines = ['  Cursor Agent', '  → Add a follow-up', '', '', '  Auto'];
    await call('wincmux_terminal_input', { session_id: 's1', text, enter: true });
    assert.deepEqual(writes.slice(-2), ['\x1b[200~' + text + '\x1b[201~', '\r']);
    catalogState = 'legacyCursor';
    const legacyCursor = await call('wincmux_list_account_profiles', { workspace_id: 'w1', provider: cursor.agent });
    assert.equal(legacyCursor.default_id, 'environment');
    assert.equal(legacyCursor.catalog_supported, false);
    await assert.rejects(call('wincmux_start_terminal', { ...cursor, profile_id: pro }), /only the environment/);
    const beforeBlocked = writes.length;
    enabled = false;
    assert.equal((await call('wincmux_status')).mcp_enabled, false);
    const blocked = await request('tools/call', { name: 'wincmux_read_terminal', arguments: { session_id: 's1' } });
    assert.equal(blocked.result.isError, true);
    assert.match(blocked.result.content[0].text, /turned off/);
    assert.equal(writes.length, beforeBlocked);
    assert.ok(activity.some(item => item.tool === 'wincmux_read_terminal' && item.outcome === 'blocked'));
    assert.ok(activity.some(item => item.tool === 'wincmux_create_group' && item.workspace_id === 'w1'));
  } finally {
    child.kill();
    await new Promise(resolve => core.close(resolve));
    if (path.dirname(developmentFolder) === os.tmpdir()) fs.rmSync(developmentFolder, { recursive: true, force: true });
  }
});
