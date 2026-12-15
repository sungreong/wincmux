const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function setup() {
  const events = new Set();
  const moves = [];
  const element = () => ({
    children: [],
    dataset: {},
    setAttribute() {},
    append(child) { this.children.push(child); },
    addEventListener(event, listener) { this[event] = listener; },
    remove() { this.removed = true; }
  });
  function observe(listener) {
    events.add(listener);
    return { dispose() { events.delete(listener); } };
  }
  const buffer = { type: "normal", baseY: 0 };
  const term = {
    buffer: { active: buffer, onBufferChange: observe },
    onScroll: observe,
    onResize: observe,
    onWriteParsed: observe,
    scrollToTop: () => moves.push("scrollback top"),
    scrollToBottom: () => moves.push("scrollback bottom"),
    input: (...args) => moves.push(args),
    loadAddon(addon) { this.addon = addon; addon.activate(); }
  };
  const host = element();
  const window = {};
  const script = readFileSync(path.join(__dirname, "../renderer/terminal-scroll-jump.js"), "utf8");
  vm.runInNewContext(script, { window, document: { createElement: element }, paneIcon: {} });
  let agent;
  const scrollJump = window.wincmuxTerminalScrollJump(term, host, () => agent);
  const click = (index) => scrollJump.controls.children[index].click({ stopPropagation() {} });
  return { buffer, term, host, moves, events, controls: scrollJump.controls, refresh: scrollJump.refresh, click,
    setAgent(provider) { agent = provider; } };
}

test("normal terminal jumps through its own scrollback without sending input", () => {
  const { buffer, term, host, moves, events, controls, refresh, click } = setup();
  assert.equal(host.children[0], controls);
  assert.equal(controls.hidden, true);
  buffer.baseY = 12;
  refresh();
  assert.equal(controls.hidden, false);
  click(0);
  click(1);
  assert.deepEqual(moves, ["scrollback top", "scrollback bottom"]);
  term.addon.dispose();
  assert.equal(events.size, 0);
  assert.equal(controls.removed, true);
});

test("fullscreen buttons send the CLI's navigation shortcuts only for Codex or Claude", () => {
  const { buffer, moves, controls, refresh, click, setAgent } = setup();
  buffer.type = "alternate";
  buffer.baseY = 0;
  setAgent("gemini");
  refresh();
  assert.equal(controls.hidden, true);
  click(0);
  assert.deepEqual(moves, []);
  for (const agent of ["codex", "claude"]) {
    setAgent(agent);
    refresh();
    assert.equal(controls.hidden, false);
    click(0);
    click(1);
    assert.deepEqual(moves.splice(0), [["\x1b[1;5H", true], ["\x1b[1;5F", true]]);
  }
  setAgent(undefined);
  click(1);
  assert.deepEqual(moves, []);
  refresh();
  assert.equal(controls.hidden, true);
});

test("file preview jumps keep horizontal scroll and forward wheel onto the preview surface", () => {
  const host = {
    clientHeight: 400,
    children: [],
    append(child) { this.children.push(child); }
  };
  const surface = {
    id: "preview",
    hidden: false,
    clientHeight: 300,
    offsetTop: 40,
    offsetHeight: 300,
    scrollHeight: 900,
    scrollTop: 120,
    scrollLeft: 64,
    parentElement: host
  };
  const window = {};
  const document = {
    createElement() {
      const node = {
        children: [],
        dataset: {},
        style: {},
        classList: { add(name) { node.className = `${node.className || ""} ${name}`.trim(); } },
        setAttribute() {},
        append(child) { this.children.push(child); },
        addEventListener(type, listener, options) {
          this[type] = listener;
          this[`${type}Options`] = options;
        },
        querySelectorAll(selector) {
          return selector === "button" ? this.children.filter((child) => "click" in child) : [];
        },
        remove() {}
      };
      return node;
    }
  };
  const script = readFileSync(path.join(__dirname, "../renderer/terminal-scroll-jump.js"), "utf8");
  vm.runInNewContext(script, {
    window,
    document,
    paneIcon: { scrollTop: "", scrollBottom: "" },
    getComputedStyle: () => ({ lineHeight: "18px" }),
    ResizeObserver: class { observe() {} },
    MutationObserver: class { observe() {} },
    requestAnimationFrame: (fn) => { fn(); return 1; }
  });
  const jump = window.wincmuxViewerScrollJump(surface, true);
  assert.match(jump.controls.className, /viewer-preview-scroll-jump/);
  assert.equal(jump.controls.hidden, false);
  jump.controls.children[1].click({ stopPropagation() {} });
  assert.equal(surface.scrollTop, 900);
  assert.equal(surface.scrollLeft, 64, "bottom jump must not reset horizontal offset");
  jump.controls.children[0].click({ stopPropagation() {} });
  assert.equal(surface.scrollTop, 0);
  assert.equal(surface.scrollLeft, 64, "top jump must not reset horizontal offset");
  assert.equal(jump.controls.wheelOptions.passive, false);
  const event = {
    deltaY: 40,
    deltaX: 12,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; }
  };
  jump.controls.wheel(event);
  assert.equal(surface.scrollTop, 40);
  assert.equal(surface.scrollLeft, 76);
  assert.equal(event.prevented && event.stopped, true);
  jump.controls.wheel({ ...event, deltaMode: 1, deltaY: 2, deltaX: 0 });
  assert.equal(surface.scrollTop, 76);
});
