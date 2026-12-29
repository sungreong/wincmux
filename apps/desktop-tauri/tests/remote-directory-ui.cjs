// Run the current renderer in an isolated WebView2 with deterministic browse replies.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, portNumber, connect } = require("./benchmark.cjs");
const read = file => file.startsWith("vendor/") ? "" : fs.readFileSync(path.join(__dirname, "../renderer", file), "utf8");

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-directory-"));
  const port = await portNumber();
  const child = spawn(process.argv[2] || path.join(__dirname, "../src-tauri/target/release/wincmux-tauri.exe"),
    ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
      ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"),
      WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wincmux-directory-" + randomUUID(),
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`
    } });
  let page;
  try {
    page = await connect(port, child);
    await until(() => page.eval("document.readyState === 'complete' && !!window.wincmuxTerminalLinks"), "WebView ready");
    for (const file of ["index.html", "ssh-workspace.html"]) {
      const html = read(file).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
        .replace(/<link rel="stylesheet" href="\.\/([^"]+)"[^>]*>/g, (_, css) => "<style>" + read(css) + "</style>");
      await page.eval(`new Promise(resolve => {
        document.querySelector("#probe")?.remove();
        const frame = document.createElement("iframe");
        frame.id = "probe";
        frame.style.cssText = "position:fixed;inset:0;width:620px;height:560px;border:0;z-index:2147483647";
        frame.onload = () => resolve(true);
        frame.srcdoc = ${JSON.stringify(html)};
        document.body.append(frame);
      })`);
      const execute = code => page.eval(`(async (window, document) => {
        const el = id => document.getElementById(id);
        ${code}
      })(probe.contentWindow, probe.contentDocument)`);
      const probe = expression => execute("return " + expression);
      const audit = await execute(`
        ${read("pane-icons.js")}
        for (const node of document.querySelectorAll("[data-icon]")) {
          node.insertAdjacentHTML("afterbegin", paneIcon[node.dataset.icon] ?? "");
        }
        const fallback = document.createElement("button");
        fallback.innerHTML = paneIcon.folder;
        document.body.append(fallback);
        const size = fallback.firstElementChild.getBoundingClientRect();
        fallback.remove();
        const icons = [...document.querySelectorAll("svg[viewBox='0 0 20 20']")];
        const visible = icons.filter(icon => icon.getClientRects().length);
        const large = visible.filter(icon => Math.max(icon.clientWidth, icon.clientHeight) > 32);
        return {fallback:[size.width,size.height],total:icons.length, visible:visible.length, large:large.map(icon=>icon.parentElement.outerHTML.slice(0,120))};
      `);
      console.log(file, audit);
      assert.deepEqual(audit.fallback, [16, 16]);
      assert.deepEqual(audit.large, []);
      if (file === "index.html") continue;
      await execute(`
        ${read("i18n.catalog.js")}
        ${read("i18n.js")}
        window.wincmuxI18n.setLanguage("ko", false);
        ${read("pane-icons.js").split("for (const button of")[0]}
        ${read("remote-directory.js")}
        const button = (label, fn) => {
          const b = document.createElement("button");
          b.textContent = label;
          b.onclick = fn;
          return b;
        };
        window.calls = [];
        window.browse = window.wincmuxRemoteDirectory({el, button, guarded: fn => fn(),
          rpc: async (_, {path, page}) => {
            window.calls.push([path, page]);
            if (path.endsWith("/private")) throw Error("Permission denied");
            const folders = page ? ["extra"] : path === "/home/test"
              ? ["Downloads", "private", "한글 프로젝트".repeat(20), ".config", "src", "work"]
              : path.endsWith("/Downloads") ? ["reports"] : path.endsWith("/reports") ? ["nested"] : [];
            return {path, folders, hasMore: !page && path === "/home/test"};
          }});
        await window.browse("/home/test");
      `);
      const click = selector => probe(`document.querySelector("${selector}").click()`);
      await click(".directory-toggle");
      await click(".directory-branch .directory-branch .directory-toggle");
      await click(".directory-more");
      assert.equal(await probe('document.querySelectorAll(".directory-open").length'), 9);
      for (const width of [620, 340]) {
        await page.eval(`probe.style.width = "${width}px"`);
        assert.deepEqual(await probe(`[...document.querySelectorAll(".directory-row svg")].filter(icon=>{
          const r = icon.getBoundingClientRect(), b = icon.closest("button").getBoundingClientRect();
          return r.width !== 16 || r.height !== 16 || r.top < b.top || r.bottom > b.bottom || r.right > b.right;
        }).map(icon=>icon.outerHTML)`), []);
        assert.equal(await probe('el("directoryList").scrollWidth <= el("directoryList").clientWidth && el("directoryDialog").scrollWidth <= el("directoryDialog").clientWidth'), true);
        assert.equal(await probe('[...document.querySelectorAll(".directory-open span")].some(s=>s.scrollWidth>s.clientWidth && s.parentNode.title.endsWith(s.textContent))'), true);
        const clip = await page.eval("({x:0,y:0,width:probe.clientWidth,height:probe.clientHeight,scale:1})");
        const capture = await page.request("Page.captureScreenshot", {format:"png",clip});
        fs.writeFileSync(path.join(temp, width + ".png"), Buffer.from(capture.data, "base64"));
      }
      await click(".directory-toggle");
      const filter = query => execute(`el("browseFilter").value = "${query}";
        el("browseFilter").dispatchEvent(new window.Event("input"));
        return [...document.querySelectorAll(".directory-open")].filter(b=>b.getClientRects().length).map(b=>b.textContent)`);
      assert.deepEqual(await filter("NEST"), ["Downloads", "reports", "nested"]);
      assert.deepEqual(await filter("no-match"), []);
      assert.equal(await probe('el("browseFeedback").innerText'), "일치하는 폴더가 없습니다.");
      assert.equal((await filter("")).length, 7);
      await execute('window.wincmuxI18n.setLanguage("en", false);');
      assert.equal(await probe('el("browseFilter").placeholder'), "Search loaded folders");
      assert.equal(await probe("window.calls.length"), 4);
      await click(".directory-branch > div:nth-child(2) .directory-toggle");
      assert.match(await probe('el("directoryList").innerText'), /Permission denied/);
      await click(".directory-open");
      assert.equal(await probe("window.browse.path()"), "/home/test/Downloads");
      await click("#directoryList > button");
      assert.equal(await probe("window.browse.path()"), "/home/test");
      await execute(`
        el("directoryDialog").close();
        el("setup").hidden = true;
        el("workspace").hidden = el("workspaceSidebar").hidden = el("openCode").hidden = false;
        el("folderFavorites").hidden = el("folderPager").hidden = false;
        el("folderPageStatus").textContent = "2 / 12";
        el("openFolderCount").textContent = "12";
      `);
      for (const width of [340, 820, 1280]) {
        await page.eval(`probe.style.width = "${width}px"`);
        for (const locale of ["ko", "en"]) {
          await execute(`window.wincmuxI18n.setLanguage("${locale}", false)`);
          const result = await execute(`
            const sidebar = el("workspaceSidebar");
            const heading = el("remoteFoldersTitle").getBoundingClientRect();
            const buttons = ["folderFavorites", "browse", "saveProfile", "openCode"].map(el);
            const bounds = buttons.map(b => b.getBoundingClientRect());
            return {
              icons: buttons.every(b => b.querySelector("svg") && b.title && b.getAttribute("aria-label")),
              aligned: bounds.every(b => b.width >= 32 && Math.abs(b.top+b.height/2-heading.top-heading.height/2)<2),
              fits: heading.right <= bounds[0].left && sidebar.scrollWidth <= sidebar.clientWidth,
              manual: !!document.querySelector("#openTarget,#targetForm input:not([type=hidden])")
            };
          `);
          assert.deepEqual(result, {icons:true, aligned:true, fits:true, manual:false}, locale+" "+width+" "+JSON.stringify(result));
        }
      }
      console.log("Directory checks passed", temp);
    }
  } finally {
    page?.close();
    child.kill();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
