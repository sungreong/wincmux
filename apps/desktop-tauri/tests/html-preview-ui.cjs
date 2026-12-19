const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, portNumber, connect } = require("./benchmark.cjs");

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-html-"));
  const port = await portNumber();
  const child = spawn(process.argv[2] || path.join(__dirname, "../src-tauri/target/release/wincmux-tauri.exe"),
    ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
      ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"),
      WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wincmux-html-" + randomUUID(),
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`
    } });
  let page;
  try {
    page = await connect(port, child);
    await until(() => page.eval("document.readyState === 'complete' && !!window.wincmuxTerminalLinks"), "WebView ready");
    const origin = await page.eval("location.href");
    const inspect = (mode, language) => {
      window.wincmuxI18n.setLanguage(language, false);
      const area = document.getElementById(mode === "local" ? "viewerPreview" : "preview");
      document.body.append(area);
      area.hidden = false;
      area.style.cssText = "position:fixed;inset:0 auto auto 0;box-sizing:border-box;width:350px;height:320px;background:var(--surface-panel);z-index:99999";
      const show = source => {
        area.replaceChildren();
        window.wincmuxViewerMedia.html(area,source);
        return area.querySelector(".html-preview-bar").textContent;
      };
      const errors = [];
      const check = (condition,name) => { if (!condition) errors.push(name); };
      check(/empty|비어/.test(show("  ")), "empty");
      check(/visible|찾지/.test(show("<title>title</title><!-- note --><div hidden>hidden</div>")), "hidden");
      check(/external|외부/.test(show('<img src="missing.png">')), "external image");
      check(!area.querySelector("img"), "source is inert");
      show("<svg><circle r='5'/></svg>");
      check(area.querySelector("iframe"), "inline SVG");
      show("<h1>Report</h1><script>parent.__executed=true</script>");
      check(area.querySelector("iframe")?.getAttribute("sandbox") === "", "static preview");
      check(area.querySelector("iframe")?.srcdoc.includes("default-src 'none'"), "CSP");
      area.querySelector("button").click();
      check(area.querySelector("pre")?.textContent.startsWith("<h1>Report"), "view source");
      show("<h1>Large</h1>" + " ".repeat(3 * 1024 * 1024));
      check(area.querySelector("iframe"), "large static preview");
      const shell = '<!doctype html>\n<title>Dashboard</title>\n<div id="root"></div>\n<script type="module" src="/src/main.js"></script>';
      check(show(shell).includes("JavaScript"), "script notice");
      check(area.querySelector("pre")?.textContent === shell && !area.querySelector("iframe"), "source fallback");
      area.querySelector("button").click();
      check(area.querySelector("iframe")?.getAttribute("sandbox") === "", "manual preview remains sandboxed");
      area.querySelector("button").click();
      check(area.querySelector("pre")?.textContent === shell, "return to source");
      for (const width of [180,350]) {
        area.style.width = width + "px";
        const b = area.querySelector("button").getBoundingClientRect();
        check(b.right <= width && b.bottom <= area.clientHeight && area.scrollWidth <= area.clientWidth, "bounds at "+width);
      }
      return errors;
    };
    for (const mode of ["local","ssh","docker"]) {
      if (mode !== "local") {
        const url = new URL("./ssh-workspace.html?mode=" + mode,origin).href;
        await page.request("Page.navigate",{url});
        await until(()=>page.eval(`location.href===${JSON.stringify(url)} && document.readyState==="complete" && !!window.wincmuxViewerMedia`).catch(()=>false),mode);
      }
      for (const language of ["en","ko"]) {
        const errors = await page.eval(`(${inspect})("${mode}","${language}")`);
        assert.deepEqual(errors,[],mode+" "+language+": "+errors.join(", "));
        assert.equal(await page.eval("Boolean(window.__executed)"),false);
      }
      const shot = await page.request("Page.captureScreenshot",{format:"png",clip:{x:0,y:0,width:350,height:320,scale:1}});
      fs.writeFileSync(path.join(temp,mode+".png"),Buffer.from(shot.data,"base64"));
      console.log(mode,"passed",temp);
    }
  } finally {
    page?.close();
    child.kill();
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
