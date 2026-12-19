const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.listeners = {}; this.value = ''; this.attrs = {}; this.style = {}; this.textContent = ''; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this.attrs[name] = value; this[name === 'aria-label' ? 'ariaLabel' : name] = value; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  dispatchEvent(event) { this.listeners[event.type]?.(event); }
  focus() { this.focused = true; }
  click() { return this.onclick ? this.onclick() : this.listeners.click?.(); }
}
const walk = (node, out = []) => { out.push(node); node.children?.forEach(child => child.children && walk(child, out)); return out; };

function setup(items) {
  const body = new Element('body');
  const target = new Element('div'); target.dataset.sessionId = 's1'; target.hidden = true;
  const editor = new Element('textarea');
  const byId = { terminalFollowupQueue: target, terminalPromptText: editor };
  const calls = [];
  const statuses = [];
  const window = { addEventListener() {}, wincmuxProviders: [] };
  const context = {
    window, queueMicrotask, Event: class { constructor(type) { this.type = type; } },
    document: {
      body,
      createElement: tag => new Element(tag),
      getElementById: id => byId[id] ?? walk(body).find(node => node.id === id) ?? null,
      querySelectorAll: () => []
    },
    state: { paneViews: new Map(), agentStates: new Map(), paneSessions: {}, paneCards: new Map(), selectedPaneId: 'p1' },
    setStatus: (message, error) => statuses.push([message, Boolean(error)]),
    rpc: async (method, params) => { calls.push([method, params]); return method === 'followup.list' ? { items } : { status: 'cancelled' }; }
  };
  for (const file of ['pane-icons.js', 'composer-queue.js', 'renderer.followups.js']) {
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../renderer', file), 'utf8'), context);
  }
  target.dataset.sessionId = 's1';
  return { window, body, target, editor, calls, statuses, items, document: context.document };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('local queue keeps every failed input reachable and names actions by item', async () => {
  const failed = Array.from({ length: 5 }, (_, i) => ({ id: `f${i}`, status: 'failed', delivery_mode: 'when_ready', prompt: `failed prompt ${i}` }));
  const env = setup([{ id: 'p', status: 'pending', delivery_mode: 'when_ready', prompt: `pending ${'y'.repeat(50)}` }, ...failed]);
  await env.window.wincmuxFollowups.refresh();
  const rows = env.target.children;
  assert.equal(rows.length, 6, String(env.target.textContent));
  const labels = walk(env.target).map(node => node.ariaLabel).filter(Boolean);
  assert.ok(labels.some(label => /^취소: pending y+…$/.test(label)));
  assert.equal(labels.filter(label => label.startsWith('입력창에 복원: failed prompt')).length, 5);
});

test('cancelled local input restores only into an empty editor and is never sent', async () => {
  const env = setup([{ id: 'p', status: 'pending', delivery_mode: 'when_ready', prompt: 'keep me' }]);
  await env.window.wincmuxFollowups.refresh();
  const cancel = walk(env.target).find(node => node.ariaLabel?.startsWith('취소:'));
  await cancel.click();
  env.items.length = 0;
  await settle();
  const restore = walk(env.target).find(node => node.ariaLabel?.startsWith('입력창에 복원: keep'));
  assert.ok(restore, 'cancelled entry stays visible after the queue is empty');
  env.editor.value = 'work in progress';
  restore.click();
  assert.equal(env.editor.value, 'work in progress');
  assert.equal(env.statuses.at(-1)[1], true);
  env.editor.value = '';
  restore.click();
  assert.equal(env.editor.value, 'keep me');
  assert.ok(env.editor.focused);
  assert.equal(env.calls.filter(([method]) => method.startsWith('followup.') && !['followup.list', 'followup.cancel'].includes(method)).length, 0);
});

test('persistent live region announces meaningful queue changes without repeating on hydration or polling', async () => {
  const env = setup([{ id: 'f0', status: 'failed', delivery_mode: 'when_ready', prompt: 'initial fail' }]);
  const live = env.document.getElementById('terminalFollowupLiveRegion');
  assert.ok(live, 'live region is pre-mounted');
  assert.equal(live.attrs.role, 'status');
  assert.equal(live.attrs['aria-live'], 'polite');
  assert.equal(live.textContent, '');

  // Initial hydration should not announce
  await env.window.wincmuxFollowups.refresh();
  assert.equal(live.textContent, '');

  // Polling with unchanged items should not announce
  await env.window.wincmuxFollowups.refresh();
  assert.equal(live.textContent, '');

  // Newly visible failed item announces
  env.items.push({ id: 'f1', status: 'failed', delivery_mode: 'when_ready', prompt: 'second fail' });
  await env.window.wincmuxFollowups.refresh();
  assert.match(live.textContent, /전송 안 됨 1건.*총 2건/);

  // Polling again does not overwrite with another announcement
  live.textContent = '';
  await env.window.wincmuxFollowups.refresh();
  assert.equal(live.textContent, '');

  // Newly enqueued item announces
  env.items.push({ id: 'p1', status: 'pending', delivery_mode: 'when_ready', prompt: 'new queued prompt' });
  await env.window.wincmuxFollowups.refresh();
  assert.equal(live.textContent, '후속 입력을 대기열에 예약했습니다.');
});
