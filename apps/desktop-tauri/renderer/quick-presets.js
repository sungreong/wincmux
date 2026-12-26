const QUICK_KEYS = {
  quickPresets: "wincmux.quickPresets.v1",
  quickHistory: "wincmux.quickHistory.v1",
  quickPresetSeedVersion: "wincmux.quickPresets.seedVersion",
};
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
  const raw = localStorage.getItem(QUICK_KEYS.quickPresetSeedVersion);
  const parsed = Number(raw);
  if (Number.isFinite(parsed)) {
    return parsed;
  }
  return localStorage.getItem(QUICK_KEYS.quickPresets) ? 1 : 0;
}

function writeQuickPresetSeedVersion(version) {
  localStorage.setItem(QUICK_KEYS.quickPresetSeedVersion, String(version));
}

function loadQuickPresets() {
  try {
    const raw = localStorage.getItem(QUICK_KEYS.quickPresets);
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
    const raw = localStorage.getItem(QUICK_KEYS.quickHistory);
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
