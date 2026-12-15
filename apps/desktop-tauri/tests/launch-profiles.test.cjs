const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = readFileSync(path.join(__dirname, '../renderer/renderer.launchers.js'), 'utf8');

function harness(store = new Map(), run = async () => 'new-session') {
  const calls = [];
  const view = { paneId: 'pane', sessionId: null };
  const context = {
    window: { wincmuxProviders: require("../src-tauri/runtime/src/providers/catalog.json") }, console, crypto,
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
    document: { getElementById: () => null },
    state: { paneViews: new Map([['pane', view]]), workspacePaneViewCache: new Map(), runningSessionIds: new Set(), selectedWorkspaceId: 'workspace' },
    setPaneOverlay() {},
    startShellCommandForPane: async (...args) => { calls.push(args); return run(); },
    paneHandlers: { startSessionForPane: async (...args) => { calls.push(args); return run(); } },
    overlayShellArgs: shell => ['-NoExit', '-Command', 'UTF8 setup for ' + shell]
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { api: context.window.wincmuxLaunchProfiles, store, view, context, calls };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('first launch supplies four tools with editable plain commands', () => {
  const h = harness();
  assert.deepEqual(plain(h.api.getAll()).items.map(p => p.command), ['claude', 'codex', 'cursor-agent', 'powershell.exe']);
  assert.equal(h.api.getDefault().id, 'powershell');
  assert.equal(h.store.size, 0, 'opening does not overwrite stored preferences');
});

test('Cursor upgrades the old default label and preserves custom names', () => {
  const saved = harness().api.getAll();
  const item = saved.items.find(p=>p.id==='cursor-agent');
  for (const [name, expected] of [['Cursor'+' CLI','Cursor'],['내 Cursor','내 Cursor']]) {
    item.name = name;
    const store = new Map([['wincmux.launchProfiles.v1',JSON.stringify(saved)]]);
    assert.equal(harness(store).api.getAll().items.find(p=>p.id===item.id).name,expected);
  }
});

test('legacy launchers keep user items without enabling Gemini', () => {
  const h = harness();
  const old = h.api.getAll();
  old.items[0].name = 'custom';
  h.api.save(old);
  h.store.set([...h.store.keys()][0], JSON.stringify({ ...old, version: 1 }));
  const migrated = harness(h.store).api;
  assert.deepEqual(plain(migrated.getAll()), plain(old));
  migrated.save(old);
  assert.equal(harness(h.store).api.getAll().items.some(p => p.id === 'gemini'), false);
});

test('version two profiles acquire Cursor once and respect a later deletion', () => {
  const h = harness();
  const old = h.api.getAll();
  old.version = 2;
  old.items = old.items.filter(p => p.id !== 'cursor-agent');
  h.store.set('wincmux.launchProfiles.v1', JSON.stringify(old));
  const migrated = harness(h.store);
  assert.equal(migrated.api.getAll().items.at(-1).command, 'cursor-agent');
  assert.equal(migrated.context.workspaceHookProvider("agent --mode ask"), 'cursor-agent');
  migrated.api.save(old);
  assert.equal(harness(h.store).api.getAll().items.some(p => p.id === 'cursor-agent'), false);
});

test('create, update, reorder and delete survive reloading the profile store', () => {
  const h = harness();
  let next = h.api.getAll();
  next.items.unshift({ id: 'custom', name: '프로젝트 셸', command: 'Write-Output "한글  A"', icon: 'bolt' });
  next.defaultId = 'custom';
  h.api.save(next);
  let loaded = harness(h.store).api;
  assert.equal(loaded.getDefault().command, 'Write-Output "한글  A"');
  next = loaded.getAll();
  next.items[0].name = '새 이름';
  next.items[0].command = 'claude --model sonnet';
  next.items = next.items.filter(p => p.id !== 'claude');
  loaded.save(next);
  loaded = harness(h.store).api;
  assert.equal(loaded.getAll().items.length, 4);
  assert.equal(loaded.getDefault().name, '새 이름');
  assert.equal(loaded.getDefault().command, 'claude --model sonnet');
  const copy = loaded.getAll(); copy.items.length = 0;
  assert.equal(loaded.getAll().items.length, 4, 'reading does not expose mutable settings');
});

test('removing every tool remains empty after reload; removed defaults fall back', () => {
  const h = harness();
  const next = h.api.getAll(); next.items = next.items.filter(p => p.id !== next.defaultId);
  h.api.save(next);
  assert.equal(h.api.getDefault().id, 'claude');
  h.api.save({ items: [], defaultId: null });
  assert.equal(harness(h.store).api.getAll().items.length, 0);
});

test('invalid edits and storage failures preserve the previous configuration', () => {
  const h = harness();
  const before = plain(h.api.getAll());
  for (const edit of [
    next => { next.items[0].command = ' '; },
    next => { next.items[0].name = ''; },
    next => { next.items.push(next.items[0]); }
  ]) {
    const next = h.api.getAll(); edit(next);
    assert.throws(() => h.api.save(next));
    assert.deepEqual(plain(h.api.getAll()), before);
  }
  h.context.localStorage.setItem = () => { throw new Error('quota exceeded'); };
  const next = h.api.getAll(); next.items[0].name = 'changed';
  assert.throws(() => h.api.save(next), /quota/);
  assert.deepEqual(plain(h.api.getAll()), before);
});

test('profile execution forwards the saved command exactly and ignores double clicks', async () => {
  let complete;
  const h = harness(new Map(), () => new Promise(resolve => { complete = resolve; }));
  const next = h.api.getAll();
  next.items[0].command = 'claude --model sonnet\n# 한글';
  h.api.save(next);
  const first = h.api.launch(h.view, 'claude');
  assert.equal(await h.api.launch(h.view, 'claude'), null);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0][1], next.items[0].command);
  assert.equal(h.calls[0][2].force, false);
  complete('session'); await first;
});

test('PowerShell starts directly, and a live pane cannot be replaced by a launcher', async () => {
  const h = harness();
  await h.api.launch(h.view, 'powershell');
  assert.equal(h.calls[0][1].cmd, 'powershell.exe');
  assert.equal(h.calls[0][1].workspaceId, 'workspace');
  h.view.sessionId = 'live'; h.context.state.runningSessionIds.add('live');
  await assert.rejects(h.api.launch(h.view, 'codex'), /이미 실행/);
  assert.equal(h.calls.length, 1);
});

test('disabled launcher and default survive editing another profile', () => {
  const h = harness();
  const saved = h.api.save(h.api.getAll());
  const key = [...h.store.keys()][0];
  const gemini = {id:'gemini',name:'Personal',command:'gemini --debug',icon:'gemini'};
  saved.items.unshift(gemini);
  saved.defaultId = gemini.id;
  h.store.set(key, JSON.stringify(saved));
  const api = harness(h.store).api;
  const draft = api.getAll();
  assert.equal(api.getDefault(),null);
  assert.equal(draft.items.some(p => p.id === gemini.id),false);
  draft.items[0].name = 'custom';
  api.save(draft);
  const stored = JSON.parse(h.store.get(key));
  assert.equal(stored.defaultId,gemini.id);
  assert.deepEqual(stored.items[0],gemini);
  assert.equal(stored.items[1].name,'custom');
  for (const command of ['Gemini.cmd --debug', '& "C:\\my cli\\gemini.exe"']) {
    draft.items[0].command = command;
    assert.throws(() => api.save(draft), /disabled/);
  }
});
