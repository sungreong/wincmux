const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../renderer/renderer.workspace-viewer.js'), 'utf8');
const addAgentEditorSource = source.match(/^  function addAgentEditor\([\s\S]*?^  \}\r?$/m)[0];

function element(tag) {
  return {
    tag, listeners: {}, isConnected: true, disabled: false, hidden: false, raw: '',
    set value(text) { this.raw = text.replace(/\r\n?/g, '\n'); },
    get value() { return this.raw; },
    addEventListener(type, listener) { this.listeners[type] = listener; },
    focus() {}
  };
}

function setup(content = 'one\r\ntwo\r\n') {
  const state = { workspace: { id: 'a', path: 'C:\\a' }, writes: [], selected: [], messages: [], errors: [], confirms: 0, discard: false };
  const viewer = { tab: 'agents', generation: 1 };
  const controls = {};
  const context = {
    viewer,
    document: { createElement: element },
    window: {
      confirm: async () => { state.confirms++; return state.discard; },
      wincmux: { agentAssetWrite: (...args) => new Promise((resolve, reject) => state.writes.push({ args, resolve, reject })) }
    },
    workspace: () => state.workspace,
    $v: (id) => controls[id] ??= element('div'),
    select: (item) => state.selected.push(item),
    message: (text) => state.messages.push(text),
    showError: (error) => state.errors.push(String(error?.message ?? error))
  };
  vm.runInNewContext(addAgentEditorSource, context);
  const open = (source = content) => {
    const body = { children: [], prepend(node) { this.children.unshift(node); }, replaceChildren(...nodes) { this.children = nodes; } };
    context.addAgentEditor(body, { editable: true, relativePath: 'AGENTS.md' }, source);
    body.children[0].listeners.click();
    const [editor, save, cancel] = body.children;
    return { editor, save, cancel };
  };
  return { state, viewer, controls, open };
}

const ctrlS = (extra = {}) => ({
  ctrlKey: true, code: 'KeyS', prevented: false, stopped: false,
  preventDefault() { this.prevented = true; },
  stopPropagation() { this.stopped = true; },
  ...extra
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('draft survives navigation, stays in its workspace and clears on save', async () => {
  const { state, viewer, open } = setup();
  const { editor } = open();
  editor.value = 'draft';
  editor.listeners.input();
  viewer.generation++;
  state.workspace.id = 'b';
  assert.equal(open().editor.value, 'one\ntwo\n');
  state.workspace.id = 'a';
  const resumed = open();
  assert.equal(resumed.editor.value, 'draft');
  resumed.editor.listeners.keydown(ctrlS({ isComposing: true }));
  assert.equal(state.writes.length, 0);
  resumed.save.listeners.click();
  state.writes[0].resolve();
  await settle();
  assert.equal(open().editor.value, 'one\ntwo\n');
});

test('reopening a changed file preserves the draft for copying and prevents overwrite', async () => {
  const { state, open } = setup();
  const { editor } = open();
  editor.value = 'draft';
  editor.listeners.input();
  const resumed = open('external');
  assert.equal(resumed.editor.value, 'draft');
  assert.equal(resumed.editor.readOnly, true);
  resumed.editor.listeners.keydown(ctrlS());
  assert.equal(state.writes.length, 0);
  state.discard = true;
  await resumed.cancel.listeners.click();
  assert.equal(open('external').editor.value, 'external');
});

test('Ctrl+S saves once, keeps CRLF and returns to the preview', async () => {
  const { state, open } = setup();
  const { editor, save } = open();
  editor.value = 'one\nnew\ntwo\n';
  const event = ctrlS();
  editor.listeners.keydown(event);
  editor.listeners.keydown(ctrlS());
  save.listeners.click();
  assert.equal(event.prevented && event.stopped, true);
  assert.equal(state.writes.length, 1);
  assert.deepEqual(state.writes[0].args, ['C:\\a', 'AGENTS.md', 'one\r\nnew\r\ntwo\r\n']);
  assert.equal(editor.readOnly, true);
  state.writes[0].resolve();
  await settle();
  assert.equal(state.selected.length, 1);
});

test('mixed line endings survive edits', () => {
  const content = 'a\r\nb\nc\rd';
  for (const [value, expected] of [['a\nb\nc\nd', content], ['a\nB\nc\nd', 'a\r\nB\nc\rd'], ['a\nc\nd', 'a\r\nc\rd']]) {
    const { state, open } = setup(content);
    const { editor, save } = open();
    editor.value = value;
    save.listeners.click();
    assert.equal(state.writes[0].args[2], expected);
  }
});

test('cancel asks only for unsaved changes and keeps the draft when declined', async () => {
  const { state, open } = setup();
  await open().cancel.listeners.click();
  assert.equal(state.confirms, 0);
  assert.equal(state.selected.length, 1);

  const { editor, cancel } = open();
  editor.value = 'changed';
  await cancel.listeners.click();
  assert.equal(state.confirms, 1);
  assert.equal(state.selected.length, 1);
  state.discard = true;
  await cancel.listeners.click();
  assert.equal(state.selected.length, 2);
  assert.equal(state.writes.length, 0);
});

test('nothing is written after the workspace or view changes', () => {
  for (const change of [({ state }) => { state.workspace = { id: 'b', path: 'C:\\b' }; }, ({ viewer }) => { viewer.generation++; }]) {
    const fixture = setup();
    const { save } = fixture.open();
    change(fixture);
    save.listeners.click();
    assert.equal(fixture.state.writes.length, 0);
  }
});

test('a stale completion leaves the new view alone and blocks an overlapping save', async () => {
  const { state, viewer, open } = setup();
  open().save.listeners.click();
  viewer.generation++;
  const reopened = open();
  reopened.save.listeners.click();
  assert.equal(state.writes.length, 1);
  state.writes[0].resolve();
  await settle();
  assert.equal(state.selected.length, 0);
  reopened.save.listeners.click();
  assert.equal(state.writes.length, 2);
});

test('a failed save can be retried', async () => {
  const { state, open } = setup();
  const { editor, save } = open();
  save.listeners.click();
  state.writes[0].reject(new Error('denied'));
  await settle();
  assert.deepEqual(state.errors, ['denied']);
  assert.equal(save.disabled || editor.readOnly, false);
  save.listeners.click();
  assert.equal(state.writes.length, 2);
});
