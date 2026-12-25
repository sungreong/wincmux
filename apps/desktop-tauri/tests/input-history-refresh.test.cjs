"use strict";

// Loads the real input history renderer into a small DOM stand-in, using only in-memory mock data.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const renderer = name => readFileSync(path.join(__dirname, "../renderer", name), "utf8");

function createDom() {
  const kebab = name => name.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.nodes = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.hidden = false;
      this.disabled = false;
      this.title = "";
      this.style = {};
      this.listeners = {};
      this.dataset = new Proxy({}, {
        get: (_, key) => this.getAttribute("data-" + kebab(String(key))) ?? undefined,
        set: (_, key, value) => { this.setAttribute("data-" + kebab(String(key)), value); return true; }
      });
    }
    get className() { return this.getAttribute("class") || ""; }
    set className(value) { this.setAttribute("class", value); }
    get id() { return this.getAttribute("id") || ""; }
    set id(value) { this.setAttribute("id", value); }
    get children() { return this.nodes.filter(node => node instanceof Element); }
    get childElementCount() { return this.children.length; }
    get lastElementChild() { return this.children.at(-1) || null; }
    get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
    get nextElementSibling() {
      const siblings = this.parentNode?.children || [];
      return siblings[siblings.indexOf(this) + 1] || null;
    }
    get isConnected() {
      let node = this;
      while (node.parentNode) node = node.parentNode;
      return node === document.body;
    }
    get textContent() {
      return this.nodes.map(node => typeof node === "string" ? node : node.textContent).join("");
    }
    set textContent(value) { this.replaceChildren(String(value)); }
    get innerHTML() { return this.html || ""; }
    set innerHTML(value) { this.nodes = []; this.html = value; }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    hasAttribute(name) { return this.attributes.has(name); }
    removeAttribute(name) { this.attributes.delete(name); }
    adopt(node) {
      if (node instanceof Element && node.tagName === "#FRAGMENT") return node.nodes.splice(0).map(child => this.adopt(child));
      if (node instanceof Element) {
        node.remove();
        node.parentNode = this;
      }
      return [node];
    }
    insertAt(index, nodes) {
      const adopted = nodes.flatMap(node => this.adopt(typeof node === "number" ? String(node) : node));
      this.nodes.splice(index < 0 ? this.nodes.length : index, 0, ...adopted);
    }
    append(...nodes) { this.insertAt(-1, nodes); }
    insertBefore(node, reference) {
      this.insertAt(reference ? this.nodes.indexOf(reference) : -1, [node]);
      return node;
    }
    after(...nodes) {
      const parent = this.parentNode;
      parent.insertAt(parent.nodes.indexOf(this) + 1, nodes);
    }
    replaceChildren(...nodes) {
      for (const node of this.nodes) if (node instanceof Element) node.parentNode = null;
      this.nodes = [];
      this.html = "";
      this.append(...nodes);
    }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.nodes.splice(this.parentNode.nodes.indexOf(this), 1);
      this.parentNode = null;
    }
    contains(node) {
      for (let current = node; current; current = current.parentNode) if (current === this) return true;
      return false;
    }
    matchesCompound(selector) {
      const parts = selector.match(/[#.]?[\w-]+|\[[^\]]+\]/g) || [];
      return parts.every(part => {
        if (part[0] === ".") return this.className.split(/\s+/).includes(part.slice(1));
        if (part[0] === "#") return this.id === part.slice(1);
        if (part[0] === "[") {
          const [, name, value] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
          return value === undefined ? this.hasAttribute(name) : this.getAttribute(name) === value;
        }
        return this.tagName === part.toUpperCase();
      });
    }
    matches(selector) {
      return selector.split(",").some(option => {
        const chain = option.trim().split(/\s+/);
        if (!this.matchesCompound(chain.pop())) return false;
        let ancestor = this.parentElement;
        while (chain.length && ancestor) {
          if (ancestor.matchesCompound(chain.at(-1))) chain.pop();
          ancestor = ancestor.parentElement;
        }
        return chain.length === 0;
      });
    }
    closest(selector) {
      for (let node = this; node instanceof Element; node = node.parentElement) if (node.matches(selector)) return node;
      return null;
    }
    querySelectorAll(selector) {
      const found = [];
      const visit = node => node.children.forEach(child => { if (child.matches(selector)) found.push(child); visit(child); });
      visit(this);
      return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    dispatch(type) { for (const listener of this.listeners[type] || []) listener({ type, target: this }); }
    click() {
      if (this.disabled) return undefined;
      return this.onclick?.({ preventDefault() {}, stopPropagation() {}, target: this });
    }
    getClientRects() { return this.isConnected && !this.hidden ? [{}] : []; }
    get open() { return Boolean(this.isOpen); }
    set open(value) {
      if (Boolean(value) === this.open) return;
      this.isOpen = Boolean(value);
      if (this.tagName === "DETAILS") queueMicrotask(() => this.ontoggle?.());
    }
    showModal() { this.open = true; }
    close() {
      if (!this.open) return;
      this.open = false;
      this.dispatch("close");
    }
    get options() { return this.children.filter(child => child.tagName === "OPTION"); }
    add(option) { this.append(option); }
    get value() { return this.currentValue ?? (this.tagName === "SELECT" ? this.options[0]?.value ?? "" : ""); }
    set value(value) { this.currentValue = String(value); }
  }
  class Option extends Element {
    constructor(text = "", value = text) {
      super("option");
      this.text = text;
      this.value = value;
    }
  }
  const document = {
    body: new Element("body"),
    createElement: tag => new Element(tag),
    createDocumentFragment: () => new Element("#fragment"),
    addEventListener() {},
    hasFocus: () => false
  };
  document.activeElement = document.body;
  return { document, Option };
}

const tick = async (count = 8) => {
  for (let index = 0; index < count; index++) await new Promise(resolve => setTimeout(resolve, 0));
};
const at = Date.UTC(2026, 11, 25, 12, 30, 5);
const row = { session_id: "pty-1", conversation_id: "conv-1", provider: "claude", title: "테스트 대화", count: 12, revision: 1 };
const task = (state, updated_at = at, result_excerpt = null) => ({ state, updated_at, result_excerpt });

async function mount(language = "ko") {
  const { document, Option } = createDom();
  const storage = new Map();
  const listeners = {};
  const calls = [];
  const gates = [];
  const db = {
    revision: 1,
    tasks: new Map([[12, task("accepted")], [11, task("ended")], [10, null], [2, task("running")], [1, null]])
  };
  const items = ids => ids.map(id => ({ id, prompt: "질문 " + id, sent_at: at - id, truncated: false, task: db.tasks.get(id) }));
  const context = {
    document, Option, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, Intl, Date, JSON,
    console, innerWidth: 800, innerHeight: 600,
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
    requestAnimationFrame: callback => setTimeout(callback, 0),
    addEventListener: (type, listener) => { listeners[type] = listener; },
    paneIconMarkup: name => `<svg data-icon="${name}"></svg>`
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(renderer("i18n.catalog.js"), context);
  const catalog = context.wincmuxTranslations;
  context.wincmuxI18n = { language, t: key => language === "ko" && Object.hasOwn(catalog, key) ? catalog[key] : key };
  context.wincmuxActivity = { providerName: id => id === "claude" ? "Claude Code" : "" };
  context.wincmuxProviders = [];
  context.wincmuxToast = { show: () => () => {} };
  vm.runInContext(renderer("notification-timeline.js"), context);
  vm.runInContext(renderer("input-history.js"), context);

  const picker = document.createElement("div");
  picker.append(document.createElement("button"));
  const panel = document.createElement("div");
  document.body.append(picker, panel);
  const request = async (method, params) => {
    calls.push({ method, params: { ...params } });
    // Snapshot the response when the request arrives, as the backend would.
    let result = {};
    if (method === "input_history.groups") {
      result = params.count_only ? { total: 0 } : { snapshot: 7, items: [{ ...row, revision: db.revision }] };
    } else if (method === "input_history.entries") {
      result = params.before === "page-2"
        ? { items: items([2, 1]), next: null, snapshot: 7 }
        : { items: items([12, 11, 10]), next: "page-2", snapshot: 7 };
    }
    const gate = gates.shift();
    if (gate) await gate;
    return result;
  };
  const history = context.wincmuxInputHistory({
    picker, panel, request,
    context: () => ({ workspace: "ws", session: "pty-1", conversation_id: "conv-1", provider: "claude" }),
    terminals: () => [{ session_id: "pty-1", conversation_id: "conv-1", provider: "claude", pane_name: "Claude" }],
    jump: async () => null
  });
  history.show(true);
  await tick();
  const view = panel.nextElementSibling;
  const go = id => view.querySelector(`[data-input-id="${id}"]`);
  const badge = id => go(id)?.querySelector(".input-history-task") ?? null;
  const card = () => view.querySelector(".input-history-card");
  const entryCalls = () => calls.filter(call => call.method === "input_history.entries");
  const changed = async () => {
    await listeners["wincmux:input-history-changed"]({ type: "wincmux:input-history-changed" });
    await tick();
  };
  const poll = async () => {
    await listeners["wincmux:input-history-changed"]();
    await tick();
  };
  const hold = () => {
    let release;
    gates.push(new Promise(resolve => { release = resolve; }));
    return () => release();
  };
  return { history, view, db, calls, go, badge, card, entryCalls, changed, poll, hold, catalog };
}

test("a change event moves an open row from accepted to ended in place", async () => {
  const { view, db, go, badge, card, entryCalls, changed, catalog } = await mount();
  assert.equal(card().open, true);
  assert.equal(badge(12).textContent, "요청 접수");
  const button = go(12);
  const article = button.parentElement;
  const content = article.querySelector(".input-history-content");
  content.open = true;
  const list = view.querySelector(".input-history-entries");
  list.scrollTop = 140;
  const before = entryCalls().length;

  db.tasks.set(12, task("ended", at + 1000, "결과 요약"));
  db.tasks.set(10, task("accepted", at + 1000));
  await changed();

  assert.equal(entryCalls().length, before + 1);
  const { workspace_id, session_id, conversation_id, before: cursor, snapshot, limit } = entryCalls().at(-1).params;
  assert.deepEqual({ workspace_id, session_id, conversation_id, cursor, snapshot, limit },
    { workspace_id: "ws", session_id: "pty-1", conversation_id: "conv-1", cursor: undefined, snapshot: 7, limit: 10 });
  assert.equal(go(12), button, "the focused jump button is kept");
  assert.equal(button.parentElement, article);
  assert.equal(content.open, true, "expanded text stays open");
  assert.equal(card().open, true);
  assert.equal(view.querySelector(".input-history-entries"), list);
  assert.equal(list.scrollTop, 140);
  assert.equal(badge(12).textContent, "응답 종료");
  assert.equal(badge(12).dataset.taskState, "ended");
  assert.equal(article.querySelectorAll(".input-history-task-detail").length, 1);
  assert.equal(article.querySelector("pre.input-history-result").textContent, "결과 요약");
  assert.equal(button.getAttribute("aria-label"), catalog["Go to sent input"] + " · 질문 12 · 응답 종료");
  assert.deepEqual(button.querySelector(".input-history-when").children.map(child => child.tagName), ["TIME", "SPAN"]);

  // A row that had no task gains the same markup an initial render would produce.
  assert.equal(badge(10).textContent, "요청 접수");
  assert.deepEqual(go(10).children.map(child => child.className), ["input-history-excerpt", "input-history-when"]);
  db.tasks.set(10, null);
  await changed();
  assert.deepEqual(go(10).children.map(child => child.tagName), ["SPAN", "TIME"]);
  assert.equal(go(10).parentElement.querySelector(".input-history-task-detail"), null);
});

test("English labels come from the same catalog keys", async () => {
  const { db, badge, changed } = await mount("en");
  db.tasks.set(12, task("ended", at + 1));
  await changed();
  assert.equal(badge(12).textContent, "Response ended");
});

test("a newer change wins over a slower earlier response", async () => {
  const { db, badge, changed, hold } = await mount();
  db.tasks.set(12, task("running", at + 1));
  const releaseSlow = hold();
  const slow = changed();
  db.tasks.set(12, task("ended", at + 2));
  await changed();
  assert.equal(badge(12).textContent, "응답 종료");
  releaseSlow();
  await slow;
  await tick();
  assert.equal(badge(12).textContent, "응답 종료");
});

test("the current page is refreshed and new inputs keep the existing notice", async () => {
  const { view, db, badge, entryCalls, changed } = await mount();
  view.querySelector(".input-history-card .input-history-pages").children.at(-1).click();
  await tick();
  assert.equal(badge(2).textContent, "진행 중");
  db.tasks.set(2, task("ended", at + 1));
  db.revision = 2;
  await changed();
  assert.equal(entryCalls().at(-1).params.before, "page-2");
  assert.equal(badge(2).textContent, "응답 종료");
  assert.equal(view.querySelector(".input-history-card .input-history-pages span").textContent, "2페이지");
  assert.equal(view.querySelector(".input-history-tools [data-new]").dataset.new, "true");
});

test("a page change discards an in-flight refresh and re-checks after loading", async () => {
  const { view, db, badge, entryCalls, changed, hold } = await mount();
  const releaseRefresh = hold();
  const refresh = changed();
  const pageLoad = hold();
  view.querySelector(".input-history-card .input-history-pages").children.at(-1).click();
  await tick();
  db.tasks.set(2, task("ended", at + 1));
  await changed();
  assert.equal(badge(2), null, "page 2 is still loading");
  releaseRefresh();
  await refresh;
  pageLoad();
  await tick();
  assert.equal(entryCalls().at(-1).params.before, "page-2");
  assert.equal(badge(2).textContent, "응답 종료");
  assert.equal(badge(12), null);
});

test("hidden panels and collapsed cards send no task requests", async () => {
  const { history, card, entryCalls, changed } = await mount();
  card().open = false;
  await tick();
  let before = entryCalls().length;
  await changed();
  assert.equal(entryCalls().length, before);
  card().open = true;
  await tick();
  history.show(false);
  before = entryCalls().length;
  await changed();
  assert.equal(entryCalls().length, before);
});

test("the remote poll refreshes only while a visible response is still in progress", async () => {
  const { db, badge, entryCalls, poll } = await mount();
  let before = entryCalls().length;
  db.tasks.set(12, task("ended", at + 1));
  await poll();
  assert.equal(entryCalls().length, before + 1);
  assert.equal(badge(12).textContent, "응답 종료");
  before = entryCalls().length;
  await poll();
  assert.equal(entryCalls().length, before);
});
