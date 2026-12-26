const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { until, portNumber, connect } = require('./benchmark.cjs');

async function run() {
  const root = path.resolve(__dirname, '../../..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-launchers-'));
  const port = await portNumber();
  const child = spawn(process.env.WINCMUX_VIEWER_TEST_EXE || path.join(root, 'apps/desktop-tauri/src-tauri/target/release/wincmux-tauri.exe'), ['--benchmark-hidden'], {
    windowsHide: true, stdio: 'ignore', env: {
      ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp, 'data'),
      WINCMUX_TAURI_PIPE: '\\\\.\\pipe\\wincmux-launchers-' + randomUUID(),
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
    const get = () => cdp.eval('window.wincmuxLaunchProfiles.getAll()');
    assert.deepEqual((await get()).items.map(p => p.command), ['claude', 'codex', 'cursor-agent', 'powershell.exe']);
    assert.equal(await cdp.eval('document.querySelector(".launch-profile-card[data-profile-id=gemini]") === null'), true, 'Gemini is unavailable');
    const artifacts = path.join(root, 'artifacts', 'launch-profiles');
    fs.mkdirSync(artifacts, { recursive: true });
    const capture = async name => {
      const result = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(artifacts, name), Buffer.from(result.data, 'base64'));
    };
    await capture('empty-pane.png');
    if (process.argv.includes('--capture-readme')) {
      for (const lang of ['ko', 'en']) {
        await cdp.eval(`wincmuxI18n.setLanguage('${lang}', false)`);
        const clip = await cdp.eval(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
          const overlay=state.paneViews.get(state.selectedPaneId).overlayEl;
          const rect=selector=>overlay.querySelector(selector).getBoundingClientRect();
          const title=rect('.pane-terminal-overlay-title');
          const tools=rect('.launch-tool-strip');
          const command=rect('.pane-terminal-overlay-command');
          resolve({x:tools.left-28,y:title.top-24,width:tools.width+56,height:command.bottom-title.top+48,scale:1});
        })))`);
        const shot = await cdp.request('Page.captureScreenshot', { format: 'png', clip });
        fs.writeFileSync(path.join(artifacts, 'launcher-'+lang+'.png'), Buffer.from(shot.data, 'base64'));
      }
      return;
    }
    const start = await cdp.eval(`(() => {
      const host = state.paneViews.get(state.selectedPaneId).overlayLaunchEl;
      const strip = host.querySelector(".launch-tool-strip");
      const cards = [...strip.querySelectorAll(".launch-profile-card")];
      const toolbar = document.querySelector(".panel-center > .toolbar");
      return {
        names: cards.filter(card => {
          const label = card.querySelector(".launch-profile-name");
          return label.offsetHeight > 10 && label.scrollWidth <= label.clientWidth &&
            getComputedStyle(label).clipPath === "none";
        }).length,
        rows: new Set(cards.map(card => card.getBoundingClientRect().top)).size,
        stripOverflow: strip.scrollWidth - strip.clientWidth,
        toolbarOverflow: toolbar.scrollWidth - toolbar.clientWidth
      };
    })()`);
    assert.deepEqual(start, { names: 4, rows: 1, stripOverflow: 0, toolbarOverflow: 0 });
    await cdp.eval(`(() => {
      const view = state.paneViews.get(state.selectedPaneId);
      setPaneOverlay(view, "dormant", "Restore available", "powershell.exe", "Restore");
    })()`);
    for (const width of [640, 340, 240, 180]) {
      const layout = await cdp.eval(`(() => {
        const host = state.paneViews.get(state.selectedPaneId).overlayLaunchEl;
        host.style.width = ${width} + "px";
        const strip = host.querySelector(".launch-tool-strip");
        const style = getComputedStyle(strip);
        const bounds = strip.getBoundingClientRect();
        const kids = [...strip.children], rects = kids.map(item => item.getBoundingClientRect());
        const avail = strip.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        // Greedy wrap expected from the measured widths and the 8px gap.
        const expected = []; let x = 0, row = 0;
        rects.forEach((r, i) => { if (i && x + 8 + r.width > avail + 0.5) { row++; x = 0; } else if (i) x += 8; expected.push(row); x += r.width; });
        const actual = []; rects.forEach((r, i) => actual.push(i && r.top <= rects[i - 1].top + 1 ? actual[i - 1] : (i ? actual[i - 1] + 1 : 0)));
        const firstRow = rects.filter((item, i) => actual[i] === 0);
        const compact = [...strip.querySelectorAll('[data-compact="true"]')];
        const sizes = compact.map(card => { const r = card.getBoundingClientRect(), svg = card.querySelector("svg").getBoundingClientRect(), name = card.querySelector(".launch-profile-name").getBoundingClientRect(); return { w: r.width, h: r.height, icon: svg.width, nameVisible: name.width > 2 || name.height > 2 }; });
        const badges = [...strip.querySelectorAll(".launch-default-badge")].map(badge => {
          const card = badge.closest(".launch-profile-card"), b = badge.getBoundingClientRect(), i = card.querySelector("svg").getBoundingClientRect();
          const trigger = card.parentElement.querySelector(".account-trigger")?.getBoundingClientRect();
          const hit = (p, q) => p.left < q.right && p.right > q.left && p.top < q.bottom && p.bottom > q.top;
          return hit(b, i) || (trigger ? hit(b, trigger) : false);
        });
        return {
          count: firstRow.length, wrap: JSON.stringify(expected) === JSON.stringify(actual), expected, actual,
          contained: rects.every(item => item.left >= bounds.left - 0.5 && item.right <= bounds.right + 0.5),
          gaps: firstRow.slice(1).map((item, index) => item.left - firstRow[index].right), sizes, badgeOverlap: badges.some(Boolean)
        };
      })()`);
      assert.ok(layout.wrap, 'launch tools wrap by measured width: ' + JSON.stringify(layout));
      assert.ok(layout.contained && layout.gaps.every(gap => Math.abs(gap - 8) < 1), JSON.stringify(layout));
      assert.equal(layout.sizes.length, 4, 'four built-in icon-only tools');
      assert.ok(layout.sizes.every(item => item.w === 44 && item.h === 44 && item.icon >= 20 && item.icon <= 24 && !item.nameVisible), JSON.stringify(layout.sizes));
      assert.equal(layout.badgeOverlap, false, 'default star never overlaps the icon or profile arrow');
      if (width === 640) assert.equal(layout.count, 4, 'four tools share one row at 640px');
      if (width === 180) assert.ok(layout.count <= 2, 'tools wrap at 180px');
      if (width === 340) await capture('dormant-pane-340.png');
    }
    // Hover and keyboard focus reveal the hidden name and target; the accessible name stays complete.
    const hint = await cdp.eval(`(() => {
      const host = state.paneViews.get(state.selectedPaneId).overlayLaunchEl;
      const card = host.querySelector('.launch-profile-card[data-profile-id=powershell]');
      const label = host.querySelector('.launch-section-heading > span:first-child'), base = label.textContent;
      card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      const hover = label.textContent;
      card.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      const reset = label.textContent;
      card.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); const focus = label.textContent;
      card.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
      return { base, hover, reset, focus, after: label.textContent, aria: card.getAttribute('aria-label'), title: card.title };
    })()`);
    assert.ok(hint.hover.includes('PowerShell') && hint.hover.includes('powershell.exe'), JSON.stringify(hint));
    assert.equal(hint.reset, hint.base);
    assert.ok(hint.focus.includes('powershell.exe') && hint.after === hint.base, JSON.stringify(hint));
    assert.ok(hint.aria.includes('PowerShell') && hint.aria.includes('powershell.exe') && hint.title === hint.aria, JSON.stringify(hint));
    await cdp.eval(`(() => {
      const view = state.paneViews.get(state.selectedPaneId);
      view.overlayLaunchEl.style.removeProperty("width");
      setPaneOverlay(view, "empty", "", "");
    })()`);
    await cdp.eval('document.getElementById("launchSettingsBtn").click()');
    assert.equal(await cdp.eval('document.getElementById("launchSettingsDialog").open'), true);
    const action = name => cdp.eval(`document.querySelector('#launchSettingsDialog [data-action="${name}"]').click()`);
    const fill = async (name, command, icon = 'terminal') => cdp.eval(`(() => {
      const f=document.querySelector('#launchSettingsDialog form');
      f.elements.name.value=${JSON.stringify(name)}; f.elements.command.value=${JSON.stringify(command)};
      f.elements.icon.value=${JSON.stringify(icon)};
      f.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await action('add'); await action('save');
    assert.equal(await cdp.eval('document.querySelector(".launch-settings-error").hidden'), false);
    assert.equal((await get()).items.length, 4, 'invalid add is not persisted');
    const command = "Write-Output 'LAUNCH_PROFILE_OK 한글'; Write-Output (Get-Location).Path";
    await fill('프로젝트 셸', command, 'bolt');
    await cdp.eval(`(() => {const c=document.querySelector('#launchSettingsDialog [name="defaultProfile"]');c.checked=true;c.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await action('save');
    let config = await get();
    const custom = config.items.find(p => p.name === '프로젝트 셸');
    assert.ok(custom); assert.equal(config.defaultId, custom.id);
    assert.equal(await cdp.eval('document.querySelectorAll(".launch-profile-card[data-profile-id]").length'), 5);
    await cdp.eval('window.wincmuxLaunchProfiles.openSettings()');
    await cdp.eval(`([...document.querySelectorAll('.launch-settings-row')].find(b=>b.textContent.includes('프로젝트 셸'))).click()`);
    await fill('나의 프로젝트 셸', command, 'powershell');
    await action('up'); await capture('settings.png'); await action('save');
    config = await get();
    assert.equal(config.items[3].id, custom.id);
    assert.equal(config.items[3].icon, 'powershell');
    await cdp.eval('window.wincmuxLaunchProfiles.openSettings()');
    await cdp.eval(`([...document.querySelectorAll('.launch-settings-row')].find(b=>b.textContent.includes('Claude Code'))).click()`);
    await action('delete'); await action('cancel');
    assert.equal((await get()).items.length, 5, 'cancel retains the removed item');
    await cdp.eval('window.wincmuxLaunchProfiles.openSettings()');
    await cdp.eval(`([...document.querySelectorAll('.launch-settings-row')].find(b=>b.textContent.includes('Claude Code'))).click()`);
    await action('delete'); await action('save');
    assert.ok(!(await get()).items.some(p => p.id === 'claude'));
    const saved = await get();
    await cdp.eval(`(() => {
      window.__launcherReloadMarker = true;
      const oldPresets = state.quickPresets.filter(preset =>
        ["claude", "codex"].includes(preset.assistant) && preset.id !== "codex-dangerous");
      oldPresets.push({ assistant: "claude", id: "saved-before-upgrade", label: "My Claude", template: "claude --model sonnet" });
      localStorage.setItem(STORAGE_KEYS.quickPresets, JSON.stringify(oldPresets));
      localStorage.setItem(STORAGE_KEYS.quickPresetSeedVersion, "3");
    })()`);
    await cdp.request('Page.reload');
    await until(()=>cdp.eval('window.__launcherReloadMarker!==true && typeof state!=="undefined" && state.bootstrapReady===true && Boolean(window.wincmuxLaunchProfiles)').catch(()=>false),'new launcher document after reload');
    await until(() => cdp.eval('document.querySelectorAll(".launch-profile-card[data-profile-id]").length===4'), 'cards after reload');
    assert.deepEqual(await get(), saved);
    assert.equal(await cdp.eval('state.quickPresets.some(preset => preset.id === "codex-dangerous")'), false);
    assert.equal(await cdp.eval('state.quickPresets.find(preset => preset.id === "saved-before-upgrade").template'), 'claude --model sonnet');
    await cdp.eval(`startSessionForPane(state.selectedPaneId)`);
    assert.equal(await cdp.eval('document.activeElement.dataset.profileId'), custom.id, 'start selects the configured default');
    await cdp.eval(`(() => {const b=[...document.querySelectorAll('.launch-profile-card')].find(b=>b.dataset.profileId===${JSON.stringify(custom.id)});b.click();b.click();})()`);
    const sessions = async () => (await cdp.eval(`rpc('session.list',{workspace_id:${JSON.stringify(ws.workspace.id)}})`)).sessions;
    await until(async () => (await sessions()).filter(s => s.status === 'running').length === 1, 'one launched shell');
    const sid = (await sessions()).find(s => s.status === 'running').id;
    await until(async () => {
      const tail = await cdp.eval(`rpc('session.tail',{session_id:${JSON.stringify(sid)}})`);
      return tail.output.includes('LAUNCH_PROFILE_OK 한글') && tail.output.includes(temp);
    }, 'saved Unicode command and project working directory');
    await cdp.eval('window.wincmuxLaunchProfiles.openSettings()');
    await fill('Claude Custom', 'claude --model sonnet', 'claude'); await action('save');
    assert.equal((await sessions()).find(s => s.status === 'running').id, sid, 'settings never restart a live shell');

    await until(() => cdp.eval(`(() => {
      const meta = state.paneMeta.get(state.selectedPaneId);
      const view = state.paneViews.get(state.selectedPaneId);
      if (view?.sessionId !== ${JSON.stringify(sid)} || meta?.shellComposer.panel.hidden) return false;
      if (structureRefreshTimer || window.__quickTestPane?.meta !== meta) {
        window.__quickTestPane = { meta, since: performance.now() };
      }
      return performance.now() - window.__quickTestPane.since > 500;
    })()`), 'active shell attached and pane structure refreshed');
    await cdp.eval(`state.paneMeta.get(state.selectedPaneId).quickBtn.click()`);
    const quick = (expression) => cdp.eval(`(() => {
      const panel = document.querySelector(".quickcmd-popover.open");
      const el = selector => panel.querySelector(selector);
      return ${expression};
    })()`);
    assert.deepEqual(await quick('[...panel.querySelectorAll(".quickcmd-tools button")].map(card => card.title)'),
      ['Claude Code', 'Codex', 'Cursor', 'PowerShell']);
    assert.equal(await quick('el(".quickcmd-editor").hidden'), true);
    assert.equal(await quick('el(".quickcmd-preview").value'), 'codex');
    await quick('el("[data-icon=powershell]").click()');
    assert.equal(await quick('el(".quickcmd-preview").value'), 'powershell.exe');
    await quick('el(".quickcmd-titlebar [aria-controls]").click()');
    const presetCommand = "Write-Output (173*29)";
    const createQuickPreset = (label, command) => quick(`(() => {
      el(".quickcmd-input").value = ${JSON.stringify(label)};
      el(".quickcmd-template").value = ${JSON.stringify(command)};
      el(".quickcmd-editor .quickcmd-manage-actions button:first-child").click();
    })()`);
    await createQuickPreset('Calculation', 'Write-Output ({{number}}*29)');
    assert.equal(await quick('el(".quickcmd-run").disabled'), true);
    await quick(`(() => {
      const param = el(".quickcmd-params input");
      param.value = "173";
      param.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    assert.equal(await quick('el(".quickcmd-preview").value'), presetCommand);
    await quick('el(".quickcmd-titlebar [aria-controls]").click()');
    await cdp.eval('window.wincmuxI18n.setLanguage("ko", false)');
    assert.equal(await quick('el(".quickcmd-run").textContent'), '실행');
    const panelBounds = await quick(`(() => {
      const bounds = panel.getBoundingClientRect();
      return bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
    })()`);
    assert.equal(panelBounds, true);
    await capture('quick-command.png');
    assert.equal(await quick(`(() => {
      const width = panel.style.width;
      try {
        panel.style.width = "220px";
        const strip = el(".quickcmd-tools").getBoundingClientRect();
        const cards = [...panel.querySelectorAll(".quickcmd-tools button")].map(card => card.getBoundingClientRect());
        return cards[2].top > cards[0].top && cards.every(card => card.left >= strip.left && card.right <= strip.right);
      } finally {
        panel.style.width = width;
      }
    })()`), true, 'tool cards wrap within a narrow Quick command panel');
    await quick('el(".quickcmd-run").click()');
    await until(async () => {
      const tail = await cdp.eval(`rpc('session.tail',{session_id:${JSON.stringify(sid)}})`);
      return tail.output.includes('5017');
    }, 'saved Quick command runs in the active shell');
    await until(() => cdp.eval('!document.querySelector(".quickcmd-popover.open")'), 'Quick command closes after sending');
    assert.ok(await cdp.eval(`JSON.parse(localStorage.getItem(STORAGE_KEYS.quickPresets)).some(preset =>
      preset.assistant === "powershell" && preset.label === "Calculation" && preset.template.includes("{{number}}"))`));
    console.log(JSON.stringify({ defaultCards: 4, create: true, update: true, delete: true, cancel: true, reordered: true, reload: true, defaultSelection: true, exactCommand: true, workingDirectory: true, doubleClickGuard: true, liveSessionPreserved: true, quickCommand: true, artifacts }, null, 2));
  } finally {
    if (cdp) { await cdp.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(() => {}); cdp.close(); }
    if (child.exitCode === null) child.kill();
  }
}
run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
