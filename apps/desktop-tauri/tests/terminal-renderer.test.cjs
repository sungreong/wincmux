const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');

test('WebGL setting switches live panes, releases contexts, and handles context loss', () => {
  const stored = new Map();
  const windowEvents = {};
  const elements = Object.fromEntries(['terminalRendererDialog', 'terminalRendererSettingsBtn', 'terminalRendererClose',
    'terminalWebglEnabled', 'terminalWebglState'].map(id => [id, {
      events: {}, addEventListener(type, listener) { this.events[type] = listener; },
      showModal() { this.open = true; }, close() { this.open = false; }
    }]));
  let disposed = 0;
  let lost = 0;
  class WebglAddon {
    onContextLoss(listener) { this.loss = listener; return { dispose() {} }; }
    dispose() { disposed++; }
  }
  const context = {
    console,
    document: { getElementById: id => elements[id] },
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    window: { WebglAddon: { WebglAddon }, addEventListener(type, listener) { windowEvents[type] = listener; } }
  };
  vm.runInNewContext(readFileSync(resolve(__dirname, '../renderer/terminal-renderer.js'), 'utf8'), context);
  const manager = context.window.wincmuxTerminalRenderer;
  const reports = [];
  function terminal() {
    return {
      output: 'existing session output', addons: [],
      element: { querySelector: () => ({ getContext: () => ({ getExtension: () => ({ loseContext() { lost++; } }) }) }) },
      loadAddon(addon) { this.addons.push(addon); }
    };
  }
  const first = terminal();
  const second = terminal();
  manager.register(first, message => reports.push(message));
  manager.register(second, message => reports.push(message));
  assert.equal(first.addons.length, 0, 'default is off');

  elements.terminalRendererSettingsBtn.events.click();
  assert.equal(elements.terminalRendererDialog.open, true);
  elements.terminalWebglEnabled.events.change({ target: { checked: true } });
  assert.equal(stored.get('wincmux.terminal.webgl'), '1');
  assert.equal(first.addons.length, 1);
  assert.equal(second.addons.length, 1);
  assert.equal(first.output, 'existing session output');
  assert.equal(elements.terminalWebglState.textContent, '켜짐');

  first.addons[0].loss();
  assert.equal(disposed, 1);
  assert.match(reports[0], /기본 렌더러/);
  assert.equal(typeof second.addons[0].loss, 'function');

  stored.set('wincmux.terminal.webgl', '0');
  windowEvents.storage({ key: 'wincmux.terminal.webgl' });
  assert.equal(manager.isEnabled(), false);
  assert.equal(disposed, 2);
  assert.equal(lost, 2);
  assert.equal(elements.terminalWebglState.textContent, '꺼짐');
  manager.unregister(first);
  manager.unregister(second);
});

function loadRenderer(overrides = {}) {
  const stored = new Map([['wincmux.terminal.webgl', '1']]);
  const windowEvents = {};
  const documentEvents = {};
  const elements = Object.fromEntries(['terminalRendererDialog', 'terminalRendererSettingsBtn', 'terminalRendererClose',
    'terminalWebglEnabled', 'terminalWebglState'].map(id => [id, {
      events: {}, addEventListener(type, listener) { this.events[type] = listener; },
      showModal() { this.open = true; }, close() { this.open = false; }
    }]));
  const stats = { disposed: 0, lost: 0, observed: 0, disconnected: 0, mutationObserved: 0, mutationDisconnected: 0 };
  class WebglAddon {
    onContextLoss(listener) { this.loss = listener; return { dispose() {} }; }
    dispose() { stats.disposed++; }
  }
  class IntersectionObserver {
    constructor(callback) { this.callback = callback; stats.observed++; }
    observe() {}
    disconnect() { stats.disconnected++; }
  }
  class MutationObserver {
    constructor(callback) { this.callback = callback; stats.mutationObserved++; }
    observe() {}
    disconnect() { stats.mutationDisconnected++; }
  }
  const document = {
    hidden: false,
    getElementById: id => elements[id],
    addEventListener(type, listener) { documentEvents[type] = listener; },
    ...overrides.document
  };
  const window = {
    WebglAddon: { WebglAddon },
    IntersectionObserver,
    MutationObserver,
    addEventListener(type, listener) { windowEvents[type] = listener; },
    ...overrides.window
  };
  const context = {
    console,
    document,
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    window,
    IntersectionObserver,
    MutationObserver
  };
  vm.runInNewContext(readFileSync(resolve(__dirname, '../renderer/terminal-renderer.js'), 'utf8'), context);
  function terminal(shown = true) {
    const state = { shown, connected: true };
    const writes = [];
    const term = {
      output: 'existing session output',
      rows: 4,
      addons: [],
      writes,
      options: { cursorBlink: true, disableStdin: false },
      refreshed: [],
      element: {
        style: {},
        parentElement: { hidden: false, style: {}, parentElement: null },
        get isConnected() { return state.connected; },
        checkVisibility() { return state.shown && state.connected; },
        querySelector: () => ({ getContext: () => ({ getExtension: () => ({ loseContext() { stats.lost++; } }) }) })
      },
      loadAddon(addon) {
        this.addons.push(addon);
        const dispose = addon.dispose.bind(addon);
        addon.dispose = () => {
          this.addons.splice(this.addons.indexOf(addon),1);
          dispose();
        };
      },
      write(data) { writes.push(data); this.output += data; },
      refresh(start, end) { this.refreshed.push([start, end]); }
    };
    return { term, state };
  }
  return { manager: context.window.wincmuxTerminalRenderer, windowEvents, documentEvents, document, window, stats, terminal, stored };
}

test('hidden terminals release WebGL and drawing, visible split panes stay active', () => {
  const env = loadRenderer();
  const left = env.terminal(true);
  const right = env.terminal(true);
  const hidden = env.terminal(false);
  env.manager.register(left.term, () => {});
  env.manager.register(right.term, () => {});
  env.manager.register(hidden.term, () => {});

  assert.equal(left.term.addons.length, 1);
  assert.equal(right.term.addons.length, 1);
  assert.equal(hidden.term.addons.length, 0);
  assert.equal(hidden.term.options.cursorBlink, false);
  assert.equal(hidden.term.element.style.contentVisibility, 'hidden');
  assert.equal(left.term.options.cursorBlink, true);
  assert.equal(right.term.options.disableStdin, false);

  hidden.term.write('still recorded');
  assert.deepEqual(hidden.term.writes, ['still recorded']);
  assert.equal(hidden.term.output, 'existing session outputstill recorded');
  assert.equal(left.term.addons.length, 1);
  assert.equal(right.term.addons.length, 1);
});

test('returning or showing a hidden terminal restores WebGL, drawing, and buffer refresh', () => {
  const env = loadRenderer();
  const pane = env.terminal(false);
  env.manager.register(pane.term, () => {});
  assert.equal(pane.term.addons.length, 0);

  pane.state.shown = true;
  env.windowEvents['wincmux:performancechange']();
  assert.equal(pane.term.addons.length, 1);
  assert.equal(pane.term.options.cursorBlink, true);
  assert.equal(pane.term.element.style.contentVisibility, '');
  assert.deepEqual(pane.term.refreshed, [[0, 3]]);
  assert.equal(pane.term.output, 'existing session output');
});

test('saveHidden false keeps hidden terminals active and performancechange re-evaluates', () => {
  let saving = false;
  const env = loadRenderer({ window: { wincmuxPerformance: { saveHidden: () => saving } } });
  const pane = env.terminal(false);
  env.manager.register(pane.term, () => {});
  assert.equal(pane.term.addons.length, 1);
  assert.equal(pane.term.options.cursorBlink, true);

  saving = true;
  env.windowEvents['wincmux:performancechange']();
  assert.equal(pane.term.addons.length, 0);
  assert.equal(env.stats.disposed, 1);
  assert.equal(pane.term.element.style.contentVisibility, 'hidden');

  saving = false;
  env.windowEvents['wincmux:performancechange']();
  assert.equal(pane.term.addons.length, 1);
  assert.equal(pane.term.options.cursorBlink, true);
  assert.equal(pane.term.output, 'existing session output');
});

test('unregister restores drawing, disconnects observers, and releases WebGL without touching output', () => {
  const env = loadRenderer();
  const pane = env.terminal(false);
  env.manager.register(pane.term, () => {});
  assert.equal(env.stats.observed, 1);
  assert.equal(env.stats.mutationObserved, 1);
  pane.term.write('kept');

  env.manager.unregister(pane.term);
  assert.equal(env.stats.disconnected, 1);
  assert.equal(env.stats.mutationDisconnected, 1);
  assert.equal(pane.term.options.cursorBlink, true);
  assert.equal(pane.term.element.style.contentVisibility, '');
  assert.deepEqual(pane.term.writes, ['kept']);
  assert.equal(pane.term.output, 'existing session outputkept');

  const visible = env.terminal(true);
  env.manager.register(visible.term, () => {});
  assert.equal(visible.term.addons.length, 1);
  env.manager.unregister(visible.term);
  assert.equal(env.stats.disposed, 1);
  assert.equal(env.stats.lost, 1);
  assert.equal(visible.term.addons.length, 0);
});

test('1000 lifecycles release all observers and WebGL resources without discarding buffered output', () => {
  const env = loadRenderer();
  for (let i=0; i<1000; i++) {
    const pane = env.terminal(true);
    env.manager.register(pane.term, assert.fail);
    pane.state.shown = false;
    env.documentEvents.visibilitychange();
    pane.term.write('hidden-'+i);
    pane.state.shown = true;
    env.documentEvents.visibilitychange();
    assert.equal(pane.term.output,'existing session outputhidden-'+i);
    assert.equal(pane.term.addons.length,1);
    env.manager.unregister(pane.term);
  }
  assert.equal(env.stats.disposed,2000);
  assert.equal(env.stats.observed,env.stats.disconnected);
  assert.equal(env.stats.mutationObserved,env.stats.mutationDisconnected);
});

test('disconnected cached terminals sleep and document hide does not keep WebGL', () => {
  const env = loadRenderer();
  const cached = env.terminal(true);
  cached.state.connected = false;
  env.manager.register(cached.term, () => {});
  assert.equal(cached.term.addons.length, 0);

  cached.state.connected = true;
  env.documentEvents.visibilitychange();
  assert.equal(cached.term.addons.length, 1);

  env.document.hidden = true;
  env.documentEvents.visibilitychange();
  assert.equal(cached.term.addons.length, 0);
  env.document.hidden = false;
  env.documentEvents.visibilitychange();
  assert.equal(cached.term.addons.length, 1);
});
