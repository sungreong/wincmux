"use strict";
(() => {
  const { invoke, Channel } = window.__TAURI__.core;
  const el = id => document.getElementById(id);
  const fontScale = el("fontScaleSelect");
  const scaleKey = "wincmux.remoteFontScale";
  const scaledSize = () => clampPaneFontSize(Math.round(PANE_FONT_LIMITS.default * Number(fontScale.value) / 100));
  function applyScale(scale) {
    fontScale.value = String(scale ?? 100);
    if (!fontScale.value) fontScale.value = "100";
    for (const pane of panes) pane.setFont(scaledSize());
  }
  fontScale.value = localStorage.getItem(scaleKey) || "100";
  if (!fontScale.value) fontScale.value = "100";
  function saveScale(value) {
    applyScale(value);
    localStorage.setItem(scaleKey, fontScale.value);
  }
  fontScale.onchange = () => saveScale(fontScale.value);
  el("fontScaleResetBtn").onclick = () => saveScale(100);
  window.addEventListener("storage", event => { if (event.key === scaleKey) applyScale(event.newValue); });
  const { limit: previewLimit, maxPreviewBytes } = window.wincmuxPreviewSize;
  const providers = new Map(window.wincmuxProviders.map(p => [p.id, p]));
  const launchButtons = { newTerminal: "shell" };
  // Launcher glyphs mirror renderer.launchers.js so the same tool looks the same in local, SSH and Docker.
  // The shell uses a prompt-in-window glyph and Codex a code-brackets glyph so they cannot be confused.
  const launcherGlyphs = {
    shell: '<path d="m5 8 4 4-4 4m7 0h7"/><rect x="2" y="3" width="20" height="18" rx="2"/>',
    claude: '<path d="M12 3v4m0 10v4M3 12h4m10 0h4M5.6 5.6l2.8 2.8m7.2 7.2 2.8 2.8M5.6 18.4l2.8-2.8m7.2-7.2 2.8-2.8"/><circle cx="12" cy="12" r="3"/>',
    codex: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"/>',
    gemini: '<path d="M12 2c1.1 6 4 8.9 10 10-6 1.1-8.9 4-10 10C10.9 16 8 13.1 2 12c6-1.1 8.9-4 10-10Z"/>',
    "cursor-agent": '<path d="M4 3l15 9-7 1-3 7z"/>'
  };
  const launcherGlyph = id => `<svg class="launcher-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${launcherGlyphs[id] ?? '<path d="m13 2-9 12h7l-1 8 10-13h-7Z"/>'}</svg>`;
  const launcherLabel = (id, label) => {
    const name = id === "shell" ? (window.wincmuxI18n?.language === "en" ? "Shell" : "셸") : label;
    return window.wincmuxI18n?.language === "en" ? `Add ${name} terminal` : `${name} 터미널 추가`;
  };
  // Icon-only launcher: name lives in title/aria-label; refreshed when the UI language changes.
  const decorateLauncher = (button, id, label) => {
    button.classList.add("launch-add");
    button.dataset.launcher = id;
    button.dataset.launcherName = label;
    button.setAttribute("data-i18n-ignore", "");
    button.removeAttribute("data-icon");
    button.replaceChildren();
    button.insertAdjacentHTML("afterbegin", launcherGlyph(id));
    button.title = button.ariaLabel = launcherLabel(id, label);
  };
  const refreshLauncherLabels = () => {
    for (const button of document.querySelectorAll(".launch-add[data-launcher]")) {
      const id = button.dataset.launcher;
      button.title = button.ariaLabel = launcherLabel(id, button.dataset.launcherName);
    }
  };
  window.addEventListener("wincmux:languagechange", refreshLauncherLabels);
  const moveLabel = "터미널 이동";
  const cancelMoveLabel = "이동 취소 (Esc)";
  const launcherAnchor = el("hiddenRemotePanes");
  let splitChoice = document.querySelector('[data-split-launch="shell"]');
  for (const { id, label, launcher, uiEnabled } of providers.values()) {
    if (!launcher || uiEnabled === false) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.id = "new" + id[0].toUpperCase() + id.slice(1);
    button.className = "icon-control";
    decorateLauncher(button, id, label);
    launchButtons[button.id] = id;
    launcherAnchor.before(button);
    const choice = document.createElement("button");
    choice.type = "button";
    choice.dataset.splitLaunch = id;
    choice.insertAdjacentHTML("afterbegin", launcherGlyph(id));
    choice.append(label);
    splitChoice.after(choice);
    splitChoice = choice;
  }
  decorateLauncher(el("newTerminal"), "shell", "셸");
  splitChoice = document.querySelector('[data-split-launch="shell"]');
  if (splitChoice && !splitChoice.querySelector(".launcher-glyph")) splitChoice.insertAdjacentHTML("afterbegin", launcherGlyph("shell"));
  const launchLabels = { shell: "셸", ...Object.fromEntries(window.wincmuxProviders.map(p => [p.id, p.label])) };
  const localDocker = new URLSearchParams(location.search).get("mode") === "docker";
  const rpc = (action, params = {}) => invoke("ssh_workspace", { action, params });
  const status = text => { el("sshStatus").textContent = text; };
  for (const node of document.querySelectorAll("[data-icon]")) {
    node.insertAdjacentHTML("afterbegin", paneIcon[node.dataset.icon] ?? "");
  }
  // Show a message once: identical text/hint pairs are not re-announced, and a new
  // attempt clears the previous one (guarded() calls alert(null) first).
  let noticeKey = "";
  let noticeTimer;
  let releaseNotice;
  function renderMessage(node, message, hint) {
    node.textContent = message;
    if (!hint) return;
    const next = document.createElement("span");
    next.className = "error-next-step";
    next.textContent = hint;
    node.append(next);
  }
  const alert = (error, hint = "") => {
    const text = error ? String(error) : "";
    const key = text ? text + "\n" + hint : "";
    if (key === noticeKey) return;
    noticeKey = key;
    el("notice").hidden = !text;
    renderMessage(el("noticeText"), text, text ? hint : "");
    clearTimeout(noticeTimer);
    releaseNotice?.();
    if (text) {
      noticeTimer = setTimeout(() => alert(null), 60000);
      releaseNotice = window.wincmuxErrors.record([text, hint].filter(Boolean).join("\n"), () => alert(null));
    }
  };
  el("closeNotice").addEventListener("click", () => alert(null));
  // Guidance only for unambiguous failures, scoped by context so file/folder
  // permission errors are never read as SSH or Docker connection problems.
  // Host-key and credential handling are untouched; the original message stays.
  function errorHint(error, connecting = false) {
    const text = String(error?.message ?? error ?? "");
    if (/host key|fingerprint|지문|호스트 키|man-in-the-middle/i.test(text)) return "";
    const ko = window.wincmuxI18n?.language === "ko";
    const say = (koText, enText) => ko ? koText : enText;
    const daemon = /docker daemon|docker_engine|dockerDesktopLinuxEngine|docker\.sock|docker desktop|error during connect/i.test(text);
    const dockerContext = daemon || (localDocker && /docker/i.test(text) && !/no such file|not a directory|read-only|파일|폴더|디렉터리|[\\/]\w/i.test(text));
    const sshConnect = connecting && !localDocker;
    const denied = /permission denied|access is denied|액세스가 거부|권한이 없|접근.{0,6}거부/i.test(text);
    const timedOut = /timed? ?out|timeout|시간\s*초과|시간이\s*초과/i.test(text);
    const refused = /connection refused|econnrefused|actively refused|os error 10061|연결.{0,8}거부/i.test(text);
    if (dockerContext) {
      if (denied) return say("Docker 접근 권한이 없습니다. Docker Desktop이 실행 중인지, 현재 사용자가 docker-users 그룹에 속해 있는지 확인한 뒤 다시 시도하세요.",
        "Docker access was denied. Make sure Docker Desktop is running and your user is in the docker-users group, then try again.");
      if (timedOut) return say("Docker가 응답하지 않습니다. Docker가 실행 중인지 확인한 뒤 다시 시도하세요.", "Docker is not responding. Make sure it is running, then try again.");
      if (refused) return say("Docker Desktop(엔진)이 실행 중인지 확인한 뒤 다시 시도하세요.", "Make sure Docker Desktop (the engine) is running, then try again.");
      return "";
    }
    if (!sshConnect) return "";
    if (/permission denied \(|authentication (failed|failure)|auth(entication)? fail|all configured authentication methods failed|인증.{0,6}(실패|거부)|비밀번호.{0,10}(틀|잘못|올바르지)/i.test(text)) {
      return say("사용자 이름, 키 파일 또는 비밀번호를 확인한 뒤 다시 시도하세요.", "Check the user name, key file or password, then try again.");
    }
    if (timedOut) return say("호스트 주소·포트와 네트워크(VPN·방화벽) 상태를 확인한 뒤 다시 시도하세요.", "Check the host address, port and network (VPN or firewall), then try again.");
    if (refused) return say("서버에서 SSH 서비스가 실행 중인지, 포트 번호가 맞는지 확인하세요.", "Check that the SSH service is running on the server and the port is correct.");
    return "";
  }
  const option = (label, value) => new Option(label, value);
  let profile;
  let selectedProfile;
  let useAlias = true;
  let challenge;
  let testingConnection = false;
  let aliasRequest = 0;
  let connected = false;
  let restoredDocker = false;
  let target;
  let busy = false;
  let request = 0;
  let previewRequest = 0;
  let previewKey = null;
  let treeLoadSeq = 0;
  const liveDirs = new Map(); // folder path -> its rendered children container (only fully rendered folders)
  let treeStop = null;
  let treeStopQueued = false;
  const beginReveal = window.wincmuxViewerPanel.revealGate();
  let previewPicks = 0;
  let view = "files";
  let page = 0;
  let folder = "";
  let treeRoot = "";
  let treeOpen = new Set();
  const collapsedSavedByTarget = new Map();
  const savedFolderKey = () => `wincmux.viewer.savedFolders.${JSON.stringify([localDocker ? "docker" : profile?.alias || profile?.host, target?.container || "", target?.path || ""])}`;
  const collapsedSaved = () => {
    const key = savedFolderKey();
    if (!collapsedSavedByTarget.has(key)) collapsedSavedByTarget.set(key, new Set());
    return collapsedSavedByTarget.get(key);
  };
  const { savedFolders, savedFolderSet, saveFolders, showSavedFolderFeedback, treeLoading } =
    window.wincmuxViewerSavedFolders(savedFolderKey, el("savedFolderFeedback"));
  let copiedFile;
  const hiddenFolders = window.wincmuxHiddenFolders({
    trigger: el("manageHiddenFolders"), getKey: () => JSON.stringify([localDocker ? "docker" : "ssh", savedFolderKey()]),
    absolutePath: path => path ? remoteAbsolutePath(path) : target.path,
    writeText: text => invoke("desktop_action", { action: "clipboard-write", params: { text } }),
    readFile: relative => viewerCall("preview", { relative, maxPreviewBytes: maxPreviewBytes() }),
    download: async relative => {
      const result = await viewerCall("download", { relative });
      if (!result.cancelled) status(`다운로드 완료: ${result.path}`);
    },
    canPaste: () => copiedFile?.key === savedFolderKey(),
    copyFile: path => {
      copiedFile = { key: savedFolderKey(), path };
      status("대상 폴더를 선택한 뒤 '여기에 붙여넣기'를 누르세요.");
    },
    pasteFile: async destination => {
      const key = savedFolderKey();
      if (copiedFile?.key !== key) return;
      const result = await viewerCall("copy-file", { relative: copiedFile.path, destination });
      if (key === savedFolderKey()) {
        status(`복사 완료: ${result.name}`);
        await list();
      }
    },
    notify: text => status(text), onError: error => alert(String(error?.message ?? error)),
    onChange: () => {
      if (!hiddenFolders.visible()(folder)) folder = "";
      if (treeRoot && !hiddenFolders.visible()(treeRoot)) treeRoot = "";
      page = 0;
      void viewerTask(list);
    }
  });
  let folderPicker;
  const savedMode = () => folderPicker.mode() === "saved";
  let preview;
  const extensionFilter = window.wincmuxViewerExtensions(el("searchExtensions"), () => { updateSearchOptionsLabel(); if (activeEnvironment?.open && view === "files") void viewerTask(list); });
  previewLimit.addEventListener("change", () => {
    if (preview?.title && preview.language !== "diff") loadPreview(preview.title);
  });
  let paneNumber = 0;
  let paneGroupNumber = 0;
  let dockerItems = [];
  let activeEnvironment;
  let highlightedRemotePane;
  folderPicker = window.wincmuxViewerFolderPicker({
    trigger: el("savedFolderMode"), getFolders: savedFolders, getKey: savedFolderKey,
    onChange: () => { page = 0; updateViewerScope(); void viewerTask(list); }
  });
  let movingPane = null;
  const sidebarKey = `wincmux.${localDocker ? "docker" : "ssh"}.sidebar-collapsed`;
  const compactSidebar = matchMedia("(max-width:760px)");
  function setSidebarCollapsed(collapsed, persist = true) {
    el("workspaceSidebar").hidden = collapsed;
    el("workspaceSidebarToggle").setAttribute("aria-expanded", String(!collapsed));
    el("workspaceSidebarToggle").title = collapsed ? "작업공간 사이드바 펼치기" : "작업공간 사이드바 접기";
    if (persist && !compactSidebar.matches) localStorage.setItem(sidebarKey, String(collapsed));
    requestAnimationFrame(() => activeEnvironment && refitEnvironment(activeEnvironment));
  }
  function environmentLocation(project) {
    const host = profile?.alias || profile?.host;
    const container = dockerItems.find(item => item.ID === project.container)?.Names || project.container?.slice(0, 12);
    return [!localDocker && ["SSH", host].filter(Boolean).join(" "), container && "Docker " + container, project.path].filter(Boolean).join(" · ");
  }
  function updateWorkspaceContext() {
    const context = el("workspaceContext");
    const environment = activeEnvironment;
    context.hidden = !environment;
    if (!environment) return;
    const full = environmentLocation(environment.project);
    // Head shrinks with an ellipsis first; the current folder (tail) stays readable.
    const folder = String(environment.project.path ?? "").replace(/\/+$/, "").split("/").pop();
    const split = folder ? full.lastIndexOf(folder) : -1;
    if (split > 0) {
      const head = document.createElement("span");
      const tail = document.createElement("span");
      head.className = "context-head";
      tail.className = "context-tail";
      head.textContent = full.slice(0, split);
      tail.textContent = full.slice(split);
      context.replaceChildren(head, tail);
    } else context.textContent = full;
    context.title = full;
  }
  el("workspaceSidebarToggle").addEventListener("click", () => setSidebarCollapsed(!el("workspaceSidebar").hidden));
  el("collapseWorkspaceSidebar").addEventListener("click", () => setSidebarCollapsed(true));
  const syncSidebarWidth = () => setSidebarCollapsed(compactSidebar.matches || localStorage.getItem(sidebarKey) === "true", false);
  compactSidebar.addEventListener("change",syncSidebarWidth);
  syncSidebarWidth();
  window.wincmuxAgentCommandInput.setWorkspaceLoader(async (provider) => {
    const environment = activeEnvironment;
    if (!environment) return { title: "", items: [] };
    const sourceId = environment.focused?.id;
    if (!sourceId) await rpc("set-target", { path: environment.project.path, container: environment.project.container });
    const result = await rpc("agent-skills", { provider, source_terminal_id: sourceId });
    return { title: environment.tab.title, items: result.items || [] };
  });
  let pendingSplit;
  let pendingEnvironmentClose;
  const lastPaths = new Map();
  const panes = new Set();
  const terminalManager = window.wincmuxTerminalManagement;
  const terminalMetadata = terminalManager.metadata();
  const environments = new Map();
  const remoteFolders = window.wincmuxRemoteFolders(localStorage, localDocker);
  const rememberFolders = () => remoteFolders.remember(environments.values(), activeEnvironment);
  function restoreFolders(result) {
    return remoteFolders.restore(result, {
      containers: () => localDocker ? undefined : refreshContainers(),
      open: (project, launch) => {
        if (project.container && !dockerItems.some(item => item.ID === project.container)) {
          throw Error("저장된 컨테이너가 실행 중이지 않습니다. 현재 실행 중인 컨테이너를 선택하세요.");
        }
        return openProject(project, launch, !launch);
      },
      select: selectFolder,
      warn: () => window.wincmuxToast.show(window.wincmuxI18n.t("Some folders could not be reopened."), "warning")
    });
  }
  const viewerPanel = {
    button: el("toggleRemoteViewer"), content: el("workArea"),
    panel: el("remoteViewer"), divider: el("remoteViewerResize")
  };

  const remoteInventory = (spaces = environments.values()) => [...spaces].map(environment => ({
      id: environment.key,
      name: [!localDocker && (profile?.alias || profile?.host), environment.project.container && (dockerItems.find(item => item.ID === environment.project.container)?.Names || environment.project.container.slice(0,12)), environment.project.path].filter(Boolean).join(" · "),
      environment: localDocker ? "Docker" : environment.project.container ? "SSH · Docker" : "SSH",
      groups: environment.groups.map(group => ({
        id: group.id, name: group.name,
        members: [...panes].filter(pane => pane.group === group && !pane.ended).map(pane => {
          const row = remoteActivityRow(pane);
          return { ...row, ...terminalMetadata.get(pane.managementId), running:Boolean(pane.id) && !pane.ended, canOpen: Boolean(pane.id), paneId: pane.managementId, groupId: group.id, focused: environment.focused === pane,
            provider: pane.activity?.work_provider || pane.launch || pane.activity?.hook?.provider,
            request: pane.activity?.work_request, reply: pane.activity?.work_reply,
            steps: pane.activity?.source === "hook" ? pane.activity.hook?.steps : [],
            historyWorkspace: environment.project.notification_workspace,
            ended: pane.activity?.hook?.last_event === "SessionEnd" };
        })
      }))
    }));

  let rosterBusy = false, rosterDirty = false, rosterTimer;
  async function publishRoster() {
    if (rosterBusy) { rosterDirty = true; return; }
    rosterBusy = true;
    try {
      const workspaces = remoteInventory().map(space => {
        const env = environments.get(space.id);
        const rows = space.groups.flatMap(group=>group.members);
        const panes = rows.map(row=>({pane_id:row.paneId,session_id:row.id,group_id:row.groupId,
          provider:row.provider,status:row.state || "unknown",result:agentReport(row.message),is_focused:row.focused}));
        return {workspace_id:env.project.notification_workspace,workspace_name:space.name,environment:space.environment,
          read_only:true,groups:space.groups.map(({id,name})=>({id,name})),panes,
          summary:{open:rows.filter(row=>row.running).length,working:rows.filter(row=>row.state==="working" && !row.ended).length,
            completed:rows.filter(row=>row.completedAt || row.state==="done").length}};
      });
      await rpc("team.remote.publish",{workspaces});
    } catch (error) { console.warn("Remote activity publication failed",String(error)); }
    finally { rosterBusy=false; if (rosterDirty) { rosterDirty=false; scheduleRoster(); } }
  }
  function scheduleRoster() {
    clearTimeout(rosterTimer);
    rosterTimer=setTimeout(publishRoster,40);
  }
  const rosterHeartbeat=setInterval(publishRoster,15000);
  window.addEventListener("pagehide",()=>{clearInterval(rosterHeartbeat);clearTimeout(rosterTimer);},{once:true});
  function historyIdentity(pane) {
    return {
      conversation_id: window.wincmuxInputConversation(pane?.activity),
      provider: pane?.activity?.work_provider || pane?.activity?.hook?.provider
    };
  }
  function historyTerminals() {
    return [...panes].filter(pane => pane.environment === activeEnvironment && pane.id && !pane.ended)
      .map(pane => ({ pane, session_id: pane.id, ...historyIdentity(pane),
        pane_name: pane.heading.textContent, group_name: pane.group.name }));
  }
  const refreshActivity = window.wincmuxActivity.mount({
    inputHistory: {
      request: rpc, remote: true,
      context: () => ({ workspace: activeEnvironment?.project.notification_workspace,
        session: activeEnvironment?.focused?.id, ...historyIdentity(activeEnvironment?.focused) }),
      terminals: historyTerminals,
      async openConversation(workspace, row) {
        const environment = activeEnvironment;
        if (environment?.project.notification_workspace !== workspace) return;
        const resume = JSON.parse(row.resume_context ?? "null");
        const overrides = resume ? { [row.provider]: resume.profile_id ?? null } : {};
        const focused = environment.focused;
        const source = focused?.id && !focused.ended && !focused.hidden && panes.has(focused) ? focused : null;
        const pane = await openTerminal(row.provider, source, source ? "right" : null, null, row.conversation_id, false, overrides);
        if (pane) window.wincmuxNotificationPanel.leave();
        return pane;
      },
      async jump(workspace, row) {
        if (activeEnvironment?.project.notification_workspace !== workspace) return;
        const pane = window.wincmuxInputHistoryTarget(row, historyTerminals())?.pane;
        if (!pane) return;
        // The conversation is on screen in its focus window; the covered copy here has nothing to scroll to.
        if (focusWindows?.reveal(pane)) return { term: pane.term, current: () => false };
        if (pane.hidden) restorePane(pane);
        else switchPaneGroup(pane.environment, pane.group);
        window.wincmuxNotificationPanel.leave();
        pane.node.scrollIntoView({ block: "nearest" });
        pane.focus();
        return { term: pane.term, sessionId: pane.id, paneName: pane.heading.textContent,
          profileId: pane.accountProfiles?.[row.provider],
          showDestination: status,
          restoreHistory: () => { if (!el("workspaceAlertDialog").open) el("workspaceAlerts").click(); },
          current: () => panes.has(pane) && !pane.ended
          && activeEnvironment === pane.environment && activeEnvironment.focused === pane };
      }
    },
    teamScope: () => activeEnvironment?.key,
    sendTeamMessage: async (row, text) => {
      if ([...panes].some(pane => pane.id === row.id && pane.focusOwner)) throw focusWindows.blocked();
      return rpc("agent-submit", {id:row.id, text, receipt:true});
    },
    teamInventory: () => remoteInventory([...environments.values()].filter(environment =>
      activeEnvironment && environment.project.container === activeEnvironment.project.container)),
    historyLoad: params => rpc("activity.history",params),
    historyDismiss: window.wincmuxDismissRemoteNotifications,
    historyWorkspace: () => activeEnvironment?.project.notification_workspace,
    hookStatus: row => rpc("hooks-status", {provider: row.setupProvider, source_terminal_id: row.id}).then(value => value.registered),
    notices: [el("noticeViews"), document.querySelector(".notif-actions")],
    currentTarget: () => activeEnvironment?.focused?.id ? { id: activeEnvironment.focused.id, workspaceId: activeEnvironment.key } : null,
    list: () => [...panes].filter(pane => pane.id && !pane.ended).map(remoteActivityRow),
    read() {
      const environment = activeEnvironment;
      const rows = [...panes].filter(pane => pane.environment === environment && pane.id && !pane.ended)
        .map(remoteActivityRow);
      return { title: environment?.tab.title || "", rows };
    },
    async open(row, activateWindow) {
      if (row.workspaceOnly && environments.has(row.workspaceId)) {
        await activateWindow();
        const environment = environments.get(row.workspaceId);
        await switchEnvironment(environment);
        const group = environment.groups.find(item => item.id === row.groupId);
        if (group && group !== environment.activeGroup) switchPaneGroup(environment, group);
        return;
      }
      const pane = row.id && [...panes].find(item => item.id === row.id && !item.ended && item.environment.key === row.workspaceId);
      if (!pane) throw new Error(window.wincmuxI18n.t("Terminal is no longer available."));
      await activateWindow();
      await switchEnvironment(pane.environment);
      if (!panes.has(pane) || pane.ended) throw new Error(window.wincmuxI18n.t("Terminal is no longer available."));
      if (row.openApp && (pane.activity?.conversation_id !== row.conversationId || pane.activity?.work_provider !== row.conversationProvider)) {
        throw new Error(window.wincmuxI18n.t("This task has changed."));
      }
      window.wincmuxNotificationPanel.leave();
      if (row.setup) {
        const result = await promptRemoteHook(row.setupProvider, pane.environment, pane, true);
        if (result !== "registered") throw new Error(window.wincmuxI18n.t("Hook registration cancelled."));
        status(row.setupProvider === "codex" ? "Codex에서 /hooks로 WinCMux 훅을 검토한 뒤 새 메시지를 보내세요." : "훅 등록됨 · 새 에이전트 세션에서 수신을 확인하세요.");
        return;
      }
      if (pane.hidden) restorePane(pane);
      else switchPaneGroup(pane.environment, pane.group);
      if (focusWindows?.reveal(pane)) return;
      pane.focus();
      if (row.openApp && !pane.activity?.hook?.active) {
        await openTerminal(row.conversationProvider, pane, "right", null, row.conversationId, false);
      }
    },
    report: alert
  });
  const inputHistoryTarget = { kind: "WebviewWindow", label: localDocker ? "docker-workspace" : "ssh-workspace" };
  void window.__TAURI__.event.listen("wincmux-input-history-jump", async ({ payload }) => {
    const { workspace_id, entry, request_id } = payload;
    let result = { status: "terminal_unavailable" };
    try {
      const environment = [...environments.values()].find(item => item.project.notification_workspace === workspace_id);
      if (environment) {
        await switchEnvironment(environment);
        result = await refreshActivity.openInput(entry, entry, workspace_id);
        if (result.status === "moved") await invoke("focus_activity_window").catch(() => {});
      }
    } catch {
      result = { status: "window_unavailable" };
    }
    await rpc("input_history.jump.complete", { request_id, ...result }).catch(() => {});
  }, { target: inputHistoryTarget }).catch(() => {});
  const subscribeAlerts = window.wincmuxRemoteAlerts({
    request: rpc, localDocker, refreshActivity, currentWorkspace: () => activeEnvironment?.project.notification_workspace, focusTarget: focusAlertTarget, reportError: alert,
    isLive: row => Boolean(alertPane(row))
  });
  window.wincmuxRemindersConfig = {
    request: rpc, subscribe: subscribeAlerts,
    context: () => ({
      workspaceId: activeEnvironment?.project.notification_workspace,
      sessionId: activeEnvironment?.focused?.id,
      workspaces: []
    }),
    reportStatus: status
  };

  function button(label, fn) {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = label;
    if (fn) node.addEventListener("click", fn);
    return node;
  }

  function paneAction(icon, label, run, shortcut) {
    const control = button("", run);
    control.className = "icon-control";
    control.dataset.action = icon;
    control.title = shortcut ? `${label} (${shortcut})` : label;
    control.setAttribute("aria-label", label);
    control.innerHTML = paneIcon[icon];
    return control;
  }

  function connectionFeedback(message = "", tone = "", hint = "") {
    renderMessage(el("connectFeedback"), message, message ? hint : "");
    el("connectFeedback").dataset.tone = tone;
  }

  function clearConnectionFeedback() {
    el("registerAlias").hidden = true;
    connectionFeedback();
  }

  function focusConnectionAction(id) {
    requestAnimationFrame(() => {
      const active = document.activeElement;
      const lost = !active || active === document.body || active.disabled || !active.getClientRects().length;
      if (lost && !busy && !connected && !document.querySelector("dialog[open]")) el(id).focus();
    });
  }
  async function guarded(work, propagate = false) {
    if (busy) {
      if (propagate) throw new Error("다른 작업이 진행 중입니다. 잠시 후 다시 시도하세요.");
      return;
    }
    busy = true;
    el("workspaceProgress").hidden = false;
    const retry = el("authDialog").open || document.activeElement?.form === el("connectionForm");
    const disabled = ["connect", "testConnect", "editSshConfig", "refreshAliases", "registerAlias", "registerSubmit", "authSubmit", "skipPassphrase", "authCancel", "disconnect", ...Object.keys(launchButtons)].map(el);
    disabled.forEach(node => { node.disabled = true; });
    try {
      alert(null);
      // A retry starts clean: drop a stale error left by the previous attempt.
      if (el("connectFeedback").dataset.tone === "error") connectionFeedback();
      return await work();
    } catch (error) {
      if (propagate) throw error;
      const hint = errorHint(error, !connected);
      if (!connected) {
        challenge = null;
        el("authFields").replaceChildren();
        el("authDialog").close();
        status("연결되지 않음");
        alert(null); // one place only: the inline feedback, not a duplicate toast
        connectionFeedback(String(error), "error", hint);
        if (retry) focusConnectionAction(testingConnection ? "testConnect" : "connect");
      } else {
        alert(error, hint);
      }
    } finally {
      disabled.forEach(node => { node.disabled = false; });
      busy = false;
      el("workspaceProgress").hidden = true;
    }
  }

  const profileFilter = el("profileFilter");
  el("emptyProfiles").setAttribute("role", "status");
  let emptyProfilesText = "";
  function filterProfiles() {
    const query = profileFilter.value.trim().toLowerCase();
    const rows = el("profiles").children;
    let visible = 0;
    for (const row of rows) {
      const entry = row.querySelector("button[data-name]");
      row.hidden = !entry.textContent.toLowerCase().includes(query);
      if (!row.hidden) visible++;
    }
    el("emptyProfiles").hidden = visible > 0;
    const text = visible ? "" : rows.length ? "검색 결과가 없습니다." : "연결한 서버가 여기에 표시됩니다.";
    // Rewriting the same text would announce it again on every keystroke.
    if (text !== emptyProfilesText) el("emptyProfiles").textContent = emptyProfilesText = text;
  }
  profileFilter.addEventListener("input", filterProfiles);
  function showProfiles(items, selectedName = selectedProfile?.name) {
    selectedProfile = items.find(item => item.name === selectedName);
    profileFilter.hidden = items.length < 5;
    if (profileFilter.hidden) profileFilter.value = "";
    const recent = localStorage.getItem("wincmux.ssh.lastConnection");
    const ordered = [...items].sort((a,b) => Number(b.name === recent) - Number(a.name === recent));
    el("profiles").replaceChildren(...ordered.map(item => {
      const card = button(item.name, () => {
        if (!busy) fill(item);
      });
      const name = document.createElement("strong");
      name.textContent = item.name;
      name.title = item.name;
      card.replaceChildren(name);
      card.dataset.name = item.name;
      const endpoint = item.alias || `${item.user}@${item.host}${item.port === 22 ? "" : `:${item.port}`}`;
      for (const detail of [endpoint === item.name ? "" : endpoint, item.project?.path].filter(Boolean)) {
        const line = document.createElement("span");
        line.textContent = detail;
        line.title = detail;
        card.append(line);
      }
      const row = document.createElement("li");
      const reconnect = button("연결", () => {
        if (busy) return;
        fill(item);
        el("connectionForm").requestSubmit(el("connect"));
      });
      reconnect.className = "icon-control";
      reconnect.innerHTML = paneIcon.start;
      reconnect.title = item.name + " · " + window.wincmuxI18n.t(item.name === recent ? "최근 연결 다시 열기" : "연결");
      reconnect.setAttribute("aria-label", reconnect.title);
      const menu = document.createElement("details");
      const more = document.createElement("summary");
      more.className = "icon-control";
      more.innerHTML = paneIcon.more;
      more.title = item.name + " · " + window.wincmuxI18n.t("연결 옵션");
      more.setAttribute("aria-label", more.title);
      menu.addEventListener("keydown", event => {
        if (event.key === "Escape" && menu.open) {
          event.preventDefault();
          event.stopPropagation();
          menu.open = false;
          more.focus();
        }
      });
      menu.addEventListener("toggle", () => {
        more.innerHTML = menu.open ? paneIcon.close : paneIcon.more;
        more.title = item.name + " · " + window.wincmuxI18n.t(menu.open ? "Close menu" : "연결 옵션");
        more.setAttribute("aria-label", more.title);
      });
      menu.append(more, button("저장 목록에서 삭제", () => guarded(async () => {
        showProfiles((await rpc("forget", {name:item.name})).profiles);
        remoteFolders.forget(item.name);
        connectionFeedback(item.name + " 연결을 저장 목록에서 삭제했습니다.");
      })));
      row.append(card, reconnect, menu);
      return row;
    }));
    filterProfiles();
    updateProfileSelection();
  }

  function updateProfileSelection() {
    for (const card of el("profiles").querySelectorAll("button[data-name]")) {
      card.setAttribute("aria-pressed", String(card.dataset.name === selectedProfile?.name));
    }
  }

  function fill(item) {
    selectedProfile = item;
    for (const id of ["name", "alias", "host", "user", "port", "identity"]) el(id).value = item[id] || (id === "port" ? 22 : "");
    selectMode(Boolean(item.alias));
    updateProfileSelection();
  }
  function selectMode(fromWindows) {
    useAlias = fromWindows;
    el("windowsSshMode").setAttribute("aria-pressed", String(useAlias));
    el("newSshMode").setAttribute("aria-pressed", String(!useAlias));
    el("windowsSsh").disabled = !useAlias;
    el("windowsSsh").hidden = !useAlias;
    el("manual").disabled = useAlias;
    el("manual").hidden = useAlias;
    clearConnectionFeedback();
  }

  function showAliases(aliases) {
    el("aliases").replaceChildren(...aliases.map(alias => option(alias, alias)));
    el("aliasHint").textContent = aliases.length
      ? `Windows SSH 별칭 ${aliases.length}개 · OpenSSH 설정의 사용자·포트·키를 사용합니다.`
      : "SSH 설정을 열어 별칭을 추가하거나 직접 입력으로 연결하세요.";
  }

  async function refreshAliases() {
    const request = ++aliasRequest;
    const aliases = await rpc("aliases");
    if (request === aliasRequest) showAliases(aliases);
    return aliases.length;
  }

  el("editSshConfig").addEventListener("click", () => guarded(() => rpc("open-ssh-config")));
  el("refreshAliases").addEventListener("click", () => guarded(async () => {
    const count = await refreshAliases();
    connectionFeedback(`Windows SSH 별칭 ${count}개를 불러왔습니다.`);
  }));
  window.addEventListener("focus", () => {
    if (!localDocker && !connected && !busy && !el("authDialog").open) void refreshAliases().catch(() => {});
  });
  el("windowsSshMode").addEventListener("click", () => { selectMode(true); el("alias").focus(); });
  el("newSshMode").addEventListener("click", () => { selectMode(false); el("host").focus(); });
  el("pickKey").addEventListener("click", () => guarded(async () => {
    const selected = await rpc("pick-key");
    if (selected) {
      el("identity").value = selected;
      clearConnectionFeedback();
    }
  }));
  el("connectionForm").addEventListener("input", clearConnectionFeedback);
  function readProfile() {
    const alias = useAlias ? el("alias").value.trim() : "";
    const current = { name: el("name").value.trim(), alias, host: alias ? "" : el("host").value.trim(), user: alias ? "" : el("user").value.trim(), port: alias ? 22 : Number(el("port").value), identity: alias ? "" : el("identity").value.trim() };
    if (selectedProfile && ["name", "alias", "host", "user", "port", "identity"].every(key => selectedProfile[key] === current[key])) current.project = selectedProfile.project;
    return current;
  }
  async function auth(result) {
    el("authFields").replaceChildren();
    if (result.state === "tested") {
      challenge = null;
      el("authDialog").close();
      status("연결되지 않음");
      connectionFeedback("연결 테스트에 성공했습니다. 연결을 누르면 작업공간이 열립니다.", "success");
      el("registerAlias").hidden = !result.manual;
      focusConnectionAction("connect");
      return;
    }
    if (result.state === "connected") {
      challenge = null;
      el("authDialog").close();
      connected = true;
      el("setup").hidden = true;
      el("disconnect").hidden = false;
      el("workspaceSidebarToggle").hidden = false;
      el("workspace").hidden = false;
      profile.alias = result.alias || profile.alias;
      profile.name = result.name;
      localStorage.setItem("wincmux.ssh.lastConnection",profile.name);
      if (result.profiles) {
        showProfiles(result.profiles, profile.name);
        if (selectedProfile) fill(selectedProfile);
      }
      window.wincmuxWorkspaceTools.ssh(profile.alias);
      el("forgetPassword").hidden = !result.password_cached;
      el("connectionOptions").hidden = false;
      status(`${profile.alias || profile.host} · ${result.used_cached_password ? "저장된 비밀번호로 연결됨" : "SSH 연결 성공"}`);
      try {
        await restoreFolders(result);
      } catch (error) {
        el("browse").focus();
        alert([error, result.message].filter(Boolean).join("\n"));
        return;
      }
      if (result.message) window.wincmuxToast.show(result.message, "warning");
      return;
    }
    challenge = result;
    const host = result.state === "host_key";
    el("authTitle").textContent = host ? "SSH 서버 키 확인" : "SSH 인증";
    el("authMessage").textContent = host
      ? `${result.host}:${result.port}에 처음 연결합니다. 서버 관리자가 제공한 지문과 비교한 후 신뢰하세요.`
      : [result.message, result.instructions].filter(Boolean).join("\n");
    el("authFingerprint").hidden = !host;
    el("authFingerprint").textContent = host ? result.fingerprint : "";
    el("skipPassphrase").hidden = result.kind !== "passphrase";
    el("rememberLabel").hidden = testingConnection || result.kind !== "password";
    el("authSubmit").textContent = host ? "이 서버 신뢰" : result.kind === "passphrase" ? "키 잠금 해제" : "인증";
    for (const prompt of result.prompts || []) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      label.textContent = prompt.label;
      input.type = prompt.echo ? "text" : "password";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.maxLength = 2048;
      label.append(input);
      el("authFields").append(label);
    }
    if (!el("authDialog").open) el("authDialog").showModal();
    (el("authFields").querySelector("input") || el("authCancel")).focus();
  }
  el("connectionForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(async () => {
      profile = readProfile();
      clearConnectionFeedback();
      testingConnection = event.submitter?.id === "testConnect";
      el("rememberPassword").checked = false;
      const pending = testingConnection ? "SSH 연결 테스트 중…" : "SSH 서버에 연결 중…";
      status(pending);
      connectionFeedback(pending);
      await auth(await rpc(testingConnection ? "test-connect" : "connect", profile));
    });
  });
  el("registerAlias").addEventListener("click", () => {
    el("registerError").hidden = true;
    el("registerName").value = "";
    el("registerDialog").showModal();
  });
  el("registerCancel").addEventListener("click", () => el("registerDialog").close());
  el("registerForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(async () => {
      const alias = el("registerName").value.trim();
      try {
        const aliases = await rpc("register-alias", { alias });
        ++aliasRequest;
        showAliases(aliases);
        el("registerDialog").close();
        selectMode(true);
        el("alias").value = alias;
        connectionFeedback(`${alias} 별칭을 Windows SSH에 저장했습니다.`, "success");
        requestAnimationFrame(() => el("connect").focus());
      } catch (error) {
        el("registerError").textContent = String(error);
        el("registerError").hidden = false;
        el("registerName").focus();
      }
    });
  });
  let cancelPendingAuth = false;
  async function verifyAuth(operation, params) {
    const progress = el("authProgress");
    progress.textContent = "인증 확인 중…";
    progress.hidden = false;
    el("authCancel").disabled = false;
    try {
      const response = await rpc(operation, params);
      if (!cancelPendingAuth) return await auth(response);
    } catch (error) {
      if (!cancelPendingAuth) throw error;
    } finally {
      progress.hidden = true;
      if (cancelPendingAuth) {
        cancelPendingAuth = false;
        await disconnect();
        connectionFeedback("연결을 취소했습니다.");
      }
    }
  }
  el("authForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(async () => {
      if (!challenge) return;
      if (challenge.state === "host_key") return verifyAuth("confirm", { id: challenge.id });
      const fields = [...el("authFields").querySelectorAll("input")];
      const answers = fields.map(field => field.value);
      fields.forEach(field => { field.value = ""; });
      await verifyAuth("answer", { id: challenge.id, answers, remember: !testingConnection && challenge.kind === "password" && el("rememberPassword").checked });
    });
  });
  el("skipPassphrase").addEventListener("click", () => guarded(async () => {
    if (challenge) await verifyAuth("answer", { id: challenge.id, answers: [] });
  }));
  async function disconnect() {
    conversations.close();
    await rpc("disconnect");
    remoteFolders.disconnect();
    connected = false;
    challenge = null;
    target = null;
    lastPaths.clear();
    dockerItems = [];
    request += 1;
    el("authFields").replaceChildren();
    el("authDialog").close();
    for (const pane of panes) pane.dispose(false);
    environments.clear();
    scheduleRoster();
    activeEnvironment = null;
    window.dispatchEvent(new Event("wincmux:workspace-selected"));
    syncRemotePaneHighlight();
    el("panes").replaceChildren();
    el("environmentTabs").replaceChildren();
    updateOpenFolderList();
    el("paneGroupTabs").replaceChildren();
    el("paneGroupTabs").hidden = true;
    setViewerOpen(false);
    el("workspace").hidden = true;
    el("workspaceSidebarToggle").hidden = true;
    el("workspaceContext").hidden = true;
    el("workArea").hidden = true;
    el("disconnect").hidden = true;
    el("connectionOptions").hidden = true;
    el("connectionOptions").open = false;
    el("setup").hidden = false;
    el("container").replaceChildren(option("SSH 서버", ""));
    el("directory").value = "";
    clearConnectionFeedback();
    status("연결되지 않음");
  }
  el("disconnect").addEventListener("click", () => guarded(async () => {
    const count = [...panes].filter(pane => !pane.ended).length;
    const away = focusWindows?.warning([...panes]);
    if (count && !await window.confirm(window.wincmuxI18n.t(`Disconnect this workspace? Active terminals: ${count}.`) + (away ? "\n" + away : ""))) return;
    await disconnect();
  }));
  function cancelAuth(event) {
    event.preventDefault();
    if (!busy) return guarded(disconnect);
    if (el("authProgress").hidden || connected) return;
    cancelPendingAuth = true;
    el("authFields").replaceChildren();
    el("authDialog").close();
    connectionFeedback("연결 취소 중…");
  }
  el("authCancel").addEventListener("click", cancelAuth);
  el("authDialog").addEventListener("cancel", cancelAuth);
  el("saveProfile").addEventListener("click", () => guarded(async () => {
    const result = await rpc("save");
    profile.name = result.name;
    showProfiles(result.profiles, profile.name);
    status(`${profile.name} · 폴더 저장됨`);
  }));
  el("forgetPassword").addEventListener("click", () => guarded(async () => {
    await rpc("forget-password");
    el("connectionOptions").open = false;
    el("connectionOptions").hidden = true;
    el("disconnect").focus();
    el("forgetPassword").hidden = true;
    status("저장된 비밀번호 삭제됨");
  }));
  async function refreshContainers() {
    const select = el("container");
    const selected = select.value;
    try {
      const items = await rpc("containers");
      dockerItems = items;
      const placeholder = localDocker ? (items.length ? "컨테이너 선택" : "실행 중인 컨테이너 없음") : "SSH 서버";
      select.replaceChildren(option(placeholder, ""), ...items.map((item, index) => option(`${index + 1}. ${item.Names}`, item.ID)));
      select.value = items.some(item => item.ID === selected) ? selected : "";
      if (localDocker) {
        status(items.length ? `실행 중인 컨테이너 ${items.length}개` : "실행 중인 컨테이너 없음");
        if (!select.value) el("directory").value = "";
      } else if (!items.length) window.wincmuxToast.show("실행 중인 컨테이너가 없습니다.");
    } catch (error) {
      if (localDocker) {
        select.replaceChildren(option("Docker 목록을 불러올 수 없음", ""));
        status("로컬 Docker 연결 확인 필요");
      }
      throw error;
    } finally {
      updateContainerControls();
    }
    if (localDocker && !restoredDocker && !environments.size && select.options.length > 1) {
      const previous = await rpc("last-project");
      await restoreFolders(previous);
      restoredDocker = environments.size > 0;
    }
  }
  function updateContainerControls() {
    const select = el("container");
    const hasContainer = Boolean(select.value);
    select.toggleAttribute("data-container", hasContainer);
    select.title = select.selectedOptions[0]?.textContent || "";
    if (!localDocker) return;
    const selectedIndex = dockerItems.findIndex(item => item.ID === select.value);
    const chosen = dockerItems[selectedIndex];
    el("dockerPickerNumber").hidden = !chosen;
    el("dockerPickerNumber").textContent = chosen ? String(selectedIndex + 1) : "";
    el("dockerPickerName").textContent = chosen?.Names || select.selectedOptions[0]?.textContent || "컨테이너 선택";
    el("dockerPicker").title = chosen ? `${selectedIndex + 1}. ${chosen.Names}` : "컨테이너 선택";
    el("browse").disabled = !hasContainer;
  }
  el("container").addEventListener("change", () => {
    el("directory").value = lastPaths.get(el("container").value) || "";
    updateContainerControls();
  });
  function chooseContainer(item) {
    el("container").value = item.ID;
    el("container").dispatchEvent(new Event("change", { bubbles: true }));
  }
  let containerNumber = "";
  let containerNumberAt = 0;
  const selectContainerNumber = event => {
    if (!localDocker || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "/") {
      event.preventDefault();
      el("dockerPicker").click();
      return;
    }
    if (!/^\d$/.test(event.key)) return;
    event.preventDefault();
    const now = Date.now();
    containerNumber = now - containerNumberAt < 750 ? containerNumber + event.key : event.key;
    containerNumberAt = now;
    const item = dockerItems[Number(containerNumber) - 1];
    if (item) chooseContainer(item);
  };
  for (const id of ["container", "dockerPicker"]) el(id).addEventListener("keydown", selectContainerNumber);
  function showDockerChoices() {
    const query = el("dockerFilter").value.trim().toLowerCase();
    const number = /^#?([1-9]\d*)$/.exec(query);
    const matches = dockerItems.map((item, index) => ({ item, number: index + 1 }))
      .filter(({ item, number: index }) => number ? index === Number(number[1]) : `${item.Names} ${item.Image}`.toLowerCase().includes(query));
    const list = el("dockerList");
    list.replaceChildren(...matches.map(({ item, number: index }) => {
      const choice = button("", () => guarded(async () => {
        chooseContainer(item);
        el("dockerDialog").close();
        await browse(el("directory").value || ".");
      }));
      choice.className = "docker-choice";
      const number = document.createElement("span");
      number.className = "docker-choice-number";
      number.textContent = String(index);
      const label = document.createElement("span");
      label.className = "docker-choice-label";
      const name = document.createElement("span"), separator = document.createElement("span"), image = document.createElement("span");
      name.className = "docker-choice-name";
      name.textContent = item.Names;
      separator.className = "docker-choice-separator";
      separator.textContent = " · ";
      image.className = "docker-choice-image";
      image.textContent = item.Image;
      label.append(name, separator, image);
      label.setAttribute("data-i18n-ignore", "");
      choice.title = label.textContent;
      choice.setAttribute("aria-label", `${index}. ${item.Names}, ${item.Image}`);
      if (item.ID && el("container").value === item.ID) choice.setAttribute("aria-current", "true");
      choice.insertAdjacentHTML("afterbegin", paneIcon.container);
      choice.append(number, label);
      return choice;
    }));
    if (!matches.length) list.textContent = dockerItems.length ? "검색 결과가 없습니다." : "실행 중인 컨테이너가 없습니다.";
  }
  async function loadDockerDialog() {
    el("dockerList").textContent = "컨테이너 확인 중…";
    try {
      await refreshContainers();
      showDockerChoices();
    } catch (error) {
      el("dockerList").textContent = String(error);
    }
  }
  const openDockerChoices = () => guarded(async () => {
    el("dockerFilter").value = "";
    el("dockerDialog").showModal();
    el("dockerFilter").focus();
    await loadDockerDialog();
  });
  el("dockerAttach").addEventListener("click", openDockerChoices);
  el("dockerPicker").addEventListener("click", openDockerChoices);
  el("workspaceStart").addEventListener("click", () => {
    if (localDocker) openDockerChoices();
    else {
      setSidebarCollapsed(false, false);
      el("browse").click();
    }
  });
  el("dockerRefresh").addEventListener("click", () => guarded(loadDockerDialog));
  el("dockerCancel").addEventListener("click", () => el("dockerDialog").close());
  el("dockerFilter").addEventListener("input", showDockerChoices);
  el("dockerFilter").addEventListener("keydown", event => {
    if (event.key !== "Enter" || !/^#?[1-9]\d*$/.test(el("dockerFilter").value.trim())) return;
    const choice = el("dockerList").querySelector("button");
    if (!choice) return;
    event.preventDefault();
    choice.click();
  });
  el("targetForm").addEventListener("submit", event => {
    event.preventDefault();
    if (!el("directory").value) return;
    guarded(async () => {
      const environment = await openProject();
      environment.focused?.focus();
    });
  });
  function createPaneGroup(environment, name = `Group ${++paneGroupNumber}`) {
    const group = { id: crypto.randomUUID(), name, isDefault: !environment.groups.length, favorite: false, root: document.createElement("div"), hiddenRoot: document.createElement("div"), focused: null };
    group.root.className = "pane-group-root";
    group.hiddenRoot.className = "hidden-pane-storage";
    group.hiddenRoot.hidden = true;
    group.root.hidden = true;
    environment.groups.push(group);
    environment.root.append(group.root, group.hiddenRoot);
    switchPaneGroup(environment, group);
    return group;
  }
  function switchPaneGroup(environment, group) {
    if (!environment.groups.includes(group)) return;
    if (environment.activeGroup) environment.activeGroup.root.hidden = true;
    environment.activeGroup = group;
    group.root.hidden = environment !== activeEnvironment;
    environment.focused = group.focused && !group.focused.hidden ? group.focused : null;
    if (environment === activeEnvironment) {
      syncRemotePaneHighlight();
      renderPaneGroups();
      updateEqualize();
      refitEnvironment(environment);
    }
  }
  function syncRemotePaneHighlight() {
    const pane = activeEnvironment?.focused;
    window.wincmuxPaneOverview.selection(pane?.node);
    if (pane === highlightedRemotePane) return;
    highlightedRemotePane?.node.classList.remove("current-pane");
    highlightedRemotePane?.node.removeAttribute("aria-labelledby");
    highlightedRemotePane?.heading.removeAttribute("aria-current");
    highlightedRemotePane = pane;
    pane?.node.classList.add("current-pane");
    if (pane) {
      pane.heading.id ||= `remote-pane-name-${pane.managementId}`;
      pane.node.setAttribute("role", "group");
      pane.node.setAttribute("aria-labelledby", pane.heading.id);
    }
    pane?.heading.setAttribute("aria-current", "true");
    window.wincmuxGroupStatus.refresh();
  }
  const floatingKey = pane => JSON.stringify([pane.environment.key,pane.managementId,pane.id,pane.launch]);
  void window.wincmuxInput.register({
    open:()=>activeEnvironment?.focused?.openInput(),
    focus:()=>activeEnvironment?.focused?.focus(),
    closeDialog:()=>{for(const pane of panes)pane.closeInput();},
    current(pin){
      const env=activeEnvironment;
      const pane=pin ? [...panes].find(item=>floatingKey(item)===pin) : env?.focused;
      if(!env || !pane?.id || pane.ended || pane.focusOwner || !panes.has(pane) || pane.hidden || pane.environment!==env || pane.group!==env.activeGroup)return null;
      const input=pane.inputState();
      if(!input)return null;
      const project=env.project;
      const container=project.container && (dockerItems.find(item=>item.ID===project.container)?.Names || project.container.slice(0,12));
      const host=[!localDocker && (profile?.alias || profile?.host),container].filter(Boolean).join(" · ");
      const info={kind:localDocker?"docker":container?"ssh-docker":"ssh",host,path:project.path,
        workspace:env.tab.querySelector(".environment-label")?.textContent || project.path,
        group:pane.group.name,title:pane.heading.textContent,provider:pane.launch,status:pane.activity?.state,
        conversation_id:pane.activity?.conversation_id,request_epoch:pane.activity?.request_epoch ?? 0};
      return {key:floatingKey(pane),info,...input};
    }
  });
  function remoteSelectionSource(origin = null) {
    const env = origin?.environment || activeEnvironment;
    if (!env) return;
    const project = env.project;
    const provider = window.wincmuxActivity.providerName;
    const targets = () => env !== activeEnvironment ? [] : [...panes].filter(p =>
      p !== origin && p.environment === env && p.id && !p.ended && !p.disconnected && !p.stopped &&
      provider(p.launch) && !p.inputState()?.shell
    ).map(p => ({pane:p, version:p.id, provider:p.launch, tool:provider(p.launch),
      group:p.group.name, name:p.baseName, conversation:p.activity?.conversation_id,epoch:p.activity?.request_epoch}));
    return {
      fields: [["Environment", localDocker ? "Docker" : project.container ? "SSH · Docker" : "SSH"],
        ["Workspace", env.tab.querySelector(".environment-label")?.textContent || project.path],
        ["Terminal", origin?.baseName], ["Agent", provider(origin?.foreground || origin?.launch)],
        ["Starting directory", project.path]],
      targets,
      select(row) {
        const pane = row.pane;
        if (!targets().some(item => item.pane === pane && item.version === row.version &&
            item.provider === row.provider && item.conversation === row.conversation && item.epoch === row.epoch)) return;
        if (pane.hidden) restorePane(pane);
        else if (env.activeGroup !== pane.group) switchPaneGroup(env, pane.group);
        selectRemotePane(pane);
        const input = window.wincmuxInput.current();
        if (input?.editor === pane.inputState()?.editor) return input;
      }
    };
  }
  function selectRemotePane(pane) {
    if (pane.environment !== activeEnvironment || pane.group !== activeEnvironment.activeGroup || pane.hidden) return;
    const changed = pane.environment.focused !== pane;
    pane.environment.focused = pane.group.focused = pane;
    syncRemotePaneHighlight();
    if (changed) window.dispatchEvent(new Event("wincmux:input-history-context"));
  }
  function renderPaneGroups(focusGroup = null) {
    const nav = el("paneGroupTabs");
    const environment = activeEnvironment;
    refreshRemoteActivity();
    const scrollTop = nav.scrollTop;
    nav.replaceChildren();
    nav.hidden = !environment;
    const context = el("remoteGroupsContext");
    context.hidden = !environment;
    if (!environment) return;
    const folderName = environment.tab.querySelector(".environment-label")?.textContent ?? "";
    context.textContent = folderName;
    context.title = environment.tab.title;
    const groups = [...environment.groups].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || Number(b.favorite) - Number(a.favorite));
    for (const group of groups) {
      const row = document.createElement("div");
      row.className = "pane-group-tab";
      row.classList.toggle("move-target", Boolean(movingPane && movingPane.group !== group));
      const tab = button(group.name, () => {
        if (movingPane && movingPane.group !== group) { movePaneToGroup(movingPane, group); return; }
        switchPaneGroup(environment, group);
        environment.focused?.focus();
      });
      tab.setAttribute("aria-pressed", String(group === environment.activeGroup));
      tab.setAttribute("data-i18n-ignore", "");
      tab.dataset.terminalFavorite = String(group.favorite);
      function updateGroupName() {
        const count = [...panes].filter(pane => pane.group === group).length;
        groupName.textContent = group.name;
        tab.setAttribute("aria-label", group.name);
        tab.title = `${group.name} · ${window.wincmuxI18n.t(`${count} terminals`)} · ${folderName}`;
      }
      const groupName = document.createElement("span");
      groupName.className = "environment-label";
      tab.replaceChildren(groupName);
      updateGroupName();
      const activity = sidebarActivitySummary();
      activity.id = `group-activity-${group.id}`;
      tab.setAttribute("aria-describedby", activity.id);
      group.activityLabel = activity;
      window.wincmuxGroupStatus.bind({
        tab,badge:activity,key:group.id,name:()=>group.name,
        rows:()=>[...panes].filter(p=>p.group===group).map(p=>({
          id:p.managementId,version:p.id,name:p.baseName,hidden:p.hidden,
          running:!!p.id && !p.ended,ended:p.ended,selected:p===highlightedRemotePane,
          activity:p.activity,launch:p.foreground || p.launch,shellReady:p.shellReady,
          disconnected:p.disconnected,stopped:p.stopped,exit:p.exit
        })),
        manage:()=>openRemoteTerminalManager(environment,group),
        jump:row=>{
          const p=[...panes].find(item=>item.managementId===row.id && item.group===group);
          if (!p || environment!==activeEnvironment) return;
          if (p.hidden) restorePane(p);
          else switchPaneGroup(environment,group);
          p.focus();
        }
      });
      const title = document.createElement("span");
      title.className = "environment-row-title";
      title.append(groupName, activity);
      tab.insertAdjacentHTML("afterbegin", paneIcon.group);
      tab.append(title);
      const more = paneAction("more", "Group actions");
      function renameGroup() {
        renameRemoteTerminalItem("Rename group", "Group name", group.name, 32, name => {
          if (environment.groups.some(other => other !== group && other.name === name)) {
            return "A group with this name already exists.";
          }
          group.name = name;
          updateGroupName();
          refreshHiddenPanes();
        });
      }
      terminalManager.bindMenu(tab, tab, () => [
        { icon: "add", label: "New terminal in group", run: () => guarded(() => {
          switchPaneGroup(environment, group);
          return openTerminal("shell");
        }) },
        !group.isDefault && { icon: "edit", label: "Rename group", run: renameGroup },
        { icon: "star", label: group.favorite ? "Remove favorite" : "Add favorite", run: () => {
          group.favorite = !group.favorite;
          renderPaneGroups(group);
        } },
        { icon: "group", label: "Manage group terminals", run: () => openRemoteTerminalManager(environment, group) },
        { icon: "closePane", label: "Close group terminals…", danger: true,
          disabled: !remoteTerminalRows(environment, group).some(row => !row.favorite),
          run: () => openRemoteTerminalManager(environment, group, "unstarred") },
        { icon: "closeSession", label: "Close all terminals in group…", danger:true,
          disabled: !remoteTerminalRows(environment, group).length,
          run: () => openRemoteTerminalManager(environment, group, "all") },
        !group.isDefault && { icon: "trash", label: "Delete group…", danger: true, run: () => guarded(() => deleteRemotePaneGroup(environment, group)) }
      ], more);
      row.append(tab, more);
      nav.append(row);
      if (group === focusGroup) more.focus({ preventScroll: true });
    }
    nav.scrollTop = scrollTop;
    const activeRow = nav.querySelector('[aria-pressed="true"]')?.closest(".pane-group-tab");
    if (activeRow) revealEnvironmentRow(activeRow, nav);
    const addGroup = button("그룹 추가", () => {
      const source = movingPane;
      const group = createPaneGroup(environment);
      if (source) { movePaneToGroup(source, group); return; }
      status(`${group.name}을 만들었습니다. 이 그룹에서 터미널을 열 수 있습니다.`);
      el("newTerminal").focus();
    });
    addGroup.className = "icon-control";
    addGroup.insertAdjacentHTML("afterbegin", paneIcon.add);
    nav.append(addGroup);
  }
  const renameDialog = el("renameRemoteTerminalDialog");
  const renameInput = el("renameRemoteTerminalName");
  let saveRemoteTerminalName;
  function renameRemoteTerminalItem(title, label, value, maxLength, save) {
    if (renameDialog.open) return;
    el("renameRemoteTerminalTitle").textContent = title;
    el("renameRemoteTerminalLabel").textContent = label;
    renameInput.maxLength = maxLength;
    renameInput.value = value;
    renameInput.setCustomValidity("");
    saveRemoteTerminalName = save;
    renameDialog.showModal();
    renameInput.select();
  }
  el("cancelRemoteTerminalRename").addEventListener("click", () => renameDialog.close());
  renameInput.addEventListener("input", () => renameInput.setCustomValidity(""));
  renameDialog.querySelector("form").addEventListener("submit", event => {
    event.preventDefault();
    const name = renameInput.value.trim();
    const message = name ? saveRemoteTerminalName(name) : "Enter a name.";
    if (message) {
      renameInput.setCustomValidity(window.wincmuxI18n.t(message));
      renameInput.reportValidity();
    } else renameDialog.close();
  });

  function remoteCloseWarning(environment) {
    return environment.project.container
      ? "Closing these terminals ends their running work. The Docker container stays running."
      : "Closing these terminals ends their running work. The SSH connection stays open.";
  }
  async function deleteRemotePaneGroup(environment, group) {
    const target = environment.groups.find(item => item.isDefault);
    if (!target || group.isDefault) return;
    const t = window.wincmuxI18n.t;
    const prompt = t(`Delete group ${group.name}?`) + "\n" + t("All terminals, including hidden ones, move to Default. Running sessions stay open.");
    if (!await window.confirm(prompt)) return;
    if (environments.get(environment.key) !== environment || !environment.groups.includes(group) || !environment.groups.includes(target)) return;
    for (const pane of panes) {
      if (pane.group !== group) continue;
      if (pane.hidden) {
        pane.group = target;
        target.hiddenRoot.append(pane.node);
      } else {
        movePaneToGroup(pane,target,{defer:true});
        target.focused ??= pane;
      }
    }
    group.root.remove();
    group.hiddenRoot.remove();
    environment.groups.splice(environment.groups.indexOf(group), 1);
    if (environment.activeGroup === group) switchPaneGroup(environment, environment.groups[0]);
    else renderPaneGroups();
    refreshHiddenPanes();
  }
  function remoteActivityRow(pane) {
    return { id: pane.id, workspaceId: pane.environment.key, remoteConversation: true,
      noticeWorkspace:pane.environment.project.notification_workspace, paneLabel:pane.heading.textContent,
      conversationId: pane.activity?.conversation_id, conversationProvider: pane.activity?.work_provider,
      workspaceName: [localDocker ? "Docker" : profile?.alias || profile?.host || "SSH", pane.environment.tab.title].join(" · "),
      setupProvider: window.wincmuxActivity.setupProvider(pane.activity, pane.launch), state: pane.activity?.state || "unknown", source: pane.activity?.source, completedAt: pane.activity?.completed_at_ms, changedAt: pane.activity?.changed_at_ms, message: window.wincmuxProviders.some(p => p.id === pane.launch) && pane.environment.workReportSupported === false
        ? window.wincmuxI18n.t("Install Python 3 in this environment to enable task summaries.")
        : window.wincmuxActivity.description(pane.activity, pane.launch),
      finishedReport: Boolean(pane.activity?.work_provider && pane.activity?.work_excerpt && pane.activity?.state === "idle"),
      name: window.wincmuxActivity.providerName(pane.activity?.work_provider) || pane.heading.textContent, group: pane.group.name };
  }
  function refreshRemoteActivity() {
    window.wincmuxPaneOverview?.refresh();
    scheduleRoster();
    refreshActivity();
    for (const environment of environments.values()) {
      const live = [...panes].filter(pane => pane.environment === environment && !pane.ended);
      window.wincmuxActivity.renderSummary(environment.activityLabel, live.map(item => item.activity), { compact: true });
      for (const group of environment.groups) {
        if (group.activityLabel?.isConnected) window.wincmuxGroupStatus.render(group.activityLabel);
      }
    }
  }
  window.addEventListener("wincmux:languagechange", refreshRemoteActivity);
  function remoteTerminalRows(environment, group) {
    if (environments.get(environment.key) !== environment) return [];
    return [...panes].filter(pane => pane.environment === environment && (!group || pane.group === group)).map(pane => ({
      id: pane.managementId, version: pane.id ?? null, name: pane.heading.textContent,
      group: pane.group.name, hidden: pane.hidden, running: !pane.ended, ended: pane.ended,
      startedAt: pane.startedAt, ...terminalMetadata.get(pane.managementId),
      groupId: pane.group.id, movable: !pane.hidden && (Boolean(pane.id) || pane.ended)
    }));
  }
  function toggleRemoteFavorite(pane) {
    terminalMetadata.toggle(pane.managementId);
    pane.heading.dataset.terminalFavorite = String(terminalMetadata.get(pane.managementId).favorite);
  }
  function openRemoteTerminalManager(environment, group, initial) {
    const recordFor = row => [...panes].find(pane => pane.managementId === row.id);
    terminalManager.open({
      name: group ? `${environment.tab.title} · ${group.name}` : environment.tab.title,
      list: () => remoteTerminalRows(environment, group),
      toggle: row => { const pane = recordFor(row); if (pane) toggleRemoteFavorite(pane); },
      get warning() {
        const away = focusWindows?.warning([...panes].filter(pane => pane.environment === environment && (!group || pane.group === group)), true);
        const base = remoteCloseWarning(environment);
        return away ? window.wincmuxI18n.t(base) + " " + away : base;
      },
      groups: () => environments.get(environment.key) === environment
        ? environment.groups.map(({ id, name }) => ({ id, name }))
        : [],
      async move(rows, groupId) {
        if (environments.get(environment.key) !== environment) {
          throw new Error("The terminal list changed. Review the selection again.");
        }
        const target = environment.groups.find(entry => entry.id === groupId);
        if (!target) throw new Error("The terminal list changed. Review the selection again.");
        const selected = [];
        for (const row of rows) {
          const pane = recordFor(row);
          if (!pane || pane.environment !== environment || (pane.id ?? null) !== (row.version ?? null)
              || pane.hidden || (!pane.id && !pane.ended) || !environment.groups.includes(pane.group)) {
            throw new Error("The terminal list changed. Review the selection again.");
          }
          selected.push(pane);
        }
        const moving = selected.filter(pane => pane.group !== target);
        if (!moving.length) return;
        for (const pane of moving) movePaneToGroup(pane, target, { defer: true });
        finishPaneGroupMove(moving.at(-1), target, { silent: true });
      },
      async close(rows) {
        const selected = rows.map(recordFor);
        if (selected.some(pane => !pane || (!pane.id && !pane.ended))) {
          throw new Error("A selected terminal is still starting. Try again once it is ready.");
        }
        try {
          for (const pane of selected) await pane.dispose(true, false);
        } finally {
          updateEqualize();
          refreshHiddenPanes();
          if (activeEnvironment === environment) renderPaneGroups();
        }
      },
      report: status
    }, initial);
  }
  const hiddenPicker = window.wincmuxHiddenTerminalPicker({
    hiddenPanesBtn: el("hiddenRemotePanes"), hiddenPanesPopover: el("hiddenRemotePanesList"),
    selected: () => activeEnvironment,
    hiddenPanesForWorkspace: () => [...panes].filter(pane => pane.environment === activeEnvironment && pane.hidden)
      .map(pane => ({ id: pane.id, session_id: pane.id, label: pane.heading.textContent, pane })),
    groupOf: row => row.pane.group, report: alert,
    hiddenPaneHandlers: {
      async restoreHiddenPane(id, direction) {
        const pane = [...panes].find(item => item.id === id && item.hidden && item.environment === activeEnvironment);
        if (!pane) return;
        hiddenPicker.closeHiddenPanesPopover();
        restorePane(pane, direction);
      },
      async terminateHiddenPane(id) {
        const pane = [...panes].find(item => item.id === id && item.hidden && item.environment === activeEnvironment);
        if (pane && await window.confirm(window.wincmuxI18n.t("End this hidden terminal and its running work?"))) await pane.dispose();
      }
    }
  });
  hiddenPicker.bindHiddenPaneUi();
  function refreshHiddenPanes() { hiddenPicker.refreshHiddenPanesUi(); window.wincmuxGroupStatus.refresh(); }
  function hidePane(pane) {
    if (!panes.has(pane) || pane.hidden) return;
    if (movingPane === pane) clearPaneMove();
    window.wincmuxRemoteLayout.remove(pane.node);
    pane.group.hiddenRoot.append(pane.node);
    pane.hidden = true;
    if (pane.group.focused === pane) pane.group.focused = [...panes].find(other => other.group === pane.group && !other.hidden) ?? null;
    if (pane.environment.focused === pane) pane.environment.focused = pane.group.focused;
    syncRemotePaneHighlight();
    updateEqualize();
    refreshHiddenPanes();
    pane.environment.focused?.focus();
  }
  function restorePane(pane, direction = "horizontal") {
    if (!panes.has(pane) || !pane.hidden) return;
    const group = pane.group;
    const anchor = group.focused?.node ?? [...panes].findLast(other => other.group === group && other !== pane && !other.hidden)?.node;
    window.wincmuxRemoteLayout.mount(group.root, pane.node, anchor, direction === "vertical" ? "down" : "right");
    pane.hidden = false;
    switchPaneGroup(pane.environment, group);
    selectRemotePane(pane);
    updateEqualize();
    refreshHiddenPanes();
    pane.fit();
    pane.focus();
  }
  function sidebarActivitySummary() {
    const activity = document.createElement("small");
    activity.className = "activity-summary activity-summary-compact";
    activity.setAttribute("role", "img");
    return activity;
  }
  const folderList = window.wincmuxFolderList({
    el, environments, active: () => activeEnvironment,
    scope: localDocker ? "docker" : "ssh", icons: paneIcon
  });
  function updateOpenFolderList(reveal) {
    folderList.render(reveal);
  }
  function revealEnvironmentRow(row, list = el("environmentTabs")) {
    const { top, bottom } = row.getBoundingClientRect();
    const listTop = list.getBoundingClientRect().top + list.clientTop;
    const listBottom = listTop + list.clientHeight;
    if (top < listTop) list.scrollTop += top - listTop;
    else if (bottom > listBottom) list.scrollTop += bottom - listBottom;
  }
  async function selectFolder(environment) {
    await switchEnvironment(environment);
    if (environment.restored && ![...panes].some(p => p.environment === environment)) {
      await openTerminal("shell");
    }
    environment.restored = false;
    environment.focused?.focus();
  }
  async function openProject(requested = null, launchTerminal = true, background = false) {
    const launch = activeEnvironment?.focused?.launch ?? "shell";
    const project = await rpc("set-target", requested ?? { path: el("directory").value || ".", container: el("container").value || null });
    lastPaths.set(project.container || "", project.path);
    const key = JSON.stringify([project.container, project.path]);
    let environment = environments.get(key);
    if (!environment) {
      const root = document.createElement("div");
      root.className = "environment-panes";
      const name = dockerItems.find(item => item.ID === project.container)?.Names || (project.container ? "Docker" : "SSH 서버");
      const tab = button("", () => guarded(() => selectFolder(environment)));
      tab.title = environmentLocation(project);
      const activity = sidebarActivitySummary();
      activity.id = `folder-activity-${crypto.randomUUID()}`;
      tab.setAttribute("aria-label", tab.title);
      tab.setAttribute("aria-describedby", activity.id);
      const folder = document.createElement("span");
      folder.className = "environment-label";
      folder.setAttribute("data-i18n-ignore", "");
      const pathParts = project.path.split("/").filter(Boolean);
      folder.textContent = pathParts.at(-1) || project.path;
      const location = document.createElement("span");
      location.className = "environment-location";
      const parent = pathParts.length > 2 ? `…/${pathParts.at(-2)}` : `/${pathParts.at(-2) ?? ""}`;
      location.textContent = project.container ? `${name} · ${parent}` : parent;
      location.setAttribute("data-i18n-ignore", "");
      const label = document.createElement("span");
      label.className = "environment-tab-text";
      const title = document.createElement("span");
      title.className = "environment-row-title";
      title.append(folder, activity);
      label.append(title, location);
      tab.insertAdjacentHTML("afterbegin", paneIcon.folder);
      tab.append(label);
      const controls = document.createElement("div");
      controls.className = "environment-tab";
      controls.append(tab);
      window.wincmuxAppearance.bind(controls, ["remote",project.account_scope ?? key,project.path], tab, folder);
      environment = { key, project, root, tab, controls, activityLabel: activity, open: false, view: "files", folder: "", treeRoot: "", treeOpen: new Set(), page: 0, focused: null, groups: [], activeGroup: null };
      folderList.bind(environment);
      const close = paneAction("close", `Close folder ${tab.title}`, () => requestEnvironmentClose(environment));
      close.classList.add("environment-close");
      const settings = paneAction("more", "Workspace actions");
      terminalManager.bindMenu(tab, tab, () => [
        ...folderList.actions(environment),
        { icon: "sessions", label: "Manage terminals", run: () => openRemoteTerminalManager(environment) },
        { icon: "code", label: "CodeGraph", run: async () => {
          await switchEnvironment(environment);
          window.wincmuxGraph.open(environment.project.notification_workspace);
        } },
        { icon: "account", label: "Default profiles", run: () => accounts.workspace(accountContext(environment)) }
      ], settings);
      if (window.wincmuxFocus?.shortcut) {
        controls.append(window.wincmuxFocus.shortcut(focusKey(environment), folder.textContent, () => remoteFocusContext(environment)));
        controls.classList.add("has-focus-shortcut");
      }
      controls.append(settings, close);
      environments.set(key, environment);
      el("panes").append(root);
      el("environmentTabs").append(controls);
      if (background) controls.hidden = true;
      createPaneGroup(environment, "Default");
    }
    environment.project = project;
    if (background) {
      environment.restored = true;
      environment.root.hidden = true;
      return environment;
    }
    activateEnvironment(environment);
    if (!launchTerminal || [...panes].some(pane => pane.environment === environment)) return environment;
    try {
      await openTerminal(launch);
    } catch (error) {
      if (launch !== "shell") await openTerminal("shell");
      throw error;
    }
    return environment;
  }

  function requestEnvironmentClose(environment) {
    if (busy) return;
    const count = [...panes].filter(pane => pane.environment === environment && !pane.ended).length;
    if (!count) {
      void guarded(() => closeEnvironment(environment));
      return;
    }
    pendingEnvironmentClose = environment;
    el("closeEnvironmentTitle").textContent = environment.project.container ? "Docker 작업환경 닫기" : "원격 폴더 닫기";
    el("closeEnvironmentTarget").textContent = environment.tab.title + " · " + window.wincmuxI18n.t(`${count} terminals`);
    el("closeEnvironmentWarning").textContent = environment.project.container
      ? "이 탭의 터미널과 실행 중인 작업이 종료됩니다. Docker 컨테이너는 계속 실행됩니다."
      : "이 폴더 탭의 터미널과 실행 중인 작업이 종료됩니다. SSH 연결은 유지됩니다.";
    const away = focusWindows?.warning([...panes].filter(pane => pane.environment === environment));
    if (away) el("closeEnvironmentWarning").append(document.createElement("br"), away);
    el("closeEnvironmentDialog").showModal();
  }
  el("closeEnvironmentDialog").addEventListener("close", () => { pendingEnvironmentClose = null; });
  el("cancelCloseEnvironment").addEventListener("click", () => el("closeEnvironmentDialog").close());
  el("confirmCloseEnvironment").addEventListener("click", () => {
    const environment = pendingEnvironmentClose;
    el("closeEnvironmentDialog").close();
    if (environment) void guarded(() => closeEnvironment(environment));
  });

  async function closeEnvironment(environment) {
    const { path, container } = environment.project;
    const order = folderList.order();
    const index = order.indexOf(environment);
    const next = order[index + 1] ?? order[index - 1];
    const result = await rpc("close-target", environment.project);
    if (result.profiles) showProfiles(result.profiles);
    for (const pane of panes) {
      if (pane.environment === environment) await pane.dispose(false);
    }
    environments.delete(environment.key);
    rememberFolders();
    scheduleRoster();
    environment.controls.remove();
    environment.root.remove();
    updateOpenFolderList();
    const remaining = [...environments.values()];
    const targetKey = container || "";
    if (lastPaths.get(targetKey) === path) {
      const other = remaining.findLast(item => (item.project.container || "") === targetKey);
      if (other) lastPaths.set(targetKey, other.project.path);
      else lastPaths.delete(targetKey);
    }
    if (environment !== activeEnvironment) {
      folderList.focusVisible();
      return;
    }
    activeEnvironment = null;
    window.dispatchEvent(new Event("wincmux:workspace-selected"));
    syncRemotePaneHighlight();
    target = null;
    updateWorkspaceContext();
    if (!remaining.length) setSidebarCollapsed(false);
    el("workArea").hidden = true;
    el("container").value = "";
    el("directory").value = localDocker ? "" : lastPaths.get("") || "";
    updateContainerControls();
    updateEqualize();
    renderPaneGroups();
    refreshHiddenPanes();
    await setViewerOpen(false);
    if (next) {
      await selectFolder(next);
      if (next.focused) next.focused.focus();
      else next.tab.focus();
    } else {
      el(localDocker ? "dockerPicker" : "browse").focus();
    }
  }

  async function switchEnvironment(environment) {
    if (environment === activeEnvironment) return;
    if (movingPane) clearPaneMove();
    environment.project = await rpc("set-target", environment.project);
    activateEnvironment(environment);
  }

  function alertPane(row) {
    const live = [...panes].filter(item => !item.ended && item.environment.project.notification_workspace === row.workspace_id);
    return live.find(item => item.id === row.resumed_session_id) ?? live.find(item => item.id === row.session_id);
  }

  async function focusAlertTarget(row) {
    const pane = alertPane(row);
    let environment = pane?.environment ?? [...environments.values()].find(item => item.project.notification_workspace === row.workspace_id);
    if (environment) await switchEnvironment(environment);
    else environment = await openProject(await rpc("alert-project", { notification_id: row.id }), false);
    if (environment?.project.notification_workspace !== row.workspace_id) throw Error(window.wincmuxI18n.t("The notification workspace is unavailable."));
    if (pane) {
      if (pane.hidden) restorePane(pane);
      else switchPaneGroup(environment, pane.group);
      pane.node.scrollIntoView({ block:"nearest" });
      if (focusWindows?.reveal(pane)) return;
      pane.focus();
      window.wincmuxNoticeHighlight(pane.node);
    } else if (row.session_id) {
      const saved = notificationResumeContext(row);
      const overrides = saved ? { [saved.provider]: saved.profile_id } : {};
      if (saved) {
        let result;
        try {
          result = await openTerminal(saved.provider, null, null, null, saved.id, false, overrides);
        } catch (error) { window.wincmuxToast.show(error, "warning"); }
        if (result) {
          await rpc("alert-link", { notification_id: row.id, session_id: result.id });
          return;
        }
      }
      conversations.open({ provider: saved?.provider, accountProfiles: overrides });
    }
  }

  function activateEnvironment(environment) {
    if (activeEnvironment && activeEnvironment !== environment) conversations.close();
    if (activeEnvironment && activeEnvironment !== environment) {
      Object.assign(activeEnvironment, { view, folder, treeRoot, treeOpen, page });
      activeEnvironment.root.hidden = true;
      activeEnvironment.tab.setAttribute("aria-pressed", "false");
    }
    const changing = activeEnvironment !== environment;
    activeEnvironment = environment;
    rememberFolders();
    window.dispatchEvent(new Event("wincmux:workspace-selected"));
    syncRemotePaneHighlight();
    target = environment.project;
    el("sshMcpStart").hidden = !(el("newClaude") || el("newCodex"));
    window.dispatchEvent(new Event("wincmux-profile-context"));
    folderPicker.refresh();
    updateWorkspaceContext();
    environment.root.hidden = false;
    environment.activeGroup.root.hidden = false;
    environment.tab.setAttribute("aria-pressed", "true");
    updateOpenFolderList(environment);
    revealEnvironmentRow(environment.controls);
    el("container").value = target.container || "";
    el("directory").value = target.path;
    updateContainerControls();
    el("workArea").hidden = false;
    renderPaneGroups();
    updateEqualize();
    refreshHiddenPanes();
    if (!changing) return;
    ({ view, folder, treeRoot, treeOpen, page } = environment);
    updateFileTabs();
    void viewerTask(() => setViewerOpen(environment.open));
  }
  const browse = window.wincmuxRemoteDirectory({ el, button, guarded, rpc });
  el("browse").addEventListener("click", () => guarded(() => {
    return browse(el("directory").value || ".");
  }));
  el("browseCancel").addEventListener("click", () => el("directoryDialog").close());
  el("browsePick").addEventListener("click", () => {
    if (busy || !el("directoryDialog").open) return;
    el("directory").value = browse.path();
    el("directoryDialog").close();
    el("targetForm").requestSubmit();
  });
  el("openCode").addEventListener("click", () => guarded(async () => {
    const container = target?.container;
    await rpc("vscode");
    if (container) {
      const name = dockerItems.find(item => item.ID === container)?.Names || container;
      window.wincmuxToast.show(`VS Code에서 Dev Containers: Attach to Running Container…를 실행해 ${name} 컨테이너를 선택하세요.\n컨테이너에서 ${target.path} 폴더를 여세요.`);
    }
  }));

  function showAgentInstall(guide, launch, environment, source, direction) {
    const dialog = el("agentInstallDialog");
    el("agentInstallTitle").textContent = `${launchLabels[launch]} 설치`;
    el("agentInstallTarget").textContent = `CLI 실행 파일을 찾지 못했습니다. ${environment.tab.title}에서 설치할 수 있습니다.`;
    el("agentInstallRequirements").textContent = `필요한 환경 · 인터넷 연결, ${guide.requires}`;
    const missing = el("agentInstallMissing");
    missing.hidden = guide.missing_tools.length === 0;
    const prepareDependencies = window.wincmuxProviders.some(p => p.id === launch);
    const missingNames = guide.missing_tools.join(", ");
    missing.textContent = prepareDependencies
      ? `누락된 도구 · ${missingNames}. 설치를 누르면 이 환경의 패키지 관리자로 먼저 설치합니다. 관리자 권한이 필요할 수 있습니다.`
      : `먼저 설치할 도구 · ${missingNames}`;
    el("agentInstallCommand").textContent = guide.command;
    el("agentInstallCommand").closest("details").open = false;
    el("agentInstallVerify").textContent = guide.verify;
    const feedback = el("agentInstallFeedback");
    feedback.hidden = true;
    el("agentInstallCopy").onclick = async () => {
      try {
        await navigator.clipboard.writeText(guide.command);
        feedback.textContent = "설치 명령을 복사했습니다.";
      } catch {
        el("agentInstallCommand").closest("details").open = true;
        const range = document.createRange();
        range.selectNodeContents(el("agentInstallCommand"));
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        feedback.textContent = "선택된 명령을 Ctrl+C로 복사하세요.";
      }
      feedback.hidden = false;
    };
    const installNow = el("agentInstallNow");
    installNow.disabled = !prepareDependencies && guide.missing_tools.length > 0;
    installNow.textContent = prepareDependencies && guide.missing_tools.length
      ? "필수 도구와 CLI 설치" : "셸에서 설치하기";
    installNow.title = installNow.disabled ? `먼저 설치할 도구: ${guide.missing_tools.join(", ")}` : "셸을 열고 설치 명령을 바로 실행합니다";
    installNow.onclick = () => {
      dialog.close();
      if (environment === activeEnvironment) {
        guarded(() => openTerminal("shell", source, direction, { tool: launch }));
      }
    };
    const reopen = tool => {
      dialog.close();
      if (environment === activeEnvironment) guarded(() => openTerminal(tool, source, direction));
    };
    el("agentInstallShell").onclick = () => reopen("shell");
    el("agentInstallRetry").onclick = () => reopen(launch);
    dialog.showModal();
  }
  el("agentInstallDismiss").addEventListener("click", () => el("agentInstallDialog").close());

  async function promptRemoteHook(launch, environment, source, setupOnly = false) {
    if (providers.get(launch)?.uiEnabled === false) return "cancel";
    if (!providers.get(launch)?.hookPath) return 'fallback';
    const params = { provider: launch, source_terminal_id: source?.id };
    let current;
    let initialError;
    try {
      current = await rpc('hooks-status', params);
      environment.workReportSupported = current.work_report_supported;
      if (current.registered) {
        if (environment.workReportSupported === false) status(window.wincmuxI18n.t("Install Python 3 in this environment to enable task summaries."));
        return 'registered';
      }
    } catch (error) { initialError = error; }
    const dialog = el('remoteHookDialog');
    const controller = new AbortController();
    const { signal } = controller;
    const name = launchLabels[launch];
    const relative = providers.get(launch).hookPath;
    el('remoteHookWithout').hidden = setupOnly;
    el('remoteHookTitle').textContent = `${name} 훅 등록`;
    el('remoteHookHelp').textContent = `${environment.tab.title} · ${environment.project.path}에 ${name} 훅을 등록하면 승인 대기와 작업 완료를 감지하고, CLI에 직접 보낸 질문을 WinCMux 전송 이력에 저장합니다. 기존 설정은 유지됩니다.`;
    el('remoteHookState').textContent = current
      ? `현재 ${current.events}/${current.total}개 등록 · ${current.os} · 작업 요약 비활성 · 훅 등록 후 새 세션에서 작업 요청과 최종 응답의 첫 줄을 표시합니다.`
      : '훅 설정을 읽지 못했습니다. 등록을 다시 시도하거나 출력 감지로 시작할 수 있습니다.';
    if (current?.work_report_supported === false) el('remoteHookState').append(" ", window.wincmuxI18n.t("Install Python 3 in this environment to enable task summaries."));
    el('remoteHookError').hidden = true;
    el('remoteHookRegister').disabled = false;
    el('remoteHookCopy').textContent = '프롬프트 복사';
    const fail = error => {
      const reason = String(error?.message ?? error);
      el('remoteHookErrorText').textContent = reason;
      el('remoteHookPrompt').value = window.wincmuxI18n.language === "en" ? `WinCMux could not register remote ${name} hooks.\nWorkspace: ${environment.tab.title}\nFolder: ${environment.project.path}\nSettings: ${relative}\nError: ${reason}\nCheck the remote OS and settings permissions. Register WinCMux hooks while preserving existing hooks.` : `WinCMux에서 ${name} 원격 훅 등록에 실패했습니다.\n작업 공간: ${environment.tab.title}\n폴더: ${environment.project.path}\n설정 파일: ${relative}\n오류: ${reason}\n원격 OS와 설정 파일 권한을 확인하고, 기존 훅을 보존하면서 WinCMux 훅을 등록해 주세요.`;
      el('remoteHookError').hidden = false;
      el('remoteHookState').textContent = '작업 요약 비활성 · 훅 등록을 다시 시도하거나 출력 감지로 시작하거나 해결 프롬프트를 복사할 수 있습니다.';
    };
    if (initialError) fail(initialError);
    el('remoteHookCopy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(el('remoteHookPrompt').value);
        el('remoteHookCopy').textContent = '복사됨';
      } catch { el('remoteHookPrompt').select(); }
    }, { signal });
    el('remoteHookRegister').addEventListener('click', async () => {
      el('remoteHookRegister').disabled = true;
      el('remoteHookState').textContent = `${name} 훅 등록 중…`;
      try {
        const result = await rpc('hooks-ensure', params);
        const verified = await rpc('hooks-status', params);
        if (!result.registered || !verified.registered) throw Error('필요한 훅 이벤트가 모두 등록되지 않았습니다.');
        status(`${name} 훅 등록 완료 (${verified.events}/${verified.total}) · 새 세션에서 수신을 확인하세요.`);
        dialog.close('registered');
      } catch (error) { fail(error); el('remoteHookRegister').disabled = false; }
    }, { signal });
    el('remoteHookWithout').addEventListener('click', () => {
      status(`${name} 훅 없이 시작 · 터미널 출력으로 상태를 감지합니다.`);
      dialog.close('fallback');
    }, { signal });
    el('remoteHookCancel').addEventListener('click', () => dialog.close('cancel'), { signal });
    dialog.returnValue = 'cancel';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => {
        controller.abort();
        resolve(['registered', 'fallback'].includes(dialog.returnValue) ? dialog.returnValue : 'cancel');
      }, { once: true });
      dialog.showModal();
      el('remoteHookRegister').focus();
    });
  }

  const accounts = window.wincmuxAccounts;
  const inputAssets = window.bindRemoteInputAssets({
    rpc, invoke, focused: () => activeEnvironment?.focused?.focusOwner ? null : activeEnvironment?.focused,
    reveal: (path, environment, sourceId) => revealTerminalPath(path, environment, sourceId, undefined, false), report: alert
  });
  window.wincmuxWorkspaceSkills.bind(el("workspaceSkillsBtn"), () => {
    const environment = activeEnvironment;
    const workspace = environment?.project.notification_workspace;
    if (!workspace) return null;
    return { key:workspace, title:environment.tab.title,
      request: params => rpc("workspace-skill-action", { ...params, workspace }) };
  });
  function accountContext(environment = activeEnvironment) {
    if (!environment) throw new Error("작업 폴더를 먼저 여세요.");
    const project = environment.project;
    if (!project.account_scope) throw new Error("작업 폴더를 다시 여세요.");
    return { scope: project.account_scope, container: project.container, scopeLabel: localDocker ? environment.tab.title.split(" · ")[0] : (profile?.alias || (profile?.user+"@"+profile?.host)) + (project.container ? " · "+project.container.slice(0,12) : ""), workspace: project.path, label: `${localDocker ? "Docker" : profile?.alias || (profile?.user+"@"+profile?.host)} · ${environment.tab.title}` };
  }
  function manager(initial="all") {
    el("connectionOptions").open = false;
    const env = activeEnvironment;
    const ctx=accountContext(env);
    const current = () => { if (env !== activeEnvironment) throw Error("작업환경이 변경되었습니다."); };
    ctx.customUsage = argv => { current(); return rpc("custom-agent-usage",{argv,path:env.project.path,container:env.project.container}); };
    ctx.customLaunch = argv => guarded(async () => {
      current();
      const pane = await openTerminal("shell");
      if (!pane?.id) throw Error("새 터미널을 열 수 없습니다.");
      const quoted = argv.map(arg=>"'"+arg.replaceAll("'","'\"'\"'")+"'").join(" ");
      await rpc("terminal-input",{id:pane.id,text:quoted+"\r"});
    },true);
    accounts.manage(ctx, (tool,id,action,email) => guarded(() => {
      if (env !== activeEnvironment) throw new Error("작업환경이 변경되었습니다.");
      return openTerminal("shell",null,null,null,null,false,{[tool]:id},{tool,action,email});
    },true),initial,(tool,id,usage=false)=>{
      if (env !== activeEnvironment) throw new Error("작업환경이 변경되었습니다.");
      return rpc("account-status",{tool,usage,account_profiles:{[tool]:id}});
    });
  }
  el("accountManager").onclick = () => guarded(() => manager());
  accounts.watchRenewal(
    () => activeEnvironment?.project.account_scope ? accountContext() : null,
    (ctx, tool, id, usage) => {
      if (activeEnvironment?.project.account_scope !== ctx.scope) throw Error("작업환경이 변경되었습니다.");
      return rpc("account-status",{tool,usage,account_profiles:{[tool]:id}});
    }, el("accountManager")
  );
  async function openTerminal(launch, source = null, direction = null, install = null, resumeId = null, resumePicker = false, overrides = {}, auth = null, placement = null) {
    if (!target || providers.get(launch)?.uiEnabled === false) return null;
    const environment = placement?.environment ?? source?.environment ?? activeEnvironment;
    if (!environment || (source && !panes.has(source))) return null;
    const ctx = accountContext(environment);
    const selected = auth ? {...overrides} : accounts.selection(ctx, overrides);
    if (launch !== "cursor-agent" && auth?.tool !== "cursor-agent") delete selected["cursor-agent"];
    const group = placement?.group ?? source?.group ?? environment.activeGroup;
    if (source?.hidden) restorePane(source);
    const project = environment.project;
    if (!install && providers.get(launch)?.hookPath) {
      // An MCP launch registers hooks in the approved terminal's folder, not whichever folder is active later.
      const choice = await promptRemoteHook(launch, environment, source ?? (placement?.terminal ? { id:placement.terminal } : null));
      if (choice === 'cancel') return;
    }
    if (placement?.sshMcp) {
      // The hook check can wait on the user; the approval covers only the original target.
      const reason = sshMcpApprovalBlock(placement.approval);
      if (reason) { showSshMcpBlock(reason); return null; }
    }
    const containerName = dockerItems.find(item => item.ID === project.container)?.Names || (project.container ? "Docker" : "SSH 서버");
    const pane = document.createElement("section");
    pane.className = "pane terminal-pane-frame";
    if (launch !== "shell") pane.dataset.agent = launch;
    const label = document.createElement("header");
    label.className = "terminal-pane-header";
    const heading = document.createElement("strong");
    heading.className = "terminal-pane-name";
    heading.setAttribute("data-i18n-ignore", "");
    let terminalName = install ? `${launchLabels[install.tool]} 설치 ${++paneNumber}` : `${launchLabels[launch]}${resumeId || resumePicker ? " resume" : ""} ${++paneNumber}`;
    let terminalDetail = "";
    function updateTerminalHeading(detail = terminalDetail) {
      terminalDetail = detail;
      heading.textContent = terminalDetail ? `${terminalName} · ${terminalDetail}` : terminalName;
      heading.title = `${heading.textContent} · ${containerName} · ${project.path}`;
    }
    updateTerminalHeading();
    const installStartedAt = install ? Date.now() : 0;
    let installFinished = false;
    let installBuffer = '';
    const installTimer = install ? setInterval(() => {
      if (!installFinished) updateTerminalHeading(`${Math.floor((Date.now() - installStartedAt) / 1000)}초 경과`);
    }, 1000) : null;
    const finishInstall = code => {
      if (installFinished || !install) return;
      installFinished = true;
      clearInterval(installTimer);
      const elapsed = Math.round((Date.now() - installStartedAt) / 1000);
      if (code === 0) {
        updateTerminalHeading("완료");
        status(`${launchLabels[install.tool]} 설치와 실행 확인 완료 (${elapsed}초). + ${launchLabels[install.tool]}를 눌러 시작하세요.`);
      } else {
        updateTerminalHeading("실패");
        alert(`${launchLabels[install.tool]} 설치 실패 (종료 코드 ${code}, ${elapsed}초). 터미널 출력의 오류를 확인하세요.`);
      }
    };
    const surface = document.createElement("div");
    surface.className = "term";
    const links = window.wincmuxTerminalLinks.create(error => {
      window.wincmuxToast.linkError(error);
    }, (path, line, searchMissing) => revealTerminalPath(path, environment, id, line, searchMissing), "posix", {
      root: () => environment === activeEnvironment && id ? environment.project.path : null,
      async search(name) {
        if (environment !== activeEnvironment || !id) return { paths: [], truncated: false };
        const result = await viewerCall("search-names", {
          query: name, relative: "", folderRules: hiddenFolders.searchRules(), extensions: extensionFilter.values()
        }, id);
        const visible = hiddenFolders.visible(true);
        return { paths: result.items.map(item => item.relative).filter(path => visible(path, false)), truncated: result.truncated };
      }
    });
    const term = new window.Terminal({ ...terminalDefaults(scaledSize()), allowProposedApi: true, linkHandler: links.handler });
    const fit = new window.FitAddon.FitAddon();
    let search = null;
    let closed = false;
    let id;
    let historyOutputOffset = 0;
    const startupInput = [];
    const request = (action, payload) => {
      if (!id || closed) return Promise.reject(Error("에이전트 터미널이 준비되지 않았습니다."));
      return rpc(action, { id, ...payload });
    };
    const imageAdapter = window.workspaceImages.remote(request, () => !!id && !closed && !record.ended);
    let composer = launch !== "shell" && window.wincmuxRemoteComposer(request, button, launch, imageAdapter);
    let shellComposer = null;
    let chain = Promise.resolve();
    const send = (action, data) => {
      if (closed || record.focusOwner) return;
      if (!id) {
        if (startupInput.length < 32) startupInput.push([action, data]);
        return;
      }
      chain = chain.then(() => closed ? null : rpc(action, { id, ...data })).catch(alert);
    };
    const writeShell = async text => {
      if (!id || closed) return Promise.reject(Error("셸 터미널이 준비되지 않았습니다."));
      const next = chain.then(() => {
        if (closed) throw Error("셸 터미널이 종료되었습니다.");
        return rpc("shell-submit", { id, text, pane_name: heading.textContent, group_name: record.group.name });
      });
      chain = next.catch(() => {});
      const result = await next;
      if (result.history_saved === false) window.wincmuxToast.show(window.wincmuxI18n.t("Input sent. History could not be saved."), "warning");
      window.dispatchEvent(new Event("wincmux:input-history-changed"));
    };
    function ensureShellComposer() {
      if (shellComposer) return;
      shellComposer = window.wincmuxRemoteShellComposer(writeShell, button);
      window.wincmuxInput.install(shellComposer.panel,null,()=>selectRemotePane(record));
      window.wincmuxComposerTarget(shellComposer.panel, heading);
      pane.append(shellComposer.panel);
      focusWindows?.sync(record);
      fitTerminal();
    }
    function fitTerminal() {
      if (closed || record.focusOwner || surface.clientWidth < 20 || surface.clientHeight < 20) return;
      const [cols, rows] = [term.cols, term.rows];
      fit.fit();
      const cellHeight=surface.querySelector(".xterm-rows > div")?.getBoundingClientRect().height;
      if(cellHeight && pane.hasAttribute("data-agent")){
        const reserve=Math.ceil(cellHeight*8)+50+"px";
        if(pane.style.getPropertyValue("--prompt-room")!==reserve)pane.style.setProperty("--prompt-room",reserve);
      }
      if (cols !== term.cols || rows !== term.rows) send("terminal-resize", { cols: term.cols, rows: term.rows });
    }
    const observer = new ResizeObserver(fitTerminal);
    const record = {
      node: pane,
      term,
      heading,
      managementId: crypto.randomUUID(),
      startedAt: Date.now(),
      ended: false,
      environment,
      group,
      hidden: false,
      launch,
      accountProfiles: selected,
      number:paneNumber,
      get baseName() { return terminalName; },
      fit: fitTerminal,
      setFont,
      focus() {
        selectRemotePane(record);
        if (!record.focusOwner) term.focus();
      },
      focusIo: {
        parts: () => [label, surface, (composer || shellComposer)?.panel].filter(Boolean),
        offset: () => historyOutputOffset,
        resize: () => send("terminal-resize", { cols: term.cols, rows: term.rows }),
        // Shares the host's input order, but reports failures to the focus window instead of hiding them.
        ordered(work) {
          const next = chain.then(() => {
            if (!id || closed) throw Error(window.wincmuxI18n.t("Terminal is no longer available."));
            return work((action, data) => rpc(action, { id, ...data }));
          });
          chain = next.catch(() => {});
          return next;
        }
      },
      async dispose(remote = true, refresh = true) {
        if (remote && id && panes.has(record)) await rpc("terminal-close", { id });
        if (movingPane === record) clearPaneMove();
        if (!panes.delete(record)) return;
        terminalMetadata.forget(record.managementId);
        if (installTimer) clearInterval(installTimer);
        const refocus = remote && pane.contains(document.activeElement);
        closed = true;
        if (!record.ended) focusWindows?.ended(record.managementId);
        observer.disconnect();
        disposeQuick();
        headerObserver.disconnect();
        window.removeEventListener("wincmux:inputdock", layoutHeaderActions);
        window.removeEventListener(window.wincmuxPaneHeader.EVENT, layoutHeaderActions);
        search?.dispose();
        window.wincmuxTerminalRenderer.unregister(term);
        window.wincmuxHistoryOutput.clear(term);
        term.dispose();
        if (record.hidden) pane.remove();
        else window.wincmuxRemoteLayout.remove(pane);
        if (record.group.focused === record) record.group.focused = [...panes].findLast(item => item.group === record.group && !item.hidden) ?? null;
        if (environment.focused === record) environment.focused = record.group.focused;
        syncRemotePaneHighlight();
        if (refresh) {
          updateEqualize();
          refreshHiddenPanes();
          if (environment === activeEnvironment) renderPaneGroups();
        }
        if (refocus) {
          if (environment.focused) environment.focused.focus();
          else el("newTerminal").focus();
        }
      }
    };
    const title = document.createElement("div");
    title.className = "pane-title";
    const executionTarget = document.createElement("small");
    executionTarget.className = "pane-execution-target";
    executionTarget.textContent = project.container ? containerName : profile?.alias || profile?.host || "SSH";
    executionTarget.title = environmentLocation(project);
    executionTarget.dataset.environment = localDocker ? "Docker" : project.container ? "SSH · Docker" : "SSH";
    title.append(heading, executionTarget);
    let stopMcp;
    if (placement?.sshMcp) {
      stopMcp = document.createElement("button");
      stopMcp.type = "button";
      stopMcp.className = "ssh-mcp-stop";
      stopMcp.textContent = "MCP …";
      stopMcp.disabled = true;
      stopMcp.title = stopMcp.ariaLabel = window.wincmuxI18n.t("Revoke MCP access and keep this terminal");
      stopMcp.onclick = async event => {
        event.stopPropagation();
        stopMcp.disabled = true;
        try { await rpc("mcp-revoke", {id}); stopMcp.remove(); }
        catch (err) { stopMcp.disabled=false; alert(err); }
      };

    }
    heading.tabIndex = 0;
    const more = paneAction("more", window.wincmuxI18n.t("Terminal actions"), null, "Ctrl+Alt+M");
    more.setAttribute("aria-keyshortcuts", "Control+Alt+M");
    window.wincmuxPaneHeader.setMenuContext(null, more, window.wincmuxPaneHeader.executionContext(executionTarget));
    terminalManager.bindMenu(label, heading, () => [
      { icon: "edit", label: "Rename terminal", run: () => renameRemoteTerminalItem("Rename terminal", "Terminal name", terminalName, 64, name => {
        record.renamed = true;
        terminalName = name;
        updateTerminalHeading();
        window.wincmuxGroupStatus.refresh();
        refreshHiddenPanes();
      }) },
      { icon: "star", label: terminalMetadata.get(record.managementId).favorite ? "Remove favorite" : "Add favorite",
        run: () => toggleRemoteFavorite(record) },
      { icon: "group", label: "Manage group terminals", run: () => openRemoteTerminalManager(environment, record.group) },
      ...hiddenActionItems()
    ], more);
    let profileTool = launch;
    const accountBtn = accounts.button("", () => accounts.choose(ctx, profileTool, selected[profileTool], (tool, id, replace) => guarded(async () => {
      const check = await rpc("account-status",{tool,account_profiles:{...selected,[tool]:id},source_terminal_id:record.id});
      if (!check.authenticated) throw new Error("도구 프로필 관리에서 먼저 로그인하세요.");
      const next = await openTerminal(tool,record,"right",null,null,false,{...selected,[tool]:id});
      if (next && replace) await record.dispose();
      return next;
    }), true,accountBtn,manager));
    accountBtn.className = "account-trigger pane-profile-trigger";
    function showAccount(tool) {
      profileTool = tool;
      accountBtn.hidden = !providers.get(tool)?.account;
      if (!accountBtn.hidden) accounts.renderPaneTrigger(accountBtn, ctx, tool, selected[tool]);
    }
    term.parser.registerOscHandler(776, value => {
      if (["claude","codex","cursor-agent","shell"].includes(value) && record.launch === "shell" && !record.ended) {
        record.foreground = value;
        if (value !== "shell") record.shellReady = false;
        window.wincmuxGroupStatus.refresh();
        if (value !== profileTool && !auth) accounts.cliStarted(ctx,value,selected[value]);
        showAccount(value);
      }
      return true;
    });
    showAccount(launch);
    title.append(accountBtn);
    if (composer) title.append(composer.state);
    const actions = document.createElement("div");
    actions.className = "remote-pane-actions";
    const sharedAction = (id, run) => {
      const { icon, label, shortcut } = window.wincmuxPaneHeader.actions[id];
      return paneAction(icon, window.wincmuxI18n.t(label), run, shortcut);
    };
    const sizeDown = sharedAction("fontDown", () => resizeFont(-1));
    const sizeUp = sharedAction("fontUp", () => resizeFont(1));
    function resizeFont(delta) {
      setFont(term.options.fontSize + delta);
    }
    function setFont(value) {
      term.options.fontSize = clampPaneFontSize(value);
      sizeDown.disabled = term.options.fontSize === PANE_FONT_LIMITS.min;
      sizeUp.disabled = term.options.fontSize === PANE_FONT_LIMITS.max;
      fitTerminal();
    }
    const inputDialog = document.createElement("dialog");
    inputDialog.className = "remote-input-dialog";
    inputDialog.setAttribute("aria-label", "Terminal input");
    const dismissInput = paneAction("close", window.wincmuxI18n.t("Close"), () => inputDialog.close());
    inputDialog.append(dismissInput);
    function openInput() {
      const panel = (composer || shellComposer)?.panel;
      if (focusWindows?.reveal(record)) return;
      if (!panel || inputDialog.open || closed) return;
      inputDialog.append(panel);
      const label=panel.querySelector(":scope > .composer-target");
      if(label)panel.querySelector(".composer-toolbar")?.prepend(label);
      dismissInput.type="button";
      dismissInput.classList.add("modal-dismiss");
      panel.querySelector(".composer-toolbar-actions,.remote-composer-actions").append(dismissInput);
      inputDialog.showModal();
      panel.querySelector("textarea, input[type=text]")?.focus();
    }
    inputDialog.addEventListener("close", () => {
      if(inputDialog.open)return;
      inputDialog.append(dismissInput);
      const panel = inputDialog.querySelector(".remote-composer");
      if(panel){
        const label=panel.querySelector(".composer-toolbar .composer-target");
        if(label)panel.prepend(label);
        pane.append(panel);
      }
      if (!closed && pane.isConnected && window.wincmuxInput.mode!=="float" && !record.focusOwner) term.focus();
    });
    record.openInput=openInput;
    record.closeInput=()=>{if(inputDialog.open)inputDialog.close();};
    record.inputState=()=> (composer || shellComposer)?.floating();
    const selectInput=()=>{
      selectRemotePane(record);
      window.wincmuxInput.open();
    };
    const promptButton = paneAction("edit", window.wincmuxI18n.t("Open terminal input"), selectInput, "Ctrl+Alt+Enter");
    promptButton.classList.add("open-terminal-input");
    const showPaneFiles = sharedAction("files", () => {
      selectRemotePane(record);
      void viewerTask(() => setViewerOpen(true));
    });
    const splitRight = sharedAction("splitRight", () => chooseSplit(record, "right"));
    const splitDown = sharedAction("splitDown", () => chooseSplit(record, "down"));
    const movePane = sharedAction("movePane", event => event.shiftKey ? openMoveDialog(record) : startPaneMove(record));
    record.moveButton = movePane;
    movePane.title = `${moveLabel} (Shift+클릭: 목록) (Ctrl+Alt+P)`;
    const quick = sharedAction("quick", () => {});
    const disposeQuick = window.wincmuxRemoteQuick.bind(record, quick, more, async (text, run) => {
      const target = id;
      if (!target || record.focusOwner || record.hidden || record.ended || closed || record.environment !== activeEnvironment)
        throw Error(window.wincmuxI18n.t("The terminal session changed. Open Quick command again."));
      if (run && record.launch !== "shell") throw Error(window.wincmuxI18n.t("Select a shell terminal to run this command."));
      record.focus();
      if (run) return writeShell(text + "\r");
      if (/[\r\n]/.test(text) && !term.modes.bracketedPasteMode)
        throw Error(window.wincmuxI18n.t("Use a single line to insert without running."));
      return record.focusIo.ordered(request => {
        if (record.focusOwner || target !== id || record.ended) throw Error(window.wincmuxI18n.t("Terminal is no longer available."));
        return request("terminal-input", { text: term.modes.bracketedPasteMode ? "\x1b[200~" + text + "\x1b[201~" : text });
      });
    });
    const find = sharedAction("find", () => search?.open());
    const hide = sharedAction("hidePane", () => hidePane(record));
    const closeRecord = async () => record.ended || await window.confirm(window.wincmuxI18n.t("Close this pane and end its running work?")) ? record.dispose().catch(alert) : undefined;
    const close = sharedAction("closePane", closeRecord);
    close.classList.add("pane-close");
    splitRight.disabled = splitDown.disabled = true;
    const writeClipboard = text => invoke("desktop_action", {action:"clipboard-write", params:{text}});
    const copy = window.wincmuxTerminalCopy.button(() => term, writeClipboard);
    // 복사·더보기만 항상 헤더에 두고, 나머지는 고정으로 고른 동작만 폭이 허락하는 만큼 앞에 둔다.
    // 숨겨진 동작은 같은 버튼 노드를 더보기 메뉴에서 호출하므로 동작 구현은 하나뿐이다.
    const pinItems = [["fontDown", sizeDown], ["fontUp", sizeUp], ["splitRight", splitRight], ["splitDown", splitDown],
      ["movePane", movePane], ["hidePane", hide], ["find", find], ["quick", quick], ["files", showPaneFiles], ["closePane", close]];
    let shownIds = [];
    function layoutHeaderActions() {
      const next = window.wincmuxPaneHeader.visible(pinItems.map(([key]) => key), label, { gap: 2, titleMin: 120, fixed: document.documentElement.classList.contains("input-undocked") ? 3 : 2 });
      if (next.join(",") === shownIds.join(",")) return;
      shownIds = next;
      const focused = document.activeElement;
      const hadActionFocus = actions.contains(focused);
      actions.replaceChildren(copy, promptButton, ...pinItems.filter(([key]) => shownIds.includes(key)).map(([, node]) => node), more);
      if (hadActionFocus) (actions.contains(focused) ? focused : more).focus({ preventScroll: true });
    }
    const hiddenActionItems = () => [
      ...pinItems.filter(([key]) => key === "closePane" || !shownIds.includes(key)).map(([key, node]) => ({
        ...window.wincmuxPaneHeader.actions[key],
        ...(node === movePane && movingPane === record ? { label: cancelMoveLabel } : {}),
        disabled: node.disabled, danger: node.classList.contains("pane-close"), run: () => node.click()
      })),
      !shownIds.includes("movePane") && { icon: "movePane", label: "Move terminal from list", disabled: movePane.disabled, run: () => openMoveDialog(record) },
      { icon: "more", label: "Pinned header actions…", run: () => window.wincmuxPaneHeader.openSettings(more,
        pinItems.map(([key, node]) => ({ id: key, label: window.wincmuxI18n?.t(node.getAttribute("aria-label")) || node.getAttribute("aria-label"), node }))) }
    ];
    label.append(title, actions);
    if(stopMcp) actions.before(stopMcp);
    actions.replaceChildren(copy, promptButton, more);
    const headerObserver = new ResizeObserver(layoutHeaderActions);
    headerObserver.observe(label);
    window.addEventListener(window.wincmuxPaneHeader.EVENT, layoutHeaderActions);
    window.addEventListener("wincmux:inputdock", layoutHeaderActions);
    pane.append(label, surface, inputDialog);
    if (composer) {
      window.wincmuxInput.install(composer.panel,composer.options,()=>selectRemotePane(record));
      window.wincmuxComposerTarget(composer.panel, heading);
      pane.append(composer.panel);
    } else ensureShellComposer();
    pane.addEventListener("pointermove", event => {
      if (movingPane && movingPane !== record && movingPane.group === record.group) showPaneDrop(record, paneDropDirection(pane, event.clientX, event.clientY));
    }, true);
    pane.addEventListener("pointerleave", () => { if (movingPane !== record) showPaneDrop(record, ""); });
    pane.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.target.closest(".po-mini")) return;
      if (!movingPane) {
        selectRemotePane(record);
        return;
      }
      if (event.target.closest("button")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (movingPane === record) { clearPaneMove(); status("터미널 이동을 취소했습니다."); return; }
      if (movingPane.group === record.group) movePaneToPlacement(movingPane, record, paneDropDirection(pane, event.clientX, event.clientY));
    }, true);
    pane.addEventListener("focusin", event => {
      if (!movingPane) selectRemotePane(record);
      if (event.target === heading || more.contains(event.target)) return;
      terminalMetadata.use(record.managementId);
    });
    pane.addEventListener("input", () => terminalMetadata.use(record.managementId));
    pane.addEventListener("keydown", event => {
      if (event.target !== heading && !more.contains(event.target)) terminalMetadata.use(record.managementId);
      if (event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey && event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) selectInput();
        return;
      }
      if (event.isComposing || event.keyCode === 229 || event.getModifierState("AltGraph") || !["KeyQ", "KeyP", "KeyW", "KeyH", "KeyM"].includes(event.code) || !event.ctrlKey || !event.altKey || event.shiftKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        if (event.code === "KeyM") more.click();
        else if (event.code === "KeyP") startPaneMove(record);
        else if (event.code === "KeyW" || event.code === "KeyH") hidePane(record);
        else void closeRecord();
      }
    }, true);
    window.wincmuxRemoteLayout.mount(group.root, pane, source?.node, direction);
    panes.add(record);
    window.wincmuxPaneOverview.attach(pane, () => ({
      agent: record.activity, provider: launch, ended: record.ended,
      name: heading.textContent, open: () => { if (!focusWindows?.reveal(record)) record.focus(); }
    }));
    renderPaneGroups();
    updateEqualize();
    term.loadAddon(fit);
    links.attach(term);
    applyTerminalUnicodeWidth(term);
    term.open(surface);
    surface.addEventListener("paste", event => {
      if (record.focusOwner) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith("image/"));
      if (!files.length) {
        const text = event.clipboardData?.getData("text/plain");
        if (text && isLongPasteText(text)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          inputAssets.longPaste(record, text);
        }
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const destination = imageAdapter.capture();
      // Serialize with keystrokes so Enter cannot overtake an upload.
      chain = chain.then(async () => {
        for (const file of files) {
          const image = await window.workspaceImages.readFile(file);
          const result = await window.workspaceImages.save(imageAdapter, destination, image);
          await request("terminal-input", { text: window.workspaceImages.reference(result.cliPath) });
        }
      }).catch(alert);
    }, true);
    const scrollJump = window.wincmuxTerminalScrollJump(term, surface, () => {
      if (!id || closed) return;
      if (record.activity?.agent_process_attached && record.activity.agent_process_provider) {
        return record.activity.agent_process_provider;
      }
      return record.launch === "shell" ? profileTool : record.launch;
    });
    window.wincmuxTerminalCopy.bindDragCopy(term, writeClipboard, undefined, () => remoteSelectionSource(record));
    search = window.wincmuxTerminalSearch(term, surface);
    window.wincmuxTerminalRenderer.register(term, alert);
    fitTerminal();
    term.parser.registerOscHandler(7501, payload => {
      if (record.launch !== "shell" || record.ended) return false;
      const fields = new URLSearchParams(payload.split(":").map(field => {
        const at = field.indexOf("=");
        return [field.slice(0, at), field.slice(at + 1)];
      }));
      const state = fields.get("state");
      if (!["working", "blocked", "idle", "done", "error", "clear"].includes(state)) return true;
      let message;
      if (fields.has("msg")) {
        try {
          message = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(fields.get("msg")), c => c.charCodeAt(0)));
          if (/[\u0000-\u001f\u007f-\u009f]/u.test(message)) return true;
          message = [...message].slice(0, 220).join("");
        } catch { return true; }
      }
      record.shellReady = false;
      if (state === "clear") record.activity = null;
      else if (record.activity?.state !== state || record.activity?.status_message !== message) {
        const now = Date.now();
        record.activity = { state, source: "osc7501", status_message: message, changed_at_ms: now,
          completed_at_ms: state === "done" ? now : state === "idle" ? record.activity?.completed_at_ms : null };
      } else return true;
      window.wincmuxFocus?.activity(record.id,record.activity?.state || "idle");
      refreshRemoteActivity();
      return true;
    });
    async function startMcpShell(request) {
      // A fast client can send its first request before ssh_pty returns the source ID.
      for (let i=0; i<40 && !id && panes.has(record); i++) await new Promise(resolve=>setTimeout(resolve,25));
      if (!id) return;
      const decline=()=>rpc("mcp-decline",{id,request}).catch(()=>{});
      if (stopMcp) stopMcp.textContent="MCP ×";
      if (!placement?.allowShell || !stopMcp?.isConnected || stopMcp.disabled || !connected ||
          environment!==activeEnvironment || environment.activeGroup!==group || record.group!==group ||
          record.hidden || record.ended || record.focusOwner || !panes.has(record) || busy) return decline();
      const opened=await guarded(()=>openTerminal("shell",record,"right",null,null,false,{},null,{mcpRequest:request}));
      if (!opened) await decline();
    }
    const stream = new Channel();
    stream.onmessage = message => {
      if (!panes.has(record)) return;
      if (message.ssh_mcp==="start_shell") {
        void startMcpShell(message.request);
        return;
      }
      if (stopMcp && message.ssh_mcp==="connected") {
        stopMcp.dataset.state="connected";
        stopMcp.textContent=placement.allowShell ? "MCP +1 ×" : "MCP ×";
      }
      if(stopMcp && stopMcp.isConnected && message.ssh_mcp==="closed" && !record.ended)
        status(window.wincmuxI18n.t("MCP ended. Start a new session to allow access again."));
      if(stopMcp && (message.ssh_mcp==="closed" || message.shell_ready || message.closed)) stopMcp.remove();
      if (Number.isSafeInteger(message.input_history_anchor)) {
        window.wincmuxHistoryOutput.note(term, message.input_history_anchor, historyOutputOffset);
      }
      if (message.data) {
        const raw = atob(message.data);
        focusWindows?.output(record.managementId, message.data, historyOutputOffset);
        window.wincmuxHistoryOutput.write(term, Uint8Array.from(raw, character => character.charCodeAt(0)),
          historyOutputOffset);
        historyOutputOffset += raw.length;
        if (install && !installFinished) {
          installBuffer = (installBuffer + raw).slice(-256);
          const marker = `\x1b]777;wincmux-install-result;${install.tool};`;
          const start = installBuffer.lastIndexOf(marker);
          if (start >= 0) {
            const match = /^(\d+)\x07/.exec(installBuffer.slice(start + marker.length));
            if (match) finishInstall(Number(match[1]));
          }
        }
      }
      if (message.agent && !(record.activity?.revision > message.agent.revision)) {
        record.activity = message.agent;
        window.wincmuxFocus?.activity(record.id, message.agent?.state);
        composer?.update(message.agent);
        refreshRemoteActivity();
      }
      if (message.error) {
        record.streamError = String(message.error);
        alert(message.error);
      }
      if (message.clear_final_report && record.activity?.work_provider) {
        record.activity = null;
        window.wincmuxFocus?.activity(record.id,"idle");
        refreshRemoteActivity();
      }
      if (message.shell_ready) {
        const refocus = composer?.panel.contains(document.activeElement);
        if (inputDialog.open) inputDialog.close();
        composer?.handoff();
        composer = null;
        record.activity = message.final_report;
        window.wincmuxFocus?.activity(record.id,record.activity?.state || "idle");
        record.launch = "shell";
        record.shellReady = true;
        record.foreground = null;
        if (!record.renamed) terminalName=launchLabels.shell+" "+record.number;
        showAccount("shell");
        pane.removeAttribute("data-agent");
        updateTerminalHeading(record.renamed ? launchLabels.shell : "");
        refreshRemoteActivity();
        if (message.abandoned) status(`에이전트가 종료되어 대기 입력 ${message.abandoned}개를 취소했습니다.`);
        ensureShellComposer();
        if (refocus) shellComposer.input.focus();
        fitTerminal();
      }
      if (message.closed) {
        closed = true;
        if (inputDialog.open) inputDialog.close();
        promptButton.disabled = true;
        record.ended = true;
        record.exit = message.exit;
        focusWindows?.ended(record.managementId);
        if (install && !installFinished) finishInstall(message.exit ?? '연결 종료');
        if (composer) composer.close();
        const interrupted = message.exit == null || Boolean(record.streamError);
        updateTerminalHeading(interrupted ? window.wincmuxI18n.t("Terminal disconnected") : "종료됨");
        record.disconnected = interrupted;
        refreshRemoteActivity();
        if (interrupted || message.exit !== 0) {
          const feedback = document.createElement("div");
          feedback.className = "activity-recovery";
          feedback.setAttribute("role", "status");
          const reason = document.createElement("span");
          reason.textContent = record.streamError || window.wincmuxI18n.t(interrupted ? "Terminal disconnected" : `Process exited with code ${message.exit}`);
          feedback.append(reason);
          const last = record.activity;
          if (last?.state && last.source !== "none") {
            const detail = document.createElement("span");
            const label = window.wincmuxActivity.stateLabel(last);
            detail.textContent = [window.wincmuxI18n.t("Last activity"), label, last.work_excerpt || last.status_message].filter(Boolean).join(" · ");
            feedback.append(detail);
          }
          if (environment.project.container) {
            const id = environment.project.container;
            async function checkStopped() {
              // The PTY can close while Docker still lists a stopping container.
              for (const delay of [0, 500, 1500]) {
                if (delay) await new Promise(resolve => setTimeout(resolve, delay));
                if (!panes.has(record)) return;
                const items = await rpc("containers");
                if (!items.some(item => item.ID === id)) {
                  record.stopped = true;
                  refreshRemoteActivity();
                  reason.textContent = window.wincmuxI18n.t("Container is no longer running");
                  return;
                }
              }
            }
            void checkStopped().catch(() => {});
          }
          const retry = button(window.wincmuxI18n.t("Open new shell"), () => guarded(async () => {
            if (!panes.has(record) || !record.ended) return;
            await switchEnvironment(environment);
            // Revalidate the original immutable container ID and path before starting a new PTY.
            environment.project = await rpc("set-target", environment.project);
            switchPaneGroup(environment, group);
            await openTerminal("shell");
          }));
          feedback.append(retry);
          pane.append(feedback);
        }
        shellComposer?.close();
      }
      if (message.agent || message.shell_ready || message.closed) scrollJump.refresh();
    };
    term.onData(text => send("terminal-input", { text }));
    term.attachCustomKeyEventHandler(event => {
      if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && !event.isComposing && event.code === "KeyV") {
        event.preventDefault();
        if (event.type === "keydown" && !event.repeat) inputAssets.preview(record);
        return false;
      }
      if (!window.wincmuxRemoteTerminalClipboard(event, term, text => invoke("desktop_action", { action:"clipboard-write", params:{ text } }), alert)) return false;
      if (event.isComposing || event.keyCode === 229) return true;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key?.toLowerCase() === "f") {
        if (event.type === "keydown") search.open();
        event.preventDefault();
        return false;
      }
      const direction = { Backslash:"right", Minus:"down", NumpadSubtract:"down" }[event.code];
      if (event.ctrlKey && !event.altKey && ["Digit0", "Numpad0"].includes(event.code)) {
        if (event.type === "keydown") saveScale(100);
        event.preventDefault();
        return false;
      }
      const delta = { Equal:1, NumpadAdd:1, Minus:-1, NumpadSubtract:-1 }[event.code];
      if (delta && event.ctrlKey && !event.altKey) {
        if (event.type === "keydown") resizeFont(delta);
        event.preventDefault();
        return false;
      }
      if (!direction || !event.ctrlKey || !event.altKey || event.shiftKey) return true;
      if (event.type === "keydown" && !event.repeat) chooseSplit(record, direction);
      event.preventDefault();
      return false;
    });
    observer.observe(surface);
    try {
      id = await invoke("ssh_pty", { params: { launch, ssh_mcp:placement?.sshMcp===true, mcp_allow_shell:placement?.allowShell===true, mcp_shell_request:placement?.mcpRequest, account_profiles:selected, watch_profiles:true, profile_email:auth?.email || null, profile_login:auth ? `${auth.tool}-${auth.action}` : null, cols: term.cols, rows: term.rows, source_terminal_id: source?.id ?? placement?.terminal, resume_id: resumeId, resume_picker: resumePicker, install_tool: install?.tool }, stream });
      record.id = id;
      if(stopMcp)stopMcp.disabled=false;
      scrollJump.refresh();
      refreshRemoteActivity();
      if (panes.has(record)) splitRight.disabled = splitDown.disabled = false;
      if (panes.has(record) && !closed) {
        for (const [action, data] of startupInput.splice(0)) send(action, data);
        send("terminal-resize", { cols: term.cols, rows: term.rows });
        if (install && !installFinished) status(`${launchLabels[install.tool]} 설치 중 · 터미널에 진행 상황과 경과 시간이 표시됩니다.`);
        if (!placement) record.focus();
        else if (!group.focused) {
          group.focused = record;
          if (environment.activeGroup === group) environment.focused = record;
          syncRemotePaneHighlight();
        }
        if (!install && !auth) accounts.cliStarted(ctx,launch,selected[launch]);
      } else if (!panes.has(record)) {
        await rpc("terminal-close", { id });
      }
      return closed || !panes.has(record) ? null : record;
    } catch (error) {
      await record.dispose(false);
      if (error?.code === "agent_missing" && activeEnvironment === environment) {
        showAgentInstall(error, launch, environment, source, direction);
        return;
      }
      throw error;
    }
  }
  const conversations = window.wincmuxRemoteConversations({
    profiles: overrides => accounts.selection(accountContext(), overrides),
    terminals: () => historyTerminals().map(row => ({
      ...row, activity: row.pane.activity, profiles: row.pane.accountProfiles,
      conversation_id: row.pane.activity?.conversation_id || row.conversation_id,
      provider: row.pane.activity?.work_provider || row.provider,
      detached: !!row.pane.focusOwner,
      current: !row.pane.focusOwner && !row.pane.hidden && activeEnvironment?.focused === row.pane
    })),
    jump: ({ pane }) => {
      if (!panes.has(pane) || pane.ended || pane.environment !== activeEnvironment) return false;
      if (focusWindows?.reveal(pane)) return true;
      if (pane.hidden) restorePane(pane);
      else switchPaneGroup(pane.environment, pane.group);
      return () => {
        pane.node.scrollIntoView({ block: "nearest" });
        pane.focus();
      };
    },
    context: () => activeEnvironment && ({
      identity: JSON.stringify([localDocker ? "docker" : profile?.alias || profile?.host, activeEnvironment.project.container, activeEnvironment.project.path]),
      title: activeEnvironment.tab.title
    }),
    list: (include_children, overrides) => rpc("conversation-list", { include_children, account_profiles:accounts.selection(accountContext(), overrides) }),
    resume: (provider, id, overrides) => {
      const source = activeEnvironment?.focused && !activeEnvironment.focused.hidden ? activeEnvironment.focused : null;
      return openTerminal(provider, source, source ? "right" : null, null, id, !id, overrides);
    }
  });
  el("remoteConversationBtn").addEventListener("click", () => conversations.open());
  function sshMcpAgentReady(launch) {
    const provider = providers.get(launch);
    return ["claude", "codex"].includes(launch) && Boolean(provider?.launcher) && provider.uiEnabled !== false;
  }
  function sshMcpSource(environment) {
    return [...panes].find(pane => pane.environment === environment && pane.id && !pane.ended);
  }
  // Why MCP cannot start now and what to do next, or null when it can.
  function sshMcpStartBlock(environment) {
    if (busy) return "Another operation is in progress. Try again shortly.";
    if (!connected) return "MCP needs a connection. Connect to the server, then select MCP again.";
    if (!environment || !target) return "MCP needs an open folder. Open a folder, then select MCP again.";
    if (!["claude", "codex"].some(sshMcpAgentReady)) return "MCP needs Claude Code or Codex, and neither is available here.";
    if (sshMcpSource(environment)) return null;
    const members = [...panes].filter(pane => pane.environment === environment);
    if (members.some(pane => !pane.ended)) return "The terminal is still starting. Select MCP again when it is ready.";
    if (members.some(pane => pane.stopped)) return "The container has stopped. Start it, open a terminal with +, then select MCP again.";
    if (members.some(pane => pane.disconnected)) return localDocker
      ? "The terminal connection was lost. Check that the container is running, open a terminal with +, then select MCP again."
      : "The terminal connection was lost. Open a terminal with +, then select MCP again. If it does not open, disconnect and reconnect.";
    return "MCP needs a running terminal in this folder. Open one with +, then select MCP again.";
  }
  // Approval is bound to one connection, folder, group and terminal. Any change needs a new approval.
  function sshMcpApprovalBlock(approval) {
    const environment = approval?.environment;
    if (!environment || !connected || !target || environment !== activeEnvironment || environments.get(environment.key) !== environment ||
        environment.project.path !== approval.path || environment.project.container !== approval.container ||
        !environment.groups.includes(approval.group) || environment.activeGroup !== approval.group)
      return "MCP was not started because the connection, folder or group changed. Check the current target, then select MCP again.";
    const source = approval.source;
    if (!panes.has(source) || source.ended || source.environment !== environment || source.id !== approval.terminal)
      return "MCP was not started because its source terminal closed. Check the terminal, then select MCP again.";
    return null;
  }
  function showSshMcpBlock(reason) {
    window.wincmuxToast.show(reason, "warning");
  }
  el("sshMcpStart").onclick = () => {
    const env = activeEnvironment;
    const blocked = sshMcpStartBlock(env);
    if (blocked) { showSshMcpBlock(blocked); return; }
    const dialog=el("sshMcpDialog");
    const first=sshMcpSource(env);
    const agent=el("sshMcpAgent");
    for(const option of agent.options)option.disabled=!sshMcpAgentReady(option.value);
    agent.value=Array.from(agent.options).find(o=>!o.disabled)?.value || "";
    const group=env.activeGroup;
    const approval=Object.freeze({
      environment:env, group, source:first, terminal:first.id, path:env.project.path, container:env.project.container
    });
    const shell=el("sshMcpShell");
    shell.checked=false;
    el("sshMcpTarget").textContent=environmentLocation(env.project)+" · "+group.name;
    el("sshMcpCancel").onclick=()=>dialog.close();
    el("sshMcpAllow").onclick=()=>{
      if(!dialog.open) return; // One approval starts at most one session.
      dialog.close();
      const launch=agent.value;
      const reason=sshMcpApprovalBlock(approval) || sshMcpStartBlock(env) ||
        (sshMcpAgentReady(launch) ? null : "The selected agent is no longer available. Select MCP again to choose another one.");
      if(reason) { showSshMcpBlock(reason); return; }
      void guarded(()=>openTerminal(launch,null,null,null,null,false,{},null,{
        environment:env, group, terminal:approval.terminal, approval, sshMcp:true, allowShell:shell.checked
      }));
    };
    dialog.showModal();
  };
  for (const [id, launch] of Object.entries(launchButtons)) {
    el(id).addEventListener("click", () => guarded(() => openTerminal(launch)));
    if (providers.get(launch)?.account) {
      const select = accounts.button("▾", () => guarded(() => {
        const ctx = accountContext();
        accounts.choose(ctx, launch, accounts.defaults(ctx)[launch], (tool,id) => guarded(() => openTerminal(tool,null,null,null,null,false,{[tool]:id})),false,select,manager);
      }));
      select.className="account-trigger"; select.title=launchLabels[launch]+" 프로필 선택"; select.setAttribute("aria-label",select.title);
      const pair = document.createElement("span"); pair.className="account-launch-pair"; el(id).before(pair); pair.append(el(id),select);
    }
  }

  function chooseSplit(source, direction) {
    if (!source.id || busy || el("splitLauncher").open) return;
    pendingSplit = { source, direction };
    el("splitProject").textContent = source.environment.tab.title;
    el("splitLauncherTitle").textContent = direction === "right" ? "오른쪽 칸에서 실행" : "아래 칸에서 실행";
    el("splitLauncher").showModal();
  }
  el("splitCancel").addEventListener("click", () => el("splitLauncher").close());
  el("splitLauncher").addEventListener("close", () => { pendingSplit = null; });
  for (const choice of el("splitLauncher").querySelectorAll("[data-split-launch]")) {
    choice.addEventListener("click", () => {
      const split = pendingSplit;
      el("splitLauncher").close();
      if (split) guarded(() => openTerminal(choice.dataset.splitLaunch, split.source, split.direction));
    });
  }
  function focusPane(pane) {
    return { id: pane.managementId, session: pane.id, status: pane.activity?.state || "", name: pane.heading.textContent, group: pane.group.name, key: focusKey(pane.environment) };
  }
  // Same host, container and folder give the same key after reconnecting; it never changes while the folder is open.
  function focusKey(environment) {
    const { notification_workspace, account_scope, container, path } = environment.project;
    return environment.focusKey ??= notification_workspace
      || `remote:${localDocker ? "docker" : "ssh"}:${JSON.stringify([account_scope || profile?.alias || profile?.host || "", container || "", path])}`;
  }
  const focusWindows = window.wincmuxFocusRemote?.({
    openInputs(){
      if (!document.getElementById("workspaceAlertDialog").open) document.getElementById("workspaceAlerts").click();
      refreshActivity.openWorkspaceInputs();
    },
    activity(record,action,payload) {
      if (record.environment !== activeEnvironment) throw Error(window.wincmuxI18n.t("Workspace changed"));
      if (action === "history") return rpc("input_history.entries", {
        workspace_id:record.environment.project.notification_workspace, session_id:record.id,
        session_wide:true, limit:10, before:payload.before, snapshot:payload.snapshot
      });
      const button = document.querySelector(".remote-task-open");
      if (!button || button.disabled) throw Error(window.wincmuxI18n.t("Terminal unavailable"));
      button.click();
      return true;
    },
    kind: localDocker ? "docker" : "ssh",
    mount: () => document.querySelector(".workspace-notice-tools"),
    find: id => [...panes].find(pane => pane.managementId === id),
    hide: hidePane,
    context: () => remoteFocusContext(activeEnvironment),
    caption(){
      const env=activeEnvironment,p=env?.focused;
      const current=p&&!p.hidden&&p.group===env.activeGroup?p:null;
      return {kind:localDocker?"docker":env?.project.container?"ssh-docker":"ssh",
        workspace:env?.tab.querySelector(".environment-label")?.textContent,
        name:current?.heading.textContent,provider:current?.launch};
    },
    resolve: (key,name) => remoteFocusContext([...environments.values()].find(env=>focusKey(env)===key),name),
    files: async (record,{op,path="",page=0,section,text,original}) => {
      if (record.ended) throw Error("Session ended");
      const actions={list:"files",preview:"preview",git:"git-status",diff:"git-diff",save:"save-text"};
      if(!Object.hasOwn(actions,op))throw Error("Unsupported action");
      const result=await viewerCall(actions[op],
        {relative:path,extensions:[],page,staged:section==="staged",text,original,maxPreviewBytes:8388608},record.id);
      if(op==="git"){
        const items=[];
        for(const {relative:relativePath,status} of result.items){
          if(status==="??")items.push({relativePath,status,section:"untracked"});
          else {
            if(status[0]!==" ")items.push({relativePath,status:status[0],section:"staged"});
            if(status[1]!==" ")items.push({relativePath,status:status[1],section:"unstaged"});
          }
        }
        return {...result,items,page};
      }
      if(result.binary)return {kind:"binary"};
      if(result.truncated)return {kind:"large"};
      return result;
    },
    inventory:()=>[...panes].filter(p=>p.id&&!p.ended).map(focusPane),
    async finish(mode){
      if(mode!=="terminate")throw Error("End these terminals");
      for(const pane of [...panes])await pane.dispose();
    },
    accountContext:key=>accountContext([...environments.values()].find(item=>focusKey(item)===key)??null),
    create: createFocusTerminal
  });
  const focusScopes = new Map();
  function scopeToken(key) {
    if (!focusScopes.has(key)) focusScopes.set(key,crypto.randomUUID());
    return focusScopes.get(key);
  }
  function remoteFocusContext(environment,nameOfGroup) {
      if (!environment) return null;
      const selectedGroup = environment.groups.find(g=>g.name===nameOfGroup) ?? environment.activeGroup;
      const live = [...panes].filter(pane => pane.environment === environment && pane.group === selectedGroup
        && pane.id && !pane.ended && !pane.hidden);
      const { container, path } = environment.project;
      const place = container ? dockerItems.find(item => item.ID === container)?.Names || container.slice(0, 12) : profile?.alias || profile?.host;
      const name = environment.tab.querySelector(".environment-label")?.textContent || path;
      const scope=environment.project.account_scope;
      const authority=scope && JSON.parse(scope)[0];
      return { key: focusKey(environment),source:[...panes].find(p=>p.environment===environment&&p.id&&!p.ended)?.id,
        connection: !localDocker && authority ? scopeToken("ssh:"+authority) : "",
        container: container && scope ? scopeToken("container:"+scope) : "", title: [name, place].filter(Boolean).join(" · "), path, panes: live.map(focusPane),
        selected: live.includes(environment.focused) ? environment.focused.managementId : "", group: selectedGroup.name };
  }
  function createFocusTerminal(key, groupName, profile, account) {
    return guarded(async () => {
      const environment = [...environments.values()].find(item => focusKey(item) === key);
      const missing = () => Error(window.wincmuxI18n.t("Workspace not found."));
      if (!environment) throw missing();
      const group = environment.activeGroup.name === groupName ? environment.activeGroup
        : environment.groups.find(item => item.name === groupName) ?? environment.groups.find(item => item.isDefault) ?? environment.activeGroup;
      const live = () => [...panes].find(pane => pane.environment === environment && pane.id && !pane.ended)?.id;
      // A live terminal fixes the server, container and folder. Without one, only the connection's current target does.
      if (!live()) {
        if (activeEnvironment === environment) environment.project = await rpc("set-target", environment.project);
        else await switchEnvironment(environment);
        if (activeEnvironment !== environment) throw missing();
      }
      const override=profile&&account&&(account.id===null||typeof account.id==="string")?{[profile.id]:account.id}:{};
      const pane = await openTerminal(profile?.id ?? "shell", null, null, null, null, false, override, null, { environment, group, terminal: live() });
      if (!pane && profile) return null;
      if (!pane) throw Error(window.wincmuxI18n.t("Terminal is no longer available."));
      return focusPane(pane);
    }, true);
  }
  function refitEnvironment(environment) {
    requestAnimationFrame(() => {
      for (const pane of panes) if (pane.environment === environment) pane.fit();
    });
  }
  function syncMoveButtons() {
    for (const pane of panes) {
      const moving = pane === movingPane;
      pane.moveButton?.setAttribute("aria-pressed", String(moving));
      pane.moveButton?.setAttribute("aria-label", moving ? cancelMoveLabel : moveLabel);
      if (pane.moveButton) pane.moveButton.title = moving ? cancelMoveLabel : `${moveLabel} (Shift+클릭: 목록) (Ctrl+Alt+P)`;
    }
  }
  function clearPaneMove() {
    movingPane = null;
    syncMoveButtons();
    for (const pane of panes) pane.node.classList.remove("pane-move-source", "pane-move-target", "pane-drop-left", "pane-drop-right", "pane-drop-up", "pane-drop-down");
    renderPaneGroups();
  }
  function startPaneMove(source) {
    if (movingPane === source) { clearPaneMove(); status("터미널 이동을 취소했습니다."); return; }
    if (!panes.has(source) || source.hidden) return;
    const targets = [...panes].some(pane => pane !== source && pane.group === source.group && !pane.hidden);
    if (!targets && source.environment.groups.length < 2) return status("이동할 다른 터미널이나 그룹이 없습니다.");
    clearPaneMove();
    movingPane = source;
    syncMoveButtons();
    source.node.classList.add("pane-move-source");
    for (const pane of panes) if (pane !== source && pane.group === source.group && !pane.hidden) pane.node.classList.add("pane-move-target");
    renderPaneGroups();
    status("터미널 이동: 대상 가장자리를 클릭하거나 왼쪽 그룹을 선택하세요. Esc로 취소할 수 있습니다.");
  }
  function paneDropDirection(node, x, y) {
    const rect = node.getBoundingClientRect();
    const edges = [["up", (y - rect.top) / Math.max(1, rect.height)], ["down", (rect.bottom - y) / Math.max(1, rect.height)],
      ["left", (x - rect.left) / Math.max(1, rect.width)], ["right", (rect.right - x) / Math.max(1, rect.width)]];
    return edges.sort((a, b) => a[1] - b[1])[0][0];
  }
  function showPaneDrop(pane, direction) {
    for (const key of ["left", "right", "up", "down"]) pane.node.classList.toggle(`pane-drop-${key}`, key === direction);
  }
  function movePaneToPlacement(source, destination, direction) {
    if (!panes.has(source) || !panes.has(destination) || source.group !== destination.group || source === destination) return;
    if (!window.wincmuxRemoteLayout.move(source.group.root, source.node, destination.node, direction)) return;
    clearPaneMove();
    refitEnvironment(source.environment);
    source.focus();
    status(`터미널을 ${destination.node.querySelector(".pane-title strong")?.textContent ?? "대상"} ${direction}에 배치했습니다.`);
  }
  function movePaneToGroup(source, group, options = {}) {
    if (!panes.has(source) || source.hidden || source.group === group || !source.environment.groups.includes(group)) return false;
    const previous = source.group;
    window.wincmuxRemoteLayout.remove(source.node);
    if (previous.focused === source) previous.focused = [...panes].findLast(pane => pane.group === previous && !pane.hidden && pane !== source) ?? null;
    source.group = group;
    const anchor = [...panes].findLast(pane => pane.group === group && pane !== source && !pane.hidden)?.node;
    window.wincmuxRemoteLayout.mount(group.root, source.node, anchor, "right");
    if (options.defer) return true;
    finishPaneGroupMove(source, group);
    return true;
  }
  function finishPaneGroupMove(source, group, options = {}) {
    clearPaneMove();
    switchPaneGroup(source.environment, group);
    selectRemotePane(source);
    updateEqualize();
    source.fit();
    source.focus();
    if (!options.silent) status(`${group.name}으로 터미널을 이동했습니다.`);
  }
  // Capture phase so Esc cancels the move without also being typed into the terminal.
  document.addEventListener("keydown", event => { if (event.key === "Escape" && movingPane && !document.querySelector("dialog:modal")) { event.preventDefault(); event.stopPropagation(); clearPaneMove(); status("터미널 이동을 취소했습니다."); } }, true);
  function openMoveDialog(source) {
    if (!panes.has(source) || source.hidden) return;
    const targets = [...panes].filter(pane => pane.group === source.group && !pane.hidden && pane !== source);
    const otherGroups = source.environment.groups.filter(group => group !== source.group);
    if (!targets.length && !otherGroups.length) return;
    const dialog = el("moveRemotePaneDialog");
    if (dialog.open) return;
    el("moveRemotePaneSource").textContent = `이동할 터미널: ${source.node.querySelector(".pane-title strong")?.textContent ?? "터미널"}`;
    const list = el("moveRemotePaneTargets");
    list.replaceChildren();
    for (const targetPane of targets) {
      const row = document.createElement("div");
      row.className = "move-target-row";
      const name = document.createElement("strong");
      name.textContent = `기준: ${targetPane.node.querySelector(".pane-title strong")?.textContent ?? "터미널"}`;
      const actions = document.createElement("div");
      actions.className = "move-target-actions";
      for (const [direction, label] of [["left", "왼쪽"], ["right", "오른쪽"], ["up", "위"], ["down", "아래"]]) {
        actions.append(button(label, () => {
          if (!panes.has(source) || !panes.has(targetPane)) return;
          dialog.close();
          movePaneToPlacement(source, targetPane, direction);
        }));
      }
      row.append(name, actions);
      list.append(row);
    }
    for (const group of otherGroups) {
      const row = document.createElement("div");
      row.className = "move-target-row";
      const name = document.createElement("strong");
      name.textContent = `그룹: ${group.name}`;
      row.append(name, button("이 그룹으로 이동", () => {
        dialog.close();
        movePaneToGroup(source, group);
      }));
      list.append(row);
    }
    dialog.showModal();
  }
  el("cancelMoveRemotePane").addEventListener("click", () => el("moveRemotePaneDialog").close());
  function updateEqualize() {
    const root = activeEnvironment?.activeGroup?.root;
    const visibleCount = root?.querySelectorAll(".pane").length ?? 0;
    el("equalizeRemotePanes").hidden = visibleCount < 2;
    if (root) window.wincmuxRemoteLayout.updateGridWidth(root);
    for (const pane of panes) {
      pane.moveButton.disabled = pane.hidden || (![...panes].some(other => other !== pane && other.group === pane.group && !other.hidden) && pane.environment.groups.length < 2);
    }
  }
  function equalizeRemotePaneSizes(environment) {
    window.wincmuxRemoteLayout.equalize(environment.activeGroup.root);
    refitEnvironment(environment);
    status("터미널 크기를 균등하게 배분했습니다.");
  }
  el("equalizeRemotePanes").addEventListener("click", () => {
    const environment = activeEnvironment;
    const group = environment?.activeGroup;
    if (!group) return;
    const list = () => [...group.root.querySelectorAll(".pane")];
    const items = list();
    window.wincmuxPaneArrangement.open({
      items,
      equalize: () => equalizeRemotePaneSizes(environment),
      arrange(rows) {
        const current = list();
        if (environment !== activeEnvironment || environment.activeGroup !== group
            || current.length !== items.length || current.some((pane, index) => pane !== items[index])) {
          throw new Error("The pane list changed. Open the arrangement menu again.");
        }
        if (movingPane) clearPaneMove();
        window.wincmuxRemoteLayout.arrange(group.root, rows);
        updateEqualize();
        refitEnvironment(environment);
        status("Pane grid arranged");
      }
    });
  });
  document.addEventListener("keydown", event => {
    if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.code === "KeyE"
        && !event.isComposing && !document.querySelector("dialog:modal") && !el("equalizeRemotePanes").hidden) {
      event.preventDefault();
      equalizeRemotePaneSizes(activeEnvironment);
    }
  });

  async function setViewerOpen(open, reveal) {
    if (activeEnvironment) activeEnvironment.open = open;
    window.wincmuxViewerPanel.setOpen(viewerPanel, open);
    if (open) { live?.start(); return list(reveal); }
    live?.stop();
    liveDirs.clear(); // drop references to the closed tree's DOM
    request += 1;
    clearPreview();
    el("entries").replaceChildren();
  }
  async function viewerTask(work) {
    const environment = activeEnvironment;
    try {
      await work();
    } catch (error) {
      if (environment === activeEnvironment && environment?.open) {
        window.wincmuxToast.show(error, "error");
      }
    }
  }
  function viewerCall(action, params, sourceId = activeEnvironment?.focused?.id) {
    if (action === "download") params = { ...params, language: window.wincmuxI18n.language };
    return rpc(action, { ...params, source_terminal_id: sourceId });
  }

  // Keep folder and extension filters, but don't combine the link with a previous content query.
  function searchMissingPath(name) {
    const changedView = view !== "files";
    if (changedView) {
      view = "files";
      folder = treeRoot;
      page = 0;
      updateFileTabs();
    }
    if (changedView || viewerPanel.panel.hidden) void viewerTask(() => setViewerOpen(true));
    el("search").value = name;
    el("searchContent").value = "";
    updateSearchOptionsLabel();
    el("searchForm").requestSubmit();
    el("search").focus();
  }

  async function revealTerminalPath(path, environment, sourceId, line, searchMissing = true) {
    if (environment !== activeEnvironment || !sourceId) return;
    const t = window.wincmuxI18n.t;
    const panel = window.wincmuxViewerPanel;
    const root = environment.project.path.replace(/\/+$/, "");
    const absolute = path.replace(/\/+/g, "/").replace(/\/$/, "");
    // Intent: a newer click, closing, another environment/view or a direct pick cancels; refreshes do not.
    const ticket = beginReveal(() => ({ environment: activeEnvironment, open: !viewerPanel.panel.hidden, view, folder, picks: previewPicks }));
    alert(null);
    if (!panel.within(absolute, root) || absolute.split("/").some(part => part === "." || part === "..")) {
      throw Object.assign(Error(t("The terminal path is outside this workspace.")), { code: "outside" });
    }
    const relative = absolute === root ? "" : absolute.slice(root.length + 1);
    const typed = el("search").value;
    const content = el("searchContent").value;
    let result;
    try {
      result = await viewerCall("locate-path", { relative }, sourceId);
    } catch (error) {
      if (ticket.current()) throw error;
      return;
    }
    if (!ticket.current()) return;
    if (searchMissing && result.kind === "unavailable") {
      const name = panel.fallbackFileName(path);
      if (name) {
        // Text typed while the path was being checked is newer than this click.
        if (el("search").value === typed && el("searchContent").value === content) searchMissingPath(name);
        return;
      }
    }
    const messages = {
      unavailable: "The terminal path does not exist or cannot be accessed.",
      unsupported: "The file tree does not support this type of path.",
      outside: "The terminal path is outside this workspace."
    };
    const directory = result.kind === "directory";
    if (!directory && result.kind !== "file") {
      throw Object.assign(Error(t(messages[result.kind] || "The terminal path could not be checked.")), { code: result.kind });
    }
    const extensions = extensionFilter.values();
    if (!hiddenFolders.visible()(relative, directory) ||
        (!directory && extensions.length && !extensions.some(ext => relative.toLowerCase().endsWith("." + ext.toLowerCase())))) {
      throw Object.assign(Error(t("The terminal path is hidden by the current file filters.")), { code: "hidden" });
    }

    const plan = panel.planReveal(relative, directory, folderPicker.activePaths(), treeRoot);
    const { savedRoot } = plan;
    if (savedMode() && savedRoot === undefined) folderPicker.showAll();
    treeRoot = plan.focusRoot;
    if (savedRoot) collapsedSaved().delete(savedRoot);
    view = "files";
    page = 0;
    folder = directory ? relative : relative.slice(0, Math.max(0, relative.lastIndexOf("/")));
    for (const item of plan.open) treeOpen.add(item);
    const reveal = { relative, savedRoot, next: new Map(plan.steps), row: null, sourceId };
    updateFileTabs();
    const row = await panel.renderReveal(ticket, async first => {
      reveal.row = null;
      const render = first ? setViewerOpen(true, reveal) : list(reveal);
      const token = request;
      if (first) ticket.rebase();
      await render;
      const stale = token !== request;
      const found = reveal.row || (relative === plan.root && !savedRoot ? el("location").lastElementChild : null);
      return { stale, row: !stale && found?.isConnected ? found : null };
    }, t("The terminal path could not be shown in the file tree."));
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Always reload, so the same file opened at a different line moves to that line.
    if (!directory) {
      await loadPreview(relative, undefined, line, sourceId);
    }
  }
  window.wincmuxViewerPanel.bindViewerWidth(viewerPanel.content, viewerPanel.panel, viewerPanel.divider);
  viewerPanel.button.addEventListener("click", () => {
    if (!viewerPanel.panel.hidden) void setViewerOpen(false);
    else void viewerTask(() => setViewerOpen(true));
  });
  el("closeRemoteViewer").addEventListener("click", () => {
    void setViewerOpen(false);
    viewerPanel.button.focus();
  });

  const previewSearch = {codeLines:[], findMatches:[], findIndex:-1};
  const { findInPreview } = window.wincmuxViewerFind(previewSearch);
  window.wincmuxViewerSelection(el("preview"), () => {
    if (view !== "files" || !preview?.title || preview.section || viewerPanel.panel.hidden ||
        !activeEnvironment || activeEnvironment.project !== target) return;
    const env = activeEnvironment, file = preview;
    return {
      path: file.title, lines: previewSearch.codeLines,
      current: () => activeEnvironment === env && preview === file && view === "files" && !viewerPanel.panel.hidden,
      source: () => remoteSelectionSource(),
      copy: text => copyPreviewText(text, "선택한 글자를 복사했습니다.")
    };
  });
  function clearPreviewSearch() {
    el("viewerFindBar").hidden = true;
    el("viewerFindInput").value = "";
    previewSearch.codeLines = [];
    previewSearch.findMatches = [];
    previewSearch.findIndex = -1;
  }
  el("remoteViewer").addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && !el("viewerFindBar").hidden) {
      event.preventDefault();
      event.stopPropagation();
      el("viewerFindInput").focus();
      el("viewerFindInput").select();
    }
  }, true);
  const showFileEdit = window.wincmuxViewerEditor(el("markdownToggle"), () => {
    const file = preview;
    if (view !== "files" || !file?.sourceId || file.section || file.kind !== "text" || file.binary || file.truncated) return;
    const {sourceId, title: path, text} = file;
    const environment = activeEnvironment;
    const owner = [...panes].find(p => p.id === sourceId);
    const valid = () => !!owner && !owner.ended && panes.has(owner) && owner.id === sourceId &&
      owner.environment === environment && activeEnvironment === environment;
    if (!valid()) return status(wincmuxI18n.t("The workspace changed. Reopen the file before saving."));
    return {
      path, text, title: remoteAbsolutePath(path), valid,
      request: ({op, original, text}) => viewerCall(op === "save" ? "save-text" : "preview",
        {relative: path, original, text}, sourceId),
      refresh: () => {
        if (view === "files" && preview?.title === path && preview.sourceId === sourceId)
          void loadPreview(path, undefined, undefined, sourceId);
      }
    };
  });
  function clearPreview() {
    showFileEdit(false);
    clearPreviewSearch();
    previewRequest += 1;
    preview = null;
    previewKey = null;
    el("remoteCopyMenu").hidePopover();
    el("preview").replaceChildren();
    el("preview").hidden = true;
    el("previewHeader").hidden = true;
    el("previewPlaceholder").hidden = false;
    el("previewPlaceholder").classList.remove("viewer-preview-loading");
    el("previewPlaceholder").textContent = "왼쪽 목록에서 파일을 선택하세요.";
    el("remoteViewer").querySelector(".viewer-detail").removeAttribute("aria-busy");
    for (const entry of el("entries").querySelectorAll("button.active")) {
      entry.classList.remove("active");
      entry.removeAttribute("aria-current");
    }
  }
  function showPreviewLoading(label) {
    const placeholder = el("previewPlaceholder");
    placeholder.textContent = label;
    placeholder.classList.add("viewer-preview-loading");
    el("remoteViewer").querySelector(".viewer-detail").setAttribute("aria-busy", "true");
  }
  function finishPreviewLoading() {
    el("previewPlaceholder").classList.remove("viewer-preview-loading");
    el("remoteViewer").querySelector(".viewer-detail").removeAttribute("aria-busy");
  }
  el("closePreview").addEventListener("click", () => {
    const selected = el("entries").querySelector("button.active");
    clearPreview();
    (selected || el("search")).focus();
  });
  const remoteAbsolutePath = relative => `${target.path.replace(/\/$/, "")}/${relative}`;
  const copyPreviewText = async (text, feedback) => {
    try {
      await invoke("desktop_action", { action: "clipboard-write", params: { text } });
      status(feedback);
    } catch (error) { alert(error); }
  };
  el("copyRemotePath").addEventListener("click", () => {
    if (preview?.title && target) void copyPreviewText(remoteAbsolutePath(preview.title), "절대 경로를 복사했습니다.");
  });
  el("copyRemoteContent").addEventListener("click", () => {
    if (!el("copyRemoteContent").disabled && preview) void copyPreviewText(preview.text, "내용을 복사했습니다.");
  });
  el("downloadRemoteFile").addEventListener("click", async () => {
    if (!preview?.title || !target) return;
    const relative = preview.title;
    const download = el("downloadRemoteFile");
    download.disabled = true;
    status("파일을 다운로드하는 중…");
    try {
      const result = await viewerCall("download", { relative });
      if (!result.cancelled) status(`다운로드 완료: ${result.path}`);
    } catch (error) { alert(error); }
    finally { download.disabled = false; }
  });
  async function showFiles() {
    view = "files";
    folder = treeRoot;
    treeOpen.clear();
    page = 0;
    updateFileTabs();
    await list();
  }
  function updateFileTabs() {
    el("fileTab").setAttribute("aria-pressed", String(view === "files"));
    el("gitTab").setAttribute("aria-pressed", String(view === "git"));
    el("remoteListTitle").textContent = view === "git" ? "Git 목록" : "파일 목록";
  }
  function updateSearchOptionsLabel() {
    window.wincmuxViewerFilters(el("searchForm"),{content:el("searchContent"),scope:el("searchScope"),exclude:el("searchExclude")},extensionFilter,folder);
  }
  function updateViewerScope() {
    const location = el("location");
    location.replaceChildren();
    location.title = view === "files" && folder ? remoteAbsolutePath(folder) : target.path;
    el("entries").setAttribute("role", view === "files" ? "tree" : "list");
    if (view === "git") location.textContent = target.path;
    else {
      const root = button(target.path, () => setTreeRoot(""));
      root.title = target.path;
      hiddenFolders.bind(root, "");
      const ancestors = document.createElement("div");
      ancestors.className = "viewer-path-ancestors";
      if (folder) {
        ancestors.append(root);
        location.append(ancestors);
      } else location.append(root);
      let relative = "";
      for (const segment of folder.split("/").filter(Boolean)) {
        relative = relative ? `${relative}/${segment}` : segment;
        const selected = relative;
        const crumb = button(segment, () => { folder = selected; updateViewerScope(); });
        crumb.title = remoteAbsolutePath(selected);
        const separator = document.createElement("span");
        separator.className = "viewer-path-separator";
        separator.setAttribute("aria-hidden", "true");
        separator.textContent = "/";
        if (selected === folder) {
          crumb.className = "viewer-path-current";
          crumb.setAttribute("aria-current", "location");
          location.append(separator, crumb);
        } else ancestors.append(separator, crumb);
      }
    }
    el("focusTreeFolder").disabled = view !== "files" || savedMode() || !folder || treeRoot === folder;
    el("restoreTreeRoot").disabled = view !== "files" || savedMode() || !treeRoot;
    if (view === "files" && treeRoot && !savedMode()) el("remoteListTitle").textContent = "파일 목록 · " + treeRoot;
    else el("remoteListTitle").textContent = view === "git" ? "Git 목록" : "파일 목록";
    const scope = view === "files" && folder;
    el("searchScope").disabled = savedMode() || !scope;
    if (savedMode() || !scope) el("searchScope").checked = false;
    el("search").title = scope ? `${target.path.replace(/\/$/, "")}/${folder}` : target.path;
    const savedList = savedFolders();
    const savedSet = new Set(savedList);
    const registered = savedSet.has(folder);
    el("manageHiddenFolders").hidden = view !== "files";
    const saveButton = el("saveCurrentFolder");
    saveButton.disabled = view !== "files" || !folder || registered || savedList.length >= 20;
    window.wincmuxFolderSaveState(saveButton, folder, registered);
    folderPicker.refresh();
    hiddenFolders.refresh();
    for (const node of el("entries").querySelectorAll(".viewer-tree-name[data-scope]")) {
      node.classList.toggle("scope-active", node.dataset.scope === folder);
      node.classList.toggle("is-saved", savedSet.has(node.dataset.scope));
      node.setAttribute("aria-current", node.dataset.scope === folder ? "location" : "false");
    }
    updateSearchOptionsLabel();
  }
  function setTreeRoot(path) {
    folder = treeRoot = path;
    page = 0;
    el("focusTreeFolder").closest("details").open = false;
    return viewerTask(list);
  }
  el("focusTreeFolder").onclick = () => setTreeRoot(folder);
  el("restoreTreeRoot").onclick = () => setTreeRoot("");
  // VS Code-style keyboard tree: one tab stop (roving), arrows move/expand/collapse, Enter/Space use the button's own click.
  const treeItemSelector = ".viewer-saved-toggle, .viewer-tree-name";
  const treeItems = () => [...el("entries").querySelectorAll(treeItemSelector)].filter(node => !node.disabled && !node.closest("[hidden]"));
  function setTreeStop(node) {
    if (treeStop && treeStop !== node) treeStop.tabIndex = -1;
    treeStop = node;
    node.tabIndex = 0;
  }
  function syncTreeStop() {
    if (view !== "files" || (treeStop?.isConnected && !treeStop.closest("[hidden]") && el("entries").contains(treeStop))) return;
    const first = treeItems()[0];
    if (first) setTreeStop(first);
  }
  function scheduleTreeStop() {
    if (treeStopQueued) return;
    treeStopQueued = true;
    requestAnimationFrame(() => { treeStopQueued = false; syncTreeStop(); });
  }
  const treeToggleOf = node => node.classList.contains("viewer-saved-toggle") ? node : node.closest(".viewer-tree-row")?.querySelector(".viewer-tree-toggle");
  const treeChildrenOf = node => node.classList.contains("viewer-saved-toggle")
    ? node.closest(".viewer-tree-saved-group")?.lastElementChild
    : node.closest(".viewer-tree-row")?.nextElementSibling;
  function treeParentOf(node) {
    if (node.classList.contains("viewer-saved-toggle")) return null;
    const group = node.closest(".viewer-tree-children");
    if (group) return group.previousElementSibling?.querySelector(".viewer-tree-name");
    return node.closest(".viewer-tree-saved-group")?.querySelector(".viewer-saved-toggle");
  }
  // Same left-list scroll jump as the local viewer (shared helper in terminal-scroll-jump.js).
  window.wincmuxViewerScrollJump(el("entries"));
  window.wincmuxViewerScrollJump(el("preview"), true);
  el("entries").addEventListener("focusin", event => {
    const node = event.target.closest?.(treeItemSelector);
    if (node && !node.disabled && view === "files") setTreeStop(node);
  });
  el("entries").addEventListener("keydown", event => {
    const current = event.target;
    if (view !== "files" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !current.matches?.(treeItemSelector)) return;
    const items = treeItems();
    const index = items.indexOf(current);
    const expanded = current.getAttribute("aria-expanded");
    let next = null;
    if (event.key === "ArrowDown") next = items[index + 1];
    else if (event.key === "ArrowUp") next = items[index - 1];
    else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items.at(-1);
    else if (event.key === "ArrowRight") {
      if (expanded === "false") treeToggleOf(current)?.click();
      else if (expanded === "true" && treeChildrenOf(current)?.contains(items[index + 1])) next = items[index + 1];
    } else if (event.key === "ArrowLeft") {
      if (expanded === "true") treeToggleOf(current)?.click();
      else next = treeParentOf(current);
    } else return;
    event.preventDefault();
    next?.focus();
  });
  async function renderTreeDirectory(relative, container, depth, childPage, token, reveal, patch) {
    if (childPage === 0 && !patch) container._treeLoad = ++treeLoadSeq;
    const loadId = container._treeLoad;
    const stale = () => token !== request || container._treeLoad !== loadId;
    const saved = savedFolderSet();
    const loading = patch ? null : treeLoading(childPage ? "다음 파일 목록 불러오는 중…" : `${relative.split("/").pop() || "파일 목록"} 읽는 중…`);
    if (!patch) {
      if (childPage === 0) container.replaceChildren(loading);
      else container.append(loading);
      container.setAttribute("aria-busy", "true");
    }
    let result;
    let loadedPage = childPage;
    let firstLoaded = childPage;
    let seenAt = performance.now();
    const items = patch ? [...patch.items] : [];
    const place = (...nodes) => {
      const ref = patch ? patch.before() ?? container.querySelector(":scope > .viewer-tree-more:not(.viewer-tree-first), :scope > .viewer-tree-error") : null;
      if (ref) ref.before(...nodes);
      else container.append(...nodes);
    };
    const wanted = reveal?.next.get(relative);
    const visible = hiddenFolders.visible();
    try {
      for (; !patch;) {
        // With a wanted child the backend finds its page in one pass; no need to walk the folder page by page.
        const wantedName = wanted && loadedPage === childPage ? wanted.slice(relative ? relative.length + 1 : 0) : undefined;
        result = await viewerCall("files", { page: loadedPage, relative, extensions: extensionFilter.values(), ...(wantedName ? { wantedName } : {}) }, reveal?.sourceId);
        if (stale()) return;
        seenAt = performance.now();
        if (wantedName && result.located === true && Number.isInteger(result.page)) { loadedPage = firstLoaded = result.page; }
        const visibleItems = result.items.filter(item => visible(item.relative, item.kind === "directory"));
        items.push(...visibleItems);
        if (!wanted || result.located !== undefined || visibleItems.some(item => item.relative === wanted) || !result.hasMore || loadedPage >= 500) break;
        loadedPage++;
      }
    }
    finally { if (!patch) { loading.remove(); container.removeAttribute("aria-busy"); } }
    if (childPage === 0 && !patch) container.replaceChildren();
    if (patch) container.querySelector(":scope > .viewer-tree-empty")?.remove();
    if (!patch && !items.length && childPage === 0 && !result.hasMore) {
      const empty = document.createElement("div");
      empty.className = "viewer-tree-empty";
      empty.textContent = "폴더가 비어 있습니다.";
      container.append(empty);
    }
    for (const item of items) {
      if (stale()) return;
      const row = document.createElement("div");
      row.className = "viewer-tree-row";
      row.dataset.path = item.relative;
      row.dataset.kind = item.kind;
      row.style.setProperty("--tree-depth", Math.min(depth, 12));
      let toggle = null;
      const name = button(item.name, () => {
        if (item.kind === "directory") {
          folder = item.relative;
          updateViewerScope();
          if (!treeOpen.has(item.relative)) void viewerTask(toggle);
        } else if (previewKey !== `|${item.relative}`) loadPreview(item.relative);
      });
      name.className = "viewer-tree-name file-tree-entry";
      name.tabIndex = -1;
      name.dataset.kind = item.kind === "directory" ? "folder" : item.kind === "file" ? "file" : "link";
      if (item.kind === "file") window.wincmuxFileIcon(name,item.name);
      name.title = item.relative;
      name.setAttribute("role", "treeitem");
      name.setAttribute("aria-level", String(depth + 1));
      if (reveal?.relative === item.relative) reveal.row = name;
      if (item.kind === "directory") {
        hiddenFolders.bind(row, item.relative);
        name.dataset.scope = item.relative;
        name.classList.toggle("is-saved", saved.has(item.relative));
        name.classList.toggle("scope-active", folder === item.relative);
        name.setAttribute("aria-current", folder === item.relative ? "location" : "false");
        name.setAttribute("aria-expanded", String(treeOpen.has(item.relative)));
        const children = document.createElement("div");
        children.className = "viewer-tree-children";
        children.setAttribute("role", "group");
        children.hidden = !treeOpen.has(item.relative);
        const toggleButton = button(treeOpen.has(item.relative) ? "▾" : "▸", () => viewerTask(toggle));
        toggleButton.className = "viewer-tree-toggle";
        toggleButton.tabIndex = -1;
        toggleButton.title = "폴더 펼치기/접기";
        toggleButton.setAttribute("aria-label", `${item.name} 폴더 펼치기/접기`);
        toggleButton.setAttribute("aria-expanded", String(treeOpen.has(item.relative)));
        toggle = async () => {
          if (treeOpen.has(item.relative)) {
            treeOpen.delete(item.relative);
            liveDirs.delete(item.relative);
            children._treeLoad = ++treeLoadSeq;
            children.replaceChildren();
            children.hidden = true;
            scheduleTreeStop();
            if (folder === item.relative || folder.startsWith(`${item.relative}/`)) {
              folder = relative;
              updateViewerScope();
            }
          } else {
            treeOpen.add(item.relative);
            children.hidden = false;
            toggleButton.disabled = true;
            toggleButton.textContent = "…";
            toggleButton.setAttribute("aria-label", `${item.name} 폴더 읽는 중`);
            try { await renderTreeDirectory(item.relative, children, depth + 1, 0, request); }
            catch (error) { showListError(children, error); }
            finally { toggleButton.disabled = false; toggleButton.setAttribute("aria-label", `${item.name} 폴더 펼치기/접기`); }
          }
          toggleButton.textContent = treeOpen.has(item.relative) ? "▾" : "▸";
          toggleButton.setAttribute("aria-expanded", String(treeOpen.has(item.relative)));
          name.setAttribute("aria-expanded", String(treeOpen.has(item.relative)));
        };
        row.append(toggleButton, name);
        place(row, children);
        if (treeOpen.has(item.relative)) {
          try { await renderTreeDirectory(item.relative, children, depth + 1, 0, token, wanted === item.relative ? reveal : undefined); }
          catch (error) { showListError(children, error); }
        }
      } else {
        const spacer = document.createElement("span");
        if (item.kind === "file") hiddenFolders.bind(row, item.relative, false);
        spacer.className = "viewer-tree-spacer";
        name.dataset.relative = item.relative;
        name.disabled = item.kind !== "file";
        row.append(spacer, name);
        place(row);
      }
    }
    if (stale()) return;
    scheduleTreeStop();
    if (patch) return;
    // Register only once every row (and every open subfolder) is in place, so a live diff never sees a half-built folder.
    if (childPage === 0 || container === el("entries")) container._pageFrom = firstLoaded;
    Object.assign(container, { _pageTo: loadedPage, _depth: depth, _seenAt: seenAt });
    liveDirs.set(relative, container);
    if (relative === "") {
      page = loadedPage;
      el("pageNumber").textContent = String(page + 1);
      el("paging").hidden = !page && !result.hasMore;
      el("prevPage").disabled = !page;
      el("nextPage").disabled = !result.hasMore;
    } else {
      if (firstLoaded > 0 && childPage === 0) {
        const first = button("처음 파일 목록", () => viewerTask(() => renderTreeDirectory(relative, container, depth, 0, request)));
        first.className = "viewer-tree-more viewer-tree-first";
        first.style.setProperty("--tree-depth", Math.min(depth, 12));
        container.prepend(first);
      }
      if (result.hasMore) addTreeMore(relative, container, depth, loadedPage);
    }
  }
  function addTreeMore(relative, container, depth, loadedPage) {
    const more = button("다음 파일 목록", () => viewerTask(async () => { more.remove(); await renderTreeDirectory(relative, container, depth, loadedPage + 1, request); }));
    more.className = "viewer-tree-more";
    more.style.setProperty("--tree-depth", Math.min(depth, 12));
    container.append(more);
  }
  // ---- Live viewer updates: only changed folders are diffed in place, only the open file is re-read quietly.
  const sameRow = (row, item) => row.dataset.path === item.relative && row.dataset.kind === item.kind;
  async function syncDirectory(dir, container, valid, token) {
    const visible = hiddenFolders.visible();
    const items = [];
    let hasMore = false;
    for (let pageIndex = container._pageFrom ?? 0; pageIndex <= (container._pageTo ?? container._pageFrom ?? 0); pageIndex++) {
      const result = await viewerCall("files", { page: pageIndex, relative: dir, extensions: extensionFilter.values() });
      items.push(...result.items.filter(item => visible(item.relative, item.kind === "directory")));
      hasMore = Boolean(result.hasMore);
    }
    if (token !== request || !valid() || liveDirs.get(dir) !== container || !container.isConnected) return;
    const rows = [...container.children].filter(node => node.classList.contains("viewer-tree-row"));
    const byPath = new Map(rows.map(row => [row.dataset.path, row]));
    const nextByPath = new Map(items.map(item => [item.relative, item]));
    const removed = rows.filter(row => !nextByPath.has(row.dataset.path) || !sameRow(row, nextByPath.get(row.dataset.path)));
    const added = items.filter(item => !byPath.has(item.relative) || !sameRow(byPath.get(item.relative), item));
    // The "next page" affordance must follow the listing, but only touch it when it actually disagrees.
    const syncMore = () => {
      if (container === el("entries")) {
        if (el("nextPage").disabled !== !hasMore) { el("nextPage").disabled = !hasMore; el("paging").hidden = !page && !hasMore; }
        return;
      }
      const more = container.querySelector(":scope > .viewer-tree-more:not(.viewer-tree-first)");
      if (more && !hasMore) more.remove();
      else if (!more && hasMore) addTreeMore(dir, container, container._depth ?? 0, container._pageTo ?? 0);
    };
    if (!removed.length && !added.length) { syncMore(); return; } // unchanged rows: no DOM work
    for (const row of removed) {
      const kids = row.nextElementSibling?.classList.contains("viewer-tree-children") ? row.nextElementSibling : null;
      if (row.contains(document.activeElement)) {
        const near = [row.previousElementSibling, kids?.nextElementSibling, row.nextElementSibling].find(node => node?.classList.contains("viewer-tree-row") && !removed.includes(node));
        (near?.querySelector(".viewer-tree-name") ?? el("entries").querySelector(".viewer-tree-name"))?.focus({ preventScroll: true });
      }
      if (row.dataset.kind === "directory") {
        treeOpen.delete(row.dataset.path);
        for (const open of [...treeOpen]) if (open.startsWith(`${row.dataset.path}/`)) treeOpen.delete(open);
        liveDirs.delete(row.dataset.path);
      }
      kids?.remove();
      row.remove();
    }
    const present = () => new Map([...container.children].filter(node => node.classList.contains("viewer-tree-row")).map(row => [row.dataset.path, row]));
    for (const item of added) {
      if (token !== request || !valid() || !container.isConnected) return;
      const index = items.indexOf(item);
      const before = () => {
        const rowsNow = present();
        for (let next = index + 1; next < items.length; next++) {
          const row = rowsNow.get(items[next].relative);
          if (row) return row;
        }
        return null;
      };
      await renderTreeDirectory(dir, container, container._depth ?? 0, 0, token, undefined, { items: [item], before });
    }
    syncMore();
    if (!container.querySelector(":scope > .viewer-tree-row") && !hasMore) {
      const empty = document.createElement("div");
      empty.className = "viewer-tree-empty";
      empty.textContent = "폴더가 비어 있습니다.";
      container.append(empty);
    }
    scheduleTreeStop();
  }
  const bigMedia = shown => typeof shown?.dataUrl === "string" && shown.dataUrl.length > 2 * 1024 * 1024;
  async function refreshPreviewQuiet(file, valid) {
    const current = preview;
    if (!current || current.title !== file || current.section || current.kind === "error" || previewKey !== `|${file}`) return;
    // Big inline media (images/PDF/HTML) are not re-downloaded in the background; reselect the file to reload it.
    if (bigMedia(current)) return;
    const token = previewRequest;
    // A missing file or a transient error rejects here: the current display stays and the watcher retries.
    const result = await viewerCall("preview", { relative: file, maxPreviewBytes: maxPreviewBytes() }, current.sourceId);
    if (token !== previewRequest || preview !== current || !valid()) return;
    if (result.kind === "error") throw new Error(String(result.error ?? "preview failed"));
    const keys = new Set([...Object.keys(result), "kind", "text", "binary", "truncated", "dataUrl"]);
    if ([...keys].every(key => result[key] === current[key])) return; // same content: nothing to repaint
    preview = { ...current, ...result, title: file, line: undefined };
    await paintPreview(true);
  }
  const live = window.wincmuxViewerLive?.({
    remote: true,
    snapshot: () => {
      if (!activeEnvironment?.open || !target || view !== "files" || viewerPanel.panel.hidden) return null;
      const dirs = [];
      for (const [dir, container] of liveDirs) {
        if (!container.isConnected) liveDirs.delete(dir);
        else if (!container.closest("[hidden]") && !container.hasAttribute("aria-busy")) dirs.push(dir);
      }
      const file = preview && !preview.section && preview.language !== "diff" && preview.kind !== "error" && preview.kind !== "data" && !bigMedia(preview) && previewKey === `|${preview.title}` ? preview.title : null;
      return { key: [activeEnvironment.key, savedMode() ? "saved" : "tree", treeRoot, JSON.stringify(extensionFilter.values()), JSON.stringify(hiddenFolders.searchRules())].join("\u0000"), dirs, file };
    },
    probe: paths => viewerCall("viewer-probe", { paths }),
    update: async ({ dirs, file, valid, missing }) => {
      const token = request;
      let failure = null;
      // A failing file read must not block folder changes: remember it, run the folders, then rethrow so it is retried.
      if (file !== null && !missing?.has(file)) {
        try { await refreshPreviewQuiet(file, valid); } catch (error) { failure = error; }
      }
      // Every newly registered folder is compared once against its listing (a file created right after the
      // first render must not be missed). One folder at a time keeps SSH/Docker requests sequential.
      for (const dir of dirs) {
        if (missing?.has(dir)) continue; // gone on the server: keep what is shown, the watcher re-reports it on recovery
        const container = liveDirs.get(dir);
        if (!container || token !== request || !valid()) break;
        try { await syncDirectory(dir, container, valid, token); } catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
    }
  });
  function showListError(container, error) {
    const box = document.createElement("div");
    box.className = "viewer-tree-error";
    box.setAttribute("role", "alert");
    const message = document.createElement("p");
    message.textContent = `파일 목록을 읽을 수 없습니다: ${String(error?.message ?? error)}`;
    const retry = button("파일 목록 다시 불러오기", () => viewerTask(list));
    box.append(message, retry);
    container.replaceChildren(box);
  }
  async function list(reveal) {
    if (!target || viewerPanel.panel.hidden) return;
    const token = ++request;
    clearPreview();
    el("paging").hidden = true;
    el("entries").replaceChildren();
    treeStop = null;
    liveDirs.clear(); // the tree is rebuilt below; folders register again as they finish rendering
    updateViewerScope();
    if (view === "files") {
      if (!savedMode()) {
        try { await renderTreeDirectory(treeRoot, el("entries"), 0, page, token, reveal); }
        catch (error) { if (token === request) showListError(el("entries"), error); }
        return;
      }
      const selected = folderPicker.activePaths();
      const visible = hiddenFolders.visible();
      const paths = selected.filter(path => visible(path));
      if (!paths.length) {
        el("entries").textContent = selected.length ? "선택한 폴더가 모두 숨겨져 있습니다." : "등록한 폴더가 없습니다. 전체 폴더에서 폴더를 선택해 등록하세요.";
        return;
      }
      const pendingLoads = [];
      for (const path of paths) {
        if (token !== request) return;
        const group = document.createElement("div");
        group.className = "viewer-tree-saved-group";
        const heading = document.createElement("div");
        heading.className = "viewer-tree-saved-heading";
        const children = document.createElement("div");
        children.setAttribute("role", "group");
        children.hidden = collapsedSaved().has(path);
        let loaded = false;
        let loading = false;
        const loadChildren = async () => {
          if (loaded || loading || token !== request) return;
          loading = true;
          toggle.setAttribute("aria-busy", "true");
          toggle.textContent = `… 📁 ${path}`;
          try {
            await renderTreeDirectory(path, children, 0, 0, token, reveal?.savedRoot === path ? reveal : undefined);
            loaded = true;
          } catch (error) {
            if (token === request) showListError(children, error);
          } finally {
            loading = false;
            toggle.removeAttribute("aria-busy");
            toggle.textContent = `${children.hidden ? "▸" : "▾"} 📁 ${path}`;
          }
        };
        const toggle = button("", () => {
          children.hidden = !children.hidden;
          scheduleTreeStop();
          if (children.hidden) collapsedSaved().add(path); else collapsedSaved().delete(path);
          toggle.setAttribute("aria-expanded", String(!children.hidden));
          toggle.textContent = `${children.hidden ? "▸" : "▾"} 📁 ${path}`;
          if (!children.hidden) void viewerTask(loadChildren);
        });
        toggle.className = "viewer-saved-toggle";
        toggle.tabIndex = -1;
        if (reveal?.relative === path && reveal.savedRoot === path) reveal.row = toggle;
        toggle.textContent = `${children.hidden ? "▸" : "▾"} 📁 ${path}`;
        hiddenFolders.bind(toggle, path);
        toggle.title = path;
        toggle.setAttribute("aria-expanded", String(!children.hidden));
        const remove = button("해제", () => {
          saveFolders(savedFolders().filter(value => value !== path));
          collapsedSaved().delete(path);
          folderPicker.refresh();
          showSavedFolderFeedback(`${path} 등록을 해제했습니다.`);
          void viewerTask(list);
        });
        remove.className = "viewer-saved-remove";
        remove.title = `${path} 등록 해제`;
        remove.setAttribute("aria-label", remove.title);
        heading.append(toggle, remove);
        group.append(heading, children);
        el("entries").append(group);
        if (!children.hidden) pendingLoads.push(loadChildren);
      }
      scheduleTreeStop();
      // Collapsed folders stay unloaded until expanded; expanded ones load a few at a time instead of one after another.
      const queue = [...pendingLoads];
      await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
        for (let run; (run = queue.shift());) {
          if (token !== request) return;
          await run();
        }
      }));
      return;
    }
    const result = await viewerCall("git-status", { page, relative: folder });
    if (token !== request) return;
    if (!result.items.length) el("entries").append(document.createTextNode("변경된 파일이 없습니다."));
    for (const item of result.items) {
      const relative = item.relative;
        const untracked = item.status === "??";
        if (!untracked && item.status[0] !== " ") {
          const entry = button(`스테이징 ${item.status[0]}  ${relative}`, () => loadPreview(relative, { staged: true }));
          entry.dataset.relative = relative;
          entry.dataset.diff = "staged";
          el("entries").append(entry);
        }
        if (untracked || item.status[1] !== " ") {
          const entry = button(`작업 트리 ${item.status[1]}  ${relative}`, () => loadPreview(relative, { untracked }));
          entry.dataset.relative = relative;
          entry.dataset.diff = untracked ? "untracked" : "unstaged";
          el("entries").append(entry);
        }
    }
    el("pageNumber").textContent = String(page + 1);
    el("paging").hidden = !page && !result.hasMore;
    el("prevPage").disabled = !page;
    el("nextPage").disabled = !result.hasMore;
  }
  el("fileTab").addEventListener("click", () => viewerTask(showFiles));
  el("gitTab").addEventListener("click", () => viewerTask(async () => {
    view = "git"; folder = ""; page = 0;
    updateFileTabs();
    await list();
  }));
  el("refreshViewer").addEventListener("click", () => viewerTask(list));
  el("saveCurrentFolder").addEventListener("click", () => {
    const paths = savedFolders();
    if (!folder || paths.includes(folder) || paths.length >= 20) return;
    saveFolders([...paths, folder]);
    folderPicker.refresh();
    updateViewerScope();
    showSavedFolderFeedback(`✓ ${folder} 등록 완료 · 등록 폴더 ${paths.length + 1}개`);
    status(`${folder} 폴더를 등록했습니다.`);
  });
  el("searchContent").addEventListener("input", updateSearchOptionsLabel);
  el("searchScope").addEventListener("change", () => { updateViewerScope(); updateSearchOptionsLabel(); });

  window.wincmuxBindViewerFilters(el("searchOptionsToggle"));
  updateSearchOptionsLabel();
  el("prevPage").addEventListener("click", () => viewerTask(async () => { page -= 1; await list(); }));
  el("nextPage").addEventListener("click", () => viewerTask(async () => { page += 1; await list(); }));
  el("searchClear").addEventListener("click", () => {
    el("search").value = "";
    el("searchContent").value = "";
    el("searchExclude").value = "";
    updateSearchOptionsLabel();
    el("searchForm").requestSubmit();
    el("search").focus();
  });
  el("searchForm").addEventListener("submit", event => {
    event.preventDefault();
    viewerTask(async () => {
      const pattern = el("search").value.trim();
      const contentQuery = el("searchContent").value.trim();
      if (!target) return;
      if (!pattern && !contentQuery) { clearPreview(); await list(); return; }
      clearPreview();
      const token = previewRequest;
      const roots = view === "files" && savedMode() ? folderPicker.activePaths() : [view === "files" && el("searchScope").checked ? folder : ""];
      const nameMode = !contentQuery;
      const items = [];
      let truncated = false;
      for (const scope of roots) {
        const result = await viewerCall(nameMode ? "search-names" : "search", { query: nameMode ? pattern : contentQuery, pattern, relative: scope, exclude: el("searchExclude").value, includeExcluded: true, folderRules: hiddenFolders.searchRules(), extensions: extensionFilter.values() });
        if (token !== previewRequest) return;
        const visible = hiddenFolders.visible(true);
        items.push(...result.items.filter(item => view !== "files" || visible(item.relative, false)));
        truncated ||= result.truncated;
        if (items.length >= 150) { truncated = true; break; }
      }
      if (token !== previewRequest) return;
      el("previewHeader").hidden = false;
      el("preview").hidden = false;
      el("previewPlaceholder").hidden = true;
      el("previewTitle").replaceChildren(`파일 ${nameMode ? "이름" : pattern ? "이름·내용" : "내용"} 검색`, " · ", view === "files" && savedMode() ? `선택 폴더 ${roots.length}개` : roots[0] || "작업공간 전체", truncated ? " · " : "", truncated ? "일부 표시" : "");
      el("previewTitle").removeAttribute("title");
      el("markdownToggle").hidden = true;
      el("remoteCopyOptions").hidden = true;
      el("downloadRemoteFile").hidden = true;
      el("language").textContent = "";
      if (!items.length) el("preview").textContent = "일치하는 파일이 없습니다.";
      for (const hit of items.slice(0, 150)) {
        const row = button("", () => loadPreview(hit.relative, undefined, hit.line));
        if (view === "files") hiddenFolders.bind(row, hit.relative, false);
        row.className = "viewer-search-hit";
        row.title = nameMode ? hit.relative : `${hit.relative}:${hit.line} · ${hit.text}`;
        const path = document.createElement("strong");
        path.textContent = hit.relative;
        path.title = hit.relative;
        window.wincmuxFileIcon(path,hit.relative);
        row.append(path);
        if (!nameMode) {
          const line = document.createElement("span");
          line.className = "viewer-search-line";
          line.textContent = `${hit.line}행`;
          const snippet = document.createElement("span");
          snippet.className = "viewer-search-snippet";
          snippet.title = hit.text;
          const match = hit.text.toLowerCase().indexOf(contentQuery.toLowerCase());
          if (match < 0) snippet.textContent = hit.text;
          else {
            const mark = document.createElement("mark");
            mark.textContent = hit.text.slice(match, match + contentQuery.length);
            snippet.append(document.createTextNode(hit.text.slice(0, match)), mark, document.createTextNode(hit.text.slice(match + contentQuery.length)));
          }
          row.append(line, snippet);
        }
        el("preview").append(row);
      }
    });
  });
  el("searchExclude").addEventListener("input", () => {
    const count = el("searchExclude").value.split(/[,\n]/).filter(value => value.trim()).length;
    el("searchFilterSummary").textContent = count ? `제외 필터 (${count})` : "제외 필터";
    updateSearchOptionsLabel();
  });

  function loadPreview(relative, diff, line, sourceId = activeEnvironment?.focused?.id, data = {}, raw = false) {
    previewPicks += 1;
    return viewerTask(async () => {
      clearPreview();
      const token = previewRequest;
      const section = diff ? (diff.staged ? "staged" : diff.untracked ? "untracked" : "unstaged") : undefined;
      previewKey = `${section ?? ""}|${relative}`;
      showPreviewLoading(`${relative} 미리보기 불러오는 중…`);
      // clearPreview already reset every active row; only the selected one needs marking.
      const entry = [...el("entries").querySelectorAll(`button[data-relative="${CSS.escape(relative)}"]`)].find(item => item.dataset.diff === section);
      entry?.classList.add("active");
      entry?.setAttribute("aria-current", "true");
      const result = await viewerCall(diff ? "git-diff" : "preview", { relative, ...diff, dataView: !diff && !line && !raw, ...data, maxPreviewBytes: maxPreviewBytes() }, sourceId)
        .catch(error => ({ kind: "error", error: String(error?.message ?? error) }));
      if (token !== previewRequest) return;
      finishPreviewLoading();
      if (result.kind === "error") previewKey = null;
      preview = { ...result, data, sourceId, title: relative, section, language: diff ? "diff" : undefined, markdown: !diff && /\.mdx?$/i.test(relative), source: Boolean(line), line };
      await paintPreview();
    });
  }
  async function paintPreview(quiet = false) {
    const token = ++previewRequest;
    const { title, text, binary, truncated, markdown, source } = preview;
    el("previewHeader").hidden = false;
    el("preview").hidden = false;
    el("previewPlaceholder").hidden = true;
    el("previewTitle").replaceChildren(title+" · ", {staged:"스테이징됨",unstaged:"작업 트리",untracked:"추적되지 않음"}[preview.section] || "", truncated ? " · " : "", truncated ? "일부 표시" : "");
    const path = remoteAbsolutePath(title);
    el("previewTitle").title = path;
    el("remoteCopyPathText").textContent = path;
    el("remoteCopyOptions").hidden = false;
    el("copyRemoteContent").disabled = binary || truncated || typeof text !== "string";
    showFileEdit(view === "files" && !!preview.sourceId && !preview.section && preview.kind === "text" && !binary && !truncated && typeof text === "string");
    el("downloadRemoteFile").hidden = false;
    if (!quiet) el("language").textContent = "";
    el("markdownToggle").hidden = !markdown;
    el("markdownToggle").textContent = source ? "Markdown 보기" : "소스 보기";
    const area = el("preview");
    const current = previewSearch.findMatches[previewSearch.findIndex];
    if (!quiet) clearPreviewSearch();
    const scratchArea = quiet ? document.createElement("div") : area;
    if (!quiet) area.replaceChildren();
    const lines = await paintPreviewBody(scratchArea, token, quiet);
    if (token !== previewRequest) return;
    if (lines) {
      previewSearch.codeLines = lines;
      el("viewerFindBar").hidden = false;
      if (!quiet && preview.line) el("viewerFindInput").value = el("searchContent").value.trim();
      findInPreview(quiet ? current?.line : preview.line, {scroll:!quiet, start:quiet ? current?.start : undefined});
    } else clearPreviewSearch();
    if (!quiet) return;
    // Background refresh: build off-screen, then swap in place keeping the scroll position.
    const pre = area.querySelector("pre");
    const saved = { top: area.scrollTop, left: area.scrollLeft, preTop: pre?.scrollTop ?? 0, preLeft: pre?.scrollLeft ?? 0 };
    area.replaceChildren(...scratchArea.childNodes);
    area.scrollTop = saved.top;
    area.scrollLeft = saved.left;
    const next = area.querySelector("pre");
    if (next) { next.scrollTop = saved.preTop; next.scrollLeft = saved.preLeft; }
  }
  async function paintPreviewBody(area, token, quiet) {
    const { title, text, binary, truncated, markdown, source, language, line } = preview;
    const selectedLine = quiet ? 0 : line;
    if (preview.kind === "error") {
      const explanation = document.createElement("p");
      explanation.textContent = `미리보기를 열 수 없습니다: ${preview.error}`;
      area.append(explanation);
      if (language !== "diff") {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "viewer-preview-retry";
        retry.textContent = "미리보기 다시 시도";
        retry.addEventListener("click", () => loadPreview(title));
        area.append(retry);
      }
      return;
    }
    if (preview.kind === "data") {
      const file = preview;
      window.wincmuxDataViewer(area, file, file.data, (data, raw) => {
        if (preview === file && token === previewRequest) loadPreview(title, undefined, undefined, file.sourceId, data, raw);
      });
      return;
    }
    if (preview.kind === "image") { window.wincmuxViewerMedia.image(area, preview.dataUrl, title); return; }
    if (preview.kind === "pdf") { window.wincmuxViewerMedia.pdf(area, preview.dataUrl); return; }
    if (preview.kind === "html" && !binary) {
      if (truncated) window.wincmuxPreviewSize.explain(area, !quiet);
      else window.wincmuxViewerMedia.html(area, text);
      return;
    }
    if (preview.kind === "large") { window.wincmuxPreviewSize.explain(area, !quiet); return; }
    if (binary) {
      area.textContent = "바이너리 파일입니다.";
      return;
    }
    if (markdown && !source) {
      window.wincmuxViewerMarkdown.render(area, text);
      return;
    }
    const pre = document.createElement("pre");
    pre.textContent = text;
    area.append(pre);
    if (language === null) {
      return [{code:pre,row:pre,line:1,text}];
    }
    const painted = await window.wincmuxViewerHighlighter.highlight(text, title, language).catch(() => null);
    if (token !== previewRequest) return;
    if (!painted?.lines && !selectedLine) {
      return [{code:pre,row:pre,line:1,text}];
    }
    const entries = [];
    el("language").textContent = painted?.language || "";
    const fragment = document.createDocumentFragment();
    for (const [index, value] of text.split(/\r?\n/).entries()) {
      const line = document.createElement("code");
      window.wincmuxViewerHighlighter.paint(line, value, painted?.lines?.[index]);
      entries.push({code:line,row:line,line:index + 1,text:value,tokens:painted?.lines?.[index]});
      if (index + 1 === selectedLine) line.classList.add("selected-line");
      fragment.append(line);
    }
    pre.replaceChildren(fragment);
    pre.querySelector(".selected-line")?.scrollIntoView({ block: "center" });
    return entries;
  }
  el("markdownToggle").addEventListener("click", () => {
    if (preview) { preview.source = !preview.source; paintPreview().catch(alert); }
  });

  if(new URLSearchParams(location.search).get("independent")==="1"){
    guarded(async()=>{
      const data=await rpc("window-project");
      connected=true;
      profile=data.profile||{};
      if(localDocker)document.body.dataset.docker="";
      document.body.classList.add("workspace-child");
      el("setup").hidden=true;
      el("workspaceSidebarToggle").hidden=false;
      el("workspace").hidden=false;
      el("connectionOptions").hidden=true;
      el("dockerAttach").hidden=true;
      el("workspaceTitle").textContent=localDocker?"Docker":"SSH";
      if(data.project.container){restoredDocker=true;await refreshContainers();}
      el("container").value=data.project.container||"";
      el("directory").value=data.project.path;
      el("targetForm").addEventListener("submit",event=>{
        event.preventDefault();
        event.stopImmediatePropagation();
      },true);
      await openProject(data.project);
      await window.wincmuxFocus.startDesk();
      status(environmentLocation(activeEnvironment.project));
    });
  } else if (localDocker) {
    connected = true;
    el("connectionOptions").hidden = false;
    document.body.dataset.docker = "";
    document.title = "WinCMux 로컬 Docker";
    el("workspaceTitle").textContent = "로컬 Docker";
    el("workspaceStartTitle").textContent = window.wincmuxI18n.t("Open a container folder");
    el("workspaceStart").replaceChildren();
    el("workspaceStart").insertAdjacentHTML("afterbegin", paneIcon.container);
    el("workspaceStart").append(window.wincmuxI18n.t("컨테이너 선택"));
    el("container").setAttribute("aria-label", "컨테이너");
    el("setup").hidden = true;
    el("saveProfile").hidden = true;
    el("dockerAttach").title = "컨테이너 검색";
    el("dockerAttach").setAttribute("aria-label", "컨테이너 검색");
    el("dockerAttach").hidden = true;
    el("workspace").hidden = false;
    el("dockerPicker").hidden = false;
    el("workspaceSidebarToggle").hidden = false;
    el("container").replaceChildren(option("목록 불러오는 중", ""));
    updateContainerControls();
    status("로컬 Docker 확인 중…");
    guarded(refreshContainers);
  } else {
    rpc("profiles").then(result => {
      showProfiles(result.profiles);
      if (!aliasRequest) showAliases(result.aliases);
      selectMode(Boolean(result.aliases.length));
    }).catch(error => connectionFeedback(String(error), "error"));
    selectMode(true);
  }
})();
