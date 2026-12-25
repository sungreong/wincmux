const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

test('MCP tracks confirmed AI requests and reads task status without exposing prompts', { timeout: 15000 }, async () => {
  const pipe = '\\\\.\\pipe\\wincmux-mcp-task-test-' + randomUUID();
  const calls = [];
  const agent = { session_id: 's1', state: 'idle' };
  const screen = { lines: ['> ready'], bracketed_paste: false };
  let saved = true, legacy = false, afterWrite = null;
  let oldSummary = false;
  const followups = Array.from({ length: 25 }, (_, i) => ({ id: 'f' + i, workspace_id: 'w1', session_id: 's1', status: 'sent' }));
  const status = params => {
    if (legacy) throw Error('method not found: input_history.task_status');
    if (params.workspace_id !== 'w1' || ['hidden', 'followup:f1'].includes(params.task_id)) throw Error('Task not found');
    return { workspace_id: 'w1', task_id: params.task_id ?? 'e-7', entry_id: params.entry_id ?? 7, session_id: 's1',
      delivery: 'submitted', state: 'ended', updated_at: 1766700000000, prompt: 'SECRET_PROMPT',
      result_excerpt: params.include_excerpt ? 'ANS-1' : null };
  };
  const core = net.createServer(socket => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const { id, method, params } = JSON.parse(buffer.slice(0, end));
      calls.push({ method, params });
      const answers = {
        'mcp.settings.get': () => ({ enabled: true }),
        'mcp.activity.record': () => ({ ok: true }),
        'workspace.list': () => ({ workspaces: [{ id: 'w1', name: 'Project', path: 'C:\\project' }] }),
        'agent.list': () => ({ items: [agent] }),
        'session.screen_text': () => screen,
        'session.write': () => {
          afterWrite?.();
          return params.history ? { ok: true, history_saved: saved } : { ok: true };
        },
        'followup.schedule': () => ({ id: 'f9', status: 'pending' }),
        'followup.list': () => ({ items: followups }),
        'input_history.groups': () => ({ total: 1, next: null, items: [{ id: 7, session_id: 's1', preview: 'hi',
          prompt: 'SECRET_PROMPT', task_id: 'e-7', state: 'running', updated_at: 5, result_excerpt: 'SECRET_EXCERPT' }] }),
        'input_history.task_status': () => status(params),
        'task_changes.summary': () => {
          if (oldSummary) throw Error('method not found: task_changes.summary');
          return { status: 'ready', active: false, overlap: true, file_count: 2, additions: 3, deletions: 1, skipped: 0,
            token: 'SECRET_TOKEN', files: [{ path: 'SECRET_PATH' }], reason: 'SECRET_REASON' };
        },
      };
      let reply;
      try { reply = { result: answers[method]?.() ?? null }; }
      catch (error) { reply = { error: { message: error.message } }; }
      socket.end(JSON.stringify({ jsonrpc: '2.0', id, ...reply }) + '\n');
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
  const writes = () => calls.filter(c => c.method === 'session.write').map(c => c.params);
  const since = (method, from) => calls.slice(from).filter(c => c.method === method);
  try {
    await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const spec = (await request('tools/list')).result.tools.find(t => t.name === 'wincmux_get_task_status');
    assert.equal(spec.annotations.readOnlyHint, true);
    assert.deepEqual(spec.inputSchema.required, ['workspace_id']);
    const listed = await call('wincmux_mode', { mode: 'tools', group: 'history' });
    assert.ok(listed.tools.some(row => row.name === 'wincmux_get_task_status' && row.read_only));
    assert.equal((await call('wincmux_help', { tool: 'get_task_status' })).example.arguments.task_id, '<task_id>');

    // Shell sessions, drafts, blank prompts and keys never carry history.
    assert.equal((await call('wincmux_terminal_input', { session_id: 's1', text: 'dir', enter: true })).task_id, undefined);
    let from = calls.length;
    assert.equal((await call('wincmux_terminal_input', { session_id: 's1', text: 'draft' })).task_id, undefined);
    assert.equal(since('agent.list', from).length, 0);
    agent.hook = { active: true, provider: 'claude', agent_id: 'c1' };
    assert.equal((await call('wincmux_terminal_input', { session_id: 's1', text: '   ', enter: true })).task_id, undefined);
    await call('wincmux_press_key', { session_id: 's1', key: 'enter' });
    assert.ok(writes().every(write => write.history === undefined));

    // A confirmed Claude prompt sends history with the same Enter write.
    const claude = await call('wincmux_terminal_input', { session_id: 's1', text: 'Explain', enter: true });
    const sent = writes().at(-1);
    assert.equal(sent.data, 'Explain\r');
    assert.deepEqual(Object.keys(sent.history).sort(), ['event_id', 'prompt', 'provider']);
    assert.equal(sent.history.provider, 'claude');
    assert.equal(claude.task_id, sent.history.event_id);
    saved = false;
    assert.equal((await call('wincmux_terminal_input', { session_id: 's1', text: 'Again', enter: true })).task_id, undefined);
    saved = true;

    // Unknown hooks are not tracked; detected CLI processes are.
    agent.hook = { active: true, provider: 'powershell' };
    assert.equal((await call('wincmux_terminal_input', { session_id: 's1', text: 'x', enter: true })).task_id, undefined);
    agent.hook = { active: false };
    agent.agent_process_provider = 'codex';
    assert.ok((await call('wincmux_terminal_input', { session_id: 's1', text: 'Fix', enter: true })).task_id);
    assert.equal(writes().at(-1).history.provider, 'codex');
    delete agent.agent_process_provider;

    // Cursor keeps a separate Enter and the history rides on that Enter.
    agent.hook = { active: true, provider: 'cursor-agent', agent_id: 'chat' };
    screen.bracketed_paste = true;
    from = calls.length;
    const cursor = await call('wincmux_terminal_input', { session_id: 's1', text: 'Plan', enter: true });
    const [paste, enter] = writes().slice(-2);
    assert.deepEqual(paste, { session_id: 's1', data: '\x1b[200~Plan\x1b[201~' });
    assert.equal(enter.data, '\r');
    assert.equal(enter.history.provider, 'cursor-agent');
    assert.equal(cursor.task_id, enter.history.event_id);
    assert.equal(since('agent.list', from).length, 2);

    // Codex and Claude also take a pasted prompt first and a separate Enter with history.
    for (const [hook, process] of [[{ active: false }, 'codex'], [{ active: true, provider: 'claude', agent_id: 'c1' }, undefined]]) {
      agent.hook = hook;
      agent.agent_process_provider = process;
      const result = await call('wincmux_terminal_input', { session_id: 's1', text: 'Line 1\nLine 2', enter: true });
      const [body, submit] = writes().slice(-2);
      assert.deepEqual(body, { session_id: 's1', data: '\x1b[200~Line 1\nLine 2\x1b[201~' });
      assert.deepEqual([submit.data, submit.history.provider], ['\r', process ?? 'claude']);
      assert.equal(result.task_id, submit.history.event_id);
    }

    // A replaced agent session gets no Enter, no history and no retry.
    agent.hook = { active: true, provider: 'claude', agent_id: 'c1' };
    afterWrite = () => { agent.hook = { active: true, provider: 'claude', agent_id: 'c2' }; };
    from = calls.length;
    await assert.rejects(call('wincmux_terminal_input', { session_id: 's1', text: 'Plan', enter: true }), /Claude session changed/);
    assert.deepEqual(since('session.write', from).map(c => c.params), [{ session_id: 's1', data: '\x1b[200~Plan\x1b[201~' }]);
    agent.hook = { active: false };
    agent.agent_process_provider = 'codex';
    afterWrite = () => { delete agent.agent_process_provider; };
    from = calls.length;
    await assert.rejects(call('wincmux_terminal_input', { session_id: 's1', text: 'Plan', enter: true }), /Codex session changed/);
    assert.equal(since('session.write', from).length, 1);
    afterWrite = null;

    // Shells keep a single paste-and-Enter write without history.
    const shell = await call('wincmux_terminal_input', { session_id: 's1', text: 'dir', enter: true });
    assert.deepEqual(writes().at(-1), { session_id: 's1', data: '\x1b[200~dir\x1b[201~\r' });
    assert.equal(shell.task_id, undefined);

    const queued = await call('wincmux_queue_followup', { session_id: 's1', prompt: 'Next' });
    assert.equal(queued.task_id, 'followup:f9');

    // Status fields appear only on request and never carry prompt or excerpt text.
    const plain = await call('wincmux_list_sent_inputs', { workspace_id: 'w1' });
    assert.equal(calls.filter(c => c.method === 'input_history.groups').at(-1).params.include_status, undefined);
    assert.equal(plain.items[0].task_id, undefined);
    const rich = await call('wincmux_list_sent_inputs', { workspace_id: 'w1', include_status: true });
    assert.equal(calls.filter(c => c.method === 'input_history.groups').at(-1).params.include_status, true);
    assert.deepEqual([rich.items[0].task_id, rich.items[0].state, rich.items[0].updated_at], ['e-7', 'running', 5]);
    assert.doesNotMatch(JSON.stringify(rich), /SECRET/);

    for (const bad of [{ workspace_id: 'w1' }, { workspace_id: 'w1', task_id: 'a', entry_id: 1 }, { workspace_id: 'w1', entry_id: 0 },
      { workspace_id: 'w1', task_id: 'a', include_excerpt: 'yes' }, { task_id: 'a' }]) {
      await assert.rejects(call('wincmux_get_task_status', bad));
    }
    const byTask = await call('wincmux_get_task_status', { workspace_id: 'w1', task_id: claude.task_id });
    assert.deepEqual(byTask, { workspace_id: 'w1', task_id: claude.task_id, entry_id: 7, session_id: 's1',
      delivery: 'submitted', state: 'ended', updated_at: 1766700000000 });
    assert.equal(calls.filter(c => c.method === 'input_history.task_status').at(-1).params.include_excerpt, false);
    const byEntry = await call('wincmux_get_task_status', { workspace_id: 'w1', entry_id: 7, include_excerpt: true });
    assert.equal(byEntry.result_excerpt, 'ANS-1');
    assert.doesNotMatch(JSON.stringify(byEntry), /SECRET_PROMPT/);
    for (const args of [{ workspace_id: 'w1', task_id: 'hidden' }, { workspace_id: 'w2', task_id: claude.task_id }]) {
      await assert.rejects(call('wincmux_get_task_status', args), /^Error: Task not found$|Task not found/);
    }

    // Change counts are opt-in, follow the ownership check and carry no text.
    assert.ok(spec.inputSchema.properties.include_changes);
    assert.equal(since('task_changes.summary', 0).length, 0);
    const changed = await call('wincmux_get_task_status', { workspace_id: 'w1', entry_id: 7, include_changes: true });
    assert.deepEqual(changed.changes, { status: 'ready', active: false, overlap: true, file_count: 2,
      additions: 3, deletions: 1, skipped: 0 });
    assert.doesNotMatch(JSON.stringify(changed), /SECRET/);
    assert.deepEqual(since('task_changes.summary', 0).at(-1).params, { workspace_id: 'w1', entry_id: 7 });
    from = calls.length;
    for (const args of [{ workspace_id: 'w1', task_id: 'hidden' }, { workspace_id: 'w2', entry_id: 7 }]) {
      await assert.rejects(call('wincmux_get_task_status', { ...args, include_changes: true }), /Task not found/);
    }
    await assert.rejects(call('wincmux_get_task_status', { workspace_id: 'w1', entry_id: 7, include_changes: 'yes' }), /must be boolean/);
    assert.equal(since('task_changes.summary', from).length, 0);
    oldSummary = true;
    await assert.rejects(call('wincmux_get_task_status', { workspace_id: 'w1', entry_id: 7, include_changes: true }), /Update the running WinCMux/);

    // Follow-up status is opt-in, workspace-bound and capped.
    from = calls.length;
    const basic = await call('wincmux_list_followups', { session_id: 's1' });
    assert.equal(basic.items[3].task_id, 'followup:f3');
    assert.equal(basic.items[3].state, undefined);
    assert.equal(since('input_history.task_status', from).length, 0);
    await assert.rejects(call('wincmux_list_followups', { include_status: true }), /requires workspace/);
    from = calls.length;
    const tracked = await call('wincmux_list_followups', { workspace_id: 'w1', include_status: true });
    assert.equal(since('input_history.task_status', from).length, 20);
    assert.ok(since('input_history.task_status', from).every(c => c.params.include_excerpt === undefined));
    assert.equal(tracked.status_limit, 20);
    assert.deepEqual([tracked.items[0].state, tracked.items[0].delivery], ['ended', 'submitted']);
    assert.equal(tracked.items[1].state, undefined);
    assert.equal(tracked.items[21].state, undefined);

    legacy = true;
    await assert.rejects(call('wincmux_get_task_status', { workspace_id: 'w1', entry_id: 7 }), /Update the running WinCMux/);
  } finally {
    child.kill();
    await new Promise(resolve => core.close(resolve));
  }
});
