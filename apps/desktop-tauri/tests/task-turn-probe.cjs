#!/usr/bin/env node
'use strict';
// 독립 QA 프로브: 실제 CLI 훅 페이로드의 키 존재/일치 여부만 출력한다.
// 원문, 실제 ID, 해시, 개인 경로/데이터는 출력하지 않으며, 기본 실행 시 과금 호출을 수행하지 않는다.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const SELF = path.resolve(__filename);
const PROMPT = 'Answer only OK';
const TIMEOUT_MS = 75_000;
const HOOK_STDIN_TIMEOUT_MS = 1_500;
const SELF_CHECK_TIMEOUT_MS = 15_000;
const SELF_CHECK_EVENT = '__probe_selfcheck__';
const ALLOWED_TARGETS = new Set(['claude', 'cursor', 'codex']);
// Cursor and Codex run hook commands through PowerShell on Windows (see runtime hook_config.rs).
const POWERSHELL_TARGETS = new Set(['cursor', 'codex']);
const SAFE_ARG_RE = /^[A-Za-z0-9_.:/\\ -]+$/;
const TURN_EVENTS = {
  claude: ['UserPromptSubmit', 'Stop'],
  cursor: ['beforeSubmitPrompt', 'stop'],
  codex: ['UserPromptSubmit', 'Stop'],
};
const NPM_SHIM_ENTRIES = { codex: path.join('node_modules', '@openai', 'codex', 'bin', 'codex.js') };

function parseArgs(argv) {
  const opts = { live: false, targets: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--live') {
      opts.live = true;
    } else if (a === '--targets' && argv[i + 1]) {
      opts.targets = argv[++i].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    } else if (a.startsWith('--targets=')) {
      opts.targets = a.slice('--targets='.length).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    }
  }
  return opts;
}

function runHook() {
  const [, , , cli, logFile] = process.argv;
  if (!ALLOWED_TARGETS.has(cli) || !logFile) process.exit(1);

  let raw = '';
  let handled = false;

  const finalize = (payloadText) => {
    if (handled) return;
    handled = true;
    clearTimeout(stdinTimer);
    process.stdin.pause();

    let data = {};
    try {
      const parsed = JSON.parse((payloadText || '').trim() || '{}');
      data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { __non_object: true };
    } catch {
      data = { __parse_error: true };
    }

    const ids = {};
    for (const [k, v] of Object.entries(data)) {
      if (/(^|_)id$/i.test(k) || /Id$/.test(k)) {
        ids[k] = v == null || v === '' ? null : crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 16);
      }
    }
    const event = String(data.hook_event_name || data.hookEventName || 'unknown');
    fs.appendFileSync(logFile, JSON.stringify({ event, keys: Object.keys(data).sort(), ids }) + '\n');

    if (cli === 'cursor' && /beforeSubmitPrompt/i.test(event)) {
      process.stdout.write('{"continue":true}\n');
    } else if (cli === 'cursor' || cli === 'codex') {
      process.stdout.write('{}\n');
    }
    process.exit(0);
  };

  const stdinTimer = setTimeout(() => finalize(raw), HOOK_STDIN_TIMEOUT_MS);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    raw += chunk;
    const nl = raw.indexOf('\n');
    if (nl !== -1) {
      const firstLine = raw.slice(0, nl).trim();
      if (firstLine) {
        try {
          JSON.parse(firstLine);
          finalize(firstLine);
          return;
        } catch {
          // multi-line JSON; wait for more data or end/timeout
        }
      }
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        JSON.parse(trimmed);
        finalize(trimmed);
      } catch {
        // incomplete JSON; wait for more data
      }
    }
  });
  process.stdin.on('end', () => finalize(raw));
  process.stdin.on('error', () => finalize(raw));
}

function quoteForCommand(value) {
  if (!SAFE_ARG_RE.test(value)) {
    throw new Error('Unsafe path character detected in probe hook command');
  }
  return `"${value}"`;
}

function quoteForPowerShell(value) {
  if (!SAFE_ARG_RE.test(value)) {
    throw new Error('Unsafe path character detected in probe hook command');
  }
  return `'${value.replace(/'/g, "''")}'`;
}

function hookCmd(cli, log) {
  if (!ALLOWED_TARGETS.has(cli)) throw new Error('Invalid hook target');
  if (process.platform === 'win32' && POWERSHELL_TARGETS.has(cli)) {
    // Same shape as hook_config.rs: `& '<exe>' <args> | Out-Null`.
    return `& ${quoteForPowerShell(process.execPath)} ${quoteForPowerShell(SELF)} --hook ${cli} ${quoteForPowerShell(log)} | Out-Null`;
  }
  return [
    quoteForCommand(process.execPath),
    quoteForCommand(SELF),
    '--hook',
    cli,
    quoteForCommand(log),
  ].join(' ');
}

function whereAll(name) {
  try {
    const out = execFileSync('where.exe', [name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function resolveExecutable(name) {
  if (process.platform !== 'win32') return { file: name, isBatch: false };
  // Keep PATH order so the probe runs the same binary a shell would.
  const hit = whereAll(name).find((l) => /\.(exe|cmd|bat)$/i.test(l));
  if (!hit) return { file: name, isBatch: false };
  if (/\.exe$/i.test(hit)) return { file: hit, isBatch: false };
  const entry = NPM_SHIM_ENTRIES[name] && path.join(path.dirname(hit), NPM_SHIM_ENTRIES[name]);
  if (entry && fs.existsSync(entry)) return { file: process.execPath, prefixArgs: [entry], isBatch: false };
  return { file: hit, isBatch: true };
}

function findGitBash() {
  const fromEnv = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  for (const git of whereAll('git.exe')) {
    const bash = path.join(path.dirname(path.dirname(git)), 'bin', 'bash.exe');
    if (fs.existsSync(bash)) return bash;
  }
  return null;
}

function hookShell(cli, command) {
  if (process.platform !== 'win32') return { file: '/bin/sh', args: ['-c', command], shell: 'sh' };
  if (POWERSHELL_TARGETS.has(cli)) {
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', command], shell: 'powershell' };
  }
  const bash = findGitBash();
  if (bash) return { file: bash, args: ['-c', command], shell: 'git-bash' };
  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], shell: 'cmd', verbatim: true };
}

function readRows(log) {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function selfCheckHook(cli, log) {
  return new Promise((resolve) => {
    let command;
    try {
      command = hookCmd(cli, log);
    } catch {
      resolve({ ok: false, failure: 'unsafe_hook_path' });
      return;
    }
    const sh = hookShell(cli, command);
    const child = spawn(sh.file, sh.args, {
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: Boolean(sh.verbatim),
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    let spawnError = null;
    const timer = setTimeout(() => child.kill(), SELF_CHECK_TIMEOUT_MS);
    child.on('error', (err) => { spawnError = err.code || 'spawn_error'; });
    child.on('close', (code) => {
      clearTimeout(timer);
      let rows = [];
      try { rows = readRows(log); } catch { rows = []; }
      const hit = rows.some((r) => r.event === SELF_CHECK_EVENT && r.keys.includes('session_id'));
      fs.rmSync(log, { force: true });
      if (hit) resolve({ ok: true, shell: sh.shell });
      else resolve({ ok: false, shell: sh.shell, failure: spawnError ? `shell_${spawnError}` : `hook_not_recorded_exit_${code}` });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ hook_event_name: SELF_CHECK_EVENT, session_id: 'selfcheck' }) + '\n');
  });
}

function runCli(name, binName, args, cwd) {
  return new Promise((resolve) => {
    const started = Date.now();
    const resolved = resolveExecutable(binName);
    let file = resolved.file;
    let spawnArgs = [...(resolved.prefixArgs || []), ...args];

    if (resolved.isBatch) {
      for (const a of [resolved.file, ...args]) {
        if (!SAFE_ARG_RE.test(a)) {
          resolve({ name, code: null, timedOut: false, ms: 0, answerIsOk: false, spawnError: 'unsafe_arg' });
          return;
        }
      }
      file = process.env.ComSpec || 'cmd.exe';
      spawnArgs = ['/d', '/c', resolved.file, ...args];
    }

    const child = spawn(file, spawnArgs, {
      cwd,
      shell: false,
      windowsHide: true,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let out = '';
    let timedOut = false;
    let spawnError = null;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', () => { /* intentionally ignored to avoid leaking raw/PII output */ });
    child.on('error', (err) => { spawnError = err.code || 'spawn_error'; });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, TIMEOUT_MS);

    child.on('close', (code) => {
      clearTimeout(timer);
      const lastLine = out.trim().split(/\r?\n/).pop() || '';
      const result = {
        name,
        code,
        timedOut,
        ms: Date.now() - started,
        answerIsOk: /^\s*OK\.?\s*$/i.test(lastLine),
      };
      if (spawnError) result.spawnError = spawnError;
      resolve(result);
    });
  });
}

function summarize(log) {
  const rows = readRows(log);
  const events = rows.map((r) => ({
    event: r.event,
    keys: r.keys,
    idKeysPresent: Object.fromEntries(Object.entries(r.ids).map(([k, v]) => [k, v !== null])),
  }));
  const idConsistency = {};
  const allIdKeys = new Set(rows.flatMap((r) => Object.keys(r.ids)));
  for (const k of allIdKeys) {
    const having = rows.filter((r) => r.ids[k]);
    idConsistency[k] = {
      presentIn: having.map((r) => r.event),
      missingIn: rows.filter((r) => !r.ids[k]).map((r) => r.event),
      sameAcrossEvents: having.length > 0 && new Set(having.map((r) => r.ids[k])).size === 1,
    };
  }
  return { events, idConsistency };
}

function classify(name, r, summary) {
  if (r.spawnError) return `spawn_${r.spawnError}`;
  if (r.timedOut) return 'timeout';
  if (r.code !== 0) return 'nonzero_exit';
  if (!r.answerIsOk) return 'answer_not_ok';
  if (summary.events.length === 0) return name === 'codex' ? 'no_events_hook_trust_required' : 'no_events';
  const seen = new Set(summary.events.map((e) => e.event));
  const missing = TURN_EVENTS[name].filter((e) => !seen.has(e));
  return missing.length ? `turn_events_missing:${missing.join(',')}` : null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targets = opts.targets.filter((t) => ALLOWED_TARGETS.has(t));

  if (!opts.live || targets.length === 0) {
    console.log(JSON.stringify({
      dryRun: true,
      message: 'Explicit --live and --targets <cursor,codex[,claude]> flags are required to invoke real CLIs.',
      example: 'node apps/desktop-tauri/tests/task-turn-probe.cjs --live --targets claude,cursor,codex',
    }, null, 2));
    return;
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-turn-probe-'));
  try {
    const dirs = {};
    const logs = {};
    for (const t of targets) {
      dirs[t] = path.join(root, t);
      fs.mkdirSync(dirs[t]);
      logs[t] = path.join(root, `${t}.jsonl`);
    }

    const selfChecks = {};
    for (const t of targets) selfChecks[t] = await selfCheckHook(t, logs[t]);
    const ready = (t) => targets.includes(t) && selfChecks[t].ok;

    const jobs = [];
    if (ready('claude')) {
      const claudeHook = [{ hooks: [{ type: 'command', command: hookCmd('claude', logs.claude) }] }];
      const claudeSettings = path.join(dirs.claude, 'probe-settings.json');
      fs.writeFileSync(claudeSettings, JSON.stringify({
        hooks: { UserPromptSubmit: claudeHook, Stop: claudeHook, SessionEnd: claudeHook },
      }));
      jobs.push(runCli(
        'claude',
        'claude',
        ['-p', PROMPT, '--settings', claudeSettings, '--tools', '', '--strict-mcp-config'],
        dirs.claude,
      ));
    }

    if (ready('cursor')) {
      // Cursor CLI ignores project hooks outside a Git repository.
      execFileSync('git', ['init', '-q', dirs.cursor], { windowsHide: true, stdio: 'ignore' });
      fs.mkdirSync(path.join(dirs.cursor, '.cursor'));
      const cursorHook = [{ command: hookCmd('cursor', logs.cursor), timeout: 5 }];
      fs.writeFileSync(path.join(dirs.cursor, '.cursor', 'hooks.json'), JSON.stringify({
        version: 1,
        hooks: {
          sessionStart: cursorHook,
          beforeSubmitPrompt: cursorHook,
          afterAgentResponse: cursorHook,
          stop: cursorHook,
          sessionEnd: cursorHook,
        },
      }));
      jobs.push(runCli(
        'cursor',
        'agent',
        ['-p', PROMPT, '--output-format', 'text', '--mode', 'ask', '--trust', '--workspace', dirs.cursor],
        dirs.cursor,
      ));
    }

    if (ready('codex')) {
      // Project .codex/hooks.json needs persisted project trust, which --ignore-user-config hides,
      // so hooks are passed as one-off session flags. Codex still requires persisted hook trust.
      const handler = `{type="command",command=${JSON.stringify(hookCmd('codex', logs.codex))},timeout=10}`;
      const hookFlag = (event) => ['-c', `hooks.${event}=[{hooks=[${handler}]}]`];
      jobs.push(runCli(
        'codex',
        'codex',
        [
          'exec',
          '--skip-git-repo-check',
          '--ephemeral',
          '--ignore-user-config',
          '--ignore-rules',
          '-s', 'read-only',
          ...hookFlag('UserPromptSubmit'),
          ...hookFlag('Stop'),
          '-C', dirs.codex,
          PROMPT,
        ],
        dirs.codex,
      ));
    }

    const results = await Promise.all(jobs);
    const report = targets.map((t) => {
      const check = selfChecks[t];
      const hookSelfCheck = check.ok ? `pass:${check.shell}` : `fail:${check.failure}`;
      if (!check.ok) return { name: t, hookSelfCheck, failureType: 'hook_self_check_failed' };
      const r = results.find((x) => x.name === t);
      const summary = summarize(logs[t]);
      return { ...r, hookSelfCheck, failureType: classify(t, r, summary), ...summary };
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--hook') runHook();
else main().catch(() => { process.exit(1); });
