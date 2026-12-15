const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { until, portNumber, connect } = require('./benchmark.cjs');

async function run() {
  const root = path.resolve(__dirname, '../../..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-skills-'));
  const container = `wincmux-skill-test-${randomUUID().slice(0, 8)}`;
  const docker = (args, input) => execFileSync('docker', args, { input, encoding:'utf8' });
  let child, main, page;
  try {
    docker(['run', '--rm', '-d', '--name', container, 'python:3.12-slim', 'sleep', '180']);
    docker(['exec', container, 'sh', '-c', 'mkdir -p /tmp/wincmux-skill-project/.claude/skills/format /tmp/wincmux-skill-project/.agents/skills/lint /tmp/wincmux-skill-project/.cursor/skills/review']);
    docker(['exec', '-i', container, 'sh', '-c', 'cat > /tmp/wincmux-skill-project/.claude/skills/format/SKILL.md'], '---\nname: format\ndescription: Format source files\n---\n');
    docker(['exec', '-i', container, 'sh', '-c', 'cat > /tmp/wincmux-skill-project/.agents/skills/lint/SKILL.md'], '---\nname: lint\ndescription: Check lint rules\n---\n');
    docker(['exec', '-i', container, 'sh', '-c', 'cat > /tmp/wincmux-skill-project/.cursor/skills/review/SKILL.md'], '---\nname: review\ndescription: Review project changes\n---\n');
    docker(['exec', container, 'sh', '-c', 'cd /tmp/wincmux-skill-project; for index in $(seq 1 59); do name=fixture-long-skill-name-$index; mkdir -p ".agents/skills/$name"; printf -- "---\nname: %s\ndescription: Pagination fixture\n---\n" "$name" > ".agents/skills/$name/SKILL.md"; done']);
    docker(['exec', '-i', container, 'sh', '-c', 'mkdir -p "$HOME/.local/bin"; cat > "$HOME/.local/bin/cursor-agent"; chmod +x "$HOME/.local/bin/cursor-agent"'], [
      '#!/bin/sh',
      'case "$1" in',
      '  login) [ -n "$CURSOR_CONFIG_DIR" ] && [ "$XDG_CONFIG_HOME" = "$CURSOR_CONFIG_DIR/xdg" ] && [ "$NO_OPEN_BROWSER" = 1 ] || exit 1',
      '    printf "%s@example.org\n" "${CURSOR_CONFIG_DIR##*/}" > "$CURSOR_CONFIG_DIR/account.txt";;',
      '  status) if [ -r "$CURSOR_CONFIG_DIR/account.txt" ]; then printf "Logged in as %s\n" "$(cat "$CURSOR_CONFIG_DIR/account.txt")";',
      '    else echo "Not logged in"; exit 1; fi;;',
      'esac'
    ].join('\n'));
    const port = await portNumber();
    child = spawn(process.env.WINCMUX_VIEWER_TEST_EXE || path.join(root, 'apps/desktop-tauri/src-tauri/target/release/wincmux-tauri.exe'), ['--benchmark-hidden'], {
      windowsHide:true, stdio:'ignore', env:{ ...process.env,
        WINCMUX_TAURI_DATA_DIR:path.join(temp,'data'),
        WINCMUX_TAURI_PIPE:'\\\\.\\pipe\\wincmux-skills-' + randomUUID(),
        WEBVIEW2_USER_DATA_FOLDER:path.join(temp,'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`
      }
    });
    main = await connect(port, child);
    await until(() => main.eval('typeof state!=="undefined" && state.bootstrapReady===true'), 'main app');
    await main.eval('window.__TAURI__.core.invoke("open_docker_workspace")');
    page = await connect(port, child, target => target.url.includes('ssh-workspace.html'));
    await until(() => page.eval(`[...document.getElementById('container').options].some(option=>option.textContent.includes('${container}'))`).catch(() => false), 'test container');
    await page.eval(`(() => { const select=document.getElementById('container'); select.value=[...select.options].find(option=>option.textContent.includes('${container}')).value; select.dispatchEvent(new Event('change',{bubbles:true})); document.getElementById('directory').value='/tmp/wincmux-skill-project'; document.getElementById('openTarget').click(); })()`);
    await until(() => page.eval('!document.getElementById("workArea").hidden').catch(() => false), 'Docker workspace');
    const sidebar = await page.eval(`(() => {
      const area=document.getElementById('workArea').getBoundingClientRect();
      const side=document.getElementById('workspaceSidebar').getBoundingClientRect();
      const context=document.getElementById('workspaceContext');
      return { beside:Math.abs(area.top-side.top)<4, context:context.textContent, sideWidth:side.width };
    })()`);
    assert.equal(sidebar.beside && sidebar.context.includes('/tmp/wincmux-skill-project') && sidebar.sideWidth > 200, true);
    const capture = async name => {
      if (process.env.WINCMUX_CAPTURE_REMOTE_LAYOUT !== '1') return;
      const screenshot = await page.request('Page.captureScreenshot', { format:'png', fromSurface:true });
      const folder = path.join(root, 'artifacts');
      fs.mkdirSync(folder, { recursive:true });
      fs.writeFileSync(path.join(folder, name), Buffer.from(screenshot.data, 'base64'));
    };
    await capture('docker-sidebar-expanded-0.2.138.png');
    const expandedWidth = await page.eval(`document.getElementById('workArea').getBoundingClientRect().width`);
    await page.eval(`document.getElementById('workspaceSidebarToggle').click()`);
    assert.equal(await page.eval(`document.getElementById('workspaceSidebar').hidden`), true);
    assert.equal(await page.eval(`document.getElementById('workArea').getBoundingClientRect().width > ${expandedWidth}`), true);
    await capture('docker-sidebar-collapsed-0.2.138.png');
    await page.eval(`document.getElementById('workspaceSidebarToggle').click()`);
    await page.request('Emulation.setDeviceMetricsOverride', { width:700, height:740, deviceScaleFactor:1, mobile:false });
    assert.equal(await page.eval(`(() => {
      const side=document.getElementById('workspaceSidebar');
      return getComputedStyle(side).position==='absolute' && document.getElementById('workArea').getBoundingClientRect().width>650;
    })()`), true, 'narrow window keeps the terminal width while the sidebar overlays it');
    await page.request('Emulation.clearDeviceMetricsOverride');
    const codex = await page.eval(`window.__TAURI__.core.invoke('ssh_workspace',{action:'agent-skills',params:{provider:'codex'}})`);
    const claude = await page.eval(`window.__TAURI__.core.invoke('ssh_workspace',{action:'agent-skills',params:{provider:'claude'}})`);
    assert.equal(codex.items.find(item => item.command === '$lint')?.description, 'Check lint rules');
    assert.equal(claude.items.find(item => item.command === '/format')?.description, 'Format source files');
    await page.eval("document.getElementById('workspaceSkillsBtn').click()");
    await until(() => page.eval('document.querySelector("[data-skill-agent-filter=all] .workspace-skill-agent-total")?.textContent==="62"'), '62 installed skills');
    try {
      for (const [width, columns] of [[990, 8], [790, 3], [440, 3]]) {
        await page.request('Emulation.setDeviceMetricsOverride', { width, height:760, deviceScaleFactor:1, mobile:false });
        await until(() => page.eval(`document.querySelector('.workspace-skill-table').hasAttribute('data-compact')===${columns === 3}`), 'table density');
        const layout = await page.eval(`(() => {
          const content=document.querySelector('.workspace-skills-content');
          const table=content.querySelector('.workspace-skill-table');
          const controls=content.querySelector('.workspace-skill-list-controls');
          const box=table.getBoundingClientRect();
          const visible=row=>[...row.cells].filter(cell=>cell.getClientRects().length);
          const fits=[...table.querySelectorAll('tr[data-skill-agent]')].every(row=>{
            const cells=visible(row);
            return cells.length===${columns} && Math.abs(cells[0].getBoundingClientRect().left-box.left)<1 &&
              Math.abs(cells.at(-1).getBoundingClientRect().right-box.right)<1;
          });
          const spans=[...table.querySelectorAll('.workspace-skill-agent-heading,.workspace-skill-detail > td')].every(cell=>cell.colSpan===${columns});
          const names=[...table.querySelectorAll('tr[data-skill-agent] .workspace-skill-document-link')].every(link=>{
            const cell=link.closest('th,td').getBoundingClientRect();
            const tip=link.getBoundingClientRect();
            return tip.right<=cell.right+1 && tip.left>=cell.left-1;
          });
          const actions=[...table.querySelectorAll('tr[data-skill-agent] .workspace-skill-actions')].every(group=>{
            const cell=group.closest('td').getBoundingClientRect();
            const tip=group.getBoundingClientRect();
            return tip.right<=cell.right+1;
          });
          content.scrollTop=180;
          const headings=visible(table.tHead.rows[0]);
          const headerClear=headings.every(cell=>cell.getBoundingClientRect().top>=controls.getBoundingClientRect().bottom-1);
          return {fits,spans,names,actions,headerClear,headers:headings.length,scroll:content.scrollTop>0,overflow:content.scrollWidth-content.clientWidth};
        })()`);
        assert.deepEqual(layout,{fits:true,spans:true,names:true,actions:true,headerClear:true,headers:columns,scroll:true,overflow:0},width+'px');
        await capture('docker-installed-skills-' + width + '.png');
      }
    } finally { await page.request('Emulation.clearDeviceMetricsOverride'); }
    await page.eval("document.querySelector('[data-skill-agent-filter=cursor]').click()");
    await until(() => page.eval("document.querySelector('.workspace-skills-dialog[open]')?.textContent.includes('Review project changes') || [...document.querySelectorAll('.workspace-skills-dialog button')].some(button=>button.textContent.trim()==='review')"), 'Cursor workspace skill in Docker');
    await page.eval("document.querySelector('.workspace-skills-dialog').close()");
    await page.eval(`document.getElementById('terminalRendererSettingsBtn').click(); document.getElementById('agentCommandManagerBtn').click()`);
    await until(() => page.eval(`[...document.querySelectorAll('.agent-command-manager option')].some(option=>option.value==='$lint')`).catch(() => false), 'Codex skill option');
    assert.deepEqual(await page.eval(`(() => {
      const dialog=document.querySelector('.agent-command-manager');
      const select=dialog.querySelector('.agent-command-saved');
      select.value='$lint'; select.dispatchEvent(new Event('change',{bubbles:true}));
      return {input:dialog.querySelector('label textarea').value,mode:dialog.querySelector('.agent-command-mode').value};
    })()`), { input:'$lint', mode:'command' });
    await page.eval(`(() => { const provider=document.querySelector('.agent-command-manager .agent-command-provider'); provider.value='claude'; provider.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await until(() => page.eval(`[...document.querySelectorAll('.agent-command-manager option')].some(option=>option.value==='/format')`).catch(() => false), 'Claude skill option');
    assert.equal(await page.eval(`(() => {
      const dialog=document.querySelector('.agent-command-manager');
      const select=dialog.querySelector('.agent-command-saved');
      select.value='/format'; select.dispatchEvent(new Event('change',{bubbles:true}));
      return dialog.querySelector('label textarea').value;
    })()`), '/format');
    await page.eval(`document.querySelector('.agent-command-manager').close(); document.getElementById('newTerminal').click()`);
    await until(() => page.eval(`document.querySelectorAll('.pane-group-root:not([hidden]) .pane').length===2`), 'second Docker terminal');
    assert.equal(await page.eval(`(() => {
      const panes=[...document.querySelectorAll('.pane-group-root:not([hidden]) .pane')];
      panes[0].querySelector('.remote-pane-actions [data-action=more]').click();
      [...document.querySelectorAll('button')].find(button=>button.checkVisibility() && /^(터미널 이동|Move terminal)$/.test(button.textContent.trim())).click();
      if (!panes[0].classList.contains('pane-move-source')) return false;
      const rect=panes[1].getBoundingClientRect();
      panes[1].dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:rect.left+rect.width/2,clientY:rect.top+3}));
      if (!panes[1].classList.contains('pane-drop-up')) return false;
      panes[1].dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:rect.left+rect.width/2,clientY:rect.top+3}));
      return document.querySelector('.pane-split[data-direction=down]')!==null && !document.querySelector('.pane-move-source');
    })()`), true, 'remote pane moves by clicking a target edge');
    assert.equal(await page.eval(`(() => {
      const source=document.querySelector('.pane-group-root:not([hidden]) .pane');
      source.querySelector('.remote-pane-actions [data-action=more]').click();
      [...document.querySelectorAll('button')].find(button=>button.checkVisibility() && /^(터미널 이동|Move terminal)$/.test(button.textContent.trim())).click();
      document.querySelector('#paneGroupTabs > button:last-child').click();
      return document.querySelectorAll('#paneGroupTabs .pane-group-tab').length===2
        && document.querySelector('.pane-group-root:not([hidden])').contains(source)
        && !document.querySelector('.pane-move-source');
    })()`), true, 'remote pane moves into a new group');
    await until(() => page.eval('document.getElementById("workspaceProgress").hidden'), 'single-pane move settled');
    const moved = await page.eval(`(() => {
      const nodes=[...document.querySelectorAll(".pane-group-root .pane")];
      window.bulkMoveNodes=nodes;
      document.querySelector("#paneGroupTabs > button:last-child").click();
      document.querySelector("#environmentTabs [data-action=more]").click();
      const manage=[...document.querySelectorAll(".terminal-context-menu button")].find(button=>/^(터미널 정리|Manage terminals)$/.test(button.textContent));
      manage.click();
      document.querySelector(".terminal-management [data-select]").click();
      const target=document.querySelector(".terminal-management [data-move-group]");
      target.value=[...target.options].find(option=>option.value && option.textContent==="Group 2").value;
      target.dispatchEvent(new Event("change"));
      document.querySelector(".terminal-management [data-move]").click();
      return nodes.length;
    })()`);
    assert.equal(moved,2);
    await until(() => page.eval(`!document.querySelector(".terminal-management[open]") &&
      window.bulkMoveNodes.every(node=>node.closest(".pane-group-root") === document.querySelector(".pane-group-root:not([hidden])"))`),
    'original Docker pane nodes moved together into another group');
    await until(() => page.eval('document.getElementById("workspaceProgress").hidden'), 'Docker pane move settled');
    await page.eval('document.getElementById("accountManager").click()');
    await until(() => page.eval('!!document.querySelector(".account-dialog[open] nav")'), 'Docker profile manager opens');
    await page.eval(`
      [...document.querySelectorAll(".account-dialog[open] nav button")].find(button=>button.textContent==="Cursor").click();
      document.querySelector(".account-dialog[open] .profile-add").click()`);
    await until(() => page.eval(`Object.keys(localStorage).some(key=>{
      const prefix='wincmux.accounts.v1.';
      if (!key.startsWith(prefix)) return false;
      const [,tool,...parts]=JSON.parse(key.slice(prefix.length));
      if (tool!=='cursor-agent' || parts.length) return false;
      return JSON.parse(localStorage.getItem(key)).some(profile=>profile.loginEmail?.endsWith('@example.org'));
    })`), 'isolated Cursor profile registered in Docker');
    console.log('Docker skill table, Cursor discovery and registration, and per-agent UI passed.');
  } finally {
    page?.close(); main?.close();
    if (child?.pid) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio:'ignore' }); } catch {} }
    try { docker(['rm', '-f', container]); } catch {}
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
