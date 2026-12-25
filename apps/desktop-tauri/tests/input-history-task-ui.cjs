const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {until} = require("./benchmark.cjs");

// Called from error-notifications-ui.cjs --input-history-task in a disposable hidden WebView with mock rows only.
module.exports = async (page, mode, child, dir) => {
  await require("./check-hidden-window.cjs")(page, child);
  const renderer = name => fs.readFileSync(path.join(__dirname, "../renderer", name), "utf8");
  // Older binaries embed the previous renderer; load the current sources so the scenario checks this tree.
  const injected = await page.eval(`(${(script, css) => {
    if (window.wincmuxInputHistoryTask) return false;
    (0, eval)(script);
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    return true;
  }})(${JSON.stringify(renderer("input-history.js"))},${JSON.stringify(renderer("input-history.css"))})`);
  const language = await page.eval('Object.hasOwn(window.wincmuxTranslations,"Response ended") ? "ko" : "en"');
  await page.eval(`window.wincmuxI18n.setLanguage(${JSON.stringify(language)},false)`);
  const updated = Date.now() - 5 * 60000;
  const long = "src/controller/WorkspaceShortcutController.java 수정 요청 ".repeat(8);
  const entries = [
    {id: 6, prompt: "기록만 있는 질문"},
    {id: 5, prompt: long, task: {state: "ended", updated_at: updated, result_excerpt: "결과 첫 줄\n" + long}},
    {id: 4, prompt: "진행 중 질문", task: {state: "running", updated_at: updated, result_excerpt: null}},
    {id: 3, prompt: "승인 필요 질문", task: {state: "blocked", updated_at: updated, result_excerpt: null}},
    {id: 2, prompt: "오류 질문", task: {state: "error", updated_at: updated, result_excerpt: "Error: failed"}},
    {id: 1, prompt: "연결이 끊긴 질문", task: {state: "unknown", updated_at: updated, result_excerpt: null}}
  ].map(item => ({sent_at: updated - 60000, truncated: false, ...item}));
  const setup = items => {
    const panel = document.querySelector("#notificationPanel,#workspaceAlertDialog");
    const siblings = [...panel.children].filter(node => !node.hidden && node.tagName !== "HEADER");
    siblings.forEach(node => { node.hidden = true; });
    const host = document.createElement("section");
    host.id = "inputTaskProbe";
    const picker = document.createElement("div");
    picker.append(document.createElement("button"));
    const anchor = document.createElement("div");
    host.append(picker, anchor);
    panel.append(host);
    const row = {session_id: "probe-pty", conversation_id: "probe-conv", provider: "claude", title: "작업 히스토리 검증", count: items.length, revision: 1};
    window.inputTaskJumps = [];
    const request = async (method, params) => {
      if (method === "input_history.groups") return params.count_only ? {total: 0} : {snapshot: 1, items: [row]};
      if (method === "input_history.entries") return {items: params.entry_id ? items.filter(item => item.id === params.entry_id) : items};
      return {count: 0};
    };
    window.wincmuxInputHistory({
      picker, panel: anchor, request,
      context: () => ({workspace: "probe-ws", session: "probe-pty", conversation_id: "probe-conv", provider: "claude"}),
      terminals: () => [{session_id: "probe-pty", conversation_id: "probe-conv", provider: "claude", pane_name: "Probe"}],
      jump: async (_, target) => { window.inputTaskJumps.push(target.session_id); return null; }
    }).show(true);
    window.inputTaskRestore = () => { host.remove(); siblings.forEach(node => { node.hidden = false; }); };
  };
  await page.eval(`(${setup})(${JSON.stringify(entries)})`);
  await until(() => page.eval(`document.querySelectorAll("#inputTaskProbe .input-history-entry").length===${entries.length}`), "task rows");
  const check = count => {
    const host = document.getElementById("inputTaskProbe");
    const issues = [];
    const box = node => node.getBoundingClientRect();
    const overlap = (a, b) => a.width && b.width && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const rows = [...host.querySelectorAll(".input-history-entry")];
    if (rows.filter(row => row.querySelector(".input-history-task")).length !== count) issues.push("badge count");
    if (rows[0].querySelector(".input-history-when")) issues.push("plain row changed");
    for (const row of rows) {
      const go = row.querySelector(".input-history-jump");
      const id = go.dataset.inputId;
      if (box(row).right > box(host).right + 1 || go.scrollWidth > go.clientWidth + 1) issues.push(id + " row overflow");
      const badge = row.querySelector(".input-history-task");
      if (!badge) continue;
      const rect = box(badge);
      if (!rect.width || rect.right > box(go).right + 1 || badge.scrollWidth > badge.clientWidth + 1) issues.push(id + " badge clipped");
      for (const control of row.querySelectorAll(".input-history-content > summary, .history-hide")) {
        if (overlap(rect, box(control))) issues.push(id + " badge overlaps " + control.className);
      }
      const excerpt = row.querySelector(".input-history-result");
      if (excerpt && row.querySelector(".input-history-content").open && box(excerpt).right > box(row).right + 1) issues.push(id + " excerpt overflow");
    }
    if (host.scrollWidth > host.clientWidth + 1) issues.push("host overflow");
    return issues;
  };
  const capture = async name => {
    if (!dir) return;
    const clip = await page.eval('(()=>{const b=document.getElementById("inputTaskProbe").getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:Math.min(720,b.height),scale:1}})()');
    const {data} = await page.request("Page.captureScreenshot", {format: "png", clip});
    fs.writeFileSync(path.join(dir, `${mode}-input-task-${name}.png`), Buffer.from(data, "base64"));
  };
  await page.eval('document.querySelector("#inputTaskProbe [data-input-id=\\"5\\"]").parentElement.querySelector(".input-history-content").open=true');
  for (const compact of [false, true]) {
    await page.eval(`document.querySelector("#inputTaskProbe .input-history-tools > :nth-child(${compact ? 1 : 2})").click()`);
    assert.equal(await page.eval('document.querySelector("#inputTaskProbe .input-history").dataset.compact'), String(compact));
    for (const width of [240, 280, 520]) {
      await page.eval('(()=>{const handle=document.getElementById("rightResizeHandle");const press=key=>handle.dispatchEvent(new KeyboardEvent("keydown",{key}));press("Home");for(let i=240;i<' + width + ';i+=10)press("ArrowLeft")})()');
      await new Promise(resolve => setTimeout(resolve, 160));
      await capture((compact ? "compact" : "detail") + width);
      const problems = await page.eval(`(${check})(${entries.length - 1})`);
      assert.deepEqual(problems, [], `${mode} ${compact ? "compact" : "detail"} ${width} ${JSON.stringify(problems)}`);
    }
  }
  const keyboard = () => {
    const go = document.querySelector('#inputTaskProbe [data-input-id="5"]');
    go.focus();
    go.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
    const before = window.inputTaskJumps.length;
    go.dispatchEvent(new KeyboardEvent("keyup", {key: "Enter", bubbles: true}));
    return before;
  };
  assert.equal(await page.eval(`(${keyboard})()`), 0, "keydown must not jump");
  await until(() => page.eval("window.inputTaskJumps.length===1"), "keyup jump");
  await page.eval("window.inputTaskRestore()");
  await page.eval('window.wincmuxI18n.setLanguage("ko",false)');
  await require("./check-hidden-window.cjs")(page, child);
  console.log(mode, "input history task badges passed at 240, 280 and 520px", injected ? "(current renderer injected)" : "", language);
};
