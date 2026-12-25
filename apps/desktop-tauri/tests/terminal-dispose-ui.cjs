// Replacing a pane must not dispose xterm while its viewport syncs are still queued.
// Usage: node --experimental-websocket terminal-dispose-ui.cjs [wincmux-tauri.exe] [rounds]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { until, portNumber, connect } = require('./benchmark.cjs');

async function run() {
  const exe = process.argv[2] || path.resolve(__dirname, '../src-tauri/target/debug/wincmux-tauri.exe');
  const rounds = Number(process.argv[3]) || 10;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-dispose-'));
  const port = await portNumber();
  const child = spawn(exe, ['--benchmark-hidden'], {
    windowsHide: true, stdio: 'ignore', env: {
      ...process.env,
      WINCMUX_TAURI_DATA_DIR: path.join(temp, 'data'),
      WINCMUX_TAURI_PIPE: '\\\\.\\pipe\\wincmux-dispose-' + randomUUID(),
      CLAUDE_CONFIG_DIR: path.join(temp, 'claude'), CODEX_HOME: path.join(temp, 'codex'),
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling`
    }
  });
  let page;
  try {
    page = await connect(port, child);
    const ev = (code) => page.eval(code);
    await until(() => ev("typeof state !== 'undefined' && state.bootstrapReady"), 'bootstrap');
    // Late frames and timers keep their order; only their arrival is delayed, as on a busy or minimized window.
    await ev(`(() => {
      const frame = requestAnimationFrame.bind(window), timer = setTimeout.bind(window);
      window.qa = { errors: [], frame: 0, timer: 0, replaced: 0, disposed: 0 };
      window.addEventListener('error', event => qa.errors.push(event.message));
      window.addEventListener('unhandledrejection', event => qa.errors.push(String(event.reason)));
      window.requestAnimationFrame = run => qa.frame ? timer(() => frame(run), qa.frame) : frame(run);
      window.setTimeout = (run, ms, ...args) => timer(run, qa.timer && !ms ? qa.timer : ms, ...args);
      window.qaSplit = async () => {
        const [id, view] = [...state.paneViews][0];
        qa.replaced++;
        view.term.loadAddon({ activate() {}, dispose() { qa.disposed++; } });
        const element = view.term.element;
        const { first } = await splitPaneInternal(id, 'horizontal', { autoStartIfMissing: false });
        if (element.isConnected) throw Error('replaced terminal is still displayed');
        if (state.paneViews.has(id)) throw Error('replaced view is still registered');
        return first;
      };
    })()`);
    const options = JSON.stringify({
      force: true, cmd: process.execPath, cwd: temp, focusTerm: false, hookPromptChecked: true,
      args: ['-e', "for(let i=0;i<300;i++)console.log('line '+i);console.log('SESSION_READY');setInterval(()=>{},1000)"]
    });
    const switchTo = 'await loadWorkspaces();await switchWorkspace(id);';
    const start = `await startSessionForPane([...state.paneViews.keys()][0],${options});`;
    const cases = {
      'normal timing': `${switchTo}await qaSplit();`,
      'late frame after reset': `qa.frame=250;${switchTo}await qaSplit();`,
      'late frame with session output': `${switchTo}qa.frame=250;${start}await new Promise(r=>setTimeout(r,60));qa.kept=await qaSplit();`,
      'late timer after open': `qa.timer=400;${switchTo}await qaSplit();`
    };
    for (const [name, code] of Object.entries(cases)) {
      let failed = 0;
      let message;
      for (let round = 0; round < rounds; round++) {
        const folder = path.join(temp, name.replaceAll(' ', '-') + round);
        fs.mkdirSync(folder);
        const { workspace } = await ev(`rpc('workspace.create',${JSON.stringify({ name: folder.slice(-12), path: folder, backend: 'custom' })})`);
        await ev(`(async()=>{qa.errors.length=0;qa.kept=null;const id=${JSON.stringify(workspace.id)};${code}})()`);
        await until(() => ev('qa.errors.length>0 || qa.disposed===qa.replaced'), name + ' disposal');
        // Outlast every delayed callback so a late failure is counted in this round.
        await ev('new Promise(resolve=>setTimeout(resolve,qa.frame+qa.timer+250))');
        await ev('qa.frame=qa.timer=0;0');
        if (name.includes('session')) {
          await until(() => ev(`(()=>{const b=state.paneViews.get(qa.kept).term.buffer.active;
            for(let i=0;i<b.length;i++)if(b.getLine(i).translateToString(true).includes('SESSION_READY'))return true;return false})()`), 'session kept its output');
        }
        const errors = await ev('qa.errors.slice()');
        if (errors.length) { failed++; message = errors[0]; }
        await ev('qa.replaced=qa.disposed=0;0');
      }
      console.log(`${name}: ${failed}/${rounds} failed${message ? ' — ' + message : ''}`);
      if (failed) process.exitCode = 1;
    }
    assert.equal(process.exitCode ?? 0, 0, 'pane replacement raised renderer errors');
    console.log('PASS replaced terminals leave the screen, finish pending work and are disposed');
  } finally {
    await page?.eval("rpc('runtime.shutdown_all',{confirmed:true})", 4000).catch(() => {});
    page?.close();
    if (child.exitCode === null) child.kill();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
