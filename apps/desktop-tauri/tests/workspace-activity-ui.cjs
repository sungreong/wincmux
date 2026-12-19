const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, portNumber, connect } = require("./benchmark.cjs");

async function run() {
  const executable = process.env.WINCMUX_ACTIVITY_TEST_EXE || path.resolve(__dirname, "../src-tauri/target/release/wincmux-tauri.exe");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-activity-"));
  const port = await portNumber();
  const child = spawn(executable, ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
    ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"),
    WINCMUX_TAURI_PIPE: "\\\\.\\pipe\\wincmux-activity-" + randomUUID(),
    WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1"
  } });
  let main, remote, localSession;
  let relay;
  const links = new Set();
  async function shot(page, name) {
    const { data } = await page.request("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(temp, name + ".png"), Buffer.from(data, "base64"));
  }
  async function verifyNarrow(page, name) {
    await page.request("Emulation.setDeviceMetricsOverride", { width: 1100, height: 740, deviceScaleFactor: 1, mobile: false });
    try {
      assert.ok(await page.eval("document.documentElement.scrollWidth <= innerWidth && document.querySelector('#activityList').clientWidth > 0 && document.querySelector('#activityList').scrollWidth <= document.querySelector('#activityList').clientWidth"), "narrow activity panel has no horizontal overflow");
      await shot(page, name + "-narrow");
    } finally {
      await page.request("Emulation.clearDeviceMetricsOverride");
    }
  }
  async function verifyHiddenRemote(page, sid, state, original, picture) {
    const row = "[...document.querySelectorAll('#activityList [data-activity-id]')].find(b=>JSON.parse(b.dataset.activityId)[2]===" + JSON.stringify(sid) + ")";
    await page.eval(row + ".click()");
    await until(() => page.eval("!!document.activeElement.closest('.pane')"), "activity selects terminal");
    await page.eval("window.activityTestPane=document.activeElement.closest('.pane'); activityTestPane.querySelector('[data-action=hidePane]').click(); document.querySelector('#paneGroupTabs > button:last-child').click(); document.querySelector('#newTerminal').click()");
    await until(() => page.eval("!!document.activeElement.closest('.pane') && document.activeElement.closest('.pane')!==activityTestPane"), "other group shell");
    await page.eval("if (!document.querySelector('#workspaceAlertDialog').open) document.querySelector('#workspaceAlerts').click()");
    await page.eval(row + ".click()");
    await until(() => page.eval("document.activeElement.closest('.pane')===activityTestPane && !activityTestPane.closest('[hidden]')"), "hidden session restored across groups");
    const location = await page.eval("document.querySelector('#workspaceContext').textContent");
    if (picture.includes("ssh")) assert.match(location, /SSH [^·]+ · /);
    if (picture.includes("docker")) assert.match(location, /Docker [^·]+ · /);
    assert.ok(await page.eval("!!document.querySelector('#environmentTabs [aria-pressed=true] .activity-badge[data-state=" + state + "]')"));
    assert.ok(await page.eval("!!document.querySelector('#paneGroupTabs [aria-pressed=true] .activity-badge[data-state=" + state + "]')"));
    await shot(page, picture + "-focus");
    const marker = "focus-" + randomUUID().slice(0, 8);
    async function sendReport(message) {
      const cmd = "printf '\\033]7501;state=" + state + ":msg=" + Buffer.from(message).toString("base64") + "\\007'";
      await page.request("Input.insertText", { text: cmd });
      await page.request("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await page.request("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await page.eval("if (!document.querySelector('#workspaceAlertDialog').open) document.querySelector('#workspaceAlerts').click()");
      await until(() => page.eval(row + "?.textContent.includes(" + JSON.stringify(message) + ")"), "keyboard report reaches restored session");
    }
    await sendReport(marker);
    assert.equal(await page.eval("[...document.querySelectorAll('#activityList [data-activity-id]')].filter(b=>b.textContent.includes(" + JSON.stringify(marker) + ")).length"), 1);
    await page.eval(row + ".click()");
    await until(() => page.eval("document.activeElement.closest('.pane')===activityTestPane"), "focus before restoring original report");
    await sendReport(original);
  }
  try {
    main = await connect(port, child);
    await until(() => main.eval('typeof state !== "undefined" && state.bootstrapReady'), "workspace bootstrap");
    const { workspace } = await main.eval("rpc('workspace.create'," + JSON.stringify({ name: "Activity 검증", path: temp, backend: "custom" }) + ")");
    await main.eval("loadWorkspaces().then(()=>switchWorkspace(" + JSON.stringify(workspace.id) + "))");
    const pane = await main.eval("state.selectedPaneId || state.paneViews.keys().next().value");
    const script = path.join(temp, "status.cjs");
    const receipt = path.join(temp, "input.txt");
    fs.writeFileSync(script, 'process.stdout.write("\\x1b]7501;state=blocked:msg=QXBwcm92ZT8=\\x07"); process.stdin.setRawMode(true); process.stdin.on("data", data=>require("node:fs").appendFileSync(' + JSON.stringify(receipt) + ', data));');
    const id = await main.eval("startSessionForPane(" + JSON.stringify(pane) + "," + JSON.stringify({ force: true, cmd: process.execPath, args: [script], cwd: temp, focusTerm: false }) + ")");
    localSession = id;
    await until(() => main.eval("state.agentStates.get(" + JSON.stringify(id) + ")?.state === 'blocked'"), "actual local PTY report");
    await main.eval("if(state.rightCollapsed) toggleNotificationPanel(); document.querySelector('#activityPicker button').click()");
    await until(() => main.eval("document.querySelector('#activityList button')?.textContent.includes('Approve?')"), "status reason in activity list");
    const duplicate = await main.eval(`(() => {
      const panel = document.querySelector("#activityList");
      const row = panel.querySelector("button");
      row.focus();
      const observer = new MutationObserver(() => {});
      observer.observe(panel, { childList: true, subtree: true });
      for (let i = 0; i < 60; i++) {
        applyAgentState({ ...state.agentStates.get(${JSON.stringify(id)}) });
        window.refreshLocalActivity();
      }
      const changes = observer.takeRecords().length;
      observer.disconnect();
      return { changes, sameFocus: document.activeElement === row };
    })()`);
    assert.deepEqual(duplicate, { changes: 0, sameFocus: true });
    assert.ok(await main.eval("document.querySelector('#activityList').previousElementSibling.getBoundingClientRect().height < 65 && document.querySelector('#activityList').getBoundingClientRect().height > 100"), "toolbar fits controls and activity list receives the remaining height");
    assert.equal(await main.eval("document.querySelector('#workspaceList li.active .ws-title').getAttribute('aria-current')"), "true");
    assert.ok(await main.eval("!!document.querySelector('#workspaceList li.active .ws-agent-summary [data-state=blocked]')"));
    assert.equal(await main.eval("document.querySelector('#activityList .activity-message').textContent"), "Approve?");
    await shot(main, "local-activity");
    await verifyNarrow(main, "local-activity");
    await main.eval("document.querySelector('#activityList button').click()");
    assert.equal(await main.eval("state.agentStates.get(" + JSON.stringify(id) + ").state"), "blocked");
    await main.eval("splitPaneInternal(state.selectedPaneId,'horizontal',{autoStartIfMissing:false})");
    const group = await main.eval("rpc('group.create',{workspace_id:state.selectedWorkspaceId,name:'Activity verification'}).then(r=>r.group.id)");
    await main.eval("loadPaneGroups(state.selectedWorkspaceId)");
    await main.eval("movePaneToGroup(Object.keys(state.paneSessions).find(p=>state.paneSessions[p]===" + JSON.stringify(id) + ")," + JSON.stringify(group) + ")");
    assert.match(await main.eval("window.wincmuxActivity.summary(localGroupStates(" + JSON.stringify(group) + "))"), /1/);
    await main.eval("onHidePane(Object.keys(state.paneSessions).find(p=>state.paneSessions[p]===" + JSON.stringify(id) + "))");
    await main.eval("setWorkspaceSelectedGroup(defaultPaneGroup().id); renderGroupBar(); renderPaneSurface(true)");
    assert.ok(await main.eval("localTerminalRows(state.selectedWorkspaceId,null).some(r=>r.hidden && r.version===" + JSON.stringify(id) + ")"));
    const second = await main.eval("rpc('workspace.create'," + JSON.stringify({ name: "Other workspace", path: temp, backend: "custom" }) + ").then(r=>r.workspace.id)");
    await main.eval("loadWorkspaces().then(()=>switchWorkspace(" + JSON.stringify(second) + "))");
    assert.equal(await main.eval("agentWorkspaceSummary(state.selectedWorkspaceId)"), "");
    assert.ok(await main.eval("[...document.querySelectorAll('.ws-title')].find(b=>b.title==='Activity 검증')?.closest('li').querySelector('.ws-agent-summary')?.textContent.includes('1')"));
    await main.eval("switchWorkspace(" + JSON.stringify(workspace.id) + ")");
    await main.eval("if(state.rightCollapsed) toggleNotificationPanel(); document.querySelector('#activityPicker button').click(); window.refreshLocalActivity()");
    await main.eval("[...document.querySelectorAll('#activityList button')].find(b=>b.textContent.includes('Approve?')).click()");
    await until(() => main.eval("state.paneSessions[state.selectedPaneId]===" + JSON.stringify(id) + " && !localTerminalRows(state.selectedWorkspaceId,null).some(r=>r.hidden && r.version===" + JSON.stringify(id) + ")"), "hidden terminal restored and selected by session");
    await until(() => main.eval("document.activeElement?.classList.contains('xterm-helper-textarea') && state.paneViews.get(state.selectedPaneId)?.host.contains(document.activeElement) && state.paneViews.get(state.selectedPaneId)?.sessionId===" + JSON.stringify(id) + ""), "restored terminal keyboard focus");
    const inputMarker = "focus-" + randomUUID();
    await until(() => main.eval("document.hasFocus() && !state.paneViews.get(state.selectedPaneId)?.restoringSnapshot && !document.querySelector('#activityList').getClientRects().length"), "restored session accepts input");
    await main.request("Input.insertText", { text: inputMarker });
    await main.request("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await main.request("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await until(() => fs.existsSync(receipt) && fs.readFileSync(receipt, "utf8").includes(inputMarker), "keyboard input in original PTY");
    await shot(main, "local-focus");
    if (process.env.WINCMUX_ACTIVITY_CONTAINER) {
      await main.eval("window.__TAURI__.core.invoke('open_docker_workspace')");
      remote = await connect(port, child, target => target.url.includes("ssh-workspace.html"));
      const container = JSON.stringify(process.env.WINCMUX_ACTIVITY_CONTAINER);
      await until(() => remote.eval("[...(document.querySelector('#container')?.options || [])].some(o=>o.value===" + container + ")"), "Docker test container");
      await remote.eval("document.querySelector('#container').value=" + container + "; document.querySelector('#container').dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('#directory').value='/tmp'; document.querySelector('#targetForm').requestSubmit()");
      await until(() => remote.eval("!!document.querySelector('.pane .xterm-helper-textarea')"), "container shell");
      if (process.env.WINCMUX_ACTIVITY_NO_PYTHON === "1") {
        const health = await remote.eval("window.__TAURI__.core.invoke('ssh_workspace',{action:'hooks-status',params:{provider:'codex'}})");
        assert.equal(health.work_report_supported, false);
        await remote.eval("document.querySelector('#newCodex').click()");
        await until(() => remote.eval("document.querySelector('#remoteHookDialog').open"), "missing hook prompt");
        assert.match(await remote.eval("document.querySelector('#remoteHookState').textContent"), /Python 3/);
        await remote.eval("document.querySelector('#remoteHookCancel').click()");
      }
      await remote.eval("document.querySelector('.pane .xterm-helper-textarea').focus()");
      await remote.eval("if (!document.querySelector('#workspaceAlertDialog').open) document.querySelector('#workspaceAlerts').click(); document.querySelector('#activityPicker button').click()");
      await until(() => remote.eval("!!document.querySelector('#activityList button')"), "Docker activity entry");
      const rowKey = await remote.eval("document.querySelector('#activityList button').dataset.activityId");
      const terminalId = JSON.parse(rowKey)[2];
      await remote.eval("window.__TAURI__.core.invoke('ssh_workspace',{action:'terminal-input',params:" + JSON.stringify({ id: terminalId, text: "printf '\\033]7501;state=working:msg=RG9ja2Vy\\007'\r" }) + "})");
      await until(() => remote.eval("document.querySelector('#activityList button')?.textContent.includes('Docker') && !document.querySelector('#activityList details')"), "actual container PTY report");
      await shot(remote, "docker-activity");
      await verifyNarrow(remote, "docker-activity");
      await verifyHiddenRemote(remote, terminalId, "working", "Docker", "docker");
      await remote.eval("document.querySelector('#activityList').previousElementSibling.firstElementChild.click()");
      await until(() => remote.eval("document.querySelector('#activityList').textContent.includes('Approve?')"), "local session visible across windows");
      await remote.eval("[...document.querySelectorAll('#activityList button')].find(b=>b.textContent.includes('Approve?')).click()");
      await until(() => main.eval("document.hasFocus()"), "target window foreground");
      await main.eval("if(state.rightCollapsed) toggleNotificationPanel(); document.querySelector('#activityPicker button').click()");
      await until(() => main.eval("!document.querySelector('#activityList').previousElementSibling.lastElementChild.hidden"), "return target saved");
      await main.eval("document.querySelector('#activityList').previousElementSibling.lastElementChild.click()");
      await until(() => remote.eval("!!document.activeElement.closest('.pane') && !document.querySelector('#workspaceAlertDialog').matches(':modal')"), "return to Docker pane");
    }
    if (process.env.WINCMUX_ACTIVITY_SSH_PORT) {
      await main.eval("window.__TAURI__.core.invoke('open_ssh_workspace')");
      remote = await connect(port, child, target => target.url.includes("ssh-workspace.html") && !target.url.includes("docker"));
      await until(() => remote.eval("document.readyState === 'complete' && !!document.querySelector('#aliasHint')?.textContent"), "SSH form ready");
      const profile = { host: "127.0.0.1", user: process.env.WINCMUX_ACTIVITY_SSH_USER || "root", port: process.env.WINCMUX_ACTIVITY_SSH_PORT, identity: process.env.WINCMUX_ACTIVITY_SSH_KEY };
      if (process.env.WINCMUX_ACTIVITY_DROP_SSH === "1") {
        const upstreamPort = Number(profile.port);
        relay = net.createServer(client => {
          const upstream = net.connect(upstreamPort, "127.0.0.1");
          for (const socket of [client, upstream]) {
            links.add(socket);
            socket.on("error", () => socket.destroy());
            socket.on("close", () => links.delete(socket));
          }
          client.pipe(upstream).pipe(client);
        });
        await new Promise(resolve => relay.listen(0, "127.0.0.1", resolve));
        profile.port = relay.address().port;
      }
      await remote.eval("document.querySelector('#newSshMode').click(); for(const [key,value] of Object.entries(" + JSON.stringify(profile) + ")) document.getElementById(key).value=value; document.querySelector('#connectionForm').requestSubmit()");
      await until(() => remote.eval("document.querySelector('#authDialog').open || !document.querySelector('#workspace').hidden"), "SSH connection");
      if (await remote.eval("document.querySelector('#authDialog').open && !document.querySelector('#authFingerprint').hidden")) {
        const fingerprint = await remote.eval("document.querySelector('#authFingerprint').textContent");
        assert.ok(process.env.WINCMUX_ACTIVITY_SSH_FINGERPRINTS.split(" ").includes(fingerprint), "fixture SSH server identity");
        await remote.eval("document.querySelector('#authSubmit').click()");
      }
      await until(() => remote.eval("!!document.querySelector('.pane .xterm-helper-textarea')"), "SSH shell").catch(async error => {
        throw Error(error.message + " / " + await remote.eval("['connectFeedback','authMessage','notice','sshStatus'].map(id=>document.getElementById(id)?.textContent).join(' / ')"));
      });
      await remote.eval("if (!document.querySelector('#workspaceAlertDialog').open) document.querySelector('#workspaceAlerts').click(); document.querySelector('#activityPicker button').click()");
      await until(() => remote.eval("!!document.querySelector('#activityList button[data-activity-id]')"), "SSH activity row");
      const key = await remote.eval("document.querySelector('#activityList button').dataset.activityId");
      const sid = JSON.parse(key)[2];
      const input = { id: sid, text: "printf '\\033]7501;state=working:msg=U1NIIGFjdGl2ZQ==\\007'\r" };
      await remote.eval("window.__TAURI__.core.invoke('ssh_workspace',{action:'terminal-input',params:" + JSON.stringify(input) + "})");
      await until(() => remote.eval("document.querySelector('#activityList').textContent.includes('SSH active')"), "actual SSH activity");
      await shot(remote, "ssh-activity");
      await verifyNarrow(remote, "ssh-activity");
      await verifyHiddenRemote(remote, sid, "working", "SSH active", "ssh");
      await remote.eval("document.querySelector('#activityList button').click()");
      await until(() => remote.eval("!!document.activeElement.closest('.pane')"), "SSH pane focus");
      if (process.env.WINCMUX_ACTIVITY_SSH_CONTAINER) {
        const container = JSON.stringify(process.env.WINCMUX_ACTIVITY_SSH_CONTAINER);
        await remote.eval("document.querySelector('#dockerAttach').click()");
        await until(() => remote.eval("[...document.querySelector('#container').options].some(o=>o.value===" + container + ")"), "Docker list over SSH");
        const beforeAttach = await remote.eval("document.querySelectorAll('.pane .xterm-helper-textarea').length");
        await remote.eval("document.querySelector('#dockerDialog').close(); document.querySelector('#container').value=" + container + "; document.querySelector('#container').dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('#directory').value='/tmp'; document.querySelector('#targetForm').requestSubmit()");
        await until(() => remote.eval("document.querySelectorAll('.pane .xterm-helper-textarea').length > " + beforeAttach), "SSH Docker shell");
        await remote.eval("if (!document.querySelector('#workspaceAlertDialog').open) document.querySelector('#workspaceAlerts').click()");
        await until(() => remote.eval("!!document.querySelector('#activityList button[data-activity-id]')"), "remote Docker activity row");
        const nested = await remote.eval("JSON.parse(document.querySelector('#activityList button').dataset.activityId)[2]");
        assert.notEqual(nested, sid);
        const report = { id: nested, text: "printf '\\033]7501;state=blocked:msg=UmV2aWV3\\007'\r" };
        await remote.eval("window.__TAURI__.core.invoke('ssh_workspace',{action:'terminal-input',params:" + JSON.stringify(report) + "})");
        await until(() => remote.eval("document.querySelector('#activityList').textContent.includes('Review')"), "container activity over SSH");
        await shot(remote, "ssh-docker-activity");
        await verifyNarrow(remote, "ssh-docker-activity");
        await verifyHiddenRemote(remote, nested, "blocked", "Review", "ssh-docker");
        await main.eval("if(state.rightCollapsed) toggleNotificationPanel(); document.querySelector('#activityPicker button').click(); const scope=document.querySelector('#activityList').previousElementSibling.firstElementChild; if(scope.getAttribute('aria-pressed')!=='true')scope.click()");
        const target = "[...document.querySelectorAll('#activityList [data-activity-id]')].find(b=>JSON.parse(b.dataset.activityId)[2]===" + JSON.stringify(nested) + ")";
        await until(() => main.eval("!!" + target), "remote Docker session in local directory");
        await remote.eval("window.__TAURI__.core.invoke('focus_activity_window')");
        const minimizeFixture = [
          "Add-Type -Namespace Test -Name Window -MemberDefinition @'",
          '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();',
          '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint pid);',
          '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindowAsync(System.IntPtr window, int command);',
          '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr window);',
          "'@",
          "$h = [Test.Window]::GetForegroundWindow()",
          "[uint32]$owner = 0",
          "[void][Test.Window]::GetWindowThreadProcessId($h, [ref]$owner)",
          "if ($owner -ne " + child.pid + ") { throw 'foreground window is outside fixture' }",
          "[void][Test.Window]::ShowWindowAsync($h, 6)",
          "for ($i=0; $i -lt 30 -and ![Test.Window]::IsIconic($h); $i++) { Start-Sleep -Milliseconds 50 }",
          "if (![Test.Window]::IsIconic($h)) { throw 'test window did not minimize' }"
        ].join("\n");
        execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", minimizeFixture], { windowsHide: true });
        for (let trip = 0; trip < 5; trip++) {
          await main.eval(target + ".click()");
          await until(() => remote.eval("document.hasFocus() && document.activeElement.closest('.pane')===activityTestPane"), "minimized SSH Docker window returns to target pane");
          await remote.eval("if (!document.querySelector('#workspaceAlertDialog').open) document.querySelector('#workspaceAlerts').click()");
          await until(() => remote.eval("!document.querySelector('#activityList').previousElementSibling.lastElementChild.hidden"), "source saved for return");
          await remote.eval("document.querySelector('#activityList').previousElementSibling.lastElementChild.click()");
          await until(() => main.eval("document.hasFocus() && state.paneViews.get(state.selectedPaneId)?.host.contains(document.activeElement) && state.paneSessions[state.selectedPaneId]===" + JSON.stringify(id)), "back to original Windows session");
          const returned = "return-" + randomUUID().slice(0, 8);
          await main.request("Input.insertText", {text: returned});
          await until(() => fs.readFileSync(receipt, "utf8").includes(returned), "returned PTY receives keyboard input");
          await main.eval("if(state.rightCollapsed) toggleNotificationPanel(); document.querySelector('#activityPicker button').click()");
        }
        await main.eval(target + ".click()");
        await until(() => remote.eval("document.hasFocus() && !document.querySelector('#workspaceAlertDialog').matches(':modal')"), "return test at remote target");
        await main.eval("rpc('session.close',{session_id:" + JSON.stringify(id) + "})");
        localSession = null;
        await until(() => main.eval("!state.agentStates.has(" + JSON.stringify(id) + ")"), "origin terminal closed");
        await remote.eval("if (!document.querySelector('#workspaceAlertDialog').open) document.querySelector('#workspaceAlerts').click(); document.querySelector('#activityList').previousElementSibling.lastElementChild.click()");
        await until(() => remote.eval("document.querySelector('#notice').textContent.includes(wincmuxI18n.t('Terminal is no longer available.'))"), "closed origin cannot redirect to a sibling").catch(async error => {
          throw Error(error.message + " / " + await remote.eval("JSON.stringify({notice:document.querySelector('#notice').textContent, dialog:document.querySelector('#workspaceAlertDialog').open, focused:document.hasFocus()})"));
        });
        if (process.env.WINCMUX_ACTIVITY_STOP_FIXTURE === "1") {
          const fixture = process.env.WINCMUX_ACTIVITY_SSH_CONTAINER;
          assert.equal(execFileSync("docker", ["inspect", "--format", "{{.Config.Labels.wincmux_activity_fixture}}", fixture], { encoding: "utf8" }).trim(), "disposable");
          execFileSync("docker", ["stop", "-t", "1", fixture], { windowsHide: true });
          await until(() => remote.eval("!!document.querySelector('.activity-recovery')"), "disconnected container recovery");
          await until(() => remote.eval("document.querySelector('.activity-recovery').textContent.includes(wincmuxI18n.t('Container is no longer running')) && document.querySelector('.activity-recovery').textContent.includes('Review')"), "last report and stopped container identified").catch(async error => {
            throw Error(error.message + " / " + await remote.eval("document.querySelector('.activity-recovery')?.textContent"));
          });
          assert.equal(await remote.eval("document.querySelector('#activityList').textContent.includes('Review')"), false);
          await remote.eval("document.querySelector('#activityList').previousElementSibling.firstElementChild.click()");
          await until(() => remote.eval("document.querySelector('#activityList').textContent.includes('SSH active')"), "SSH host stays active after container stop");
          await remote.eval("document.querySelector('#workspaceAlertDialog').close()");
          await shot(remote, "ssh-docker-disconnected");
          const oldName = execFileSync("docker", ["inspect", "--format", "{{.Name}}", fixture], {encoding:"utf8"}).trim().slice(1);
          const retired = oldName + "-old-" + randomUUID();
          execFileSync("docker", ["rename", fixture, retired]);
          let replacement;
          try {
            replacement = execFileSync("docker", ["run", "-d", "--name", oldName, "python:3.12-slim", "sleep", "60"], {encoding:"utf8"}).trim();
            const paneCount = await remote.eval("document.querySelectorAll('.pane').length");
            await remote.eval("document.querySelector('.activity-recovery button').click()");
            await until(() => remote.eval("!!document.querySelector('#notice').textContent.trim() && !document.querySelector('#newTerminal').disabled"), "old container target refused");
            assert.equal(await remote.eval("document.querySelectorAll('.pane').length"), paneCount);
          } finally {
            if (replacement) execFileSync("docker", ["rm","-f",replacement]);
            execFileSync("docker", ["rename",fixture,oldName]);
          }
        }
      }
      if (relay) {
        assert.ok(links.size >= 2);
        for (const socket of links) socket.destroy();
        await until(() => remote.eval("Array.from(document.querySelectorAll('.activity-recovery')).some(e=>e.textContent.includes('SSH active'))"), "last host activity retained after transport loss");
        await shot(remote, "ssh-disconnected");
        await remote.eval("document.querySelector('#disconnect').click()");
        await until(() => remote.eval("!document.querySelector('#setup').hidden && !document.querySelector('#connect').disabled"), "connection form restored");
        await remote.eval("document.querySelector('#newSshMode').click(); for(const [key,value] of Object.entries(" + JSON.stringify(profile) + ")) document.getElementById(key).value=value; document.querySelector('#connectionForm').requestSubmit()");
        await until(() => remote.eval("!!document.querySelector('.pane .xterm-helper-textarea')"), "new SSH session after reconnect");
        await remote.eval("if (!document.querySelector('#workspaceAlertDialog').open) document.querySelector('#workspaceAlerts').click(); document.querySelector('#activityPicker button').click()");
        await until(() => remote.eval("!!document.querySelector('#activityList [data-activity-id]')"), "new SSH activity row");
        assert.ok(await remote.eval("[...document.querySelectorAll('#activityList [data-activity-id]')].every(b=>JSON.parse(b.dataset.activityId)[2]!==" + JSON.stringify(sid) + ")"));
        assert.equal(await remote.eval("document.querySelector('#activityList').textContent.includes('SSH active')"), false);
      }
    }
    if (localSession) await main.eval("rpc('session.close',{session_id:" + JSON.stringify(id) + "})");
    localSession = null;
    await main.eval("if(state.rightCollapsed) toggleNotificationPanel(); document.querySelector('#activityPicker button').click()");
    await until(() => main.eval("![...document.querySelectorAll('#activityList [data-activity-id]')].some(b=>JSON.parse(b.dataset.activityId)[2]===" + JSON.stringify(id) + ")"), "closed session disappears from activity");
    console.log("Activity WebView checks passed; screenshots", temp);
  } finally {
    for (const socket of links) socket.destroy();
    relay?.close();
    if (main && localSession) await main.eval("rpc('session.close',{session_id:" + JSON.stringify(localSession) + "})").catch(() => {});
    if (main) await main.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(() => {});
    remote?.close();
    main?.close();
    child.kill();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
