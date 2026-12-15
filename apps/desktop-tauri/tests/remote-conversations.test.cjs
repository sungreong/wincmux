const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const test = require('node:test');

test('remote scanner scopes Claude and Codex metadata to the selected project', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-remote-conversations-'));
  const project = path.join(root, 'project');
  const child = path.join(project, 'child');
  const claude = path.join(root, '.claude');
  const codex = path.join(root, '.codex');
  const claudeFiles = path.join(claude, 'projects', 'project');
  const codexFiles = path.join(codex, 'sessions', '2026', '11', '20');
  for (const dir of [child, claudeFiles, codexFiles]) fs.mkdirSync(dir, { recursive: true });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const write = (file, record) => fs.writeFileSync(file, JSON.stringify(record) + '\n');
  write(path.join(claudeFiles, `${ids[0]}.jsonl`), { sessionId: ids[0], type: 'user', cwd: project, message: { content: '한글 Claude 제목' } });
  write(path.join(claudeFiles, `${ids[1]}.jsonl`), { sessionId: ids[1], type: 'user', cwd: child, message: { content: '하위 폴더' } });
  write(path.join(codexFiles, `${ids[2]}.jsonl`), { type: 'session_meta', payload: { id: ids[2], cwd: project, source: 'cli' } });
  write(path.join(codex, 'session_index.jsonl'), { id: ids[2], thread_name: 'Codex saved title' });
  const chats = path.join(root, '.gemini', 'tmp', 'example', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  fs.writeFileSync(path.join(chats, '..', '.project_root'), project);
  const gemini = randomUUID();
  fs.writeFileSync(path.join(chats, 'session-example.jsonl'), [JSON.stringify({sessionId:gemini}), JSON.stringify({type:'user', content:[{text:'<session_context>setup</session_context>'}]}), JSON.stringify({type:'user', content:[{text:'Gemini test'}]})].join('\n'));
  const cursor = randomUUID();
  const cursorProject = path.join(root,'.cursor','projects','example');
  const transcripts = path.join(cursorProject,'agent-transcripts',cursor);
  fs.mkdirSync(transcripts,{recursive:true});
  write(path.join(cursorProject,'.workspace-trusted'),{workspacePath:child});
  write(path.join(transcripts,cursor+'.jsonl'),{role:'user',message:{content:[{type:'text',text:'<user_query>Cursor task</user_query>'}]}});
  const scanner = path.resolve(__dirname, '../src-tauri/src/remote_conversations.py');
  const run = (children, enabled = []) => {
    const result = spawnSync('python', ['-B', scanner, project, children ? '1' : '0', ...enabled], {
      encoding: 'utf8', env: { ...process.env, HOME:root, USERPROFILE:root, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, GEMINI_CLI_HOME: root }
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).items;
  };
  try {
    const enabled = require('../src-tauri/runtime/src/providers/catalog.json').filter(p => p.uiEnabled !== false).map(p => p.id);
    assert.deepEqual(run(false,[enabled.join(',')]).map(p => p.provider).sort(), ['claude','codex']);
    const exact = run(false);
    assert.equal(exact.length, 3);
    assert.equal(exact.find(row => row.provider === 'gemini').title, 'Gemini test');
    assert.equal(exact.find(row => row.provider === 'gemini').resume_command, 'gemini --resume ' + gemini);
    assert.equal(exact.find(row => row.provider === 'claude').title, '한글 Claude 제목');
    assert.equal(exact.find(row => row.provider === 'codex').title, 'Codex saved title');
    assert.ok(exact.every(row => row.cwd_exists && row.size_bytes > 0));
    const nested = run(true);
    assert.equal(nested.length, 5);
    const saved = nested.find(row => row.provider === 'cursor-agent');
    assert.equal(saved.resume_command, 'cursor-agent --resume ' + cursor);
    assert.equal(saved.title,'Cursor task');
    write(path.join(transcripts,cursor+'.jsonl'),{role:'user',message:{content:[{text:'x'.repeat(250)+'<user_query>SSH 한글 제목</user_query>'}]}});
    assert.equal(run(true).find(row=>row.id===cursor).title,'SSH 한글 제목');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
