const STORAGE_KEYS = {
  leftWidth: "wincmux.leftWidth",
  rightWidth: "wincmux.rightWidth",
  leftCollapsed: "wincmux.leftCollapsed",
  rightCollapsed: "wincmux.rightCollapsed",
  lastWorkspacePath: "wincmux.lastWorkspacePath",
  shellCommand: "wincmux.shellCommand",
  terminalDefaultShell: "wincmux.terminal.default_shell",
  terminalUnicodeWidth: "wincmux.terminal.unicode_width",
  terminalFontDefault: "wincmux.terminal.font_default",
  useStream: "wincmux.useStream",
  splitRatios: "wincmux.splitRatios",
  paneFontSizes: "wincmux.paneFontSizes",
  paneAutoResize: "wincmux.paneAutoResize",
  quickPresets: "wincmux.quickPresets.v1",
  quickHistory: "wincmux.quickHistory.v1",
  quickPresetSeedVersion: "wincmux.quickPresets.seedVersion",
  rendererPromptFallback: "wincmux.features.rendererPromptFallback",
  selectedWorkspaceId: "wincmux.selectedWorkspaceId",
  workspaceNotes: "wincmux.workspaceNotes",
  workspaceSelectedGroups: "wincmux.workspaceSelectedGroups",
  workspacePaneGroupHints: "wincmux.workspacePaneGroupHints",
  workspaceCreateOpen: "wincmux.workspaceCreateOpen",
  workspaceListMode: "wincmux.workspaceListMode",
  workspaceSidebarOptions: "wincmux.workspaceSidebarOptions",
  workspaceFolderCollapsed: "wincmux.workspaceFolderCollapsed",
  workspaceNotesOpen: "wincmux.workspaceNotesOpen",
  globalFontScale: "wincmux.globalFontScale"
};

function parseStoredMap(storageKey) {
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const QUICK_TOOLS = [
  ...window.wincmuxProviders.filter(provider => provider.launcher),
  { id: "powershell", label: "PowerShell" }
];
const QUICK_ASSISTANTS = QUICK_TOOLS.map(tool => tool.id);
const QUICK_HISTORY_LIMIT = 24;
const QUICK_PRESET_SEED_VERSION = 5;
const QUICK_LEGACY_DEFAULT_IDS = ["codex-basic", "codex-full-auto", "claude-basic", "claude-with-model"];
const QUICK_PRESET_DEFAULTS = [
  {
    assistant: "codex",
    id: "codex-only",
    label: "Codex Only",
    template: "codex "
  },
  {
    assistant: "codex",
    id: "codex-read-only",
    label: "Read-only",
    template: "codex --sandbox read-only --ask-for-approval on-request "
  },
  {
    assistant: "codex",
    id: "codex-auto-edit",
    label: "Auto Edit",
    template: "codex --sandbox workspace-write --ask-for-approval on-request "
  },
  {
    assistant: "codex",
    id: "codex-no-prompt",
    label: "No Prompt",
    template: "codex --sandbox workspace-write --ask-for-approval never "
  },
  {
    assistant: "codex",
    id: "codex-dangerous",
    label: "Dangerous",
    template: "codex --dangerously-bypass-approvals-and-sandbox "
  },
  {
    assistant: "claude",
    id: "claude-only",
    label: "Claude Only",
    template: "claude "
  },
  {
    assistant: "claude",
    id: "claude-read-only",
    label: "Read-only",
    template: "claude --permission-mode plan "
  },
  {
    assistant: "claude",
    id: "claude-auto-edit",
    label: "Auto Edit",
    template: "claude --permission-mode acceptEdits "
  },
  {
    assistant: "claude",
    id: "claude-no-prompt",
    label: "No Prompt",
    template: "claude --permission-mode dontAsk "
  },
  {
    assistant: "claude",
    id: "claude-dangerous",
    label: "Dangerous",
    template: "claude --dangerously-skip-permissions "
  },
  { assistant: "cursor-agent", id: "cursor-agent-only", label: "Cursor", template: "cursor-agent" },
  { assistant: "gemini", id: "gemini-only", label: "Gemini CLI", template: "gemini" },
  { assistant: "powershell", id: "powershell-only", label: "PowerShell", template: "powershell.exe" }
];
const QUICK_DEFAULT_IDS = QUICK_PRESET_DEFAULTS.map((preset) => preset.id);
const QUICK_PARAM_HINTS = {
  codex: {
    "ask-for-approval": ["on-request", "on-failure", "never", "untrusted"],
    sandbox: ["danger-full-access", "workspace-write", "read-only"],
    model: ["gpt-5", "gpt-5-mini", "gpt-5-codex"],
    "permission-mode": ["on-request", "never", "untrusted"]
  },
  claude: {
    model: ["sonnet", "opus", "haiku"],
    "permission-mode": ["default", "acceptEdits", "plan", "dontAsk", "bypassPermissions"],
    permission_mode: ["default", "acceptEdits", "plan", "dontAsk", "bypassPermissions"],
    "allow-dangerously-skip-permissions": ["true"],
    "dangerously-skip-permissions": ["true"]
  }
};

function normalizeQuickAssistant(value) {
  return QUICK_ASSISTANTS.includes(value) ? value : "codex";
}

function quickPresetId(assistant) {
  const seed = Math.random().toString(36).slice(2, 8);
  return `${normalizeQuickAssistant(assistant)}-${Date.now().toString(36)}-${seed}`;
}

function normalizeQuickPreset(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const assistant = normalizeQuickAssistant(raw.assistant);
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  const template = typeof raw.template === "string" ? raw.template.trim() : "";
  if (!label || !template) {
    return null;
  }
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : quickPresetId(assistant);
  if (id === "cursor-agent-only" && template === "cursor-agent" && /^Cursor\s+CLI$/.test(label)) {
    return { assistant, id, label: "Cursor", template };
  }
  return { assistant, id, label, template };
}

function defaultQuickPresets() {
  return QUICK_PRESET_DEFAULTS.map((item) => ({ ...item }));
}

function readQuickPresetSeedVersion() {
  const raw = localStorage.getItem(STORAGE_KEYS.quickPresetSeedVersion);
  const parsed = Number(raw);
  if (Number.isFinite(parsed)) {
    return parsed;
  }
  return localStorage.getItem(STORAGE_KEYS.quickPresets) ? 1 : 0;
}

function writeQuickPresetSeedVersion(version) {
  localStorage.setItem(STORAGE_KEYS.quickPresetSeedVersion, String(version));
}

function loadQuickPresets() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.quickPresets);
    if (!raw) {
      return defaultQuickPresets();
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return defaultQuickPresets();
    }

    const normalized = parsed.map((item) => normalizeQuickPreset(item)).filter(Boolean);
    if (normalized.length === 0) {
      return defaultQuickPresets();
    }
    return normalized;
  } catch {
    return defaultQuickPresets();
  }
}

function loadQuickHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.quickHistory);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item) => item && typeof item === "object")
      .map((item) => ({
        assistant: normalizeQuickAssistant(item.assistant),
        text: String(item.text ?? "").trim(),
        ts: Number.isFinite(Number(item.ts)) ? Number(item.ts) : Date.now()
      }))
      .filter((item) => item.text.length > 0);
  } catch {
    return [];
  }
}



const state = {
  workspaces: [],
  sessions: [],
  runningSessionsCache: [],
  runningSessionIds: new Set(),
  runningSessionsByWorkspace: new Map(),
  sessionsById: new Map(),
  notifications: [],
  agentStates: new Map(),
  panes: [],
  selectedWorkspaceId: localStorage.getItem(STORAGE_KEYS.selectedWorkspaceId) ?? null,
  selectedPaneId: null,
  paneSessions: {},
  sessionPaneLookup: new Map(),
  visibleSessionPaneLookup: new Map(),
  paneGroups: [],
  sessionGroupBindings: {},
  selectedGroupId: null,
  paneGroupHints: {},
  paneViews: new Map(),
  paneCards: new Map(),
  paneMeta: new Map(),
  layoutHash: "",
  leftWidth: Number(localStorage.getItem(STORAGE_KEYS.leftWidth) ?? 260),
  rightWidth: Number(localStorage.getItem(STORAGE_KEYS.rightWidth) ?? 280),
  leftCollapsed: localStorage.getItem(STORAGE_KEYS.leftCollapsed) === "1",
  rightCollapsed: localStorage.getItem(STORAGE_KEYS.rightCollapsed) === "1",
  shellCommand: localStorage.getItem(STORAGE_KEYS.terminalDefaultShell) ?? "powershell.exe",
  terminal: {
    default_shell: localStorage.getItem(STORAGE_KEYS.terminalDefaultShell) ?? "powershell.exe",
    unicode_width: localStorage.getItem(STORAGE_KEYS.terminalUnicodeWidth) ?? "unicode11"
  },
  useStream: localStorage.getItem(STORAGE_KEYS.useStream) !== "0",
  streamSubscriptionId: null,
  streamUnbind: null,
  contextUnbind: null,
  notificationOpenUnbind: null,
  streamRefreshTimer: null,
  refreshUnreadHook: null,
  notificationActionBusy: false,
  statusGate: {
    priority: 0,
    expiresAt: 0
  },
  splitRatios: parseStoredMap(STORAGE_KEYS.splitRatios),
  paneFontSizes: parseStoredMap(STORAGE_KEYS.paneFontSizes),
  paneAutoResize: localStorage.getItem(STORAGE_KEYS.paneAutoResize) !== "0",
  globalFontScale: Number(localStorage.getItem(STORAGE_KEYS.globalFontScale) ?? 100),
  workspaceNotes: parseStoredMap(STORAGE_KEYS.workspaceNotes),
  workspaceSelectedGroups: parseStoredMap(STORAGE_KEYS.workspaceSelectedGroups),
  workspacePaneGroupHints: parseStoredMap(STORAGE_KEYS.workspacePaneGroupHints),
  workspaceCreateOpen: localStorage.getItem(STORAGE_KEYS.workspaceCreateOpen) === "1",
  workspaceListMode: ["simple", "compact", "detail"].includes(localStorage.getItem(STORAGE_KEYS.workspaceListMode))
    ? localStorage.getItem(STORAGE_KEYS.workspaceListMode) : "compact",
  workspaceSidebarOptions: {
    query: "", favorites: false, running: false, unread: false, sort: "manual", pageSize: 15, page: 0,
    ...parseStoredMap(STORAGE_KEYS.workspaceSidebarOptions)
  },
  workspaceFolderCollapsed: parseStoredMap(STORAGE_KEYS.workspaceFolderCollapsed),
  workspaceNotesOpen: localStorage.getItem(STORAGE_KEYS.workspaceNotesOpen) === "1",
  hiddenPanesByWorkspace: {},
  quickPresets: loadQuickPresets(),
  quickHistory: loadQuickHistory(),
  quickCommandOpenPaneId: null,
  features: {
    rendererPromptFallback: localStorage.getItem(STORAGE_KEYS.rendererPromptFallback) === "1"
  },
  promptDetector: {
    sessions: new Map(),
    maxBufferChars: 5000,
    cooldownMs: 30000
  },
  metrics: {
    dropped_frames: 0,
    input_latency_ms: [],
    stream_queue_depth: 0
  },
  // Cache of paneViews per workspace so xterm buffers survive workspace switching
  workspacePaneViewCache: new Map(),
  // Cache of paneSessions per workspace so pane→session mappings survive workspace switching
  workspacePaneSessionCache: new Map(),
  dormantPaneSessions: {},
  paneMove: {
    sourcePaneId: null,
    targetPaneId: null,
    placement: null
  }
};
const notificationTargetCache = new WeakMap();
let notificationStatsCache = null;
if (!localStorage.getItem(STORAGE_KEYS.terminalDefaultShell)) {
  localStorage.setItem(STORAGE_KEYS.terminalDefaultShell, state.terminal.default_shell);
}
if (!localStorage.getItem(STORAGE_KEYS.terminalUnicodeWidth)) {
  localStorage.setItem(STORAGE_KEYS.terminalUnicodeWidth, state.terminal.unicode_width);
}
if (!localStorage.getItem(STORAGE_KEYS.terminalFontDefault)) {
  localStorage.setItem(STORAGE_KEYS.terminalFontDefault, String(PANE_FONT_LIMITS.default));
}
if (!localStorage.getItem(STORAGE_KEYS.quickPresets)) {
  localStorage.setItem(STORAGE_KEYS.quickPresets, JSON.stringify(state.quickPresets));
}
if (!localStorage.getItem(STORAGE_KEYS.quickHistory)) {
  localStorage.setItem(STORAGE_KEYS.quickHistory, JSON.stringify(state.quickHistory));
}
if (!localStorage.getItem(STORAGE_KEYS.quickPresetSeedVersion)) {
  localStorage.setItem(STORAGE_KEYS.quickPresetSeedVersion, String(QUICK_PRESET_SEED_VERSION));
}

const $ = (id) => document.getElementById(id);
const appGrid = $("appGrid");
const workspaceList = $("workspaceList");
const workspaceSearchInput = $("workspaceSearchInput");
const workspaceFavoriteOnly = $("workspaceFavoriteOnly");
const workspaceRunningOnly = $("workspaceRunningOnly");
const workspaceUnreadOnly = $("workspaceUnreadOnly");
const workspaceSortSelect = $("workspaceSortSelect");
const workspacePageSize = $("workspacePageSize");
const workspacePager = $("workspacePager");
const workspacePageStatus = $("workspacePageStatus");
const workspacePagePrevious = $("workspacePagePrevious");
const workspacePageNext = $("workspacePageNext");
const workspaceCurrentJump = $("workspaceCurrentJump");
let workspaceLastRenderedSelection = null;
const notificationList = $("notificationList");
const notifTitle = $("notifTitle");
const statusBar = $("statusBar");
const paneSurface = $("paneSurface");
const groupBar = $("groupBar");
const selectedPaneLabel = $("selectedPaneLabel");
const hiddenPanesBtn = $("hiddenPanesBtn");
const hiddenPanesPopover = $("hiddenPanesPopover");
const toggleWorkspaceCreateBtn = $("toggleWorkspaceCreateBtn");
const workspaceCreateFields = $("workspaceCreateFields");
const workspaceCompactBtn = $("workspaceCompactBtn");
const workspaceDetailBtn = $("workspaceDetailBtn");
const workspaceSimpleBtn = $("workspaceSimpleBtn");
const wsNameInput = $("wsNameInput");
const wsPathInput = $("wsPathInput");
const openInVscodeBtn = $("openInVscodeBtn");
const toggleWorkspacePanelBtn = $("toggleWorkspacePanelBtn");
const toggleNotificationPanelBtn = $("toggleNotificationPanelBtn");
const equalizePanesBtn = $("equalizePanesBtn");
const shortcutHelpBtn = $("shortcutHelpBtn");
const shortcutOverlay = $("shortcutOverlay");
const shortcutCloseBtn = $("shortcutCloseBtn");
const fontScaleSelect = $("fontScaleSelect");
const fontScaleResetBtn = $("fontScaleResetBtn");

function setStatus(message, isError = false, options = {}) {
  const now = Date.now();
  const priority = Number.isFinite(Number(options.priority))
    ? Number(options.priority)
    : (isError ? 90 : 10);
  const holdMs = Number.isFinite(Number(options.holdMs))
    ? Math.max(0, Number(options.holdMs))
    : (isError ? 8000 : 1200);
  const raw = String(message ?? "");
  const routine = !isError && raw.match(/^Session (started|closed): /);
  const entry = {
    shown: routine ? (routine[1] === "started" ? "터미널 시작됨" : "터미널 종료됨") : raw,
    raw,
    isError: Boolean(isError),
    priority,
    holdMs
  };
  const idle = () => ({ priority: 0, expiresAt: 0, entry: null, pending: null, timer: null });
  const paint = (e) => {
    if (statusBar.getAttribute("role") !== "status") statusBar.setAttribute("role", "status");
    statusBar.setAttribute("aria-live", e.isError ? "assertive" : "polite");
    if (statusBar.textContent !== e.shown) statusBar.textContent = e.shown;
    statusBar.title = e.raw.slice(0, 2000);
    statusBar.classList.toggle("error", e.isError);
  };
  const ready = () => paint({ shown: "Ready", raw: "", isError: false });
  // Timers belong to one gate object; a timer whose gate was replaced does nothing.
  const release = (g) => {
    if (state.statusGate !== g) return;
    state.statusGate = idle();
    if (g.pending) hold(g.pending, Date.now());
    else if (g.entry?.isError) ready();
  };
  const hold = (e, at) => {
    clearTimeout(state.statusGate?.timer);
    const g = { ...idle(), priority: e.priority, expiresAt: at + e.holdMs, entry: e };
    state.statusGate = g;
    paint(e);
    if (e.isError || e.holdMs > 0) g.timer = setTimeout(() => release(g), e.holdMs);
  };

  const gate = state.statusGate ?? idle();
  if (options.clear === true) {
    if (raw) return hold(entry, now);
    clearTimeout(gate.timer);
    state.statusGate = idle();
    return ready();
  }
  if (now < gate.expiresAt) {
    // Same message inside its hold: ignore, so it is neither re-announced nor held forever.
    if (gate.entry?.raw === raw && gate.entry.isError === entry.isError) return;
    // Lower priority must not hide the important message; show it once the hold ends.
    if (priority < gate.priority) {
      if (!gate.pending || priority >= gate.pending.priority) gate.pending = entry;
      state.statusGate = gate;
      return;
    }
  }
  hold(entry, now);
}

async function rpc(method, params = {}) {
  return window.wincmux.rpc({ method, params });
}

let lastUnreadBadgeCount = null;

async function updateUnreadBadge(count, includeErrors = true) {
  if (typeof window.wincmux?.setUnreadBadge !== "function") {
    return;
  }
  const normalized = (Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0)
    + (includeErrors ? window.wincmuxErrors.count : 0);
  if (lastUnreadBadgeCount === normalized) {
    return;
  }
  lastUnreadBadgeCount = normalized;
  await window.wincmux.setUnreadBadge(normalized).catch(() => {});
}

function selectedWorkspace() {
  return state.workspaces.find((w) => w.id === state.selectedWorkspaceId) ?? null;
}

function leafPanes(panes = state.panes) {
  return panes.filter((p) => !p.split);
}

function rebuildSessionIndexes() {
  state.runningSessionsCache = state.sessions.filter((s) => s.status === "running");
  state.runningSessionIds = new Set(state.runningSessionsCache.map((s) => s.id));
  state.runningSessionsByWorkspace = new Map();
  for (const session of state.runningSessionsCache) {
    const workspaceId = session.workspace_id ?? "";
    const rows = state.runningSessionsByWorkspace.get(workspaceId) ?? [];
    rows.push(session);
    state.runningSessionsByWorkspace.set(workspaceId, rows);
  }
  state.sessionsById = new Map(state.sessions.map((s) => [s.id, s]));
}

function runningSessions() {
  return state.runningSessionsCache;
}

function defaultPaneGroup() {
  return state.paneGroups.find((group) => group.name === "Default") ?? state.paneGroups[0] ?? null;
}

function aiPaneGroup() {
  return state.paneGroups.find((group) => group.name === "AI") ?? null;
}

function paneGroupById(groupId) {
  return state.paneGroups.find((group) => group.id === groupId) ?? null;
}

function groupIdForSession(sessionId) {
  if (!sessionId) {
    return null;
  }
  return state.sessionGroupBindings[sessionId] ?? defaultPaneGroup()?.id ?? null;
}

function groupForSession(sessionId) {
  return sessionId ? (paneGroupById(groupIdForSession(sessionId)) ?? defaultPaneGroup()) : null;
}

function groupForPane(paneId) {
  const sessionId = paneId ? localTerminalSession(paneId) : null;
  const hintedGroupId = paneId ? state.paneGroupHints[paneId] : null;
  return groupForSession(sessionId) ?? paneGroupById(hintedGroupId) ?? defaultPaneGroup();
}

function groupLabelForSession(sessionId) {
  return groupForSession(sessionId)?.name ?? "Default";
}

function persistWorkspaceGroupState(workspaceId = state.selectedWorkspaceId) {
  if (!workspaceId) {
    return;
  }
  state.workspacePaneGroupHints[workspaceId] = { ...(state.paneGroupHints ?? {}) };
  if (state.selectedGroupId) {
    state.workspaceSelectedGroups[workspaceId] = state.selectedGroupId;
  } else {
    delete state.workspaceSelectedGroups[workspaceId];
  }
  localStorage.setItem(STORAGE_KEYS.workspacePaneGroupHints, JSON.stringify(state.workspacePaneGroupHints));
  localStorage.setItem(STORAGE_KEYS.workspaceSelectedGroups, JSON.stringify(state.workspaceSelectedGroups));
}

function loadWorkspaceGroupState(workspaceId = state.selectedWorkspaceId) {
  if (!workspaceId) {
    state.paneGroupHints = {};
    state.selectedGroupId = null;
    return;
  }
  state.paneGroupHints = { ...(state.workspacePaneGroupHints[workspaceId] ?? {}) };
  state.selectedGroupId = state.workspaceSelectedGroups[workspaceId] ?? null;
}

function setWorkspaceSelectedGroup(groupId) {
  state.selectedGroupId = groupId ?? null;
  persistWorkspaceGroupState();
}

function setPaneGroupHint(paneId, groupId) {
  if (!paneId) {
    return;
  }
  if (groupId) {
    state.paneGroupHints[paneId] = groupId;
  } else {
    delete state.paneGroupHints[paneId];
  }
  persistWorkspaceGroupState();
}

const terminalManager = window.wincmuxTerminalManagement;
const terminalMetadata = terminalManager.metadata("wincmux.terminal-management");

function localTerminalSession(paneId) {
  return state.paneSessions[paneId] ?? state.dormantPaneSessions[paneId]?.session_id ?? null;
}

function markLocalTerminalUse(paneId) {
  terminalMetadata.use(localTerminalSession(paneId) ?? paneId);
}

function updateLocalFavoriteMark(paneId) {
  const title = state.paneMeta.get(paneId)?.idEl;
  const favorite = Boolean(terminalMetadata.get(localTerminalSession(paneId) ?? paneId).favorite);
  if (title && title.dataset.terminalFavorite !== String(favorite)) title.dataset.terminalFavorite = String(favorite);
}

function toggleLocalFavorite(paneId, key = localTerminalSession(paneId) ?? paneId) {
  terminalMetadata.toggle(key);
  updateLocalFavoriteMark(paneId);
}

function localTerminalRows(workspaceId, groupId) {
  if (state.selectedWorkspaceId !== workspaceId) return [];
  const details = (id, sessionId, group, name, hidden) => {
    const session = state.sessionsById.get(sessionId);
    const startedAt = Date.parse(session?.started_at);
    const overlay = state.paneViews.get(id)?.overlayEl;
    return {
      id, name, group: group?.name, groupId: group?.id, hidden, version: sessionId,
      movable: !hidden && (overlay?.hidden !== false || overlay.dataset.mode !== "starting"),
      detail: session?.spawn_cmd?.split(/[\\/]/).at(-1),
      running: session?.status === "running", ended: Boolean(sessionId),
      startedAt, ...terminalMetadata.get(sessionId ?? id)
    };
  };
  const rows = leafPanes().flatMap(({ pane_id: paneId }, index) => {
    const group = groupForPane(paneId);
    return !groupId || group?.id === groupId
      ? [details(paneId, localTerminalSession(paneId), group, `Terminal ${index + 1}`, false)] : [];
  });
  for (const item of state.hiddenPanesByWorkspace[workspaceId] ?? []) {
    const group = paneGroupById(item.group_id) ?? groupForSession(item.session_id);
    if (!groupId || group?.id === groupId) {
      rows.push(details(item.id, item.session_id, group, item.label || "Hidden terminal", true));
    }
  }
  return rows;
}

function openLocalTerminalManager(groupId, initial) {
  const ws = selectedWorkspace();
  if (!ws) return;
  const group = paneGroupById(groupId);
  terminalManager.open({
    name: group ? `${ws.name} · ${group.name}` : ws.name,
    list: () => localTerminalRows(ws.id, groupId),
    toggle: row => toggleLocalFavorite(row.id, row.version ?? row.id),
    groups: () => state.selectedWorkspaceId === ws.id ? state.paneGroups : [],
    async move(rows, target) {
      const group = state.selectedWorkspaceId === ws.id && paneGroupById(target);
      const current = new Map(localTerminalRows(ws.id, null).map(row => [row.id, row]));
      if (!group || rows.some(row => !current.get(row.id)?.movable || current.get(row.id).version !== row.version)) {
        throw new Error("The terminal list changed. Review the selection again.");
      }
      const sessions = [...new Set(rows.map(row => row.version).filter(Boolean))];
      if (sessions.length) await rpc("session.group.set", {workspace_id:ws.id, session_ids:sessions, group_id:group.id});
      if (state.selectedWorkspaceId !== ws.id) return;
      for (const row of rows) {
        if (localTerminalSession(row.id) === row.version) state.paneGroupHints[row.id] = group.id;
      }
      for (const session of sessions) state.sessionGroupBindings[session] = group.id;
      setWorkspaceSelectedGroup(group.id);
      renderGroupBar();
      paneApi.renderPaneSurface(true);
      paneApi.refreshPaneBindings();
    },
    warning: "Closing these terminals ends any work running in them.",
    close: rows => {
      if (rows.some(row => window.wincmuxFocus?.owner(row.id))) throw Error(window.wincmuxFocusLocal.busyMessage);
      return closeManagedLocalTerminals(ws.id, rows);
    },
    report: setStatus
  }, initial);
}

function renderGroupBar() {
  if (!groupBar) {
    return;
  }
  groupBar.innerHTML = "";
  const ws = selectedWorkspace();
  if (!ws || state.paneGroups.length === 0) {
    groupBar.hidden = true;
    return;
  }
  groupBar.hidden = false;
  groupBar.setAttribute("role", "group");
  const tabList = document.createElement("div");
  tabList.className = "group-tablist";
  tabList.setAttribute("role", "tablist");
  tabList.setAttribute("aria-label", "Pane groups");
  tabList.setAttribute("aria-orientation", "horizontal");
  groupBar.appendChild(tabList);
  const markTab = (button, selected) => {
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    button.removeAttribute("aria-pressed");
  };

  const allBtn = document.createElement("button");
  allBtn.className = `group-chip${!state.selectedGroupId ? " active" : ""}`;
  allBtn.type = "button";
  allBtn.setAttribute("aria-pressed", String(!state.selectedGroupId));
  allBtn.textContent = "All";
  markTab(allBtn, !state.selectedGroupId);
  allBtn.addEventListener("click", () => {
    setWorkspaceSelectedGroup(null);
    renderGroupBar();
    if (typeof renderPaneSurface === "function") {
      renderPaneSurface(true);
    }
    setStatus("Pane group: All");
  });
  terminalManager.bindMenu(allBtn, allBtn, () => [
    { icon: "sessions", label: "Manage terminals", run: () => openLocalTerminalManager(null) }
  ]);
  tabList.appendChild(allBtn);

  for (const group of state.paneGroups) {
    const btn = document.createElement("button");
    btn.className = `group-chip${state.selectedGroupId === group.id ? " active" : ""}`;
    btn.setAttribute("aria-pressed", String(state.selectedGroupId === group.id));
    btn.type = "button";
    btn.title = group.name;
    btn.style.setProperty("--group-color", group.color ?? "#6b7c93");
    btn.textContent = group.name;
    markTab(btn, state.selectedGroupId === group.id);
    btn.dataset.activityGroup = group.id;
    const groupSummary = document.createElement("small");
    btn.append(groupSummary);
    window.wincmuxGroupStatus.bind({
      tab:btn,badge:groupSummary,key:ws.id+"/"+group.id,name:()=>group.name,
      rows:()=>localGroupRows(ws.id,group.id),
      probe:()=>loadAgentStates(true).catch(console.error),
      manage:()=>openLocalTerminalManager(group.id),
      jump:row=>selectGroupPane(ws.id,group.id,row).catch(error=>setStatus(String(error),true))
    });
    btn.addEventListener("click", () => {
      setWorkspaceSelectedGroup(group.id);
      renderGroupBar();
      if (typeof renderPaneSurface === "function") {
        renderPaneSurface(true);
      }
      setStatus(`Pane group: ${group.name}`);
    });
    if (group.name !== "Default") {
      btn.addEventListener("dblclick", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        showGroupRenameInput(group, btn);
      });
    }
    terminalManager.bindMenu(btn, btn, () => [
      { icon: "add", label: "New terminal in group", run: () => createTerminalInGroup(group.id).catch(err => setStatus(String(err), true)) },
      group.name !== "Default" && { icon: "edit", label: "Rename group", run: () => showGroupRenameInput(group, btn) },
      { icon: "group", label: "Manage group terminals", run: () => openLocalTerminalManager(group.id) },
      { icon: "closePane", label: "Close group terminals…", danger: true,
        disabled: !localTerminalRows(ws.id, group.id).some(row => !row.favorite),
        run: () => openLocalTerminalManager(group.id, "unstarred") }
    ]);
    tabList.appendChild(btn);
  }

  if (state.selectedGroupId) {
    const terminalBtn = document.createElement("button");
    terminalBtn.className = "group-chip group-terminal-add";
    terminalBtn.type = "button";
    terminalBtn.textContent = "+ Terminal";
    terminalBtn.title = "Create a terminal in this group";
    terminalBtn.addEventListener("click", () => createTerminalInGroup(state.selectedGroupId).catch((err) => setStatus(String(err), true)));
    groupBar.appendChild(terminalBtn);
  }

  const addBtn = document.createElement("button");
  addBtn.className = "group-chip group-add";
  addBtn.type = "button";
  addBtn.textContent = "+";
  addBtn.title = "Create pane group";
  addBtn.addEventListener("click", () => {
    showGroupCreateInput(addBtn);
  });
  groupBar.appendChild(addBtn);
  const manageBtn = document.createElement("button");
  manageBtn.type = "button";
  manageBtn.className = "group-chip terminal-manage-trigger";
  manageBtn.textContent = "Manage terminals";
  manageBtn.setAttribute("aria-haspopup", "dialog");
  manageBtn.addEventListener("click", () => openLocalTerminalManager(state.selectedGroupId));
  groupBar.appendChild(manageBtn);
  bindGroupBarKeys();
}

function bindGroupBarKeys() {
  if (groupBar.dataset.tabKeys) return;
  groupBar.dataset.tabKeys = "1";
  groupBar.addEventListener("keydown", (ev) => {
    const tab = ev.target instanceof Element ? ev.target.closest('[role="tab"]') : null;
    if (!tab || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const tabs = [...groupBar.querySelectorAll('[role="tab"]')];
    const index = tabs.indexOf(tab);
    const next = ev.key === "ArrowRight" ? index + 1 : ev.key === "ArrowLeft" ? index - 1
      : ev.key === "Home" ? 0 : ev.key === "End" ? tabs.length - 1 : null;
    if (next === null || index < 0) return;
    ev.preventDefault();
    tabs[(next + tabs.length) % tabs.length].click();
    groupBar.querySelector('[role="tab"][aria-selected="true"]')?.focus();
  });
}

function showGroupCreateInput(anchorEl, options = {}) {
  const ws = selectedWorkspace();
  if (!ws || !groupBar) {
    return;
  }
  groupBar.querySelector(".group-create-inline")?.remove();

  const form = document.createElement("form");
  form.className = "group-create-inline";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "Group name";
  input.maxLength = 32;
  input.value = options.initialValue ?? "";
  const saveBtn = document.createElement("button");
  saveBtn.type = "submit";
  saveBtn.textContent = "Add";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = "Cancel";
  form.append(input, saveBtn, cancelBtn);

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const name = input.value.trim();
    if (!name) {
      input.focus();
      return;
    }
    try {
      const result = await rpc("group.create", { workspace_id: ws.id, name });
      if (result?.group) {
        state.paneGroups = [...state.paneGroups.filter((group) => group.id !== result.group.id), result.group]
          .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
        setWorkspaceSelectedGroup(result.group.id);
        renderGroupBar();
        if (typeof options.onCreated === "function") {
          await options.onCreated(result.group);
        } else {
          renderPaneSurface(true);
        }
        setStatus(`Pane group created: ${name}`);
      }
      form.remove();
    } catch (err) {
      setStatus(String(err?.message ?? err), true);
    }
  });
  cancelBtn.addEventListener("click", () => {
    form.remove();
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      form.remove();
    }
    ev.stopPropagation();
  });

  anchorEl?.insertAdjacentElement?.("afterend", form);
  input.focus();
  input.select();
}

function showGroupRenameInput(group, anchorEl) {
  const ws = selectedWorkspace();
  if (!ws || !group || group.name === "Default") {
    return;
  }
  groupBar.querySelector(".group-create-inline")?.remove();

  const form = document.createElement("form");
  form.className = "group-create-inline group-rename-inline";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "Group name";
  input.maxLength = 32;
  input.value = group.name;
  const saveBtn = document.createElement("button");
  saveBtn.type = "submit";
  saveBtn.textContent = "Rename";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = "Cancel";
  form.append(input, saveBtn, cancelBtn);

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const name = input.value.trim();
    if (!name || name === group.name) {
      form.remove();
      return;
    }
    try {
      await rpc("group.rename", { group_id: group.id, name });
      state.paneGroups = state.paneGroups.map((item) =>
        item.id === group.id ? { ...item, name } : item
      );
      renderGroupBar();
      paneApi.refreshPaneBindings();
      setStatus(`Pane group renamed: ${name}`);
      form.remove();
    } catch (err) {
      setStatus(String(err?.message ?? err), true);
    }
  });
  cancelBtn.addEventListener("click", () => {
    form.remove();
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      form.remove();
    }
    ev.stopPropagation();
  });

  anchorEl?.insertAdjacentElement?.("afterend", form);
  input.focus();
  input.select();
}

function terminalSelectionText(term) {
  const selected = term?.getSelection() ?? "";
  if (!/^https?:\/\//i.test(selected)) return selected;

  const parts = selected.trimEnd().split(/\r?\n/);
  if (!parts.every((part, index) => /^[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+$/.test(part)
    && (index === 0 || !/^https?:\/\//i.test(part)))) return selected;

  const url = parts.join("");
  if (!URL.canParse(url)) return selected;
  if (parts.length === 1) return url;

  // Some CLI screens paint long URLs as separate rows. Only join breaks
  // where the preceding terminal row reaches the right edge.
  const range = term.getSelectionPosition();
  if (!range) return selected;
  const buffer = term.buffer.active;
  let breaks = 0;
  for (let row = range.start.y + 1; row <= range.end.y; row += 1) {
    const line = buffer.getLine(row);
    if (line?.isWrapped) continue;
    const end = row === range.end.y ? range.end.x : undefined;
    if (!line?.translateToString(true, 0, end)) break;
    if (!buffer.getLine(row - 1)?.translateToString(true, Math.max(0, term.cols - 2))) return selected;
    breaks += 1;
  }
  return breaks === parts.length - 1 ? url : selected;
}

function writeTerminalClipboard(text) {
  if (text) {
    void window.wincmux.clipboardWrite(text).catch((err) => {
      setStatus(`Clipboard write failed: ${err?.message ?? err}`, true);
    });
  }
}

function normalizeTerminalOutput(output) {
  if (!output) {
    return "";
  }

  if (!output.includes("\u001b")) {
    if (!output.includes("<-[") && !output.includes("\u2190[")) {
      return output;
    }
    return output.replace(/(?:\u2190|<-)\[/g, "\u001b[");
  }
  return output;
}

function stripAnsi(value) {
  if (!value) {
    return "";
  }

  return value
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-_]/g, "")
    .replace(/\r/g, "");
}

function normalizePromptText(value) {
  return stripAnsi(normalizeTerminalOutput(value))
    .replace(/\u0000/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

const PROMPT_FAST_PATH_RX = /\b(?:claude|codex|gpt-\S+|sonnet|opus|waiting|awaiting|input|response|confirmation|approval|need|proceed|continue|should\s+i|would\s+you|do\s+you\s+want|run\s+shell\s+command|enter\s+to\s+confirm|esc\s+to\s+cancel|press\s+enter|hit\s+enter|yes\s*\/\s*no|select|choose|number|choice)\b|(?:진행|계속|선택|번호|입력|응답|기다리고|실행|수정|변경|허용|승인|도와드릴까요)/i;

function mightContainPromptSignal(rawChunk, existingBuffer = "") {
  if (!rawChunk && !existingBuffer) {
    return false;
  }
  const probe = `${String(existingBuffer ?? "").slice(-240)} ${String(rawChunk ?? "").slice(0, 1200)}`;
  return PROMPT_FAST_PATH_RX.test(probe);
}

function shouldSuppressPromptMarker(key, snippet, recent) {
  if (key !== "press enter") {
    return false;
  }
  const haystack = `${snippet}\n${recent}`;
  return /\b(?:updating\s+codex|please\s+restart\s+codex|update\s+ran\s+successfully|npm\s+(?:install|warn|notice|cleanup)|changed\s+\d+\s+packages?|failed\s+to\s+remove\s+some\s+directories)\b|@openai\/codex/i.test(haystack);
}

function promptSessionState(sessionId) {
  if (!sessionId) {
    return null;
  }

  let entry = state.promptDetector.sessions.get(sessionId);
  if (!entry) {
    entry = {
      buffer: "",
      last_notified_at: 0,
      last_signature: "",
      notifying: false
    };
    state.promptDetector.sessions.set(sessionId, entry);
  }
  return entry;
}

function promptSessionStateForOutput(sessionId, outputChunk) {
  if (!sessionId) {
    return null;
  }
  const existing = state.promptDetector.sessions.get(sessionId);
  if (existing) {
    return existing;
  }
  if (!mightContainPromptSignal(outputChunk, "")) {
    return null;
  }
  return promptSessionState(sessionId);
}

function clearPromptDetectorSession(sessionId) {
  if (!sessionId) {
    return;
  }
  state.promptDetector.sessions.delete(sessionId);
}

function clearPromptDetectorAll() {
  state.promptDetector.sessions.clear();
}

function cleanupPromptDetectorSessions(validSessionIds = []) {
  const keep = new Set(validSessionIds.filter(Boolean));
  for (const sessionId of state.promptDetector.sessions.keys()) {
    if (!keep.has(sessionId)) {
      state.promptDetector.sessions.delete(sessionId);
    }
  }
}

function resolveWorkspaceIdForSession(sessionId, workspaceIdHint) {
  if (workspaceIdHint) {
    return workspaceIdHint;
  }
  if (sessionId) {
    const row = state.sessionsById.get(sessionId);
    if (row?.workspace_id) {
      return row.workspace_id;
    }
  }
  return selectedWorkspace()?.id ?? null;
}

function parseNotificationSource(source) {
  const parsed = {
    kind: "unknown",
    workspaceId: null,
    paneId: null,
    sessionId: null
  };

  if (typeof source !== "string" || !source.trim()) {
    return parsed;
  }

  const parts = source.split("|");
  parsed.kind = parts[0] || "unknown";

  for (let i = 1; i < parts.length; i += 1) {
    const segment = parts[i];
    if (!segment.includes("=")) {
      continue;
    }
    const [rawKey, rawValue] = segment.split("=", 2);
    const key = rawKey.trim();
    const value = rawValue?.trim();
    if (!value) {
      continue;
    }

    if (key === "ws") {
      parsed.workspaceId = value;
      continue;
    }
    if (key === "pane") {
      parsed.paneId = value;
      continue;
    }
    if (key === "session") {
      parsed.sessionId = value;
    }
  }

  return parsed;
}

function normalizeNotificationTarget(row) {
  if (!row || typeof row !== "object") {
    return {
      kind: "unknown",
      workspaceId: null,
      paneId: null,
      sessionId: null
    };
  }

  const cached = notificationTargetCache.get(row);
  if (cached) {
    return cached;
  }

  let target;
  if (row.kind || row.session_id || row.pane_id) {
    target = {
      kind: row.kind ?? "unknown",
      workspaceId: row.workspace_id ?? null,
      paneId: row.pane_id ?? null,
      sessionId: row.session_id ?? null
    };
  } else {
    target = parseNotificationSource(row.source);
  }
  notificationTargetCache.set(row, target);
  return target;
}

function isRendererPromptFallbackEnabled() {
  return Boolean(state.features?.rendererPromptFallback);
}

function workspaceNameById(workspaceId) {
  if (!workspaceId) {
    return "workspace -";
  }
  const ws = state.workspaces.find((row) => row.id === workspaceId);
  if (ws?.name) {
    return ws.name;
  }
  return `workspace ${workspaceId.slice(0, 8)}`;
}

function extractPromptMarker(bufferText) {
  const recent = bufferText.slice(-1200);
  const checks = [
    { key: "proceed?", rx: /\bdo\s+you\s+want\s+to\s+(?:proceed|continue)\s*\?/i },
    { key: "should i?", rx: /\b(?:should\s+i|would\s+you\s+like\s+me\s+to|do\s+you\s+want\s+me\s+to)\b[^?\n]{0,120}\?/i },
    { key: "waiting for input", rx: /\b(?:waiting|awaiting)\s+(?:for\s+)?(?:your\s+)?(?:input|response|confirmation|approval)\b/i },
    { key: "need input", rx: /\bneed\s+(?:your\s+)?(?:input|response|confirmation|approval)\b/i },
    { key: "run shell command", rx: /\brun\s+shell\s+command\b/i },
    { key: "yes/no choice", rx: /(?:^|\n)\s*(?:[>]\s*)?[12][.)]\s*(?:yes|no)\b/im },
    { key: "enter to confirm", rx: /\benter\s+to\s+confirm\b/i },
    { key: "esc to cancel", rx: /\besc\s+to\s+cancel\b/i },
    { key: "y/n", rx: /\b(?:\[?\s*y\s*\/\s*n\s*\]?|yes\s*\/\s*no)\b/i },
    { key: "press enter", rx: /\b(?:press|hit)\s+enter\b/i },
    { key: "select option", rx: /\b(?:select|choose)\b[^.\n]{0,80}\b(?:option|item|number|choice)\b/i },
    { key: "select number", rx: /\b(?:enter|input|type)\b[^.\n]{0,48}\b(?:number|choice|option)\b/i },
    { key: "ko proceed?", rx: /(?:진행|계속).{0,8}(?:하시겠|할까)\S*/i },
    { key: "ko select", rx: /(?:선택|번호).{0,8}(?:입력|해\s*주세요|하세요)/i },
    { key: "ko waiting input", rx: /(?:입력을?\s*기다리고|응답을?\s*기다리고)/i },
    { key: "ko confirm", rx: /(?:실행|수정|변경|진행|계속|허용|승인).{0,16}(?:할까요|하시겠습니까|해도\s*될까요|할지)/i }
  ];

  for (const check of checks) {
    const match = recent.match(check.rx);
    if (match) {
      const line = recent
        .split("\n")
        .reverse()
        .find((row) => check.rx.test(row));
      const snippet = (line ?? match[0] ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 180);
      if (shouldSuppressPromptMarker(check.key, snippet, recent)) {
        continue;
      }
      return {
        key: check.key,
        snippet: snippet || check.key
      };
    }
  }
  return null;
}

function hasAssistantPromptContext(bufferText) {
  if (!bufferText) {
    return false;
  }
  return /\b(?:claude|codex|gemini|cursor-agent)\b/i.test(bufferText)
    || /\b(?:gpt-\S+|sonnet|opus)\b/i.test(bufferText)
    || /(?:Claude\s+Code|Codex\s+CLI)/i.test(bufferText)
    || /\b(?:bash|shell)\s+command\b/i.test(bufferText)
    || /\bdo\s+you\s+want\s+to\s+(?:proceed|continue)\s*\?/i.test(bufferText)
    || /\b(?:enter\s+to\s+confirm|esc\s+to\s+cancel)\b/i.test(bufferText)
    || /(?:대기\s*중입니다|도와드릴까요|입력을?\s*기다리고|응답을?\s*기다리고)/i.test(bufferText);
}

function detectPromptSignal(sessionState, outputChunk) {
  if (!mightContainPromptSignal(outputChunk, sessionState.buffer)) {
    return null;
  }

  const text = normalizePromptText(outputChunk);
  if (!text) {
    return null;
  }

  sessionState.buffer = `${sessionState.buffer} ${text}`.slice(-state.promptDetector.maxBufferChars);

  if (!hasAssistantPromptContext(sessionState.buffer)) {
    return null;
  }

  const marker = extractPromptMarker(sessionState.buffer);
  if (!marker) {
    return null;
  }

  const signature = marker.snippet.toLowerCase();
  return {
    marker,
    signature
  };
}

async function refreshUnreadAfterPromptPush() {
  if (typeof state.refreshUnreadHook === "function") {
    await state.refreshUnreadHook();
    return;
  }

  const res = await rpc("notify.unread", {});
  state.notifications = res.items ?? [];
  renderNotifications();
  await updateUnreadBadge(state.notifications.length);
}

function preparePromptNotificationFromOutput(sessionId, outputChunk, workspaceIdHint = null) {
  if (!isRendererPromptFallbackEnabled()) {
    return null;
  }

  const sessionState = promptSessionStateForOutput(sessionId, outputChunk);
  if (!sessionState || sessionState.notifying) {
    return null;
  }

  const detected = detectPromptSignal(sessionState, outputChunk);
  if (!detected) {
    return null;
  }

  const now = Date.now();
  if (now - sessionState.last_notified_at < state.promptDetector.cooldownMs) {
    return null;
  }

  const workspaceId = resolveWorkspaceIdForSession(sessionId, workspaceIdHint);
  if (!workspaceId) {
    return null;
  }

  sessionState.last_notified_at = now;
  sessionState.last_signature = detected.signature;
  sessionState.notifying = true;
  return { sessionId, sessionState, detected, workspaceId };
}

async function pushPreparedPromptNotification(prepared) {
  const { sessionId, sessionState, detected, workspaceId } = prepared;

  const shortSession = sessionId ? sessionId.slice(0, 8) : "unknown";
  const title = "Assistant input requested";
  const body = `session ${shortSession}: ${detected.marker.snippet}`;
  const paneId = typeof paneForSession === "function" ? paneForSession(sessionId) : null;
  const source = "renderer-pattern-fallback";

  try {
    await rpc("notify.push", {
      workspace_id: workspaceId,
      session_id: sessionId ?? null,
      pane_id: paneId ?? null,
      kind: "assistant_prompt",
      source_kind: "pattern",
      title,
      body,
      level: "info",
      source,
      dedup_key: `${sessionId ?? "none"}|assistant_prompt|${detected.signature}`
    });
    await refreshUnreadAfterPromptPush();
    return true;
  } catch (err) {
    setStatus(`Prompt notification error: ${err?.message ?? err}`, true);
    return false;
  } finally {
    sessionState.notifying = false;
  }
}

function queuePromptNotificationFromOutput(sessionId, outputChunk, workspaceIdHint = null) {
  const prepared = preparePromptNotificationFromOutput(sessionId, outputChunk, workspaceIdHint);
  if (!prepared) {
    return false;
  }
  void pushPreparedPromptNotification(prepared);
  return true;
}

async function maybeNotifyPromptFromOutput(sessionId, outputChunk, workspaceIdHint = null) {
  const prepared = preparePromptNotificationFromOutput(sessionId, outputChunk, workspaceIdHint);
  if (!prepared) {
    return false;
  }
  return pushPreparedPromptNotification(prepared);
}

function applyPanelWidths() {
  const left = Math.max(220, Math.min(520, state.leftWidth));
  const right = window.wincmuxNotificationPanel.width(state.rightWidth);
  appGrid.style.setProperty("--left-panel-width", `${left}px`);
  appGrid.style.setProperty("--right-panel-width", `${right}px`);
}

const compactPanelLayout = window.wincmuxNotificationPanel.compact;
let compactPanel = null;
compactPanelLayout.addEventListener("change", () => {
  compactPanel = null;
  applyPanelVisibility();
});
function toggleCompactPanel(side) {
  if (!compactPanelLayout.matches) return false;
  compactPanel = compactPanel === side ? null : side;
  applyPanelVisibility();
  return true;
}
function panelCollapsed(side) {
  if (compactPanelLayout.matches) return compactPanel !== side;
  return side === "left" ? state.leftCollapsed : state.rightCollapsed;
}
function setToolbarBtnLabel(btn, text) {
  if (!btn) return;
  if (btn.id === "toggleWorkspacePanelBtn") {
    text = "Workspaces";
    btn.setAttribute("aria-pressed", String(!panelCollapsed("left")));
    btn.title = "Toggle workspace panel (Ctrl+B)";
    btn.setAttribute("aria-label", btn.title);
  } else if (btn.id === "toggleNotificationPanelBtn") {
    const count = state.notifications.length + window.wincmuxErrors.count;
    text = count ? `Notifications ${count}` : "Notifications";
    btn.setAttribute("aria-expanded", String(!panelCollapsed("right")));
    btn.setAttribute("aria-pressed", String(!panelCollapsed("right")));
    btn.title = btn.dataset.noticeSummary
      ? window.wincmuxI18n.t("Notifications")+" (Ctrl+Shift+N)\n"+btn.dataset.noticeSummary
      : "Toggle notifications panel (Ctrl+Shift+N)";
    btn.setAttribute("aria-label", btn.title);
    const badge = btn.querySelector(".toolbar-count");
    if (badge) { badge.textContent = count > 99 ? "99+" : String(count); badge.hidden = count === 0; }
  }
  const span = btn.querySelector(".toolbar-btn-label") ?? btn;
  span.textContent = text;
}

const overlayToolbar = appGrid.querySelector(".panel-center > .toolbar");
if (overlayToolbar) {
  const positionOverlays = () => {
    if (innerWidth > 900) return;
    const bottom = appGrid.getBoundingClientRect().bottom;
    appGrid.style.setProperty("--panel-overlay-top", (overlayToolbar.getBoundingClientRect().bottom + 4) + "px");
    appGrid.style.setProperty("--panel-overlay-bottom", Math.max(0, innerHeight - bottom) + "px");
  };
  const observer = new ResizeObserver(positionOverlays);
  observer.observe(overlayToolbar);
  observer.observe(appGrid);
  window.addEventListener("resize", positionOverlays);
  positionOverlays();
}

function applyPanelVisibility() {
  appGrid.classList.toggle("left-collapsed", panelCollapsed("left"));
  appGrid.classList.toggle("right-collapsed", panelCollapsed("right"));

  setToolbarBtnLabel(toggleWorkspacePanelBtn, state.leftCollapsed ? "Show Workspaces" : "Hide Workspaces");
  if (toggleNotificationPanelBtn) {
    const unread = state.notifications.length;
    setToolbarBtnLabel(toggleNotificationPanelBtn, state.rightCollapsed
      ? `Show Notifications (${unread})`
      : "Hide Notifications");
  }
}

function rememberWorkspacePath(pathText) {
  localStorage.setItem(STORAGE_KEYS.lastWorkspacePath, pathText);
}

function rememberShellCommand(cmd) {
  state.shellCommand = cmd;
  localStorage.setItem(STORAGE_KEYS.shellCommand, cmd);
  localStorage.setItem(STORAGE_KEYS.terminalDefaultShell, cmd);
  state.terminal.default_shell = cmd;
}

function paneFontStorageKey(workspaceId, paneId) {
  return `${workspaceId}:${paneId}`;
}

function currentPaneFontSize(workspaceId, paneId) {
  if (!workspaceId || !paneId) {
    return clampPaneFontSize(PANE_FONT_LIMITS.default);
  }
  return clampPaneFontSize(state.paneFontSizes[paneFontStorageKey(workspaceId, paneId)]);
}

function persistPaneFontSizes() {
  localStorage.setItem(STORAGE_KEYS.paneFontSizes, JSON.stringify(state.paneFontSizes));
}

function setPaneFontSize(workspaceId, paneId, value) {
  if (!workspaceId || !paneId) {
    return clampPaneFontSize(value);
  }
  const size = clampPaneFontSize(value);
  state.paneFontSizes[paneFontStorageKey(workspaceId, paneId)] = size;
  persistPaneFontSizes();
  return size;
}

function adjustPaneFontSize(workspaceId, paneId, delta) {
  return setPaneFontSize(workspaceId, paneId, currentPaneFontSize(workspaceId, paneId) + delta);
}

function removePaneFontSize(workspaceId, paneId) {
  if (!workspaceId || !paneId) {
    return;
  }
  delete state.paneFontSizes[paneFontStorageKey(workspaceId, paneId)];
  persistPaneFontSizes();
}

function removeWorkspacePaneFonts(workspaceId) {
  if (!workspaceId) {
    return;
  }
  const prefix = `${workspaceId}:`;
  let changed = false;
  for (const key of Object.keys(state.paneFontSizes)) {
    if (!key.startsWith(prefix)) {
      continue;
    }
    changed = true;
    delete state.paneFontSizes[key];
  }
  if (changed) {
    persistPaneFontSizes();
  }
}

function logPerf(event, payload = {}) {
  const line = {
    ts: new Date().toISOString(),
    event,
    ...payload
  };
  enqueuePerfLog(line);
}

const PERF_LOG_FLUSH_DELAY_MS = 250;
const PERF_LOG_BATCH_SIZE = 64;
const PERF_LOG_QUEUE_LIMIT = 512;
let perfLogTimer = null;
const perfLogQueue = [];

function enqueuePerfLog(line) {
  if (typeof window.wincmux?.perfLog !== "function") {
    return;
  }
  perfLogQueue.push(line);
  if (perfLogQueue.length > PERF_LOG_QUEUE_LIMIT) {
    perfLogQueue.splice(0, perfLogQueue.length - PERF_LOG_QUEUE_LIMIT);
  }
  if (perfLogQueue.length >= PERF_LOG_BATCH_SIZE) {
    flushPerfLogQueue();
    return;
  }
  if (!perfLogTimer) {
    perfLogTimer = window.setTimeout(flushPerfLogQueue, PERF_LOG_FLUSH_DELAY_MS);
  }
}

function flushPerfLogQueue() {
  if (perfLogTimer) {
    clearTimeout(perfLogTimer);
    perfLogTimer = null;
  }
  if (perfLogQueue.length === 0 || typeof window.wincmux?.perfLog !== "function") {
    return;
  }
  const batch = perfLogQueue.splice(0, perfLogQueue.length);
  window.wincmux.perfLog(batch).catch(() => {});
}

window.addEventListener("beforeunload", flushPerfLogQueue);

function initResizeHandles(onResize) {
  const leftHandle = $("leftResizeHandle");
  window.wincmuxNotificationPanel.resize(state.rightWidth, size => {
    state.rightWidth = size;
    applyPanelWidths();
    onResize();
  });
  leftHandle.addEventListener("mousedown", event => {
    event.preventDefault();
    const offset = state.leftWidth - event.clientX;
    let frame;
    function move(e) {
      state.leftWidth = offset + e.clientX;
      if (!frame) frame = requestAnimationFrame(() => {
        frame = null;
        applyPanelWidths();
        onResize();
      });
    }
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", () => {
      localStorage.setItem(STORAGE_KEYS.leftWidth, String(state.leftWidth));
      window.removeEventListener("mousemove", move);
    }, { once: true });
  });
}

function notificationStats() {
  const rows = state.notifications;
  if (notificationStatsCache?.rows === rows && notificationStatsCache.length === rows.length) {
    return notificationStatsCache.stats;
  }
  const byWorkspace = new Map();
  const paneByWorkspace = new Map();
  const sessionByWorkspace = new Map();
  const grouped = new Map();
  for (const row of state.notifications) {
    const target = normalizeNotificationTarget(row);
    const workspaceId = target.workspaceId ?? row.workspace_id ?? "unknown";
    if (!workspaceId) {
      continue;
    }
    byWorkspace.set(workspaceId, (byWorkspace.get(workspaceId) ?? 0) + 1);
    if (!grouped.has(workspaceId)) {
      grouped.set(workspaceId, []);
    }
    grouped.get(workspaceId).push({ row, target });
    if (target.paneId) {
      let paneCounts = paneByWorkspace.get(workspaceId);
      if (!paneCounts) {
        paneCounts = new Map();
        paneByWorkspace.set(workspaceId, paneCounts);
      }
      paneCounts.set(target.paneId, (paneCounts.get(target.paneId) ?? 0) + 1);
      continue;
    }
    if (target.sessionId) {
      let sessionCounts = sessionByWorkspace.get(workspaceId);
      if (!sessionCounts) {
        sessionCounts = new Map();
        sessionByWorkspace.set(workspaceId, sessionCounts);
      }
      sessionCounts.set(target.sessionId, (sessionCounts.get(target.sessionId) ?? 0) + 1);
    }
  }
  const stats = { byWorkspace, paneByWorkspace, sessionByWorkspace, grouped };
  notificationStatsCache = { rows, length: rows.length, stats };
  return stats;
}

function unreadCountsByWorkspace() {
  return notificationStats().byWorkspace;
}

function notificationCountsForWorkspacePanes(workspaceId) {
  const stats = notificationStats();
  return {
    pane: stats.paneByWorkspace.get(workspaceId) ?? new Map(),
    session: stats.sessionByWorkspace.get(workspaceId) ?? new Map()
  };
}

function groupedNotificationsByWorkspace() {
  return notificationStats().grouped;
}

function renderWorkspaceSidebarControls() {
  const createOpen = Boolean(state.workspaceCreateOpen);
  if (workspaceCreateFields) {
    workspaceCreateFields.hidden = !createOpen;
  }
  if (toggleWorkspaceCreateBtn) {
    toggleWorkspaceCreateBtn.setAttribute("aria-expanded", createOpen ? "true" : "false");
    toggleWorkspaceCreateBtn.classList.toggle("open", createOpen);
  }
  if (workspaceSimpleBtn && workspaceCompactBtn && workspaceDetailBtn) {
    for (const [button, mode] of [
      [workspaceSimpleBtn, "simple"], [workspaceCompactBtn, "compact"], [workspaceDetailBtn, "detail"]
    ]) {
      const active = state.workspaceListMode === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }
  if (workspaceList) {
    workspaceList.classList.toggle("workspace-list-compact", state.workspaceListMode === "compact");
    workspaceList.classList.toggle("workspace-list-simple", state.workspaceListMode === "simple");
  }
  const options = state.workspaceSidebarOptions;
  if (workspaceSearchInput && workspaceSearchInput.value !== options.query) workspaceSearchInput.value = options.query;
  if (workspaceFavoriteOnly) workspaceFavoriteOnly.checked = options.favorites;
  if (workspaceRunningOnly) workspaceRunningOnly.checked = options.running;
  if (workspaceUnreadOnly) workspaceUnreadOnly.checked = options.unread;
  if (workspaceSortSelect) workspaceSortSelect.value = options.sort;
  if (workspacePageSize) workspacePageSize.value = String(options.pageSize);
  $("workspaceFilterMenu")?.classList.toggle("has-filter", options.favorites || options.running || options.unread || options.sort !== "manual");
}

function updateWorkspaceSidebarOptions(changes) {
  Object.assign(state.workspaceSidebarOptions, changes, { page: 0 });
  const { page, ...saved } = state.workspaceSidebarOptions;
  localStorage.setItem(STORAGE_KEYS.workspaceSidebarOptions, JSON.stringify(saved));
  renderWorkspaces();
}

function setWorkspaceCreateOpen(open) {
  state.workspaceCreateOpen = Boolean(open);
  localStorage.setItem(STORAGE_KEYS.workspaceCreateOpen, state.workspaceCreateOpen ? "1" : "0");
  renderWorkspaceSidebarControls();
  if (state.workspaceCreateOpen) {
    wsNameInput?.focus();
  }
}

function toggleWorkspaceCreate() {
  setWorkspaceCreateOpen(!state.workspaceCreateOpen);
}

function setWorkspaceListMode(mode) {
  state.workspaceListMode = ["simple", "compact", "detail"].includes(mode) ? mode : "compact";
  localStorage.setItem(STORAGE_KEYS.workspaceListMode, state.workspaceListMode);
  renderWorkspaceSidebarControls();
  renderWorkspaces();
}

const AGENT_LABELS = {
  blocked: "입력 필요", working: "작업 중", done: "완료 · 미확인",
  idle: "확인 완료", unknown: "상태 미확인", error: "오류"
};

function applyAgentState(row) {
  if (!row?.session_id) return;
  const old = state.agentStates.get(row.session_id);
  if (old && row.revision < old.revision) return;
  // Detector events omit process presence. Only a process probe can clear it.
  if (old && "agent_process_attached" in old && !("agent_process_attached" in row)) {
    row = { ...row, agent_process_attached: old.agent_process_attached, agent_process_provider: old.agent_process_provider };
  }
  if (old?.wasAttached || row.agent_process_attached) row={...row,wasAttached:true};
  state.agentStates.set(row.session_id, row);
  window.wincmuxFocus?.activity(row.session_id,row.state);
}

function localGroupRows(workspaceId,groupId) {
  return localTerminalRows(workspaceId,groupId).map(row=>{
    const session=state.sessionsById.get(row.version);
    const activity=state.agentStates.get(row.version);
    const shellReady=activity?.agent_process_attached===false && !activity.hook?.active &&
      (activity.hook?.last_event==="SessionEnd" || activity.wasAttached);
    const fallback=activity?.agent_process_attached===false ? null : window.wincmuxProviders.find(
      p=>row.detail?.toLowerCase().replace(/\.(cmd|exe|bat)$/,"")===p.id)?.id;
    return {...row, activity, shellReady, fallback, exit:session?.exit_code,
      ended:!!row.version && !row.running && (!!session || !!state.dormantPaneSessions[row.id]),
      selected:!row.hidden && row.id===state.selectedPaneId && (!state.selectedGroupId || state.selectedGroupId===groupId)};
  });
}

async function selectGroupPane(workspaceId,groupId,row) {
  if (state.selectedWorkspaceId!==workspaceId || !paneGroupById(groupId)) return;
  setWorkspaceSelectedGroup(groupId);
  if (row.hidden) return onRestoreHiddenPane(row.id,"horizontal");
  renderGroupBar();
  paneApi.renderPaneSurface(true);
  await paneApi.selectPane(row.id,{persist:true,focusTerm:true});
}

function renderAgentPaneStates() {
  window.wincmuxPaneOverview?.refresh();
  window.wincmuxGroupStatus.refresh();
  window.refreshLocalActivity?.();
  for (const [paneId, meta] of state.paneMeta) {
    const row = state.agentStates.get(state.paneSessions[paneId]);
    state.paneViews.get(paneId)?.scrollJump?.refresh();
    let badge = meta.statusEl.parentElement.querySelector(".agent-status");
    const isAction = row?.state === "done";
    if (!badge || badge.tagName !== (isAction ? "BUTTON" : "SPAN")) {
      const replacement = document.createElement(isAction ? "button" : "span");
      if (isAction) {
        replacement.type = "button";
        replacement.addEventListener("click", (event) => {
          event.stopPropagation();
          void acknowledgePaneAgent(paneId).catch((err) => setStatus(String(err), true));
        });
      }
      if (badge) badge.replaceWith(replacement);
      else meta.statusEl.parentElement.appendChild(replacement);
      badge = replacement;
    }
    badge.className = `agent-status agent-${row?.state ?? "unknown"}`;
    badge.hidden = !row || row.source === "none";
    badge.textContent = row?.state === "idle" && row.reason !== "Result acknowledged"
      ? "○ 대기" : (AGENT_LABELS[row?.state] ?? AGENT_LABELS.unknown);
    const hook = row?.hook;
    const hookHealth = hook?.received
      ? ` · 훅 실제 수신 ${hook.count}회 (${hook.provider}, 최근 ${hook.last_event}${hook.active ? '' : ', 세션 종료'})`
      : ' · 훅 수신 전: 화면/OSC 추정';
    badge.title = `${row?.source ?? "none"}: ${row?.reason ?? ""}${hookHealth}${row?.state === "done" ? " · 클릭하여 확인" : ""}`;
    if (isAction) badge.disabled = false;
    badge.setAttribute("aria-label", isAction ? `${badge.textContent} · 결과 확인` : badge.textContent);
  }
  if (typeof syncLocalShellComposers === "function") syncLocalShellComposers();
}

function agentWorkspaceSummary(workspaceId) {
  return window.wincmuxActivity.summary([...state.agentStates.values()].filter(row => row.workspace_id === workspaceId));
}

window.wincmuxAppearance.localSelection(selectedWorkspace);

function renderWorkspaceRow(ws, index, unreadByWorkspace, mode) {
    const unread = unreadByWorkspace.get(ws.id) ?? 0;
    const isActive = ws.id === state.selectedWorkspaceId;
    const li = document.createElement("li");
    li.className = isActive ? "active" : "";
    li.classList.toggle("ws-compact", mode === "compact");
    li.classList.toggle("ws-simple", mode === "simple");
    li.classList.toggle("ws-detail-expanded", mode === "detail" && isActive);
    li.title = ws.path;
    if (unread > 0) {
      li.classList.add("ws-has-unread");
      if (!isActive) {
        li.classList.add("ws-attention");
      }
    }

    const titleRow = document.createElement("div");
    titleRow.className = "ws-title-row";

    const indexEl = document.createElement("span");
    indexEl.className = "ws-index";
    indexEl.textContent = String(index + 1);
    titleRow.appendChild(indexEl);

    const nameEl = document.createElement("button");
    nameEl.type = "button";
    nameEl.className = "ws-title";
    nameEl.title = ws.name;
    if (isActive) nameEl.setAttribute("aria-current", "true");
    nameEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      switchWorkspace(ws.id).catch((err) => setStatus(String(err), true));
    });
    const titleText = document.createElement("span");
    titleText.className = "wa-text";
    titleText.textContent = ws.name;
    nameEl.append(titleText);
    window.wincmuxAppearance.bind(li, ["local",ws.id], titleRow, nameEl);

    const editBtn = document.createElement("button");
    editBtn.className = "ws-rename-btn";
    editBtn.title = "Rename workspace";
    editBtn.setAttribute("aria-label", editBtn.title);
    editBtn.innerHTML = paneIconMarkup("edit");
    editBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const input = document.createElement("input");
      input.className = "ws-rename-input";
      input.value = ws.name;
      nameEl.replaceWith(input);
      editBtn.style.display = "none";
      input.focus();
      input.select();

      const commit = async () => {
        const newName = input.value.trim();
        if (newName && newName !== ws.name) {
          try {
            await rpc("workspace.rename", { id: ws.id, name: newName });
            ws.name = newName;
            setStatus(`Renamed: ${newName}`);
          } catch (err) {
            setStatus(String(err?.message ?? err), true);
          }
        }
        titleText.textContent = ws.name;
        nameEl.title = ws.name;
        input.replaceWith(nameEl);
        editBtn.style.display = "";
      };

      input.addEventListener("blur", commit);
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); input.blur(); }
        if (e.key === "Escape") { input.value = ws.name; input.blur(); }
        e.stopPropagation();
      });
    });

    titleRow.appendChild(nameEl);

    const favoriteBtn = document.createElement("button");
    favoriteBtn.type = "button";
    favoriteBtn.className = "ws-favorite-btn";
    favoriteBtn.title = ws.pinned ? "Remove favorite" : "Add favorite";
    favoriteBtn.setAttribute("aria-label", favoriteBtn.title);
    favoriteBtn.setAttribute("aria-pressed", String(Boolean(ws.pinned)));
    favoriteBtn.innerHTML = `<svg aria-hidden="true" viewBox="0 0 20 20" fill="${ws.pinned ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="m10 2 2.4 5 5.5.8-4 4 .9 5.5-4.8-2.6-4.8 2.6.9-5.5-4-4 5.5-.8z"/></svg>`;
    favoriteBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void rpc("workspace.pin", { id: ws.id, pinned: !ws.pinned })
        .then(() => loadWorkspaces()).catch((err) => setStatus(String(err), true));
    });

    const infoBtn = document.createElement("button");
    infoBtn.className = "ws-info-btn";
    infoBtn.title = "Workspace info & sessions";
    infoBtn.setAttribute("aria-label", infoBtn.title);
    infoBtn.innerHTML = paneIconMarkup("info");
    infoBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (typeof openWsInfoPanel === "function") openWsInfoPanel(ws, li);
    });

    const hookBtn = document.createElement("button");
    hookBtn.type = "button";
    hookBtn.className = "ws-hook-btn";
    hookBtn.title = "이 워크스페이스에 Claude·Codex Hook 등록";
    hookBtn.setAttribute("aria-label", `${ws.name} Claude·Codex Hook 등록`);
    hookBtn.innerHTML = paneIconMarkup("plug");
    hookBtn.addEventListener("click", async ev => {
      ev.stopPropagation();
      hookBtn.disabled = true;
      try {
        const results = await Promise.all(window.wincmuxProviders.filter(p => p.hookPath && p.uiEnabled !== false).map(p => rpc('workspace.hooks.ensure', { workspace_id: ws.id, provider: p.id })));
        setStatus(`${ws.name}: Claude·Codex Hook 등록 완료${results.some(result => result.changed) ? '' : ' (이미 등록됨)'}`);
      } catch (error) {
        setStatus(`${ws.name}: Hook 등록 실패: ${error?.message ?? error}`, true);
      } finally { hookBtn.disabled = false; }
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "ws-delete-btn";
    deleteBtn.title = "Delete this workspace";
    deleteBtn.setAttribute("aria-label", `Delete workspace ${ws.name}`);
    deleteBtn.innerHTML = paneIconMarkup("trash");
    deleteBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (typeof globalThis.deleteWorkspaceById === "function") {
        globalThis.deleteWorkspaceById(ws.id).catch((err) => setStatus(String(err), true));
      }
    });
    const actions = document.createElement("div");
    actions.className = "ws-actions";
    actions.id = `ws-actions-${ws.id}`;
    actions.hidden = true;
    const profileBtn = document.createElement("button");
    profileBtn.type = "button";
    profileBtn.className = "ws-profile-btn";
    profileBtn.title = "기본 프로필";
    profileBtn.innerHTML = paneIconMarkup("profile");
    profileBtn.setAttribute("aria-label", ws.name + " 기본 프로필");
    profileBtn.onclick = event => { event.stopPropagation(); window.wincmuxLocalAccounts.workspace(ws.id); };
    const graphBtn = document.createElement("button");
    graphBtn.type = "button";
    graphBtn.title = "CodeGraph";
    graphBtn.setAttribute("aria-label", ws.name + " CodeGraph");
    graphBtn.innerHTML = paneIconMarkup("code");
    graphBtn.onclick = event => { event.stopPropagation(); window.wincmuxGraph.open(ws.id); };
    actions.append(editBtn, infoBtn, hookBtn, profileBtn, graphBtn, deleteBtn);

    const actionToggle = document.createElement("button");
    actionToggle.type = "button";
    actionToggle.className = "ws-actions-toggle";
    actionToggle.title = "Workspace actions";
    actionToggle.setAttribute("aria-label", `Workspace actions: ${ws.name}`);
    actionToggle.setAttribute("aria-controls", actions.id);
    actionToggle.setAttribute("aria-expanded", "false");
    actionToggle.innerHTML = paneIconMarkup("more");
    actionToggle.addEventListener("click", (ev) => {
      ev.stopPropagation();
      actions.hidden = !actions.hidden;
      actionToggle.setAttribute("aria-expanded", String(!actions.hidden));
      li.classList.toggle("ws-actions-open", !actions.hidden);
      if (!actions.hidden) actions.scrollIntoView({ block: "nearest", inline: "nearest" });
    });

    const metaRow = document.createElement("div");
    metaRow.className = "ws-meta-row";

    if (Number(ws.running_count) > 0) {
      const running = document.createElement("span");
      running.className = "ws-running-badge";
      running.title = `${ws.running_count} running terminals`;
      running.setAttribute("aria-label", running.title);
      running.textContent = mode === "simple" ? "●" : `● ${ws.running_count}`;
      if (mode === "simple") titleRow.appendChild(running);
      else metaRow.appendChild(running);
    }

    if (unread > 0) {
      const badge = document.createElement("span");
      badge.className = "ws-unread-badge";
      badge.title = `${unread} unread notifications`;
      badge.textContent = unread > 99 ? "99+" : String(unread);
      if (mode === "simple") titleRow.appendChild(badge);
      else metaRow.appendChild(badge);
    }
    if (window.wincmuxFocus?.shortcut) {
      titleRow.append(window.wincmuxFocus.shortcut(ws.id, ws.name, () => window.wincmuxFocusLocal.contextFor(ws)));
    }
    titleRow.append(favoriteBtn, actionToggle);

    const pathEl = document.createElement("button");
    pathEl.type = "button";
    pathEl.className = "muted ws-path";
    pathEl.textContent = ws.path;
    pathEl.title = `경로 복사: ${ws.path}`;
    pathEl.setAttribute("aria-label", `${ws.name} 폴더 경로 복사: ${ws.path}`);
    pathEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void window.wincmux.clipboardWrite(ws.path)
        .then(() => setStatus(`폴더 경로 복사: ${ws.path}`))
        .catch((err) => setStatus(String(err), true));
    });

    const branchEl = document.createElement("div");
    branchEl.className = "muted ws-branch";
    branchEl.textContent = `${ws.branch ?? ""} ${ws.dirty ? "(dirty)" : ""}`;
    branchEl.hidden = !ws.branch;

    metaRow.prepend(pathEl);
    li.append(titleRow, actions, metaRow, branchEl);
    if (mode === "detail" && isActive) {
      const meta = document.createElement("div");
      meta.className = "ws-detail-meta";
      const lastUsed = ws.last_active ? new Date(ws.last_active).toLocaleString(window.wincmuxI18n?.language === "ko" ? "ko-KR" : "en-US") : "—";
      meta.textContent = `${ws.running_count ?? 0} running terminals · Last used ${lastUsed}`;
      li.appendChild(meta);
    }
    const summary = document.createElement("div");
    summary.className = "ws-agent-summary";
    window.wincmuxActivity.renderSummary(summary, [...state.agentStates.values()].filter(row => row.workspace_id === ws.id));
    summary.hidden = !summary.textContent;
    li.appendChild(summary);
    li.addEventListener("click", () => {
      switchWorkspace(ws.id).catch((err) => setStatus(String(err), true));
    });
    li.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || actions.hidden) return;
      ev.stopPropagation();
      actions.hidden = true;
      li.classList.remove("ws-actions-open");
      actionToggle.setAttribute("aria-expanded", "false");
      actionToggle.focus();
    });
    return li;
}

function renderWorkspaceFolderHeader(entry, rows, unreadByWorkspace) {
  const collapsed = state.workspaceFolderCollapsed[entry.key] === true;
  const header = document.createElement("li");
  header.className = "ws-folder-header";
  header.classList.toggle("has-active", entry.members.some(({ workspace }) => workspace.id === state.selectedWorkspaceId));
  header.title = entry.path;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "ws-folder-toggle";
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.setAttribute("aria-label", `${entry.label} 폴더, 워크스페이스 ${entry.members.length}개`);
  const chevron = document.createElement("span");
  chevron.className = "ws-folder-chevron";
  chevron.textContent = "▸";
  const title = document.createElement("span");
  title.className = "ws-folder-title";
  title.textContent = entry.label;
  const count = document.createElement("span");
  count.className = "ws-folder-count";
  count.textContent = String(entry.members.length);
  toggle.append(chevron, title, count);
  const unread = entry.members.reduce((sum, { workspace }) => sum + (unreadByWorkspace.get(workspace.id) ?? 0), 0);
  if (unread > 0) {
    const badge = document.createElement("span");
    badge.className = "ws-unread-badge";
    badge.textContent = unread > 99 ? "99+" : String(unread);
    badge.title = `${unread} unread notifications in this folder`;
    toggle.appendChild(badge);
  }
  toggle.addEventListener("click", () => {
    const next = toggle.getAttribute("aria-expanded") === "true";
    state.workspaceFolderCollapsed[entry.key] = next;
    localStorage.setItem(STORAGE_KEYS.workspaceFolderCollapsed, JSON.stringify(state.workspaceFolderCollapsed));
    toggle.setAttribute("aria-expanded", String(!next));
    for (const row of rows) row.hidden = next;
  });
  header.appendChild(toggle);
  return header;
}

function renderWorkspaces() {
  window.refreshLocalActivity?.();
  const unreadByWorkspace = unreadCountsByWorkspace();
  const mode = state.workspaceListMode;
  const options = state.workspaceSidebarOptions;
  const query = String(options.query ?? "").trim().toLocaleLowerCase();
  const filtered = state.workspaces.filter((ws) =>
    (!query || [ws.name, ws.path, ws.branch].some((value) => String(value ?? "").toLocaleLowerCase().includes(query)))
    && (!options.favorites || Boolean(ws.pinned))
    && (!options.running || Number(ws.running_count) > 0)
    && (!options.unread || (unreadByWorkspace.get(ws.id) ?? 0) > 0));
  if (options.sort === "recent") filtered.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || String(b.last_active ?? "").localeCompare(String(a.last_active ?? "")));
  if (options.sort === "name") filtered.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || a.name.localeCompare(b.name, window.wincmuxI18n?.language ?? "en", { sensitivity: "base" }));
  const pageSize = [15, 30, 50].includes(Number(options.pageSize)) ? Number(options.pageSize) : 15;
  const pages = paginateWorkspaceEntries(workspaceFolderEntries(filtered), pageSize);
  const selectedPage = pages.findIndex((entries) => entries.some((entry) => entry.type === "workspace"
    ? entry.workspace.id === state.selectedWorkspaceId
    : entry.members.some(({ workspace }) => workspace.id === state.selectedWorkspaceId)));
  if (workspaceLastRenderedSelection !== state.selectedWorkspaceId) {
    workspaceLastRenderedSelection = state.selectedWorkspaceId;
    if (selectedPage >= 0) options.page = selectedPage;
  }
  options.page = Math.max(0, Math.min(Number(options.page) || 0, Math.max(0, pages.length - 1)));
  workspaceList.innerHTML = "";
  for (const entry of pages[options.page] ?? []) {
    if (entry.type === "workspace") {
      workspaceList.appendChild(renderWorkspaceRow(entry.workspace, entry.index, unreadByWorkspace, mode));
      continue;
    }
    const collapsed = state.workspaceFolderCollapsed[entry.key] === true;
    const rows = entry.members.map(({ workspace, index }) => {
      const row = renderWorkspaceRow(workspace, index, unreadByWorkspace, mode);
      row.classList.add("ws-folder-member");
      row.hidden = collapsed;
      return row;
    });
    workspaceList.append(renderWorkspaceFolderHeader(entry, rows, unreadByWorkspace), ...rows);
  }
  if (!filtered.length) {
    const empty = document.createElement("li");
    empty.className = "ws-empty";
    empty.textContent = state.workspaces.length ? "No matching workspaces" : "No workspaces yet";
    workspaceList.appendChild(empty);
  }
  if (workspacePager) workspacePager.hidden = pages.length <= 1;
  if (workspacePageStatus) workspacePageStatus.textContent = `${options.page + 1} / ${Math.max(1, pages.length)} · ${filtered.length}`;
  if (workspacePagePrevious) workspacePagePrevious.disabled = options.page <= 0;
  if (workspacePageNext) workspacePageNext.disabled = options.page >= pages.length - 1;
  if (workspaceCurrentJump) {
    const selected = selectedWorkspace();
    const selectedFolder = (pages[options.page] ?? []).find((entry) => entry.type === "folder"
      && entry.members.some(({ workspace }) => workspace.id === state.selectedWorkspaceId));
    const selectedCollapsed = selectedFolder && state.workspaceFolderCollapsed[selectedFolder.key] === true;
    workspaceCurrentJump.hidden = !selected || (selectedPage === options.page && !selectedCollapsed);
    workspaceCurrentJump.textContent = selected ? `Current: ${selected.name}` : "";
    workspaceCurrentJump.dataset.page = String(selectedPage);
    workspaceCurrentJump.dataset.folder = selectedCollapsed ? selectedFolder.key : "";
  }
  renderWorkspaceSidebarControls();
  setToolbarBtnLabel(toggleWorkspacePanelBtn, state.leftCollapsed ? "Show Workspaces" : "Hide Workspaces");
  if (openInVscodeBtn) {
    openInVscodeBtn.disabled = !selectedWorkspace();
  }
}

const localNoticeActionLabel = row => notificationActionLabel(row, state.runningSessionIds.has(row.session_id)
  || state.runningSessionIds.has(row.resumed_session_id)
  || (row.workspace_id !== state.selectedWorkspaceId && row.session_running === 1));
const refreshNoticeTimeline = notificationTimeline(notificationList,rpc,()=>state.notifications,
  ids=>dismissNativeNotifications({ids}),row=>openNotificationById(row.id),localNoticeActionLabel);
const localNotificationGroup = notificationGroupList();
const updateLocalNotices=window.wincmuxNoticeSummary({
  bell:toggleNotificationPanelBtn,list:notificationList,
  show(){if(panelCollapsed("right"))toggleNotificationPanel();},
  open:row=>openNotificationById(row.id),
  resolve:normalizeNotificationTarget,
  localRows:()=>localTerminalRows(state.selectedWorkspaceId,null).map(row=>({...row,workspaceId:state.selectedWorkspaceId})),
  live:row=>Boolean(row.session_running || state.runningSessionIds.has(row.session_id) || state.runningSessionIds.has(row.resumed_session_id))
});
window.wincmuxErrors.subscribe(() => {
  setToolbarBtnLabel(toggleNotificationPanelBtn, "Notifications");
  void updateUnreadBadge(state.notifications.length);
});
function renderNotifications() {
  updateLocalNotices(state.notifications);
  void refreshNoticeTimeline();
  const expanded = new Set([...notificationList.querySelectorAll("details[open]")].map(node => node.parentElement.dataset.notificationId));
  const readButton = document.getElementById("markLatestReadBtn");
  const workspace = selectedWorkspace();
  window.wincmuxNotificationPanel.workspaceLabel(readButton, workspace?.name);
  readButton.disabled = !workspace || !state.notifications.some(row => row.workspace_id === workspace.id);
  notificationList.innerHTML = "";
  if (state.notifications.length === 0) {
    const empty = document.createElement("li");
    empty.className = "notif-empty";
    empty.textContent = "No unread notifications";
    notificationList.appendChild(empty);
    notifTitle.textContent = "Notifications";
    setToolbarBtnLabel(toggleNotificationPanelBtn, state.rightCollapsed ? "Show Notifications (0)" : "Hide Notifications");
    return;
  }

  const grouped = groupedNotificationsByWorkspace();

  for (const [workspaceId, entries] of grouped) {
    const {section,list} = localNotificationGroup(workspaceId,
      entries[0].row.workspace_name || workspaceNameById(workspaceId),entries.map(entry=>entry.row),refreshNoticeTimeline.hide);
    notificationList.appendChild(section);

    for (const { row: n, target } of entries) {
      const index = target.paneId ? leafPanes().findIndex((p) => p.pane_id === target.paneId) : -1;
      const paneLabel = index >= 0 ? `Terminal ${index + 1}` : (target.sessionId ? "Terminal" : workspaceNameById(workspaceId));
      const metaText = paneLabel;
      list.append(notificationItem(n, metaText, expanded, localNoticeActionLabel, refreshNoticeTimeline.hide));
    }
  }

  notifTitle.textContent = `Notifications · ${state.notifications.length}`;
  setToolbarBtnLabel(toggleNotificationPanelBtn, state.rightCollapsed
    ? `Show Notifications (${state.notifications.length})`
    : "Hide Notifications");
}
