// Isolated WebView test: the local file tab refreshes live without disturbing the open preview.
// Run: node --experimental-websocket tests/viewer-live-ui.cjs  (WINCMUX_VIEWER_TEST_EXE overrides the release exe)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { until, portNumber, connect } = require('./benchmark.cjs');

const LIVE = 40000; // generous: idle probes run every 1.5-5s and CDP may be slow on a hidden window
async function run() {
  const repo = path.resolve(__dirname, '../../..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-viewer-live-'));
  const project = path.join(temp, 'project');
  fs.mkdirSync(project);
  if(process.argv.includes('--data-viewer'))require('./data-viewer-ui.cjs').create(project);
  const lines = n => Array.from({ length: n }, (_, i) => `line ${i} stable`).join('\n');
  fs.writeFileSync(path.join(project, 'note.txt'), lines(400));
  fs.writeFileSync(path.join(project, 'other.txt'), 'unrelated');
  const port = await portNumber();
  const executable = process.env.WINCMUX_VIEWER_TEST_EXE || path.join(repo, 'apps/desktop-tauri/src-tauri/target/release/wincmux-tauri.exe');
  const child = spawn(executable, ['--benchmark-hidden'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: {
    ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp, 'data'),
    WINCMUX_TAURI_PIPE: '\\\\.\\pipe\\wincmux-viewer-live-' + randomUUID(),
    WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling`
  } });
  let stderr = '', cdp;
  child.stderr.on('data', chunk => { stderr += chunk; });
  const ev = (expression, timeout = 20000) => cdp.eval(expression, timeout);
  try {
    try { cdp = await connect(port, child); } catch (error) { throw new Error(`${error.message}\n${stderr}`); }
    await until(() => ev('typeof state!=="undefined" && state.bootstrapReady===true && Boolean(window.wincmuxWorkspaceViewer)'), 'bootstrap', LIVE);
    // A hidden benchmark window reports document.hidden; only the page's visibility is simulated, never the window.
    await ev(`(() => {
      if (document.hidden) {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
      }
      window.__probes = [];
      const original = window.wincmux.viewerAction;
      window.wincmux.viewerAction = function (action, ...rest) {
        if (action === 'viewer-probe') window.__probes.push(Date.now());
        return original.call(this, action, ...rest);
      };
    })()`);
    const ws = await ev(`rpc('workspace.create',${JSON.stringify({ name: 'Live viewer', path: project, backend: 'custom' })})`);
    await ev(`loadWorkspaces().then(()=>switchWorkspace(${JSON.stringify(ws.workspace.id)}))`);
    await until(() => ev(`selectedWorkspace()?.id===${JSON.stringify(ws.workspace.id)}`), 'workspace selected', LIVE);
    await ev('wincmuxWorkspaceViewer.open("files")');
    await until(() => ev(`!!document.querySelector('#viewerTree button[title="note.txt"]')`), 'file tree', LIVE);

    if(process.argv.includes('--data-viewer'))return await require('./data-viewer-ui.cjs').verify(cdp,'local',name=>ev('document.querySelector(\'#viewerTree button[title="'+name+'"]\').click()'));
    // The probe API reports one stamp per path and changes only for the touched file.
    const probe = () => ev(`window.wincmux.viewerAction('viewer-probe',${JSON.stringify(project)},{paths:['note.txt','other.txt','missing.txt']}).then(r=>r.stamps)`);
    const before = await probe();
    assert.equal(before.length, 3);
    assert.ok(before[0] && before[1] && before[2] === null, JSON.stringify(before));

    await ev(`document.querySelector('#viewerTree button[title="note.txt"]').click()`);
    await until(() => ev('document.getElementById("viewerPreview").textContent.includes("line 399 stable")'), 'note preview', LIVE);
    // Find the element that actually scrolls and park it mid-file.
    const state0 = await ev(`(() => {
      const preview = document.getElementById('viewerPreview');
      const scroller = [preview, ...preview.querySelectorAll('*')].find(el => el.scrollHeight > el.clientHeight + 50);
      scroller.scrollTop = 300;
      window.__scroller = scroller; window.__previewNode = preview.firstElementChild;
      return { top: scroller.scrollTop };
    })()`);
    assert.ok(state0.top > 100, 'preview is scrollable');
    const snapshot = () => ev(`({ same: document.getElementById('viewerPreview').firstElementChild === window.__previewNode,
      top: window.__scroller.scrollTop, text: document.getElementById('viewerPreview').textContent, probes: window.__probes.length })`);

    // Idle polling cadence stays between 1.5 and 5 seconds.
    await until(() => ev('window.__probes.length>=3'), 'idle probes start', LIVE);
    const times = await ev('window.__probes.slice(-3)');
    const gaps = [times[1] - times[0], times[2] - times[1]];
    assert.ok(gaps.every(gap => gap >= 1200 && gap <= 6000), 'idle probe interval 1.5-5s: ' + gaps);

    // Unrelated file change: stamps move for that file only; the preview DOM and scroll stay untouched.
    fs.writeFileSync(path.join(project, 'other.txt'), 'unrelated, changed and longer');
    const afterOther = await probe();
    assert.equal(afterOther[0], before[0]);
    assert.notEqual(afterOther[1], before[1]);
    const mark = (await snapshot()).probes;
    await until(() => ev(`window.__probes.length>=${mark + 2}`), 'probes after unrelated change', LIVE);
    const unchanged = await snapshot();
    assert.ok(unchanged.same, 'preview DOM node is kept for an unrelated change');
    assert.ok(Math.abs(unchanged.top - state0.top) <= 1, `scroll kept: ${state0.top} -> ${unchanged.top}`);

    // New folder appears in the tree without pressing refresh.
    fs.mkdirSync(path.join(project, 'fresh-folder'));
    await until(() => ev(`!!document.querySelector('#viewerTree button[title="fresh-folder"]')`), 'new folder listed live', LIVE);

    // Current file change updates the preview and keeps the reading position.
    fs.appendFileSync(path.join(project, 'note.txt'), '\nLIVE_MARKER_APPENDED');
    await until(() => ev('document.getElementById("viewerPreview").textContent.includes("LIVE_MARKER_APPENDED")'), 'current file refreshed live', LIVE);
    const refreshed = await ev(`(() => { const p = document.getElementById('viewerPreview');
      const s = [p, ...p.querySelectorAll('*')].find(el => el.scrollHeight > el.clientHeight + 50); return s.scrollTop; })()`);
    assert.ok(Math.abs(refreshed - state0.top) <= 2, `scroll kept after live refresh: ${state0.top} -> ${refreshed}`);

    // Closing the viewer stops probing.
    await ev('document.getElementById("viewerClose").click()');
    await until(() => ev('document.getElementById("workspaceViewer").hidden'), 'viewer closed', LIVE);
    await sleep(1500); // let an in-flight probe settle
    const closedAt = await ev('window.__probes.length');
    await sleep(12000); // more than two maximum idle intervals
    assert.equal(await ev('window.__probes.length'), closedAt, 'viewer-probe stops after closing');
    console.log('viewer live UI test passed');
  } finally {
    if (cdp) {
      // Shut down only this test's isolated core so it releases its database before cleanup.
      await cdp.eval("rpc('runtime.shutdown_all',{confirmed:true})", 2000).catch(() => {});
      cdp.close();
    }
    if (child.exitCode === null) child.kill();
    if (child.exitCode === null) await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(3000)]);
    child.stderr.destroy();
    await sleep(300);
    if (path.resolve(temp).startsWith(path.resolve(os.tmpdir()) + path.sep)) {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); break; }
        catch (error) {
          if (attempt === 7) console.warn('Temporary test files are still in use:', error.message);
          else await sleep(500);
        }
      }
    }
  }
}

run().catch(error => { console.error(error); process.exit(1); });
