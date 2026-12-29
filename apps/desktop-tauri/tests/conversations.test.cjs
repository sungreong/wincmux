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

test('local conversation controls preserve focus on favorite/hide/failed-resume and render accessible missing-folder recovery', async () => {
  let activeElement = null;
  function makeNode(tag = 'div') {
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      attributes: Object.create(null),
      dataset: Object.create(null),
      classList: { toggle() {} },
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      title: '',
      type: '',
      scrollTop: 0,
      id: '',
      get className() { return this.attributes.class || ''; },
      set className(v) { this.attributes.class = v; },
      setAttribute(n, v) { this.attributes[n] = String(v); },
      getAttribute(n) { return this.attributes[n] ?? null; },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      dispatchEvent(ev) { for (const fn of listeners.get(ev.type) || []) fn(ev); return true; },
      focus() { activeElement = this; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      querySelector(sel) { return walk(this).find(n => match(n, sel)) || null; },
      querySelectorAll(sel) { return walk(this).filter(n => match(n, sel)); }
    };
    return el;
  }
  function walk(root) {
    const out = [];
    const visit = n => { out.push(n); for (const c of n.children || []) visit(c); };
    visit(root);
    return out;
  }
  function match(n, sel) {
    if (!n || typeof n !== 'object') return false;
    if (sel === 'button') return n.tagName === 'BUTTON';
    if (sel === 'h2') return n.tagName === 'H2';
    if (sel === 'input[type="search"]') return n.tagName === 'INPUT' && n.type === 'search';
    if (sel === '[data-picker]') return Object.hasOwn(n.dataset, 'picker');
    if (sel.startsWith('#')) return n.id === sel.slice(1);
    if (sel.startsWith('.')) return String(n.className || '').split(/\s+/).includes(sel.slice(1));
    if (sel.startsWith('[data-action="') && sel.endsWith('"]')) return n.dataset.action === sel.slice(14, -2);
    if (sel.startsWith('[data-page="') && sel.endsWith('"]')) return n.dataset.page === sel.slice(12, -2);
    return false;
  }
  const dialog = makeNode('dialog');
  const heading = makeNode('h2'); heading.id = 'conversationHeading';
  const search = Object.assign(makeNode('input'), { id: 'conversationSearch', type: 'search' });
  const provider = Object.assign(makeNode('select'), { id: 'conversationProvider', options: [], add(o) { this.options.push(o); } });
  const fromDate = Object.assign(makeNode('input'), { id: 'conversationFrom' });
  const toDate = Object.assign(makeNode('input'), { id: 'conversationTo' });
  const view = Object.assign(makeNode('select'), { id: 'conversationView', value: 'visible' });
  const favorites = Object.assign(makeNode('input'), { id: 'conversationFavorites' });
  const children = Object.assign(makeNode('input'), { id: 'conversationChildren', checked: true });
  const compact = Object.assign(makeNode('input'), { id: 'conversationCompact' });
  const sort = Object.assign(makeNode('select'), { id: 'conversationSort', value: 'newest' });
  const pageSize = Object.assign(makeNode('select'), { id: 'conversationPageSize', value: '10' });
  const info = Object.assign(makeNode('p'), { className: 'conversation-info' });
  const error = Object.assign(makeNode('p'), { className: 'conversation-error', hidden: true });
  const warning = Object.assign(makeNode('p'), { className: 'conversation-warning' });
  const list = Object.assign(makeNode('div'), { className: 'conversation-list' });
  const pageSpan = makeNode('span');
  const nav = Object.assign(makeNode('nav'), { className: 'conversation-pagination' });
  const prevBtn = makeNode('button'); prevBtn.dataset.page = 'previous';
  const nextBtn = makeNode('button'); nextBtn.dataset.page = 'next';
  nav.append(prevBtn, pageSpan, nextBtn);
  const refreshBtn = makeNode('button'); refreshBtn.dataset.action = 'refresh';
  const closeBtn = makeNode('button'); closeBtn.dataset.action = 'close';
  const pickers = Object.assign(makeNode('span'), { className: 'conversation-pickers' });
  dialog.append(heading, search, provider, fromDate, toDate, view, favorites, children, compact, sort, pageSize, info, error, warning, list, nav, refreshBtn, closeBtn, pickers);
  Object.defineProperty(dialog, 'innerHTML', { set() {}, get() { return ''; } });
  const origQuerySelector = dialog.querySelector.bind(dialog);
  dialog.querySelector = sel => sel === '.conversation-pagination span' ? pageSpan : origQuerySelector(sel);

  const id1 = '11111111-1111-1111-1111-111111111111';
  const id2 = '22222222-2222-2222-2222-222222222222';
  const storage = new Map();
  let failResolve = false;
  const context = {
    window: {
      wincmuxProviders: catalog,
      wincmuxI18n: { language: 'en', t: v => v },
      wincmuxLaunchProfiles: { iconMarkup: () => '' },
      addEventListener() {}
    },
    document: {
      get activeElement() { return activeElement; },
      body: { append() {} },
      getElementById: () => null,
      createElement(tag) {
        if (tag === 'dialog') return dialog;
        return makeNode(tag);
      }
    },
    Option: function Option(label, value) { this.text = label; this.value = value; },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); }
    },
    state: { selectedWorkspaceId: 'ws', selectedPaneId: 'pane', selectedGroupId: 'group' },
    selectedWorkspace: () => ({ id: 'ws', name: 'Demo', path: 'C:/project' }),
    setStatus: () => {},
    prepareTerminalInGroup: async () => 'pane',
    startShellCommandForPane: async () => null,
    rpc: async (method) => {
      if (method === 'conversation.list') {
        return {
          items: [
            { provider: 'claude', id: id1, title: 'First', cwd: 'C:/project', updated_at: 20, size_bytes: 50, cwd_exists: true, resume_command: `claude --resume ${id1}` },
            { provider: 'codex', id: id2, title: 'Missing', cwd: 'C:/gone', updated_at: 10, size_bytes: 50, cwd_exists: false, resume_command: `codex resume ${id2}` }
          ],
          warnings: []
        };
      }
      if (failResolve) throw new Error('resolve failed');
      return { id: id1, provider: 'claude', cwd: 'C:/project', cwd_exists: true };
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/conversation-panes.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/conversation-controls.js'), 'utf8'), context);
  vm.runInContext(source, context);
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  await context.window.wincmuxConversations.open();
  await flush();

  // Missing folder recovery visible & accessible
  const missingRow = list.querySelectorAll('.conversation-row')[1];
  const missingHint = missingRow.querySelector('.conversation-missing-cwd');
  assert.ok(missingHint);
  assert.match(missingHint.textContent, /Restore the original folder/);
  const missingBtn = missingRow.querySelector('.conversation-resume');
  assert.equal(missingBtn.disabled, false);
  assert.equal(missingBtn.getAttribute('aria-disabled'), 'true');
  assert.equal(missingBtn.getAttribute('aria-describedby'), missingHint.id);

  // Failed resume preserves focus on the row's resume button
  failResolve = true;
  const firstResume = list.querySelectorAll('.conversation-row')[0].querySelector('.conversation-resume');
  firstResume.focus();
  firstResume.dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(dialog.open, true);
  assert.equal(error.hidden, false);
  assert.equal(activeElement, list.querySelectorAll('.conversation-row')[0].querySelector('.conversation-resume'));

  // Hide first row moves focus to next row's hide button, then search when empty
  const firstHide = list.querySelectorAll('.conversation-row')[0].querySelectorAll('button').find(b => b.dataset.action === 'hide');
  firstHide.focus();
  firstHide.dispatchEvent({ type: 'click' });
  assert.equal(activeElement, list.querySelectorAll('.conversation-row')[0].querySelectorAll('button').find(b => b.dataset.action === 'hide'));
  activeElement.dispatchEvent({ type: 'click' });
  assert.equal(activeElement, search);
});

test('local conversation list marks a live conversation_id even when the hook agent id is missing', async () => {
  let activeElement = null;
  function makeNode(tag = 'div') {
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(), children: [], attributes: Object.create(null), dataset: Object.create(null),
      classList: { toggle() {} }, textContent: '', value: '', checked: false, disabled: false, hidden: false,
      open: false, title: '', type: '', scrollTop: 0, id: '',
      get className() { return this.attributes.class || ''; },
      set className(v) { this.attributes.class = v; },
      setAttribute(n, v) { this.attributes[n] = String(v); },
      getAttribute(n) { return this.attributes[n] ?? null; },
      append(...items) {
        this.children.push(...items);
        for (const item of items) if (item && typeof item === 'object') item.parentNode = this;
      },
      after(item) {
        const siblings = this.parentNode.children;
        siblings.splice(siblings.indexOf(this) + 1, 0, item);
        item.parentNode = this.parentNode;
      },
      replaceChildren(...items) { this.children = items; },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      dispatchEvent(ev) { for (const fn of listeners.get(ev.type) || []) fn(ev); return true; },
      focus() { activeElement = this; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      querySelector(sel) { return walk(this).find(n => match(n, sel)) || null; },
      querySelectorAll(sel) { return walk(this).filter(n => match(n, sel)); }
    };
    return el;
  }
  function walk(root) {
    const out = [];
    const visit = n => { out.push(n); for (const c of n.children || []) visit(c); };
    visit(root);
    return out;
  }
  function match(n, sel) {
    if (!n || typeof n !== 'object') return false;
    if (sel === 'button') return n.tagName === 'BUTTON';
    if (sel === 'h2') return n.tagName === 'H2';
    if (sel === 'input[type="search"]') return n.tagName === 'INPUT' && n.type === 'search';
    if (sel === '[data-picker]') return Object.hasOwn(n.dataset, 'picker');
    if (sel.startsWith('#')) return n.id === sel.slice(1);
    if (sel.startsWith('.')) return String(n.className || '').split(/\s+/).includes(sel.slice(1));
    if (sel.startsWith('[data-action="') && sel.endsWith('"]')) return n.dataset.action === sel.slice(14, -2);
    if (sel.startsWith('[data-page="') && sel.endsWith('"]')) return n.dataset.page === sel.slice(12, -2);
    return false;
  }
  const dialog = makeNode('dialog');
  const heading = makeNode('h2'); heading.id = 'conversationHeading';
  const search = Object.assign(makeNode('input'), { id: 'conversationSearch', type: 'search' });
  const provider = Object.assign(makeNode('select'), { id: 'conversationProvider', options: [], add(o) { this.options.push(o); } });
  const fromDate = Object.assign(makeNode('input'), { id: 'conversationFrom' });
  const toDate = Object.assign(makeNode('input'), { id: 'conversationTo' });
  const view = Object.assign(makeNode('select'), { id: 'conversationView', value: 'visible' });
  const favorites = Object.assign(makeNode('input'), { id: 'conversationFavorites' });
  const children = Object.assign(makeNode('input'), { id: 'conversationChildren', checked: true });
  const compact = Object.assign(makeNode('input'), { id: 'conversationCompact' });
  const sort = Object.assign(makeNode('select'), { id: 'conversationSort', value: 'newest' });
  const pageSize = Object.assign(makeNode('select'), { id: 'conversationPageSize', value: '10' });
  const info = Object.assign(makeNode('p'), { className: 'conversation-info' });
  const error = Object.assign(makeNode('p'), { className: 'conversation-error', hidden: true });
  const warning = Object.assign(makeNode('p'), { className: 'conversation-warning' });
  const list = Object.assign(makeNode('div'), { className: 'conversation-list' });
  const pageSpan = makeNode('span');
  const nav = Object.assign(makeNode('nav'), { className: 'conversation-pagination' });
  const prevBtn = makeNode('button'); prevBtn.dataset.page = 'previous';
  const nextBtn = makeNode('button'); nextBtn.dataset.page = 'next';
  nav.append(prevBtn, pageSpan, nextBtn);
  const refreshBtn = makeNode('button'); refreshBtn.dataset.action = 'refresh';
  const closeBtn = makeNode('button'); closeBtn.dataset.action = 'close';
  const pickers = Object.assign(makeNode('span'), { className: 'conversation-pickers' });
  dialog.append(heading, search, provider, fromDate, toDate, view, favorites, children, compact, sort, pageSize, info, error, warning, list, nav, refreshBtn, closeBtn, pickers);
  Object.defineProperty(dialog, 'innerHTML', { set() {}, get() { return ''; } });
  const origQuerySelector = dialog.querySelector.bind(dialog);
  dialog.querySelector = sel => sel === '.conversation-pagination span' ? pageSpan : origQuerySelector(sel);
  const liveId = '12345678-1234-1234-1234-123456789abc';
  const jumps = [];
  const context = {
    window: {
      wincmuxProviders: catalog,
      wincmuxI18n: { language: 'en', t: v => v },
      wincmuxLaunchProfiles: { iconMarkup: () => '' },
      wincmuxLocalConversationTargets: {
        terminals: () => [{
          session_id: 'sid', conversation_id: null, provider: 'claude', current: true,
          pane: { hidden: false }, pane_name: 'Claude', group_name: 'Main',
          profiles: { claude: null },
          activity: { conversation_id: liveId, conversation_live: true, work_provider: 'claude', state: 'idle',
            hook: { active: false, provider: 'claude', agent_id: null } }
        }],
        jump: row => { jumps.push(row.session_id); return true; }
      },
      addEventListener() {}
    },
    document: {
      get activeElement() { return activeElement; },
      body: { append() {} },
      getElementById: () => null,
      createElement(tag) { return tag === 'dialog' ? dialog : makeNode(tag); }
    },
    Option: function Option(label, value) { this.text = label; this.value = value; },
    localStorage: { getItem: () => null, setItem() {} },
    state: { selectedWorkspaceId: 'ws', selectedPaneId: 'pane', selectedGroupId: 'group' },
    selectedWorkspace: () => ({ id: 'ws', name: 'Demo', path: 'C:/project' }),
    setStatus: () => {},
    prepareTerminalInGroup: async () => 'pane',
    startShellCommandForPane: async () => 'started',
    rpc: async (method) => method === 'conversation.list' ? {
      items: [{ provider: 'claude', id: liveId, title: 'Live', cwd: 'C:/project', updated_at: 20, size_bytes: 50, cwd_exists: true, resume_command: `claude --resume ${liveId}` }],
      warnings: []
    } : { id: liveId, provider: 'claude', cwd: 'C:/project', cwd_exists: true }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/conversation-panes.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/conversation-controls.js'), 'utf8'), context);
  vm.runInContext(source, context);
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  await context.window.wincmuxConversations.open();
  await flush();
  const row = list.querySelector('.conversation-row');
  assert.equal(row.className.includes('conversation-current'), true);
  assert.equal(row.querySelector('.conversation-resume').textContent, 'Current conversation');
  assert.equal(row.querySelector('.conversation-open-state').textContent, 'Already open in this terminal');
  row.querySelector('.conversation-resume').dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(jumps, []);
});
