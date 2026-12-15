const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { until, portNumber, connect } = require('./benchmark.cjs');

async function run() {
  const root = path.resolve(__dirname, '../../..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-gemini-installer-'));
  const dir = path.join(temp,'.gemini','tmp','demo');
  const saved = path.join(dir,'chats','session-valid.jsonl');
  const id = randomUUID();
  const contents = [JSON.stringify({sessionId:id}),JSON.stringify({type:'user',content:[{text:'previous task'}]})].join('\n');
  fs.mkdirSync(path.dirname(saved),{recursive:true});
  fs.writeFileSync(path.join(dir,'.project_root'),temp);
  fs.writeFileSync(saved,contents);
  const port = await portNumber();
  const child = spawn(process.env.WINCMUX_VIEWER_TEST_EXE || path.join(root, 'apps/desktop-tauri/src-tauri/target/release/wincmux-tauri.exe'), ['--benchmark-hidden'], {
    windowsHide: true, stdio: 'ignore', env: {
      ...process.env, GEMINI_CLI_HOME:temp, WINCMUX_TAURI_DATA_DIR: path.join(temp, 'data'),
      WINCMUX_TAURI_PIPE: '\\\\.\\pipe\\wincmux-gemini-installer-' + randomUUID(),
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling`
    }
  });
  let cdp;
  try {
    cdp = await connect(port, child);
    const ready = () => until(() => cdp.eval('typeof state!=="undefined" && state.bootstrapReady===true && Boolean(window.wincmuxLaunchProfiles)'), 'launcher bootstrap');
    await ready();
    const ws = await cdp.eval(`rpc('workspace.create',${JSON.stringify({ name: 'Launcher preview', path: temp, backend: 'custom' })})`);
    await cdp.eval(`loadWorkspaces().then(()=>switchWorkspace(${JSON.stringify(ws.workspace.id)}))`);
    await until(() => cdp.eval('state.paneViews.size>0 && document.querySelectorAll(".launch-profile-card[data-profile-id]").length===4'), 'default launch cards');
    const workspace_id = ws.workspace.id;
    const result = await cdp.eval("rpc('conversation.list',"+JSON.stringify({workspace_id,refresh:true})+")");
    assert.equal(result.items.some(row=>row.provider==='gemini'),false);
    for (const [method,params] of [
      ['agent.launch_status',{}], ['workspace.hooks.ensure',{}],
      ['conversation.resolve',{id}], ['session.run',{cmd:'Gemini.cmd'}]
    ]) {
      const error = await cdp.eval("rpc("+JSON.stringify(method)+","+JSON.stringify({workspace_id,provider:'gemini',...params})+").then(()=>'',String)");
      assert.match(error,/disabled/,method);
    }
    assert.equal(await cdp.eval("rpc('agent.hook_setup',{}).then(x => Boolean(x.configs.gemini))"),false);
    assert.equal(await cdp.eval("document.querySelector('[data-profile-id=gemini]') === null"),true);
    assert.equal(await cdp.eval("window.wincmuxHookRegistration.promptForLaunch(selectedWorkspace(),'gemini')"),"cancel");
    assert.equal(await cdp.eval("window.wincmuxHookRegistration.prepareLocal(state.selectedPaneId, selectedWorkspace(), 'gemini', 'gemini').then(()=>false,()=>true)"),true);
    assert.equal(await cdp.eval("document.querySelector('#localInstallDialog[open]') === null"),true);
    assert.equal(fs.existsSync(path.join(temp,'.gemini','settings.json')),false);
    assert.equal(fs.readFileSync(saved,'utf8'),contents);
    // Simulate a clean machine without uninstalling the host's real Cursor.
    await cdp.eval(`(() => {
      const realRpc = rpc;
      rpc = (method, params) => method === 'agent.launch_status' && params.provider === 'cursor-agent'
        ? Promise.resolve({installed:false, dependency:'cursor-agent', can_run:true, command:"irm 'https://cursor.com/install?win32=true' | iex"})
        : realRpc(method, params);
      document.querySelector('[data-profile-id="cursor-agent"]').click();
    })()`);
    await until(() => cdp.eval("document.getElementById('localInstallDialog').open"), 'Cursor installation guide');
    assert.match(await cdp.eval("document.getElementById('localInstallTitle').textContent"), /Cursor/);
    assert.match(await cdp.eval("document.getElementById('localInstallCommand').value"), /cursor\.com\/install/);
    await cdp.eval("document.getElementById('localInstallCancel').click()");
    console.log('Cursor installation guide verified.');
    console.log('Gemini launcher, hook registration and installation disabled.');
  } finally {
    if (cdp) { await cdp.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(() => {}); cdp.close(); }
    if (child.exitCode === null) child.kill();
  }
}
run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
