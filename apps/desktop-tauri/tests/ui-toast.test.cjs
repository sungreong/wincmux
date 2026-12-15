const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

class Element {
  constructor(tag, root = false) {
    this.localName = tag;
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attributes = {};
    this.hidden = false;
    this.textContent = '';
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.root = root;
  }
  get isConnected() {
    let n = this;
    while (n.parentElement) n = n.parentElement;
    return n.root;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(c => c !== node);
      node.parentElement = this;
      this.children.push(node);
    }
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(c => c !== this);
    this.parentElement = null;
  }
  contains(node) {
    for (let n = node; n; n = n.parentElement) if (n === this) return true;
    return false;
  }
  addEventListener(type, fn) { (this.listeners ??= {})[type] = fn; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  matches() { return false; }
}

function load() {
  const timers = new Map();
  let nextId = 1;
  const body = new Element('body', true);
  const document = { body, activeElement: null, createElement: tag => new Element(tag) };
  const window = { wincmuxI18n: { t: value => value } };
  const context = {
    window, document, Date,
    setTimeout: (fn) => { const id = nextId++; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id)
  };
  const source = fs.readFileSync(path.join(__dirname, '../renderer/ui-toast.js'), 'utf8');
  vm.runInNewContext(source, context);
  const toast = window.wincmuxToast;
  const dialog = () => { const d = new Element('dialog'); d.open = true; body.append(d); return d; };
  const shown = () => {
    const el = findToast(body);
    return el && !el.hidden ? { text: el.children[0].textContent, host: el.parentElement } : null;
  };
  // Runs the pending auto-dismiss timer, as if the toast's display time had passed.
  const expire = () => { const [id, fn] = [...timers].at(-1) ?? []; if (id) { timers.delete(id); fn(); } };
  return { toast, body, dialog, shown, expire };
}

function findToast(root) {
  for (const child of root.children) {
    if (child.className === 'ui-toast') return child;
    const found = findToast(child);
    if (found) return found;
  }
  return null;
}

test('a notice for a closed dialog never appears in the main window', () => {
  const { toast, dialog, shown } = load();
  const d = dialog();
  d.open = false;
  toast.show('dialog only', 'error', d);
  assert.equal(shown(), null);
});

test('closing a dialog keeps a notice queued for another open host', () => {
  const { toast, body, dialog, shown } = load();
  const d = dialog();
  toast.show('dialog error', 'error', d);
  toast.show('main warning', 'warning');
  assert.equal(shown().text, 'Error · dialog error');
  d.open = false;
  toast.clear(d);
  assert.deepEqual(shown(), { text: 'Warning · main warning', host: body });
});

test('clearing a dialog drops the notice queued for that dialog', () => {
  const { toast, dialog, shown } = load();
  const d = dialog();
  toast.show('dialog error', 'error', d);
  toast.show('dialog info', 'info', d);
  toast.clear(d);
  assert.equal(shown(), null);
});

test('a dialog closed without clear hands over to the queued main-window notice', () => {
  const { toast, body, dialog, shown } = load();
  const d = dialog();
  toast.show('dialog error', 'error', d);
  toast.show('main warning', 'warning');
  d.open = false;
  toast.show('next info', 'info');
  // The queued warning outranks the new info, so it shows first and the info waits.
  assert.deepEqual(shown(), { text: 'Warning · main warning', host: body });
});

test('a notice queued for a dialog that closed meanwhile is not moved to the main window', () => {
  const { toast, body, dialog, shown, expire } = load();
  const d = dialog();
  toast.show('main error', 'error');
  toast.show('dialog warning', 'warning', d);
  d.open = false;
  expire();
  assert.equal(shown(), null);
  toast.show('later', 'info');
  assert.deepEqual(shown(), { text: 'later', host: body });
});

test('the user closing a notice still drops the queue', () => {
  const { toast, body, shown } = load();
  toast.show('main error', 'error');
  toast.show('main info', 'info');
  findToast(body).children[1].listeners.click();
  assert.equal(shown(), null);
});
