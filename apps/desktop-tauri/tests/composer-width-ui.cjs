const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, portNumber, connect } = require("./benchmark.cjs");
const read = file => fs.readFileSync(path.join(__dirname, "../renderer", file), "utf8");

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-queue-"));
  const port = await portNumber();
  const child = spawn(process.argv[2] || path.join(__dirname, "../src-tauri/target/release/wincmux-tauri.exe"),
    ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
      ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"),
      WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wincmux-queue-" + randomUUID(),
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`
    } });
  let page;
  try {
    page = await connect(port, child);
    await until(() => page.eval("document.readyState === 'complete' && state.bootstrapReady").catch(()=>false), "WebView ready");
    const origin = await page.eval("location.href");
    console.log("Captures", temp);
    const failures = [];
    for (const mode of ["local", "ssh", "docker"]) {
      if (mode !== "local") {
        const url = new URL("./ssh-workspace.html?mode=" + mode, origin).href;
        await page.request("Page.navigate", {url});
        await until(() => page.eval(`location.href === ${JSON.stringify(url)} && document.readyState === "complete" && !!window.wincmuxRemoteComposer`).catch(() => false), mode);
      }
      if (process.argv.includes("--source")) {
        const css = read("form-controls.css") + (mode === "local" ? "" : read("ssh-workspace.css"));
        await page.eval(`document.head.appendChild(document.createElement("style")).textContent = ${JSON.stringify(css)}; true`);
        if (mode !== "local") await page.eval("(() => {" + read("remote-agent-composer.js") + "})();");
      }
      const setup = async mode => {
        const pane = document.createElement("section");
        pane.className = "terminal-pane-frame active " + (mode === "local" ? "pane-leaf" : "pane");
        pane.style.cssText = "position:fixed;left:0;top:0;width:600px;height:490px;z-index:60000;display:flex;flex-direction:column;justify-content:end";
        document.body.append(pane);
        const prompt = "주요 표현이나 가이드가 정확한지 확인해 주세요. ".repeat(10) + "X".repeat(350);
        if (mode === "local") {
          const composer = document.getElementById("terminalComposer");
          const previous = rpc;
          rpc = async (method, params) => method === "followup.list" && params.session_id === "probe"
            ? {items:[{id:"a",status:"pending",delivery_mode:"when_ready",prompt}]} : previous(method,params);
          window.wincmuxFollowups.bindComposer("probe","probe");
          await window.wincmuxFollowups.refresh();
          const copy = composer.cloneNode(true);
          copy.hidden = false;
          if (!copy.querySelector("form")) copy.append(document.getElementById("terminalPromptForm").cloneNode(true));
          pane.append(copy);
        } else {
          const button = (text, fn) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = text;
            if (fn) b.addEventListener("click", fn);
            return b;
          };
          const composer = window.wincmuxRemoteComposer(async () => {},button,"claude");
          window.wincmuxComposerTarget(composer.panel, Object.assign(document.createElement("span"), {textContent:"Claude Code 2"}));
          pane.append(composer.panel);
          composer.update({state:"working",queue:[{id:"a",preview:prompt}]});
          const details = pane.querySelector(".composer-queue");
          const two = {state:"working",queue:[{id:"a",preview:prompt},{id:"b",preview:prompt}]};
          composer.update(two);
          if (details.open || details.querySelector("summary").offsetHeight < 34) throw Error("queue disclosure");
          details.querySelector("summary").click();
          composer.update(two);
          if (!details.open) throw Error("queue collapsed on refresh");
          composer.update({state:"working",queue:[{id:"a",preview:prompt}]});
        }
        pane.querySelector(".composer-entry textarea").value = prompt;
        window.probePane = pane;
      };
      await page.eval(`(${setup})(${JSON.stringify(mode)})`);
      const measure = (width,lang) => {
        window.wincmuxI18n.setLanguage(lang,false);
        const pane = window.probePane;
        pane.style.width = width + "px";
        const form = pane.querySelector(".agent-composer-form");
        const editor = form.querySelector(".composer-entry textarea");
        const live = form.querySelector(".voice-live");
        const send = form.querySelector(".composer-submit");
        if (!live || !send.title || !send.getAttribute("aria-label")) return {width,lang,missing:"voice or send label"};
        const bounds = () => JSON.stringify([form, editor, send].map(el => el.getBoundingClientRect()));
        const original = bounds();
        live.querySelector("strong").textContent = "한글 dictation ".repeat(100);
        live.hidden = false;
        const stable = bounds() === original;
        live.hidden = true;
        if (!stable || bounds() !== original) return {width,lang,voice:"geometry changed"};
        const box = pane.getBoundingClientRect();
        const controls = [...pane.querySelectorAll(".composer-submit,.composer-toolbar-actions button:not([hidden]),.agent-input-modes button,.remote-composer-item button,.pane-followup-queue-row button")];
        const bad = controls.filter(b=>{
          const r = b.getBoundingClientRect();
          if (!r.width) return false;
          const hit = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
          return !b.contains(hit) || r.left < box.left || r.right > box.right + 1 || r.bottom > box.bottom + 1;
        });
        const label = pane.querySelector(".remote-composer-item span,.pane-followup-queue-row span");
        const clipped = label && label.clientWidth > 0 && label.scrollHeight > label.clientHeight &&
          getComputedStyle(label).webkitLineClamp === "2";
        const queue = pane.querySelector(".composer-queue");
        if (!queue.open || queue.querySelector("summary").getClientRects().length ||
            [...queue.querySelectorAll("button")].some(b => b.offsetWidth < 32 || b.offsetHeight < 32))
          return {width,lang,queue:"single row controls"};
        const visible = controls.filter(b=>b.getClientRects().length);
        if (bad.length || visible.length < 6 || !clipped || !label.title || form.scrollWidth > form.clientWidth+1 ||
            !pane.querySelector(".composer-submit").getClientRects().length)
          return {width,lang,bad:bad.length,visible:visible.length,preview:label?.clientWidth,form:[form.clientWidth,form.scrollWidth]};
        return null;
      };
      for (const lang of ["ko","en"]) for (const width of [180,240,340,420,620,840]) {
        const issue = await page.eval(`(${measure})(${width},'${lang}')`);
        if (issue) failures.push({mode,...issue});
        if (lang === "ko" && (width === 420 || width === 180)) {
          const screenshot = await page.request("Page.captureScreenshot",{format:"png",clip:{x:0,y:0,width,height:490,scale:1}});
          fs.writeFileSync(path.join(temp,mode+width+".png"),Buffer.from(screenshot.data,"base64"));
        }
      }
    }
    console.table(failures);
    assert.equal(failures.length,0);
  } finally {
    page?.close();
    child.kill();
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
