"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {extract, compare, check} = require("./screen-inventory.cjs");

test("track nested menus, generated dialogs, native windows and installer prompts", () => {
  const examples = [
    ["a.html", '<details id="menu"><div role="dialog"></div></details>', ["page","markup","markup"]],
    ["a.js", 'el("dialog"); d.showModal(); b.setAttribute("aria-haspopup","menu")', ["open","create","popover"]],
    ["a.rs", 'WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html?desk=1")); MessageBoxW(', ["window","window","route","native"]],
    ["a.nsh", 'MessageBox MB_OK "Busy"', ["native"]]
  ];
  for (const [file,source,kinds] of examples) {
    assert.deepEqual(extract(file,source).map(i=>i.kind),kinds);
  }
});

test("detect repeated or removed entry points and ignore line shifts", () => {
  const items=extract("a.js","d.showModal()");
  const {counts}=compare(items,{});
  assert.deepEqual(compare(extract("a.js","\n\nd.showModal()"),counts).changes,[]);
  assert.equal(compare([...items,...items],counts).changes[0].after,2);
  assert.equal(compare([],counts).changes[0].after,0);
});

test("review UI inventory changes against docs/ui-screen-checklist.ko.md", () => {
  assert.deepEqual(check().changes,[]);
});
