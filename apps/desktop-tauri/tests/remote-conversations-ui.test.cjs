const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const catalog = require('../src-tauri/runtime/src/providers/catalog.json');

function node(tag = 'div') {
  const listeners = new Map();
  const element = {
    tagName: tag.toUpperCase(),
    children: [],
    attributes: Object.create(null),
    dataset: Object.create(null),
    classList: { toggle() {} },
    style: {},
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    title: '',
    type: '',
    scrollTop: 0,
    get className() { return this.attributes.class || ''; },
    set className(value) { this.attributes.class = value; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
      return true;
    },
    focus() { if (element._onFocus) element._onFocus(element); },
    showModal() { this.open = true; },
    close() { this.open = false; },
    querySelector(selector) {
      return walk(this).find(item => matches(item, selector)) || null;
    },
    querySelectorAll(selector) {
      return walk(this).filter(item => matches(item, selector));
    }
  };
  return element;
}

function walk(root) {
  const out = [];
  const visit = item => {
    out.push(item);
    for (const child of item.children || []) visit(child);
  };
  visit(root);
  return out;
}

function matches(item, selector) {
  if (!item || typeof item !== 'object') return false;
  const dataset = item.dataset || Object.create(null);
  if (selector.startsWith('[data-conversation="') && selector.endsWith('"]')) {
    return dataset.conversation === selector.slice(20, -2);
  }
  if (selector === '[data-picker]') return Object.hasOwn(dataset, 'picker');
  if (selector === 'button') return item.tagName === 'BUTTON';
  if (selector.startsWith('.')) return String(item.className || '').split(/\s+/).includes(selector.slice(1));
  return false;
}

function buildDialog() {
  const dialog = node('dialog');
  dialog.id = 'remoteConversationDialog';
  const fields = {
    heading: node(), search: node('input'), provider: Object.assign(node('select'), {
      options: [],
      add(option) { this.options.push(option); this.children.push(option); }
    }),
    from: node('input'), to: node('input'), visibility: Object.assign(node('select'), { value: 'visible' }),
    favorites: node('input'), children: Object.assign(node('input'), { checked: true }),
    compact: node('input'), sort: Object.assign(node('select'), { value: 'newest' }),
    size: Object.assign(node('select'), { value: '10' }),
    rows: node(), info: node('p'), warning: node('p'), error: Object.assign(node('p'), { hidden: true }),
    page: node('span'), previous: node('button'), next: node('button'),
    refresh: node('button'), close: node('button'), pickers: node('span')
  };
  for (const [name, el] of Object.entries(fields)) {
    el.dataset.conversation = name;
    dialog.append(el);
  }
  return { dialog, fields };
}

test('remote conversation UI exposes Cursor filter, resume picker, and empty guidance', async () => {
  const { dialog, fields } = buildDialog();
  const launches = [];
  const listed = { items: [], warnings: [] };
  const context = {
    window: {
      wincmuxProviders: catalog,
      wincmuxI18n: { language: 'en', t: value => value },
      wincmuxRemoteConversations: null,
      addEventListener() {}
    },
    document: {
      getElementById(id) { return id === 'remoteConversationDialog' ? dialog : null; },
      createElement(tag) {
        if (tag === 'option') return { text: '', value: '', textContent: '' };
        return node(tag);
      }
    },
    Option: function Option(label, value) { this.text = label; this.value = value; this.textContent = label; },
    localStorage: { getItem: () => null, setItem() {} }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/conversation-controls.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/remote-conversations.js'), 'utf8'), context);
  const api = context.window.wincmuxRemoteConversations({
    context: () => ({ identity: 'ssh:demo', title: 'demo' }),
    list: async () => listed,
    resume: async (provider, id) => { launches.push([provider, id]); return { id: 'pty-1' }; }
  });
  assert.ok(fields.provider.options.some(option => option.value === 'cursor-agent'));
  const cursorPicker = fields.pickers.children.find(button => button.dataset.picker === 'cursor-agent');
  assert.ok(cursorPicker);
  assert.equal(cursorPicker.title, 'cursor-agent --resume');
  assert.match(cursorPicker.textContent, /Cursor resume/);
  const flush = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  api.open();
  await flush();
  assert.match(fields.rows.children[0].textContent, /Claude, Codex, or Cursor/);
  listed.items = [{
    provider: 'cursor-agent', id: '12345678-1234-1234-1234-123456789abc', title: 'Cursor task',
    cwd: '/tmp/project', updated_at: 1, size_bytes: 12, cwd_exists: true, resume_command: 'cursor-agent --resume 12345678-1234-1234-1234-123456789abc'
  }];
  fields.children.dispatchEvent({ type: 'change' });
  await flush();
  assert.equal(fields.rows.querySelectorAll('.conversation-row').length, 1);
  assert.equal(fields.rows.querySelector('.conversation-row').dataset.provider, 'cursor-agent');
  fields.provider.value = 'cursor-agent';
  fields.provider.dispatchEvent({ type: 'change' });
  assert.equal(fields.rows.querySelectorAll('.conversation-row').length, 1);
  fields.rows.querySelector('.conversation-resume').dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(launches, [['cursor-agent', '12345678-1234-1234-1234-123456789abc']]);
  launches.length = 0;
  dialog.open = true;
  cursorPicker.dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(launches, [['cursor-agent', null]]);
  assert.equal(dialog.open, false);
});

function createRemoteHarness({ items = [], resumeImpl, contextImpl } = {}) {
  const { dialog, fields } = buildDialog();
  let activeElement = null;
  const track = el => {
    el._onFocus = target => { activeElement = target; };
    return el;
  };
  for (const el of walk(dialog)) track(el);
  const storage = new Map();
  const context = {
    window: {
      wincmuxProviders: catalog,
      wincmuxI18n: { language: 'en', t: value => value },
      wincmuxRemoteConversations: null,
      addEventListener() {}
    },
    document: {
      get activeElement() { return activeElement; },
      getElementById(id) { return id === 'remoteConversationDialog' ? dialog : null; },
      createElement(tag) {
        if (tag === 'option') return { text: '', value: '', textContent: '' };
        return track(node(tag));
      }
    },
    Option: function Option(label, value) { this.text = label; this.value = value; this.textContent = label; },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); }
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/conversation-controls.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/remote-conversations.js'), 'utf8'), context);
  const api = context.window.wincmuxRemoteConversations({
    context: contextImpl || (() => ({ identity: 'ssh:demo', title: 'demo' })),
    list: async () => ({ items, warnings: [] }),
    resume: resumeImpl || (async () => ({ id: 'pty-1' }))
  });
  const flush = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  return { dialog, fields, api, flush, getActive: () => activeElement };
}

test('remote resume null/undefined keeps browser open, retains filters, and restores focus', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  let nextResult = undefined;
  let envPresent = true;
  const { dialog, fields, api, flush, getActive } = createRemoteHarness({
    items: [{
      provider: 'claude', id, title: 'Alpha task', cwd: '/tmp/a',
      updated_at: 10, size_bytes: 100, cwd_exists: true, resume_command: `claude --resume ${id}`
    }],
    contextImpl: () => (envPresent ? { identity: 'ssh:demo', title: 'demo' } : null),
    resumeImpl: async () => nextResult
  });
  api.open();
  await flush();
  fields.search.value = 'Alpha';
  fields.provider.value = 'claude';
  fields.search.dispatchEvent({ type: 'input' });

  // 1) Cancelled hook/dialog (returns undefined): stays open, silent, retains filters, restores focus
  nextResult = undefined;
  const resumeBtn = fields.rows.querySelector('.conversation-resume');
  resumeBtn.focus();
  resumeBtn.dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(dialog.open, true);
  assert.equal(fields.error.hidden, true);
  assert.equal(fields.search.value, 'Alpha');
  assert.equal(fields.provider.value, 'claude');
  assert.equal(getActive(), fields.rows.querySelector('.conversation-resume'));

  // 2) Immediately closed PTY (returns null): stays open, shows recovery error, restores focus
  nextResult = null;
  fields.rows.querySelector('.conversation-resume').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(dialog.open, true);
  assert.equal(fields.error.hidden, false);
  assert.match(fields.error.textContent, /Could not start the conversation/);
  assert.equal(fields.search.value, 'Alpha');
  assert.equal(getActive(), fields.rows.querySelector('.conversation-resume'));

  // 3) Missing environment: stays open, reports environment change error
  envPresent = false;
  fields.rows.querySelector('.conversation-resume').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(dialog.open, true);
  assert.equal(fields.error.hidden, false);
  assert.match(fields.error.textContent, /작업환경이 변경/);

  // 4) Successful resume (returns truthy record): closes dialog
  envPresent = true;
  nextResult = { id: 'pty-ok' };
  fields.rows.querySelector('.conversation-resume').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(dialog.open, false);
});

test('remote list preserves keyboard focus across favorite/hide and exposes accessible missing-folder recovery', async () => {
  const id1 = '11111111-1111-1111-1111-111111111111';
  const id2 = '22222222-2222-2222-2222-222222222222';
  const launched = [];
  const { fields, api, flush, getActive } = createRemoteHarness({
    items: [
      { provider: 'claude', id: id1, title: 'First', cwd: '/tmp/1', updated_at: 20, size_bytes: 50, cwd_exists: true, resume_command: `claude --resume ${id1}` },
      { provider: 'codex', id: id2, title: 'Second', cwd: '/tmp/missing', updated_at: 10, size_bytes: 50, cwd_exists: false, resume_command: `codex resume ${id2}` }
    ],
    resumeImpl: async (provider, id) => { launched.push([provider, id]); return { id: 'pty-1' }; }
  });
  api.open();
  await flush();

  // Missing folder recovery is visible and linked via aria-describedby on a focusable aria-disabled button
  const secondRow = fields.rows.querySelectorAll('.conversation-row')[1];
  const missingHint = secondRow.querySelector('.conversation-missing-cwd');
  assert.ok(missingHint);
  assert.match(missingHint.textContent, /Restore the original folder for this conversation/);
  const missingBtn = secondRow.querySelector('.conversation-resume');
  assert.equal(missingBtn.disabled, false);
  assert.equal(missingBtn.getAttribute('aria-disabled'), 'true');
  assert.equal(missingBtn.getAttribute('aria-describedby'), missingHint.id);
  missingBtn.dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(launched.length, 0);

  // Favorite toggle keeps focus on same row's favorite button
  const firstFav = fields.rows.querySelectorAll('.conversation-row')[0].querySelectorAll('button').find(b => b.dataset.action === 'favorite');
  firstFav.focus();
  firstFav.dispatchEvent({ type: 'click' });
  assert.equal(getActive().dataset.action, 'favorite');
  assert.equal(getActive(), fields.rows.querySelectorAll('.conversation-row')[0].querySelectorAll('button').find(b => b.dataset.action === 'favorite'));

  // Hide first row -> focus moves to next row's hide button
  const firstHide = fields.rows.querySelectorAll('.conversation-row')[0].querySelectorAll('button').find(b => b.dataset.action === 'hidden');
  firstHide.focus();
  firstHide.dispatchEvent({ type: 'click' });
  assert.equal(fields.rows.querySelectorAll('.conversation-row').length, 1);
  assert.equal(getActive(), fields.rows.querySelectorAll('.conversation-row')[0].querySelectorAll('button').find(b => b.dataset.action === 'hidden'));

  // Hide last remaining row -> focus falls back to search input
  getActive().dispatchEvent({ type: 'click' });
  assert.equal(fields.rows.querySelectorAll('.conversation-row').length, 0);
  assert.equal(getActive(), fields.search);
});
