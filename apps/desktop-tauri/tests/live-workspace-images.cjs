const { connect, until, portNumber } = require("./benchmark.cjs");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { spawn } = require("node:child_process");
const { randomInt, randomUUID } = require("node:crypto");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function run(cli) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wcm-vis-"));
  const cwd = path.join(temp, "test images");
  fs.mkdirSync(cwd);
  const port = await portNumber();
  const child = spawn(
    path.resolve(__dirname, "../src-tauri/target/release/wincmux-tauri.exe"),
    ["--benchmark-hidden"],
    {
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...process.env,
        WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wcm-vis-" + randomUUID(),
        WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"),
        WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          "--remote-debugging-port=" +
          port +
          " --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling",
      },
    },
  );
  let page;
  const log = (...a) => console.log(cli, ...a);
  try {
    page = await connect(port, child);
    const ev = (s) => page.eval(s);
    const rpc = (m, p) =>
      ev("rpc(" + JSON.stringify(m) + "," + JSON.stringify(p) + ")");
    await until(
      () => ev('typeof state!=="undefined"&&state.bootstrapReady'),
      "bootstrap",
      30000,
    );
    const { workspace } = await rpc("workspace.create", {
      name: "Image test",
      path: cwd,
      backend: "custom",
    });
    await ev(
      "loadWorkspaces().then(()=>switchWorkspace(" +
        JSON.stringify(workspace.id) +
        "))",
    );
    const sid = await ev(
      "startShellCommandForPane(state.selectedPaneId,'" +
        cli +
        "',{silent:true})",
    );
    const screen = () =>
      ev(
        `(()=>{const t=state.paneViews.get(state.selectedPaneId).term,b=t.buffer.active;return Array.from({length:t.rows},(_,i)=>b.getLine(b.baseY+i)?.translateToString(true)).filter(Boolean).join(' ')})()`,
      );
    const write = (data) => rpc("session.write", { session_id: sid, data });
    const nums = [randomInt(10000, 99999), randomInt(10000, 99999)];
    log("Expected", nums, port);
    let sent = false,
      trusted = false,
      opened = false;
    for (let i = 0; i < 105; i++) {
      await sleep(1500);
      const text = await screen();
      const ui = await ev(
        `[!!$('terminalImageAdd').offsetParent,$('terminalImageAdd').disabled,$('terminalPromptError').textContent,$('terminalImages').children.length,$('terminalFollowupQueue').textContent.slice(-100)]`,
      );
      if (i % 6 === 2) log(i, ui, text.replace(/[─ ]+/g, " ").slice(-200));
      if (sent && text.includes(nums.join(" "))) {
        log("PASS", nums.join(" "));
        return;
      }
      if (
        !sent &&
        cli === "codex" &&
        text.includes("1. Update now") &&
        text.includes("esc skip")
      ) {
        await write("\x1b");
        continue;
      }
      if (
        !opened &&
        cli === "codex" &&
        text.includes("1. Open restricted") &&
        text.includes(cwd)
      ) {
        opened = true;
        await write("\r");
        continue;
      }
      if (
        cli === "cursor-agent" &&
        !trusted &&
        /trust (the files|this (folder|directory|workspace)|the contents)|Yes, I trust/i.test(
          text,
        ) &&
        text.includes(cwd) &&
        text.includes("Trust this workspace") &&
        fs.readdirSync(cwd).length === 0
      ) {
        trusted = true;
        await write("\r");
        continue;
      }
      if (
        !sent &&
        i >= 4 &&
        ui[0] &&
        !ui[1] &&
        /Plan, search, build anything|for shortcuts|shift\+tab to cycle/i.test(
          text,
        )
      ) {
        const ready = await rpc("agent.list", {
          include_process_presence: true,
        });
        const a = ready.items.find((x) => x.session_id === sid);
        if (i % 6 === 2)
          log(
            "ready",
            a?.terminal_ready,
            a?.terminal_prompt_empty,
            a?.terminal_prompt_visible,
            a?.agent_process_provider,
            a?.source,
          );
        if ((!a?.terminal_ready || !a?.terminal_prompt_empty) && i < 21)
          continue;
        await ev(`(()=>{
 const dt=new DataTransfer();
 for(const n of ${JSON.stringify(nums)}){
 const c=document.createElement('canvas');c.width=540;c.height=200;
 const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,540,200);g.fillStyle='black';g.font='bold 135px Arial';g.fillText(String(n),70,150);
 dt.items.add(new File([Uint8Array.from(atob(c.toDataURL().split(',')[1]),v=>v.charCodeAt(0))],'sample.png',{type:'image/png'}));
 }
 $('terminalPromptText').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,cancelable:true,bubbles:true}));
 })()`);
        await until(
          () => ev('$("terminalImages").children.length===2'),
          "2 thumbnails",
        );
        await ev(
          `(()=>{const e=$('terminalPromptText');e.value='두 PNG를 읽고 그림 속 다섯 자리 숫자를 순서대로 공백으로 구분해서 답해줘. 파일 변경은 하지 마.';e.dispatchEvent(new Event('input',{bubbles:true}));$('terminalPromptSend').click()})()`,
        );
        log("clicked Send");
        sent = true;
      }
    }
    throw Error("Missing visual answer");
  } finally {
    if (page) {
      await page
        .eval("rpc('runtime.shutdown_all',{confirmed:true})")
        .catch(() => {});
      page.close();
    }
    if (child.exitCode === null) child.kill();
  }
}
const targets = process.argv.slice(2);
if (
  !targets.length ||
  targets.some((t) => !["codex", "claude", "cursor-agent"].includes(t))
)
  throw Error("Specify codex, claude or cursor-agent for live requests");
Promise.allSettled(targets.map(run)).then((rows) => {
  for (const r of rows) if (r.status === "rejected") console.error(r.reason);
  process.exit(rows.some((r) => r.status === "rejected") ? 1 : 0);
});
