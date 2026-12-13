const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');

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
        getCell: column => ({ getChars: () => cells[column].char, getWidth: () => cells[column].width })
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
