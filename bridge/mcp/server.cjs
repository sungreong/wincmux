#!/usr/bin/env node
// Local MCP adapter for WinCMux's per-user named-pipe RPC. No HTTP listener.
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const readline = require('node:readline');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');

let version = '0.2.337';
try { version = require('../../package.json').version; } catch { /* Bundled resource has no package.json. */ }
const pipe = process.env.WINCMUX_TAURI_PIPE || '\\\\.\\pipe\\wincmux-tauri-rpc';
const catalog = require(fs.existsSync(path.join(__dirname, 'catalog.json'))
  ? './catalog.json' : '../../apps/desktop-tauri/src-tauri/runtime/src/providers/catalog.json');
const terminalAgents = ['powershell', ...catalog.filter(p => p.launcher && p.uiEnabled !== false).map(p => p.id)];
const profileAgents = catalog.filter(p => p.account && terminalAgents.includes(p.id)).map(p => p.id);
const pendingInput = new Set();

const agentState = async session_id => (await coreCall('agent.list', {
  include_process_presence: true, process_session_id: session_id
})).items.find(item => item.session_id === session_id);
const aiProviders = new Set(terminalAgents.filter(id => id !== 'powershell'));
// Only a hook or a detected CLI process proves an AI owns the composer.
function agentProvider(state) {
  const provider = state?.hook?.active ? state.hook.provider : state?.agent_process_provider;
  return aiProviders.has(provider) ? provider : null;
}
async function cursorSession(session_id, screen, known) {
  const state = known ?? await agentState(session_id);
  if (state?.hook?.active && state.hook.provider === 'cursor-agent') return state.hook.agent_id || 'cursor-agent';
  if (state?.agent_process_provider === 'cursor-agent') return 'cursor-agent';
  // A resumed Cursor chat may not fire sessionStart until the first submission.
  if (state?.agent_process_attached && !state.agent_process_provider && !state.hook?.active) {
    const grid = screen ?? await coreCall('session.screen_text', { session_id });
    if (grid.bracketed_paste && grid.lines?.some(line => line.trim() === 'Cursor Agent') &&
        grid.lines.some(line => /^\s*→(?: |$)/.test(line))) return 'cursor-agent';
  }
  return null;
}
// These composers can take an Enter in the same write as part of the paste.
const pasteEnter = { 'cursor-agent': ['Cursor', 150], codex: ['Codex', 300], claude: ['Claude', 300] };
async function composerAgent(session_id, screen, known) {
  const state = known ?? await agentState(session_id);
  const cursor = await cursorSession(session_id, screen, state);
  if (cursor) return { provider: 'cursor-agent', id: cursor };
  const provider = agentProvider(state);
  return provider ? { provider, id: state.hook?.active ? state.hook.agent_id ?? null : null } : null;
}
const sameComposer = (before, after) => after?.provider === before.provider &&
  (before.provider === 'cursor-agent' || before.id ? after.id === before.id : true);
function checkTerminalAgent(agent) {
  if (!terminalAgents.includes(agent)) throw Error(catalog.some(p => p.id === agent && p.uiEnabled === false) ? agent + ' is temporarily disabled.' : 'invalid agent');
}
const OBJECT = { type: 'object', additionalProperties: false };
const required = (properties, names) => ({ ...OBJECT, properties, required: names });
const sid = { type: 'string', description: 'session_id returned by wincmux_list_terminals' };
const wid = { type: 'string', description: 'Workspace ID returned by wincmux_list_workspaces' };
const windowId = { type:'string', description:'Exact detached window_id from list_windows. For session tools, reject if the session is outside this window.' };
const generation = { type:'integer', minimum:0, description:'Optional generation from list_windows to reject stale window changes.' };
const workspaceText = { type: 'string', description: 'Exact workspace name or folder path supplied by the user; duplicate names are rejected' };
const workspaceSelector = { workspace_id: wid, workspace: workspaceText };
const conversationId = { type: 'string', format: 'uuid', description: 'Resume a conversation from wincmux_list_conversations with the same agent and profile. Omit for a new chat.' };
const skillSource = { type: 'string', description: 'GitHub URL, npm package, npx skills add command, or wincmux:<library skill>' };
const approvedSize = { type:'integer', minimum:1, description:'Only after explicit user consent for large skills, pass the exact total bytes for the selected preview items.' };
const skillTarget = {
  ...workspaceSelector, source: skillSource, name: { type: 'string' },
  folder: { type: 'string', description: 'Folder returned by preview, including an empty string for a root skill' },
  previous: { type: 'string', description: 'Currently installed revision, required for an update' },
};
const includeStatus = { type: 'boolean', description: 'Add task_id, state and updated_at for tracked AI requests. Default false.' };
const taskStates = ['accepted', 'running', 'blocked', 'ended', 'error', 'unknown'];
const taskDeliveries = ['queued', 'submitted', 'failed', 'cancelled', 'unknown'];
const followupStatusLimit = 20;
const tool = (name, description, inputSchema, readOnlyHint) => ({
  name, description, inputSchema, annotations: { readOnlyHint }
});

const skillFolders = ['.claude', '.agents', '.codex', '.cursor'];
const skillLookup = {
  ...workspaceSelector, inventory: {type:'string',enum:['workspace','library']},
  skill_name:{type:'string',description:'Exact skill name. Returns the SKILL.md instructions. Without a workspace, searches the shared library.'},
  agent:{type:'string',enum:skillFolders}
};
const registry = require('./tools.json');
const groups = [...new Set(registry.map(row=>row.group))];
const maxPromptBytes = 1024 * 1024;
const promptSchema = { type: 'string', maxLength: maxPromptBytes, description: 'Up to 1 MiB of UTF-8 text including image references.' };
function checkPromptSize(text) {
  if (Buffer.byteLength(text, 'utf8') > maxPromptBytes) throw Error('Message exceeds 1 MiB (1,048,576 UTF-8 bytes).');
}
const tools = [
  tool('wincmux_mode','Central WinCMux entry. Discover groups, list tools in a group, inspect one schema, then run it with arguments. For code symbols, callers or impact, first call groups, then tools in code_search, then describe, then run. Never skip discovery. Only run executes a tool. Pass mode=guide for the shared skill. Refresh after changes.',
    required({mode:{type:'string',enum:['groups','tools','describe','run','refresh','guide']},group:{type:'string',enum:groups},tool:{type:'string'},arguments:{type:'object',additionalProperties:true}},['mode']),false),
  tool('wincmux_status', 'Show the running WinCMux core version and instance status.', OBJECT, true),
  tool('wincmux_help','List MCP tools, pass tool for its schema and example, or pass skill_name for the full installed or library skill document.',
    required({...skillLookup,tool:{type:'string',description:'Tool name with or without wincmux_ prefix, or an exact skill name.'}},[]),true),
  tool('wincmux_list_windows','List live detached workspace windows, their IDs, environments and pane/session ownership. Excludes main windows.',
    required({workspace_id:wid},[]),true),
  tool('wincmux_create_window','Open a detached window in an open local, SSH or Docker workspace. Use workspace for a full independent window, leaving original panes intact. Default empty. new starts a shell. pane moves one exact pane_id + session_id. group moves available panes. Use group_name for non-selected groups.',
    required({workspace_id:wid,mode:{type:'string',enum:['workspace','empty','new','pane','group']},group_name:{type:'string'},pane_id:{type:'string'},session_id:sid},['workspace_id']),false),
  tool('wincmux_focus_window','Bring a detached window forward and optionally select a pane.',
    required({window_id:windowId,pane_id:{type:'string'},generation},['window_id']),false),
  tool('wincmux_move_window','Move panes between focus windows in one workspace and close the source. Independent windows cannot be merged.',
    required({window_id:windowId,target_window_id:windowId,generation},['window_id','target_window_id']),false),
  tool('wincmux_close_window','Return panes by default or keep them in the background. Independent remote windows require manual confirmation in the app.',
    required({window_id:windowId,action:{type:'string',enum:['return','background']},generation},['window_id']),false),
  tool('wincmux_close_windows','Return panes and close only the listed detached windows in one workspace. Check individual failures. Sessions survive.',
    required({workspace_id:wid,window_ids:{type:'array',items:windowId,minItems:1,maxItems:64,uniqueItems:true}},['workspace_id','window_ids']),false),
  tool('wincmux_list_workspaces', 'List WinCMux workspaces and their IDs and project paths.', OBJECT, true),
  tool('wincmux_codegraph_lookup','Find a definition, callers or impact. Pass exactly one absolute local workspace path or active workspace ID as target. Checks availability, syncs and searches in one request. No installation or enabling.',
    required({target:{type:'string',description:'Exact absolute local project root or workspace ID'},symbol:{type:'string',minLength:1,maxLength:256},kind:{type:'string',enum:['query','callers','impact']}},['target','symbol']),false),
  tool('wincmux_codegraph_status', 'Read index statistics and pending changes in a CodeGraph-enabled workspace. Use an active remote or local workspace ID.', required({workspace_id:wid},['workspace_id']),true),
  tool('wincmux_codegraph_sync', 'Refresh the existing index and verify pending changes in a CodeGraph-enabled workspace. Use an active remote or local workspace ID.', required({workspace_id:wid},['workspace_id']),false),
  tool('wincmux_codegraph_query', 'Sync and find symbols in a CodeGraph-enabled workspace. Use an active remote or local workspace ID.', required({workspace_id:wid,symbol:{type:'string',minLength:1,maxLength:256}},['workspace_id','symbol']),false),
  tool('wincmux_codegraph_callers', 'Sync and find callers in a CodeGraph-enabled workspace. Use an active remote or local workspace ID.', required({workspace_id:wid,symbol:{type:'string',minLength:1,maxLength:256}},['workspace_id','symbol']),false),
  tool('wincmux_codegraph_impact', 'Sync and find directly impacted code in a CodeGraph-enabled workspace. Use an active remote or local workspace ID.', required({workspace_id:wid,symbol:{type:'string',minLength:1,maxLength:256}},['workspace_id','symbol']),false),
  tool('wincmux_list_sent_inputs', 'List sent questions and commands by workspace and optional terminal session. Each item has an id for wincmux_jump_to_sent_input.',
    required({ workspace_id: wid, session_id: sid, query: { type: 'string', maxLength: 300 },
      offset: { type: 'integer', minimum: 0, maximum: 10000 }, include_status: includeStatus }, ['workspace_id']), true),
  tool('wincmux_get_task_status', 'Read the tracked state of one AI request by task_id (from terminal_input or queue_followup) or entry_id (from list_sent_inputs). delivery shows whether it was submitted; state ended means the agent reported the end of its turn, not that the work is correct. The excerpt is omitted unless include_excerpt=true. include_changes=true adds counts of the recorded file changes (no paths or code); counts are null unless status is ready.',
    required({ workspace_id: wid, task_id: { type: 'string', minLength: 1, maxLength: 200 }, entry_id: { type: 'integer', minimum: 1 },
      include_excerpt: { type: 'boolean', description: 'Return the short linked reply excerpt. Default false.' },
      include_changes: { type: 'boolean', description: 'Return change status and counts only. Default false.' } }, ['workspace_id']), true),
  tool('wincmux_jump_to_sent_input', 'Select an input history entry in the open WinCMux window and scroll the matching terminal to that question. Returns the actual jump status and pane name.',
    required({ workspace_id: wid, entry_id: { type: 'integer', minimum: 1 } }, ['workspace_id', 'entry_id']), false),
  tool('wincmux_list_skills', 'List skills installed in a workspace or in the WinCMux library. Use the exact workspace ID for an active SSH or Docker workspace.',
    required(skillLookup, []), true),
  tool('wincmux_preview_skills', 'Look up an import source and return its skill names, folders and revision. GitHub authentication is configured in the WinCMux app.',
    required({ ...workspaceSelector, source: skillSource }, ['source']), true),
  tool('wincmux_check_skill_update', 'Compare the current installed skill with its latest source revision and list changed files.',
    required({ ...skillTarget, provider: { type: 'string', enum: ['claude', 'codex', 'cursor'] } }, ['source', 'name', 'folder', 'previous', 'provider']), true),
  tool('wincmux_apply_skill', 'Install a previewed skill for Claude Code, Codex, Cursor, or both (Claude Code and Codex). New external imports also enter the shared library. To update a skill, use one provider and pass the prior installed revision.',
    required({ ...skillTarget, approved_bytes: approvedSize, provider: { type: 'string', enum: ['claude', 'codex', 'cursor', 'both'] }, revision: { type: 'string' } },
      ['source', 'name', 'folder', 'provider', 'revision']), false),
  tool('wincmux_apply_all_skills', 'Install all skills matched by a previewed GitHub or npm source. Existing modified skills are preserved.',
    required({ ...workspaceSelector, source: skillSource, approved_bytes: approvedSize, revision: { type: 'string' }, provider: { type: 'string', enum: ['claude', 'codex', 'cursor', 'both'] } },
      ['source', 'revision', 'provider']), false),
  tool('wincmux_remove_skill', 'Move one installed skill to its recovery folder. Use the agent folder and, for managed skills, the revision returned by the skill list.',
    required({ ...workspaceSelector, agent: { type: 'string', enum: skillFolders }, name: { type: 'string' }, previous: { type: 'string' } }, ['agent', 'name']), false),
  tool('wincmux_share_installed_skill', 'Save an installed skill into the shared library. If a different copy exists, review the returned changes and pass both library revisions to update it.',
    required({ ...workspaceSelector, agent: { type: 'string', enum: skillFolders }, name: { type: 'string' }, revision: { type: 'string' },
      library_previous: {type:'string'}, library_incoming: {type:'string'} }, ['agent', 'name']), false),
  tool('wincmux_list_skill_groups', 'List shared skill groups, their current revisions, and member skills.',
    required(workspaceSelector, []), true),
  tool('wincmux_apply_skill_group', 'Install missing group skills per provider. Existing skills are preserved. Review skipped entries for content differences.',
    required({...workspaceSelector, group_id:{type:'string'}, group_revision:{type:'string'}, provider:{type:'string',enum:['claude','codex','cursor','both']}},
      ['group_id','group_revision','provider']), false),
  tool('wincmux_create_workspace', 'Create a workspace at an explicit existing folder, or create a new folder under the configured MCP development folder when path is omitted.',
    required({ name: { type: 'string', minLength: 1 }, path: { type: 'string', minLength: 1 } }, ['name']), false),
  tool('wincmux_list_groups', 'List pane groups and terminal assignments in one workspace.',
    required(workspaceSelector, []), true),
  tool('wincmux_create_group', 'Create a named pane group in a workspace.',
    required({ ...workspaceSelector, name: { type: 'string', minLength: 1, maxLength: 32 }, color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } }, ['name']), false),
  tool('wincmux_rename_group', 'Rename a non-default pane group in a workspace.',
    required({ ...workspaceSelector, group_id: { type: 'string' }, name: { type: 'string', minLength: 1, maxLength: 32 } }, ['group_id', 'name']), false),
  tool('wincmux_delete_group', 'Delete a non-default pane group. Its terminals keep running and move to the selected group or Default.',
    required({ ...workspaceSelector, group_id: { type: 'string' }, move_to_group_id: { type: 'string' } }, ['group_id']), false),
  tool('wincmux_list_terminals', 'List panes and terminal sessions with detached window_id and window_number, including per-workspace open, working and completed session counts and individual agent readiness. Set scope to all or remote for read-only SSH and Docker inventory. Optionally select one workspace.',
    { ...OBJECT, properties: { workspace_id: wid, workspace: workspaceText, scope:{type:"string",enum:["local","remote","all"]} } }, true),
  tool('wincmux_split_pane', 'Split a terminal pane horizontally or vertically. An existing terminal stays in the first child pane; use the second pane_id to start another terminal.',
    required({ ...workspaceSelector, pane_id: { type: 'string' }, direction: { type: 'string', enum: ['horizontal', 'vertical'] } }, ['pane_id', 'direction']), false),
  tool('wincmux_focus_pane', 'Select a leaf pane in a workspace.',
    required({ ...workspaceSelector, pane_id: { type: 'string' } }, ['pane_id']), false),
  tool('wincmux_move_terminal_to_group', 'Assign an existing terminal session to a pane group in the same workspace.',
    required({ ...workspaceSelector, session_id: sid, group_id: { type: 'string' } }, ['session_id', 'group_id']), false),
  tool('wincmux_read_terminal', 'Read the visible text grid of a terminal and a bounded recent raw output tail. The grid requires the updated core.',
    required({ window_id: windowId, session_id: sid, max_bytes: { type: 'integer', minimum: 1, maximum: 16000 } }, ['session_id']), true),
  tool('wincmux_list_account_profiles', 'List local agent profiles, the workspace default, CLI login states and available_profiles (verified name and profile_id pairs, null when unchecked). Set check_auth=false to skip CLI checks. Login status does not measure usage limits.',
    required({ ...workspaceSelector, provider: { type: 'string', enum: profileAgents }, check_auth: { type: 'boolean' } }, ['provider']), true),
  tool('wincmux_start_terminal', 'Start a visible PowerShell terminal or agent. Profile-enabled agents use the workspace default. On account failure, offer the listed signed-in profiles and retry only with the chosen profile_id. Without pane_id, use an empty pane or split a pane.',
    required({ ...workspaceSelector, agent: { type: 'string', enum: terminalAgents }, profile_id: { type: 'string' }, conversation_id: conversationId, pane_id: { type: 'string' }, group_id: { type: 'string' } }, []), false),
  tool('wincmux_start_group_terminal', 'Open a visible terminal in a pane group. Profile-enabled agents use the workspace default. On account failure, offer the listed signed-in profiles and retry only with the chosen profile_id.',
    required({ ...workspaceSelector, group_id: { type: 'string' }, agent: { type: 'string', enum: terminalAgents }, profile_id: { type: 'string' }, conversation_id: conversationId, direction: { type: 'string', enum: ['horizontal', 'vertical'] } }, ['group_id']), false),
  tool('wincmux_list_conversations', 'List recent saved chat titles and IDs for the exact local workspace and agent profile. Use the ID to resume a chat.',
    required({ ...workspaceSelector, agent: { type: 'string', enum: profileAgents }, profile_id: { type: 'string' } }, ['agent']), true),
  tool('wincmux_upload_images', 'Upload images to one live local, SSH or Docker pane. Use workspace_id, pane_id and session_id from list_terminals(scope=all). Save only by default. insert types the references without Enter. submit queues the references and question for a supported agent. Use only images chosen by the user. Maximum 20 MiB total.',
    required({workspace_id:wid,pane_id:{type:'string'},session_id:sid,
      images:{type:'array',minItems:1,maxItems:16,items:required({
        path:{type:'string',description:'Absolute image file path on the Windows MCP host. Use either path or data_url.'},
        data_url:{type:'string',description:'Base64 data URL for PNG, JPEG, WebP or GIF.'},title:{type:'string',maxLength:120}
      },[])},question:promptSchema,delivery:{type:'string',enum:['save','insert','submit']}
    },['workspace_id','pane_id','session_id','images']),false),
  tool('wincmux_terminal_input', 'Type text directly into a running terminal. Set enter=true to submit once (confirmed Claude, Codex and Cursor sessions receive Enter separately after a bracketed paste; it is not resent if that fails). This sends immediately, including while an agent is busy; use wincmux_queue_followup to wait. A submitted prompt to a confirmed Claude, Codex or Cursor session returns task_id when its history is saved; shells, keys and drafts are not tracked.',
    required({ window_id: windowId, session_id: sid, text: promptSchema, enter: { type: 'boolean' } }, ['session_id', 'text']), false),
  tool('wincmux_press_key', 'Press Enter, Escape, Tab, Ctrl+C, or an arrow in a running terminal.',
    required({ window_id: windowId, session_id: sid, key: { type: 'string', enum: ['enter', 'escape', 'tab', 'ctrl_c', 'up', 'down', 'left', 'right'] } }, ['session_id', 'key']), false),
  tool('wincmux_close_terminal', 'Close one specified terminal session. This ends its running process and any pending follow-ups.',
    required({ window_id: windowId, session_id: sid }, ['session_id']), false),
  tool('wincmux_queue_followup', 'Queue a prompt for a specific running Claude, Codex or Cursor terminal. when_ready sends as soon as the CLI accepts input; after_completion waits for a new completed turn. Returns task_id for wincmux_get_task_status.',
    required({ window_id: windowId, session_id: sid, prompt: { ...promptSchema, minLength: 1 }, delivery_mode: { type: 'string', enum: ['when_ready', 'after_completion', 'at_time'] }, due_at: { type: 'integer' } }, ['session_id', 'prompt']), false),
  tool('wincmux_send_followup_now', 'Submit one pending or paused follow-up to its bound terminal immediately, without waiting for readiness or scheduled time. The agent may process it later.',
    required({ id: { type: 'string', description: 'Follow-up ID from wincmux_list_followups' } }, ['id']), false),
  tool('wincmux_list_followups', 'List queued and recently sent follow-up prompts, optionally for one terminal. Each item has task_id. include_status reads state for the 20 newest items and requires a workspace.',
    { ...OBJECT, properties: { session_id: sid, ...workspaceSelector, include_status: includeStatus } }, true),
  tool('wincmux_capture_window', 'Capture the visible WinCMux application window as PNG. The image data is Base64 in MCP image.data or in the base64 JSON response. The window must be restored.',
    { ...OBJECT, properties: { format: { type: 'string', enum: ['image', 'base64'] }, pid: { type: 'integer', minimum: 1 } } }, true),
];

// Numbers and states only: paths, diff text and review tokens are never copied.
async function taskChanges(workspaceId, entryId) {
  let found = { status: 'unavailable' };
  // A queued follow-up has no history entry, so nothing was recorded for it.
  if (entryId !== null) {
    try { found = await coreCall('task_changes.summary', { workspace_id: workspaceId, entry_id: entryId }); }
    catch (error) {
      if (/method not found|unknown method/i.test(error.message)) throw Error('Update the running WinCMux app and core to read task changes.');
      throw error;
    }
  }
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  return { status: ['ready', 'pending', 'unavailable'].includes(found?.status) ? found.status : 'unavailable',
    active: found?.active === true, overlap: found?.overlap === true, file_count: count(found?.file_count),
    additions: count(found?.additions), deletions: count(found?.deletions), skipped: count(found?.skipped) };
}
function string(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw Error(`${name} is required`);
  return value;
}
function flag(value, name) {
  if (value !== undefined && typeof value !== 'boolean') throw Error(`${name} must be boolean`);
  return value === true;
}
// Whitelist the contract so the request text never leaves through this tool.
async function taskStatus(params) {
  let found;
  try { found = await coreCall('input_history.task_status', params); }
  catch (error) {
    if (/method not found/i.test(error.message)) throw Error('Update the running WinCMux app and core to read task status.');
    throw error;
  }
  const time = Number.isSafeInteger(found?.updated_at) ? found.updated_at : null;
  return { workspace_id: found.workspace_id, task_id: found.task_id,
    entry_id: Number.isSafeInteger(found.entry_id) ? found.entry_id : null, session_id: found.session_id ?? null,
    delivery: taskDeliveries.includes(found.delivery) ? found.delivery : 'unknown',
    state: taskStates.includes(found.state) ? found.state : 'unknown', updated_at: time,
    ...(params.include_excerpt ? { result_excerpt: typeof found.result_excerpt === 'string' ? found.result_excerpt : null } : {}) };
}
const byName = new Map(registry.map(row=>[row.name,row]));
if (byName.size!==registry.length || tools.length!==registry.length ||
    tools.some(spec=>!byName.get(spec.name)?.group)) throw Error('MCP tool registry mismatch');
function allowed(row,settings) {
  return row && !settings.disabled?.includes(row.group) && !settings.disabled?.includes(row.name);
}
function visible(settings) {
  if (settings.enabled===false) return tools.filter(t=>['wincmux_mode','wincmux_status'].includes(t.name));
  return tools.filter(t=>allowed(byName.get(t.name),settings));
}
async function settingsNow() {
  try { return await coreCall('mcp.settings.get'); }
  catch (error) {
    if (!/method not found/i.test(error.message)) throw error;
    return { enabled:true,legacy_core:true };
  }
}
function route(name,args) {
  if (name!=='wincmux_mode') {
    const row=byName.get(name);
    if (!row) throw Error('Unknown tool');
    return route('wincmux_mode',{mode:'run',group:row.group,tool:name,arguments:args});
  }
  if (!args || !['groups','refresh','guide','tools','describe','run'].includes(args.mode)) throw Error('Invalid mode');
  if (Object.keys(args).some(key=>!['mode','group','tool','arguments'].includes(key))) throw Error('Put tool inputs inside arguments');
  if (['groups','refresh','guide'].includes(args.mode)) return {name,args};
  if (!groups.includes(args.group)) throw Error('Unknown group. Refresh groups.');
  if (args.mode==='tools') return {name,args};
  const key=string(args.tool,'tool');
  const target=key.startsWith('wincmux_')?key:'wincmux_'+key;
  if (target===name||byName.get(target)?.group!==args.group) throw Error('Tool does not belong to this group');
  if (args.mode==='describe') return {name,args:{...args,tool:target}};
  return {name:target,args:args.arguments===undefined?{}:args.arguments,group:args.group};
}
function directory(args,settings) {
  if (args.mode==='guide') return {version,instructions:fs.readFileSync(path.join(__dirname,'skills/wincmux-mode/SKILL.md'),'utf8')};
  const rows=registry.filter(r=>r.name!=='wincmux_mode');
  if (args.mode==='describe') {
    const row=byName.get(args.tool);
    const spec=help({tool:args.tool});
    const example={name:'wincmux_mode',arguments:{mode:'run',group:row.group,tool:row.name,arguments:spec.example.arguments}};
    return {...spec,example,group:row.group,enabled:allowed(row,settings)};
  }
  if (args.mode==='tools') return {group:args.group,tools:rows.filter(r=>r.group===args.group).map(row=>({
    ...row,enabled:allowed(row,settings),read_only:tools.find(t=>t.name===row.name).annotations.readOnlyHint
  }))};
  return {version,refresh_seconds:30,groups:groups.map(group=>{
    const items=rows.filter(r=>r.group===group);
    return {group,enabled:!settings.disabled?.includes(group),count:items.length,available:items.filter(r=>allowed(r,settings)).length};
  })};
}

const workspacePathKey = value => path.resolve(value).replace(/^\\\\\?\\/, '').toLocaleLowerCase();
async function resolveWorkspace(args) {
  if (!args.workspace_id && !args.workspace) throw Error('workspace_id or workspace name/path is required');
  const workspaces = (await coreCall('workspace.list')).workspaces;
  const query = String(args.workspace_id ?? args.workspace).trim().toLocaleLowerCase();
  const matches = workspaces.filter(item => args.workspace_id
    ? item.id === query
    : item.name.toLocaleLowerCase() === query || workspacePathKey(item.path) === workspacePathKey(args.workspace));
  if (!matches.length) throw Error(`workspace not found: ${args.workspace_id ?? args.workspace}`);
  if (matches.length > 1) throw Error(`workspace name is ambiguous; specify its full folder path: ${args.workspace}`);
  return matches[0];
}

function coreCall(method, params = {}, endpoint = pipe, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let done = false, buffer = '';
    const timer = setTimeout(() => finish(Error(`WinCMux timed out: ${method}`)), timeout);
    function finish(error, result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      error ? reject(error) : resolve(result);
    }
    socket.setEncoding('utf8');
    socket.on('error', error => finish(Error(`Cannot connect to WinCMux (${endpoint}): ${error.message}`)));
    socket.on('connect', () => socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n'));
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 16 * 1024 * 1024) return finish(Error('WinCMux RPC response is too large'));
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      try {
        const message = JSON.parse(buffer.slice(0, end));
        if (message.id !== 1) return finish(Error('Unexpected WinCMux RPC response'));
        if (message.error) return finish(Error(message.error.message || 'WinCMux RPC error'));
        finish(null, message.result);
      } catch (error) { finish(error); }
    });
    socket.on('end', () => finish(Error('WinCMux core closed the connection')));
  });
}

function captureExecutable() {
  const candidates = [
    process.env.WINCMUX_CAPTURE_EXE,
    path.resolve(__dirname, '../wincmux-capture.exe'),
    path.resolve(__dirname, '../../wincmux-capture.exe'),
    path.resolve(__dirname, '../../apps/desktop-tauri/src-tauri/target/release/wincmux-capture.exe'),
    path.resolve(__dirname, '../../apps/desktop-tauri/src-tauri/target/debug/wincmux-capture.exe'),
  ];
  const executable = candidates.find(candidate => candidate && fs.existsSync(candidate));
  if (!executable) throw Error('wincmux-capture.exe is missing; build the WinCMux runtime or set WINCMUX_CAPTURE_EXE');
  return executable;
}

function captureWindow(args) {
  return new Promise((resolve, reject) => {
    const command = args.pid === undefined ? [] : ['--pid', String(args.pid)];
    execFile(captureExecutable(), command, { windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) return reject(Error((stderr || error.message).trim()));
      try { resolve(JSON.parse(stdout)); } catch (parseError) { reject(parseError); }
    });
  });
}

async function skillCall(args, params) {
  if (['library-list','library-document'].includes(params.operation) && !args.workspace_id && !args.workspace)
    return coreCall('workspace.skills',{workspace_id:'library',args:params},pipe+'-skills',105000);
  const id = args.workspace_id;
  const workspace_id = typeof id === 'string' && /^remote:(ssh|docker):/.test(id)
    ? id : (await resolveWorkspace(args)).id;
  return coreCall('workspace.skills', { workspace_id, args: params }, pipe + '-skills', 105000);
}

const environmentProfile = { id: 'environment', name: 'Environment account', blocked: null };

async function accountCatalog(workspace_id, provider) {
  const catalog = await coreCall('account.catalog.list', { workspace_id, provider }).catch(error => {
    const legacyCursor = provider === 'cursor-agent' && /unknown profile provider/i.test(error.message);
    if (!legacyCursor && !/unknown method|method not found|unsupported method/i.test(error.message)) throw error;
    return { profiles_loaded: false, catalog_supported: false, default_id: null, profiles: [] };
  });
  const environment = Object.hasOwn(catalog, 'environment_profile')
    ? (catalog.environment_profile ? { ...environmentProfile, name: catalog.environment_profile } : null)
    : environmentProfile;
  return {
    profiles_loaded: catalog.profiles_loaded,
    catalog_supported: catalog.catalog_supported !== false,
    default_id: catalog.default_id ?? (environment && (catalog.profiles_loaded || catalog.catalog_supported === false) ? environment.id : null),
    profiles: environment ? [...catalog.profiles, environment] : catalog.profiles,
  };
}

async function profileStatus(provider, profile, check = true) {
  let auth_state = profile.blocked ? 'blocked' : 'not_checked';
  if (!profile.blocked && check) {
    const account_profiles = profile.id === 'environment' ? {} : { [provider]: profile.id };
    const status = await coreCall('account.status', { tool: provider, account_profiles }, pipe, 14000).catch(() => null);
    auth_state = status?.authenticated === true ? 'signed_in'
      : ['signed_out', 'cli_missing'].includes(status?.state) ? status.state : 'unknown';
  }
  const usable = auth_state === 'signed_in' ? true : ['blocked', 'signed_out', 'cli_missing'].includes(auth_state) ? false : null;
  return { ...profile, auth_state, usable };
}

function availableProfiles(profiles) {
  return profiles.filter(p => p.usable === true).map(p => ({
    name: String(p.name).replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,80), profile_id:p.id
  }));
}

async function profileRecovery(workspace_id, provider, catalog, excluded, settings) {
  if (!allowed(byName.get('wincmux_list_account_profiles'), settings)) {
    return 'WinCMux에서 선택한 계정의 로그인을 확인하세요. MCP 프로필 조회가 꺼져 있습니다.';
  }
  const list = 'wincmux_list_account_profiles ' + JSON.stringify({workspace_id, provider, check_auth:true});
  // Keep recovery bounded even when the CLI is offline. The list tool checks all profiles.
  const candidates = catalog.profiles.filter(p => p.id !== excluded && !p.blocked)
    .sort((a,b) => Number(b.id === catalog.default_id) - Number(a.id === catalog.default_id)).slice(0,4);
  const checked = await Promise.all(candidates.map(p => profileStatus(provider, p)));
  const choices = availableProfiles(checked);
  const hint = choices.length
    ? '로그인이 확인된 프로필 ' + JSON.stringify(choices) + '\n사용할 계정을 선택한 뒤 같은 요청에 profile_id를 지정해 다시 시도하세요. 기존 대화는 선택한 계정에서 다시 확인하세요.'
    : '조회한 후보 중 로그인이 확인된 다른 프로필이 없습니다. 전체 목록을 조회하거나 WinCMux에서 계정 로그인을 확인하세요.';
  return hint + '\n전체 프로필 조회(history) ' + list;
}

async function launchProfile(workspace_id, agent, requested, settings) {
  checkTerminalAgent(agent);
  if (requested !== undefined) string(requested, 'profile_id');
  if (agent === 'gemini' || agent === 'cursor-agent') {
    const status = await coreCall('agent.launch_status', { provider: agent });
    if (!status.installed) throw Error(agent + ' not found on PATH. Install from WinCMux or PowerShell: ' + status.command);
  }
  if (!profileAgents.includes(agent)) {
    if (requested !== undefined) throw Error('profile_id requires a profile-enabled agent');
    return null;
  }
  const catalog = await accountCatalog(workspace_id, agent);
  const selected = requested ?? catalog.default_id;
  const profile = catalog.profiles.find(row => row.id === selected)
    ?? (selected == null && catalog.profiles_loaded ? environmentProfile : null);
  if (!profile && !catalog.catalog_supported) throw Error('This core supports only the environment account for ' + agent);
  if (!profile && !catalog.profiles_loaded) throw Error('Account profiles have not loaded. Open the WinCMux main window and retry.');
  if (!profile) throw Error('Account profile is unavailable.\n' +
    await profileRecovery(workspace_id, agent, catalog, selected, settings));
  // Explicit environment launches still allow interactive sign-in, including on older cores.
  const interactive = profile.id === 'environment' &&
    (requested === 'environment' || !catalog.profiles.some(p => p.id !== 'environment' && !p.blocked));
  const status = await profileStatus(agent, profile, !interactive);
  if (status.usable === false) {
    throw Error(`Account profile ${JSON.stringify(profile.name)} cannot launch ${agent}: ${profile.blocked ?? status.auth_state}.\n` +
      await profileRecovery(workspace_id, agent, catalog, selected, settings));
  }
  return { ...status, source: requested ? 'explicit' : catalog.default_id && catalog.profiles_loaded ? 'workspace_default' : 'legacy_environment' };
}

function accountParams(agent, profile) {
  return profile && profile.id !== 'environment' ? { account_profiles: { [agent]: profile.id } } : {};
}

async function resumeSuffix(workspace, agent, profile, id) {
  if (id === undefined) return '';
  const flag = catalog.find(p => p.id === agent)?.resume;
  if (!flag || typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))
    throw Error('Invalid conversation_id or unsupported agent');
  const row = await coreCall('conversation.resolve', {
    workspace_id: workspace.id, provider: agent, id, include_children: false, ...accountParams(agent, profile)
  });
  if (row.provider !== agent || row.id !== id.toLowerCase() || !row.cwd_exists ||
      workspacePathKey(row.cwd) !== workspacePathKey(workspace.path)) throw Error('Conversation does not match this workspace');
  return ' ' + flag + ' ' + id;
}

async function skillInfo(args) {
  const library = args.inventory==='library' || (!args.inventory && !args.workspace && !args.workspace_id);
  if (args.agent && !skillFolders.includes(args.agent)) throw Error('Invalid agent folder.');
  const listed = await skillCall(args,{operation:library?'library-list':'list',include_descriptions:true});
  const items = listed.items.filter(item=>!args.agent || args.agent===item.agent);
  if (args.skill_name===undefined) return {...listed,items};
  const name = string(args.skill_name,'skill_name').trim();
  const matches = items.filter(item=>item.skill.name===name);
  if (!matches.length) throw Error('Skill not found: '+name+'. Check inventory and workspace_id with wincmux_list_skills.');
  if (matches.length>1) return {name,choose_agent:matches.map(item=>item.agent),message:'Specify agent to choose the installed copy.'};
  const item = matches[0];
  const doc = await skillCall(library ? args : {workspace_id:listed.workspace_id},
    library ? {operation:'library-document',name} : {operation:'read-installed',agent:item.agent,name});
  return {workspace_id:listed.workspace_id,inventory:library?'library':'workspace',...item,
    document:'SKILL.md',instructions:doc.text};
}

function help(args) {
  if (args.skill_name!==undefined) return skillInfo(args);
  if (args.tool===undefined) return {
    version, tools:tools.map(t=>({name:t.name,description:t.description,read_only:t.annotations.readOnlyHint})),
    examples:[{tool:'upload_images'},{skill_name:'demo',inventory:'library'},{workspace_id:'<workspace_id>',skill_name:'demo'}]
  };
  const key=string(args.tool,'tool').trim();
  const spec=tools.find(t=>t.name===key || t.name==='wincmux_'+key);
  if (!spec) return skillInfo({...args,skill_name:key});
  const schema=spec.inputSchema;
  const example=Object.fromEntries((schema.required||[]).map(field=>{
    const prop=schema.properties[field];
    return [field,prop.enum?.[0] ?? (prop.type==='integer' ? prop.minimum??1 : '<'+field+'>')];
  }));
  if (spec.name==='wincmux_move_window') example.target_window_id='<other_window_id>';
  if (spec.name==='wincmux_upload_images') Object.assign(example,{
    images:[{path:'C:\\Screenshots\\example.png'}],question:'표시한 부분을 설명해 주세요.',delivery:'insert'
  });
  if (spec.name==='wincmux_mode') example.mode='groups';
  if (spec.name==='wincmux_close_windows') example.window_ids=['<window_id>'];
  if (spec.name==='wincmux_list_terminals') example.scope='all';
  if (spec.name==='wincmux_get_task_status') example.task_id='<task_id>';
  if (spec.name.includes('skill')) example.workspace_id='<workspace_id>';
  return {...spec,example:{name:spec.name,arguments:example}};
}

async function uploadImages(args) {
  const target = Object.fromEntries(['workspace_id','pane_id','session_id'].map(key=>[key,string(args[key],key)]));
  const { images, question = '', delivery = 'save' } = args;
  if (!Array.isArray(images) || !images.length || images.length>16) throw Error('Choose 1 to 16 images.');
  if (!['save','insert','submit'].includes(delivery) || typeof question!=='string' || (question && delivery==='save'))
    throw Error('Use insert or submit with a question.');
  checkPromptSize(question);
  let remaining = 20*1024*1024;
  const payload = [];
  for (const item of images) {
    if (!item || (item.path===undefined)===(item.data_url===undefined)) throw Error('Provide either path or data_url per image.');
    let dataUrl = item.data_url;
    if (item.path!==undefined) {
      const file = string(item.path,'path');
      if (!path.isAbsolute(file) || (process.platform==='win32' && !/^[a-z]:[\\/]/i.test(file))) throw Error('Use an absolute local image path.');
      const ext = path.extname(file).slice(1).toLowerCase();
      if (!['png','jpg','jpeg','gif','webp'].includes(ext)) throw Error('Unsupported image format.');
      const stat = await fs.promises.lstat(file);
      if (!stat.isFile() || stat.size>remaining) throw Error('Choose regular images up to 20 MiB total.');
      const data = await fs.promises.readFile(file);
      dataUrl = 'data:image/'+(ext==='jpg'?'jpeg':ext)+';base64,'+data.toString('base64');
    }
    if (typeof dataUrl!=='string' || !/^data:image\/(png|jpeg|gif|webp);base64,/.test(dataUrl)) throw Error('Invalid image data URL.');
    remaining -= Buffer.byteLength(dataUrl.slice(dataUrl.indexOf(',')+1),'base64');
    if (remaining<0) throw Error('Images exceed 20 MiB.');
    const title = item.title ?? (item.path ? path.basename(item.path) : 'Image '+(payload.length+1));
    if (typeof title!=='string' || !title.trim() || title.length>120) throw Error('Use an image title of 1–120 characters.');
    payload.push({title,dataUrl});
  }
  if (pendingInput.has(target.session_id)) throw Error('Terminal submission in progress');
  pendingInput.add(target.session_id);
  try {
    return await coreCall('pane.images',{...target,images:payload,question,delivery},pipe+'-images',180000);
  } finally { pendingInput.delete(target.session_id); }
}

function windows(op, fields={}) {
  return coreCall('workspace.windows',{op,...fields},pipe+'-windows',op==='list'?3000:130000);
}
async function inventory() {
  try { return (await windows('list')).windows; }
  catch (error) {
    if (/ENOENT|ECONNREFUSED/i.test(error.message)) return null;
    throw error;
  }
}
async function annotate(result) {
  const rows=await inventory();
  result.window_inventory_available=!!rows;
  if (!rows) return result;
  for (const ws of result.workspaces) {
    const owned=rows.filter(w=>w.workspace_id===(ws.workspace_id??ws.id));
    ws.window_ids=owned.map(w=>w.window_id);
    ws.window_count=owned.length;
    if (ws.summary) ws.summary.window_count=owned.length;
    const bySession=new Map(owned.flatMap(w=>w.panes.map(p=>[p.session_id,{w,p}])));
    for (const row of [...(ws.panes||[]),...(ws.sessions||[])]) {
      const owner=bySession.get(row.session_id);
      const win=owner && (!row.pane_id||owner.p.pane_id===row.pane_id) ? owner.w : null;
      row.window_id=win?.window_id??null;
      row.window_number=win?.window_number??null;
    }
  }
  return result;
}
async function sessionOwner(args) {
  const rows=await inventory();
  const win=rows?.find(w=>w.panes.some(p=>p.session_id===args.session_id));
  if (args.window_id!==undefined && string(args.window_id,'window_id')!==win?.window_id)
    throw Error('Session is outside the requested window. Refresh list_windows.');
  if (!win) return rows ? {window_id:null} : {};
  const pane=win.panes.find(p=>p.session_id===args.session_id);
  return {window_id:win.window_id,window_number:win.window_number,workspace_id:win.workspace_id,pane_id:pane.pane_id};
}
async function closeWindows(args) {
  const workspace_id=string(args.workspace_id,'workspace_id');
  const ids=args.window_ids;
  if (!Array.isArray(ids)||!ids.length||ids.length>64||new Set(ids).size!==ids.length)
    throw Error('Provide 1..64 distinct window_ids');
  const rows=(await windows('list',{workspace_id})).windows;
  const selected=ids.map(id=>rows.find(w=>w.window_id===id));
  if (selected.includes(undefined)) throw Error('Invalid window selection for this workspace. Refresh list_windows.');
  const results=[];
  for (const {window_id,generation} of selected) {
    try {
      const settings=await settingsNow();
      if (!settings.enabled||!allowed(byName.get('wincmux_close_windows'),settings)) throw Error('Batch close turned off');
      results.push(await windows('return',{window_id,generation}));
    }
    catch (e) { results.push({window_id,ok:false,error:e.message}); }
  }
  return {workspace_id,ok:results.every(r=>r.ok),closed_count:results.filter(r=>r.ok).length,results};
}

async function dispatchTool(name, args = {}, resolvedProfile) {
  if (!args || Array.isArray(args) || typeof args !== 'object') throw Error('arguments must be an object');
  const settings=await settingsNow();
  if (!settings.enabled && name !== 'wincmux_status') throw Error('WinCMux MCP is turned off in the app settings');
  if (!allowed(byName.get(name),settings)) throw Error('MCP group or tool is turned off in WinCMux');
  switch (name) {
    case 'wincmux_mode': return directory(args,settings);
    case 'wincmux_list_windows': return windows('list',args.workspace_id===undefined?{}:{workspace_id:string(args.workspace_id,'workspace_id')});
    case 'wincmux_create_window': {
      const mode=args.mode===undefined?'empty':args.mode;
      const fields={workspace_id:string(args.workspace_id,'workspace_id'),mode};
      if (args.group_name!==undefined) fields.group_name=string(args.group_name,'group_name');
      if (mode==='pane') {
        fields.pane_id=string(args.pane_id,'pane_id');
        fields.session_id=string(args.session_id,'session_id');
      } else if (args.pane_id!==undefined||args.session_id!==undefined) throw Error('Use mode=pane with pane_id and session_id');
      return windows('create',fields);
    }
    case 'wincmux_close_windows': return closeWindows(args);
    case 'wincmux_close_window':
    case 'wincmux_focus_window':
    case 'wincmux_move_window': {
      const fields={window_id:string(args.window_id,'window_id'),generation:args.generation};
      if (name==='wincmux_move_window') return windows('move',{...fields,target_window_id:string(args.target_window_id,'target_window_id')});
      if (name==='wincmux_focus_window') return windows('focus',{...fields,pane_id:args.pane_id===undefined?undefined:string(args.pane_id,'pane_id')});
      const action=args.action===undefined?'return':args.action;
      if (!['return','background'].includes(action)) throw Error('Invalid close action');
      return windows(action,fields);
    }
    case 'wincmux_help': {
      const key=args.tool;
      if ((args.skill_name!==undefined || (key!==undefined&&!byName.has(key)&&!byName.has('wincmux_'+key))) &&
          !allowed(byName.get('wincmux_list_skills'),settings)) throw Error('MCP skills are turned off');
      const result=await help(args);
      if (result.tools) result.tools=result.tools.filter(t=>allowed(byName.get(t.name),settings));
      return result;
    }
    case 'wincmux_status': return settings.enabled
      ? { ...(await coreCall('runtime.info')), mcp_enabled: true, development_folder: settings.development_folder ?? null }
      : { mcp_enabled: false, transport: 'stdio' };
    case 'wincmux_list_workspaces': return annotate(await coreCall('workspace.list'));
    case 'wincmux_codegraph_lookup': {
      const target=string(args.target,'target');
      const symbol=string(args.symbol,'symbol').trim();
      const op=args.kind ?? 'query';
      if (!['query','callers','impact'].includes(op) || !allowed(byName.get('wincmux_codegraph_'+op),settings))
        throw Error('Invalid or disabled search operation.');
      if (symbol.startsWith('-') || symbol.length>256 || /[\x00-\x1f\x7f]/.test(symbol)) throw Error('Invalid symbol.');
      let workspace_id=target;
      if (path.isAbsolute(target)) {
        const rows=(await coreCall('workspace.list')).workspaces;
        const matches=rows.filter(w=>w.path && workspacePathKey(w.path)===workspacePathKey(target));
        if(matches.length!==1) return {available:false,reason:matches.length?'ambiguous_workspace':'workspace_not_found'};
        workspace_id=matches[0].id;
      }
      const started=performance.now();
      const answer=await coreCall('workspace.codegraph',{workspace_id,op,symbol,lookup:true,client:searchClient},pipe+'-codegraph',65000);
      return {...answer,elapsed_ms:Math.round(performance.now()-started)};
    }
    case 'wincmux_codegraph_status':
    case 'wincmux_codegraph_sync':
    case 'wincmux_codegraph_query':
    case 'wincmux_codegraph_callers':
    case 'wincmux_codegraph_impact': {
      const op=name.slice('wincmux_codegraph_'.length);
      const workspace_id=string(args.workspace_id,'workspace_id');
      const symbol=['sync','status'].includes(op)?undefined:string(args.symbol,'symbol');
      return coreCall('workspace.codegraph',{workspace_id,op,symbol,client:searchClient},pipe+'-codegraph',65000);
    }
    case 'wincmux_list_sent_inputs': {
      const workspace_id = string(args.workspace_id, 'workspace_id');
      const offset = Number.isSafeInteger(args.offset) ? Math.max(0, Math.min(10000, args.offset)) : 0;
      const withStatus = flag(args.include_status, 'include_status');
      const result = await coreCall('input_history.groups', {
        workspace_id, session_id: args.session_id, query: args.query?.slice(0, 300),
        entries_mode: true, offset, ...(withStatus ? { include_status: true } : {})
      });
      return { workspace_id, total: result.total, items: result.items.map(row => ({
        id: row.id, session_id: row.session_id, conversation_id: row.conversation_id,
        pane_name: row.pane_name, provider: row.provider, sent_at: row.sent_at, preview: row.preview,
        ...(withStatus ? { task_id: row.task_id ?? null, state: taskStates.includes(row.state) ? row.state : null,
          updated_at: Number.isSafeInteger(row.updated_at) ? row.updated_at : null } : {})
      })), next_offset: result.next ? offset + result.items.length : null };
    }
    case 'wincmux_get_task_status': {
      const hasTask = args.task_id !== undefined, hasEntry = args.entry_id !== undefined;
      if (hasTask === hasEntry) throw Error('Pass exactly one of task_id or entry_id.');
      if (hasEntry && (!Number.isSafeInteger(args.entry_id) || args.entry_id < 1)) throw Error('entry_id must be a positive integer');
      if (hasTask && (typeof args.task_id !== 'string' || !args.task_id.trim() || args.task_id.length > 200)) throw Error('task_id is required');
      const withChanges = flag(args.include_changes, 'include_changes');
      // task_status rejects hidden and foreign requests before any change lookup.
      const found = await taskStatus({ workspace_id: string(args.workspace_id, 'workspace_id'),
        ...(hasTask ? { task_id: args.task_id } : { entry_id: args.entry_id }),
        include_excerpt: flag(args.include_excerpt, 'include_excerpt') });
      return withChanges ? { ...found, changes: await taskChanges(args.workspace_id, found.entry_id) } : found;
    }
    case 'wincmux_jump_to_sent_input': {
      if (!Number.isSafeInteger(args.entry_id) || args.entry_id < 1) throw Error('Select a positive entry_id from wincmux_list_sent_inputs.');
      try {
        return await coreCall('input_history.jump', { workspace_id: string(args.workspace_id, 'workspace_id'), entry_id: args.entry_id });
      } catch (error) {
        if (/method not found/i.test(error.message)) throw Error('Update the running WinCMux app and core to 0.2.265 or later to jump to sent input.');
        throw error;
      }
    }
    case 'wincmux_list_skills':
      return skillInfo(args);
    case 'wincmux_list_skill_groups':
      return skillCall(args, {operation:'group-list'});
    case 'wincmux_apply_skill_group':
      if (!['claude','codex','cursor','both'].includes(args.provider)) throw Error('invalid provider');
      return skillCall(args, {operation:'group-apply', missing_only:true, compare_skipped:true, group_id:string(args.group_id,'group_id'),
        group_revision:string(args.group_revision,'group_revision'), provider:args.provider});
    case 'wincmux_preview_skills':
      return skillCall(args, { operation: 'preview', source: string(args.source, 'source') });
    case 'wincmux_apply_all_skills':
      if (!['claude','codex','cursor','both'].includes(args.provider)) throw Error('invalid provider');
      return skillCall(args, { operation:'apply-all', approved_bytes:args.approved_bytes, source:string(args.source,'source'),
        revision:string(args.revision,'revision'), provider:args.provider });
    case 'wincmux_check_skill_update':
    case 'wincmux_apply_skill': {
      const check = name === 'wincmux_check_skill_update';
      if (typeof args.folder !== 'string') throw Error('folder is required');
      if (!(check ? ['claude','codex','cursor'] : ['claude','codex','cursor','both']).includes(args.provider)) throw Error('invalid provider');
      const previous = check || args.previous !== undefined ? string(args.previous,'previous') : undefined;
      return skillCall(args, { operation: check ? 'check' : 'apply', approved_bytes:args.approved_bytes, source: string(args.source,'source'),
        name: string(args.name,'name'), folder: args.folder, provider: args.provider, previous,
        revision: check ? undefined : string(args.revision,'revision') });
    }
    case 'wincmux_share_installed_skill':
      if (!skillFolders.includes(args.agent)) throw Error('invalid agent folder');
      return skillCall(args, { operation:'share-installed', agent:args.agent, name:string(args.name,'name'),
        revision:args.revision, library_previous:args.library_previous, library_incoming:args.library_incoming });
    case 'wincmux_remove_skill':
      if (!skillFolders.includes(args.agent)) throw Error('invalid agent folder');
      return skillCall(args, { operation:'remove', agent:args.agent, name:string(args.name,'name'),
        previous:args.previous === undefined ? undefined : string(args.previous,'previous') });
    case 'wincmux_create_workspace': {
      const name = string(args.name, 'name').trim();
      let folder = args.path;
      if (folder === undefined) {
        if (!settings.development_folder) throw Error('configure the MCP development folder in the updated WinCMux app');
        if (name === '.' || name === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name))
          throw Error('name cannot be used as a folder name');
        const root = path.resolve(settings.development_folder);
        folder = path.resolve(root, name);
        if (path.dirname(folder).toLocaleLowerCase() !== root.toLocaleLowerCase()) throw Error('folder must stay inside the MCP development folder');
        fs.mkdirSync(folder, { recursive: true });
      } else {
        folder = string(folder, 'path');
      }
      const existing = (await coreCall('workspace.list')).workspaces.find(item => workspacePathKey(item.path) === workspacePathKey(folder));
      if (existing) return { workspace: existing, reused: true };
      return coreCall('workspace.create', { name, path: folder, backend: 'custom' });
    }
    case 'wincmux_list_groups': {
      const workspace = await resolveWorkspace(args);
      const workspace_id = workspace.id;
      const [groups, assignments] = await Promise.all([
        coreCall('group.list', { workspace_id }), coreCall('session.group.list', { workspace_id })
      ]);
      return { workspace_id, workspace_name: workspace.name, groups: groups.groups, assignments: assignments.bindings };
    }
    case 'wincmux_create_group': {
      const workspace = await resolveWorkspace(args);
      const workspace_id = workspace.id;
      const name = string(args.name, 'name').trim();
      if (name.length > 32) throw Error('name must be at most 32 characters');
      if (args.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(args.color)) throw Error('color must be #RRGGBB');
      return { ...(await coreCall('group.create', { workspace_id, name, ...(args.color ? { color: args.color } : {}) })), workspace_id, workspace_name: workspace.name };
    }
    case 'wincmux_rename_group':
    case 'wincmux_delete_group': {
      const workspace = await resolveWorkspace(args);
      const workspace_id = workspace.id;
      const group_id = string(args.group_id, 'group_id');
      const groups = (await coreCall('group.list', { workspace_id })).groups;
      const group = groups.find(item => item.id === group_id);
      if (!group) throw Error('group_id not found in workspace');
      if (group.name === 'Default') throw Error('Default group cannot be modified');
      if (name === 'wincmux_rename_group') {
        const newName = string(args.name, 'name').trim();
        if (newName.length > 32) throw Error('name must be at most 32 characters');
        await coreCall('group.rename', { group_id, name: newName });
        return { ok: true, workspace_id, workspace_name: workspace.name, group_id, name: newName };
      }
      if (args.move_to_group_id !== undefined &&
          (!groups.some(item => item.id === args.move_to_group_id) || args.move_to_group_id === group_id))
        throw Error('move_to_group_id must be another group in workspace');
      const move_to_group_id = args.move_to_group_id ?? groups.find(item => item.name === 'Default')?.id;
      await coreCall('group.delete', { group_id, ...(move_to_group_id ? { move_to_group_id } : {}) });
      return { ok: true, workspace_id, workspace_name: workspace.name, group_id, move_to_group_id: move_to_group_id ?? null };
    }
    case 'wincmux_list_terminals': {
      const scope = args.scope || (args.workspace_id?.startsWith("remote:") ? "remote" : "local");
      if (!["local","remote","all"].includes(scope)) throw Error("invalid terminal inventory scope");
      const remote = scope === "local" ? [] : (await coreCall("team.remote.list")).workspaces;
      const matches = remote.map(ws=>({...ws,panes:(ws.panes||[]).map(({result,...pane})=>pane)})).filter(row=>(!args.workspace_id || row.workspace_id===args.workspace_id) && (!args.workspace || row.workspace_name===args.workspace));
      if (scope === "remote" || args.workspace_id?.startsWith("remote:")) return annotate({workspaces:matches});
      const workspaces = (await coreCall('workspace.list')).workspaces;
      const chosen = args.workspace_id || args.workspace ? (matches.length && !workspaces.some(ws=>ws.name===args.workspace || ws.path===args.workspace || ws.id===args.workspace_id) ? [] : [await resolveWorkspace(args)]) : workspaces;
      // Work excerpts belong to explicit history tools, not routine inventory.
      const agents = (await coreCall('agent.list')).items.map(
        ({work_request,work_reply,work_excerpt,status_message,...status})=>status
      );
      const result = await Promise.all(chosen.map(async workspace => {
        const [sessions, bindings, layout, groups, groupBindings] = await Promise.all([
          coreCall('session.list', { workspace_id: workspace.id }),
          coreCall('pane.session.bindings', { workspace_id: workspace.id }),
          coreCall('layout.list', { workspace_id: workspace.id }),
          coreCall('group.list', { workspace_id: workspace.id }),
          coreCall('session.group.list', { workspace_id: workspace.id }),
        ]);
        const bySession = new Map(sessions.sessions.map(session => [session.id, session]));
        const byPane = new Map(bindings.bindings.map(binding => [binding.pane_id, binding.session_id]));
        const byAgent = new Map(agents.map(agent => [agent.session_id, agent]));
        const byGroup = new Map(groups.groups.map(group => [group.id, group.name]));
        const groupBySession = new Map(groupBindings.bindings.map(binding => [binding.session_id, binding.group_id]));
        const groupFields = session => {
          const group_id = session ? groupBySession.get(session.id) ?? null : null;
          return { group_id, group_name: byGroup.get(group_id) ?? null };
        };
        const running = sessions.sessions.filter(session => session.status === 'running');
        const currentAgents = running.map(session => byAgent.get(session.id)).filter(Boolean);
        return {
          workspace_id: workspace.id, workspace_name: workspace.name,
          summary: { open: running.length,
            working: currentAgents.filter(agent => agent.state === 'working' && agent.hook?.last_event !== 'SessionEnd').length,
            completed: currentAgents.filter(agent => agent.completed_at_ms || agent.state === 'done').length },
          groups: groups.groups,
          panes: layout.panes.filter(pane => typeof pane === 'string' || !pane.split).map(pane => {
            const id = typeof pane === 'string' ? pane : pane.pane_id;
            const session = bySession.get(byPane.get(id));
            return { pane_id: id, workspace_name: workspace.name, is_focused: pane.is_focused === true,
              session_id: session?.id ?? null, status: session?.status ?? 'empty',
              command: session?.spawn_cmd ?? null, agent: session ? byAgent.get(session.id) ?? null : null,
              ...groupFields(session) };
          }),
          sessions: running.map(session => ({
            session_id: session.id, workspace_name: workspace.name, command: session.spawn_cmd, cwd: session.spawn_cwd,
            agent: byAgent.get(session.id) ?? null, ...groupFields(session),
          })),
        };
      }));
      return annotate({ workspaces: [...result,...matches] });
    }
    case 'wincmux_split_pane': {
      const workspace = await resolveWorkspace(args);
      const workspace_id = workspace.id;
      const pane_id = string(args.pane_id, 'pane_id');
      if (!['horizontal', 'vertical'].includes(args.direction)) throw Error('invalid direction');
      const layout = await coreCall('layout.list', { workspace_id });
      if (!layout.panes.some(pane => pane.pane_id === pane_id && !pane.split)) throw Error('pane_id is not a terminal pane');
      if ((await inventory())?.some(w=>w.workspace_id===workspace_id && w.panes.some(p=>p.pane_id===pane_id)))
        throw Error('Return this pane from its detached window before splitting.');
      const result = await coreCall('layout.split', { workspace_id, pane_id, direction: args.direction });
      return { workspace_id, workspace_name: workspace.name, original_pane_id: pane_id, first_pane_id: result.pane_ids[0], second_pane_id: result.pane_ids[1] };
    }
    case 'wincmux_focus_pane': {
      const workspace = args.workspace_id?.startsWith('remote:') ? {id:args.workspace_id} : await resolveWorkspace(args);
      const workspace_id = workspace.id;
      const pane_id = string(args.pane_id, 'pane_id');
      const owner=(await inventory())?.find(w=>w.workspace_id===workspace_id && w.panes.some(p=>p.pane_id===pane_id));
      if (owner) {
        await dispatchTool('wincmux_focus_window',{window_id:owner.window_id,generation:owner.generation,pane_id});
        return {ok:true,workspace_id,pane_id,window_id:owner.window_id};
      }
      if (workspace_id.startsWith('remote:')) throw Error('Choose a detached remote pane');
      const layout = await coreCall('layout.list', { workspace_id });
      if (!layout.panes.some(pane => pane.pane_id === pane_id && !pane.split)) throw Error('pane_id is not a terminal pane');
      await coreCall('layout.focus', { workspace_id, pane_id });
      return { ok: true, workspace_id, workspace_name: workspace.name, pane_id };
    }
    case 'wincmux_move_terminal_to_group': {
      const workspace = await resolveWorkspace(args);
      const workspace_id = workspace.id;
      const session_id = string(args.session_id, 'session_id');
      const group_id = string(args.group_id, 'group_id');
      await coreCall('session.group.set', { workspace_id, session_id, group_id });
      return { ok: true, workspace_id, workspace_name: workspace.name, session_id, group_id };
    }
    case 'wincmux_read_terminal': {
      const session_id = string(args.session_id, 'session_id');
      const max_bytes = args.max_bytes === undefined ? 4000 : args.max_bytes;
      if (!Number.isInteger(max_bytes) || max_bytes < 1 || max_bytes > 16000) throw Error('max_bytes must be 1..16000');
      const owner=await sessionOwner(args);
      let screen = null;
      try { screen = await coreCall('session.screen_text', { session_id }); }
      catch (error) {
        if (!/unknown|unsupported|method not found/i.test(error.message)) throw error;
      }
      const tail = await coreCall('session.tail', { session_id, max_bytes });
      return { ...owner, session_id, screen, recent_output: tail.output, end_offset: tail.end_offset };
    }
    case 'wincmux_list_account_profiles': {
      const workspace = await resolveWorkspace(args);
      const { provider, check_auth = true } = args;
      if (!profileAgents.includes(provider)) throw Error('invalid profile provider');
      if (typeof check_auth !== 'boolean') throw Error('check_auth must be boolean');
      const catalog = await accountCatalog(workspace.id, provider);
      const profiles = [];
      for (let i = 0; i < catalog.profiles.length; i += 4) {
        profiles.push(...await Promise.all(catalog.profiles.slice(i, i + 4).map(profile => profileStatus(provider, profile, check_auth))));
      }
      return { workspace_id: workspace.id, workspace_name: workspace.name, provider, ...catalog, profiles,
        available_profiles: check_auth ? availableProfiles(profiles) : null };
    }
    case 'wincmux_list_conversations': {
      const workspace_id = (await resolveWorkspace(args)).id;
      const agent = args.agent;
      if (!profileAgents.includes(agent)) throw Error('invalid conversation agent');
      const profile = await launchProfile(workspace_id, agent, args.profile_id, settings);
      const result = await coreCall('conversation.list', {
        workspace_id, include_children: false, refresh: true, ...accountParams(agent, profile)
      });
      const rows = result.items.filter(row => row.provider === agent);
      const items = rows.slice(0, 100).map(({ id, title, updated_at, cwd_exists }) => ({ id, title, updated_at, cwd_exists }));
      return { workspace_id, agent, profile_id: profile.id, items, truncated: rows.length > items.length, warnings: result.warnings };
    }
    case 'wincmux_start_terminal': {
      const workspace = await resolveWorkspace(args);
      const workspace_id = workspace.id;
      const agent = args.agent ?? 'powershell';
      checkTerminalAgent(agent);
      if (args.pane_id === undefined) {
        const groups = await coreCall('group.list', { workspace_id });
        const group_id = args.group_id ?? groups.groups.find(group => group.name === 'Default')?.id ?? groups.groups[0]?.id;
        if (!group_id) throw Error('workspace has no pane group');
        return dispatchTool('wincmux_start_group_terminal', { workspace_id, group_id, agent, profile_id: args.profile_id, conversation_id: args.conversation_id });
      }
      if (args.group_id !== undefined) {
        const group_id = string(args.group_id, 'group_id');
        const groups = await coreCall('group.list', { workspace_id });
        if (!groups.groups.some(group => group.id === group_id)) throw Error('group_id not found in workspace');
      }
      if (args.pane_id !== undefined) {
        const pane_id = string(args.pane_id, 'pane_id');
        const [layout, bindings, sessions] = await Promise.all([
          coreCall('layout.list', { workspace_id }), coreCall('pane.session.bindings', { workspace_id }),
          coreCall('session.list', { workspace_id }),
        ]);
        if (!layout.panes.some(pane => pane.pane_id === pane_id && !pane.split)) throw Error('pane_id is not an empty terminal pane');
        const bound = bindings.bindings.find(item => item.pane_id === pane_id);
        if (bound && sessions.sessions.some(session => session.id === bound.session_id && session.status === 'running'))
          throw Error('pane already has a running terminal');
      }
      const profile = resolvedProfile === undefined ? await launchProfile(workspace_id, agent, args.profile_id, settings) : resolvedProfile;
      const resume = await resumeSuffix(workspace, agent, profile, args.conversation_id);
      const hook_registration = agent !== 'powershell'
        ? await coreCall('workspace.hooks.ensure', { workspace_id, provider: agent }) : null;
      const started = await coreCall('session.run', {
        workspace_id, cmd: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], cwd: workspace.path,
        ...accountParams(agent, profile)
      });
      const session_id = started.session.session_id;
      try {
        if (args.group_id !== undefined) {
          await coreCall('session.group.set', { workspace_id, session_id, group_id: args.group_id });
        }
        if (args.pane_id !== undefined) {
          await coreCall('pane.session.bind', { workspace_id, pane_id: args.pane_id, session_id });
        }
        if (agent !== 'powershell') {
          const command = agent === 'claude' ? (resume ? 'claude' + resume : `claude --session-id ${randomUUID()}`) : agent === 'codex'
            ? `if ((codex --help | Out-String).Contains('--no-daemon')) { codex --no-daemon${resume} } else { codex${resume} }`
            : agent === 'cursor-agent'
              ? `if (Get-Command cursor-agent.cmd -ErrorAction SilentlyContinue) { cursor-agent.cmd${resume} } else { cursor-agent${resume} }`
              : agent;
          if (args.window_id!==undefined) await sessionOwner(args);
          await coreCall('session.write', { session_id, data: `${command}\r` });
        }
      } catch (error) {
        await coreCall('session.close', { session_id }).catch(() => {});
        throw error;
      }
      return { session_id, workspace_id, workspace_name: workspace.name, pane_id: args.pane_id ?? null, group_id: args.group_id ?? null, launched: agent, profile, hook_registration };
    }
    case 'wincmux_start_group_terminal': {
      const workspace_id = (await resolveWorkspace(args)).id;
      const group_id = string(args.group_id, 'group_id');
      const direction = args.direction ?? 'vertical';
      const agent = args.agent ?? 'powershell';
      if (!['horizontal', 'vertical'].includes(direction)) throw Error('invalid direction');
      checkTerminalAgent(agent);
      const listed = await dispatchTool('wincmux_list_terminals', { workspace_id });
      if (!listed.workspaces[0].groups.some(group => group.id === group_id)) throw Error('group_id not found in workspace');
      const profile = await launchProfile(workspace_id, agent, args.profile_id, settings);
      const panes = listed.workspaces[0].panes;
      const empty = panes.find(pane => pane.status !== 'running');
      let pane_id = empty?.pane_id;
      let split = null;
      if (!pane_id) {
        const source = panes.find(pane => pane.group_id === group_id) ?? panes.find(pane => pane.is_focused) ?? panes[0];
        if (!source) throw Error('workspace has no terminal pane');
        split = await dispatchTool('wincmux_split_pane', { workspace_id, pane_id: source.pane_id, direction });
        pane_id = split.second_pane_id;
      }
      try {
        const started = await dispatchTool('wincmux_start_terminal', { workspace_id, group_id, pane_id, agent, conversation_id: args.conversation_id }, profile);
        const focused = await coreCall('layout.focus', { workspace_id, pane_id }).then(() => true, () => false);
        return { ...started, split_from_pane_id: split?.original_pane_id ?? null, focused };
      } catch (error) {
        if (split) await coreCall('layout.close', { workspace_id, pane_id }).catch(() => {});
        throw error;
      }
    }
    case 'wincmux_upload_images': return uploadImages(args);
    case 'wincmux_terminal_input': {
      const session_id = string(args.session_id, 'session_id');
      if (typeof args.text !== 'string') throw Error('text must be a string');
      checkPromptSize(args.text);
      if (/[\x00-\x08\x0b-\x1f\x7f]/.test(args.text)) throw Error('text contains a terminal control character');
      if (args.enter !== undefined && typeof args.enter !== 'boolean') throw Error('enter must be boolean');
      let data = args.text;
      let paste = false;
      let screen;
      if (data) {
        try {
          screen = await coreCall('session.screen_text', { session_id });
          paste = screen.bracketed_paste === true;
        }
        catch (error) { if (!/unknown|unsupported|method not found/i.test(error.message)) throw error; }
        if (paste) data = `\x1b[200~${data}\x1b[201~`;
        else if (data.includes('\n')) throw Error('multiline input requires bracketed paste mode');
      }
      if (!data && !args.enter) throw Error('text or enter is required');
      if (pendingInput.has(session_id)) throw Error('Terminal submission in progress');
      let owner, history, written;
      pendingInput.add(session_id);
      try {
        const submit = args.enter === true && args.text.trim() !== '';
        const state = submit || (paste && args.enter) ? await agentState(session_id) : undefined;
        const agent = paste && args.enter ? await composerAgent(session_id, screen, state) : null;
        const separate = agent && Object.hasOwn(pasteEnter, agent.provider) ? agent : null;
        const provider = submit && (agent ? agent.provider : agentProvider(state));
        if (provider) history = { event_id: randomUUID(), prompt: args.text, provider };
        if (args.enter && !separate) data += '\r';
        owner=await sessionOwner(args);
        written = await coreCall('session.write', { session_id, data, ...(history && !separate ? { history } : {}) });
        if (separate) {
          const [label, delay] = pasteEnter[separate.provider];
          await new Promise(resolve => setTimeout(resolve, delay));
          if (!sameComposer(separate, await composerAgent(session_id)))
            throw Error(`${label} session changed after paste. Enter was not sent. Check the draft.`);
          written = await coreCall('session.write', { session_id, data: '\r', ...(history ? { history } : {}) });
        }
      } finally {
        pendingInput.delete(session_id);
      }
      return { ...owner, ok: true, session_id, entered: args.enter === true, bracketed_paste: paste,
        ...(history && written?.history_saved === true ? { task_id: history.event_id } : {}) };
    }
    case 'wincmux_press_key': {
      const session_id = string(args.session_id, 'session_id');
      const keys = { enter: '\r', escape: '\x1b', tab: '\t', ctrl_c: '\x03',
        up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', right: '\x1b[C' };
      if (!Object.hasOwn(keys, args.key)) throw Error('unsupported key');
      if (pendingInput.has(session_id)) throw Error('Terminal submission in progress');
      const owner=await sessionOwner(args);
      await coreCall('session.write', { session_id, data: keys[args.key] });
      return { ...owner, ok: true, session_id, key: args.key };
    }
    case 'wincmux_close_terminal': {
      const session_id = string(args.session_id, 'session_id');
      const owner=await sessionOwner(args);
      await coreCall('session.close', { session_id });
      return { ...owner, ok: true, session_id };
    }
    case 'wincmux_queue_followup': {
      const session_id = string(args.session_id, 'session_id');
      const prompt = string(args.prompt, 'prompt');
      checkPromptSize(prompt);
      const delivery_mode = args.delivery_mode ?? 'when_ready';
      if (!['when_ready', 'after_completion', 'at_time'].includes(delivery_mode)) throw Error('invalid delivery_mode');
      if (delivery_mode === 'at_time' && !Number.isInteger(args.due_at)) throw Error('due_at is required for at_time');
      const owner=await sessionOwner(args);
      const queued = await coreCall('followup.schedule', { session_id, prompt, delivery_mode,
        ...(delivery_mode === 'at_time' ? { due_at: args.due_at } : {}) });
      return { ...owner, ...queued, ...(typeof queued?.id === 'string' && queued.id ? { task_id: `followup:${queued.id}` } : {}) };
    }
    case 'wincmux_send_followup_now': return coreCall('followup.send_now', { id: string(args.id, 'id') });
    case 'wincmux_list_followups': {
      const withStatus = flag(args.include_status, 'include_status');
      const workspace = args.workspace_id || args.workspace ? await resolveWorkspace(args) : null;
      if (withStatus && !workspace) throw Error('include_status requires workspace_id or workspace');
      const listed = await coreCall('followup.list', {
        ...(args.session_id ? { session_id: string(args.session_id, 'session_id') } : {}),
        ...(workspace ? { workspace_id: workspace.id } : {})
      });
      const items = [];
      for (const [index, item] of (listed.items ?? []).entries()) {
        const task_id = `followup:${item.id}`;
        let status = {};
        if (withStatus && index < followupStatusLimit && item.workspace_id === workspace.id) {
          const found = await taskStatus({ workspace_id: workspace.id, task_id }).catch(error => {
            if (/^Task not found$/.test(error.message)) return null;
            throw error;
          });
          if (found) status = { state: found.state, delivery: found.delivery, updated_at: found.updated_at };
        }
        items.push({ ...item, task_id, ...status });
      }
      return { ...listed, items, ...(withStatus ? { status_limit: followupStatusLimit } : {}),
        ...(workspace ? { workspace_id: workspace.id, workspace_name: workspace.name } : {}) };
    }
    case 'wincmux_capture_window': {
      if (args.pid !== undefined && (!Number.isInteger(args.pid) || args.pid < 1)) throw Error('pid must be a positive integer');
      if (args.format !== undefined && !['image', 'base64'].includes(args.format)) throw Error('format must be image or base64');
      const capture = await captureWindow(args);
      if (args.format === 'base64') return capture;
      return { _image: capture };
    }
    default: throw Error(`unknown MCP tool: ${name}`);
  }
}

async function callTool(name, args = {}) {
  let outcome = 'success';
  let result;
  try {
    ({name,args}=route(name,args));
    result=await dispatchTool(name,args);
    if (result?.ok===false || result?.available===false) outcome='failed';
    return result;
  }
  catch (error) {
    outcome = /turned off/.test(error.message) ? 'blocked' : 'failed';
    throw error;
  } finally {
    if (tools.some(tool => tool.name === name)) {
      let workspace_id = result?.workspace_id ?? result?.workspace?.id ?? args?.workspace_id;
      if (!workspace_id && args?.workspace && outcome !== 'blocked') {
        workspace_id = await resolveWorkspace(args).then(workspace => workspace.id, () => null);
      }
      await coreCall('mcp.activity.record', { tool: name, outcome,
        ...(workspace_id ? { workspace_id } : {}),
        ...(args?.session_id ? { session_id: args.session_id } : {}),
        ...(name === 'wincmux_send_followup_now' && args?.id ? { followup_id: args.id } : {})
      }).catch(() => {});
    }
  }
}

function toolResult(value) {
  if (value?._image) {
    const { data, mime_type, ...metadata } = value._image;
    return { content: [{ type: 'image', data, mimeType: mime_type },
      { type: 'text', text: JSON.stringify(metadata) }] };
  }
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
}

// A stdio server serves one client. Self-reported names are for display only.
let searchClient = "other";
function clientFamily(name) {
  if (typeof name !== "string") return "other";
  if (/^claude(?:$|[-_ ])/i.test(name)) return "Claude";
  if (/^codex(?:$|[-_ ])/i.test(name)) return "Codex";
  if (/^cursor(?:$|[-_ ])/i.test(name)) return "Cursor";
  return "other";
}

async function handle(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string')
    return { error: { code: -32600, message: 'Invalid Request' } };
  if (!Object.hasOwn(message, 'id')) return null;
  switch (message.method) {
    case 'initialize':
      searchClient = clientFamily(message.params?.clientInfo?.name);
      return { result: {
      protocolVersion: '2025-11-25', capabilities: { tools: { listChanged: true } },
      serverInfo: { name: 'wincmux', version },
      instructions: 'Always use wincmux_mode: groups, tools with group, describe with group and tool, then run with group, tool and arguments. Refresh on changes and verify results. For symbol definitions, callers or impact in this project, use the wincmux-codegraph skill when registered and prefer the code_search group before scanning files. Make four separate wincmux_mode calls in order. Start with groups, discover the combined lookup via tools, inspect its inputs with describe, then run. Use results directly if unambiguous. Fall back to ordinary search only when unavailable or empty. Never enable a workspace on your own. Use list_windows for detached windows. Use list_terminals(scope=all) to select a live pane before upload_images. terminal_input sends immediately; queue_followup waits for readiness.'
    } };
    case 'ping': return { result: {} };
    case 'tools/list': {
      const settings=await settingsNow().catch(()=>({}));
      return { result:{tools:visible(settings)} };
    }
    case 'tools/call': {
      const name = message.params?.name;
      if (!tools.some(item => item.name === name)) return { error: { code: -32602, message: `Unknown tool: ${name}` } };
      try { return { result: toolResult(await callTool(name, message.params?.arguments ?? {})) }; }
      catch (error) { return { result: { content: [{ type: 'text', text: error.message }], isError: true } }; }
    }
    default: return { error: { code: -32601, message: 'Method not found' } };
  }
}

function start() {
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let last,checking=false;
  async function refresh() {
    if (checking) return;
    checking=true;
    try {
      const next=JSON.stringify(visible(await settingsNow()).map(t=>t.name));
      if (last && last!==next) process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'})+'\n');
      last=next;
    } catch { /* Retry when the desktop reconnects. */ }
    finally { checking=false; }
  }
  const timer=setInterval(()=>{if(last) void refresh();},30000);
  timer.unref();
  input.on('close',()=>clearInterval(timer));
  input.on('line', async line => {
    let message;
    try {
      const bytes = Buffer.byteLength(line,'utf8');
      if (bytes > 34 * maxPromptBytes) throw Error('MCP request too large');
      message = JSON.parse(line);
      if (bytes > maxPromptBytes) {
        // The wire envelope includes JSON escapes, tool routing and possibly base64 images.
        const tool = message.method === 'tools/call' && route(message.params?.name, message.params?.arguments).name;
        const input = tool === 'wincmux_terminal_input' || tool === 'wincmux_queue_followup';
        if (tool !== 'wincmux_upload_images' && !(input && bytes <= 7 * maxPromptBytes)) throw Error('MCP request too large');
      }
      const response = await handle(message);
      if (message.method==='tools/list' && response?.result) last=JSON.stringify(response.result.tools.map(t=>t.name));
      if (message.params?.name==='wincmux_mode' && message.params.arguments?.mode==='refresh') void refresh();
      if (response) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, ...response }) + '\n');
    } catch (error) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message?.id ?? null,
        error: { code: -32700, message: error.message } }) + '\n');
    }
  });
}

if (require.main === module) start();
module.exports = { tools, callTool, handle, coreCall };
