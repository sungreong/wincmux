const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const core = process.env.WINCMUX_TEST_CORE_EXE;
const provider = process.argv.includes('--gemini') ? 'gemini' : process.argv.includes('--claude') ? 'claude' : 'codex';
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
let pending = '';
let draft = '';
let reportTurn = 0;
let promptId = null;
process.stdout.write('AGENT_FIXTURE_READY\r\n');
process.stdin.on('data', data => {
  pending += data;
  const hook = /#hook:(SessionStart|BeforeAgent|AfterAgent|AfterTool|UserPromptSubmit|PermissionRequest|Notification|PostToolUse|Stop|StopFailure|SessionEnd)#/.exec(pending);
  if (hook) {
    pending = pending.replace(hook[0], '');
    let payload = { session_id: process.env.WINCMUX_TEST_CONVERSATION_ID || (process.argv.includes('--registered-command') ? '5aa68522-d211-4803-b291-357338a846ad' : 'fixture-agent'), turn_id: 'fixture-turn', hook_event_name: hook[1],
      prompt: 'must never reach WinCMux', tool_input: { secret: 'must never reach WinCMux' } };
    if (hook[1] === 'Notification') payload.notification_type = provider === 'gemini' ? 'ToolPermission' : 'permission_prompt';
    const args = ['--agent-hook', provider, hook[1]];
    if (process.argv.includes('--work-report')) {
      args.push('--work-report');
      payload.prompt = 'Run checks\nMore text';
      payload.prompt_response = payload.last_assistant_message = 'All checks passed\nMore results';
      if (process.argv.includes('--numbered-reports')) {
        if (hook[1] === 'UserPromptSubmit') reportTurn++;
        payload.turn_id = 'team-turn-' + reportTurn;
        payload.prompt = 'Request ' + reportTurn;
        payload.last_assistant_message = 'Result ' + reportTurn;
      }
    }
    if (process.argv.includes('--claude-direct')) {
      // Claude Code 2.1.358 direct input: no turn_id; Submit and Stop share prompt_id and session_id.
      if (hook[1] === 'UserPromptSubmit') { reportTurn++; promptId = randomUUID(); }
      payload = { session_id: payload.session_id, transcript_path: `C:\\fixture\\.claude\\projects\\fixture\\${payload.session_id}.jsonl`,
        cwd: process.cwd(), permission_mode: 'default', hook_event_name: hook[1] };
      if (promptId && !process.argv.includes('--without-prompt-id')) payload.prompt_id = promptId;
      if (hook[1] === 'SessionStart') payload.source = 'startup';
      if (hook[1] === 'UserPromptSubmit') payload.prompt = 'Claude request ' + reportTurn + '\nMore text';
      if (hook[1] === 'Stop') Object.assign(payload, { stop_hook_active: false, last_assistant_message: 'Claude result ' + reportTurn + '\nDetails' });
    }
    const edit = process.argv.find(arg => arg.startsWith('--test-edit='));
    if (edit && hook[1] === 'PostToolUse') {
      payload.tool_name = 'Edit';
      payload.tool_input = { file_path: require('node:path').resolve(edit.slice(12)), new_string: 'do not persist tool input' };
      payload.tool_response = { success:true };
    }
    const options = { input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true };
    let result;
    if (process.argv.includes('--registered-command')) {
      const config = JSON.parse(require('node:fs').readFileSync(provider === 'gemini' ? '.gemini/settings.json' : '.codex/hooks.json', 'utf8'));
      const command = config.hooks[hook[1]][0].hooks[0].command;
      result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], options);
    } else {
      result = spawnSync(core, args, options);
    }
    process.stdout.write(`HOOK_EXIT:${hook[1]}:${result.status}\r\n`);
    if (hook[1] === 'Stop') process.stdout.write('\x1b[10;1H\x1b[2K› \x1b[10;3H');
  }
  if (pending.includes('#paste-on#')) {
    pending = pending.replace('#paste-on#', '');
    process.stdout.write('\x1b[?2004hPASTE_MODE_ON\r\n');
  }
  if (pending.includes('#exit#')) process.exit(0);
  pending = pending.replace(/\x1b\[200~|\x1b\[201~/g, '');
  const enter = pending.indexOf('\r');
  if (enter >= 0) {
    draft += pending.slice(0, enter);
    pending = pending.slice(enter + 1);
    process.stdout.write(`RECEIVED:${Buffer.from(draft).toString('base64')}\r\n`);
    draft = '';
  }
});
