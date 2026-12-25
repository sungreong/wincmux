"use strict";
// Hidden-WebView check for blocked MCP starts. Set WINCMUX_SSH_MCP_GUIDANCE=1 and run
// run-team-remote.ps1 -SshMcp, or account-profiles-ui.cjs --docker --ssh-mcp.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ docker, click, wait, ev, page, localId, stopContainer }) => {
  const dir = path.resolve(__dirname, '../../../artifacts/ssh-mcp');
  fs.mkdirSync(dir, { recursive: true });
  const kind = localId ? 'docker' : 'ssh';
  const capture = async name => {
    const image = await page.request('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(dir, `guidance-${kind}-${name}.png`), Buffer.from(image.data, 'base64'));
  };
  await ev('window.wincmuxI18n.setLanguage("ko", false)');
  const live = '.pane:not(:has(.activity-recovery))';
  const panes = () => ev('document.querySelectorAll(".pane").length');
  const notice = 'document.querySelector(".ui-toast:not([hidden]) span")?.textContent ?? ""';
  const clearNotice = () => ev('document.querySelector(".ui-toast:not([hidden]) button")?.click()');
  async function blocked(key, name) {
    await wait(`(${notice}).endsWith(window.wincmuxI18n.t(${JSON.stringify(key)}))`, name);
    const state = await ev(`(() => {
      const toast = document.querySelector(".ui-toast"), box = toast.getBoundingClientRect();
      const say = document.querySelector(".ui-toast-announcement");
      return { text: toast.querySelector("span").textContent, spoken: say.textContent, role: say.getAttribute("role"),
        live: say.getAttribute("aria-live"), close: toast.querySelector("button").ariaLabel,
        inside: box.width > 0 && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
        dialog: document.querySelector("#sshMcpDialog").open, stops: document.querySelectorAll(".ssh-mcp-stop").length };
    })()`);
    assert.match(state.text, /^경고 · .*[가-힣].*누르세요\.|^경고 · .*[가-힣].*다시 연결하세요\./, name + ' is shown in Korean');
    assert.equal(state.spoken, state.text, name + ' is announced');
    assert.equal(state.role, 'status');
    assert.equal(state.live, 'polite');
    assert.ok(state.close && state.inside, name + ' is visible and closable');
    assert.equal(state.dialog, false);
    assert.equal(state.stops, 0, 'no MCP session was created');
    await capture(name);
    console.log(kind, name + ':', state.text);
    await clearNotice();
  }
  async function openShell() {
    const count = await panes();
    await click('newTerminal');
    await wait(`document.querySelectorAll(".pane").length === ${count + 1} && !document.querySelector("#newTerminal").disabled`, 'new shell');
    await wait(`[...document.querySelectorAll(".pane")].at(-1).querySelector(".xterm-rows")?.innerText.match(/[#$]/)`, 'prompt');
  }
  // Ends the only live shell normally, without closing its pane.
  async function endShell() {
    await ev(`[...document.querySelectorAll(".pane")].at(-1).querySelector(".xterm-helper-textarea").focus()`);
    const ended = 'window.wincmuxI18n.t("종료됨")';
    const before = await ev(`[...document.querySelectorAll(".terminal-pane-name")].filter(n => n.textContent.includes("종료됨") || n.textContent.includes(${ended})).length`);
    await page.request('Input.insertText', { text: 'exit' });
    for (const type of ['keyDown', 'keyUp'])
      await page.request('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
    await wait(`[...document.querySelectorAll(".terminal-pane-name")].filter(n => n.textContent.includes("종료됨") || n.textContent.includes(${ended})).length > ${before}`, 'shell exit');
  }
  const start = async () => {
    await click('sshMcpStart');
    await wait('document.querySelector("#sshMcpDialog").open', 'approval');
  };
  const sourceClosed = 'MCP was not started because its source terminal closed. Check the terminal, then select MCP again.';

  await wait('!document.querySelector("#sshMcpStart").hidden && !document.querySelector("#newTerminal").disabled', 'launcher');
  await wait('document.querySelector(".pane .xterm-rows")?.innerText.match(/[#$]/)', 'first prompt');
  // The dialog is modal, so reach the shell from outside it: end it after a delay.
  await ev('document.querySelector(".pane .xterm-helper-textarea").focus()');
  await page.request('Input.insertText', { text: 'sleep 3; exit' });
  await page.request('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await start();
  const count = await panes();
  await wait('[...document.querySelectorAll(".terminal-pane-name")].some(n => n.textContent.includes("종료됨") || n.textContent.includes(window.wincmuxI18n.t("종료됨")))', 'source exit during approval');
  await click('sshMcpAllow');
  await blocked(sourceClosed, 'changed-during-approval');
  assert.equal(await panes(), count);

  // Keyboard activation keeps focus on the button and repeats the guidance.
  await ev('document.querySelector("#sshMcpStart").focus()');
  for (const type of ['keyDown', 'keyUp'])
    await page.request('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
  await wait(`(${notice}) !== ""`, 'keyboard notice');
  assert.equal(await ev('document.activeElement.id'), 'sshMcpStart');
  await blocked('MCP needs a running terminal in this folder. Open one with +, then select MCP again.', 'no-terminal');

  await openShell();
  await start();
  await click('sshMcpAllow');
  await wait('document.querySelector("#remoteHookDialog").open', 'hook choice');
  const during = await panes();
  await ev('document.querySelector("#remoteHookDialog").close.call(document.querySelector("#remoteHookDialog"), "cancel")');
  await wait('!document.querySelector("#newTerminal").disabled', 'cancelled launch');
  assert.equal(await panes(), during, 'cancelling the hook step starts nothing');
  assert.equal(await ev(notice), '', 'a deliberate cancel needs no warning');
  await ev('[...document.querySelectorAll(".pane")].at(-1).querySelector(".xterm-helper-textarea").focus()');
  await page.request('Input.insertText', { text: 'sleep 4; exit' });
  await page.request('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await start();
  await click('sshMcpAllow');
  await wait('document.querySelector("#remoteHookDialog").open', 'hook choice again');
  await wait('[...document.querySelectorAll(".terminal-pane-name")].filter(n => n.textContent.includes("종료됨") || n.textContent.includes(window.wincmuxI18n.t("종료됨"))).length === 2', 'source exit during hook setup');
  await click('remoteHookWithout');
  await blocked(sourceClosed, 'changed-during-hooks');
  assert.equal(await panes(), during, 'no pane was created');

  await openShell();
  if (localId) {
    stopContainer();
    await wait(`document.querySelectorAll(${JSON.stringify(live)}).length < document.querySelectorAll(".pane").length`, 'container loss');
    await wait('document.body.innerText.includes(window.wincmuxI18n.t("Container is no longer running"))', 'stopped state');
    await click('sshMcpStart');
    await blocked('The container has stopped. Start it, open a terminal with +, then select MCP again.', 'container-stopped');
  } else {
    // Drop every SSH session in the disposable fixture; its listener keeps running.
    docker(['sh', '-c', 'for p in /proc/[0-9]*; do n=${p#/proc/}; c=$(tr "\\0" " " <$p/cmdline 2>/dev/null) || continue; case "$c" in *listener*) ;; sshd*) kill -9 "$n" 2>/dev/null || true;; esac; done']);
    await wait('!!document.querySelector(".activity-recovery")', 'SSH loss');
    await click('sshMcpStart');
    await blocked('The terminal connection was lost. Open a terminal with +, then select MCP again. If it does not open, disconnect and reconnect.', 'connection-lost');
  }
  console.log(kind, 'MCP guidance PASS');
};
