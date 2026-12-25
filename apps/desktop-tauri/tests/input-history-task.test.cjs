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
    get firstElementChild() { return this.children[0] || null; }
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
      const index = reference ? this.nodes.indexOf(reference) : -1;
      this.insertAt(index, [node]);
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
    removeEventListener(type, listener) {
      this.listeners[type] = (this.listeners[type] || []).filter(item => item !== listener);
    }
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
    insertRow() { return this.appendNew("tr"); }
    insertCell() { return this.appendNew("td"); }
    createTHead() { return this.appendNew("thead"); }
    createTBody() { return this.appendNew("tbody"); }
    appendNew(tag) {
      const child = new Element(tag);
      this.append(child);
      return child;
    }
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
const event = key => ({ key, defaults: 0, preventDefault() { this.defaults++; }, stopPropagation() {} });

const updatedAt = Date.UTC(2026, 11, 25, 12, 30, 5);
const entries = [
  { id: 10, prompt: "기록만 있는 질문" },
  { id: 9, prompt: "null task", task: null },
  { id: 8, prompt: "응답이 끝난 질문", task: { state: "ended", updated_at: updatedAt, result_excerpt: "첫 줄 결과\n둘째 줄" } },
  { id: 7, prompt: "진행 중 질문", task: { state: "running", updated_at: updatedAt, result_excerpt: null } },
  { id: 6, prompt: "알 수 없는 상태", task: { state: "done", updated_at: updatedAt, result_excerpt: "숨겨야 함" } },
  { id: 5, prompt: "시각 없음", task: { state: "ended", result_excerpt: "숨겨야 함" } },
  { id: 4, prompt: "연결 끊김", task: { state: "unknown", updated_at: updatedAt, result_excerpt: "" } },
  { id: 3, prompt: "오류 질문", task: { state: "error", updated_at: updatedAt, result_excerpt: "Error: failed" } },
  { id: 2, prompt: "승인 대기", task: { state: "blocked", updated_at: updatedAt, result_excerpt: null } },
  { id: 1, prompt: "접수된 질문", task: { state: "accepted", updated_at: updatedAt, result_excerpt: null } }
].map(item => ({ sent_at: updatedAt - 60000, truncated: false, ...item }));
const row = { session_id: "pty-1", conversation_id: "conv-1", provider: "claude", title: "테스트 대화", count: 10, revision: 1 };

async function mount(language = "ko") {
  const { document, Option } = createDom();
  const catalog = {};
  const storage = new Map();
  const calls = [];
  const jumps = [];
  const toasts = [];
  const context = {
    document, Option, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, Intl, Date, JSON,
    console, innerWidth: 800, innerHeight: 600,
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
    requestAnimationFrame: callback => setTimeout(callback, 0),
    addEventListener() {},
    paneIconMarkup: name => `<svg data-icon="${name}"></svg>`
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(renderer("i18n.catalog.js"), context);
  Object.assign(catalog, context.wincmuxTranslations);
  context.wincmuxI18n = { language, t: key => language === "ko" && Object.hasOwn(catalog, key) ? catalog[key] : key };
  context.wincmuxActivity = { providerName: id => id === "claude" ? "Claude Code" : "" };
  context.wincmuxProviders = [];
  context.wincmuxToast = { show: (message, severity) => { toasts.push({ message, severity }); return () => {}; } };
  vm.runInContext(renderer("notification-timeline.js"), context);
  vm.runInContext(renderer("input-history.js"), context);

  const picker = document.createElement("div");
  picker.append(document.createElement("button"));
  const panel = document.createElement("div");
  document.body.append(picker, panel);
  const request = async (method, params) => {
    calls.push({ method, params });
    if (method === "input_history.groups") {
      if (params.count_only) return { total: 1 };
      if (params.sessions_only) return { items: [row] };
      if (params.activity === "ended") {
        return { snapshot: 2, total: 1, items: [{ ...row, id: 8, sent_at: updatedAt, preview: "응답이 끝난 질문" }] };
      }
      return { snapshot: 1, items: [row] };
    }
    if (method === "input_history.entries") {
      return { items: params.entry_id ? entries.filter(item => item.id === params.entry_id) : entries };
    }
    if (method === "input_history.hide") return { count: 1, batch_id: "batch" };
    return {};
  };
  const history = context.wincmuxInputHistory({
    picker, panel, request,
    context: () => ({ workspace: "ws", session: "pty-1", conversation_id: "conv-1", provider: "claude" }),
    terminals: () => [{ session_id: "pty-1", conversation_id: "conv-1", provider: "claude", pane_name: "Claude" }],
    jump: async (workspace, target) => { jumps.push({ workspace, target }); return null; }
  });
  history.show(true);
  await tick();
  const view = panel.nextElementSibling;
  const article = id => view.querySelector(`[data-input-id="${id}"]`).parentElement;
  return { context, document, view, article, calls, jumps, toasts, catalog };
}

test("task validation accepts only the documented states with a timestamp", () => {
  const context = { window: {} };
  context.window = context;
  vm.runInNewContext(renderer("input-history.js"), context);
  const parse = context.wincmuxInputHistoryTask;
  for (const state of ["accepted", "running", "blocked", "ended", "error", "unknown"]) {
    assert.equal(parse({ state, updated_at: 1, result_excerpt: null }).state, state);
  }
  for (const task of [undefined, null, "ended", {}, { state: "ended" }, { state: "done", updated_at: 1 },
    { state: "ended", updated_at: 0 }, { state: "ended", updated_at: "1" }, { state: "toString", updated_at: 1 }]) {
    assert.equal(parse(task), null, JSON.stringify(task));
  }
  assert.equal(parse({ state: "ended", updated_at: 1, result_excerpt: "  " }).result_excerpt, null);
  assert.equal(parse({ state: "ended", updated_at: 1, result_excerpt: 3 }).result_excerpt, null);
});

test("rows without a task keep the original markup and label", async () => {
  const { article, view, catalog } = await mount();
  assert.equal(view.querySelectorAll(".input-history-entry").length, entries.length);
  for (const id of [10, 9, 6, 5]) {
    const item = entries.find(entry => entry.id === id);
    const node = article(id);
    const go = node.querySelector(".input-history-jump");
    assert.deepEqual(go.children.map(child => child.tagName), ["SPAN", "TIME"], String(id));
    assert.equal(go.getAttribute("aria-label"), catalog["Go to sent input"] + " · " + item.prompt);
    assert.equal(node.querySelector(".input-history-task"), null);
    assert.equal(node.querySelector(".input-history-task-detail"), null);
    assert.equal(node.textContent.includes("숨겨야 함"), false);
  }
});

test("linked rows show a translated badge, the check time and only their own excerpt", async () => {
  const { article } = await mount();
  const expected = { 8: "응답 종료", 7: "진행 중", 4: "상태 미확인", 3: "오류", 2: "승인 필요", 1: "요청 접수" };
  for (const [id, label] of Object.entries(expected)) {
    const node = article(id);
    const badge = node.querySelector(".input-history-jump .input-history-when .input-history-task");
    assert.equal(badge.textContent, label, id);
    assert.ok(node.querySelector(".input-history-jump").getAttribute("aria-label").endsWith(" · " + label));
    const detail = node.querySelector(".input-history-content .input-history-task-detail");
    assert.ok(detail.textContent.startsWith("응답 상태 · " + label + "마지막 확인 · "), detail.textContent);
    assert.equal(detail.querySelector("time").dateTime, new Date(updatedAt).toISOString());
  }
  const ended = article(8);
  assert.equal(ended.querySelector(".input-history-task").dataset.taskState, "ended");
  assert.match(ended.querySelector(".input-history-task").title, /성공 여부는 확인하지 않았습니다/);
  assert.ok(ended.querySelector(".input-history-task-detail").textContent.includes("성공 여부는 확인하지 않았습니다"));
  const excerpt = ended.querySelector("pre.input-history-result");
  assert.equal(excerpt.textContent, "첫 줄 결과\n둘째 줄");
  assert.equal(excerpt.hasAttribute("data-i18n-ignore"), true);
  assert.equal(article(3).querySelector("pre.input-history-result").textContent, "Error: failed");
  for (const id of [7, 4, 2, 1]) assert.equal(article(id).querySelector("pre.input-history-result"), null, String(id));
  assert.equal(article(7).textContent.includes("성공 여부"), false);
  assert.equal(article(8).textContent.includes("완료"), false);
});

test("English labels come from the same catalog keys", async () => {
  const { article, catalog } = await mount("en");
  assert.equal(article(8).querySelector(".input-history-task").textContent, "Response ended");
  assert.equal(article(4).querySelector(".input-history-task").textContent, "Status unknown");
  for (const key of ["Request accepted", "In progress", "Needs approval", "Response ended", "Response error",
    "Status unknown", "Response status", "Last checked", "Response excerpt",
    "The response ended. This does not confirm the task succeeded."]) {
    assert.ok(Object.hasOwn(catalog, key), key);
  }
});

test("keyboard jump fires on key release and hiding a linked row uses the existing entry", async () => {
  const { article, calls, jumps, toasts } = await mount();
  const go = article(8).querySelector(".input-history-jump");
  const down = event("Enter");
  go.onkeydown(down);
  assert.equal(down.defaults, 1);
  assert.equal(jumps.length, 0);
  go.onkeyup(event("Enter"));
  await tick();
  assert.deepEqual(jumps.map(jump => [jump.workspace, jump.target.session_id]), [["ws", "pty-1"]]);
  assert.equal(go.getAttribute("aria-current"), "true");
  assert.equal(toasts.at(-1).severity, "error");
  await article(8).querySelector(".history-hide").click();
  await tick();
  const hide = calls.find(call => call.method === "input_history.hide");
  assert.deepEqual({ ...hide.params }, { workspace_id: "ws", entry_id: 8 });
});

test("the ended-conversation detail shows the same task summary", async () => {
  const { document, view } = await mount();
  view.querySelector(".input-history-archive-trigger").click();
  await tick();
  const dialog = document.body.querySelector("dialog.input-history-archive-dialog");
  assert.equal(dialog.open, true);
  const toggle = dialog.querySelector(".input-history-archive-question");
  await toggle.click();
  await tick();
  const detail = dialog.querySelector("#input-history-question-8");
  assert.equal(detail.hidden, false);
  assert.equal(detail.querySelector("pre").textContent, "응답이 끝난 질문");
  assert.equal(detail.querySelector(".input-history-task").textContent, "응답 종료");
  assert.equal(detail.querySelector("pre.input-history-result").textContent, "첫 줄 결과\n둘째 줄");
  await toggle.click();
  await toggle.click();
  await tick();
  assert.equal(detail.querySelectorAll(".input-history-task-detail").length, 1);
});
