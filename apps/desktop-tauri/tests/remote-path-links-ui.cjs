const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { until, portNumber, connect } = require('./benchmark.cjs');

const project = process.argv.includes('--images') ? '/tmp/WinCMux 이미지 테스트' : '/tmp/wincmux-path-fixture';
const directory = 'z-folder-with-a-long-name/nested/reports';
const file = directory + '/z-report.html';
const quoted = directory + '/한 글.md';
const docker = (args, input) => execFileSync('docker', args, { input, encoding: 'utf8', windowsHide: true }).trim();
const setup = [
  'set -eu',
  'mkdir -p "$1/$2" /run/sshd /root/.ssh',
  'i=0; while [ "$i" -lt 151 ]; do touch "$1/a-$i" "$1/$2/a-$i.html"; i=$((i+1)); done',
  'printf "<h1>Report fixture</h1>" > "$1/$3"',
  'printf "# Unicode fixture" > "$1/$4"',
  'printf "<h1>Expanded preview</h1>" > "$1/$2/zz-large.html"; head -c 8388608 /dev/zero | tr "\\000" " " >> "$1/$2/zz-large.html"',
  'ln -s "$3" "$1/inside-link.html"',
  'ln -s z-folder-with-a-long-name "$1/inside-dir"',
  'ln -s /etc "$1/outside"',
  'ssh-keygen -A',
  'ssh-keygen -q -t ed25519 -N "" -f /tmp/path-fixture-key',
  'cat /tmp/path-fixture-key.pub > /root/.ssh/authorized_keys',
  '/usr/sbin/sshd -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no'
].join('\n');

const claudeFixture = String.raw`#!/usr/bin/env python3
import os
import sys
import tty

if '--version' in sys.argv:
    print('2.1.0 (Claude Code fixture)')
    sys.exit()
if '--help' in sys.argv:
    print('--resume --fork-session --session-id')
    sys.exit()
if '--session-id' in sys.argv and os.path.exists('.test-conversation-id'):
    import json
    session = sys.argv[sys.argv.index('--session-id')+1]
    folder = os.path.expanduser('~/.claude/projects/') + os.getcwd().replace('/', '-')
    with open(os.path.join(folder,session+'.jsonl'),'w') as output:
        print(json.dumps(dict(sessionId=session,type='user',cwd=os.getcwd(),message=dict(content='Fresh fixture'))),file=output)
    with open('.test-conversation-id','w') as output:
        output.write(session)

tty.setraw(0)
rule = '─' * 24
begin, end = b'\x1b[200~', b'\x1b[201~'
buffer = b''
draft = None
count = 0

def screen(lines, receipt=''):
    rows = ['Claude Code vFixture', receipt, rule, '❯ ' + lines[0], *['  ' + line for line in lines[1:]], rule]
    cursor = '\x1b[' + str(len(rows) - 1) + ';3H'
    os.write(1, ('\x1b[2J\x1b[H' + '\r\n'.join(rows) + cursor).encode())

os.write(1, b'\x1b[?2004h\x1b[?1004h')
resume = 'RESUMED ' + sys.argv[sys.argv.index('--resume') + 1] if '--resume' in sys.argv else ''
screen([''], resume)
while True:
    chunk = os.read(0, 4096)
    if not chunk:
        break
    buffer += chunk
    while buffer:
        if buffer.startswith(begin):
            tail = buffer.find(end, len(begin))
            if tail < 0:
                break
            draft = buffer[len(begin):tail].decode()
            buffer = buffer[tail + len(end):]
            if len(draft.encode()) > 16000:
                assert draft == '한🧪\n' * 131072, ('missing or repeated input',len(draft.encode()),repr(draft[:12]),repr(draft[-12:]))
                screen(['[Pasted text: 1 MiB]'])
            else:
                screen(draft.split('\n'))
        elif begin.startswith(buffer):
            break
        else:
            if buffer.startswith(b'\r'):
                if draft is None:
                    os.write(1, b'\x1b[1;1HUnexpected extra Enter')
                else:
                    count += 1
                    if draft.endswith('이미지 비교 테스트'):
                        import re
                        paths = re.findall(r'"([^"]+\.(?:png|webp))"', draft)
                        assert len(paths)==2 and len(set(paths))==2
                        for item in paths:
                            assert os.path.dirname(item)==os.path.join(os.getcwd(),'.wincmux/input-assets/images')
                            header = open(item,'rb').read(12)
                            assert header[:8]==b'\x89PNG\r\n\x1a\n' if item.endswith('.png') else header[8:]==b'WEBP'
                        open('.image-receipt','w').write(draft)
                    receipt = '1 MiB' if len(draft.encode()) == 1048576 else draft.replace('\n', ' | ')
                    screen([''], 'Accepted ' + str(count) + ': ' + receipt)
                    draft = None
            buffer = buffer[1:]
`;

async function openProject(page, mode, container, profile, fingerprints) {
  if (mode === 'ssh') {
    await page.eval('document.querySelector("#newSshMode").click(); for (const [key,value] of Object.entries('
      + JSON.stringify(profile) + ')) document.getElementById(key).value = value; document.querySelector("#connectionForm").requestSubmit()');
    await until(() => page.eval('document.querySelector("#authDialog").open || !document.querySelector("#workspace").hidden'), 'SSH authentication');
    if (await page.eval('document.querySelector("#authDialog").open')) {
      assert(fingerprints.includes(await page.eval('document.querySelector("#authFingerprint").textContent')));
      await page.eval('document.querySelector("#authSubmit").click()');
    }
    await until(() => page.eval('!document.querySelector("#workspace").hidden && !document.querySelector("#disconnect").disabled'), 'SSH connected and its initial workspace is ready');
  } else {
    const value = JSON.stringify(container);
    await until(() => page.eval('[...document.querySelector("#container").options].some(option => option.value === ' + value + ')'), 'Docker fixture listed');
    await page.eval('const container = document.querySelector("#container"); container.value = ' + value
      + '; container.dispatchEvent(new Event("change", {bubbles: true}))');
  }
  await page.request('Emulation.setDeviceMetricsOverride', { width: 1550, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.eval(`
    window.openedWebLinks = [];
    window.wincmuxTerminalLinks.open = async url => window.openedWebLinks.push(url);
    const createLinks = window.wincmuxTerminalLinks.create;
    window.wincmuxTerminalLinks.create = (...args) => {
      const links = createLinks(...args);
      const attach = links.attach;
      links.attach = terminal => { window.pathTestTerminal = terminal; attach(terminal); };
      return links;
    };
    document.querySelector('#directory').value = ` + JSON.stringify(project) + `;
    document.querySelector('#targetForm').requestSubmit();
  `);
  // The tab shows the folder name (.environment-label); the full path is in its title.
  await until(() => page.eval('(tab => tab?.title.includes(' + JSON.stringify(project) + ') && tab.querySelector(".environment-label")?.textContent === '
    + JSON.stringify(project.split('/').filter(Boolean).at(-1) || project) + ')(document.querySelector("#environmentTabs [aria-pressed=true]")) && Boolean(window.pathTestTerminal?.element?.getClientRects().length)'), 'project shell opened');
  await until(() => page.eval('(() => {const term = pathTestTerminal; const buf = term.buffer.active;'
    + ' return Boolean(buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true).trim());})()'), 'shell prompt rendered');
}

async function clickOutput(page, line, ctrl = true) {
  await page.eval('new Promise(resolve => pathTestTerminal.write("\\x1b[2J\\x1b[H" + ' + JSON.stringify(line) + ' + "\\x1b[K", resolve))');
  const point = await page.eval('(() => {const term = pathTestTerminal; const rect = term.element.querySelector(".xterm-screen").getBoundingClientRect();'
    + ' const cell = term._core._renderService.dimensions.css.cell; return {x:rect.left + 5.5 * cell.width,y:rect.top + 0.5 * cell.height};})()');
  const options = { ...point, modifiers: ctrl ? 2 : 0 };
  await page.request('Input.dispatchMouseEvent', { type: 'mouseMoved', ...options, y: point.y + 30 });
  await page.request('Input.dispatchMouseEvent', { type: 'mouseMoved', ...options });
  await page.request('Input.dispatchMouseEvent', { type: 'mousePressed', ...options, button: 'left', clickCount: 1 });
  await page.request('Input.dispatchMouseEvent', { type: 'mouseReleased', ...options, button: 'left', clickCount: 1 });
}

async function verifyPaths(page, mode) {
  const selected = value => 'Boolean([...document.querySelectorAll("#entries button.active")].find(row => row.dataset.relative === '
    + JSON.stringify(value) + '))';
  const notice = expression => `document.querySelector("#notice").hidden &&
    ${expression}.test(document.querySelector(".ui-toast:popover-open")?.textContent || "")`;
  const dismiss = async () => {
    await page.eval('document.querySelector(".ui-toast:popover-open button").click()');
    assert.equal(await page.eval('document.querySelector("#notice").hidden && !document.querySelector(".ui-toast:popover-open")'), true);
  };
  await clickOutput(page, project + '/' + file, false);
  assert.equal(await page.eval('document.querySelector("#remoteViewer").hidden'), true);
  await clickOutput(page, 'https://example.com/report.html?file=/tmp/foo', false);
  await until(() => page.eval('window.openedWebLinks.length === 1'), 'HTTP link routes to the browser');
  await clickOutput(page, '\x1b]8;;https://example.com/docs\x1b\\' + project + '/' + file + '\x1b]8;;\x1b\\');
  await until(() => page.eval('window.openedWebLinks.length === 2'), 'explicit web target beats path-like label');
  assert.deepEqual(await page.eval('window.openedWebLinks'), ['https://example.com/report.html?file=/tmp/foo', 'https://example.com/docs']);
  await clickOutput(page, '\x1b]8;;ftp://example.com/file.txt\x1b\\' + project + '/' + file + '\x1b]8;;\x1b\\');
  await until(() => page.eval(notice('/HTTP 또는 HTTPS/')), 'unsupported explicit link beats the path-like label');
  await dismiss();
  assert.equal(await page.eval('document.querySelector("#remoteViewer").hidden'), true);

  await clickOutput(page, project + '/' + file);
  await until(() => page.eval(selected(file)), 'report on later root and child pages selected', 25000)
    .catch(async error => {
      const state = await page.eval('({notice:document.querySelector("#notice").textContent, hidden:document.querySelector("#remoteViewer").hidden,'
        + ' location:document.querySelector("#location").title, entries:document.querySelector("#entries").textContent.slice(-250),'
        + ' row:pathTestTerminal.buffer.active.getLine(pathTestTerminal.buffer.active.viewportY)?.translateToString(true),'
        + ' hover:pathTestTerminal.element.title, project:document.querySelector("#environmentTabs [aria-pressed=true]")?.title, label:document.querySelector("#environmentTabs [aria-pressed=true] .environment-label")?.textContent})');
      throw new Error(error.message + ' ' + JSON.stringify(state));
    });
  const result = await page.eval(`(() => {
    const active = document.querySelector('#entries button.active');
    const list = document.querySelector('#entries').getBoundingClientRect();
    const row = active.getBoundingClientRect();
    return {focused: document.activeElement === active, inView: row.top >= list.top - 1 && row.bottom <= list.bottom + 1,
      folders: [...document.querySelectorAll('#entries [data-scope][aria-expanded=true]')].map(button => button.dataset.scope)};
  })()`);
  assert.equal(result.focused && result.inView, true);
  assert.deepEqual(result.folders, ['z-folder-with-a-long-name', 'z-folder-with-a-long-name/nested', directory]);

  await clickOutput(page, project + '/missing.md');
  await until(() => page.eval('document.querySelector("#search").value === "missing.md" && /일치하는 파일이 없습니다|No matching files/.test(document.querySelector("#preview").textContent)'), 'empty filename search');
  await clickOutput(page, project + '/old/z-report.html입니다');
  await until(() => page.eval('document.querySelector("#search").value === "z-report.html" && document.querySelector(".viewer-search-hit")?.title === ' + JSON.stringify(file)), 'remote basename candidate');
  await page.eval('document.querySelector(".viewer-search-hit").click()');
  await until(() => page.eval(selected(file)), 'open the chosen remote candidate');
  for (const [suffix, message] of [
    ['-wrong/report.html', '/작업공간 밖|outside/'],
    ['/outside/passwd', '/작업공간 밖|outside/'],
    ['/inside-link.html', '/지원하지 않는|does not support/'],
    ['/inside-dir/nested/reports/z-report.html', '/지원하지 않는|does not support/']
  ]) {
    await clickOutput(page, project + suffix);
    await until(() => page.eval(notice(message)), 'notice for ' + suffix);
    await dismiss();
    assert.equal(await page.eval(selected(file)), true, 'invalid link keeps selected file');
  }
  const toggleFilter = () => page.eval(`
    document.querySelector('#searchOptionsToggle').click();
    document.querySelector('#searchExtensions').click();
    document.querySelector('.viewer-extension-dialog input[value=html]').click();
    document.querySelector('.viewer-extension-apply').click();
    document.querySelector('#searchOptionsToggle').click();
  `);
  const toast = (severity, pattern) => page.eval(`(() => {
    const toast = document.querySelector('.ui-toast[data-severity="${severity}"]:popover-open');
    return !!toast && ${pattern}.test(toast.textContent);
  })()`);
  await toggleFilter();
  await until(() => toast('info', '/\\.html/'), 'applying an extension filter shows an info toast');
  await clickOutput(page, directory + '/z-report.html');
  await until(() => page.eval(selected(file)), 'relative remote path selected from the workspace root');
  await clickOutput(page, project + '/' + directory);
  await until(() => page.eval('document.activeElement?.dataset.scope === ' + JSON.stringify(directory)), 'folder selected before choosing a relative file');
  await clickOutput(page, '../old-reports/z-report.html');
  await until(() => page.eval('document.querySelectorAll(".terminal-path-dialog .viewer-hidden-list button").length === 1'), 'remote search shows a candidate for an unknown parent directory')
    .catch(async error => {
      const result = await page.eval(`(() => {
        const term = pathTestTerminal;
        return { notice: document.getElementById('notice').textContent, dialog: document.querySelector('.terminal-path-dialog')?.textContent,
          hover: term.element.title, row: term.buffer.active.getLine(term.buffer.active.viewportY)?.translateToString(true) };
      })()`);
      throw Error(error.message + ' ' + JSON.stringify(result));
    });
  await page.eval('document.querySelector(".terminal-path-dialog .viewer-hidden-list button").click()');
  await until(() => page.eval(selected(file)), 'chosen relative candidate is visible in the remote tree');
  await clickOutput(page, '"' + project + '/' + quoted + '"');
  await until(() => page.eval(notice('/파일 필터|file filters/')), 'filtered file notice');
  await until(() => toast('warning', '/파일 필터|file filters/'), 'filtered file shows a warning toast');
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    const screenshot = await page.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, mode + '-file-filter-warning.png'), Buffer.from(screenshot.data, 'base64'));
  }
  await dismiss();
  await toggleFilter();
  await until(() => toast('info', '/모든 파일 유형|all file types/'), 'clearing the filter shows an info toast');
  await clickOutput(page, '"' + project + '/' + quoted + '"');
  await until(() => page.eval(selected(quoted)), 'quoted path with Unicode and a space selected');
  await until(() => page.eval('document.querySelector("#preview").textContent.includes("Unicode fixture")'), 'selected file preview loaded');
  await page.eval('if (document.getElementById("viewerFindBar").hidden) document.getElementById("markdownToggle").click()');
  await until(() => page.eval('!document.getElementById("viewerFindBar").hidden'), 'file search ready');
  assert.equal(await page.eval(`(() => {
    const input=document.getElementById("viewerFindInput");
    input.value="unicode fixture";
    input.dispatchEvent(new Event("input"));
    document.getElementById("viewerFindNext").click();
    return document.querySelector("#preview mark")?.textContent;
  })()`),"Unicode fixture");
  const uri = 'file://' + (project + '/' + quoted).split('/').map(encodeURIComponent).join('/') + '#L1';
  await clickOutput(page, '\x1b]8;;' + uri + '\x1b\\Open source\x1b]8;;\x1b\\');
  await until(() => page.eval('Boolean(document.querySelector("#preview .selected-line"))'), 'file URI hyperlinks open the line in the original SSH or Docker workspace');

  const bounds = await page.eval(`(() => {
    const sidebar = document.querySelector('.viewer-sidebar');
    sidebar.style.flexBasis = '145px';
    const controls = sidebar.querySelector('.viewer-saved-controls');
    const location = document.querySelector('#location');
    const measure = () => {
      const sidebarRect = sidebar.getBoundingClientRect();
      const rect = location.getBoundingClientRect();
      const outside = [...controls.querySelectorAll('button, summary')]
        .filter(b => b.getClientRects().length && !b.closest('.viewer-path-ancestors')
          && (b.matches('summary') || !b.closest('details:not([open])')))
        .filter(b => b.getBoundingClientRect().right > sidebarRect.right + 1)
        .map(b => b.textContent);
      return { height: rect.height, width: rect.width, overflow: controls.scrollWidth - controls.clientWidth, outside };
    };
    return { toolbar: measure(), title: location.title, folder: location.querySelector('.viewer-path-current')?.textContent };
  })()`);
  assert.equal(bounds.title, project + '/' + directory);
  assert.equal(bounds.folder, 'reports');
  for (const state of [bounds.toolbar]) {
    assert(state.width >= 130 && state.outside.length === 0, JSON.stringify(state));
    assert.equal(state.overflow, 0);
    assert(state.height < 35, 'long path occupies a single row');
  }
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    await page.eval('document.querySelector("#entries button.active").scrollIntoView({block:"nearest"})');
    const screenshot = await page.request('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, mode + '-path-links.png'), Buffer.from(screenshot.data, 'base64'));
  }
  await clickOutput(page, project + '/' + directory);
  await until(() => page.eval('document.activeElement?.dataset.scope === ' + JSON.stringify(directory)), 'folder selected');
  await page.eval('document.getElementById("previewLimit").value="8"');
  await clickOutput(page, project + '/' + directory + '/zz-large.html');
  await until(() => page.eval('document.getElementById("preview").textContent.includes("8MB") && document.getElementById("previewSizeMenu").matches(":popover-open")'), 'remote large HTML explanation and size menu', 30000);
  await page.eval('document.getElementById("previewLimit").value="16";document.getElementById("previewLimit").dispatchEvent(new Event("change"))');
  await until(() => page.eval('document.querySelector("#preview iframe")?.srcdoc.includes("Expanded preview")'), 'remote expanded HTML preview', 30000);
  console.log(mode + ' passed path links, pagination, filtering, and the narrow file toolbar in WebView2.');
}

async function verifyMultilineComposer(page, mode) {
  await page.eval('document.querySelector("#closeRemoteViewer").click(); document.querySelector("#newClaude").click()');
  await until(() => page.eval('document.querySelector("#remoteHookDialog").open'), 'Claude startup dialog');
  await page.eval('document.querySelector("#remoteHookWithout").click()');
  const prompt = 'document.querySelector(".pane .remote-composer .composer-entry textarea")';
  await until(() => page.eval('Boolean(' + prompt + ')'), 'Claude message composer');
  await until(() => page.eval('[...document.querySelectorAll(".remote-composer-actions button")].some(button => button.textContent === "전송")'),
    'Claude terminal ready to receive a message');
  if (process.argv.includes('--long-input')) {
    const send = extra => page.eval(`(() => {
      const input = ${prompt};
      input.value = '한🧪\\n'.repeat(131072) + ${JSON.stringify(extra)};
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
    })()`);
    await send('x');
    await until(() => page.eval(`new TextEncoder().encode(${prompt}.value).length === 1048577 &&
      ${prompt}.closest('form').querySelector('.remote-composer-message').textContent.includes('1,048,576')`),
      mode + ' rejected oversize and kept the editor draft');
    await send('');
    await until(() => page.eval(`(() => {
      const term = pathTestTerminal, buffer = term.buffer.active;
      const lines = Array.from({length:term.rows}, (_,i)=>buffer.getLine(buffer.baseY+i)?.translateToString(true));
      return lines.some(line=>line?.includes('Accepted 1: 1 MiB')) && !lines.some(line=>line?.includes('Unexpected extra Enter'))
        && ${prompt}.value === '' && !document.querySelector('.remote-composer-queue').children.length;
    })()`), mode + ' exact 1 MiB delivery', 30000).catch(async error => {
      const state = await page.eval(`(() => {
        const term = pathTestTerminal, buffer = term.buffer.active;
        return { screen: Array.from({length:term.rows}, (_,i)=>buffer.getLine(buffer.baseY+i)?.translateToString(true)).filter(Boolean),
          draft: ${prompt}.value.length, message: ${prompt}.closest('form').querySelector('.remote-composer-message').textContent,
          queue: document.querySelector('.remote-composer-queue').textContent.slice(0,100) };
      })()`);
      throw new Error(error.message + ' ' + JSON.stringify(state));
    });
    console.log(mode + ' kept the oversized draft and submitted the full UTF-8 payload once.');
    await page.eval(`(() => {
      const files = new DataTransfer();
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), c => c.charCodeAt(0));
      for (const name of ['a.png','b.png']) files.items.add(new File([png],name,{type:'image/png'}));
      ${prompt}.dispatchEvent(new ClipboardEvent('paste',{clipboardData:files,cancelable:true,bubbles:true}));
    })()`);
    const form = prompt + '.closest("form")';
    const pair = form + '.querySelectorAll(".terminalImages .attachment-preview").length === 2';
    await until(() => page.eval(pair), mode + ' attached both images');
    await send('');
    assert.ok(await page.eval(`${pair} && new TextEncoder().encode(${prompt}.value).length === 1048576 &&
      ${form}.querySelector('.remote-composer-message').textContent.includes('1,048,576')`),
      mode + ' kept the draft and both attachments when image references exceeded the limit');
    return;
  }
  await page.eval(String.raw`(() => {
    const input = document.querySelector('.pane .remote-composer .composer-entry textarea');
    input.value = '첫 줄\n둘째 줄\n셋째 줄';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  })()`);
  await until(() => page.eval(`(() => {
    const buffer = pathTestTerminal.buffer.active;
    const lines = Array.from({length: pathTestTerminal.rows}, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true));
    const queue = document.querySelector('.pane .remote-composer .remote-composer-queue');
    const textarea = document.querySelector('.pane .remote-composer .composer-entry textarea');
    // The queue list itself is never hidden; its parent <details class="composer-queue"> is what hides when it is empty.
    return lines.some(line => line?.includes('Accepted 1: 첫 줄 | 둘째 줄 | 셋째 줄'))
      && !lines.some(line => line?.includes('Accepted 2'))
      && !lines.some(line => line?.includes('Unexpected extra Enter'))
      && queue.children.length === 0
      && queue.closest('details.composer-queue').hidden
      && textarea.value === '';
  })()`), mode + ' submitted all three lines exactly once and removed the draft')
    .catch(async error => {
      const state = await page.eval(`(() => {
        const term = pathTestTerminal;
        const buffer = term.buffer.active;
        return {screen: Array.from({length: term.rows}, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true)).filter(Boolean),
          notice: document.querySelector('#notice').textContent,
          queue: document.querySelector('.remote-composer-queue')?.textContent,
          queueItems: document.querySelector('.remote-composer-queue')?.children.length,
          queueDetailsHidden: document.querySelector('.remote-composer-queue')?.closest('details.composer-queue')?.hidden,
          draft: document.querySelector('.pane .remote-composer .composer-entry textarea')?.value,
          message: document.querySelector('.remote-composer .composer-entry textarea')?.closest('form').querySelector('.remote-composer-message')?.textContent,
          agent: document.querySelector('.remote-agent-state')?.textContent};
      })()`);
      throw new Error(error.message + ' ' + JSON.stringify(state));
    });
  console.log(mode + ' submitted the three-line prompt through the real PTY and cleared the composer queue.');
}

async function verifyRemoteNotification(main, page, mode, container) {
  const id = randomUUID();
  const recovery = project + '/recovery-' + mode;
  docker(['exec', container, 'mkdir', '-p', recovery, '/root/.claude/projects/restore-fixture']);
  const transcript = JSON.stringify({ type: 'user', cwd: recovery, sessionId: id, message: { content:'Remote notification fixture' } }) + '\n';
  docker(['exec', '-i', container, 'sh', '-c', 'cat > "$1"', 'sh', '/root/.claude/projects/restore-fixture/' + id + '.jsonl'], transcript);
  const setTarget = targetPath => page.eval(`window.__TAURI__.core.invoke("ssh_workspace", ${JSON.stringify({
    action:'set-target',params:{path:targetPath,container:mode === 'docker' ? container : null}
  })})`);
  const stored = await setTarget(recovery);
  await setTarget(project);
  const parameters = {
    workspace_id:stored.notification_workspace, session_id:randomUUID(), kind:'task_done',
    title:'Remote notification fixture ' + mode, resume_context:{provider:'claude',id,profile_id:null}
  };
  const notice = (await main.eval('rpc("notify.push",' + JSON.stringify(parameters) + ')')).notification;
  const openHistory = () => page.eval('if (!document.getElementById("workspaceAlertDialog").open) document.getElementById("workspaceAlerts").click();document.getElementById("noticeTimeline").click()');
  const wrongWorkspace = 'remote:' + mode + ':' + Buffer.from(JSON.stringify(['unused-fixture-authority',null,recovery])).toString('base64url');
  const remoteRegistration = { id:wrongWorkspace,backend:mode,name:'Different environment',path:recovery };
  await main.eval('rpc("remote_project.register",' + JSON.stringify(remoteRegistration) + ')');
  const wrong = (await main.eval('rpc("notify.push",' + JSON.stringify({ ...parameters, workspace_id:wrongWorkspace, title:'Wrong environment fixture' }) + ')')).notification;
  await openHistory();
  const wrongSelector = `#noticeTimelineList [data-notice-id="${wrong.id}"] button`;
  await until(() => page.eval(`Boolean(document.querySelector(${JSON.stringify(wrongSelector)}))`), 'wrong-environment alert is listed');
  await page.eval(`document.querySelector(${JSON.stringify(wrongSelector)}).click()`);
  await until(() => page.eval('/먼저 연결|original notification environment/.test(document.querySelector(".ui-toast[data-severity=warning]:popover-open")?.textContent)'), 'remote alerts require the original connection');
  assert.equal((await main.eval('rpc("notify.get",{notification_id:' + JSON.stringify(wrong.id) + '})')).notification.read_at, null);
  await page.eval('document.getElementById("noticeGrouped").click()');
  const group = 'document.querySelector(' + JSON.stringify('#workspaceAlertList [data-workspace-id="' + wrongWorkspace + '"]') + ')';
  await until(() => page.eval('Boolean('+group+')'), 'grouped remote notifications');
  await page.eval(group+'.querySelector(".notification-group-toggle").click()');
  await page.eval(group+'.querySelector("summary").click()');
  assert.equal(await page.eval(group+'.querySelector("details[open] .notif-open").getClientRects().length'),1);
  await page.eval(group+'.querySelector(".notif-group-mark").click()');
  await until(() => main.eval('rpc("notify.get",{notification_id:' + JSON.stringify(wrong.id) + '}).then(r=>Boolean(r.notification.read_at))'), 'mark only one workspace read');
  assert.equal((await main.eval('rpc("notify.get",{notification_id:' + JSON.stringify(notice.id) + '})')).notification.read_at, null);
  await openHistory();
  const selector = `#noticeTimelineList [data-notice-id="${notice.id}"] .notif-open`;
  await until(() => page.eval(`/대화 재개|Resume conversation/.test(document.querySelector(${JSON.stringify(selector)})?.textContent)`), 'remote history exposes resume');
  await page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await until(() => page.eval('document.getElementById("remoteHookDialog").open'), 'remote resume in the recorded folder');
  await page.eval('document.getElementById("remoteHookWithout").click()');
  await until(() => page.eval(`(() => {
    const term=pathTestTerminal, buffer=term.buffer.active;
    return Array.from({length:term.rows},(_, row)=>buffer.getLine(buffer.baseY+row)?.translateToString(true))
      .some(line=>line?.includes("RESUMED " + ${JSON.stringify(id)}));
  })()`), 'remote reopens the exact recorded conversation');
  await until(() => main.eval('rpc("notify.get",{notification_id:' + JSON.stringify(notice.id) + '}).then(r=>Boolean(r.notification.read_at))'), 'remote alert is marked read after opening');
  const count = await page.eval('document.querySelectorAll(".pane[data-agent=claude]").length');
  await openHistory();
  await until(() => page.eval(`/터미널로 이동|Go to terminal/.test(document.querySelector(${JSON.stringify(selector)})?.textContent)`), 'resumed conversation has a terminal link');
  await page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await until(() => page.eval('document.querySelector("#workspaceAlertDialog[open]:not(:modal)") !== null && !!document.activeElement.closest(".pane")'), 'existing terminal is focused');
  assert.equal(await page.eval('document.querySelectorAll(".pane[data-agent=claude]").length'),count);
  console.log(mode + ' rejected a different environment and reopened and reused the recorded remote conversation.');
}

async function verifyHiddenWindow(page, mode) {
  const bounds = await page.eval(`(async () => {
    const win = window.__TAURI__.window.getCurrentWindow();
    const {width,height} = await win.innerSize();
    const rect = document.body.getBoundingClientRect();
    return {visible:await win.isVisible(),width,height,
      contentWidth:Math.round(rect.width * devicePixelRatio),
      contentHeight:Math.round(rect.height * devicePixelRatio)};
  })()`);
  assert.equal(bounds.visible,false,mode+' benchmark must not show a native window');
  assert.ok(bounds.width > 0 && bounds.height > 0 && Math.abs(bounds.width-bounds.contentWidth)<=1 &&
    Math.abs(bounds.height-bounds.contentHeight)<=1,mode+' workspace must fill the native area '+JSON.stringify(bounds));
  console.log(mode+' hidden, content matches '+bounds.width+' x '+bounds.height);
}

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-path-links-'));
  const port = await portNumber();
  const pipe = '\\\\.\\pipe\\wincmux-path-links-' + randomUUID();
  const executable = process.env.WINCMUX_VIEWER_TEST_EXE
    || path.join(__dirname, '../src-tauri/target/release/wincmux-tauri.exe');
  const container = docker(['run', '--rm', '-d', '--name', 'wincmux-test-workspace-ui-' + randomUUID().slice(0,8),
    '--label', 'wincmux.purpose=workspace-ui-test', '-p', '127.0.0.1::22', '--entrypoint', 'sleep',
    process.env.WINCMUX_PATH_TEST_IMAGE || 'wincmux-team-ssh-fixture:168', '900']);
  let child, main, page;
  try {
    docker(['exec', '-i', container, 'sh', '-s', '--', project, directory, file, quoted], setup);
    docker(['exec', '-i', container, 'sh', '-c', 'cat > /usr/local/bin/claude && chmod 755 /usr/local/bin/claude'], claudeFixture);
    if(process.argv.includes('--data-viewer')){
      const folder=path.join(temp,'samples');
      require('./data-viewer-ui.cjs').create(folder);
      docker(['cp',folder,container+':'+project+'/samples']);
    }
    const identity = path.join(temp, 'id_ed25519');
    docker(['cp', container + ':/tmp/path-fixture-key', identity]);
    const sshPort = docker(['port', container, '22/tcp']).split(':').at(-1);
    const fingerprints = docker(['exec', container, 'sh', '-c', 'for key in /etc/ssh/ssh_host_*.pub; do ssh-keygen -lf "$key"; done'])
      .split('\n').map(line => line.split(' ')[1]);
    child = spawn(executable, ['--benchmark-hidden'], {
      windowsHide: true, stdio: 'ignore', env: {
        ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp, 'data'),
        WINCMUX_TAURI_PIPE: pipe,
        WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port
      }
    });
    main = await connect(port, child);
    await until(() => main.eval('Boolean(window.wincmuxTerminalLinks)').catch(() => false), 'main page');
    const crossTransport = process.argv.includes('--skill-import') &&
      !process.argv.some(arg => ['--mcp-only','--toolbar-only','--external-only'].includes(arg));
    let shared;
    if (crossTransport) {
      const local = path.join(temp, 'shared-origin');
      fs.mkdirSync(local);
      const invoke = params => main.eval(`window.__TAURI__.core.invoke("workspace_skill_action",${JSON.stringify({path:local,params})})`);
      const source = 'npm:@arcjet/skills';
      const preview = await invoke({operation:'preview',source});
      const guard = preview.items.find(item => item.name === 'guard');
      const params = {operation:'apply', source, provider:'codex', revision:preview.release.revision, name:guard.name, folder:guard.folder};
      const scoped = await invoke({...params, provider:'claude', share:false});
      assert.equal(scoped.sharing,undefined);
      assert.equal(fs.existsSync(path.join(temp,'data','skill-library','guard.json')),false);
      const installed = await invoke(params);
      assert.equal(installed.sharing.shared,true);
      shared = fs.readFileSync(path.join(local,'.agents/skills/guard/SKILL.md'),'utf8').trim();
    }
    for (const mode of (process.argv.includes('--ssh-first') ? ['ssh','docker'] : ['docker','ssh'])) {
      await main.eval('window.__TAURI__.core.invoke(' + JSON.stringify('open_' + mode + '_workspace') + ')');
      page = await connect(port, child, target => target.url.includes('ssh-workspace.html') && target.url.includes('mode=docker') === (mode === 'docker'));
      await until(() => page.eval('document.readyState === "complete" && Boolean(window.wincmuxTerminalLinks)').catch(() => false), mode + ' page');
      await verifyHiddenWindow(page, mode);
      if (process.argv.includes('--window-layout')) {
        await main.eval('window.__TAURI__.core.invoke(' + JSON.stringify('open_' + mode + '_workspace') + ')');
        await verifyHiddenWindow(page, mode);
        try {
          await page.request('Emulation.setDeviceMetricsOverride',{width:480,height:720,deviceScaleFactor:1,mobile:false});
          await until(() => page.eval('innerWidth===480 && innerHeight===720'),mode+' narrow layout');
          assert.equal(await page.eval('window.__TAURI__.window.getCurrentWindow().isVisible()'),false);
        } finally {
          await page.request('Emulation.clearDeviceMetricsOverride');
        }
        await verifyHiddenWindow(page,mode);
        if (mode === 'ssh') {
          await until(()=>page.eval('!document.querySelector("#testConnect").disabled && !!document.querySelector("#aliasHint")?.textContent'),"SSH form ready");
          await page.eval(`(()=>{
            const el=id=>document.getElementById(id);
            el("newSshMode").click();
            el("host").value="127.0.0.1";
            el("user").value="fixture";
            el("port").value="0";
            el("testConnect").focus();
            el("connectionForm").dispatchEvent(new SubmitEvent("submit",{submitter:el("testConnect"),cancelable:true}));
            el("host").focus();
          })()`);
          await until(()=>page.eval('document.querySelector("#connectFeedback").dataset.tone==="error"'),"invalid port feedback");
          await page.eval('new Promise(resolve=>requestAnimationFrame(()=>resolve(true)))');
          assert.ok(await page.eval('document.activeElement.id==="host" && document.querySelector("#emptyProfiles").getAttribute("role")==="status"'),"retry preserves host editing");
        }
        if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
          fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
          const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
          fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'workspace-layout-'+mode+'.png'),Buffer.from(shot.data,'base64'));
        }
        page.close();
        page=null;
        continue;
      }
      if (process.argv.includes('--group-navigation')) {
        try {
          await page.request('Emulation.setDeviceMetricsOverride',{width:480,height:720,deviceScaleFactor:1,mobile:false});
          if (mode === 'docker') {
            await until(() => page.eval('document.querySelector("#workspaceSidebar").hidden && !!document.querySelector("#workspaceStart").offsetWidth && !document.querySelector("#disconnect").disabled'), 'collapsed Docker workspace still offers a starting action',60000);
            await page.eval('document.querySelector("#workspaceStart").click()');
            await until(async () => {
              const result = await page.eval(`({
                open:document.querySelector("#dockerDialog").open,
                ready:document.querySelector("#workspaceProgress").hidden,
                hasRows:!!document.querySelector("#dockerList button"),
                message:document.querySelector("#dockerList").textContent.slice(0,180)
              })`);
              if (result.ready && !result.hasRows) throw Error("Container picker did not load: "+result.message);
              return result.open && result.ready && result.hasRows;
            }, 'Docker starting action lists containers',60000);
            await page.eval(`[...document.querySelectorAll("#dockerList button")].find(button => button.textContent.includes(${JSON.stringify(docker(['inspect','--format','{{.Name}}',container]).slice(1))})).click()`);
            await until(() => page.eval('document.querySelector("#directoryDialog").open && !document.querySelector("#browsePick").disabled'), 'container selection opens its folder list');
            await page.eval('document.querySelector("#browseCancel").click()');
          } else {
            await page.eval('document.querySelector("#windowsSshMode").click()');
            assert.equal(await page.eval(`(() => {
              const bounds = id => document.getElementById(id).getBoundingClientRect();
              return bounds("alias").right <= bounds("editSshConfig").left &&
                bounds("editSshConfig").right <= bounds("refreshAliases").left &&
                ["editSshConfig","refreshAliases"].every(id => {
                  const button=document.getElementById(id);
                  return button.title && button.getAttribute("aria-label") && button.querySelector("svg");
                }) && document.documentElement.scrollWidth <= innerWidth;
            })()`),true,'SSH alias tools fit at 480 px');
          }
          if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
            fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
            const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
            fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`workspace-start-${mode}-480.png`),Buffer.from(shot.data,'base64'));
          }
        } finally {
          await page.request('Emulation.clearDeviceMetricsOverride');
        }
        await verifyHiddenWindow(page, mode);
      }
      await openProject(page, mode, container, { host: '127.0.0.1', user: 'root', port: sshPort, identity }, fingerprints);
      assert.equal(await page.eval('document.querySelector(".workspace-start").getClientRects().length'),0);
      if (process.argv.includes('--data-viewer')) {
        await require('./data-viewer-ui.cjs').verify(page,mode,name=>clickOutput(page,project+'/samples/'+name));
      } else if (process.argv.includes('--long-input')) {
        await verifyMultilineComposer(page, mode);
      } else if (process.argv.includes('--open-conversations')) {
        const sessionId = randomUUID();
        const folder = '/root/.claude/projects/' + project.replaceAll('/', '-');
        docker(['exec', container, 'mkdir', '-p', folder]);
        docker(['exec', '-i', container, 'sh', '-c', 'cat > "$1"', 'sh', folder + '/' + sessionId + '.jsonl'],
          JSON.stringify({ sessionId, type: 'user', cwd: project, message: { content: 'Conversation fixture' } }) + '\n');
        await page.eval('document.getElementById("remoteConversationBtn").click()');
        const row = `document.querySelector('#remoteConversationDialog [data-id="${sessionId}"]')`;
        await until(() => page.eval(`Boolean(${row})`), mode + ' saved conversation listed');
        const filter = 'document.querySelector("#remoteConversationDialog .conversation-open-filter input")';
        await page.eval(filter + '.click()');
        assert.equal(await page.eval(row + ' === null'), true, 'ordinary shell has no active conversation');
        await page.eval(filter + '.click()');
        assert.equal(await page.eval(row + '.querySelector(".conversation-resume").disabled'), false);
        const resumeButton = row + '.querySelector(".conversation-resume")';
        const dialog = 'document.getElementById("remoteConversationDialog")';
        const openList = 'document.getElementById("remoteConversationBtn").click()';
        await page.eval(resumeButton + '.click()');
        await until(() => page.eval('document.getElementById("remoteHookDialog").open'),mode+' resume prompt');
        await page.eval('document.getElementById("remoteHookWithout").click()');
        await until(() => page.eval(`(() => {
          const term=pathTestTerminal, buffer=term.buffer.active;
          return !${dialog}.open && Array.from({length:term.rows},(_, i)=>buffer.getLine(buffer.baseY+i)?.translateToString(true))
            .some(line=>line?.includes("RESUMED " + ${JSON.stringify(sessionId)}));
        })()`),mode+' exact resumed conversation without hooks',30000);
        const count = 'document.querySelectorAll(".pane").length';
        const before = await page.eval(count);
        const state = expected => until(() => page.eval(
          `Boolean(${row}?.querySelector(".conversation-open-status") && ${resumeButton}.dataset.openState === "${expected}")`),
          mode+' conversation state '+expected,15000).catch(async error=>{
            const state=await page.eval(`({row:${row}?.innerText, panes:[...document.querySelectorAll(".pane")].map(p=>[p.dataset.agent,p.className]), filter:${filter}?.checked})`);
            throw Error(error.message+" "+JSON.stringify(state));
          });
        await page.eval(openList);
        await state("current");
        assert.equal(await page.eval(resumeButton+'.disabled'),true);
        await page.eval(filter+'.click()');
        await state("current");
        await page.eval(dialog+'.close()');
        docker(['exec',container,'touch',project+'/.test-conversation-id']);
        await page.eval('document.getElementById("newClaude").click()');
        await until(()=>page.eval('document.getElementById("remoteHookDialog").open'),mode+' fresh agent hook dialog');
        await page.eval('document.getElementById("remoteHookWithout").click()');
        let fresh;
        await until(async()=>{
          await new Promise(resolve=>setTimeout(resolve,200));
          fresh=docker(['exec',container,'cat',project+'/.test-conversation-id']);
          return /^[0-9a-f-]{36}$/.test(fresh);
        },mode+' fresh conversation assigned ID',15000);
        assert.notEqual(fresh,sessionId);
        await page.eval(openList);
        await until(()=>page.eval(`!!document.querySelector('#remoteConversationDialog [data-id="${fresh}"] [data-open-state="current"]')`),mode+' fresh conversation matched');
        await page.eval('document.querySelector("#remoteConversationDialog [data-conversation=compact]:not(:checked)")?.click()');
        await state("other");
        assert.equal(await page.eval(row+'.querySelector(".conversation-open-state").getClientRects().length>0'),true);
        if(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR){
          const clip=await page.eval(`(()=>{const {x,y,width,height}=${row}.getBoundingClientRect();return {x,y,width,height,scale:1}})()`);
          const shot=await page.request("Page.captureScreenshot",{format:"png",clip});
          fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,mode+"-open-conversation.png"),Buffer.from(shot.data,"base64"));
        }
        await page.eval(resumeButton+'.click()');
        await until(()=>page.eval('!'+dialog+'.open'),mode+' jump to open conversation');
        await page.eval(openList);
        await state("current");
        assert.equal(await page.eval(count),before+1,mode+' jump must not spawn another pane');
        await page.eval(dialog+'.close()');
        console.log(mode + ' fresh and resumed IDs, current/other badges, open-only filter and jump without duplication passed');
      } else if (process.argv.includes('--images')) {
        await require('./remote-images-ui.cjs')(page, mode, project, args => docker(['exec',container,...args]),container,pipe,port,child);
      } else if (process.argv.includes('--task-review')) {
        const current = await page.eval('window.__TAURI__.core.invoke("ssh_workspace",'+JSON.stringify({
          action:'set-target',params:{path:project,container:mode==='docker'?container:null}
        })+')');
        await require('./task-review-ui.cjs')(main,page,mode,current.notification_workspace,project+'/other');
      } else if (process.argv.includes('--panel-parity')) {
        await require('./panel-parity-ui.cjs')(page, mode);
      } else if (process.argv.includes('--pane-menu')) {
        await require('./pane-menu-ui.cjs')(page, mode);
      } else if (process.argv.includes('--group-navigation') || process.argv.includes('--library-batch')) {
        await until(() => page.eval('document.querySelector("#workspaceProgress").hidden'), 'workspace ready to browse');
        const startBrowse = () => page.eval(`(() => {
          document.querySelector("#browse").click();
          return document.querySelector("#directoryDialog").open &&
            !document.querySelector("#browseProgress").hidden && document.querySelector("#browsePick").disabled &&
            !document.querySelector("#workspaceProgress").hidden;
        })()`);
        assert.equal(await startBrowse(),true);
        await until(() => page.eval('document.querySelector("#browseProgress").hidden && !document.querySelector("#browsePick").disabled'), 'loaded folder can be selected');
        assert.equal(await page.eval(`(() => {
          document.querySelector("#directoryList button").click();
          const pending = !document.querySelector("#browseProgress").hidden && document.querySelector("#browsePick").disabled;
          document.querySelector("#browseCancel").click();
          return pending;
        })()`),true);
        await until(() => page.eval('document.querySelector("#workspaceProgress").hidden'), 'cancelled folder request settled');
        assert.equal(await page.eval('document.querySelector("#directoryDialog").open'),false);
        const center = params => main.eval(`window.__TAURI__.core.invoke("workspace_skill_center",${JSON.stringify({params})})`);
        const {items} = await center({operation:'targets'});
        const target = items.find(item => item.backend === mode && item.path === project);
        assert.ok(target, 'connected workspace is available to the group manager');
        const { verifyGroupNavigation, verifyBatchPicker } = require('./workspace-skill-import-ui.cjs');
        const io = {
          read: file => docker(['exec',container,'cat',project+'/'+file]),
          write: (file, content) => docker(['exec','-i',container,'sh','-c','cat > "$1"','sh',project+'/'+file],content),
          exists: file => {
            try { docker(['exec',container,'test','-f',project+'/'+file]); return true; }
            catch { return false; }
          },
          mkdir: file => docker(['exec',container,'mkdir','-p',project+'/'+file]),
          removeEmpty: file => docker(['exec',container,'rmdir',project+'/'+file]),
          libraryFile: name => path.join(temp,'data','skill-library',name+'.json'),
        };
        io.seedBatch = names => docker(['exec',container,'sh','-eu','-c',`
          cd "$1"
          shift
          for name do
            dir=".claude/skills/$name"
            mkdir -p "$dir"
            printf '# %s' "$name" > "$dir/SKILL.md"
          done
        `,'sh',project,...names]);
        if (process.argv.includes('--library-batch')) {
          await page.eval('document.getElementById("workspaceSkillsBtn").click()');
          await until(()=>page.eval('!!document.querySelector("#workspaceSkillsDialog[open]:not([aria-busy])")'),'library ready',60000);
        } else await verifyGroupNavigation(page,center,mode,io,target.name);
        await verifyBatchPicker(page,io,target.id,mode);
      } else if (process.argv.includes('--skill-import')) {
        const root = project + '/skill-import-' + mode;
        docker(['exec',container,'mkdir','-p',root]);
        await page.eval(`document.querySelector("#directory").value=${JSON.stringify(root)};document.querySelector("#targetForm").requestSubmit()`);
        await until(() => page.eval(`(tab => tab?.title.includes(${JSON.stringify(root)}) && tab.querySelector(".environment-label")?.textContent === ${JSON.stringify(root.split('/').filter(Boolean).at(-1) || root)})(document.querySelector("#environmentTabs [aria-pressed=true]"))`),'separate skill fixture workspace');
        const sidebar = await page.eval(`(() => {
          const panel = document.querySelector("#workspaceSidebar");
          const heading = document.querySelector("#remoteFoldersTitle").getBoundingClientRect();
          const browse = document.querySelector("#browse").getBoundingClientRect();
          const rows = [...panel.querySelectorAll(".environment-tab > button:first-child")];
          return {
            visible:!panel.hidden,
            compact:heading.right <= browse.left && browse.width >= 32 && Math.abs(browse.top + browse.height/2 - heading.top - heading.height/2) <= 2,
            overflow:panel.scrollWidth - panel.clientWidth,
            folders:rows.map(row => row.querySelector(".environment-label").textContent),
            icons:rows.every(row => Boolean(row.querySelector("svg"))),
            current:rows.find(row => row.getAttribute("aria-pressed") === "true")?.querySelector(".environment-label").textContent
          };
        })()`);
        assert.deepEqual(sidebar, {
          visible:true, compact:true, overflow:0,
          folders:[...(mode === 'ssh' ? ['root'] : []), path.posix.basename(project), path.posix.basename(root)],
          icons:true, current:path.posix.basename(root)
        });
        await page.request('Emulation.setDeviceMetricsOverride',{width:600,height:740,deviceScaleFactor:1,mobile:false});
        try {
          await until(() => page.eval('document.querySelector("#workspaceSidebar").hidden'), 'narrow window collapses the sidebar');
          await page.eval('document.querySelector("#workspaceSidebarToggle").click()');
          assert.equal(await page.eval(`(() => {
            const panel = document.querySelector("#workspaceSidebar");
            const launch = document.querySelector(".target-tools").getBoundingClientRect();
            return !panel.hidden && panel.scrollWidth === panel.clientWidth &&
              launch.right <= panel.getBoundingClientRect().right;
          })()`), true, 'narrow sidebar keeps the folder controls inside its bounds');
        } finally {
          await page.request('Emulation.clearDeviceMetricsOverride', {});
        }
        await until(() => page.eval('!document.querySelector("#workspaceSidebar").hidden'), 'regular sidebar returns');
        if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
          const clip = await page.eval(`(() => {
            const rect = document.querySelector("#workspaceSidebar").getBoundingClientRect();
            return {x:rect.x,y:rect.y,width:rect.width,height:Math.min(rect.height,innerHeight-rect.y),scale:1};
          })()`);
          const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true,clip});
          fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
          fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`${mode}-workspace-sidebar.png`),Buffer.from(shot.data,'base64'));
        }
        const read = file => docker(['exec',container,'cat',root+'/'+file]);
        const write = (file, content) => docker(['exec','-i',container,'sh','-c','cat > "$1"','sh',root+'/'+file],content);
        const exists = file => { try { docker(['exec',container,'test','-f',root+'/'+file]); return true; } catch { return false; } };
        const mkdir = file => docker(['exec',container,'mkdir','-p',root+'/'+file]);
        const libraryFile = name => path.join(temp,'data','skill-library',name+'.json');
        const seedSkills = () => docker(['exec',container,'sh','-eu','-c',`
          for i in $(seq 1 24); do
            dir="$1/.agents/skills/pagination-fixture-$(printf '%02d' "$i")"
            mkdir -p "$dir"
            printf '# fixture skill\n' > "$dir/SKILL.md"
          done
        `,'sh',root]);
        const io = {read,write,exists,mkdir,libraryFile,seedSkills};
        const { verifySkillImport, verifySkillMcp } = require('./workspace-skill-import-ui.cjs');
        if (!process.argv.includes('--mcp-only')) {
          await verifySkillImport(page,mode,io,!process.argv.includes('--external-only'));
        }
        if (crossTransport) {
          await page.eval(`document.querySelector('[data-skill-view="library"]').click()`);
          await page.eval(`(() => {
            const search = document.querySelector("#workspaceSkillsLibrary [data-skill-search]");
            search.value = "guard";
            search.dispatchEvent(new Event("input", {bubbles:true}));
            const row = [...document.querySelectorAll("[data-library] article")].find(row => row.querySelector(".workspace-skill-document-link")?.textContent === "guard");
            row.querySelector("[data-library-install]").click();
            document.querySelector("[data-picker-save]").click();
          })()`);
          await until(() => exists('.claude/skills/guard/SKILL.md'), mode + ' applies the library skill imported from Windows');
          assert.equal(read('.claude/skills/guard/SKILL.md'), shared);
          const center = params => main.eval(`window.__TAURI__.core.invoke("workspace_skill_center",${JSON.stringify({params})})`);
          const {items} = await center({operation:'targets'});
          const target = items.find(item => item.backend === mode && item.path === root);
          assert.ok(target, 'central manager lists the connected ' + mode + ' workspace');
          const name = 'central-from-' + mode;
          await mkdir('.agents/skills/' + name);
          await write('.agents/skills/' + name + '/SKILL.md','# From ' + mode);
          const receipt = await center({operation:'share-installed',workspace_id:target.id,agent:'.agents',name});
          assert.equal(receipt.shared,true);
          const saved = JSON.parse(fs.readFileSync(libraryFile(name),'utf8'));
          assert.equal(Buffer.from(saved.files['SKILL.md'],'base64').toString(), '# From ' + mode);
          const group = await center({operation:'group-save', name:`Connected ${mode}`, skills:[name]});
          const inventory = await center({operation:'group-list'});
          const selected = inventory.items.find(item => item.id === group.id);
          const deployed = await center({operation:'group-apply', group_id:group.id, group_revision:selected.revision, workspace_id:target.id, provider:'claude'});
          assert.equal(deployed.ok,true);
          assert.equal(read('.claude/skills/' + name + '/SKILL.md'),'# From ' + mode);
          const inventoryAfterApply = await center({operation:'group-inventory'});
          const placement = inventoryAfterApply.placements[group.id]?.find(item => item.id === target.id);
          assert.equal(placement?.complete,true);
          assert.equal(placement.claude,1);
        }
        if (process.argv.includes('--skill-mcp')) {
          const saved = await page.eval(`window.__TAURI__.core.invoke("ssh_workspace", ${JSON.stringify({
            action:'set-target',params:{path:root,container:mode === 'docker' ? container : null}
          })})`);
          await verifySkillMcp(path.join(path.dirname(executable),'mcp','server.cjs'),pipe,saved.notification_workspace,io);
        }
        for (const [provider, command] of [['codex','$workspace-qa-' + mode], ['claude','/workspace-qa-' + mode]]) {
          if (process.argv.includes('--external-only') || process.argv.includes('--toolbar-only') || process.argv.includes('--mcp-only')) continue;
          const result = await page.eval(`window.__TAURI__.core.invoke("ssh_workspace", ${JSON.stringify({action:'agent-skills',params:{provider}})})`);
          assert.ok(result.items.some(item => item.command === command), provider + ' sees the registered library skill through its existing command list');
        }
        assert.equal(docker(['exec',container,'sh','-c','test ! -d "$1/.agents/skills" && printf clean','sh',project]), 'clean');
      } else if (process.argv.includes('--notification-restore')) {
        const live=await until(()=>page.eval('window.wincmuxActivity.noticeRows().find(r=>r.noticeWorkspace?.startsWith("remote:'+mode+':"))'),mode+" live session");
        const push=async(title,kind)=>(await main.eval('rpc("notify.push",'+JSON.stringify({
          workspace_id:live.noticeWorkspace, session_id:live.id,kind,title,body:"fixture",dedup_key:randomUUID()
        })+')')).notification;
        const read=notice=>main.eval('rpc("notify.get",{notification_id:'+JSON.stringify(notice.id)+'}).then(r=>Boolean(r.notification.read_at))');
        const fresh=await push("Test approval","assistant_prompt");
        await until(()=>main.eval('!document.querySelector(".nt-bar .nt-waiting").hidden'),mode+" waiting in main");
        await main.eval('document.querySelector(".nt-bar .nt-waiting").click()');
        await until(()=>read(fresh),mode+" routed from main",25000);
        const failure=await push("Test failure","agent_error");
        await until(()=>page.eval('!document.querySelector(".nt-bar .nt-error").hidden'),mode+" error available");
        await page.eval('document.querySelector(".nt-bar .nt-error").click()');
        await until(()=>read(failure),mode+" local error jump");
        console.log(mode+" live alert from main and remote error jump passed");
        await verifyRemoteNotification(main, page, mode, container);
      } else {
        await verifyPaths(page, mode);
        await verifyMultilineComposer(page, mode);
      }
      await page.request('Emulation.clearDeviceMetricsOverride');
      await verifyHiddenWindow(page, mode);
      page.close();
      page = null;
    }
  } finally {
    if (page) await page.request('Emulation.clearDeviceMetricsOverride').catch(()=>{});
    page?.close();
    await main?.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(() => {});
    main?.close();
    child?.kill();
    docker(['stop', '-t', '1', container]);
    fs.rmSync(path.join(temp, 'id_ed25519'), { force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
