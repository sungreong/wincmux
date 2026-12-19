const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

class FakeElement {
  constructor(tag, doc, attrs = {}) {
    this.tag = tag;
    this.doc = doc;
    this.attrs = { ...attrs };
    this.children = [];
    this.listeners = {};
    this.disabled = false;
    this.hidden = false;
    this.value = '';
    this.textContent = '';
    this.options = [];
    this.selectedOptions = [];
    this.selectedIndex = 0;
    this.open = false;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node && typeof node === 'object') node.parentElement = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
    if (this.tag === 'select') {
      this.options = nodes;
      this.selectedOptions = nodes.length ? [nodes[0]] : [];
    }
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  removeAttribute(name) { delete this.attrs[name]; }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); }
  addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
  focus() { this.doc.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  scrollIntoView() {}
  closest(selector) {
    if (selector === '[hidden]') {
      let cur = this;
      while (cur) { if (cur.hidden) return cur; cur = cur.parentElement; }
    }
    return null;
  }
  querySelector(selector) {
    if (selector === '[data-picker-pages]:not([hidden]) button:not(:disabled)') {
      const pages = this.querySelector('[data-picker-pages]');
      if (!pages || pages.hidden) return null;
      return pages.children.find(c => c.tag === 'button' && !c.disabled) ?? null;
    }
    const attrMatch = selector.match(/^\[([a-z0-9-]+)\]$/i);
    if (attrMatch) return walk(this).find(n => n.hasAttribute?.(attrMatch[1])) ?? null;
    if (selector.startsWith('#')) return walk(this).find(n => n.id === selector.slice(1)) ?? null;
    return walk(this).find(n => n.tag === selector) ?? null;
  }
  querySelectorAll(selector) {
    return walk(this).filter(n => n.tag === selector);
  }
  set innerHTML(_) {
    const mk = (tag, attrs = {}) => {
      const el = new FakeElement(tag, this.doc, attrs);
      if (attrs.id) el.id = attrs.id;
      return el;
    };
    const header = mk('header');
    header.append(mk('h2', { id: 'workspaceSkillPickerTitle' }), mk('button', { 'data-picker-close': '' }));
    const form = mk('form');
    const targetWrap = mk('div');
    const targetLabel = mk('span', { 'data-target-label': '' });
    const targetSelect = mk('select', { 'data-library-target': '' });
    const reloadBtn = mk('button', { 'data-load-installed': '' });
    const agentWrap = mk('label', { 'data-picker-agent': '' });
    const providerSelect = mk('select', { 'data-picker-provider': '' });
    agentWrap.append(providerSelect);
    targetWrap.append(targetLabel, targetSelect, reloadBtn, agentWrap);

    const feedback = mk('p', { 'data-picker-feedback': '' });
    const fieldset = mk('fieldset');
    const search = mk('input', { 'data-picker-search': '' });
    const hint = mk('small', { 'data-picker-hint': '' });
    const tools = mk('div');
    const selectPage = mk('button', { 'data-picker-page-select': '' });
    const clear = mk('button', { 'data-picker-clear': '' });
    tools.append(selectPage, clear);
    const items = mk('div', { 'data-picker-items': '' });
    const pages = mk('div', { 'data-picker-pages': '' });
    const prev = mk('button', { 'data-picker-previous': '' });
    const total = mk('output', { 'data-picker-total': '' });
    const next = mk('button', { 'data-picker-next': '' });
    pages.append(prev, total, next);
    const conflicts = mk('div', { 'data-picker-conflicts': '' });
    fieldset.append(search, hint, tools, items, pages, conflicts);
    form.append(targetWrap, feedback, fieldset);

    const footer = mk('footer');
    const otherSources = mk('div', { 'data-other-sources': '' });
    const count = mk('output', { 'data-picker-count': '' });
    const save = mk('button', { 'data-picker-save': '' });
    footer.append(otherSources, count, save);
    this.append(header, form, footer);
  }
}

const walk = (node, out = []) => {
  out.push(node);
  for (const child of node.children ?? []) {
    if (child && typeof child === 'object') walk(child, out);
  }
  return out;
};

function setupPicker(itemCount) {
  const body = new FakeElement('body', null);
  const document = {
    body,
    activeElement: body,
    createElement: tag => new FakeElement(tag, document)
  };
  body.doc = document;
  const dialog = new FakeElement('dialog', document);
  const items = Array.from({ length: itemCount }, (_, i) => ({
    provider: 'claude',
    agent: 'Claude',
    summary: `summary ${i}`,
    skill: { name: `skill-${String(i + 1).padStart(2, '0')}`, release: { revision: '1' } }
  }));
  const window = {
    wincmuxI18n: { t: s => s, language: 'en' },
    wincmuxSkillTargets: {
      fill(select) { select.options = [{ value: 'claude', textContent: 'Claude' }]; },
      list() { return [{ id: 'claude', label: 'Claude' }]; },
      label: id => id
    }
  };
  const context = {
    window,
    document,
    paneIcon: { edit: '', folder: '', restart: '' },
    workspaceSkillNumber: i => String(i + 1),
    Option: function Option(text, value) { return { textContent: text, value }; }
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../renderer/workspace-skill-picker.js'), 'utf8'), context);
  const picker = window.wincmuxSkillPicker(dialog, {
    center: async () => ({ items }),
    work: fn => fn(),
    status: () => {},
    library: async () => {},
    showChanges: () => {},
    rowIcon: btn => btn,
    applied: async () => {}
  });
  picker.setTargets([{ id: 'w1', name: 'Workspace', path: 'C:/repo' }]);
  const modal = dialog.children[0];
  return { picker, modal, document };
}

test('skill picker moves focus logically when Select this page, Clear selection, or last-page Next disables active button', async () => {
  const { picker, modal, document } = setupPicker(12);
  picker.show('w1');
  await new Promise(resolve => setImmediate(resolve));

  const pageSelect = modal.querySelector('[data-picker-page-select]');
  const clear = modal.querySelector('[data-picker-clear]');
  const next = modal.querySelector('[data-picker-next]');
  const prev = modal.querySelector('[data-picker-previous]');

  // Select this page disables itself -> moves focus to Clear selection
  pageSelect.focus();
  pageSelect.onclick();
  assert.equal(pageSelect.disabled, true);
  assert.equal(document.activeElement, clear);

  // Clear selection disables itself -> moves focus to Select this page
  clear.onclick();
  assert.equal(clear.disabled, true);
  assert.equal(document.activeElement, pageSelect);

  // Navigating to last page disables Next -> moves focus to Previous
  next.focus();
  next.onclick();
  assert.equal(next.disabled, true);
  assert.equal(prev.disabled, false);
  assert.equal(document.activeElement, prev);
});
