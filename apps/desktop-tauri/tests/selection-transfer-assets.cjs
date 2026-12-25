"use strict";
// Tests check the UI embedded in the executable. Development only: set
// WINCMUX_TEST_INJECT_SOURCE=1 to replace the transfer files with the working tree.
// Never use that switch to approve a build; it hides a stale or broken bundle.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = path.resolve(__dirname, "../renderer");
const injectSource = process.env.WINCMUX_TEST_INJECT_SOURCE === "1";
const executable = process.env.WINCMUX_ACTIVITY_TEST_EXE ||
  path.resolve(__dirname, "../src-tauri/target/debug/wincmux-tauri.exe");
const files = {"terminal-copy.js":"text/javascript", "terminal-search.css":"text/css", "i18n.catalog.js":"text/javascript"};

// The app checks CLI sign-in at startup. Signed-out stand-ins keep it away from real accounts.
function isolatedAccounts(temp) {
  const bin = path.join(temp,"bin"), calls = path.join(bin,"calls.log");
  fs.mkdirSync(bin,{recursive:true});
  for (const [name,reply] of [["cursor-agent","echo Not logged in"],["claude",'echo {"loggedIn":false}'],["codex","echo Not logged in"]])
    fs.writeFileSync(path.join(bin,name+".cmd"),'@echo off\r\n>>"%~dp0calls.log" echo '+name+' %*\r\n'+reply+'\r\nexit /b 1\r\n');
  const env = {...process.env};
  for (const key of Object.keys(env)) if (/^(ANTHROPIC|CLAUDE|CODEX|OPENAI|CURSOR)_/i.test(key) || /^(PATH|APPDATA)$/i.test(key)) delete env[key];
  return {
    env:{...env, PATH:bin+";"+process.env.PATH, APPDATA:path.join(temp,"roaming"), LOCALAPPDATA:temp,
      CURSOR_CONFIG_DIR:path.join(temp,"cursor"), CODEX_HOME:path.join(temp,"codex"), CLAUDE_CONFIG_DIR:path.join(temp,"claude")},
    checked: () => fs.existsSync(calls) && /^cursor-agent status/m.test(fs.readFileSync(calls,"utf8"))
  };
}

async function injectSourceAssets(port) {
  const pages = await (await fetch("http://127.0.0.1:"+port+"/json/list")).json();
  const socket = new WebSocket(pages.find(p => p.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve,reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const replies = new Map();
  const send = (method,params) => new Promise((resolve,reject) => {
    replies.set(++id, packet => packet.error ? reject(new Error(packet.error.message)) : resolve(packet.result));
    socket.send(JSON.stringify({id,method,params}));
  });
  const served = new Set();
  socket.onmessage = ({data}) => {
    const packet = JSON.parse(data);
    replies.get(packet.id)?.(packet);
    replies.delete(packet.id);
    if (packet.method !== "Fetch.requestPaused") return;
    const {requestId,request} = packet.params;
    const name = new URL(request.url).pathname.slice(1);
    served.add(name);
    void send("Fetch.fulfillRequest", {requestId, responseCode:200,
      responseHeaders:[{name:"Content-Type",value:files[name]+"; charset=utf-8"},{name:"Cache-Control",value:"no-store"}],
      body:fs.readFileSync(path.join(source,name)).toString("base64")}).catch(() => {});
  };
  await send("Network.enable");
  await send("Network.setCacheDisabled", {cacheDisabled:true});
  await send("Fetch.enable", {patterns:Object.keys(files).map(name => ({urlPattern:"*/"+name}))});
  await send("Page.enable");
  await send("Runtime.evaluate", {expression:"window.qaStalePage=true"});
  await send("Page.reload", {ignoreCache:true});
  return {
    close: () => socket.close(),
    check() { assert.deepEqual([...served].sort(), Object.keys(files).sort(), "source files were not injected"); }
  };
}
module.exports = {executable, injectSource, isolatedAccounts, injectSourceAssets};
