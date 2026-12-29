// Isolated WebView smoke test for the folder and Git companion pane.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { setTimeout: sleep } = require('node:timers/promises');
const { until, portNumber, connect } = require('./benchmark.cjs');

async function verifyTerminalPaths(cdp, project) {
  const nested = path.join(project, 'path-link', 'nested');
  fs.mkdirSync(nested, { recursive: true });
  for (let i = 0; i < 505; i++) fs.writeFileSync(path.join(nested, 'a-' + i + '.md'), '');
  const file = path.join(nested, 'z 한글.md');
  fs.writeFileSync(file, '# Linked from terminal');
  const tableFixture = path.join(path.dirname(project), 'table-output.txt');
  const tableLiteral = "'" + tableFixture.replaceAll("'", "''") + "'";
  const shellScript = [
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    "[Console]::WriteLine('WINCMUX_LINK_READY')",
    `while (![IO.File]::Exists(${tableLiteral})) { Start-Sleep -Milliseconds 100 }`,
    `[Console]::Write(([string][char]27) + '[2J' + ([string][char]27) + '[H' + [IO.File]::ReadAllText(${tableLiteral}))`,
    'Start-Sleep 180'
  ].join('; ');
  await cdp.eval('if (!document.getElementById("workspaceViewer").hidden) document.getElementById("workspaceViewerBtn").click()');
  await cdp.eval('startSessionForPane(state.selectedPaneId,' + JSON.stringify({
    cmd: 'powershell.exe',
    args: ['-NoLogo', '-NoProfile', '-Command', shellScript],
    cwd: project
  }) + ')');
  const terminal = 'state.paneViews.get(state.selectedPaneId).term';
  await until(() => cdp.eval(`(() => {
    const term = ${terminal};
    return Array.from({ length: term.rows }, (_, row) => term.buffer.active.getLine(term.buffer.active.viewportY + row)?.translateToString(true))
      .some(line => line?.includes("WINCMUX_LINK_READY"));
  })()`), 'local terminal ready');

  // Never resize the terminal here: the app's fitAllPanes owns its size. Wait until the real column count is
  // stable, build the fixture for that count, and retry if a fit/snapshot restore raced the synthetic output.
  const stableColumns = () => until(async () => {
    const read = () => cdp.eval(`(() => { const view = state.paneViews.get(state.selectedPaneId); return view.resizeInFlight || view.restoringSnapshot ? 0 : view.term.cols; })()`);
    const first = await read();
    if (!first) return 0;
    await cdp.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 150))))');
    return await read() === first ? first : 0;
  }, 'terminal columns stable');

  async function click(line, ctrl = true, row = 0, column = 5.5) {
    let point;
    for (let attempt = 0; !point && attempt < 20; attempt++) {
      const cols = await stableColumns();
      const text = typeof line === 'function' ? line(cols) : line;
      const x = typeof column === 'function' ? column(cols) : column;
      point = await cdp.eval(`(async () => {
        const view = state.paneViews.get(state.selectedPaneId);
        const term = view.term;
        const settled = () => !view.resizeInFlight && !view.restoringSnapshot && term.cols === ${cols};
        if (!settled()) return null;
        await new Promise(resolve => term.write("\\x1b[2J\\x1b[H" + ${JSON.stringify(text)} + "\\x1b[K", resolve));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const top = term.buffer.active.getLine(term.buffer.active.viewportY)?.translateToString(true) ?? "";
        if (!settled() || top.includes("WINCMUX_LINK_READY")) return null;
        const screen = term.element.querySelector(".xterm-screen").getBoundingClientRect();
        const cell = term._core._renderService.dimensions.css.cell;
        return { x: screen.left + ${x} * cell.width, y: screen.top + (${row} + 0.5) * cell.height };
      })()`);
    }
    assert.ok(point, 'the terminal stayed at one size while the synthetic output was written');
    await clickPoint(point, ctrl);
  }

  async function clickPoint(point, ctrl, screenshotName) {
    const options = { ...point, modifiers: ctrl ? 2 : 0 };
    await cdp.request('Input.dispatchMouseEvent', { type: 'mouseMoved', ...options, y: point.y + 35 });
    await cdp.request('Input.dispatchMouseEvent', { type: 'mouseMoved', ...options });
    if (screenshotName && process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, screenshotName), Buffer.from(screenshot.data, 'base64'));
    }
    await cdp.request('Input.dispatchMouseEvent', { type: 'mousePressed', ...options, button: 'left', clickCount: 1 });
    await cdp.request('Input.dispatchMouseEvent', { type: 'mouseReleased', ...options, button: 'left', clickCount: 1 });
  }

  const quoted = '"' + file + '"';
  await click(quoted, false);
  assert.equal(await cdp.eval('document.getElementById("workspaceViewer").hidden'), true);
  await cdp.eval('window.openedViewerWebLinks = []; window.wincmuxTerminalLinks.open = async url => window.openedViewerWebLinks.push(url)');
  await click('https://example.com/report.html?q=C:/project/file', false);
  await until(() => cdp.eval('window.openedViewerWebLinks.length === 1'), 'HTTP still uses the browser');
  await click(quoted);
  await until(() => cdp.eval('document.querySelector("#viewerTree .workspace-viewer-row.selected")?.title === "path-link/nested/z 한글.md"'), 'Windows file outside the 500-entry listing selected');
  await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("Linked from terminal")'), 'local preview');
  assert.equal(await cdp.eval('document.activeElement.title'), 'path-link/nested/z 한글.md');
  const toast = (severity, pattern) => cdp.eval(`(() => {
    const toast = document.querySelector('.ui-toast[data-severity="${severity}"]:popover-open');
    return !!toast && ${pattern}.test(toast.textContent);
  })()`);
  await cdp.eval('document.getElementById("viewerSearchOptionsToggle").click();document.getElementById("viewerSearchExtensions").click()');
  await cdp.eval('document.querySelector(".viewer-extension-dialog input[value=html]").click();document.querySelector(".viewer-extension-apply").click()');
  await until(() => toast('info', '/\\.html/'), 'applying a file extension shows a toast');
  assert.equal(await cdp.eval(`(() => {
    const toast = document.querySelector(".ui-toast");
    const bounds = toast.getBoundingClientRect();
    return bounds.top > 0 && bounds.top < 100 && bounds.right <= innerWidth && !toast.contains(document.activeElement);
  })()`), true, 'toast appears at the top without taking focus');
  await click(quoted);
  await until(() => toast('warning', '/파일 필터|file filters/'), 'filtered terminal path shows a warning toast');
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'file-filter-warning.png'), Buffer.from(screenshot.data, 'base64'));
  }
  await cdp.eval('document.querySelector(".ui-toast button").click()');
  assert.equal(await cdp.eval('Boolean(document.querySelector(".ui-toast:popover-open"))'), false);
  await cdp.eval('Array.from(document.querySelectorAll("#viewerSearchForm .viewer-filter-summary button")).find(button => button.textContent.startsWith(".html")).click()');
  await until(() => toast('info', '/모든 파일 유형|all file types/'), 'removing the extension chip shows the reset toast');
  await click(quoted);
  await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("Linked from terminal")'), 'path opens after clearing the filter');
  await cdp.eval('document.getElementById("viewerRules").click();document.querySelector(".viewer-rule-dialog [data-apply]").click()');
  await until(() => toast('info', '/폴더 제외·숨김 설정|Folder filters applied/'), 'applying folder filters uses the same toast');
  await cdp.eval('document.querySelector(".ui-toast button").click();document.getElementById("viewerSearchExtensions").click();document.querySelector(".viewer-extension-dialog input[value=md]").click();document.querySelector(".viewer-extension-dialog .viewer-extension-actions button:nth-of-type(2)").click()');
  assert.equal(await cdp.eval('Boolean(document.querySelector(".ui-toast:popover-open"))'), false, 'canceling a filter change does not announce an application');
  await click(nested.replace(/\\/g, '/'));
  await until(() => cdp.eval('document.activeElement.title === "path-link/nested"'), 'Windows forward-slash folder selected');
  await click(path.join(project, 'nonexistent.md'));
  await until(() => cdp.eval('document.querySelector("#viewerSearchInput").value === "nonexistent.md"'), 'missing local file leaves an editable search');
  await click(path.join(project, 'old', 'a-0.mdSee'));
  await until(() => cdp.eval('document.querySelector("#viewerSearchInput").value === "a-0.md" && document.querySelector(".workspace-viewer-search-result")?.title === "path-link/nested/a-0.md"'), 'local basename candidate');
  await cdp.eval('document.querySelector(".workspace-viewer-search-result").click()');
  await click(nested.replace(/\\/g, '/'));
  await until(() => cdp.eval('document.activeElement.title === "path-link/nested"'), 'exact folder after search');
  await click(path.join(project, '..', 'outside.md'));
  await until(() => cdp.eval('document.getElementById("statusBar").textContent.includes("작업공간 밖")'), 'outside workspace path is reported');
  assert.equal(await cdp.eval('document.querySelector("#viewerTree .workspace-viewer-row.selected")?.title'), 'path-link/nested');

  // Long enough to soft-wrap at any realistic pane width, without a forced resize.
  const repeats = Math.max(7, Math.floor((230 - nested.length - 1 - 6) / 11));
  const filename = 'z-' + 'GeneralChat'.repeat(repeats) + '.jsx';
  const longPath = path.join(nested, filename);
  fs.writeFileSync(longPath, '// wrapped terminal link');
  const currentSelection = () => cdp.eval('document.querySelector("#viewerTree .workspace-viewer-row.selected")?.title');
  const expected = 'path-link/nested/' + filename;
  const fits = cols => assert.ok(longPath.length > cols + 8, 'the wrap fixture must be wider than the terminal (' + cols + ' columns)');
  const wrapped = cols => {
    fits(cols);
    return '- ' + longPath.slice(0, cols - 4) + '\r\n  ' + longPath.slice(cols - 4);
  };
  await click(wrapped, true, 1);
  await until(async () => await currentSelection() === expected, 'explicitly wrapped terminal path opened from its continuation');
  await cdp.eval('document.querySelector(\'#viewerTree button[title="path-link/nested"]\').click()');
  await until(async () => await currentSelection() === 'path-link/nested', 'select the parent before the soft wrap check');
  await click(cols => (fits(cols), '- ' + longPath), true, 1);
  await until(async () => await currentSelection() === expected, 'soft-wrapped terminal path opened from its continuation');
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'wrapped-terminal-path.png'), Buffer.from(screenshot.data, 'base64'));
  }
  const components = path.join(project, 'frontend', 'src', 'components');
  const contexts = path.join(project, 'frontend', 'src', 'contexts');
  const other = path.join(project, 'other');
  for (const folder of [components, contexts, other]) fs.mkdirSync(folder, { recursive: true });
  for (const folder of [components, other]) fs.writeFileSync(path.join(folder, 'SafeMarkdown.jsx'), '// relative terminal link');
  const projectPath = 'frontend/src/components/SafeMarkdown.jsx';
  const first = 'frontend/src/comp';
  const rest = '\r\n  onents/SafeMarkdown.jsx';
  const label = '- project root: ';
  const deselect = async () => {
    await click('other/SafeMarkdown.jsx');
    await until(async () => await currentSelection() === 'other/SafeMarkdown.jsx', 'select another file before the next wrap check');
  };
  // The first row ends just before the wrap edge, then the CLI starts a new indented line.
  await click(cols => label + ' '.repeat(Math.max(0, cols - 2 - label.length - first.length)) + first + rest, true, 1);
  await until(async () => await currentSelection() === projectPath, 'wrapped project-relative path selected');
  // Soft wrap plus the CLI's own newline: the middle of the path wraps early (25 columns: "frontend/" / "src/comp" / "  onents/...").
  // Click the short soft-wrapped row, the indented continuation and the path start on the first row.
  const compound = cols => {
    assert.ok(cols >= 25, 'the compound wrap check needs at least 25 columns, got ' + cols);
    return label + ' '.repeat(cols - label.length - 9) + first + rest;
  };
  for (const [row, column] of [[1, 3.5], [2, 5.5], [0, cols => cols - 9 + 3.5]]) {
    await deselect();
    await click(compound, true, row, column);
    await until(async () => await currentSelection() === projectPath, 'compound soft-wrap and hard-newline path restored from row ' + row);
  }

  await click('./SafeMarkdown.jsx');
  await until(() => cdp.eval('document.querySelectorAll(".terminal-path-dialog .viewer-hidden-list button").length === 2'), 'unknown base lists both candidates')
    .catch(async error => {
      const result = await cdp.eval(`(() => {
        const term = ${terminal};
        return { status: document.getElementById('statusBar').textContent, dialog: document.querySelector('.terminal-path-dialog')?.textContent,
          hover: term.element.title, row: term.buffer.active.getLine(term.buffer.active.viewportY)?.translateToString(true) };
      })()`);
      throw Error(error.message + ' ' + JSON.stringify(result));
    });
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'terminal-relative-candidates.png'), Buffer.from(screenshot.data, 'base64'));
  }
  await cdp.eval('document.querySelector(\'.terminal-path-dialog button[title="other/SafeMarkdown.jsx"]\').click()');
  await until(async () => await currentSelection() === 'other/SafeMarkdown.jsx', 'chosen candidate selected in the file tree');
  await click('../components/SafeMarkdown.jsx');
  await until(() => cdp.eval('document.querySelectorAll(".terminal-path-dialog .viewer-hidden-list button").length === 1'), 'parent-relative search matches the full suffix');
  await cdp.eval('document.querySelector(".terminal-path-dialog .viewer-hidden-list button").click()');
  await until(async () => await currentSelection() === projectPath, 'parent-relative candidate selected');
  await click('other/SafeMarkdown.jsx');
  await until(async () => await currentSelection() === 'other/SafeMarkdown.jsx', 'select another file before checking history');
  const cwd = folder => '\x1b]7;' + pathToFileURL(folder).href + '\x07';
  await click(cwd(contexts) + '../components/SafeMarkdown.jsx\r\n' + cwd(other) + 'changed directory');
  await until(async () => await currentSelection() === projectPath, 'older relative output resolves with its recorded base');
  assert.equal(await cdp.eval('Boolean(document.querySelector(".terminal-path-dialog[open]"))'), false);
  await click(cwd(project) + './SafeMarkdown.jsx');
  await until(() => cdp.eval('document.querySelectorAll(".terminal-path-dialog .viewer-hidden-list button").length === 2'), 'missing file at the recorded base shows matching candidates');
  await cdp.eval('document.querySelector(".terminal-path-dialog").close()');

  const sourceFolder = path.join(project, 'UI Tests');
  fs.mkdirSync(sourceFolder);
  const source = path.join(sourceFolder, 'report final.js');
  fs.writeFileSync(source, '// first\n// second\n// third\n');
  const focusedLine = () => cdp.eval('document.querySelector("#viewerPreview .workspace-viewer-code-line.target .workspace-viewer-line-number")?.textContent');
  await click(source + ':3:2');
  await until(async () => await currentSelection() === 'UI Tests/report final.js' && await focusedLine() === '3', 'unquoted Windows path with spaces and line/column');
  await click(pathToFileURL(source).href + '#L2');
  await until(async () => await focusedLine() === '2', 'percent-encoded file URI opens its requested line');

  const tableFile = path.join(components, 'AnotherTablePath.jsx');
  fs.writeFileSync(tableFile, '// wrapped right column');
  const width = 22;
  const chunks = value => Array.from({ length: Math.ceil(value.length / width) }, (_, i) => value.slice(i * width, (i + 1) * width));
  const left = chunks(projectPath);
  const right = chunks(tableFile);
  const pad = text => text + ' '.repeat(Math.max(0, width - text.replace(/[가-힣]/gu, '00').length));
  const table = right.map((value, i) => '┃ ' + pad(left[i] ?? (i === left.length ? '(신규)' : '')) + ' │ ' + value)
    .concat('└' + '─'.repeat(width + 2) + '┴' + '─'.repeat(width + 2) + '┘').join('\r\n');
  const showTerminal = () => cdp.eval('new Promise(resolve => { document.getElementById("viewerClose").click(); requestAnimationFrame(() => requestAnimationFrame(resolve)); })');
  const tablePoint = column => until(() => cdp.eval(`(() => {
    const view = state.paneViews.get(state.selectedPaneId);
    if (view.resizeInFlight || view.restoringSnapshot) return null;
    const term = view.term;
    const buffer = term.buffer.active;
    const rows = Array.from({length:term.rows}, (_, i) => buffer.getLine(buffer.viewportY + i)?.translateToString(true));
    const line = rows.findIndex(text => text?.startsWith("┃ frontend/"));
    if (line < 0 || !rows[line + 1]?.startsWith("┃ ") || !rows.some(text => text?.startsWith("└"))) return null;
    const screen = term.element.querySelector(".xterm-screen").getBoundingClientRect();
    const cell = term._core._renderService.dimensions.css.cell;
    return {x:screen.left + (${column} + 0.5) * cell.width,y:screen.top + (line + 1.5) * cell.height};
  })()`), 'table visible in the PowerShell output');
  await showTerminal();
  fs.writeFileSync(tableFixture, table);
  await clickPoint(await tablePoint(width + 7), true, "terminal-table-path.png");
  await until(async () => await currentSelection() === 'frontend/src/components/AnotherTablePath.jsx', 'right column continuation opens the absolute path');
  await showTerminal();
  await clickPoint(await tablePoint(5), true);
  await until(async () => await currentSelection() === projectPath, 'left column continuation opens its own relative path');
  console.log('Local Windows terminal paths and browser links passed in WebView2.');
}

async function verifyWebPreview(cdp, project, port, child) {
  const modules = process.env.WINCMUX_VITE_FIXTURE_MODULES;
  assert.ok(modules && fs.existsSync(path.join(modules, 'vite')), 'provide installed Vite node_modules');
  const occupied = require('node:net').createServer();
  await new Promise(resolve => occupied.listen(0, '127.0.0.1', resolve));
  const blockedPort = occupied.address().port;
  const previews = [];
  const targets = async () => (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json())
    .filter(item => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'));
  try {
    for (const name of ['vite-one', 'vite-two']) {
      const directory = path.join(project, name);
      fs.mkdirSync(directory);
      fs.symlinkSync(modules, path.join(directory, 'node_modules'), 'junction');
      fs.writeFileSync(path.join(directory, 'package.json'), '{"type":"module","devDependencies":{"vite":"*"}}');
      fs.writeFileSync(path.join(directory, 'vite.config.js'), `export default {cacheDir:'.fixture-cache',server:{port:${blockedPort},hmr:{port:${blockedPort}},ws:{port:${blockedPort}}}}`);
      fs.writeFileSync(path.join(directory, 'index.html'), '<title>' + name + '</title><p id="proof"></p><script type="module" src="/app.js"></script>');
      fs.writeFileSync(path.join(directory, 'app.js'), `document.querySelector('#proof').textContent = '${name} JavaScript';`);
    }
    const open = name => cdp.eval(`window.__TAURI__.core.invoke("open_vite_preview",${JSON.stringify({ root: project, relativePath: name + '/index.html' })}).catch(error=>String(error))`, 30000);
    await cdp.eval('window.wincmuxWorkspaceViewer.open()');
    await cdp.eval(`window.wincmuxWorkspaceViewer.revealPath(${JSON.stringify(path.join(project, 'vite-one/index.html'))}, state.selectedWorkspaceId)`);
    await until(() => cdp.eval('Boolean([...document.querySelectorAll("#viewerPreview button")].find(button => /웹 미리보기 열기|Open web preview/.test(button.textContent)))'), 'Vite entry exposes the web preview button');
    assert.equal(await cdp.eval('document.querySelector(".vite-preview-link").hidden'), true, 'the address is hidden before starting');
    assert.equal((await targets()).length, 0, 'selecting the file alone does not launch the preview');
    async function captureCard(name) {
      const directory = process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
      if (!directory) return;
      const shot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(directory, name), Buffer.from(shot.data, 'base64'));
    }
    await captureCard('vite-preview-before-start.png');
    await cdp.eval('document.querySelector("#viewerPreview button").click()');
    const first = await until(async () => (await targets()).find(item => item.title === 'vite-one'), 'first preview');
    const firstPage = await connect(port, child, item => item.id === first.id);
    previews.push(firstPage);
    const firstPort = Number(new URL(first.url).port);
    function nativePreview(action) {
      const encoded = Buffer.from(`
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PreviewWindow {
    private delegate bool WindowCallback(IntPtr window, IntPtr unused);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(WindowCallback callback, IntPtr unused);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder title, int length);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);
    public static IntPtr Find(int processId, string title) {
        var match = IntPtr.Zero;
        EnumWindows((window, _) => {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != processId) return true;
            var text = new StringBuilder(256);
            GetWindowText(window, text, text.Capacity);
            if (text.ToString() != title) return true;
            match = window;
            return false;
        }, IntPtr.Zero);
        return match;
    }
    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr window);
}
'@
$handle=[PreviewWindow]::Find(${child.pid},'WinCMux · vite-one · ${firstPort}')
if ($handle -eq [IntPtr]::Zero) { throw 'Could not identify the test preview window' }
${action}
`, 'utf16le').toString('base64');
      execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', encoded], {windowsHide:true});
    }
    await until(() => firstPage.eval('document.getElementById("proof").textContent === "vite-one JavaScript"'), 'preview runs JavaScript');
    assert.equal(await firstPage.eval('window.__TAURI__?.core?.invoke("rpc",{method:"workspace.list",params:{}}).then(()=>false,()=>true) ?? true'), true);
    await until(() => cdp.eval(`document.querySelector(".vite-preview-link:not([hidden])")?.href === ${JSON.stringify(first.url)}`), 'the pane displays the actual preview address');
    await captureCard('vite-preview-with-address.png');
    nativePreview('if ([PreviewWindow]::IsWindowVisible($handle)) { throw "Preview escaped hidden test" }');
    await cdp.eval('document.querySelector(".vite-preview-link").click()');
    await until(() => cdp.eval('!document.querySelector(".vite-preview-card button").disabled'), 'address link reuses the open preview');
    nativePreview('if ([PreviewWindow]::IsWindowVisible($handle)) { throw "Reused preview escaped hidden test" }');
    assert.equal((await targets()).filter(item => item.title === 'vite-one').length, 1, 'same project reuses its window');
    await cdp.eval(`window.wincmuxWorkspaceViewer.revealPath(${JSON.stringify(path.join(project, 'note.txt'))}, state.selectedWorkspaceId)`);
    await cdp.eval(`window.wincmuxWorkspaceViewer.revealPath(${JSON.stringify(path.join(project, 'vite-one/index.html'))}, state.selectedWorkspaceId)`);
    await until(() => cdp.eval(`document.querySelector(".vite-preview-link:not([hidden])")?.href === ${JSON.stringify(first.url)}`), 'reselecting the entry restores the active address');
    const secondAddress = await open('vite-two');
    assert.match(secondAddress, /^http:\/\/127\.0\.0\.1:/);
    const second = await until(async () => (await targets()).find(item => item.title === 'vite-two'), 'second preview');
    const secondPage = await connect(port, child, item => item.id === second.id);
    previews.push(secondPage);
    await until(() => secondPage.eval('document.getElementById("proof").textContent === "vite-two JavaScript"'), 'second preview runs JavaScript');
    const ports = [first, second].map(item => Number(new URL(item.url).port));
    assert.equal(new Set([...ports, blockedPort]).size, 3, 'each preview avoids the busy port and uses its own listener');
    fs.writeFileSync(path.join(project, 'vite-one/app.js'), 'document.querySelector("#proof").textContent = "Live change";');
    await until(() => firstPage.eval('document.querySelector("#proof")?.textContent === "Live change"').catch(() => false), 'Vite updates the preview after a file changes');
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const screenshot = await firstPage.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'vite-web-preview.png'), Buffer.from(screenshot.data, 'base64'));
    }
    nativePreview('if (![PreviewWindow]::PostMessage($handle,0x0010,[IntPtr]::Zero,[IntPtr]::Zero)) { throw "Could not close the test window" }');
    await until(() => cdp.eval('document.querySelector(".vite-preview-link")?.hidden && !document.querySelector(".vite-preview-card button").hidden'), 'closing the preview restores the open button');
    await until(() => fetch(first.url, {signal:AbortSignal.timeout(1000)}).then(()=>false,()=>true), 'closing the preview releases its port');
    assert.equal(await secondPage.eval('document.getElementById("proof").textContent'), 'vite-two JavaScript');
    console.log('Web preview showed the active address, reused the open window, reloaded changes, and released only its port when closed.');
  } finally {
    previews.forEach(page => page.close());
    occupied.close();
  }
}

async function verifyProfileRenewal(cdp) {
  await cdp.eval(`(() => {
    const key = (...parts) => "wincmux.accounts.v1." + JSON.stringify(parts);
    window.renewalTest = { ctx: {scope:"renewal-fixture", workspace:"first"}, calls:0, signedOut:false, offset:0 };
    const fixture = window.renewalTest;
    const realNow = Date.now;
    Date.now = () => realNow() + fixture.offset;
    fixture.record = key("renewal", "renewal-fixture", "claude", "demo");
    fixture.trigger = document.createElement("button");
    fixture.trigger.textContent = "Tool profiles";
    document.body.append(fixture.trigger);
    localStorage.setItem(key("renewal-fixture", "claude"), JSON.stringify([
      {id:"demo",name:"Work",expected:"profile@example.test",identityChecked:true}
    ]));
    window.wincmuxAccounts.watchRenewal(() => fixture.ctx, (_ctx, tool, id, usage) => {
      if (tool !== "claude" || id !== "demo") return {state:"signed_out"};
      fixture.calls++;
      return fixture.signedOut ? {state:"signed_out"} : {authenticated:true,email:"profile@example.test"};
    }, fixture.trigger);
  })()`);
  const read = code => cdp.eval(`(() => {const f=renewalTest;return (${code})})()`);
  const trigger = code => cdp.eval(`(() => {const f=renewalTest;${code};window.dispatchEvent(new Event("wincmux-profile-context"))})()`);
  await until(() => read('f.calls === 1 && localStorage.getItem(f.record)'), 'first profile check with manager closed');
  await trigger('f.ctx.workspace="second"');
  await sleep(100);
  assert.equal(await read('f.calls'), 1, 'a project switch in the same account scope does not recheck');
  await trigger('f.offset+=1800001; f.signedOut=true');
  await until(() => read('!f.trigger.querySelector(".account-renewal-badge").hidden && document.querySelector(".ui-toast[data-severity=warning]:popover-open")?.textContent.includes("Work")'), 'confirmed expiry opens warning and updates badge');
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'profile-renewal-warning.png'), Buffer.from(screenshot.data, 'base64'));
  }
  await cdp.eval('document.querySelector(".ui-toast button").click()');
  await trigger('f.offset+=1800001');
  await until(() => read('f.calls === 3'), 'expiry rechecked on schedule');
  assert.equal(await read('Boolean(document.querySelector(".ui-toast:popover-open"))'), false, 'known expiry does not repeat its toast');
  await trigger('f.offset+=1800001; f.signedOut=false');
  await until(() => read('f.trigger.querySelector(".account-renewal-badge").hidden'), 'healthy profile clears badge');
  console.log('Profile polling deduplicated project switches, and notified only on confirmed sign-out.');
}

async function run() {
  const repo = path.resolve(__dirname, '../../..');
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-viewer-'));
  const project = path.join(temp, 'project');
  fs.mkdirSync(project);
  const git = (...args) => execFileSync('git', ['-C', project, ...args], { windowsHide: true });
  git('init');
  git('config', 'user.email', 'viewer@example.invalid');
  git('config', 'user.name', 'Viewer Test');
  fs.writeFileSync(path.join(project, 'note.txt'), 'before\n');
  git('add', 'note.txt');
  git('commit', '-m', 'Initial');
  fs.writeFileSync(path.join(project, 'both.txt'), 'original\n');
  git('add', 'both.txt');
  git('commit', '-m', 'Add dual change fixture');
  fs.writeFileSync(path.join(project, 'note.txt'), 'after\n');
  fs.writeFileSync(path.join(project, 'both.txt'), 'staged\n');
  git('add', 'both.txt');
  fs.writeFileSync(path.join(project, 'both.txt'), 'unstaged\n');
  fs.mkdirSync(path.join(project, 'src'));
  fs.mkdirSync(path.join(project, 'target'));
  fs.writeFileSync(path.join(project, 'src', 'test_alpha.py'), 'search result\n');
  fs.writeFileSync(path.join(project, 'src', 'test_beta.py'), 'different text\n');
  fs.writeFileSync(path.join(project, 'src', 'syntax.py'), 'import os\r\nfrom pathlib import Path\r\n# comment\r\nvalue = "hello"\r\n');
  fs.writeFileSync(path.join(project, 'src', 'syntax.js'), 'import { readFile } from "node:fs";\nconst count = 42; // comment\n');
  fs.writeFileSync(path.join(project, 'src', 'syntax.ps1'), '$name = "hello"\nWrite-Host $name\n');
  fs.writeFileSync(path.join(project, 'src', 'mystery.txt'), 'import os\n');
  fs.writeFileSync(path.join(project, 'guide.md'), '# Guide\n\n- Item\n\n```python\nprint("hi")\n```\n\n<script>alert("x")</script>\n');
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# test agent instructions\n');
  fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# test Claude instructions\n');
  fs.mkdirSync(path.join(project, '.agents', 'skills', 'team'), { recursive: true });
  fs.mkdirSync(path.join(project, '.codex', 'skills', 'review'), { recursive: true });
  fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(project, '.codex', 'config.toml'), 'model = "test-model"\n');
  fs.writeFileSync(path.join(project, '.claude', 'settings.json'), '{"permissions":{"allow":[]}}\n');
  fs.writeFileSync(path.join(project, '.agents', 'skills', 'team', 'SKILL.md'), '# team skill\n');
  fs.writeFileSync(path.join(project, '.codex', 'skills', 'review', 'SKILL.md'), '# review skill\n');
  fs.writeFileSync(path.join(project, 'target', 'test_hidden.py'), 'excluded result\n');
  fs.writeFileSync(path.join(project, 'pixel.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9bMZsAAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(path.join(project, 'page.html'), '<h1>HTML preview</h1><script>parent.__htmlExecuted=true</script>');
  fs.writeFileSync(path.join(project, 'large-page.html'), '<h1>Large HTML preview</h1>' + ' '.repeat(8 * 1024 * 1024));
  const pdfContent = 'BT /F1 24 Tf 20 100 Td (PDF preview) Tj ET';
  const pdfObjects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(pdfContent)} >>\nstream\n${pdfContent}\nendstream`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  pdfObjects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  fs.writeFileSync(path.join(project, 'document.pdf'), pdf);
  const port = await portNumber();
  const executable = process.env.WINCMUX_VIEWER_TEST_EXE || path.join(repo, 'apps/desktop-tauri/src-tauri/target/debug/wincmux-tauri.exe');
  const child = spawn(executable,
    ['--benchmark-hidden'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
      ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp, 'data'),
      WINCMUX_TAURI_PIPE: '\\\\.\\pipe\\wincmux-viewer-' + randomUUID(),
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`
    } });
  let cdp;
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const capture = async (name) => {
    if (!process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) return;
    await cdp.eval(`(()=>{const toggle=document.getElementById('toggleNotificationPanelBtn');if(getComputedStyle(document.querySelector('.panel-right')).display!=='none')toggle.click();document.getElementById('workspaceContent').style.setProperty('--viewer-width','62%');document.querySelectorAll('.ws-path').forEach(node=>{if(node.textContent.includes('wincmux-viewer-'))node.textContent='C:/demo/project'})})()`);
    await sleep(200);
    const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, name), Buffer.from(screenshot.data, 'base64'));
  };
  try {
    try { cdp = await connect(port, child); }
    catch (error) { throw new Error(`${error.message}\n${stderr}`); }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try { await until(() => cdp.eval('typeof state!=="undefined" && state.bootstrapReady===true', 5000), 'bootstrap'); break; }
      catch (error) {
        if (attempt === 2 || !String(error).includes('CDP request timed out')) throw error;
        cdp.close();
        try { cdp = await connect(port, child); }
        catch (reconnectError) { throw new Error(`${reconnectError.message}\n${stderr}`); }
      }
    }
    console.log('viewer test: bootstrap');
    const ws = await cdp.eval(`rpc('workspace.create',${JSON.stringify({ name: 'Viewer test', path: project, backend: 'custom' })})`);
    await cdp.eval(`loadWorkspaces().then(()=>switchWorkspace(${JSON.stringify(ws.workspace.id)}))`);
    if (process.argv.includes('--profile-renewal')) {
      await verifyProfileRenewal(cdp);
      return;
    }
    if (process.argv.includes('--web-preview')) {
      await verifyProfileRenewal(cdp);
      await verifyWebPreview(cdp, project, port, child);
      return;
    }
    if (process.argv.includes('--terminal-paths')) {
      await verifyTerminalPaths(cdp, project);
      return;
    }
    await cdp.eval(`(()=>{window.__originalStart=paneHandlers.startSessionForPane;window.__launchCalls=[];paneHandlers.startSessionForPane=async (...args)=>{window.__launchCalls.push(args);return 'test-session'};window.__hookChoice=startShellCommandForPane(state.selectedPaneId,'claude',{force:false})})()`);
    await until(() => cdp.eval('document.getElementById("workspaceHookDialog").open'), 'Claude hook choice');
    await capture('installed-claude-hook-choice.png');
    assert.equal(await cdp.eval('document.getElementById("workspaceHookTitle").textContent'), 'Claude Code 훅 등록');
    await cdp.eval('document.getElementById("workspaceHookWithout").click()');
    assert.equal(await cdp.eval('window.__hookChoice'), 'test-session');
    assert.equal(await cdp.eval('window.__launchCalls.length'), 1, 'Claude launch continues without hooks');
    await cdp.eval('paneHandlers.startSessionForPane=window.__originalStart');
    assert.equal(fs.existsSync(path.join(project, '.claude', 'settings.local.json')), false, 'skipping Claude hooks leaves settings untouched');
    fs.writeFileSync(path.join(project, '.codex', 'hooks.json'), '{broken json');
    await cdp.eval(`(()=>{window.__originalStart=paneHandlers.startSessionForPane;window.__launchCalls=[];paneHandlers.startSessionForPane=async (...args)=>{window.__launchCalls.push(args);return 'test-session'};window.__hookChoice=startShellCommandForPane(state.selectedPaneId,'codex',{force:false})})()`);
    await until(() => cdp.eval('document.getElementById("workspaceHookDialog").open'), 'Codex hook choice');
    await cdp.eval('document.getElementById("workspaceHookRegister").click()');
    await until(() => cdp.eval('!document.getElementById("workspaceHookError").hidden'), 'Codex hook registration error');
    await capture('installed-codex-hook-error.png');
    assert.equal(await cdp.eval('document.getElementById("workspaceHookPrompt").value.includes("\\n워크스페이스:")'), true, 'failure prompt has readable lines');
    assert.equal(await cdp.eval('document.getElementById("workspaceHookPrompt").value.includes("hooks.json")'), true);
    await cdp.eval(`(()=>{window.__hookCopied=null;window.wincmux.clipboardWrite=async text=>{window.__hookCopied=text};document.getElementById('workspaceHookCopy').click()})()`);
    await until(() => cdp.eval('window.__hookCopied?.includes("hooks.json")'), 'copyable hook error prompt');
    fs.unlinkSync(path.join(project, '.codex', 'hooks.json'));
    await cdp.eval('document.getElementById("workspaceHookRegister").click()');
    assert.equal(await cdp.eval('window.__hookChoice'), 'test-session');
    assert.equal(await cdp.eval('window.__launchCalls.length'), 1, 'Codex launch continues after hook registration');
    await cdp.eval('paneHandlers.startSessionForPane=window.__originalStart');
    assert.equal(fs.existsSync(path.join(project, '.codex', 'hooks.json')), true, 'Codex hook registration writes settings');
    assert.equal(await cdp.eval('document.getElementById("statusBar").textContent.includes("Hook 등록 완료")'), true, 'successful registration is reported');
    const externalPath = path.join(temp, 'external-workspace');
    fs.mkdirSync(externalPath);
    const external = await cdp.eval(`rpc('workspace.create',${JSON.stringify({ name: 'MCP-created workspace', path: externalPath, backend: 'custom' })})`);
    await until(() => cdp.eval(`state.workspaces.some(item => item.id === ${JSON.stringify(external.workspace.id)})`), 'external workspace appears in sidebar state');
    await cdp.eval(`rpc('workspace.delete',${JSON.stringify({ id: external.workspace.id })})`);
    await until(() => cdp.eval(`!state.workspaces.some(item => item.id === ${JSON.stringify(external.workspace.id)})`), 'external workspace removal appears in sidebar state');
    await until(() => cdp.eval('!!document.querySelector(".launch-viewer-card[data-viewer-tab=files]")'), 'viewer launcher');
    assert.equal(await cdp.eval('document.querySelector(".launch-viewer-card[data-viewer-tab=files]").getBoundingClientRect().top < document.querySelector(".pane-terminal-overlay").getBoundingClientRect().bottom'), true);
    const beforeSessions = await cdp.eval('Object.keys(state.paneSessions).length');
    await cdp.eval('document.querySelector(".launch-viewer-card[data-viewer-tab=files]").click()');
    assert.equal(await cdp.eval('document.getElementById("workspaceViewer").hidden'), false);
    assert.equal(await cdp.eval('Object.keys(state.paneSessions).length'), beforeSessions);
    assert.equal(await cdp.eval('document.getElementById("viewerTree").getBoundingClientRect().right < document.querySelector(".workspace-viewer-preview").getBoundingClientRect().left'), true);
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="note.txt"]')`), 'file tree');
    assert.equal(await cdp.eval('document.getElementById("viewerListTitle").textContent'), '파일 목록');
    const narrowRows=await cdp.eval(`(() => {
      const sidebar=document.querySelector('.workspace-viewer-sidebar');
      const main=document.getElementById('viewerMain');
      main.style.setProperty('--viewer-nav-width','140px');
      try {
        const bounds=sidebar.getBoundingClientRect();
        const folder=document.getElementById('viewerFolderBar');
        const search=document.getElementById('viewerSearchForm').getBoundingClientRect();
        const tree=document.getElementById('viewerTree').getBoundingClientRect();
        return {bottom:folder.getBoundingClientRect().bottom,searchTop:search.top,searchBottom:search.bottom,treeTop:tree.top,treeHeight:tree.height,
          overflow:[...folder.querySelectorAll('button,summary')].filter(button=>button.checkVisibility() && button.getBoundingClientRect().right>bounds.right+1).map(button=>button.id || button.tagName)};
      } finally { main.style.removeProperty('--viewer-nav-width'); }
    })()`);
    assert(narrowRows.bottom <= narrowRows.searchTop+1 && narrowRows.searchBottom <= narrowRows.treeTop+1 && narrowRows.treeHeight>30 && !narrowRows.overflow.length,JSON.stringify(narrowRows));
    console.log('viewer test: file tree');
    const filterLayout = await cdp.eval(`(() => {
      const main=document.getElementById('viewerMain');
      const original=main.style.getPropertyValue('--viewer-nav-width');
      document.getElementById('viewerSearchOptionsToggle').click();
      const panel=document.getElementById('viewerSearchOptionsPanel');
      const trigger=document.getElementById('viewerRules');
      const widths=[190,255].map(width=>{
        main.style.setProperty('--viewer-nav-width',width+'px');
        const bounds=trigger.getBoundingClientRect();
        const title=trigger.querySelector('.rule-trigger-title').getBoundingClientRect();
        return [...trigger.querySelectorAll('.rule-trigger-counts > span')].every(node=>{
          const rect=node.getBoundingClientRect();
          return rect.top>=title.bottom && rect.right<=bounds.right && rect.left>=bounds.left;
        }) && panel.scrollWidth<=panel.clientWidth+1;
      });
      const {x,y,width,height}=panel.getBoundingClientRect();
      return {widths,original,clip:{x,y,width,height,scale:2}};
    })()`);
    assert.deepEqual(filterLayout.widths,[true,true]);
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const shot=await cdp.request('Page.captureScreenshot',{format:'png',clip:filterLayout.clip});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'filter-panel.png'),Buffer.from(shot.data,'base64'));
    }
    await cdp.eval(`document.getElementById('viewerSearchOptionsToggle').click();document.getElementById('viewerMain').style.setProperty('--viewer-nav-width',${JSON.stringify(filterLayout.original)})`);
    const openFolderRules = () => cdp.eval("document.getElementById('viewerRules').click()");
    await openFolderRules();
    await cdp.eval("document.querySelector('.viewer-rule-dialog [data-bulk]').click();document.querySelector('.viewer-rule-dialog [data-cancel]').click()");
    assert(await cdp.eval(`!!document.querySelector('#viewerTree button[title="target"]')`));
    await openFolderRules();
    await cdp.eval("document.querySelector('.viewer-rule-dialog [data-bulk]').click()");
    await capture('folder-exclusion-settings.png');
    await cdp.eval("document.querySelector('.viewer-rule-dialog [data-apply]').click()");
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="src"]') && !document.querySelector('#viewerTree button[title="target"]')`), 'bulk hides generated folders');
    await openFolderRules();
    await cdp.eval("document.querySelector('.viewer-rule-dialog [data-reset]').click();document.querySelector('.viewer-rule-dialog [data-apply]').click()");
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="target"]')`), 'restore list defaults');
    const menuAction = (path, label) => cdp.eval(`(() => {
      const row=[...document.querySelectorAll('#viewerTree button')].find(row => row.title===${JSON.stringify(path)});
      row.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,clientX:80,clientY:180}));
      const action=[...document.querySelectorAll('.viewer-hide-menu button')].find(button=>button.textContent===${JSON.stringify(label)});
      if (!action || action.disabled) throw Error('Menu action unavailable');
      action.click();
    })()`);
    await cdp.eval("window.__originalWrite=window.wincmux.clipboardWrite;window.wincmux.clipboardWrite=async text=>{window.__copiedText=text}");
    try {
      await menuAction('note.txt','내용 복사');
      await until(() => cdp.eval('window.__copiedText') .then(text => text === fs.readFileSync(path.join(project,'note.txt'),'utf8')), 'copy whole file without selecting it');
      await menuAction('note.txt','절대 경로 복사');
      assert.equal(await cdp.eval('window.__copiedText'), path.join(project,'note.txt'));
      await menuAction('note.txt','상대 경로 복사');
      assert.equal(await cdp.eval('window.__copiedText'), 'note.txt');
    } finally {
      await cdp.eval('window.wincmux.clipboardWrite=window.__originalWrite');
    }
    await menuAction('note.txt','파일 복사');
    await menuAction('src','여기에 붙여넣기');
    await until(() => fs.existsSync(path.join(project,'src','note.txt')), 'context menu paste into clicked folder');
    assert.deepEqual(fs.readFileSync(path.join(project,'src','note.txt')), fs.readFileSync(path.join(project,'note.txt')));
    fs.unlinkSync(path.join(project,'src','note.txt'));
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="src"]')`), 'tree after context paste');
    await cdp.eval(`document.querySelector('#viewerTree button[title="src"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 64, clientY: 150 }))`);
    assert(await cdp.eval("document.querySelector('.viewer-hide-menu').matches(':popover-open')"));
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const shot = await cdp.request('Page.captureScreenshot', {format:'png', fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'viewer-context-menu.png'), Buffer.from(shot.data,'base64'));
    }
    await cdp.eval("[...document.querySelectorAll('.viewer-hide-menu button')].find(button=>button.textContent==='폴더 숨기기').click()");
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="note.txt"]') && !document.querySelector('#viewerTree button[title="src"]')`), 'folder hidden');
    await cdp.eval("document.getElementById('manageHiddenFolders').click()");
    assert.equal(await cdp.eval("document.querySelector('.viewer-hidden-dialog[open] .viewer-hidden-list span').textContent"), 'src');
    await cdp.eval(`(() => {
      const dialog=document.querySelector('.viewer-hidden-dialog:not(.viewer-rule-dialog)');
      dialog.close();
      const key=Object.keys(localStorage).find(key=>key.startsWith('wincmux.viewer.hiddenFolders.') && !key.endsWith('.rules'));
      const extra=Array.from({length:10},(_,i)=>'nested/example'+(i+1));
      localStorage.setItem(key,JSON.stringify(['src',...extra]));
      document.getElementById('manageHiddenFolders').click();
    })()`);
    await capture('hidden-folders.png');
    assert.deepEqual(await cdp.eval(`(() => {
      const dialog=document.querySelector('.viewer-hidden-dialog:not(.viewer-rule-dialog)');
      const [prev,next,close]=dialog.querySelectorAll('.viewer-folder-actions button');
      const names=()=>[...dialog.querySelectorAll('.viewer-hidden-list span')].map(node=>node.textContent);
      const first=names();
      next.click();
      const last=names();
      dialog.querySelector('.viewer-hidden-list button').click();
      const clamped=names().length===10 && next.disabled;
      const sort=dialog.querySelector('select');
      sort.value='desc';sort.dispatchEvent(new Event('change'));
      const descending=names()[0];
      const search=dialog.querySelector('input');
      const query=value=>{search.value=value;search.dispatchEvent(new Event('input'));return names()};
      const numeric=query('2.');
      const path=query('NESTED/EXAMPLE10');
      const empty=query('unused').length===0;
      close.click();
      return {first:first[0],count:first.length,last,clamped,descending,numeric,path,empty};
    })()`), {first:'example1',count:10,last:['src'],clamped:true,descending:'example10',numeric:['example2'],path:['example10'],empty:true});
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="src"]')`), 'folder restored');
    const previewLoading = await cdp.eval(`(()=>{window.__viewerOriginalAction=window.wincmux.viewerAction;window.wincmux.viewerAction=async(...args)=>{if(args[0]==='viewer-preview')await new Promise(resolve=>setTimeout(resolve,900));return window.__viewerOriginalAction(...args)};document.querySelector('#viewerTree button[title="note.txt"]').click();return !!document.querySelector('#viewerPreview .viewer-preview-loading')&&document.getElementById('viewerPreview').getAttribute('aria-busy')==='true'})()`);
    assert.equal(previewLoading, true, 'file click immediately shows preview loading');
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const shot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'local-preview-loading.png'), Buffer.from(shot.data, 'base64'));
    }
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("after")'), 'text preview');
    await cdp.eval('window.wincmux.viewerAction=window.__viewerOriginalAction');
    assert.equal(await cdp.eval('document.querySelector("#viewerPreview .workspace-viewer-line-number")?.textContent'), '1');
    await cdp.eval(`(()=>{const input=document.getElementById('viewerFindInput');input.value='after';input.dispatchEvent(new Event('input'))})()`);
    assert.equal(await cdp.eval('document.getElementById("viewerFindCount").textContent'), '1/1');
    assert.equal(await cdp.eval('document.querySelector("#viewerPreview mark")?.textContent'), 'after');
    await cdp.eval(`(async()=>{window.wincmux.clipboardWrite=async text=>{window.__viewerCopiedText=text};document.getElementById('viewerCopyPath').click()})()`);
    assert.equal((await cdp.eval('window.__viewerCopiedText')).endsWith('\\note.txt'), true);
    await cdp.eval('document.getElementById("viewerCopyContent").click()');
    assert.equal(await cdp.eval('window.__viewerCopiedText'), 'after\n');
    await cdp.eval(`document.querySelector('#viewerTree button[title="guide.md"]').click()`);
    await until(() => cdp.eval('document.querySelector("#viewerPreview .workspace-viewer-markdown h1")?.textContent === "Guide"'), 'Markdown document view');
    assert.equal(await cdp.eval('document.querySelector("#viewerPreview .workspace-viewer-markdown li")?.textContent'), 'Item');
    assert.equal(await cdp.eval('document.querySelector("#viewerPreview .workspace-viewer-markdown script")'), null);
    await cdp.eval(`(()=>{const input=document.getElementById('viewerFindInput');input.value='Guide';input.dispatchEvent(new Event('input'))})()`);
    await until(() => cdp.eval('document.querySelector("#viewerPreview mark")?.textContent === "Guide"'), 'Markdown source search');
    await cdp.eval('document.getElementById("viewerMarkdownToggle").click()');
    await until(() => cdp.eval('document.querySelector("#viewerPreview .workspace-viewer-markdown h1")?.textContent === "Guide"'), 'Markdown document restored');
    await cdp.eval('document.getElementById("viewerMarkdownToggle").click()');
    await until(() => cdp.eval('document.querySelector("#viewerPreview .workspace-viewer-code-line")?.textContent.includes("# Guide")'), 'Markdown source view');
    await cdp.eval(`(()=>{const input=document.getElementById('viewerSearchInput');input.value='**/test_*.py';document.getElementById('viewerSearchForm').requestSubmit()})()`);
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="src/test_alpha.py"]')`), 'pattern search');
    console.log('viewer test: pattern search');
    assert.equal(await cdp.eval(`!!document.querySelector('#viewerTree button[title="target/test_hidden.py"]')`), false);
    await cdp.eval(`document.querySelector('#viewerTree button[title="src/test_alpha.py"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("search result")'), 'search result preview');
    await capture('search-0.2.83.png');
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'search-viewer.png'), Buffer.from(screenshot.data, 'base64'));
    }
    await cdp.eval(`(()=>{document.getElementById('viewerRules').click();const dialog=document.querySelector('.viewer-rule-dialog');const row=[...dialog.querySelectorAll('tbody tr')].find(row=>row.cells[0].textContent.includes('target'));row.querySelector('input').click();row.querySelectorAll('input')[1].click();dialog.querySelector('[data-apply]').click()})()`);
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="target/test_hidden.py"]')`), 'include excluded folders');
    await cdp.eval(`document.getElementById('viewerRules').click();document.querySelector('.viewer-rule-dialog input[aria-label^="target · 목록 숨김"]').click();document.querySelector('.viewer-rule-dialog [data-apply]').click()`);
    await cdp.eval('document.getElementById("viewerSearchClear").click()');
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="note.txt"]')`), 'tree after clear');
    const folderLoading = await cdp.eval(`(()=>{window.__viewerOriginalAction=window.wincmux.viewerAction;window.wincmux.viewerAction=async(...args)=>{if(args[0]==='viewer-list')await new Promise(resolve=>setTimeout(resolve,900));return window.__viewerOriginalAction(...args)};document.querySelector('#viewerTree button[title="src"]').click();return !!document.querySelector('#viewerTree .viewer-tree-loading')&&!!document.querySelector('#viewerTree [aria-busy=true]')})()`);
    assert.equal(folderLoading, true, 'folder expansion immediately shows loading');
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const shot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'local-folder-loading.png'), Buffer.from(shot.data, 'base64'));
    }
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="src/test_alpha.py"]')`), 'expanded folder');
    await cdp.eval('window.wincmux.viewerAction=window.__viewerOriginalAction');
    await cdp.eval('document.getElementById("viewerFocusFolder").click()');
    await until(() => cdp.eval('document.getElementById("viewerFolderPath").textContent === "src" && !document.querySelector(\'#viewerTree button[title="note.txt"]\')'), 'focused folder only');
    assert.equal(await cdp.eval('document.getElementById("viewerSearchScope").checked'), true);
    await cdp.eval('document.getElementById("viewerParentFolder").click()');
    await until(() => cdp.eval('document.getElementById("viewerFolderPath").textContent === "워크스페이스 전체" && !!document.querySelector(\'#viewerTree button[title="note.txt"]\')'), 'return to workspace');
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="src/test_alpha.py"]')`), 'expanded folder restored');
    await cdp.eval(`document.querySelector('#viewerTree button[title="src/syntax.py"]').click()`);
    await until(() => cdp.eval('document.querySelector("#viewerPreview .hljs-keyword")?.textContent === "import"'), 'Python syntax highlighting');
    assert.equal(await cdp.eval('document.getElementById("viewerLanguageSelect").options[0].textContent'), '언어 자동 · python');
    await cdp.eval(`(()=>{document.getElementById('viewerLanguageSearchBtn').click();const input=document.getElementById('viewerLanguageSearch');input.value='py';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))})()`);
    assert.equal(await cdp.eval('document.getElementById("viewerLanguageSelect").value'), 'python');
    assert.equal(await cdp.eval('document.querySelector("#viewerPreview .hljs-comment")?.textContent'), '# comment');
    await cdp.eval(`document.querySelector('#viewerTree button[title="src/syntax.js"]').click()`);
    await until(() => cdp.eval('document.querySelector("#viewerPreview .hljs-keyword")?.textContent === "import"'), 'JavaScript syntax highlighting');
    assert.equal(await cdp.eval('document.querySelector("#viewerPreview .hljs-string")?.textContent'), '"node:fs"');
    assert.equal(await cdp.eval('document.querySelector("#viewerPreview .hljs-number")?.textContent'), '42');
    // PowerShell is not in the core highlight.js bundle: it must not be loaded until a .ps1 file needs it.
    // Highlighting may run in a worker (no window.hljs) or on the main thread fallback, so check both.
    assert.equal(await cdp.eval('!document.querySelector(\'script[src*="languages/powershell"]\') && !window.hljs?.getLanguage?.("powershell")'), true, 'PowerShell grammar is not preloaded');
    await cdp.eval(`document.querySelector('#viewerTree button[title="src/syntax.ps1"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerLanguageSelect").options[0].textContent === "언어 자동 · powershell" && !!document.querySelector("#viewerPreview .workspace-viewer-code-text .hljs-variable")'), 'on-demand PowerShell grammar');
    assert.equal(await cdp.eval('document.getElementById("viewerLanguageSelect").value'), '', 'PowerShell detected automatically, not forced');
    assert.equal(await cdp.eval('document.getElementById("viewerLanguageSelect").title'), '자동 감지: powershell · 내장 강조');
    assert.equal(await cdp.eval('!window.hljs || !!window.hljs.getLanguage("powershell")'), true, 'main-thread fallback registered the PowerShell grammar');
    const powershellTokens = JSON.parse(await cdp.eval(`JSON.stringify([...document.querySelectorAll('#viewerPreview .workspace-viewer-code-text')].slice(0, 2).map((code) => ({
      text: code.textContent,
      tokens: [...code.querySelectorAll('span')].map((span) => [span.className, span.textContent])
    })))`));
    assert.deepEqual(powershellTokens, [
      { text: '$name = "hello"', tokens: [['hljs-variable', '$name'], ['hljs-string', '"hello"']] },
      { text: 'Write-Host $name', tokens: [['hljs-built_in', 'Write-Host'], ['hljs-variable', '$name']] }
    ], 'PowerShell tokens match the source text and variable values');
    await cdp.eval(`document.querySelector('#viewerTree button[title="src/mystery.txt"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("import os")'), 'unknown language source');
    await cdp.eval(`(()=>{const select=document.getElementById('viewerLanguageSelect');select.value='python';select.dispatchEvent(new Event('change'))})()`);
    await until(() => cdp.eval('document.querySelector("#viewerPreview .hljs-keyword")?.textContent === "import"'), 'manual language selection');
    await cdp.eval('document.getElementById("viewerRefresh").click()');
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="src/test_alpha.py"]')`), 'expanded folder after refresh');
    await cdp.eval(`(()=>{document.getElementById('viewerSearchScope').checked=true;document.getElementById('viewerContentInput').value='search result';document.getElementById('viewerSearchForm').requestSubmit()})()`);
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="src/test_alpha.py"]')`), 'scoped content search');
    console.log('viewer test: content search');
    await cdp.eval(`document.querySelector('#viewerTree button[title="src/test_alpha.py"]').click()`);
    await until(() => cdp.eval('document.querySelector("#viewerPreview mark")?.textContent === "search result"'), 'content match in preview');
    assert.equal(await cdp.eval('document.querySelector("#viewerPreview .workspace-viewer-code-line.target .workspace-viewer-line-number")?.textContent'), '1');
    assert.equal(await cdp.eval(`!!document.querySelector('#viewerTree button[title="src/test_beta.py"]')`), false);
    assert.equal(await cdp.eval('document.querySelector("#viewerTree .workspace-viewer-search-snippet")?.textContent.includes("1행")'), true);
    assert.equal(await cdp.eval('document.querySelector("#viewerTree .workspace-viewer-search-result").getBoundingClientRect().height < 36'), true, 'search result fits one row');
    await cdp.eval('document.getElementById("viewerSearchClear").click()');
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="note.txt"]')`), 'tree after content search');
    await cdp.eval(`document.querySelector('#viewerTree button[title="src"]').click()`);
    await cdp.eval('document.getElementById("viewerSaveFolder").click()');
    assert.equal(await cdp.eval('document.getElementById("viewerSaveFolder").dataset.paneIcon'), "folderSaved");
    assert.equal(await cdp.eval('document.getElementById("viewerSavedFolderFeedback").textContent.includes("등록 완료")'), true);
    await capture('saved-folder-feedback.png');
    await cdp.eval(`document.querySelector('#viewerTree button[title="target"]').click();document.getElementById('viewerSaveFolder').click()`);
    await cdp.eval('document.getElementById("viewerSavedFolderMode").click()');
    await capture('folder-picker-modal.png');
    await cdp.eval(`(()=>{const dialog=document.querySelector('.viewer-folder-dialog');dialog.querySelector('input[value=saved]').click();dialog.querySelector('input[type=checkbox][value=target]').click();dialog.querySelector('.viewer-folder-actions button:last-child').click()})()`);
    await until(() => cdp.eval('document.querySelector("#viewerTree .workspace-viewer-saved-heading")?.textContent.includes("src")'), 'saved folder view');
    assert.equal(await cdp.eval('document.getElementById("viewerSavedFolderMode").textContent.includes("1/2")'), true);
    assert.equal(await cdp.eval('document.querySelectorAll("#viewerTree .workspace-viewer-saved-heading").length'), 1);
    assert.equal(await cdp.eval(`!!document.querySelector('#viewerTree button[title="note.txt"]')`), false);
    await cdp.eval('document.getElementById("viewerSearchInput").value="test_*.py";document.getElementById("viewerSearchForm").requestSubmit()');
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="src/test_alpha.py"]')`), 'search one selected folder');
    assert.equal(await cdp.eval(`!!document.querySelector('#viewerTree button[title="target/test_hidden.py"]')`), false);
    await cdp.eval('document.getElementById("viewerSearchClear").click()');
    await cdp.eval(`(()=>{document.getElementById('viewerSavedFolderMode').click();const dialog=document.querySelector('.viewer-folder-dialog');dialog.querySelector('input[type=checkbox][value=target]').click();dialog.querySelector('.viewer-folder-actions button:last-child').click()})()`);
    await until(() => cdp.eval('document.querySelectorAll("#viewerTree .workspace-viewer-saved-heading").length === 2'), 'multiple saved folders');
    await capture('saved-folder-groups.png');
    assert.equal(await cdp.eval(`(() => { const heading=document.querySelector('#viewerTree .workspace-viewer-saved-heading'); const toggle=heading.querySelector('.viewer-saved-toggle'); const remove=heading.querySelector('.viewer-saved-remove'); return toggle.textContent.includes('src') && remove.textContent==='해제' && Math.abs(toggle.getBoundingClientRect().top-remove.getBoundingClientRect().top)<3 && remove.getBoundingClientRect().right<=heading.getBoundingClientRect().right; })()`), true, 'saved folder controls share heading row');
    await cdp.eval(`document.querySelector('#viewerTree .workspace-viewer-saved-heading .viewer-saved-toggle').click()`);
    assert.equal(await cdp.eval(`document.querySelector('#viewerTree .workspace-viewer-saved-group .workspace-viewer-saved-children').hidden`), true, 'saved folder children collapse');
    await capture('saved-folder-collapsed.png');
    assert.equal(await cdp.eval(`document.querySelectorAll('#viewerTree .workspace-viewer-saved-heading').length`), 2, 'other saved group remains');
    await cdp.eval(`document.querySelector('#viewerTree .workspace-viewer-saved-heading .viewer-saved-toggle').click()`);
    assert.equal(await cdp.eval(`document.querySelector('#viewerTree .workspace-viewer-saved-group .workspace-viewer-saved-children').hidden`), false, 'saved folder children expand');
    await cdp.eval('document.getElementById("viewerSearchInput").value="test_*.py";document.getElementById("viewerSearchForm").requestSubmit()');
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="target/test_hidden.py"]')`), 'search multiple selected folders');
    await cdp.eval('document.getElementById("viewerSearchClear").click()');
    await cdp.eval(`(()=>{document.getElementById('viewerSavedFolderMode').click();const dialog=document.querySelector('.viewer-folder-dialog');dialog.querySelector('input[value=all]').click();dialog.querySelector('.viewer-folder-actions button:last-child').click()})()`);
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="note.txt"]')`), 'all folders view');
    await cdp.eval('document.getElementById("viewerSearchOptionsToggle").click();document.getElementById("viewerSearchExtensions").click()');
    await capture('local-extension-modal.png');
    await cdp.eval('document.querySelector(".viewer-extension-dialog input[value=md]").click();document.querySelector(".viewer-extension-dialog .viewer-extension-apply").click()');
    await until(() => cdp.eval(`!document.querySelector('#viewerTree button[title="note.txt"]')`), 'extension filtered tree');
    await cdp.eval('document.getElementById("viewerSearchExtensions").click();document.querySelector(".viewer-extension-dialog input[value=md]").click();document.querySelector(".viewer-extension-dialog .viewer-extension-apply").click()');
    await cdp.eval('document.getElementById("viewerSearchOptionsToggle").click()');
    await until(() => cdp.eval(`!!document.querySelector('#viewerTree button[title="note.txt"]')`), 'extension filter cleared');
    await cdp.eval(`document.querySelector('#viewerTree button[title="note.txt"]').click()`);
    await cdp.eval('document.getElementById("viewerCopyFile").click(); document.querySelector(".workspace-viewer-root").click(); document.getElementById("viewerPasteFile").click()');
    await until(() => fs.existsSync(path.join(project, 'note (copy).txt')), 'file copy');
    assert.equal(fs.readFileSync(path.join(project, 'note.txt'), 'utf8'), 'after\n');
    await until(() => cdp.eval(`(() => {
      if (!document.querySelector('#viewerTree button[title="note (copy).txt"]')) return false;
      const pixel = document.querySelector('#viewerTree button[title="pixel.png"]');
      pixel?.click();
      return !!pixel;
    })()`), 'image in refreshed file tree after copy');
    await until(() => cdp.eval('document.querySelector("#viewerPreview img")?.src.startsWith("data:image/png;base64,")'), 'image preview');
    await cdp.eval(`document.querySelector('#viewerTree button[title="page.html"]').click()`);
    await until(() => cdp.eval('document.querySelector("#viewerPreview iframe")?.srcdoc.includes("HTML preview")'), 'HTML preview');
    await capture('html-viewer.png');
    await cdp.eval(`document.querySelector('#viewerTree button[title="large-page.html"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("8MB")'), 'large HTML limit').catch(async error => {
      throw new Error(error.message + ' ' + JSON.stringify(await cdp.eval('({limit:document.querySelector("#viewerPreviewLimit").value,title:document.querySelector("#viewerPreviewTitle").textContent,body:document.querySelector("#viewerPreview").textContent.slice(0,200),message:document.querySelector("#viewerMessage").textContent})')));
    });
    assert.equal(await cdp.eval('document.getElementById("previewSizeMenu").matches(":popover-open")'), true);
    await cdp.eval('document.getElementById("viewerPreviewLimit").value="16";document.getElementById("viewerPreviewLimit").dispatchEvent(new Event("change"))');
    await until(() => cdp.eval('document.querySelector("#viewerPreview iframe")?.srcdoc.includes("Large HTML preview")'), 'expanded HTML preview');
    await capture('large-html-viewer.png');
    assert.equal(await cdp.eval('document.querySelector("#viewerPreview iframe").getAttribute("sandbox")'), '');
    assert.equal(await cdp.eval('window.__htmlExecuted === true'), false);
    assert.equal(await cdp.eval('document.getElementById("viewerDownload").disabled'), false);
    await cdp.eval(`(async()=>{window.__originalViewerAction=window.wincmux.viewerAction;window.wincmux.viewerAction=async(action,path,payload)=>action==='viewer-download'?{path:'saved.html'}:window.__originalViewerAction(action,path,payload);document.getElementById('viewerDownload').click()})()`);
    await until(() => cdp.eval('document.getElementById("viewerMessage").textContent.includes("saved.html")'), 'download action');
    await cdp.eval('window.wincmux.viewerAction=window.__originalViewerAction');
    await cdp.eval(`document.querySelector('#viewerTree button[title="document.pdf"]').click()`);
    await until(() => cdp.eval('document.querySelector("#viewerPreview iframe")?.src.startsWith("blob:")'), 'PDF preview');
    await sleep(500);
    await capture('pdf-viewer.png');
    if (process.env.WINCMUX_VIEWER_MEDIA_ONLY) return;
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'folder-viewer.png'), Buffer.from(screenshot.data, 'base64'));
    }
    await cdp.eval('document.querySelector(".launch-viewer-card[data-viewer-tab=git]").click()');
    await until(() => cdp.eval(`!!document.querySelector('#viewerGitList button[title="note.txt"]')`), 'Git status');
    console.log('viewer test: git status');
    await cdp.eval(`document.querySelector('#viewerGitList button[title="note.txt"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("+after")'), 'Git diff');
    assert.equal(await cdp.eval('!!document.querySelector("#viewerPreview .workspace-viewer-diff-line.added")'), true);
    assert.equal(await cdp.eval('!!document.querySelector("#viewerPreview .workspace-viewer-diff-line.removed")'), true);
    assert.equal(await cdp.eval(`document.querySelectorAll('#viewerGitList button[title="both.txt"]').length`), 2);
    await cdp.eval(`document.querySelector('#viewerGitList button[title="both.txt"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("+staged")'), 'staged diff');
    await cdp.eval(`document.querySelectorAll('#viewerGitList button[title="both.txt"]')[1].click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("+unstaged")'), 'unstaged diff');
    await capture('git-0.2.83.png');
    console.log('viewer test: git diffs');
    await cdp.eval('document.getElementById("viewerRefresh").click()');
    await until(() => cdp.eval(`document.querySelectorAll('#viewerGitList button[title="both.txt"]')[1]?.classList.contains('selected')`), 'Git selection after refresh');
    await cdp.eval('document.getElementById("viewerPrevious").click()');
    assert.equal(await cdp.eval('document.querySelectorAll("#viewerGitList button.selected").length'), 1);
    await cdp.eval(`document.getElementById('viewerGitList').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))`);
    await until(() => cdp.eval(`document.querySelectorAll('#viewerGitList button[title="both.txt"]')[1]?.classList.contains('selected')`), 'keyboard Git navigation');
    for (let index = 0; index < 101; index += 1) fs.writeFileSync(path.join(project, `zz-page-${String(index).padStart(3, '0')}.txt`), '');
    await cdp.eval('document.getElementById("viewerRefresh").click()');
    await until(() => cdp.eval('!document.getElementById("viewerGitNextPage").disabled'), 'next Git page');
    await cdp.eval('document.getElementById("viewerGitNextPage").click()');
    await until(() => cdp.eval('document.getElementById("viewerGitPageLabel").textContent === "2페이지" && !!document.querySelector("#viewerGitList button[title^=zz-page-]")'), 'second Git page');
    await cdp.eval('document.getElementById("viewerGitPrevPage").click()');
    await until(() => cdp.eval('document.getElementById("viewerGitPageLabel").textContent === "1페이지"'), 'first Git page');
    await cdp.eval('openWsInfoPanel(selectedWorkspace(), document.getElementById("workspaceViewerBtn"))');
    const quickActions = await cdp.eval('[...document.querySelectorAll("#wsQuickActions button")].map(button=>button.textContent)');
    const localized = await cdp.eval(`Object.fromEntries(['Files','Explorer','VSCode','Git','Git diff','Agent Assets','Input Assets','+ Terminal'].map(k=>[k,wincmuxI18n.t(k)]))`);
    for (const action of ['Files', 'Explorer', 'VSCode', 'Git', 'Git diff', 'Agent Assets', 'Input Assets', '+ Terminal']) {
      assert.ok(quickActions.includes(localized[action]), `${action} action is available`);
    }
    const clickQuick = (label) => cdp.eval(`([...document.querySelectorAll('#wsQuickActions button')].find(button=>button.textContent===${JSON.stringify(localized[label])})).click()`);
    await cdp.eval('window.__externalCalls=[];window.wincmux.openInExplorer=async path=>window.__externalCalls.push(["Explorer",path]);window.wincmux.openInVscode=async path=>window.__externalCalls.push(["VSCode",path])');
    await clickQuick('Explorer');
    const tools=await cdp.eval('window.__TAURI__.core.invoke("desktop_action",{action:"workspace-tools",params:{}})');
    await cdp.eval("window.wincmuxWorkspaceTools.refresh()");
    assert.equal(await cdp.eval('document.querySelector("#wsQuickActions [data-tool=vscode]").disabled'),!tools.vscode);
    await clickQuick('VSCode');
    assert.equal(await cdp.eval('window.__externalCalls.length'), tools.vscode?2:1);
    await clickQuick('Git');
    await until(() => cdp.eval('document.getElementById("wsGitSummary").textContent.includes("Branch:")'), 'workspace Git summary');
    await until(() => cdp.eval('!!document.getElementById("wsScanBtn")'), 'long-file scan action');
    await cdp.eval('document.getElementById("wsScanBtn").click()');
    await until(() => cdp.eval('document.getElementById("wsScanArea").textContent.includes(wincmuxI18n.t("No files over 1000 lines found."))'), 'long-file scan');
    await clickQuick('Agent Assets');
    await until(() => cdp.eval(`document.getElementById('viewerAgentsTab').classList.contains('active') && !!document.querySelector('#viewerAgentList button[title="AGENTS.md"]')`), 'agent files tab');
    console.log('viewer test: agent files');
    assert.equal(await cdp.eval('document.getElementById("wsAgentAssets").style.display'), 'none');
    const agentGroups = await cdp.eval(`[...document.querySelectorAll('#viewerAgentList .workspace-viewer-agent-group')].map(section=>[section.querySelector('.workspace-viewer-agent-group-toggle').textContent,section.querySelector('.workspace-viewer-row')?.title])`);
    assert.ok(agentGroups.some(([label, file]) => label.includes('.agents') && file === '.agents/skills/team/SKILL.md'));
    assert.ok(agentGroups.some(([label]) => label.includes('.codex')));
    assert.equal(await cdp.eval(`!!document.querySelector('#viewerAgentList button[title=".codex/skills/review/SKILL.md"]')`), true);
    await cdp.eval(`(()=>{const group=[...document.querySelectorAll('#viewerAgentList .workspace-viewer-agent-group')].find(section=>section.querySelector('.workspace-viewer-agent-group-toggle').textContent.includes('.agents'));group.querySelector('.workspace-viewer-agent-group-toggle').click()})()`);
    assert.equal(await cdp.eval(`document.querySelector('#viewerAgentList button[title=".agents/skills/team/SKILL.md"]').parentElement.hidden`), true);
    await cdp.eval(`(()=>{const group=[...document.querySelectorAll('#viewerAgentList .workspace-viewer-agent-group')].find(section=>section.querySelector('.workspace-viewer-agent-group-toggle').textContent.includes('.agents'));group.querySelector('.workspace-viewer-agent-group-toggle').click()})()`);
    await cdp.eval(`document.querySelector('#viewerAgentList button[title=".codex/skills/review/SKILL.md"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("review skill")'), 'grouped agent file preview');
    await capture('agent-0.2.83.png');
    await cdp.eval(`document.querySelector('#viewerAgentList button[title="AGENTS.md"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("test agent instructions")'), 'agent file preview');
    await cdp.eval(`document.querySelector('#viewerPreview button').click();document.querySelector('#viewerPreview textarea').value='# updated instructions\\n';document.querySelectorAll('#viewerPreview button')[0].click()`);
    await until(() => fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8').includes('updated instructions'), 'agent file edit');
    await cdp.eval('document.getElementById("viewerCodexTab").click()');
    await until(() => cdp.eval(`document.getElementById('viewerAgentHookStatus').textContent.includes('Codex 훅') && !!document.querySelector('#viewerAgentList button[title=".codex/config.toml"]')`), 'Codex settings tab');
    await capture('installed-codex-viewer.png');
    assert.equal(await cdp.eval(`(()=>{const tabs=document.querySelector('.workspace-viewer-tabs').getBoundingClientRect();const setup=document.getElementById('viewerAgentSetup').getBoundingClientRect();const main=document.getElementById('viewerMain').getBoundingClientRect();return Math.abs(tabs.bottom-setup.top)<3&&Math.abs(setup.bottom-main.top)<3&&main.height>200})()`), true, 'agent settings sit directly above the file list');
    assert.equal(await cdp.eval(`!!document.querySelector('#viewerAgentList button[title="CLAUDE.md"]')`), false);
    await cdp.eval(`document.querySelector('#viewerAgentList button[title=".codex/config.toml"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("test-model")'), 'Codex config preview');
    await cdp.eval('document.getElementById("viewerAgentHookRegister").click()');
    await until(() => fs.existsSync(path.join(project, '.codex', 'hooks.json')), 'Codex hook registration');
    await until(() => cdp.eval(`document.getElementById('viewerAgentHookStatus').textContent.includes('등록됨') && !!document.querySelector('#viewerAgentList button[title=".codex/hooks.json"]')`), 'Codex hook status and file');
    await until(() => cdp.eval(`(() => {
      const row = document.querySelector('#viewerAgentList button[title=".codex/hooks.json"]');
      if (!row) return false;
      row.click();
      return true;
    })()`), 'select refreshed .codex/hooks.json');
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("UserPromptSubmit")'), 'Codex hook preview');
    await cdp.eval('document.getElementById("viewerClaudeTab").click()');
    await until(() => cdp.eval(`document.getElementById('viewerAgentHookStatus').textContent.includes('Claude 훅') && !!document.querySelector('#viewerAgentList button[title=".claude/settings.json"]')`), 'Claude settings tab');
    await capture('installed-claude-viewer.png');
    assert.equal(await cdp.eval(`!!document.querySelector('#viewerAgentList button[title="AGENTS.md"]')`), false);
    await cdp.eval(`document.querySelector('#viewerAgentList button[title=".claude/settings.json"]').click()`);
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("permissions")'), 'Claude settings preview');
    await cdp.eval('document.getElementById("viewerAgentHookRegister").click()');
    await until(() => fs.existsSync(path.join(project, '.claude', 'settings.local.json')), 'Claude hook registration');
    await until(() => cdp.eval(`document.getElementById('viewerAgentHookStatus').textContent.includes('등록됨') && !!document.querySelector('#viewerAgentList button[title=".claude/settings.local.json"]')`), 'Claude hook status and file');
    await until(() => cdp.eval(`(() => {
      const row = document.querySelector('#viewerAgentList button[title=".claude/settings.local.json"]');
      if (!row) return false;
      row.click();
      return true;
    })()`), 'select refreshed .claude/settings.local.json');
    await until(() => cdp.eval('document.getElementById("viewerPreview").textContent.includes("PermissionRequest")'), 'Claude hook preview');
    await cdp.eval('openWsInfoPanel(selectedWorkspace(), document.getElementById("workspaceViewerBtn"))');
    await clickQuick('Input Assets');
    await until(() => cdp.eval('!!document.getElementById("wsInputAssets").dataset.assets'), 'input assets');
    await clickQuick('Files');
    await until(() => cdp.eval('document.getElementById("wsInfoOverlay").style.display==="none" && !document.getElementById("viewerSearchForm").hidden'), 'Files quick action');
    assert.equal(await cdp.eval(`(()=>{const tabs=document.querySelector('.workspace-viewer-tabs').getBoundingClientRect();const main=document.getElementById('viewerMain').getBoundingClientRect();return Math.abs(tabs.bottom-main.top)<3&&main.height>200})()`), true, 'file list starts directly below the tabs');
    await cdp.eval('openWsInfoPanel(selectedWorkspace(), document.getElementById("workspaceViewerBtn"))');
    await clickQuick('Git diff');
    await until(() => cdp.eval('document.getElementById("wsInfoOverlay").style.display==="none" && document.getElementById("viewerGitTab").classList.contains("active")'), 'Git diff quick action');
    assert.equal(await cdp.eval('Object.keys(state.paneSessions).length'), beforeSessions);
    const otherProject = path.join(temp, 'other-project');
    fs.mkdirSync(otherProject);
    const other = await cdp.eval(`rpc('workspace.create',${JSON.stringify({ name: 'Other viewer test', path: otherProject, backend: 'custom' })})`);
    await cdp.eval('loadWorkspaces()');
    await cdp.eval(`openWsInfoPanel(state.workspaces.find(ws=>ws.id===${JSON.stringify(other.workspace.id)}),document.getElementById('workspaceViewerBtn'))`);
    await clickQuick('Git diff');
    await until(() => cdp.eval(`state.selectedWorkspaceId===${JSON.stringify(other.workspace.id)}`), 'cross-workspace Git viewer');
    await cdp.eval('window.wincmuxWorkspaceViewer.open("codex")');
    await until(() => cdp.eval('document.getElementById("viewerAgentHookStatus").textContent.includes("0/6")'), 'other workspace Codex hook status');
    assert.equal(await cdp.eval(`!!document.querySelector('#viewerAgentList button[title=".codex/config.toml"]')`), false);
    assert.equal(await cdp.eval('Object.keys(state.paneSessions).length'), 0);
    await cdp.eval(`runWorkspaceTransition(${JSON.stringify(ws.workspace.id)},{reason:'test',forceLayout:true,autoSession:false})`);
    await cdp.eval('openWsInfoPanel(selectedWorkspace(), document.getElementById("workspaceViewerBtn"))');
    const sessionsBeforeTerminal = await cdp.eval('Object.keys(state.paneSessions).length');
    const originalPane = await cdp.eval('state.selectedPaneId');
    const panesBeforeTerminal = await cdp.eval('leafPanes().length');
    await clickQuick('+ Terminal');
    await until(() => cdp.eval(`leafPanes().length === ${panesBeforeTerminal} && state.selectedPaneId === ${JSON.stringify(originalPane)} && !state.paneSessions[state.selectedPaneId] && state.paneViews.get(state.selectedPaneId)?.overlayEl.dataset.mode === 'empty'`), 'Terminal quick action reuses empty pane and opens chooser');
    assert.equal(await cdp.eval('Object.keys(state.paneSessions).length'), sessionsBeforeTerminal);
    await cdp.eval('document.querySelector(".group-add").click()');
    await cdp.eval(`(()=>{const form=document.querySelector('.group-create-inline');form.querySelector('input').value='Custom';form.requestSubmit()})()`);
    await until(() => cdp.eval('state.paneGroups.find(group=>group.id===state.selectedGroupId)?.name === "Custom" && !!document.querySelector(".pane-empty-create")'), 'new group is empty');
    await cdp.eval('document.querySelector(".pane-empty-create").click()');
    await until(() => cdp.eval('groupForPane(state.selectedPaneId)?.name === "Custom" && !state.paneSessions[state.selectedPaneId] && !!document.querySelector(".pane-leaf")'), 'terminal created in group');
    const customPane = await cdp.eval('state.selectedPaneId');
    assert.equal(await cdp.eval(`groupIdForNewPaneSession(${JSON.stringify(customPane)},'claude',[]) === state.selectedGroupId`), true);
    const beforeSplit = await cdp.eval('leafPanes().length');
    await cdp.eval(`onSplit(${JSON.stringify(customPane)},'horizontal')`);
    await until(() => cdp.eval(`leafPanes().length === ${beforeSplit}+1 && groupForPane(state.selectedPaneId)?.name === "Custom" && !state.paneSessions[state.selectedPaneId]`), 'split stays in group').catch(async error => { throw Error(`${error.message}; ${JSON.stringify(await cdp.eval('({leaves:leafPanes().length,selected:state.selectedPaneId,group:groupForPane(state.selectedPaneId)?.name,sessions:Object.keys(state.paneSessions),status:statusBar.title})'))}`); });
    assert.equal(await cdp.eval('document.querySelectorAll(".pane-leaf").length'), 2);
    assert.equal(await cdp.eval(`(async()=>{const paneId=state.selectedPaneId;state.dormantPaneSessions[paneId]={workspace_id:state.selectedWorkspaceId,pane_id:paneId,session_id:'old-claude',spawn_cmd:'claude',spawn_args:'[]',spawn_cwd:selectedWorkspace().path};await startSessionForPane(paneId,{force:true});const view=state.paneViews.get(paneId);return !state.paneSessions[paneId] && view.overlayEl.dataset.mode==='empty' && !!view.overlayLaunchEl.querySelector('.launch-profile-card[data-profile-id="powershell"]')})()`), true, 'new terminal does not restore saved Claude');
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, 'git-viewer.png'), Buffer.from(screenshot.data, 'base64'));
    }
    await verifyTerminalPaths(cdp, project);
    console.log('Workspace viewer smoke test passed.');
  } finally {
    if (cdp) {
      await cdp.eval("rpc('runtime.shutdown_all',{confirmed:true})", 2000).catch(() => {});
      cdp.close();
    }
    if (child.exitCode === null) child.kill();
    if (child.exitCode === null) {
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(3000)]);
    }
    child.stdout.destroy();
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
run().catch((error) => { console.error(error); process.exitCode = 1; });
