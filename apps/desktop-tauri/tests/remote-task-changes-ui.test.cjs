const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../renderer/remote-task-changes.js'), 'utf8');

function element(tag) {
  const listeners = {};
  const self = {
    tagName: tag.toUpperCase(), children: [], attributes: {}, hidden: false, disabled: false, open: false,
    textContent: '', title: '', className: '',
    classList: { toggle() {} },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    after(item) { self.next = item; },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    click() { for (const fn of listeners.click || []) fn({}); },
    showModal() { this.open = true; },
    close() { this.open = false; for (const fn of listeners.close || []) fn({}); },
    querySelectorAll(selector) { return find(self, selector.slice(1)); },
  };
  return self;
}

function find(root, cls) {
  const found = [];
  for (const child of root.children || []) {
    if (typeof child !== 'object') continue;
    if (child.className.split(' ').includes(cls)) found.push(child);
    found.push(...find(child, cls));
  }
  return found;
}

const text = item => typeof item === 'string' ? item : item.textContent + (item.children || []).map(text).join('');
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(backend) {
  const gitTab = element('button');
  const body = element('body');
  const calls = [];
  const window = {
    __TAURI__: { core: { invoke: (command, { action, params }) => {
      assert.equal(command, 'ssh_workspace');
      assert.equal(action, 'task-changes');
      calls.push(JSON.parse(JSON.stringify(params)));
      return backend(params);
    } } },
    confirm: () => true, prompt: () => '', addEventListener() {},
  };
  const document = { getElementById: id => id === 'gitTab' ? gitTab : null, createElement: element, body };
  vm.runInNewContext(source, { window, document, console, Date, String, Boolean });
  const dialog = body.children[0];
  return { open: gitTab.next, dialog, calls, ui: cls => find(dialog, cls) };
}

const records = [
  { id: 'r2', title: 'second', state: 'failed', reason: '시작 시점을 수집하지 못했습니다', started_at: 2 },
  { id: 'r1', title: 'first', state: 'done', started_at: 1 },
];

test('refresh picks up Stop and an incomplete file list cannot advance the review point',async()=>{
  let done=false;
  const {open,ui,calls}=setup(async p=>{
    if(p.op==='open')return {workspace_id:'remote:ssh:a',enabled:true,
      records:[{...records[1],state:done?'done':'active'}]};
    return {status:'ready',token:'a'.repeat(40),truncated:done,files:[{path:'a',status:'M'}]};
  });
  open.click();
  await tick();
  ui('remote-task-record')[0].click();
  await tick();
  const [, ,review,end]=ui('remote-task-tools')[0].children;
  assert.equal(end.hidden,false);
  done=true;
  ui('remote-task-reload')[0].click();
  await tick();
  assert.equal(end.hidden,true);
  assert.equal(review.disabled,true);
  review.click();
  await tick();
  assert.ok(!calls.some(p=>p.op==='review'));
});

for (const failure of [false, true]) {
  test('the latest selected file wins over a delayed ' + (failure ? 'error' : 'diff'), async () => {
    let finish;
    const {open,ui} = setup(async p => {
      if (p.op === 'open') return {workspace_id:'remote:ssh:a',enabled:true,records};
      if (p.op === 'compare') return {status:'ready',token:'b'.repeat(40),
        files:['first.txt','second.txt'].map(path=>({path,status:'M',additions:1,deletions:1}))};
      if (p.path === 'first.txt') return new Promise((resolve,reject)=>{
        finish = () => failure ? reject('stale') : resolve({diff:'+stale'});
      });
      return {diff:'+selected'};
    });
    open.click();
    await tick();
    ui('remote-task-record')[1].click();
    await tick();
    const [first,second]=ui('remote-task-file');
    first.click();
    second.click();
    await tick();
    finish();
    await tick();
    assert.equal(text(ui('remote-task-diff')[0]).trim(),'+selected');
  });
}

test('checking since-review refreshes the list against the new baseline',async()=>{
  let checked=false;
  const {open,ui}=setup(async p=>{
    if(p.op==='open')return {workspace_id:'remote:ssh:a',enabled:true,records:[{...records[1],reviewed_at:2}]};
    if(p.op==='review'){checked=true;return {reviewed_at:3};}
    return {status:'ready',token:'a'.repeat(40),files:checked?[]:[{path:'first.txt',status:'M',additions:1,deletions:1}]};
  });
  open.click();
  await tick();
  ui('remote-task-record')[0].click();
  await tick();
  const tools=ui('remote-task-tools')[0].children;
  tools[1].click();
  await tick();
  assert.equal(ui('remote-task-file').length,1);
  tools[2].click();
  await tick();
  assert.equal(ui('remote-task-file').length,0);
});

test('opens beside the Git tab and never shows a failed capture as an empty list', async () => {
  const { open, dialog, calls, ui } = setup(params => {
    if (params.op === 'open') return Promise.resolve({ workspace_id: 'remote:ssh:a', name: 'srv', enabled: true, records });
    if (params.op === 'compare') return Promise.resolve({ status: 'unavailable', reason: '시작 시점을 수집하지 못했습니다' });
    return Promise.reject('unexpected');
  });
  assert.equal(open.textContent, '작업 변경');
  open.click();
  await tick();
  assert.equal(dialog.open, true);
  assert.deepEqual(calls[0], { op: 'open' });
  assert.equal(ui('remote-task-record').length, 2);
  ui('remote-task-record')[0].click();
  await tick();
  assert.deepEqual(calls[1], { op: 'compare', workspace_id: 'remote:ssh:a', id: 'r2', scope: 'all' });
  assert.match(text(ui('remote-task-status')[0]), /Cannot compare · 시작 시점/);
  assert.equal(ui('remote-task-file').length, 0);
  assert.equal(ui('remote-task-empty').length, 0);
});

test('a late reply for another request is dropped and review saves the token on screen', async () => {
  let release;
  const { open, calls, ui } = setup(params => {
    if (params.op === 'open') return Promise.resolve({ workspace_id: 'remote:docker:b', enabled: true, records });
    if (params.op === 'compare' && params.id === 'r2') return new Promise(resolve => { release = resolve; });
    if (params.op === 'compare') return Promise.resolve({ status: 'ready', token: 'f'.repeat(40), active: false,
      files: [{ path: "it's.txt", status: 'A', additions: 1, deletions: 0 }] });
    if (params.op === 'diff') return Promise.resolve({ diff: '@@ -0,0 +1 @@\n+q' });
    if (params.op === 'review') return Promise.resolve({ reviewed_at: 5 });
    return Promise.reject('unexpected');
  });
  open.click();
  await tick();
  ui('remote-task-record')[0].click();
  ui('remote-task-record')[1].click();
  await tick();
  release({ status: 'ready', token: 'e'.repeat(40), files: [{ path: 'stale.txt', status: 'M', additions: 1, deletions: 1 }] });
  await tick();
  const files = ui('remote-task-file');
  assert.equal(files.length, 1);
  assert.match(text(files[0]), /it's\.txt/);
  files[0].click();
  await tick();
  assert.deepEqual(calls.at(-1), { op: 'diff', workspace_id: 'remote:docker:b', id: 'r1', scope: 'all', token: 'f'.repeat(40), path: "it's.txt" });
  assert.equal(find(ui('remote-task-diff')[0], 'add').length, 1);
  const mark = ui('remote-task-tools')[0].children[2];
  mark.click();
  await tick();
  assert.deepEqual(calls.at(-1), { op: 'review', id: 'r1', scope: 'all', token: 'f'.repeat(40), workspace_id: 'remote:docker:b' });
});
