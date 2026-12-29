const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');

test('resizing xterm keeps the entire Markdown URL clickable on every visible segment', async () => {
  const { Terminal } = require('@xterm/xterm');
  const context = { URL, window: { WebLinksAddon: { WebLinksAddon: class { activate() {} dispose() {} } } } };
  vm.runInNewContext(readFileSync(resolve(__dirname, '../renderer/terminal-links.js'), 'utf8'), context);
  const api = context.window.wincmuxTerminalLinks;
  const url = 'https://example.com/pyannote/speaker-diarization-community-1/tree/' + 'abc123'.repeat(7);
  for (const value of [url, url.slice(0, 22) + '\r\n  ' + url.slice(22, 64) + '\r\n  ' + url.slice(64)]) {
    const term = new Terminal({ cols: 56, rows: 30, allowProposedApi: true });
    try {
      const providers = [];
      term.registerLinkProvider = provider => { providers.push(provider); };
      let opened;
      api.open = async target => { opened = target; };
      const file = 'runs/reports/' + 'long-folder/'.repeat(7) + 'summary.html';
      let selected;
      api.create(assert.fail, path => { selected = path; }, 'posix', { root: () => '/repo' }).attach(term);
      await new Promise(resolve => term.write('9:| [한글 Community-1](' + value + ') | 2025-04-15 /\r\n' + file + '\r\n', resolve));
      for (const cols of [56, 93, 34, 65]) {
        term.resize(cols, 30);
        let joined = '', fileRows = 0;
        for (let y = 0; y < term.buffer.active.cursorY; y++) {
          providers[1].provideLinks(y + 1, links => {
            for (const link of links.filter(item => item.text === file)) {
              selected = null;
              link.activate({ ctrlKey: true });
              assert.equal(selected, '/repo/' + file);
              fileRows++;
            }
          });
          providers[0].provideLinks(y + 1, links => {
            for (const link of links) {
              assert.equal(link.text, url);
              opened = null;
              link.activate({});
              assert.equal(opened, url);
              joined += term.buffer.active.getLine(y).translateToString(true, link.range.start.x - 1, link.range.end.x);
            }
          });
        }
        assert.equal(joined, url, 'visible segments at width ' + cols);
        assert.equal(fileRows, Math.ceil(file.length / cols));
      }
    } finally { term.dispose(); }
  }
});

test('plain URLs and OSC 8 links use the same native opener', async () => {
  const opened = [];
  const errors = [];
  let plainTextActivate;
  class WebLinksAddon {
    constructor(activate) { plainTextActivate = activate; }
  }
  const context = {
    URL,
    window: {
      WebLinksAddon: { WebLinksAddon },
      __TAURI__: { core: { invoke: async (command, args) => opened.push([command, args.url]) } }
    }
  };
  vm.runInNewContext(readFileSync(resolve(__dirname, '../renderer/terminal-links.js'), 'utf8'), context);
  const links = context.window.wincmuxTerminalLinks.create(error => errors.push(String(error)));
  let addon;
  links.attach({ loadAddon(value) { addon = value; } });
  assert.ok(addon instanceof WebLinksAddon);

  plainTextActivate({}, 'http://localhost:9012/path');
  links.handler.activate({}, 'https://example.com/docs');
  await new Promise(setImmediate);
  assert.deepEqual(opened, [
    ['open_terminal_url', 'http://localhost:9012/path'],
    ['open_terminal_url', 'https://example.com/docs']
  ]);
  assert.deepEqual(errors, []);

  links.handler.activate({}, 'file:///C:/secret');
  plainTextActivate({}, 'javascript:alert(1)');
  await new Promise(setImmediate);
  assert.equal(opened.length, 2);
  assert.equal(errors.length, 2);
});

test('terminal output distinguishes file paths from web URLs and requires Ctrl to reveal files', async () => {
  const events = [];
  const errors = [];
  const rows = [
    '웹 https://example.com/?file=/project/web.html (/project/re',
    'port.html) "/project/한 글.md" `/project/docs`',
    'example.com/report.html docs/report.html file:///project/file.md',
    'https://host/path ftp://host/path //host/dir /other-project/missing.md'
  ];
  let provider;
  const buffer = {
    getLine(index) {
      const text = rows[index];
      if (!text) return;
      const cells = [...text].flatMap(char => /[가-힣]/u.test(char)
        ? [{ char, width: 2 }, { char: '', width: 0 }]
        : [{ char, width: 1 }]);
      return {
        isWrapped: index === 1 || index === 9 || index === 17, length: Math.max(80, cells.length),
        translateToString: () => text,
        getCell: column => ({ getChars: () => cells[column]?.char ?? '', getWidth: () => cells[column]?.width ?? 1 })
      };
    }
  };
  const context = { URL, window: { WebLinksAddon: { WebLinksAddon: class {} } } };
  vm.runInNewContext(readFileSync(resolve(__dirname, '../renderer/terminal-links.js'), 'utf8'), context);
  const links = context.window.wincmuxTerminalLinks.create(error => errors.push(String(error)), async path => events.push(path));
  links.attach({ buffer: { active: buffer }, loadAddon(addon) { addon.activate?.(this); }, registerLinkProvider(value) { provider = value; } });
  const at = row => { let items; provider.provideLinks(row, found => { items = found; }); return Array.from(items); };
  const names = row => at(row).map(link => link.text);
  assert.deepEqual(names(1), ['/project/report.html']);
  assert.deepEqual(names(2), ['/project/report.html', '/project/한 글.md', '/project/docs']);
  assert.deepEqual(names(3), ['docs/report.html', 'file:///project/file.md']);
  assert.deepEqual(names(4), ['/other-project/missing.md']);
  assert.deepEqual(JSON.parse(JSON.stringify(at(1)[0].range)), {
    start: { x: 49, y: 1 }, end: { x: 9, y: 2 }
  });
  const link = at(2)[1];
  link.activate({ ctrlKey: false });
  assert.deepEqual(events, []);
  link.activate({ ctrlKey: true });
  await new Promise(setImmediate);
  assert.deepEqual(events, ['/project/한 글.md']);
  assert.deepEqual(errors, []);

  rows.push(
    String.raw`C:\work\index.html "D:\project name\한 글.md" (E:/docs/readme.txt)`,
    String.raw`https://host/?file=C:/web.html \\server\share\readme.md C:relative.md file:///C:/other.md`
  );
  context.window.wincmuxTerminalLinks.create(error => errors.push(String(error)), async path => events.push(path), 'windows')
    .attach({ buffer: { active: buffer }, loadAddon(addon) { addon.activate?.(this); }, registerLinkProvider(value) { provider = value; } });
  assert.deepEqual(names(5), [String.raw`C:\work\index.html`, String.raw`D:\project name\한 글.md`, 'E:/docs/readme.txt']);
  assert.deepEqual(names(6), [String.raw`\\server\share\readme.md`, 'file:///C:/other.md']);
  await at(5)[1].activate({ ctrlKey: true });
  assert.equal(events.at(-1), String.raw`D:\project name\한 글.md`);

  const base = 'C:\\workspace\\frontend\\src\\components\\';
  const head = base + 'x'.repeat(78 - 2 - base.length - 'Gener'.length) + 'Gener';
  const whole = head + 'alChat.jsx';
  rows.push('- ' + head, '  alChat.jsx', '- ' + head, '  alChat.jsx',
    '- ' + base + 'complete.jsx', '  description.md', '- ' + head, '- ' + base + 'other.jsx');
  assert.deepEqual(names(7), [whole]);
  assert.deepEqual(names(8), [whole]);
  assert.deepEqual(names(9), [whole]);
  assert.deepEqual(names(10), [whole]);
  assert.deepEqual(names(11), [base + 'complete.jsx']);
  assert.deepEqual(names(12), []);
  assert.deepEqual(names(13), [head]);
  assert.deepEqual(names(14), [base + 'other.jsx']);
  await at(8)[0].activate({ ctrlKey: true });
  assert.equal(events.at(-1), whole);

  const quoted = '- "' + head.slice(0, -1);
  rows.push(quoted, '  al Chat.jsx"', quoted, '  al Chat.jsx"');
  assert.deepEqual(names(16), [head.slice(0, -1) + 'al Chat.jsx']);
  assert.deepEqual(names(18), [head.slice(0, -1) + '  al Chat.jsx']);

  const posixHead = '/project/' + 'x'.repeat(64) + 'rep';
  rows.push('- ' + posixHead, '  ort.md');
  links.attach({ buffer: { active: buffer }, loadAddon(addon) { addon.activate?.(this); }, registerLinkProvider(value) { provider = value; } });
  assert.deepEqual(names(20), [posixHead + 'ort.md']);

  const lead = '- project root: ' + ' '.repeat(45);
  rows.push(lead + 'frontend/src/comp', '  onents/SafeMarkdown.jsx',
    '- file: ./SafeMarkdown.jsx', '  ../components/SafeMarkdown.jsx');
  context.window.wincmuxTerminalLinks.create(error => errors.push(String(error)), async path => events.push(path), 'windows')
    .attach({ buffer: { active: buffer }, loadAddon(addon) { addon.activate?.(this); }, registerLinkProvider(value) { provider = value; } });
  assert.deepEqual(names(22), ['frontend/src/components/SafeMarkdown.jsx']);
  assert.deepEqual(names(23), ['./SafeMarkdown.jsx']);
  assert.deepEqual(names(24), ['../components/SafeMarkdown.jsx']);

  const tableLeft = 'frontend/src/components/SafeMarkdown.jsx';
  const tableHead = 'C:\\workspace\\chat-ai\\fronten';
  const tableRest = 'd\\src\\components\\SafeMarkdown.jsx';
  const tablePath = tableHead + tableRest;
  const cellWidth = tableRest.length + 1;
  const prefix = 'C:\\workspace\\' + 'x'.repeat(cellWidth - tableHead.length) + '\\chat-ai\\fronten';
  const fullPath = prefix + tableRest;
  const padding = (text, width) => ' '.repeat(Math.max(0, width - text.replace(/[가-힣]/gu, '00').length));
  const makeRow = (a, b, border = '│') => border + ' ' + a + padding(a, tableLeft.length + 2) + border + ' ' + b.padEnd(prefix.length + 1) + border;
  const divider = '├' + '─'.repeat(tableLeft.length + 3) + '┼' + '─'.repeat(prefix.length + 2) + '┤';
  rows.push(makeRow(tableLeft, prefix), makeRow('(신규)', tableRest), divider,
    makeRow('frontend/next.jsx', tablePath, '|'));
  assert.deepEqual(names(25), [tableLeft, fullPath]);
  assert.deepEqual(names(26), [fullPath]);
  assert.deepEqual(names(27), []);
  assert.deepEqual(names(28), ['frontend/next.jsx', tablePath]);
  const tableLink = at(26)[0];
  assert.equal(tableLink.range.start.y, 26);
  assert.equal(tableLink.range.end.y, 26);
  await tableLink.activate({ ctrlKey: true });
  assert.equal(events.at(-1), fullPath);

  const firstFile = 'frontend/firstTable.js';
  const nextFile = 'frontend/nextTable.jsx';
  rows.push('| ' + firstFile + ' |', '| ' + nextFile + ' |');
  assert.deepEqual(names(29), [firstFile]);
  assert.deepEqual(names(30), [nextFile]);

  const mixedHead = makeRow(tableLeft, prefix).replace(/^│|│$/g, '┃');
  const mixedTail = makeRow('(신규)', tableRest).replace(/^│|│$/g, '┃');
  rows.push(mixedHead, mixedTail, divider, mixedHead.slice(0, -1), mixedTail.slice(0, -1), divider);
  assert.deepEqual(names(31), [tableLeft, fullPath]);
  assert.deepEqual(names(32), [fullPath]);
  assert.deepEqual(names(34), [tableLeft, fullPath]);
  assert.deepEqual(names(35), [fullPath]);

  const cases = [
    [String.raw`C:\workspace\My Project\report.md`, String.raw`C:\workspace\My Project\report.md`],
    [String.raw`C:\workspace\report final.md:12:3`, String.raw`C:\workspace\report final.md`, 12],
    [String.raw`C:\workspace\[draft]\report.md(7,4): error`, String.raw`C:\workspace\[draft]\report.md`, 7],
    [String.raw`File "C:\workspace\My Project\report.py", line 21`, String.raw`C:\workspace\My Project\report.py`, 21],
    ['main.py:9', 'main.py', 9],
    ['[report](file:///C:/workspace/My%20Project/report.md#L4),', 'C:/workspace/My Project/report.md', 4]
  ];
  const firstCase = rows.length;
  rows.push(...cases.map(([text]) => text));
  const resolved = [];
  const windowsLinks = context.window.wincmuxTerminalLinks.create(error => errors.push(String(error)), async (path, line) => resolved.push([path, line]), 'windows');
  windowsLinks.attach({ buffer: { active: buffer }, loadAddon(addon) { addon.activate?.(this); }, registerLinkProvider(value) { provider = value; } });
  for (const [index, [, expectedPath, expectedLine]] of cases.entries()) {
    const links = at(firstCase + index + 1);
    assert.equal(links.length, 1);
    await links[0].activate({ ctrlKey: true });
    assert.deepEqual(resolved.at(-1), [expectedPath, expectedLine]);
  }
  windowsLinks.handler.activate({ ctrlKey: true }, 'file:///C:/workspace/report.md#L3');
  await new Promise(setImmediate);
  assert.deepEqual(resolved.at(-1), ['C:/workspace/report.md', 3]);
  assert.deepEqual(errors, []);
  rows.push(String.raw`C:\workspace\report.md, frontend/next.jsx`);
  assert.deepEqual(names(rows.length), [String.raw`C:\workspace\report.md`, 'frontend/next.jsx']);
});

// Minimal xterm model: explicit newlines start logical lines, full rows wrap (wide cells never straddle the edge).
function terminalOf(width, input, platform = 'posix', workspace) {
  const wide = char => /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/u.test(char);
  const rows = [];
  for (const logical of input.split('\r\n')) {
    let cells = [], used = 0, first = true;
    const flush = () => { rows.push({ cells, wrapped: !first }); cells = []; used = 0; first = false; };
    for (const char of logical) {
      const size = wide(char) ? 2 : 1;
      if (used + size > width) flush();
      cells.push({ char, size });
      used += size;
    }
    flush();
  }
  const buffer = {
    getLine(index) {
      const row = rows[index];
      if (!row) return undefined;
      const columns = row.cells.flatMap(cell => cell.size === 2 ? [cell, { char: '', size: 0 }] : [cell]);
      return {
        isWrapped: row.wrapped, length: width,
        translateToString: () => row.cells.map(cell => cell.char).join('').trimEnd(),
        getCell: column => ({ getChars: () => columns[column]?.char ?? '', getWidth: () => columns[column]?.size ?? 1 })
      };
    }
  };
  const context = { URL, window: { WebLinksAddon: { WebLinksAddon: class {} } } };
  vm.runInNewContext(readFileSync(resolve(__dirname, '../renderer/terminal-links.js'), 'utf8'), context);
  const revealed = [];
  let provider;
  context.window.wincmuxTerminalLinks.create(() => {}, async (path, line) => revealed.push([path, line]), platform, workspace)
    .attach({ buffer: { active: buffer }, parser: { registerOscHandler() {} }, loadAddon(addon) { addon.activate?.(this); }, registerLinkProvider(value) { provider = value; } });
  const at = row => { let items; provider.provideLinks(row, found => { items = found; }); return Array.from(items); };
  return { rows: rows.length, revealed, at, names: row => at(row).map(link => link.text), all: () => rows.map((_, index) => at(index + 1).map(link => link.text)) };
}
const everyRow = (screen, path) => Array.from({ length: screen.rows }, () => [path]);

test('workspace links recognize labels and standalone names while trying the literal name first', async () => {
  const workspace = { root: () => '/repo' };
  const screen = terminalOf(120, '파일:summary.html Path：runs/결과.csv입니다 next.md https://host/skip.html', 'posix', workspace);
  assert.deepEqual(screen.names(1), ['summary.html', 'runs/결과.csv입니다', 'next.md']);
  await screen.at(1)[1].activate({ ctrlKey: true });
  assert.equal(screen.revealed[0][0], '/repo/runs/결과.csv입니다');
  const win = terminalOf(120, 'File:C:/proj/index.tsx:12:2', 'windows', workspace);
  assert.deepEqual(win.names(1), ['C:/proj/index.tsx']);
});

test('a path hard-wrapped by the producer and wrapped again by the terminal is restored from any row', async () => {
  const full = 'frontend/src/components/SafeMarkdown.jsx';
  const screen = terminalOf(25, '- project root: frontend/src/comp\r\n  onents/SafeMarkdown.jsx');
  assert.equal(screen.rows, 3);
  assert.deepEqual(screen.all(), everyRow(screen, full));
  for (const row of [1, 2, 3]) await screen.at(row)[0].activate({ ctrlKey: true });
  assert.deepEqual(screen.revealed, [[full, undefined], [full, undefined], [full, undefined]]);

  const located = terminalOf(25, '- project root: frontend/src/comp\r\n  onents/SafeMarkdown.jsx:12:3');
  assert.deepEqual(located.all(), everyRow(located, full));
  await located.at(4)[0].activate({ ctrlKey: true });
  assert.deepEqual(located.revealed, [[full, 12]]);
  assert.deepEqual(JSON.parse(JSON.stringify(located.at(2)[0].range)), { start: { x: 17, y: 1 }, end: { x: 5, y: 4 } });

  const deep = terminalOf(25, '- root: frontend/src/components/ui/but\r\n  tons/Primary.tsx');
  assert.deepEqual(deep.all(), everyRow(deep, 'frontend/src/components/ui/buttons/Primary.tsx'));
  const numbered = terminalOf(25, '2. root: frontend/src/comp\r\n   onents/Safe.jsx');
  assert.deepEqual(numbered.all()[0], ['frontend/src/components/Safe.jsx']);
  const prose = terminalOf(25, '- file: frontend/src/comp\r\n  onents/A.jsx (modified)');
  assert.deepEqual(prose.all(), everyRow(prose, 'frontend/src/components/A.jsx'));
});

test('hard-wrapped paths keep quotes, Windows separators, Korean wide cells and trailing text', () => {
  const quoted = terminalOf(25, '- root: "frontend/src/my comp\r\n  onents/Safe Markdown.jsx"');
  assert.deepEqual(quoted.all(), everyRow(quoted, 'frontend/src/my components/Safe Markdown.jsx'));
  const code = terminalOf(25, '- root: `frontend/src/comp\r\n  onents/A.jsx`');
  assert.deepEqual(code.all(), everyRow(code, 'frontend/src/components/A.jsx'));
  const windows = terminalOf(25, '- root: C:\\Users\\me\\proj\\comp\r\n  onents\\A.jsx:4', 'windows');
  assert.deepEqual(windows.all(), everyRow(windows, 'C:\\Users\\me\\proj\\components\\A.jsx'));
  const korean = terminalOf(25, '- 경로: 프로젝트/문서/설명\r\n  서/내용.md');
  assert.deepEqual(korean.all(), everyRow(korean, '프로젝트/문서/설명서/내용.md'));
  const edge = terminalOf(26, '- file: 프로젝트/문서/설명서/컴\r\n  포넌트.md');
  assert.deepEqual(edge.all(), everyRow(edge, '프로젝트/문서/설명서/컴포넌트.md'));
  const mixed = terminalOf(25, '- 루트: frontend/src/컴포넌트/comp\r\n  onents/A.jsx:12:3 오류');
  assert.deepEqual(mixed.all(), everyRow(mixed, 'frontend/src/컴포넌트/components/A.jsx'));
});

test('independent lines and URLs are never joined into a path', () => {
  assert.deepEqual(terminalOf(40, '- src/foo\r\n  bar.md').all(), [['src/foo'], []]);
  assert.deepEqual(terminalOf(25, '- first: frontend/src/comp\r\n  README.md').names(3), []);
  assert.deepEqual(terminalOf(25, '- see: src/components and then\r\n  edit').all(), [['src/components'], [], []]);
  assert.deepEqual(terminalOf(25, '- root: frontend/src/comp\r\n    onents/A.jsx').all(), [['frontend/src/comp'], ['onents/A.jsx']]);
  assert.deepEqual(terminalOf(25, '- root: frontend/src/comp\r\nonents/A.jsx').all(), [['frontend/src/comp'], ['onents/A.jsx']]);
  const separate = terminalOf(25, '- root: frontend/src/comp\r\n  onents/A.jsx\r\n- next: a/b.md');
  assert.deepEqual(separate.all(), [['frontend/src/components/A.jsx'], ['frontend/src/components/A.jsx'], ['a/b.md']]);
  assert.deepEqual(terminalOf(25, '- root: https://example.com/a/b/c\r\n  d/e.html').all(), [[], [], []]);
  assert.deepEqual(terminalOf(30, 'https://example.com/a/b.html src/ok.md').names(2), ['src/ok.md']);
});

test('path recognition survives wrap-edge spaces, diagnostics punctuation and flag prefixes', () => {
  assert.deepEqual(terminalOf(30, 'see ~/projects/app/main.rs:10 and /etc/hosts.').all(), [['~/projects/app/main.rs'], ['/etc/hosts']]);
  assert.deepEqual(terminalOf(80, 'src/a.ts: error').names(1), ['src/a.ts']);
  const diagnostic = terminalOf(80, 'error: ./x/y.rs:3:4: foo');
  assert.deepEqual(diagnostic.names(1), ['./x/y.rs']);
  diagnostic.at(1)[0].activate({ ctrlKey: true });
  assert.deepEqual(diagnostic.revealed, [['./x/y.rs', 3]]);
  assert.deepEqual(terminalOf(80, '--file=src/a.ts and --out=/tmp/b.log').names(1), ['src/a.ts', '/tmp/b.log']);
  assert.deepEqual(terminalOf(80, './Makefile .gitignore a/.env').names(1), ['./Makefile', 'a/.env']);
  assert.deepEqual(terminalOf(20, 'src/a.ts and src/b.ts and src/c.ts').all(), [['src/a.ts', 'src/b.ts'], ['src/b.ts', 'src/c.ts']]);
  assert.deepEqual(terminalOf(30, 'C:\\Users\\me\\a b\\c.txt:12:3 and D:/x/y.md', 'windows').all(), [['C:\\Users\\me\\a b\\c.txt'], ['D:/x/y.md']]);
  assert.deepEqual(terminalOf(30, '`frontend/src/components/Safe Markdown.jsx` and src/a.md:5.').names(2), ['frontend/src/components/Safe Markdown.jsx', 'src/a.md']);
});
