"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { setImmediate: settle } = require("node:timers/promises");

const read = file => fs.readFileSync(path.join(__dirname, "../renderer", file), "utf8");
const plain = value => JSON.parse(JSON.stringify(value));
const names = ["summary", "review", "handoff", "impact", "verify", "codegraph"];
const builtin = names.map(name => ({ name:"wincmux-" + name, title:"제목 " + name, titleEn:"Title " + name,
  prompt:"# 제목\n\n지침 " + name, promptEn:"# Title\n\nPrompt " + name }));

class Element {
  constructor(tag) {
    Object.assign(this, { tag, children:[], listeners:{}, dataset:{}, value:"", textContent:"", hidden:false, className:"" });
    this.classList = { add() {}, toggle() {} };
  }
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, run) { (this.listeners[name] ??= []).push(run); }
  dispatchEvent(event) { for (const run of this.listeners[event.type] ?? []) run(event); }
  click() { if (!this.disabled) this.dispatchEvent({ type:"click" }); }
  walk() { return this.children.flatMap(child => child instanceof Element ? [child, ...child.walk()] : []); }
  querySelector(selector) { return this.walk().find(child => child.tag === selector); }
  querySelectorAll() { return this.walk(); }
  contains(node) { return this.walk().includes(node); }
  setSelectionRange(...range) { this.range = range; }
  focus() { this.focused = true; }
  hidePopover() { this.popoverHidden = true; }
  remove() { this.removed = true; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent({ type:"close" }); }
}

function sandbox(skills = builtin, language = "ko") {
  const body = new Element("body");
  const document = { body, documentElement:{ lang:language }, createElement:tag => new Element(tag),
    createTextNode:textContent => ({ textContent }), querySelectorAll:() => [] };
  const window = { addEventListener() {}, wincmuxBuiltinSkills:skills,
    wincmuxProviders:require("../src-tauri/runtime/src/providers/catalog.json") };
  const ticks = new Set();
  const context = vm.createContext({ window, document, queueMicrotask, crypto:require("node:crypto"),
    localStorage:{ getItem:() => null, setItem() {} },
    setInterval:run => { ticks.add(run); return run; }, clearInterval:run => ticks.delete(run),
    Event:class { constructor(type) { this.type = type; } } });
  for (const file of ["pane-icons.js", "quick-requests.js"]) vm.runInContext(read(file), context);
  return { context, window, body, ticks, api:window.wincmuxQuickRequests, tick:() => [...ticks].forEach(run => run()) };
}

function fixture(options = {}) {
  const box = sandbox(options.skills, options.language);
  const editor = new Element("textarea");
  editor.value = options.draft ?? "작성 중인 초안";
  const calls = [];
  const target = { key:"pane-1", info:{ kind:"ssh", host:"box", workspace:"app", title:"Claude 1", provider:"claude" },
    editor, commands:{ mode:() => target.mode ?? "message" }, attachments:{ images:["a.png"] }, ready:true,
    standalone:{ ready:() => target.ready, async request(text, request) {
      calls.push({ text, queue:request.queue });
      await target.before?.();
      if (!target.stillReady && !request.queue && target.stillReady !== undefined) return { status:"not-ready" };
      request.confirm();
      calls.at(-1).dispatched = true;
      await target.after?.();
      return { status:"queued" };
    } } };
  let current = target;
  const menu = new Element("div");
  const button = box.api.install(menu, () => current);
  const find = name => box.body.walk().find(node => node.className?.split(" ").includes(name));
  const parts = () => ({ dialog:find("quick-requests"), preview:find("quick-requests-preview"), note:find("quick-requests-note"),
    hint:find("quick-requests-hint"), error:find("quick-requests-error"), send:find("quick-requests-send"),
    draft:find("quick-requests-actions").children[0], radios:find("quick-requests-choices").children.map(row => row.children[0]) });
  return { ...box, menu, button, target, editor, calls, parts, select:value => { current = value; } };
}

test("previews all packaged requests without sending anything", () => {
  const f = fixture();
  f.button.click();
  const { dialog, radios, preview, hint, send } = f.parts();
  assert.equal(dialog.open, true);
  assert.equal(f.menu.popoverHidden, true);
  assert.deepEqual(radios.map(radio => radio.value), builtin.map(item => item.name));
  assert.equal(preview.textContent, "지침 summary", "the leading heading is not sent");
  assert.equal(hint.hidden, true);
  radios[4].dispatchEvent({ type:"change" });
  assert.equal(preview.textContent, "지침 verify");
  assert.equal(hint.hidden, false, "verification can run commands");
  radios[5].dispatchEvent({ type:"change" });
  assert.equal(hint.hidden, false, "code search can sync an index");
  assert.equal(send.textContent, "Send request");
  assert.equal(f.calls.length, 0);
});

test("English UI previews and sends the English prompt", async () => {
  const f = fixture({ language:"en" });
  f.button.click();
  assert.equal(f.parts().preview.textContent, "Prompt summary");
  f.parts().send.click();
  await settle();
  assert.equal(f.calls[0].text, "Prompt summary");
});

test("a standalone request leaves the draft and attachments alone and ignores a double click", async () => {
  const f = fixture();
  let release;
  f.target.after = () => new Promise(resolve => { release = resolve; });
  f.button.click();
  const { send, dialog } = f.parts();
  send.click();
  send.disabled = false;
  send.click();
  await settle();
  assert.equal(dialog.open, true);
  release();
  await settle();
  assert.deepEqual(f.calls, [{ text:"지침 summary", queue:false, dispatched:true }]);
  assert.equal(dialog.open, false);
  assert.equal(f.ticks.size, 0);
  assert.equal(f.editor.value, "작성 중인 초안");
  assert.deepEqual(f.target.attachments.images, ["a.png"]);
});

test("adding to the draft appends editable text and never sends", () => {
  for (const [draft, expected] of [["작성 중인 초안", "작성 중인 초안\n\n지침 summary"], ["", "지침 summary"]]) {
    const f = fixture({ draft });
    let edits = 0;
    f.editor.addEventListener("input", () => edits++);
    f.button.click();
    f.parts().draft.click();
    assert.equal(f.editor.value, expected);
    assert.equal(edits, 1);
    assert.equal(f.editor.focused, true);
    assert.deepEqual(f.target.attachments.images, ["a.png"]);
    assert.equal(f.calls.length, 0);
  }
});

test("command mode keeps the typed command and still allows a standalone request", async () => {
  const f = fixture({ draft:"/goal" });
  f.target.mode = "command";
  f.button.click();
  const { draft, note, send } = f.parts();
  assert.equal(draft.disabled, true);
  assert.match(note.textContent, /message mode first/);
  send.click();
  await settle();
  assert.equal(f.editor.value, "/goal");
  assert.equal(f.calls.length, 1);
});

test("a busy agent is queued only after the user sees and chooses it", async () => {
  const f = fixture();
  f.target.stillReady = false;
  f.button.click();
  const { send, error, dialog } = f.parts();
  send.click();
  await settle();
  assert.equal(f.calls[0].dispatched, undefined);
  assert.equal(dialog.open, true);
  assert.equal(send.textContent, "Send when ready");
  assert.match(error.textContent, /nothing was sent/);
  send.click();
  await settle();
  assert.deepEqual(f.calls[1], { text:"지침 summary", queue:true, dispatched:true });
  assert.equal(dialog.open, false);
});

test("the label follows readiness while the dialog is open", () => {
  const f = fixture();
  f.button.click();
  f.target.ready = false;
  assert.match(f.parts().note.textContent, /draft and attachments stay/);
  f.tick();
  assert.equal(f.parts().send.textContent, "Send when ready");
  assert.match(f.parts().note.textContent, /without your draft or attachments/);
});

test("the target line names the agent once", () => {
  for (const [provider, title, expected] of [
    ["codex", "API 수정", "Codex · API 수정"], ["claude", "API 수정", "Claude Code · API 수정"],
    ["codex", "Codex 1", "Codex 1"], ["claude", "claude code 2 · 작업", "claude code 2 · 작업"],
    ["claude", "Codex 검토", "Claude Code · Codex 검토"], ["codex", "Codexplorer", "Codex · Codexplorer"],
    ["codex", undefined, "Codex"], ["cursor-agent", "API", "Cursor · API"]
  ]) {
    const f = fixture();
    Object.assign(f.target.info, { provider, title });
    f.button.click();
    const line = f.body.walk().find(node => node.className === "quick-requests-target");
    assert.equal(line.textContent, "SSH · box · app · " + expected);
    assert.equal(line.title, line.textContent);
  }
});

test("pane, session, connection or agent changes block both actions", () => {
  const f = fixture();
  for (const next of [null, { ...f.target, key:"pane-2" }, { ...f.target, info:{ ...f.target.info, provider:"codex" } }, { ...f.target, shell:true }]) {
    f.select(f.target);
    f.button.click();
    f.select(next);
    const { send, draft, error, dialog } = f.parts();
    send.click();
    draft.click();
    assert.equal(send.disabled, true);
    assert.equal(draft.disabled, true);
    assert.equal(error.textContent, "Input target changed");
    dialog.close();
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.editor.value, "작성 중인 초안");
});

test("a target change during the readiness check stops before dispatch", async () => {
  const f = fixture();
  f.target.before = () => f.select({ ...f.target, key:"pane-2" });
  f.button.click();
  f.parts().send.click();
  await settle();
  assert.equal(f.calls[0].dispatched, undefined);
  assert.equal(f.parts().error.textContent, "Input target changed");
});

test("an unconfirmed delivery cannot be repeated from the same dialog", async () => {
  const f = fixture();
  f.target.after = () => { throw Error("RPC timeout"); };
  f.button.click();
  const { send, error } = f.parts();
  send.click();
  await settle();
  assert.equal(send.disabled, true);
  assert.match(error.textContent, /RPC timeout\nCheck the terminal/);
  send.disabled = false;
  send.click();
  await settle();
  assert.equal(f.calls.length, 1);
});

test("shells, unsupported agents, no terminal and a missing list keep the menu entry disabled", () => {
  const f = fixture();
  const reason = value => { f.select(value); f.menu.dispatchEvent({ type:"beforetoggle" }); return f.button.title; };
  assert.match(reason({ ...f.target, shell:true }), /shell/);
  assert.equal(f.button.disabled, true);
  assert.equal(f.api.open(() => ({ ...f.target, shell:true })), false);
  assert.match(reason({ ...f.target, standalone:null }), /does not support/);
  assert.match(reason(null), /running terminal/);
  assert.equal(reason(f.target), "Quick request");
  assert.equal(f.button.disabled, false);
  const empty = fixture({ skills:null });
  empty.menu.dispatchEvent({ type:"beforetoggle" });
  assert.equal(empty.button.disabled, true);
  assert.match(empty.button.title, /could not be loaded/);
  const risky = ["/clear", "$skill", "!rm"].map((prompt, i) => ({ ...builtin[0], name:"wincmux-x" + i, prompt }));
  assert.equal(sandbox(risky).api.items().length, 0, "text a CLI could run as a command is not offered");
});

function remote(provider = "codex", respond = () => ({ status:"pending", id:1 })) {
  const box = sandbox();
  for (const file of ["composer-queue.js", "agent-command-input.js", "remote-agent-composer.js"]) vm.runInContext(read(file), box.context);
  const calls = [];
  const button = (label, click) => Object.assign(new Element("button"), { label, click });
  const view = box.window.wincmuxRemoteComposer(async (action, payload) => { calls.push([action, plain(payload)]); return respond(); }, button, provider);
  return { view, calls };
}
const idle = { state:"idle", terminal_ready:true, terminal_prompt_empty:true, queue:[] };

test("conversation changes before and during dispatch keep the draft and never confirm", async () => {
  for (const stage of ["open","confirm","restart"]) {
    const f = fixture();
    f.target.info.conversation_id = "A";
    f.button.click();
    if (stage==="open") f.target.info.conversation_id = "B";
    else f.target.before = () => {
      if (stage==="restart") f.target.info.request_epoch = 2;
      else f.target.info.conversation_id = "B";
    };
    f.parts().send.click();
    await settle();
    assert.equal(f.calls.filter(call=>call.dispatched).length,0);
    assert.equal(f.parts().send.disabled,true);
    assert.equal(f.editor.value,"작성 중인 초안");
  }
});

test("timeout across views and reopening only queries the original remote receipt", async () => {
  for (const kind of ["ssh","docker","ssh-docker"]) {
    for (const provider of ["claude","codex","cursor-agent"]) {
      let n=0;
      const {view,calls}=remote(provider,()=>{ if(!n++)throw Error("RPC timeout"); return {status:"pending",id:1}; });
      view.update(idle);
      const openView=()=>{
        const f=fixture();
        Object.assign(f.target.info,{kind,provider});
        f.target.standalone=view.floating().standalone;
        f.button.click();
        return f;
      };
      const f=openView();
      f.parts().send.click();
      await settle();
      assert.match(f.parts().error.textContent,/timeout/);
      f.parts().dialog.close();
      const reopened=openView();
      assert.equal(reopened.parts().send.textContent,"Check receipt");
      reopened.parts().send.click();
      await settle();
      assert.equal(calls.length,2);
      assert.equal(calls[0][1].lookup,false);
      assert.equal(calls[1][1].lookup,true);
      assert.equal(calls[1][1].requestId,calls[0][1].requestId);
      assert.equal(calls[1][1].text,undefined);
      assert.equal(reopened.parts().dialog.open,false);
      assert.equal(view.floating().standalone.unresolved().length,0);
    }
  }
});

test("unknown receipt needs explicit confirmation for a new id and resets on session switch", async () => {
  const {view,calls}=remote("codex",()=>{throw Error("timeout")});
  view.update(idle);
  const f=fixture();
  f.target.standalone=view.floating().standalone;
  f.button.click();
  f.parts().send.click();
  await settle();
  const again=f.parts().dialog.walk().find(el=>el.className==="quick-requests-again");
  again.click();
  assert.equal(calls.length,1);
  again.click();
  await settle();
  assert.equal(calls.length,2);
  assert.notEqual(calls[1][1].requestId,calls[0][1].requestId);
  f.parts().dialog.close();
  view.update({...idle,request_epoch:1});
  f.target.info.request_epoch=1;
  f.button.click();
  assert.equal(f.parts().send.textContent,"Send request");
});

test("SSH and Docker send one receipted message without touching the draft", async () => {
  const { view, calls } = remote();
  const input = view.floating();
  input.editor.value = "남겨 둘 초안";
  assert.equal(input.standalone.ready(), false, "unknown readiness is not ready");
  let confirmed = 0;
  assert.equal((await input.standalone.request("요약", { queue:false, confirm:() => confirmed++ })).status, "not-ready");
  assert.equal(calls.length + confirmed, 0);
  view.update(idle);
  assert.equal(input.standalone.ready(), true);
  assert.equal((await input.standalone.request("요약", { queue:false, confirm:() => confirmed++ })).status, "sent");
  assert.deepEqual(calls, [["agent-submit", { text:"요약", receipt:true }]]);
  assert.equal(confirmed, 1);
  assert.equal(input.editor.value, "남겨 둘 초안");
  view.update({ ...idle, queue:[{ id:1, preview:"먼저" }] });
  assert.equal((await input.standalone.request("요약", { queue:true, confirm() {} })).status, "queued");
});

test("Cursor supports standalone messages independently of CLI commands", async () => {
  const {view, calls} = remote("cursor-agent");
  view.update(idle);
  const target = view.floating();
  target.editor.value = "keep";
  await target.standalone.request("요약", {queue:false, confirm() {}});
  assert.deepEqual(calls, [["agent-submit", {text:"요약",receipt:true}]]);
  assert.equal(target.editor.value, "keep");
  const cursor = local({agent_process_provider:"cursor-agent"}, [], "cursor-agent");
  await cursor.standalone.request("요약", {queue:true,confirm() {}});
  assert.equal(cursor.scheduled().length, 1);
});

test("SSH and Docker refuse unsupported providers, a finished agent, a full queue and a missing receipt", async () => {
  assert.equal(remote("gemini").view.floating().standalone, null);
  const ended = remote();
  const input = ended.view.floating();
  ended.view.handoff();
  await assert.rejects(input.standalone.request("요약", { queue:true, confirm() {} }));
  const full = remote();
  full.view.update({ ...idle, queue:Array.from({ length:32 }, (_, id) => ({ id, preview:"x" })) });
  await assert.rejects(full.view.floating().standalone.request("요약", { queue:true, confirm() {} }), /32/);
  assert.equal(ended.calls.length + full.calls.length, 0);
  const lost = remote("codex", () => ({ ok:true }));
  await assert.rejects(lost.view.floating().standalone.request("요약", { queue:true, confirm() {} }), /확인하지 못했습니다/);
  assert.equal(lost.view.floating().busy, false);
});

// Runs the actual declarations from the classic renderer script without a desktop window.
function local(agent, followups = [], provider = "claude") {
  const source = read("renderer.panes.js").replace(/\r\n/g, "\n");
  const cut = (start, end) => { const from = source.indexOf(start); assert.ok(from >= 0, start); return source.slice(from, source.indexOf(end, from) + end.length); };
  const calls = [];
  const view = { paneId:"p", sessionId:"s" };
  const live = { session_id:"s", source:"hook", agent_process_attached:true, agent_process_provider:"claude",
    terminal_ready:true, terminal_prompt_empty:true, ...agent };
  const context = vm.createContext({
    window:{ wincmuxProviders:require("../src-tauri/runtime/src/providers/catalog.json"), wincmuxI18n:{ t:text => text } },
    state:{ agentStates:new Map([["s", { ...live, agent_process_attached:true, agent_process_provider:provider }]]),
      sessionsById:new Map([["s", { spawn_cmd:"pwsh.exe" }]]) },
    commandBaseNameForOverlay:command => command, waiting:{ dataset:{} }, setStatus() {},
    async rpc(method, params) {
      calls.push([method, plain(params)]);
      return method === "agent.list" ? { items:[live] } : { items:followups };
    }
  });
  vm.runInContext(["let target, writing = false, requesting = false, composing = false;",
    cut("function paneCommandProvider(", "\n}"), cut("  async function requestStandalone(", "\n  }"),
    cut("  const standalone = {", "\n  };"), "globalThis.api = { standalone, setTarget(value) { target = value; }, setWriting(value) { writing = value; } };"].join("\n"), context);
  context.api.setTarget({ view, sessionId:"s" });
  return { ...context.api, view, scheduled:() => calls.filter(([method]) => method === "followup.schedule").map(([, params]) => params) };
}

test("local requests use the core queue once and only for the attached agent", async () => {
  const item = { session_id:"s", prompt:"요약", delivery_mode:"when_ready" };
  const ready = local();
  assert.equal(ready.standalone.ready(), true);
  assert.equal((await ready.standalone.request("요약", { queue:false, confirm() {} })).status, "sent");
  assert.deepEqual(ready.scheduled(), [item]);
  for (const [agent, queue] of [[{ terminal_ready:false }, []], [{ terminal_prompt_empty:false }, []], [{}, [{ status:"pending", delivery_mode:"when_ready" }]]]) {
    const busy = local(agent, queue);
    assert.equal((await busy.standalone.request("요약", { queue:false, confirm() {} })).status, "not-ready");
    assert.equal(busy.scheduled().length, 0);
    assert.equal((await busy.standalone.request("요약", { queue:true, confirm() {} })).status, "queued");
    assert.deepEqual(busy.scheduled(), [item]);
  }
  for (const agent of [{ agent_process_attached:false }, { agent_process_provider:"codex" }]) {
    const wrong = local(agent);
    await assert.rejects(wrong.standalone.request("요약", { queue:true, confirm() {} }), /target changed/);
    assert.equal(wrong.scheduled().length, 0);
  }
});

test("local requests stop when the session changes, the target is rejected or input is being written", async () => {
  const moved = local();
  const pending = moved.standalone.request("요약", { queue:true, confirm() {} });
  moved.view.sessionId = "other";
  await assert.rejects(pending, /target changed/);
  const rejected = local();
  await assert.rejects(rejected.standalone.request("요약", { queue:true, confirm() { throw Error("changed"); } }), /changed/);
  const writing = local();
  writing.setWriting(true);
  await assert.rejects(writing.standalone.request("요약", { queue:true, confirm() {} }), /in progress/);
  for (const item of [moved, rejected, writing]) assert.equal(item.scheduled().length, 0);
});

test("every input window loads the skill data first and all text is translated", () => {
  for (const file of ["index.html", "ssh-workspace.html", "floating-input.html"]) {
    const html = read(file);
    const order = ["builtin-skills.js", "quick-requests.js", "input-placement.js"].map(name => html.indexOf(`src="./${name}"`));
    assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], file);
    assert.equal(html.split("quick-requests.js").length, 2, file);
    assert.match(html, /quick-requests\.css/);
  }
  const window = {};
  vm.runInNewContext(read("i18n.catalog.js"), { window });
  const source = read("quick-requests.js");
  const keys = [...source.matchAll(/"([A-Z][^"\n]{3,})"/g)].map(match => match[1]).filter(key => !/^(SSH|Docker|Codex$|Claude Code$)/.test(key));
  assert.ok(keys.length > 15);
  for (const key of [...keys, "Quick request accepted. It will be sent to the terminal shortly.", "Quick request added to the queue."]) {
    assert.ok(window.wincmuxTranslations[key], key);
  }
});

test("floating window requests are rechecked by the host window that owns the terminal", async () => {
  const receipts = [], sent = [];
  let listen;
  const bridge = async (op, { op:name, data }) => { if (name === "receipt") receipts.push(plain(data)); };
  const box = sandbox();
  const classes = { toggle() {} };
  Object.assign(box.context, { alert() {}, console, localStorage:{ getItem:key => key === "wincmux.input.placement" ? "float" : null, setItem() {} },
    Option:class {}, requestAnimationFrame() {}, clearInterval() {}, setInterval() {} });
  Object.assign(box.context.document, { getElementById:() => ({ className:"", before() {} }), addEventListener() {} });
  Object.assign(box.context.document.documentElement, { classList:classes, dataset:{} });
  Object.assign(box.window, { wincmuxI18n:{ t:text => text }, dispatchEvent() {},
    __TAURI__:{ core:{ invoke:bridge }, webviewWindow:{ getCurrentWebviewWindow:() => ({ label:"main", listen:async (_, run) => { listen = run; } }) } } });
  vm.runInContext(read("input-placement.js"), box.context);
  const target = { key:"k", info:{ provider:"claude" }, editor:{ value:"초안" }, standalone:{ ready:() => true, async request(text, options) {
    await target.before?.();
    options.confirm();
    sent.push([text, options.queue]);
    return { status:"sent" };
  } } };
  let current = target;
  await box.window.wincmuxInput.register({ current:() => current, closeDialog() {}, open() {}, focus() {} });
  await listen({ payload:{ type:"refresh", generation:1, active:true } });
  const ask = data => listen({ payload:{ type:"action", data:{ id:String(receipts.length) + Math.random(), key:"k", generation:1, action:"request", text:"요약", queue:false, provider:"claude", ...data } } });
  await ask();
  assert.deepEqual(receipts.at(-1).result, { status:"sent" });
  assert.equal(target.editor.value, "초안");
  await ask({ provider:"codex" });
  assert.equal(receipts.at(-1).error, "Input target changed");
  target.info.conversation_id = "B";
  await ask({conversation_id:"A",intent:{id:"late"}});
  assert.equal(receipts.at(-1).result.status,"rejected");
  delete target.info.conversation_id;
  await ask({ generation:0 });
  assert.equal(receipts.at(-1).error, "Input target changed");
  target.before = () => { current = { ...target, key:"other" }; };
  await ask();
  assert.equal(receipts.at(-1).error, "Input target changed");
  target.before = null;
  current = { ...target, shell:true };
  await ask();
  assert.equal(receipts.at(-1).error, "Input target changed");
  assert.deepEqual(sent, [["요약", false]]);
});
