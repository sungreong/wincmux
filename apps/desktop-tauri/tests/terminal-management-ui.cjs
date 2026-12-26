const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { connect, portNumber, until } = require('./benchmark.cjs');

async function screenshot(cdp, name) {
  if (!process.env.WINCMUX_TERMINAL_MANAGEMENT_SCREENSHOTS) return;
  const folder = process.env.WINCMUX_TERMINAL_MANAGEMENT_SCREENSHOTS;
  fs.mkdirSync(folder, { recursive: true });
  const { data } = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(path.join(folder, name + '.png'), Buffer.from(data, 'base64'));
}

async function arrangePanes(cdp, trigger, axis, count, preview) {
  await cdp.eval(`(() => {
    document.querySelector(${JSON.stringify(trigger)}).click();
    const dialog = document.querySelector('.pane-arrangement:modal');
    const radio = dialog.querySelector('[value=${axis}]');
    radio.click();
    const input = dialog.querySelector('input[type=number]');
    input.value = ${JSON.stringify(count)};
    input.dispatchEvent(new Event('input', { bubbles:true }));
  })()`);
  if (preview) {
    assert.equal(await cdp.eval("document.querySelector('.pane-arrangement-preview').textContent"), preview);
  }
  await cdp.eval("document.querySelector('.pane-arrangement:modal form').requestSubmit()");
  await until(async () => {
    const view = await cdp.eval(`(() => {
      const dialog = document.querySelector('.pane-arrangement:modal');
      return {open:!!dialog,error:dialog?.querySelector('[role=alert]:not([hidden])')?.textContent};
    })()`);
    if (view.error) throw Error(view.error);
    return !view.open;
  }, 'pane arrangement applied');
}

const measureGrid = selector => `(() => {
  const boxes = [...document.querySelectorAll(${JSON.stringify(selector)})].map(node => node.getBoundingClientRect());
  const sizes = field => boxes.map(box => Math.round(box[field]));
  const spread = field => Math.max(...sizes(field)) - Math.min(...sizes(field));
  return [new Set(sizes('top')).size,new Set(sizes('left')).size,spread('width'),spread('height')];
})()`;

async function verifyLocalGrid(cdp, directory) {
  await cdp.request('Emulation.setDeviceMetricsOverride', { width: 1520, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.eval(`(async () => {
    const workspace = state.selectedWorkspaceId;
    let id = leafPanes()[0].pane_id;
    for (let index=0; index<9; index++) {
      const result = await rpc('layout.split',{workspace_id:workspace,pane_id:id,direction:'horizontal'});
      id = result.pane_ids[1];
    }
    await loadPanes();
    paneApi.renderPaneSurface(true);
    globalThis.gridPaneId = id;
    globalThis.gridSessionId = await startSessionForPane(id,{cmd:'powershell.exe',args:['-NoLogo','-NoProfile'],cwd:${JSON.stringify(directory)},focusTerm:false});
    globalThis.gridTerm = state.paneViews.get(id).term;
  })()`);
  await arrangePanes(cdp, '#equalizePanesBtn', 'columns', '2', '5 × 2');
  let grid = await cdp.eval(measureGrid('#paneSurface .pane-leaf'));
  await screenshot(cdp, 'local-grid-five-rows-two-columns');
  assert.deepEqual(grid.slice(0,2), [5,2]);
  assert.ok(grid[2] <= 1 && grid[3] <= 1, '5×2 cells are the same size: ' + JSON.stringify(grid));
  await arrangePanes(cdp, '#equalizePanesBtn', 'rows', '2', '2 × 5');
  await cdp.eval('loadPanes().then(() => paneApi.renderPaneSurface(true))');
  grid = await cdp.eval(measureGrid('#paneSurface .pane-leaf'));
  assert.deepEqual(grid.slice(0,2), [2,5]);
  assert.ok(grid[2] <= 1 && grid[3] <= 1, '2×5 cells are the same size after reload: ' + JSON.stringify(grid));
  await arrangePanes(cdp, '#equalizePanesBtn', 'current', '');
  assert.deepEqual((await cdp.eval(measureGrid('#paneSurface .pane-leaf'))).slice(0,2), [2,5]);
  assert.equal(await cdp.eval('state.paneViews.get(gridPaneId).term === gridTerm && runningSessions().some(s=>s.id===gridSessionId)'), true);
  await cdp.eval("rpc('session.close',{session_id:gridSessionId})");
}

async function verifyLocal(cdp, directory) {
  await until(() => cdp.eval('typeof state !== "undefined" && state.bootstrapReady'), 'local workspace loaded');
  await cdp.eval(`globalThis.cleanupTestErrors = []; window.addEventListener('error', event => cleanupTestErrors.push(event.error?.stack ?? event.message));`);
  const { workspace } = await cdp.eval(`rpc('workspace.create', {name:'Terminal cleanup', path:${JSON.stringify(directory)}, backend:'custom'})`);
  await cdp.eval(`loadWorkspaces().then(() => switchWorkspace(${JSON.stringify(workspace.id)}))`);
  await cdp.eval("window.wincmuxI18n.setLanguage('en',false)");
  await require("./pane-menu-ui.cjs")(cdp, "local");
  const setup = await cdp.eval(`(async () => {
    const paint = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve,0)));
    const a = await splitPaneInternal(leafPanes()[0].pane_id, 'horizontal', {autoStartIfMissing:false});
    await paint();
    const b = await splitPaneInternal(a.second, 'horizontal', {autoStartIfMissing:false});
    await paint();
    const c = await splitPaneInternal(b.second, 'horizontal', {autoStartIfMissing:false});
    await paint();
    const ids = [a.first,b.first,c.first,c.second];
    const sessions = [];
    // Reproduce a UI refresh before session.list catches up with a new PTY.
    const originalLoad = loadSessions;
    let refreshes = 0;
    try {
      loadSessions = async (...args) => {
        if (ids.some(id => state.paneSessions[id] && !state.sessionsById.has(state.paneSessions[id]))) {
          refreshes++;
          paneApi.normalizePaneSessions();
          paneApi.refreshPaneBindings();
        }
        return originalLoad(...args);
      };
      for (const pane of ids.slice(0,3)) {
        sessions.push(await startSessionForPane(pane, {cmd:'powershell.exe', args:['-NoLogo','-NoProfile'], focusTerm:false}));
      }
    } finally {
      loadSessions = originalLoad;
    }
    if (!refreshes) throw new Error("Session refresh race was not exercised");
    if (!sessions.every((sid,i) => sid && state.paneSessions[ids[i]] === sid)) {
      throw new Error("Terminal sessions not bound before hiding");
    }
    await onHidePane(ids[2]);
    await paint();
    return {ids, sessions};
  })()`);
  await cdp.eval(`globalThis.cleanupIds = ${JSON.stringify(setup.ids)}; globalThis.cleanupSessions = ${JSON.stringify(setup.sessions)}`);
  assert.equal(await cdp.eval(`(() => {
    const pane = [...document.querySelectorAll(".pane-leaf")].find(node => node.clientWidth && node.clientWidth < 760);
    if (!pane) return false;
    const pins = window.wincmuxPaneHeader.pinnedIds();
    window.wincmuxPaneHeader.save([]);
    pane.querySelector(".pane-overflow-btn").click();
    const menu = document.querySelector(".pane-overflow-menu.open");
    const start = menu.querySelector('[data-shortcut="Ctrl+Alt+T"]');
    const result = !!start?.querySelector(".pane-btn-label")?.clientWidth &&
      !!start.querySelector(".pane-btn-shortcut")?.clientWidth && !!menu.querySelector(".quickcmd-toggle .pane-btn-label")?.clientWidth;
    closePaneOverflowMenus(null);
    window.wincmuxPaneHeader.save(pins);
    return result;
  })()`),true,"narrow pane preserves start and quick command labels");
  const stale = await cdp.eval(`rpc('layout.close_many', {workspace_id:state.selectedWorkspaceId, targets:[
    {id:cleanupIds[0],session_id:cleanupSessions[0],hidden:false},
    {id:cleanupIds[1],session_id:'different-session',hidden:false}
  ]}).catch(error=>String(error?.message ?? error))`);
  assert.match(stale, /terminal list changed/i);
  assert.equal(await cdp.eval('runningSessions().length'), 3, 'a stale selection does not close any terminal');
  await until(() => cdp.eval("localTerminalRows(state.selectedWorkspaceId,null).length===4"), "three visible terminals and one hidden terminal");
  const contextMenu = `(selector, keyboard = false) => {
    const target = document.querySelector(selector);
    const event = keyboard ? new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true})
      : new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:innerWidth-2,clientY:innerHeight-2});
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }`;
  assert.equal(await cdp.eval(`(${contextMenu})(` + JSON.stringify(`[data-pane-id="${setup.ids[0]}"] .pane-id`) + ', true)'), true);
  await cdp.eval('document.querySelector(".terminal-context-menu:popover-open button").click()');
  assert.equal(await cdp.eval(`document.querySelector('[data-pane-id="${setup.ids[0]}"] .pane-id').dataset.terminalFavorite`), 'true');
  await cdp.request('Emulation.setDeviceMetricsOverride', { width: 420, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const setupErrors = await cdp.eval('cleanupTestErrors.length');
  await cdp.eval(`(() => {
    const values = JSON.parse(localStorage.getItem('wincmux.terminal-management'));
    if (!values[cleanupSessions[0]]?.favorite) throw new Error('favorite was not saved');
    const timestamps = new Map(cleanupSessions.map((sid,index) => [sid,Date.now() - (3 - index) * 86400000]));
    timestamps.set(cleanupIds[3], 0);
    const get = terminalMetadata.get;
    terminalMetadata.get = id => timestamps.has(id) ? {...get(id),usedAt:timestamps.get(id)} : get(id);
  })()`);
  assert.equal(await cdp.eval(`(${contextMenu})('#groupBar .group-chip:nth-child(2)')`), true);
  assert.equal(await cdp.eval(`(() => {
    const r = document.querySelector('.terminal-context-menu:popover-open').getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  })()`), true, 'context menu fits near the window edge');
  await cdp.eval(`[...document.querySelectorAll('.terminal-context-menu button')].find(b=>b.textContent.includes('Close group')).click()`);
  const checks = (selector = '.terminal-management-row') => `[...document.querySelectorAll('${selector}')].map(row=>row.querySelector('input').checked)`;
  assert.deepEqual(await cdp.eval(checks()), [false,true,true,true]);
  await cdp.eval(`(() => {
    const dialog = document.querySelector('.terminal-management');
    const sort = dialog.querySelector('[aria-label="Sort terminals"]');
    sort.value='latest'; sort.dispatchEvent(new Event('change'));
  })()`);
  assert.deepEqual(await cdp.eval(checks()), [true,true,false,true]);
  assert.equal(await cdp.eval(`(() => {
    const dialog = document.querySelector('.terminal-management');
    return dialog.scrollWidth === dialog.clientWidth && dialog.getBoundingClientRect().width < innerWidth
      && [...dialog.querySelectorAll('.terminal-management-label')].every(row => row.scrollWidth <= row.clientWidth);
  })()`), true, 'narrow dialog fits its controls');
  await cdp.eval(`window.wincmuxI18n.setLanguage('ko',false);
    document.querySelector('.terminal-management-tools select').dispatchEvent(new Event('change'))`);
  assert.equal(await cdp.eval("document.getElementById('terminalManagementTitle').textContent"), '터미널 정리');
  await screenshot(cdp, 'local-terminal-management-420');
  await cdp.eval("window.wincmuxI18n.setLanguage('en',false)");
  await cdp.request('Emulation.setDeviceMetricsOverride', { width: 1040, height: 760, deviceScaleFactor: 1, mobile: false });
  await cdp.eval(`(() => {
    const dialog = document.querySelector('.terminal-management');
    dialog.querySelector('.terminal-management-row input').click();
    dialog.querySelector('[data-review]').click();
  })()`);
  assert.deepEqual(await cdp.eval(checks()), [true,true], 'review only shows the manually selected targets');
  await screenshot(cdp, 'local-terminal-close-review');
  await cdp.eval('document.querySelector(".terminal-management [data-confirm]").click()');
  await until(() => cdp.eval('!document.querySelector(".terminal-management").open'), 'selected local terminals closed');
  const after = await cdp.eval(`(async () => {
    const sessions = (await rpc('session.list',{workspace_id:state.selectedWorkspaceId})).sessions;
    return {running:cleanupSessions.map(id=>sessions.some(s=>s.id===id && s.status==='running')),
      panes:leafPanes().map(p=>p.pane_id), hidden:hiddenPanesForWorkspace().length};
  })()`);
  assert.deepEqual(after.running, [true,false,true]);
  assert.deepEqual(after.panes, [setup.ids[0]]);
  assert.equal(after.hidden, 1);
  await cdp.eval(`(async()=>{
    const workspace_id=state.selectedWorkspaceId;
    const {group}=await rpc("group.create",{workspace_id,name:"Review group"});
    globalThis.testGroupId=group.id;
    await rpc("session.group.set",{workspace_id,group_id:group.id,session_ids:[cleanupSessions[0]]});
    await loadPaneGroups(workspace_id);
    globalThis.openTestGroupAction=label=>{
      const chip=document.querySelector('[data-activity-group="'+testGroupId+'"]');
      chip.dispatchEvent(new KeyboardEvent("keydown",{key:"F10",shiftKey:true,bubbles:true,cancelable:true}));
      const item=[...document.querySelectorAll(".terminal-context-menu:popover-open button")].find(el=>el.textContent.includes(label));
      if(!item || item.disabled)throw Error("Missing group action "+label);
      item.click();
    };
    openTestGroupAction("Close all terminals in group");
  })()`);
  assert.deepEqual(await cdp.eval(checks()),[true],"explicit all includes favorites");
  await cdp.eval('document.querySelector(".terminal-management").close()');
  for(const confirm of [false,true]){
    await cdp.eval('openTestGroupAction("Delete group")');
    await until(()=>cdp.eval('!!document.querySelector("dialog.workspace-confirm[open]")'),"group delete confirmation");
    await cdp.eval(`document.querySelectorAll("dialog.workspace-confirm[open] button")[${Number(confirm)}].click()`);
    await until(()=>cdp.eval('!document.querySelector("dialog.workspace-confirm")'),"confirmation dismissed");
    if(!confirm)assert.equal(await cdp.eval("!!paneGroupById(testGroupId)"),true);
  }
  await until(()=>cdp.eval("!paneGroupById(testGroupId) && groupForSession(cleanupSessions[0]).id===defaultPaneGroup().id"),"return to Default");
  assert.equal(await cdp.eval("runningSessions().length"),2);
  assert.equal(await cdp.eval("hiddenPanesForWorkspace().length"),1);
  console.log("Group delete cancelled and confirmed without losing active or hidden terminals");
  await cdp.eval(`(() => {
    document.querySelector('.terminal-manage-trigger').click();
    for (const checkbox of document.querySelectorAll('.terminal-management-row input')) checkbox.click();
    document.querySelector('.terminal-management [data-review]').click();
    document.querySelector('.terminal-management [data-confirm]').click();
  })()`);
  await until(() => cdp.eval('!document.querySelector(".terminal-management").open'), 'all local terminals closed');
  assert.equal(await cdp.eval('leafPanes().length === 1 && !localTerminalSession(leafPanes()[0].pane_id) && hiddenPanesForWorkspace().length === 0'), true);
  assert.equal(await cdp.eval('runningSessions().length'), 0, 'no process launches from the empty workspace');
  assert.deepEqual(await cdp.eval(`cleanupTestErrors.slice(${setupErrors})`), [], 'terminal management does not raise a WebView error');
}

async function verifyDocker(main, port, child, name) {
  await main.eval('window.__TAURI__.core.invoke("open_docker_workspace")');
  const cdp = await connect(port, child, target => target.url.includes('ssh-workspace.html?mode=docker'));
  try {
    const fixture = await until(() => cdp.eval(`[...document.querySelectorAll('#container option')]
      .find(option => option.textContent.includes(${JSON.stringify(name)}))?.value`), 'Docker test container');
    await cdp.eval(`(() => {
      window.wincmuxI18n.setLanguage('en',false);
      document.getElementById('container').value = ${JSON.stringify(fixture)};
      document.getElementById('directory').value = '/tmp';
      document.getElementById('targetForm').dispatchEvent(new Event('submit',{cancelable:true}));
    })()`);
    await until(() => cdp.eval(`document.querySelectorAll('.pane').length===1 && !document.getElementById('newTerminal').disabled`), 'first Docker terminal');
    await cdp.eval(`globalThis.pickRemoteAction = label => {
      const item = [...document.querySelectorAll('.terminal-context-menu:popover-open button')].find(button => button.textContent === label);
      if (!item) throw new Error('Missing remote action: ' + label);
      item.click();
    }`);
    assert.equal(await cdp.eval('document.querySelector("#paneGroupTabs .terminal-manage-trigger")'), null);
    await cdp.eval(`(() => {
      const add = () => document.querySelector('#paneGroupTabs > button').click();
      add();
      add();
      document.querySelector('#paneGroupTabs .pane-group-tab:nth-child(3) [data-action=more]').click();
      pickRemoteAction('Rename group');
      const input = document.getElementById('renameRemoteTerminalName');
      input.value = 'Default';
      input.form.requestSubmit();
    })()`);
    assert.equal(await cdp.eval('document.getElementById("renameRemoteTerminalDialog").open && !document.getElementById("renameRemoteTerminalName").validity.valid'), true, 'duplicate group name is rejected');
    await cdp.eval(`(() => {
      const input = document.getElementById('renameRemoteTerminalName');
      input.value = 'Build and deployment staging';
      input.dispatchEvent(new Event('input'));
      input.form.requestSubmit();
      document.querySelector('#paneGroupTabs .pane-group-tab:nth-child(3) [data-action=more]').click();
      pickRemoteAction('Add favorite');
    })()`);
    assert.equal(await cdp.eval(`document.querySelector('#paneGroupTabs .pane-group-tab:nth-child(2) > button .environment-label').textContent`), 'Build and deployment staging');
    assert.equal(await cdp.eval(`document.querySelector('#paneGroupTabs .pane-group-tab:nth-child(2) > button').dataset.terminalFavorite`), 'true');
    await cdp.request('Emulation.setDeviceMetricsOverride', { width: 420, height: 720, deviceScaleFactor: 1, mobile: false });
    await cdp.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    await cdp.eval(`if (document.getElementById('workspaceSidebar').hidden) document.getElementById('workspaceSidebarToggle').click()`);
    const sidebar = await cdp.eval(`(() => {
      const environment = document.querySelector('.environment-tab');
      const group = document.querySelector('.pane-group-tab:nth-child(2)');
      const envButton = environment.firstElementChild;
      const envMore = environment.querySelector('[data-action=more]').getBoundingClientRect();
      const groupMore = group.querySelector('[data-action=more]').getBoundingClientRect();
      const close = environment.querySelector('.environment-close').getBoundingClientRect();
      const location = environment.querySelector('.environment-location');
      const path = location.textContent;
      location.textContent += '/a-long-workspace-folder-name-for-overflow-testing';
      const ellipsis = location.scrollWidth > location.clientWidth && getComputedStyle(location).textOverflow === 'ellipsis';
      location.textContent = path;
      return {
        labels: envButton.querySelector('.environment-label').textContent === 'tmp'
          && location.textContent.endsWith(' · /') && envButton.title === envButton.getAttribute('aria-label'),
        ellipsis,
        alignment: envMore.width === 32 && envMore.height === 32 && close.width === 32 && close.height === 32
          && groupMore.width === 32 && groupMore.height === 32 && close.right === groupMore.right && close.left === envMore.right
          && close.top === envMore.top,
        bounds: [environment,group].every(row => [...row.children].every(button => {
          const r = row.getBoundingClientRect(), b = button.getBoundingClientRect();
          return b.left >= r.left && b.right <= r.right && b.top >= r.top && b.bottom <= r.bottom;
        }))
      };
    })()`);
    await screenshot(cdp, 'docker-sidebar-420');
    assert.deepEqual(sidebar, {labels:true,ellipsis:true,alignment:true,bounds:true});
    await cdp.eval(`document.querySelector('#paneGroupTabs .pane-group-tab:nth-child(2) [data-action=more]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))`);
    assert.equal(await cdp.eval(`(() => {
      const trigger = document.querySelector('#paneGroupTabs .pane-group-tab:nth-child(2) [data-action=more]');
      const menu = document.querySelector('.terminal-context-menu:popover-open').getBoundingClientRect();
      const row = trigger.parentElement.getBoundingClientRect();
      return trigger.getAttribute('aria-expanded') === 'true' && row.width > 0 && trigger.getBoundingClientRect().right <= row.right
        && menu.left >= 0 && menu.right <= innerWidth && menu.top >= 0 && menu.bottom <= innerHeight;
    })()`), true, 'keyboard menu and group controls fit at 420 pixels');
    await cdp.eval(`window.wincmuxI18n.setLanguage('ko',false)`);
    assert.match(await cdp.eval(`document.querySelector('.terminal-context-menu:popover-open').textContent`), /그룹 이름 바꾸기/);
    await screenshot(cdp, 'docker-group-menu-420');
    await cdp.request('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp.request('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await until(() => cdp.eval(`!document.querySelector('.terminal-context-menu:popover-open') && document.querySelector('#paneGroupTabs .pane-group-tab:nth-child(2) [data-action=more]').getAttribute('aria-expanded')==='false'`), 'Escape closes group menu');
    assert.equal(await cdp.eval(`(() => {
      const scroller = document.getElementById('panes');
      const root = document.createElement('div');
      root.className = 'pane-group-root';
      scroller.append(root);
      try {
        const row = () => Array.from({length:5},() => {
          const pane = document.createElement('div');
          pane.className = 'pane';
          return pane;
        });
        wincmuxRemoteLayout.arrange(root,[row(),row()]);
        wincmuxRemoteLayout.updateGridWidth(root);
        const widths = [...root.querySelectorAll('.pane')].map(pane=>pane.getBoundingClientRect().width);
        return scroller.scrollWidth > scroller.clientWidth && Math.min(...widths) >= 112
          && Math.max(...widths) - Math.min(...widths) < 1;
      } finally {
        root.remove();
      }
    })()`), true, 'five fixed columns remain reachable in a narrow Docker window');
    await cdp.request('Emulation.clearDeviceMetricsOverride', {});
    await cdp.eval(`window.wincmuxI18n.setLanguage('en',false)`);
    await cdp.eval(`document.querySelector('#paneGroupTabs .pane-group-tab:first-child > button').click()`);
    await cdp.eval("document.getElementById('newTerminal').click()");
    await until(() => cdp.eval(`document.querySelectorAll('.pane').length===2 && !document.getElementById('newTerminal').disabled`), 'second Docker terminal');
    assert.equal(await cdp.eval("document.getElementById('equalizeRemotePanes').hidden"), false);
    await cdp.eval(`globalThis.oldDockerPanes = [...document.querySelectorAll('.pane')]`);
    await arrangePanes(cdp, '#equalizeRemotePanes', 'rows', '1', '1 × 2');
    assert.deepEqual((await cdp.eval(measureGrid('.pane-group-root:not([hidden]) .pane'))).slice(0,2), [1,2]);
    await arrangePanes(cdp, '#equalizeRemotePanes', 'columns', '1', '2 × 1');
    assert.deepEqual((await cdp.eval(measureGrid('.pane-group-root:not([hidden]) .pane'))).slice(0,2), [2,1]);
    assert.equal(await cdp.eval('oldDockerPanes.every((pane,index) => pane === document.querySelectorAll(".pane")[index])'), true);
    await cdp.eval(`(() => {
      const trigger = document.querySelector('.remote-pane-actions [data-action=more]');
      trigger.click();
      pickRemoteAction('Rename terminal');
      const input = document.getElementById('renameRemoteTerminalName');
      input.value = 'Main build shell';
      input.form.requestSubmit();
      trigger.click();
      pickRemoteAction('Add favorite');
      document.querySelector('#paneGroupTabs .pane-group-tab:first-child [data-action=more]').click();
      pickRemoteAction('Close group terminals…');
    })()`);
    assert.equal(await cdp.eval("document.querySelectorAll('.terminal-management-row input:checked').length"), 1);
    await cdp.eval("document.querySelector('.terminal-management [data-review]').click()");
    assert.match(await cdp.eval("document.querySelector('.terminal-management-warning').textContent"), /Docker container stays running/);
    await screenshot(cdp, 'docker-terminal-close-review');
    await cdp.eval("document.querySelector('.terminal-management [data-confirm]').click()");
    await until(() => cdp.eval(`!document.querySelector('.terminal-management').open && document.querySelectorAll('.pane').length===1`), 'Docker group closure');
    assert.equal(await cdp.eval("document.querySelector('.pane-title strong').dataset.terminalFavorite"), 'true');
    assert.equal(await cdp.eval("document.querySelector('.pane-title strong').textContent"), 'Main build shell');
    assert.equal(await cdp.eval("document.querySelectorAll('#paneGroupTabs .pane-group-tab').length"), 3);
    await cdp.eval(`document.querySelector('.environment-tab [data-action=more]').click(); pickRemoteAction('Default profiles')`);
    await until(() => cdp.eval(`document.querySelectorAll('.account-defaults[open] .profile-default-group').length >= 2 && [...document.querySelectorAll('.account-defaults[open] .profile-default-group')].every(g=>g.querySelector('select[data-level=scope]') && g.querySelector('select[data-level=workspace]'))`), 'workspace menu still opens default profiles');
    await cdp.eval(`document.querySelector('.account-dialog[open]').close()`);
    await cdp.eval(`(() => {
      document.querySelector('.environment-tab [data-action=more]').click();
      pickRemoteAction('Manage terminals');
      document.querySelector('.terminal-management-row input').click();
      document.querySelector('.terminal-management [data-review]').click();
      document.querySelector('.terminal-management [data-confirm]').click();
    })()`);
    await until(() => cdp.eval(`!document.querySelector('.terminal-management').open && !document.querySelector('.pane')`), 'final Docker terminal closed');
    assert.equal(await cdp.eval("!document.getElementById('workArea').hidden"), true);
    console.log('Docker group cleanup preserved the favorite and left the working environment open.');
    await cdp.eval(`document.querySelector("#paneGroupTabs .pane-group-tab:nth-child(2) > button").click();
      document.getElementById("newTerminal").click()`);
    await until(()=>cdp.eval('document.querySelectorAll(".pane").length===1 && !document.getElementById("newTerminal").disabled'),"terminal in custom group");
    await cdp.eval(`window.keptPane=document.querySelector(".pane");
      document.querySelector('#paneGroupTabs .pane-group-tab:nth-child(2) [data-action=more]').click();
      pickRemoteAction("Delete group…")`);
    await until(()=>cdp.eval('!!document.querySelector(".workspace-confirm[open]")'),"remote group deletion prompt");
    await cdp.eval('document.querySelector(".workspace-confirm[open] button:last-child").click()');
    await until(()=>cdp.eval('document.querySelectorAll(".pane-group-tab").length===2'),"Docker group removed");
    assert.ok(await cdp.eval('keptPane.isConnected && keptPane.closest(".pane-group-root") && !keptPane.closest(".pane-group-root").hidden'),"active terminal moved to default");
    console.log("Docker group deletion preserved the terminal in Default.");
  } finally {
    cdp.close();
  }
}

async function run() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-terminal-management-'));
  const port = await portNumber();
  const testExe = process.env.WINCMUX_TERMINAL_MANAGEMENT_TEST_EXE
    || path.join(__dirname, '../src-tauri/target/release/wincmux-tauri.exe');
  const child = spawn(testExe, ['--benchmark-hidden'], {
    windowsHide: true, stdio: 'ignore', env: {
      ...process.env,
      WINCMUX_TAURI_DATA_DIR: path.join(directory, 'data'),
      WINCMUX_TAURI_PIPE: '\\\\.\\pipe\\wincmux-terminal-management-' + randomUUID(),
      WEBVIEW2_USER_DATA_FOLDER: path.join(directory, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling`
    }
  });
  let cdp;
  try {
    cdp = await connect(port, child);
    if (process.argv.includes('--docker-only')) {
      const name = process.env.WINCMUX_TERMINAL_MANAGEMENT_DOCKER;
      assert.ok(name, 'Set WINCMUX_TERMINAL_MANAGEMENT_DOCKER to a disposable container');
      await until(() => cdp.eval("!!window.__TAURI__?.core"), "Docker launcher");
      await verifyDocker(cdp, port, child, name);
      return;
    }
    await verifyLocal(cdp, directory);
    console.log('Terminal context menu, activity order, favorites, selection, and PTY cleanup passed.');
    await verifyLocalGrid(cdp, directory);
    console.log('Ten local panes retained their sessions across 5×2 and 2×5 layouts.');
    if (process.env.WINCMUX_TERMINAL_MANAGEMENT_DOCKER) {
      await verifyDocker(cdp, port, child, process.env.WINCMUX_TERMINAL_MANAGEMENT_DOCKER);
    }
  } finally {
    cdp?.close();
    child.kill();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
