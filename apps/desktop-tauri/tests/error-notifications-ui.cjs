const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, portNumber, connect } = require("./benchmark.cjs");

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-errors-"));
  const port = await portNumber();
  const child = spawn(process.argv[2] || path.join(__dirname, "../src-tauri/target/release/wincmux-tauri.exe"),
    ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
      ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"),
      WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wincmux-errors-" + randomUUID(),
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling`
    } });
  let page;
  try {
    page = await connect(port, child);
    await until(() => page.eval("document.readyState === 'complete' && !!window.wincmuxTerminalLinks"), "WebView ready");
    const main = page;
    const simulate = async mode => {
      const picker = document.createElement("div");
      const panel = document.createElement("div");
      const host = document.getElementById("workspaceAlertDialog") || document.body;
      host.append(picker,panel);
      if (mode !== "local") host.showModal();
      const history = window.wincmuxInputHistory({
        picker, panel, request:async()=>({items:[]}), context:()=>({}), terminals:()=>[],
        jump:async()=>({sessionId:"test",paneName:"Claude Code 2",current:()=>true,
          term:{buffer:{active:{type:"normal"}}}})
      });
      // A hidden WebView may suspend animation frames.
      const frame = window.requestAnimationFrame;
      window.requestAnimationFrame = callback => setTimeout(callback,0);
      try {
        const result = await history.openEntry({session_id:"test",provider:"claude"},{id:1,prompt:"test"},"test");
        if (panel.nextElementSibling.querySelector(".input-history-status").textContent) throw Error("stale inline error");
        return result.status;
      } finally {
        window.requestAnimationFrame = frame;
      }
    };
    const waitReady = () => until(()=>page.eval("!!window.wincmuxErrors && !!document.querySelector('#noticeErrors')?.onclick && document.readyState==='complete'").catch(()=>false),"notification center");
    const badge = "document.querySelector('#notificationToolbarCount, #workspaceAlertCount')";
    console.log("Captures",temp);
    for (const mode of ["local","ssh","docker"]) {
      if (mode !== "local") {
        await main.eval(`window.__TAURI__.core.invoke("open_${mode}_workspace")`);
        page = await connect(port,child,target=>target.url.includes("ssh-workspace.html") && target.url.includes("mode=docker")===(mode==="docker"));
      }
      await waitReady();
      await page.eval('window.wincmuxI18n.setLanguage("ko",false)');
      assert.equal(await page.eval("window.wincmuxErrors.count"),0);
      assert.equal(await page.eval(`(${simulate})("${mode}")`),"position_unavailable");
      assert.equal(await page.eval('document.querySelector(".ui-toast:popover-open")?.textContent.includes("남아 있는 터미널 출력")'),true);
      assert.equal(await page.eval("document.querySelector('#notice')?.hidden ?? true"),true);
      if (mode === "local") {
        await until(()=>page.eval('!document.querySelector(".ui-toast[data-severity=error]:popover-open")'),"automatic dismissal",18000);
      } else {
        await page.eval('document.querySelector(".ui-toast button").click();document.getElementById("workspaceAlertDialog").close()');
      }
      assert.equal(await page.eval(badge+".textContent"),"1");
      await page.eval('window.wincmuxToast.show("검증용 두 번째 오류", "error");document.querySelector(".ui-toast button").click()');
      assert.equal(await page.eval(badge+".textContent"),"2");
      await page.eval("window.probeBeforeReload=true");
      await page.request("Page.reload",{});
      await until(()=>page.eval('!!window.wincmuxErrors && window.wincmuxErrors.count===2 && !window.probeBeforeReload && document.readyState==="complete"').catch(()=>false),"restored errors");
      await waitReady();
      await page.eval('window.wincmuxI18n.setLanguage("ko",false)');
      await until(()=>page.eval(badge+'.textContent==="2"').catch(()=>false),"restored badge");
      if (mode === "local") {
        await page.eval('if(panelCollapsed("right")) toggleNotificationPanel(); else window.wincmuxErrors.open()');
      } else await page.eval('document.getElementById("workspaceAlerts").click()');
      await until(()=>page.eval('document.querySelectorAll("#noticeErrorList article").length===2 && !!document.querySelector("#noticeErrorList").getClientRects().length'),"error list visible");
      const shot = await page.request("Page.captureScreenshot",{format:"png"});
      fs.writeFileSync(path.join(temp,mode+".png"),Buffer.from(shot.data,"base64"));
      await require("./notification-preview-ui.cjs")(page,mode);
      await page.eval('document.querySelector("#noticeErrorList article button").click()');
      assert.equal(await page.eval(badge+".textContent"),"1");
      assert.equal(await page.eval('document.querySelector("#noticeErrorList").textContent.includes("남아 있는 터미널 출력")'),true);
      await page.eval('document.querySelector("#noticeErrorList header button").click()');
      assert.equal(await page.eval(badge+".hidden"),true);
      assert.equal(await page.eval("window.wincmuxErrors.count"),0);
      if (process.argv.includes("--task-review") && mode === "local") {
        await require("./check-hidden-window.cjs")(page,child);
        await require("./task-review-ui.cjs")(page,page,mode,await page.eval("state.selectedWorkspaceId"),temp);
        await require("./check-hidden-window.cjs")(page,child);
        return;
      }
      if (process.argv.includes("--history-layout")) await require("./history-layout-ui.cjs")(page,mode,child);
      if (process.argv.includes("--input-history-task")) await require("./input-history-task-ui.cjs")(page,mode,child,temp);
      if (mode === "local" && process.argv.includes("--panel-parity")) await require("./panel-parity-ui.cjs")(page, mode);
      if (page !== main) { page.close(); page=main; }
      console.log(mode, "passed");
    }
  } finally {
    page?.close();
    child.kill();
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
