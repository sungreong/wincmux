const test = require('node:test');
const assert = require('node:assert/strict');
const group = require('../renderer/notice-model.js');

const row = (id, kind, extra = {}) => ({ id, kind, workspaceId: 'w1', sessionId: 's1', paneId: 'p1', ...extra });
const resolve = (r) => ({ sessionId: r.sessionId, paneId: r.paneId });

test('all은 읽지 않은 원본 행을 모두 보존한다', () => {
  const rows = [row(1, 'assistant_prompt'), row(2, 'assistant_prompt'), row(3, 'other', { read: true })];
  const out = group(rows, resolve);
  assert.deepEqual(out.all.map((r) => r.id), [1, 2]);
  assert.equal(out.all[0], rows[0]);
});

test('세션당 최신 요청만 waiting에 들어가고 이전 요청은 all에만 남는다', () => {
  const out = group([row(1, 'assistant_prompt'), row(2, 'assistant_prompt')], resolve);
  assert.deepEqual(out.waiting.map((r) => r.id), [1]);
  assert.equal(out.all.length, 2);
});

test('최신 관련 종류가 prompt가 아니면 waiting이 비어 있다', () => {
  const out = group([row(1, 'task_done'), row(2, 'assistant_prompt')], resolve);
  assert.equal(out.waiting.length, 0);
  assert.deepEqual(out.done.map((r) => r.id), [1]);
  const err = group([row(1, 'agent_error'), row(2, 'assistant_prompt')], resolve);
  assert.deepEqual(err.error.map((r) => r.id), [1]);
  assert.equal(err.waiting.length, 0);
});

test('other 행은 waiting 판단에 영향을 주지 않는다', () => {
  const out = group([row(1, 'other'), row(2, 'assistant_prompt')], resolve);
  assert.deepEqual(out.waiting.map((r) => r.id), [2]);
  assert.deepEqual(out.other.map((r) => r.id), [1]);
});

test('워크스페이스가 다르면 각각 waiting에 들어간다', () => {
  const out = group([row(1, 'assistant_prompt'), row(2, 'assistant_prompt', { workspaceId: 'w2' })], resolve);
  assert.deepEqual(out.waiting.map((r) => r.id), [1, 2]);
});

test('sessionId가 없으면 pane으로 대체하고 둘 다 없으면 제외한다', () => {
  const noSession = (r) => ({ paneId: r.paneId });
  const out = group([row(1, 'assistant_prompt'), row(2, 'assistant_prompt')], noSession);
  assert.deepEqual(out.waiting.map((r) => r.id), [1]);
  const none = group([row(3, 'assistant_prompt')], () => ({}));
  assert.equal(none.waiting.length, 0);
  assert.equal(none.all.length, 1);
});

test('isLive가 false이면 waiting에서 제외된다', () => {
  const out = group([row(1, 'assistant_prompt')], resolve, () => false);
  assert.equal(out.waiting.length, 0);
  assert.equal(out.all.length, 1);
});

test('읽은 최신 완료 행도 이전 요청을 대체한다', () => {
  const out = group([row(1, 'task_done', { read: true }), row(2, 'assistant_prompt')], resolve);
  assert.equal(out.waiting.length, 0);
  assert.deepEqual(out.all.map((r) => r.id), [2]);
});

test('기본 인자와 잘못된 입력을 처리한다', () => {
  assert.deepEqual(group(null), { all: [], waiting: [], error: [], done: [], other: [] });
  assert.equal(group([row(1, 'assistant_prompt')]).waiting.length, 1);
});
