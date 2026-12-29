const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.listeners = {};
    this.dataset = {};
    this.value = '';
    this.classList = { add() {} };
  }
  append(...children) { this.children.push(...children); }
  focus() { this.focused = true; }
  hidePopover() {}
  remove() { this.removed = true; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  querySelectorAll() { return this.children; }
  replaceChildren() { this.children = []; }
  dispatchEvent(event) { this.listeners[event.type]?.(event); }
}

function composer(seed, provider = 'codex', respond = () => undefined) {
  const window = { addEventListener() {} };
  const document = { createElement: tag => new Element(tag), createTextNode: textContent => ({ textContent }),
    querySelectorAll: () => [], documentElement: { lang:'ko' } };
  const entries = new Map();
  if (seed) entries.set('wincmux.agent-command-input.v1', JSON.stringify(seed));
  const localStorage = { getItem:key => entries.get(key) ?? null, setItem:(key,value) => entries.set(key,value) };
  const context = { window, document, localStorage, queueMicrotask, TextEncoder, Event: class { constructor(type) { this.type = type; } } };
  window.wincmuxProviders = require('../src-tauri/runtime/src/providers/catalog.json');
  for (const file of ['pane-icons.js', 'composer-queue.js', 'agent-command-input.js', 'remote-agent-composer.js']) {
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../renderer', file), 'utf8'), context);
  }
  const calls = [];
  const buttons = [];
  const button = (label, click) => {
    const element = new Element('button');
    element.label = label;
    element.click = click;
    buttons.push(element);
    return element;
  };
  return { view:window.wincmuxRemoteComposer((action, payload) => { calls.push([action,payload]); try { return Promise.resolve(respond(action, payload)); } catch (error) { return Promise.reject(error); } }, button, provider), calls, buttons, entries, commandsApi:window.wincmuxAgentCommandInput };
}

function childOf(node, className) {
  const children = (node.children ?? []).filter(item => !item.removed);
  return children.find(item => item.className?.split(' ').includes(className))
    ?? children.map(item => childOf(item, className)).find(Boolean);
}

function controls(view) {
  const panel = view.panel.children.find(item => item.className === 'agent-command-tools');
  const row = panel.children.find(item => item.className === 'agent-command-row');
  return { row, mode:row.children[1], saved:row.children[2], add:row.children[3], remove:row.children[4], description:panel.children.find(item => item.className === 'agent-command-description') };
}

test('one MiB is a single submission and oversized UTF-8 drafts survive', async () => {
  const { view, calls, buttons } = composer();
  const input = childOf(view.panel, 'composer-entry').children[0];
  const submit = buttons.find(item => item.label === '전송 / 대기열');
  const full = '한🧪\n'.repeat(131072);
  input.value = full + 'x';
  await submit.click();
  assert.equal(calls.length, 0);
  assert.equal(input.value, full + 'x');
  assert.match(childOf(view.panel, 'remote-composer-message').textContent, /1 MiB/);
  input.value = full;
  await submit.click();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].text, full);
  assert.equal(childOf(view.panel, 'remote-composer-message').hidden, true);
  assert.equal(input.value, '');
});

test('switches an invalid CLI draft to a message without opening the command list', async () => {
  const { view, calls, buttons } = composer({ codex:{ mode:'command', items:[] } });
  const input = childOf(view.panel, 'composer-entry').children[0];
  const modes = childOf(view.panel, 'agent-input-modes');
  const submit = buttons.find(item => item.label === '전송 / 대기열');
  const status = view.panel.children.find(item => item.className === 'remote-composer-message');
  input.value = '안녕';
  await submit.click();
  assert.equal(calls.length, 0);
  assert.equal(status.hidden, false);
  modes.children[0].dispatchEvent({ type:'click' });
  assert.equal(status.hidden, true);
  assert.equal(modes.children[0]['aria-pressed'], 'true');
  assert.equal(childOf(submit, 'composer-submit-label').textContent, '전송 / 대기열');
  assert.equal(input.value, '안녕');
  assert.equal(calls.length, 0);
  await submit.click();
  assert.equal(calls[0][0], 'agent-submit');
  assert.equal(calls[0][1].text, '안녕');
});

test('saved slash command goes directly to ready agent in command mode', async () => {
  const { view, calls, buttons, entries } = composer();
  const input = childOf(view.panel, 'composer-entry').children[0];
  const { mode, saved, add, remove, description } = controls(view);
  input.value = '/goal';
  description.value = '내 목표 설명';
  add.dispatchEvent({ type:'click' });
  assert.equal(saved.value, '/goal');
  assert.equal(JSON.parse(entries.get('wincmux.agent-command-input.v1')).codex.items[0].description, '내 목표 설명');
  saved.dispatchEvent({ type:'change' });
  assert.equal(mode.value, 'command');
  assert.equal(description.value, '내 목표 설명');
  view.panel.children.find(item => item.className === 'agent-command-tools').dispatchEvent({ type:'change' });
  assert.equal(buttons.find(item => item.label === '후속 예약').disabled, true);
  buttons.find(item => item.label === '전송 / 대기열').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0][0], 'agent-command');
  assert.equal(calls[0][1].text, '/goal');
  assert.equal(input.value, '');
  saved.value = '/goal';
  remove.dispatchEvent({ type:'click' });
  const data = JSON.parse(entries.get('wincmux.agent-command-input.v1')).codex;
  assert.equal(data.items.length, 0);
  assert.deepEqual(data.excluded, ['/goal']);
});

test('unknown skill remains executable and legacy favorites can receive descriptions', async () => {
  const { view, calls, buttons, entries } = composer({ codex:{ mode:'message', items:['$my-skill'] } });
  const input = childOf(view.panel, 'composer-entry').children[0];
  const { saved, add, description } = controls(view);
  saved.value = '$my-skill';
  saved.dispatchEvent({ type:'change' });
  assert.equal(input.value, '$my-skill');
  description.value = '프로젝트에서 만든 스킬';
  add.dispatchEvent({ type:'click' });
  assert.equal(JSON.parse(entries.get('wincmux.agent-command-input.v1')).codex.items[0].description, '프로젝트에서 만든 스킬');
  buttons.find(item => item.label === '전송 / 대기열').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0][0], 'agent-command');
  assert.equal(calls[0][1].text, '$my-skill');
});

test('workspace skill metadata becomes agent-specific commands without registration', async () => {
  const { view, commandsApi } = composer();
  const scan = { items:[
    { exists:true, category:'skills', providers:['claude'], relativePath:'.claude/skills/build/SKILL.md', name:'build', details:{description:'Build project'} },
    { exists:true, category:'skills', providers:['codex'], relativePath:'.agents/skills/lint/SKILL.md', name:'lint', details:{description:'Run lint'} }
  ] };
  assert.equal(commandsApi.fromAgentAssets(scan, 'claude')[0].command, '/build');
  assert.equal(commandsApi.fromAgentAssets(scan, 'codex')[0].command, '$lint');
  commandsApi.setWorkspaceLoader(async provider => ({ title:'Sample', items:commandsApi.fromAgentAssets(scan, provider) }));
  const panel = view.panel.children.find(item => item.className === 'agent-command-tools');
  const { saved } = controls(view);
  const control = panel.children.find(item => item.className === 'agent-command-row');
  const provider = control.children[0];
  provider.value = 'claude';
  provider.dispatchEvent({ type:'change' });
  await new Promise(resolve => setImmediate(resolve));
  const groups = saved.children.filter(item => item.tag === 'optgroup');
  assert.equal(groups[0].children[0].value, '/build');
});

test('slash text in message mode is marked as ordinary message', async () => {
  const { view, calls, buttons } = composer();
  const input = childOf(view.panel, 'composer-entry').children[0];
  input.value = '/goal';
  buttons.find(item => item.label === '전송 / 대기열').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0][0], 'agent-submit');
  assert.match(calls[0][1].text, /^다음은 CLI 명령이나 스킬 실행이 아닌 일반 메시지입니다: \/goal$/);
});

test('Gemini hides agent commands and ignores a saved CLI mode', async () => {
  const { view, calls, buttons } = composer({ codex:{ mode:'command', items:[] } }, 'gemini');
  const panel = view.panel.children.find(item => item.className === 'agent-command-tools');
  assert.equal(panel.hidden, true);
  const input = childOf(view.panel, 'composer-entry').children[0];
  input.value = '/goal';
  buttons.find(item => item.label === '전송 / 대기열').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0][0], 'agent-submit');
  assert.match(calls[0][1].text, /일반 메시지입니다: \/goal$/);
});

test('agent handoff removes empty composer and blocks future submissions', () => {
  const { view, calls, buttons } = composer();
  view.handoff();
  assert.equal(view.panel.removed, true);
  assert.equal(view.state.removed, true);
  buttons.find(item => item.label === '전송 / 대기열').click();
  assert.equal(calls.length, 0);
});

test('agent handoff preserves an unsent draft for copying', () => {
  const { view } = composer();
  const input = childOf(view.panel, 'composer-entry').children[0];
  input.value = 'unfinished question';
  view.handoff();
  assert.equal(view.panel.removed, undefined);
  assert.equal(input.readOnly, true);
  assert.equal(input.value, 'unfinished question');
  assert.match(view.panel.children.find(item => item.className === 'remote-composer-message').textContent, /초안이 전송되지/);
});

test('queued remote message has a send now action while the agent is working', () => {
  const { view, calls, buttons } = composer();
  view.update({ state:'working', queue:[{ id:7, preview:'answer now', paused:false, pasted:false }] });
  const sendNow = buttons.find(item => item.label === '↑ 지금 보내기');
  assert.ok(sendNow);
  sendNow.click();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'agent-send-now');
  assert.equal(calls[0][1].item, 7);
  assert.equal(sendNow.disabled, true);
});

test('remote queue reports pause and send only after a terminal receipt', async () => {
  const replies = [];
  const {view, buttons} = composer(undefined, 'codex', () => new Promise(resolve => replies.push(resolve)));
  const queue = childOf(view.panel, 'remote-composer-queue');
  const message = childOf(view.panel, 'remote-composer-message');
  const item = {id:7, preview:'scheduled prompt', paused:false, pasted:false};
  view.update({state:'working', queue:[item]});
  const pause = buttons.find(control => control.label === '일시 정지');
  const paused = pause.click();
  pause.click();
  assert.equal(replies.length, 1);
  assert.equal(message.textContent, '');
  replies.shift()({ok:true, paused:true});
  await paused;
  assert.match(message.textContent, /일시 정지했습니다/);
  assert.match(queue.children[0].children[0].textContent, /일시 정지/);
  const send = buttons.filter(control => control.label === '↑ 지금 보내기').at(-1);
  const sent = send.click();
  assert.equal(queue.children.length, 1);
  replies.shift()({ok:true, status:'submitted'});
  await sent;
  view.update({state:'working', queue:[]});
  assert.equal(queue.children.length, 0);
  assert.match(message.textContent, /에이전트 수신은 확인되지 않았습니다/);
});

test('send label follows prompt readiness and waiting messages', () => {
  const { view, buttons } = composer();
  const submit = buttons.find(item => item.label === '전송 / 대기열');
  for (const [ready, empty, label] of [[false,false,'대기열에 추가'],[true,true,'전송'],[true,false,'대기열에 추가']]) {
    view.update({state:ready ? 'idle' : 'working', terminal_ready:ready, terminal_prompt_empty:empty, queue:[]});
    assert.equal(childOf(submit, 'composer-submit-label').textContent, label);
  }
});

test('a draft asks for review only when submission is no longer pending', () => {
  const { view } = composer();
  const queue = childOf(view.panel, 'remote-composer-queue');
  const entry = { id: 7, preview: 'first line second line', pasted: true };
  view.update({ queue: [{ ...entry, submitting: true }] });
  assert.match(queue.children[0].children[0].textContent, /^전송 중/);
  view.update({ queue: [{ ...entry, submitting: false }] });
  assert.match(queue.children[0].children[0].textContent, /^초안 확인/);
  view.update({ queue: [] });
  assert.equal(childOf(view.panel, 'composer-queue').hidden, true);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
const cancelledRows = queue => queue.children.filter(item => item.className?.includes('composer-cancelled-row'));
const find = (queue, name) => queue.children.find(item => item.className?.includes(name));

test('a confirmed cancel restores the exact text without overwriting a draft', async () => {
  const full = `long ${'x'.repeat(200)} tail`;
  const { view, buttons } = composer(undefined, 'codex', action => action === 'agent-cancel' ? { ok:true, restore_text:full, draft_left:false } : undefined);
  const queue = childOf(view.panel, 'remote-composer-queue');
  view.update({ state:'working', queue:[{ id:3, preview:full.slice(0, 100), paused:false, pasted:false }] });
  const cancel = buttons.find(item => item.label === '취소');
  assert.match(cancel['aria-label'], /^취소: long x+…$/);
  cancel.click();
  await tick();
  view.update({ state:'working', queue:[] });
  assert.equal(childOf(view.panel, 'composer-queue').hidden, false);
  const [row] = cancelledRows(queue);
  const [, restore] = row.children;
  const textarea = childOf(view.panel, 'composer-entry').children[0];
  textarea.value = 'existing draft';
  restore.click();
  assert.equal(textarea.value, 'existing draft');
  assert.match(find(queue, 'composer-cancelled-note').textContent, /덮어쓰지 않았습니다/);
  textarea.value = '';
  restore.click();
  assert.equal(textarea.value, full, 'full text, not the 100 char preview');
  assert.equal(cancelledRows(queue).length, 0);
});

test('cancel without backend confirmation or original text never creates a restore entry', async () => {
  for (const [respond, expectMessage] of [
    [() => { throw Error('이미 전송되었거나 취소된 대기 입력입니다.'); }, /이미 전송/],
    [() => ({ ok:true, restore_text:null, draft_left:true }), /붙여넣은 초안/],
    [() => ({ ok:true }), null]
  ]) {
    const { view, buttons } = composer(undefined, 'codex', respond);
    const queue = childOf(view.panel, 'remote-composer-queue');
    view.update({ state:'working', queue:[{ id:4, preview:'preview only', pasted:false }] });
    buttons.find(item => item.label === '취소').click();
    await tick();
    const message = childOf(view.panel, 'remote-composer-message');
    if (expectMessage) assert.match(message.textContent, expectMessage);
    view.update({ state:'working', queue:[] });
    assert.equal(cancelledRows(queue).length, 0);
  }
});

test('cancelled history keeps all drafts and moves focus after deleting', async () => {
  let n = 0;
  const { view, buttons } = composer(undefined, 'codex', action => action === 'agent-cancel' ? { ok:true, restore_text:`text ${++n}` } : undefined);
  const queue = childOf(view.panel, 'remote-composer-queue');
  for (let i = 1; i <= 6; i++) {
    view.update({ state:'working', queue:[{ id:i, preview:`p${i}`, pasted:false }] });
    buttons.filter(item => item.label === '취소').at(-1).click();
    await tick();
  }
  view.update({ state:'working', queue:[] });
  assert.equal(cancelledRows(queue).length, 6);
  assert.match(cancelledRows(queue).at(-1).children[0].textContent, /text 1$/);
  cancelledRows(queue)[1].children[2].click();
  await tick();
  const after = cancelledRows(queue);
  assert.equal(after.length, 5);
  assert.equal(after[1].children[1].focused, true, 'focus moves to the next restore button');
});
