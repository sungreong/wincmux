"use strict";
// Local adapter for workspace focus windows. The core keeps the PTY and the layout;
// this window only stops drawing, resizing and writing panes owned by a focus window.
(() => {
  const BUSY = "이 터미널은 다른 창에서 사용 중입니다.";
  const CHANGED = "대상 터미널이 바뀌었습니다. 목록을 다시 확인하세요.";
  const SHELLS = ["pwsh", "pwsh.exe", "powershell", "powershell.exe", "cmd", "cmd.exe", "bash", "bash.exe",
    "sh", "sh.exe", "zsh", "fish", "wsl", "wsl.exe"];
  let owners = new Map();
  const reserved = new Map();
  const drafts = new Map();

  const blocked = paneId => Boolean(paneId) && (owners.has(paneId) || reserved.has(paneId));
  const workspaceById = key => state.workspaces.find(ws => ws.id === key) ?? null;
  const active = key => state.selectedWorkspaceId === key;

  function findView(paneId) {
    const view = state.paneViews.get(paneId);
    if (view) return view;
    for (const views of state.workspacePaneViewCache.values()) {
      if (views.get(paneId)) return views.get(paneId);
    }
    return null;
  }

  function decorate() {
    for (const [paneId, card] of state.paneCards) {
      if (blocked(paneId)) window.wincmuxFocus?.mark?.(card, paneId);
    }
  }

  function seize(paneId) {
    const view = findView(paneId);
    if (!view) return;
    discardPendingPaneInput(view);
    cancelPaneResizeSync(view);
    if (view.tauriOutput) view.tauriOutput.snapshotNeeded = true;
    if (view.host?.contains(document.activeElement)) view.term?.blur?.();
  }

  function release(paneId) {
    reserved.delete(paneId);
    const view = findView(paneId);
    if (!view) return;
    // The focus window may have resized the PTY; rebuild from a fresh snapshot.
    if (view.tauriOutput) {
      view.tauriOutput.snapshotNeeded = true;
      view.tauriOutput.force = true;
    }
    view.lastSyncedCols = 0;
    view.lastSyncedRows = 0;
    if (state.paneViews.get(paneId) === view && view.sessionId && !view.disposed) {
      if (view._boundToStream) wincmuxTauriRestoreOutput(view);
      schedulePaneFit(view, { force: true });
    }
  }

  function reserve(paneId) {
    clearTimeout(reserved.get(paneId));
    reserved.set(paneId, setTimeout(() => {
      reserved.delete(paneId);
      if (!owners.has(paneId)) release(paneId);
    }, 20000));
  }

  function setOwners(next) {
    const map = next instanceof Map ? new Map(next) : new Map(Object.entries(next ?? {}));
    const previous = owners;
    owners = map;
    for (const paneId of map.keys()) {
      if (reserved.has(paneId)) {
        clearTimeout(reserved.get(paneId));
        reserved.delete(paneId);
      } else if (!previous.has(paneId)) {
        seize(paneId);
      }
    }
    for (const paneId of previous.keys()) {
      if (!map.has(paneId) && !reserved.has(paneId)) release(paneId);
    }
    decorate();
  }

  function paneName(paneId, fallback) {
    return state.paneMeta.get(paneId)?.idEl?.textContent?.trim() || fallback;
  }

  function context() {
    const ws = selectedWorkspace();
    if (!ws) return null;
    const group = paneGroupById(state.selectedGroupId)
      ?? (state.selectedPaneId ? groupForPane(state.selectedPaneId) : null)
      ?? defaultPaneGroup();
    const panes = localTerminalRows(ws.id, group?.id ?? null)
      .filter(row => !row.hidden && row.running && row.version)
      .map(row => ({ id: row.id, session: row.version, status: state.agentStates.get(row.version)?.state || "", name: paneName(row.id, row.name), group: row.group ?? "Default", key: ws.id }));
    return { key: ws.id, title: ws.name, path: ws.path, panes, selected: state.selectedPaneId ?? "", group: group?.name ?? "Default" };
  }

  async function layoutInfo(key) {
    const [layout, bindings, groups, sessionGroups] = await Promise.all([
      rpc("layout.list", { workspace_id: key }),
      rpc("pane.session.bindings", { workspace_id: key }),
      rpc("group.list", { workspace_id: key }),
      rpc("session.group.list", { workspace_id: key }).catch(() => ({ bindings: [] }))
    ]);
    return {
      leaves: (layout.panes ?? []).filter(pane => !pane.split).map(pane => pane.pane_id),
      bindings: new Map((bindings.bindings ?? []).map(row => [row.pane_id, row.session_id])),
      groups: groups.groups ?? [],
      sessionGroups: new Map((sessionGroups.bindings ?? []).map(row => [row.session_id, row.group_id]))
    };
  }

  function groupHints(key) {
    return active(key) ? state.paneGroupHints : (state.workspacePaneGroupHints[key] ??= {});
  }

  function saveGroupHints(key) {
    if (active(key)) persistWorkspaceGroupState(key);
    else localStorage.setItem(STORAGE_KEYS.workspacePaneGroupHints, JSON.stringify(state.workspacePaneGroupHints));
  }

  async function create(key, groupName, profile, account) {
    const ws = workspaceById(key);
    if (!ws) throw new Error("Workspace not found.");
    const info = await layoutInfo(key);
    const fallback = info.groups.find(group => group.name === "Default") ?? info.groups[0] ?? null;
    const group = info.groups.find(group => group.name === groupName) ?? fallback;
    const groupOf = paneId => {
      const sid = info.bindings.get(paneId);
      return (sid && info.sessionGroups.get(sid)) || groupHints(key)[paneId] || fallback?.id;
    };
    const free = info.leaves.filter(paneId => !blocked(paneId));
    const source = free.filter(paneId => groupOf(paneId) === group?.id).at(-1) ?? free.at(-1) ?? info.leaves[0];
    if (!source) throw new Error("No terminal pane is available.");
    const tool=workspaceHookProvider(profile?.command);
    const override=tool&&account&&(account.id===null||typeof account.id==="string")?{[tool]:account.id}:{};
    const accounts = { ...(window.wincmuxLocalAccounts?.selection(key,override) ?? {}) };
    if (tool !== "cursor-agent") delete accounts["cursor-agent"];
    let command=state.terminal.default_shell ?? "pwsh.exe", args=[], created, install;
    async function spawn(_id, launch) {
      command=launch.cmd;
      args=launch.args;
      return rpc("session.run", {workspace_id:key, cmd:command, args, cwd:ws.path, account_profiles:accounts});
    }
    if (!profile) created=await runShellSession(key,ws.path,accounts);
    else if (/^(powershell(?:\.exe)?|pwsh(?:\.exe)?)$/i.test(profile.command)) {
      created=await spawn(null,{cmd:profile.command,args:overlayShellArgs(profile.command,"")});
    } else {
      created=await startShellCommandForPane(null,profile.command,{
        launchWorkspace:ws, accountProfiles:accounts, startInNewPane:spawn,
        installInNewPane:cmd=>{install=cmd;}
      });
      if (install) created=await spawn(null,{cmd:"powershell.exe",args:["-NoLogo","-NoProfile"]});
      if (!created) return null;
    }
    const sid = created?.session?.session_id;
    if (!sid) throw new Error("session.run returned no session_id");
    let second;
    try {
      if (install) await rpc("session.write",{session_id:sid,data:install+"\r"});
      if (group) await rpc("session.group.set", { workspace_id: key, session_id: sid, group_id: group.id });
      second = (await rpc("layout.append", { workspace_id: key, pane_id: source, direction: "horizontal" })).pane_ids?.[1];
      if (!second) throw new Error("Could not create terminal pane.");
      reserve(second);
      await rpc("pane.session.bind", { workspace_id: key, pane_id: second, session_id: sid });
    } catch (error) {
      if (second) release(second);
      await rpc("session.close", { session_id: sid }).catch(() => {});
      throw error;
    }
    setPaneFontSize(key, second, currentPaneFontSize(key, source));
    if (group) {
      groupHints(key)[second] = group.id;
      saveGroupHints(key);
    }
    if (active(key)) {
      state.paneSessions[second] = sid;
      if (group) state.sessionGroupBindings[sid] = group.id;
    }
    if (Object.values(accounts).some(Boolean)) localStorage.setItem("wincmux.accounts.session." + sid, JSON.stringify(accounts));
    globalThis.recordOverlayPaneSession?.({
      workspaceId: key, paneId: second, sessionId: sid, command,
      args, cwd: ws.path, time: new Date().toISOString()
    });

    const leaves = ((await rpc("layout.list", { workspace_id: key }).catch(() => null))?.panes ?? []).filter(pane => !pane.split);
    const index = leaves.findIndex(pane => pane.pane_id === second);
    return { id: second, session: sid, name: `Terminal ${index < 0 ? leaves.length : index + 1}`, group: group?.name ?? "Default", key };
  }

  async function verify(pane) {
    if (!pane?.id || !pane.key || !workspaceById(pane.key)) throw new Error(CHANGED);
    let current = active(pane.key) && leafPanes().some(row => row.pane_id === pane.id) ? state.paneSessions[pane.id] : null;
    if (!current) {
      const result = await rpc("pane.session.bindings", { workspace_id: pane.key });
      current = (result.bindings ?? []).find(row => row.pane_id === pane.id)?.session_id ?? null;
    }
    if (!current || (pane.session && current !== pane.session)) throw new Error(CHANGED);
    return current;
  }

  async function sessionRow(key, sid) {
    const known = state.sessionsById.get(sid);
    if (known?.workspace_id === key) return known;
    const result = await rpc("session.list", { workspace_id: key });
    return (result.sessions ?? []).find(row => row.id === sid) ?? null;
  }

  function shellInput(paneId, sid) {
    const shell = state.paneMeta.get(paneId)?.shellComposer;
    return shell?.sessionId === sid ? shell.input : null;
  }

  async function draft(pane, payload = {}) {
    const sid = await verify(pane);
    if (payload.selectionTarget) {
      const result = await rpc("agent.list", { include_process_presence: true,
        process_workspace_id: pane.key, process_session_id: sid });
      const activity = result.items?.find(item => item.session_id === sid);
      const session = await sessionRow(pane.key, sid);
      if (!activity || session?.status !== "running") return null;
      const {provider, tool} = window.wincmuxGroupStatus.classify({running:true, activity});
      return provider ? {provider, tool, conversation:activity.conversation_id, session:sid} : null;
    }
    const view = findView(pane.id);
    const saved = drafts.get(pane.id);
    const live = view?.sessionId === sid ? view : null;
    const text = shellInput(pane.id, sid)?.value || live?.promptDraft || saved?.text || "";
    const buffer = live?.term?.buffer?.active;
    const scroll = buffer ? Math.max(0, buffer.baseY - buffer.viewportY) : (saved?.scroll ?? 0);
    const followups = await rpc("followup.list", { session_id: sid, queue_only: true }).catch(() => ({ items: [] }));
    const queued = (followups.items ?? []).filter(item => ["pending", "paused", "claimed"].includes(item.status)).length;
    return { text, queued, scroll };
  }

  function storeDraft(pane, sid, text, scroll) {
    drafts.set(pane.id, { text, scroll: Math.max(0, Number(scroll) || 0) });
    const view = findView(pane.id);
    if (view?.sessionId === sid) view.promptDraft = text;
    const input = shellInput(pane.id, sid);
    if (input) input.value = text;
  }

  async function saveDraft(pane, payload) {
    const sid = await verify(pane);
    storeDraft(pane, sid, String(payload.text ?? ""), payload.scroll);
    return { ok: true };
  }

  async function submit(pane, payload) {
    const sid = await verify(pane);
    const text = String(payload.text ?? "").replace(/\r\n?/g, "\n");
    if (!text.trim()) throw new Error("보낼 내용을 입력하세요.");
    const row = await sessionRow(pane.key, sid);
    if (row?.status !== "running") throw new Error("실행 중인 터미널이 아닙니다.");
    const [agents, followups] = await Promise.all([
      rpc("agent.list", { include_process_presence: true }),
      rpc("followup.list", { session_id: sid, queue_only: true })
    ]);
    const agent = agents.items?.find(item => item.session_id === sid);
    const provider = agent?.work_provider || agent?.agent_process_provider;
    const history = (prompt, kind) => ({ event_id: crypto.randomUUID(), prompt, provider: kind || "terminal", pane_name: pane.name, group_name: pane.group });
    const write = (data, entry) => rpc("session.write", { session_id: sid, data, history: entry });
    const consumed = () => storeDraft(pane, sid, "", drafts.get(pane.id)?.scroll ?? 0);
    const shell = SHELLS.includes(commandBaseNameForOverlay(row.spawn_cmd))
      && (!agent || (!agent.agent_process_attached && agent.source === "none" && !agent.hook?.active));
    if (shell) {
      if (/[\x00-\x1f\x7f]/.test(text)) throw new Error("한 줄 명령만 실행할 수 있습니다. 줄바꿈을 지운 뒤 다시 시도하세요.");
      await write(`${text}\r`, history(text, "shell"));
      consumed();
      return { status: "sent" };
    }
    const queued = followups.items?.some(item => ["pending", "paused", "claimed"].includes(item.status) && item.delivery_mode === "when_ready");
    const recognized = agent && (agent.agent_process_attached || agent.source !== "none" || agent.hook?.active
      || Number(agent.terminal_completed_count ?? 0) > 0);
    if (queued || (recognized && (agent.terminal_ready !== true || agent.terminal_prompt_empty !== true))) {
      await rpc("followup.schedule", { session_id: sid, prompt: text, delivery_mode: "when_ready" });
      consumed();
      return { status: "queued" };
    }
    if (recognized && !agent.terminal_prompt_visible) throw new Error("에이전트 입력창이 아직 보이지 않습니다. 준비되면 다시 전송해 주세요.");
    const multiline = /[\n\t]/.test(text);
    const screen = multiline ? await rpc("session.screen_text", { session_id: sid }) : null;
    const data = terminalPromptPayload(text, multiline, screen?.bracketed_paste === true);
    await write(data);
    try {
      await new Promise(resolve => setTimeout(resolve, 150));
      await verify(pane);
      await write("\r", history(text, provider));
    } catch (error) {
      throw new Error(`내용은 터미널에 넣었습니다. 제출 상태를 확인해 주세요. ${error?.message ?? error}`);
    }
    consumed();
    return { status: "sent" };
  }

  async function refreshIfActive(key) {
    if (!active(key)) return;
    await refreshWorkspaceState(key, { forceLayout: true }, workspaceTransition.activeTransitionSeq);
  }

  function forget(pane) {
    clearTimeout(reserved.get(pane.id));
    reserved.delete(pane.id);
    drafts.delete(pane.id);
  }

  async function terminate(pane) {
    const sid = await verify(pane);
    const rows = [{ id: pane.id, version: sid, hidden: false }];
    if (active(pane.key) && leafPanes().some(row => row.pane_id === pane.id)) {
      await closeManagedLocalTerminals(pane.key, rows);
    } else {
      await rpc("layout.close_many", { workspace_id: pane.key, targets: [{ id: pane.id, session_id: sid, hidden: false }] });
      terminalMetadata.forget(sid);
      terminalMetadata.forget(pane.id);
      removePaneFontSize(pane.key, pane.id);
      delete groupHints(pane.key)[pane.id];
      saveGroupHints(pane.key);
      await refreshIfActive(pane.key);
    }
    forget(pane);
    return { ok: true };
  }

  async function background(pane) {
    const sid = await verify(pane);
    const info = await layoutInfo(pane.key);
    const row = await sessionRow(pane.key, sid);
    const item = {
      id: crypto.randomUUID(), workspace_id: pane.key, session_id: sid, source_pane_id: pane.id,
      hidden_at: new Date().toISOString(),
      group_id: info.sessionGroups.get(sid) ?? info.groups.find(group => group.name === pane.group)?.id ?? null,
      label: row?.pid ? `pane ${pane.id.slice(0, 8)} - pid ${row.pid}` : `pane ${pane.id.slice(0, 8)}`
    };
    await rpc("layout.park", item);
    if (active(pane.key)) {
      hiddenPushPaneItem(item);
      delete state.paneSessions[pane.id];
      clearDormantPaneSession(pane.id);
    }
    delete groupHints(pane.key)[pane.id];
    saveGroupHints(pane.key);
    removePaneFontSize(pane.key, pane.id);
    await refreshIfActive(pane.key);
    forget(pane);
    return { ok: true };
  }

  async function giveBack(pane) {
    const saved = drafts.get(pane.id);
    owners.delete(pane.id);
    release(pane.id);
    const view = findView(pane.id);
    if (view && saved) {
      view.promptDraft = saved.text;
      const input = shellInput(pane.id, view.sessionId);
      if (input && !input.value) input.value = saved.text;
    }
    if (view && saved?.scroll && state.paneViews.get(pane.id) === view) {
      void wincmuxTauriHistoryReady(view).then(() => {
        const buffer = view.term?.buffer?.active;
        if (!view.disposed && buffer) view.term.scrollToLine(Math.max(0, buffer.baseY - saved.scroll));
      });
    }
    drafts.delete(pane.id);
    if (active(pane.key) && !leafPanes().some(row => row.pane_id === pane.id)) await refreshIfActive(pane.key);
    return { ok: true };
  }

  async function files(pane,{op,path="",page=0,section,text,original}){
    const workspace=workspaceById(pane.key);
    const actions={list:"viewer-list",preview:"viewer-preview",git:"viewer-git-status",diff:"viewer-git-diff",save:"viewer-save-text"};
    if(!Object.hasOwn(actions,op))throw Error("Unsupported action");
    if(op==="save")await verify(pane);
    return window.wincmux.viewerAction(actions[op],workspace.path,
      {relativePath:path,extensions:[],page,section,text,original,maxPreviewBytes:8388608});
  }
  async function activity(pane, payload, action) {
    const session_id = await verify(pane);
    const workspace_id = pane.key;
    const entries = options => rpc("input_history.entries", {
      workspace_id, session_id, session_wide:true, limit:10, ...options
    });
    if (action === "history") return entries({before:payload.before, snapshot:payload.snapshot});
    const {entry_id, scope, token, path} = payload;
    if (!Number.isSafeInteger(entry_id) || entry_id <= 0) throw Error(CHANGED);
    const row = (await entries({entry_id})).items.find(item => item.id === entry_id);
    if (!row?.task || await verify(pane) !== session_id) throw Error(CHANGED);
    if (action === "openComparison") {
      if (!active(workspace_id)) throw Error(CHANGED);
      window.wincmuxWorkspaceViewer.openTaskChanges(workspace_id,entry_id);
      return true;
    }
    if (!["all","since_review"].includes(scope)) throw Error(CHANGED);
    return action === "changes"
      ? rpc("task_changes.list",{workspace_id,entry_id,scope})
      : rpc("task_changes.diff",{workspace_id,entry_id,scope,token,path});
  }
  const actions = { files, draft, saveDraft, submit, terminate, background, return: giveBack };
  for (const action of ["history","changes","diffTask","openComparison"]) {
    actions[action] = (pane,payload) => activity(pane,payload,action);
  }

  async function handle(action, pane, payload = {}) {
    const run = Object.hasOwn(actions, action) ? actions[action] : null;
    if (!run) throw new Error(`Unsupported action: ${action}`);
    if (pane?.key && !workspaceById(pane.key)) throw new Error("Workspace not found.");
    return run(pane, payload ?? {});
  }

  function menu(paneId) {
    const focus = window.wincmuxFocus;
    if (typeof focus?.open !== "function") return [];
    if (blocked(paneId)) return [{ icon: "floatInput", label: "Go to terminal window", run: () => focus.reveal(paneId) }];
    if (!state.paneSessions[paneId]) return [];
    const open = mode => () => selectPane(paneId, { persist: true, focusTerm: false })
      .then(() => focus.open(mode))
      .catch(error => setStatus(String(error?.message ?? error), true));
    return [
      { icon: "floatInput", label: "Move selected terminal to new window", run: open("pane") },
      { icon: "group", label: "Move group to new window", run: open("group") }
    ];
  }

  async function contextFor(ws, name) {
    if (active(ws.id) && (!name || context()?.group === name)) return context();
    const [info, sessions] = await Promise.all([layoutInfo(ws.id), rpc("session.list", { workspace_id: ws.id })]);
    const live = new Set(sessions.sessions.filter(row => row.status === "running").map(row => row.id));
    const selected = state.workspaceSelectedGroups[ws.id];
    const group = info.groups.find(g => g.name === name) ?? info.groups.find(g => g.id === selected) ?? info.groups[0];
    const panes = info.leaves.flatMap((id,index) => {
      const session = info.bindings.get(id);
      if (!live.has(session) || info.sessionGroups.get(session) !== group?.id) return [];
      return [{ id, session, key: ws.id, name: "Terminal " + (index + 1), group: group.name }];
    });
    return { key: ws.id, title: ws.name, path: ws.path, group: group?.name ?? "Default", panes };
  }
  window.wincmuxFocusLocal = { blocked, decorate, menu, contextFor, busyMessage: BUSY };
  window.wincmuxFocus?.register?.({
    kind: "local",
    openInputs(){
      state.rightCollapsed=false;
      applyPanelVisibility();
      window.refreshLocalActivity.openWorkspaceInputs();
    },
    caption(){
      const id=state.selectedPaneId, agent=state.agentStates.get(state.paneSessions[id]);
      return {workspace:selectedWorkspace()?.name,name:paneName(id,""),
        provider:agent?.agent_process_attached?agent.agent_process_provider:agent?.hook?.active?agent.hook.provider:null};
    },
    accountContext:key=>({workspace:key,scope:"local",label:workspaceById(key)?.name,scopeLabel:"Windows"}),
    select:id=>selectPane(id,{persist:true,focusTerm:true}),
    inventory:()=>leafPanes().flatMap(p=>{
      const id=p.pane_id,session=state.paneSessions[id];
      return session?[{id,session,key:window.workspaceWindowId,group:groupForPane(id)?.name||"Default",name:paneName(id,"Terminal"),status:state.agentStates.get(session)?.state||""}]:[];
    }),
    async finish(mode,rows){
      const workspace_id=window.workspaceWindowId;
      if(mode==="terminate" && rows.length)await rpc("layout.close_many",{workspace_id,targets:rows.map(p=>({id:p.id,session_id:p.session,hidden:false}))});
      if(mode==="background")for(const pane of rows)await background(pane);
      await rpc("layout.window_finish",{workspace_id});
    },
    mount: () => document.getElementById("hiddenPanesBtn")?.parentElement ?? document.querySelector(".toolbar"),
    context,
    resolve: (key,name) => { const ws = state.workspaces.find(w=>w.id===key); return ws && contextFor(ws,name); },
    create,
    setOwners,
    handle
  });
})();
