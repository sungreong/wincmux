const remoteQuick = window.wincmuxRemoteQuick;
const quickModel = remoteQuick?.model ?? state;
const quickStatus = (...args) => remoteQuick ? remoteQuick.status(...args) : setStatus(...args);
window.addEventListener("storage", event => {
  if (event.key === QUICK_KEYS.quickPresets) quickModel.quickPresets = loadQuickPresets();
  if (!remoteQuick && event.key === QUICK_KEYS.quickHistory) quickModel.quickHistory = loadQuickHistory();
});

function saveQuickPresets() {
  localStorage.setItem(QUICK_KEYS.quickPresets, JSON.stringify(quickModel.quickPresets));
}

function saveQuickHistory() {
  if (remoteQuick) return;
  localStorage.setItem(QUICK_KEYS.quickHistory, JSON.stringify(quickModel.quickHistory));
}

function quickHistoryForAssistant(assistant) {
  const normalized = normalizeQuickAssistant(assistant);
  const seen = new Set();
  const rows = [];
  for (const item of quickModel.quickHistory) {
    if (item.assistant !== normalized) {
      continue;
    }
    const signature = item.text.toLowerCase();
    if (seen.has(signature)) {
      continue;
    }
    seen.add(signature);
    rows.push(item.text);
    if (rows.length >= 6) {
      break;
    }
  }
  return rows;
}

function addQuickHistory(assistant, text) {
  const normalized = normalizeQuickAssistant(assistant);
  const value = String(text ?? "").trim();
  if (!value) {
    return;
  }
  const lower = value.toLowerCase();
  quickModel.quickHistory = quickModel.quickHistory.filter((item) => !(item.assistant === normalized && item.text.toLowerCase() === lower));
  quickModel.quickHistory.unshift({
    assistant: normalized,
    text: value,
    ts: Date.now()
  });
  if (quickModel.quickHistory.length > QUICK_HISTORY_LIMIT) {
    quickModel.quickHistory.length = QUICK_HISTORY_LIMIT;
  }
  saveQuickHistory();
}

function quickParamHints(assistant, paramName) {
  const normalizedAssistant = normalizeQuickAssistant(assistant);
  const key = String(paramName ?? "").trim().toLowerCase();
  const map = QUICK_PARAM_HINTS[normalizedAssistant] ?? {};
  return Array.isArray(map[key]) ? map[key] : [];
}

function quickPresetsForAssistant(assistant) {
  return quickModel.quickPresets.filter((preset) => preset.assistant === normalizeQuickAssistant(assistant));
}

function quickPresetParams(template) {
  if (!template) {
    return [];
  }
  const names = [];
  const seen = new Set();
  const rx = /{{\s*([a-zA-Z0-9_-]+)\s*}}/g;
  let match = rx.exec(template);
  while (match) {
    const key = match[1];
    if (!seen.has(key)) {
      seen.add(key);
      names.push(key);
    }
    match = rx.exec(template);
  }
  return names;
}

function applyQuickPresetTemplate(template, values = {}) {
  return String(template ?? "").replace(/{{\s*([a-zA-Z0-9_-]+)\s*}}/g, (_whole, key) => {
    const value = values[key];
    return value == null ? "" : String(value);
  });
}

function addQuickPreset(assistant, label, template) {
  const normalized = normalizeQuickPreset({
    assistant,
    id: quickPresetId(assistant),
    label,
    template
  });
  if (!normalized) {
    throw new Error("Preset label and template are required.");
  }
  quickModel.quickPresets.push(normalized);
  saveQuickPresets();
  return normalized;
}

function updateQuickPreset(id, patch = {}) {
  const index = quickModel.quickPresets.findIndex((preset) => preset.id === id);
  if (index < 0) {
    throw new Error("Preset not found.");
  }
  const next = normalizeQuickPreset({ ...quickModel.quickPresets[index], ...patch, id });
  if (!next) {
    throw new Error("Preset label and template are required.");
  }
  quickModel.quickPresets[index] = next;
  saveQuickPresets();
  return next;
}

function removeQuickPreset(id) {
  const index = quickModel.quickPresets.findIndex((preset) => preset.id === id);
  if (index < 0) {
    return false;
  }
  quickModel.quickPresets.splice(index, 1);
  saveQuickPresets();
  return true;
}

function migrateQuickPresetsToLatestSeedVersion() {
  const currentSeed = readQuickPresetSeedVersion();
  if (currentSeed >= QUICK_PRESET_SEED_VERSION) {
    return;
  }

  if (currentSeed < 3) {
    const replacedIds = new Set([...QUICK_LEGACY_DEFAULT_IDS, ...QUICK_DEFAULT_IDS]);
    const preservedCustom = quickModel.quickPresets.filter((preset) => !replacedIds.has(preset.id));
    quickModel.quickPresets = [...preservedCustom, ...defaultQuickPresets()];
  } else {
    const savedIds = new Set(quickModel.quickPresets.map(preset => preset.id));
    const additions = currentSeed < 4 ? ["gemini-only", "powershell-only", "cursor-agent-only"] : ["cursor-agent-only"];
    quickModel.quickPresets.push(...defaultQuickPresets().filter(preset =>
      additions.includes(preset.id) && !savedIds.has(preset.id)));
  }
  saveQuickPresets();
  writeQuickPresetSeedVersion(QUICK_PRESET_SEED_VERSION);
}

migrateQuickPresetsToLatestSeedVersion();

let quickCommandGlobalCloseBound = false;
let quickCommandPositionBound = false;

function ensureQuickCommandPortal(panel) {
  if (typeof globalThis.ensurePanePortalElement === "function") {
    globalThis.ensurePanePortalElement(panel);
    return;
  }
  if (panel && document.body && panel.parentElement !== document.body) {
    document.body.appendChild(panel);
  }
}

function clampQuickCommandPosition(left, top, width, height, margin) {
  if (typeof globalThis.clampPanePortalPosition === "function") {
    return globalThis.clampPanePortalPosition(left, top, width, height, margin);
  }
  const maxLeft = Math.max(margin, window.innerWidth - margin - Math.max(0, Number(width) || 0));
  const maxTop = Math.max(margin, window.innerHeight - margin - Math.max(0, Number(height) || 0));
  return {
    left: Math.max(margin, Math.min(Number(left) || margin, maxLeft)),
    top: Math.max(margin, Math.min(Number(top) || margin, maxTop))
  };
}

function clampQuickCommandSize(width, height = 0, margin = 10) {
  if (typeof globalThis.clampPanePortalSize === "function") {
    return globalThis.clampPanePortalSize(width, height, margin);
  }
  const maxWidth = Math.max(1, window.innerWidth - margin * 2);
  const maxHeight = Math.max(1, window.innerHeight - margin * 2);
  return {
    width: Math.max(1, Math.min(Math.max(1, Number(width) || maxWidth), maxWidth)),
    height: Math.max(1, Math.min(Math.max(1, Number(height) || maxHeight), maxHeight))
  };
}

function positionQuickCommandPanel(paneId) {
  const meta = quickModel.paneMeta.get(paneId);
  if (!meta?.quickPanel || !meta?.quickBtn) {
    return;
  }
  const panel = meta.quickPanel;
  // 빠른 명령이 더보기 메뉴 안에 있으면 숨은 버튼 대신 항상 보이는 더보기 버튼에 붙인다.
  const anchor = meta.quickBtn.closest(".pane-overflow-menu") || !meta.quickBtn.getClientRects().length
    ? (meta.actionsOverflowBtn ?? meta.quickBtn) : meta.quickBtn;
  const margin = 10;
  ensureQuickCommandPortal(panel);

  panel.style.width = "";
  panel.style.minWidth = "0";
  panel.style.maxWidth = `${Math.max(1, window.innerWidth - margin * 2)}px`;
  panel.style.maxHeight = `${Math.max(1, window.innerHeight - margin * 2)}px`;
  panel.style.visibility = "hidden";
  panel.classList.add("open");

  const anchorRect = anchor.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  const panelSize = clampQuickCommandSize(Math.min(panelRect.width || 480, 480), panelRect.height, margin);
  const panelWidth = panelSize.width;
  panel.style.width = `${Math.round(panelWidth)}px`;
  panel.style.maxWidth = `${Math.round(panelWidth)}px`;
  const nextPanelRect = panel.getBoundingClientRect();
  const panelHeight = Math.min(nextPanelRect.height || panelSize.height, panelSize.height);

  let left = anchorRect.right - panelWidth;
  left = Math.max(margin, Math.min(left, window.innerWidth - margin - panelWidth));

  let top = anchorRect.bottom + 6;
  if (top + panelHeight > window.innerHeight - margin) {
    top = Math.max(margin, anchorRect.top - panelHeight - 6);
  }
  const position = clampQuickCommandPosition(left, top, panelWidth, panelHeight, margin);

  panel.style.left = `${Math.round(position.left)}px`;
  panel.style.top = `${Math.round(position.top)}px`;
  panel.style.visibility = "";
}

function ensureQuickCommandGlobalCloseBinding() {
  if (quickCommandGlobalCloseBound) {
    return;
  }
  quickCommandGlobalCloseBound = true;

  document.addEventListener("pointerdown", (ev) => {
    const target = ev.target;
    if (!(target instanceof Element)) {
      closeQuickCommandPanels(null);
      return;
    }
    if (target.closest(".quickcmd-popover") || target.closest(".quickcmd-toggle")) {
      return;
    }
    closeQuickCommandPanels(null);
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      closeQuickCommandPanels(null);
    }
  });

  if (!quickCommandPositionBound) {
    quickCommandPositionBound = true;
    const reposition = () => {
      if (quickModel.quickCommandOpenPaneId) {
        positionQuickCommandPanel(quickModel.quickCommandOpenPaneId);
      }
    };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
  }
}

function setQuickCommandPanelVisibility(paneId, isOpen) {
  const meta = quickModel.paneMeta.get(paneId);
  if (!meta?.quickPanel) {
    return;
  }
  meta.quickPanel.classList.toggle("open", isOpen);
  meta.quickBtn.classList.toggle("active", isOpen);
  meta.quickBtn.setAttribute("aria-expanded", String(isOpen));
  if (isOpen) {
    ensureQuickCommandPortal(meta.quickPanel);
    window.requestAnimationFrame(() => {
      if (meta.quickPanel.classList.contains("open")) positionQuickCommandPanel(paneId);
    });
  } else {
    meta.quickPanel.style.left = "";
    meta.quickPanel.style.top = "";
    meta.quickPanel.style.width = "";
    meta.quickPanel.style.minWidth = "";
    meta.quickPanel.style.maxWidth = "";
    meta.quickPanel.style.maxHeight = "";
    meta.quickPanel.style.visibility = "";
  }
}

function closeQuickCommandPanels(exceptPaneId = null) {
  for (const [paneId, meta] of quickModel.paneMeta.entries()) {
    if (!meta?.quickPanel || paneId === exceptPaneId) {
      continue;
    }
    setQuickCommandPanelVisibility(paneId, false);
  }
  if (!exceptPaneId) {
    quickModel.quickCommandOpenPaneId = null;
  }
}

function bindQuickCommandPanel(paneId, quickPanel, quickBtn) {
  ensureQuickCommandGlobalCloseBinding();
  quickPanel.id = `quickcmd-panel-${paneId}`;
  quickPanel.setAttribute("role", "region");
  quickPanel.setAttribute("aria-label", "Quick command");
  quickBtn.setAttribute("aria-controls", quickPanel.id);
  quickBtn.setAttribute("aria-expanded", "false");
  const quickState = {
    assistant: "codex",
    presetId: null,
    values: {}
  };

  const titleBar = document.createElement("div");
  titleBar.className = "quickcmd-titlebar";

  const title = document.createElement("div");
  title.className = "quickcmd-title";
  title.textContent = "Quick command";

  const titleActions = document.createElement("div");
  titleActions.className = "quickcmd-manage-actions";

  const manageBtn = document.createElement("button");
  manageBtn.className = "pane-btn";
  manageBtn.type = "button";
  manageBtn.textContent = "Manage list";
  manageBtn.setAttribute("aria-expanded", "false");
  manageBtn.setAttribute("aria-controls", `${quickPanel.id}-editor`);

  const closePanelBtn = document.createElement("button");
  closePanelBtn.className = "pane-btn";
  closePanelBtn.type = "button";
  closePanelBtn.innerHTML = paneIconMarkup("close");
  closePanelBtn.title = "Close quick commands";
  closePanelBtn.setAttribute("aria-label", closePanelBtn.title);

  titleActions.append(manageBtn, closePanelBtn);
  titleBar.append(title, titleActions);

  const recentWrap = document.createElement("div");
  recentWrap.className = "quickcmd-chip-row";

  const tools = document.createElement("div");
  tools.className = "launch-tool-strip quickcmd-tools";
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", "Command tools");
  for (const { id, label } of QUICK_TOOLS) {
    if (remoteQuick && id === "powershell") continue;
    if (window.wincmuxProviders.some(p => p.id === id && p.uiEnabled === false)) continue;
    const card = document.createElement("button");
    card.type = "button";
    card.className = "launch-profile-card";
    card.dataset.icon = id;
    card.title = label;
    const icon = document.createElement("span");
    icon.className = "launch-profile-icon";
    icon.innerHTML = remoteQuick ? remoteQuick.icon(id) : window.wincmuxLaunchProfiles.iconMarkup(id);
    const name = document.createElement("span");
    name.className = "launch-profile-name";
    name.textContent = label;
    card.append(icon, name);
    card.addEventListener("click", () => {
      if (quickState.assistant === id) return;
      quickState.assistant = id;
      quickState.presetId = null;
      quickState.values = {};
      render();
    });
    tools.append(card);
  }

  const presetSelect = document.createElement("select");
  presetSelect.className = "quickcmd-select";
  presetSelect.setAttribute("aria-label", "Saved commands");

  const paramsWrap = document.createElement("div");
  paramsWrap.className = "quickcmd-params";

  const preview = document.createElement("textarea");
  preview.className = "quickcmd-preview";
  preview.rows = 2;
  preview.readOnly = true;
  preview.setAttribute("aria-label", "Command preview");

  const executeActions = document.createElement("div");
  executeActions.className = "quickcmd-execute";

  const runBtn = document.createElement("button");
  runBtn.className = "pane-btn quickcmd-run";
  runBtn.type = "button";
  runBtn.textContent = "Run";
  runBtn.title = "Run in this pane";

  const insertBtn = document.createElement("button");
  insertBtn.className = "pane-btn";
  insertBtn.type = "button";
  insertBtn.textContent = "Insert";
  insertBtn.title = "Insert into this pane";
  executeActions.append(runBtn, insertBtn);

  const editor = document.createElement("div");
  editor.className = "quickcmd-editor";
  editor.id = `${quickPanel.id}-editor`;
  editor.hidden = true;
  manageBtn.addEventListener("click", () => {
    editor.hidden = !editor.hidden;
    manageBtn.setAttribute("aria-expanded", String(!editor.hidden));
    positionQuickCommandPanel(paneId);
    if (!editor.hidden) labelInput.focus({ preventScroll: true });
  });

  const labelInput = document.createElement("input");
  labelInput.className = "quickcmd-input";
  labelInput.type = "text";
  labelInput.placeholder = "Preset label";
  labelInput.setAttribute("aria-label", "Preset label");

  const templateInput = document.createElement("textarea");
  templateInput.className = "quickcmd-template";
  templateInput.rows = 2;
  templateInput.placeholder = "Command template";
  templateInput.setAttribute("aria-label", "Command template");

  const manageActions = document.createElement("div");
  manageActions.className = "quickcmd-manage-actions";

  const addBtn = document.createElement("button");
  addBtn.className = "pane-btn";
  addBtn.type = "button";
  addBtn.textContent = "Add";

  const updateBtn = document.createElement("button");
  updateBtn.className = "pane-btn";
  updateBtn.type = "button";
  updateBtn.textContent = "Update";

  const deleteBtn = document.createElement("button");
  deleteBtn.className = "pane-btn pane-btn-danger";
  deleteBtn.type = "button";
  deleteBtn.textContent = "Delete saved command";

  manageActions.append(addBtn, updateBtn, deleteBtn);
  editor.append(labelInput, templateInput, manageActions);
  quickPanel.append(titleBar, tools, presetSelect, paramsWrap, preview, executeActions, recentWrap, editor);

  let writing = false;
  const closePanel = () => {
    setQuickCommandPanelVisibility(paneId, false);
    if (quickModel.quickCommandOpenPaneId === paneId) quickModel.quickCommandOpenPaneId = null;
  };

  const sendCommand = async (text, run = false) => {
    if (writing || !text) return;
    const assistant = quickState.assistant;
    writing = true;
    syncExecution();
    try {
      if (await (remoteQuick ?? paneHandlers).insertQuickCommand(paneId, text, run) === false) return;
      addQuickHistory(assistant, text);
      closePanel();
    } catch (err) {
      quickStatus(String(err), true);
    } finally {
      writing = false;
      syncExecution();
    }
  };

  const activePreset = () => {
    const list = quickPresetsForAssistant(quickState.assistant);
    if (list.length === 0) {
      quickState.presetId = null;
      return null;
    }
    if (!quickState.presetId || !list.some((preset) => preset.id === quickState.presetId)) {
      quickState.presetId = list[0].id;
      quickState.values = {};
    }
    return list.find((preset) => preset.id === quickState.presetId) ?? null;
  };

  const buildPreviewText = (template, values) => applyQuickPresetTemplate(template, values)
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();

  const syncExecution = () => {
    const preset = activePreset();
    preview.value = preset ? buildPreviewText(preset.template, quickState.values) : "";
    const needsParams = preset && quickPresetParams(preset.template).some(name => !quickState.values[name]?.trim());
    runBtn.disabled = writing || !preview.value || Boolean(needsParams);
    insertBtn.disabled = writing || !preview.value;
  };

  const renderRecent = () => {
    recentWrap.innerHTML = "";
    const items = quickHistoryForAssistant(quickState.assistant);
    recentWrap.hidden = items.length === 0;
    recentWrap.setAttribute("role", "group");
    recentWrap.setAttribute("aria-label", "Recent commands");

    if (items.length) {
      const label = document.createElement("span");
      label.className = "quickcmd-recent-label";
      label.textContent = "Recent commands";
      recentWrap.append(label);
    }

    for (const cmdText of items) {
      const chip = document.createElement("button");
      chip.className = "quickcmd-chip";
      chip.type = "button";
      chip.textContent = cmdText.slice(0, 48);
      chip.title = cmdText;
      chip.addEventListener("click", () => void sendCommand(cmdText));
      recentWrap.appendChild(chip);
    }
  };

  const render = () => {
    const list = quickPresetsForAssistant(quickState.assistant);
    const preset = activePreset();

    for (const card of tools.children) {
      card.setAttribute("aria-pressed", String(card.dataset.icon === quickState.assistant));
    }

    presetSelect.innerHTML = "";
    if (list.length === 0) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No presets";
      presetSelect.appendChild(option);
      presetSelect.disabled = true;
    } else {
      presetSelect.disabled = false;
      for (const item of list) {
        const option = document.createElement("option");
        option.value = item.id;
        option.textContent = item.label;
        presetSelect.appendChild(option);
      }
      presetSelect.value = quickState.presetId ?? "";
    }

    paramsWrap.innerHTML = "";
    if (preset) {
      const params = quickPresetParams(preset.template);
      for (const name of params) {
        const row = document.createElement("div");
        row.className = "quickcmd-param-row";

        const input = document.createElement("input");
        input.className = "quickcmd-input";
        input.type = "text";
        input.placeholder = name;
        input.setAttribute("aria-label", name);
        input.value = quickState.values[name] ?? "";
        const hints = quickParamHints(quickState.assistant, name);
        if (hints.length > 0) {
          const listId = `quickcmd-${paneId}-${quickState.assistant}-${name}`.replace(/[^a-zA-Z0-9_-]/g, "_");
          const datalist = document.createElement("datalist");
          datalist.id = listId;
          for (const hint of hints) {
            const option = document.createElement("option");
            option.value = hint;
            datalist.appendChild(option);
          }
          input.setAttribute("list", listId);
          row.appendChild(datalist);
        }
        input.addEventListener("input", () => {
          quickState.values[name] = input.value;
          syncExecution();
        });
        row.appendChild(input);
        paramsWrap.appendChild(row);
      }
    }

    paramsWrap.hidden = !paramsWrap.childElementCount;
    syncExecution();
    labelInput.value = preset?.label ?? "";
    templateInput.value = preset?.template ?? "";
    updateBtn.disabled = !preset;
    deleteBtn.disabled = !preset;
    renderRecent();
    positionQuickCommandPanel(paneId);
  };

  presetSelect.addEventListener("change", () => {
    quickState.presetId = presetSelect.value || null;
    quickState.values = {};
    render();
  });

  runBtn.addEventListener("click", () => void sendCommand(preview.value, true));
  insertBtn.addEventListener("click", () => void sendCommand(preview.value));

  addBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    try {
      const created = addQuickPreset(quickState.assistant, labelInput.value, templateInput.value);
      quickState.presetId = created.id;
      quickState.values = {};
      render();
      quickStatus("Quick preset added");
    } catch (err) {
      quickStatus(String(err), true);
    }
  });

  updateBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!quickState.presetId) {
      return;
    }
    try {
      updateQuickPreset(quickState.presetId, {
        assistant: quickState.assistant,
        label: labelInput.value,
        template: templateInput.value
      });
      quickState.values = {};
      render();
      quickStatus("Quick preset updated");
    } catch (err) {
      quickStatus(String(err), true);
    }
  });

  deleteBtn.addEventListener("click", async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!quickState.presetId) {
      return;
    }
    const preset = quickModel.quickPresets.find(item => item.id === quickState.presetId);
    if (!preset || !await window.imageSize.confirmDelete(preset.label, "Delete this command from your saved commands?")) return;
    if (!deleteBtn.isConnected || quickState.presetId !== preset.id || !quickModel.quickPresets.includes(preset)) return;
    const removed = removeQuickPreset(preset.id);
    if (!removed) {
      quickStatus("Preset not found.", true);
      return;
    }
    quickState.presetId = null;
    quickState.values = {};
    render();
    quickStatus("Quick preset deleted");
  });

  quickPanel.addEventListener("pointerdown", (ev) => {
    ev.stopPropagation();
  });

  closePanelBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    closePanel();
    (quickBtn.getClientRects().length ? quickBtn : quickModel.paneMeta.get(paneId)?.actionsOverflowBtn)?.focus();
  });

  quickBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const opening = !quickPanel.classList.contains("open");
    if (opening) {
      if (typeof globalThis.closePaneOverflowMenus === "function") {
        globalThis.closePaneOverflowMenus(null);
      }
      document.querySelectorAll(".session-picker-dropdown").forEach((el) => el.remove());
    }
    closeQuickCommandPanels(opening ? paneId : null);
    setQuickCommandPanelVisibility(paneId, opening);
    quickModel.quickCommandOpenPaneId = opening ? paneId : null;
    if (opening) {
      editor.hidden = true;
      manageBtn.setAttribute("aria-expanded", "false");
      render();
      tools.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  });
}

globalThis.ensureQuickCommandGlobalCloseBinding = ensureQuickCommandGlobalCloseBinding;
globalThis.closeQuickCommandPanels = closeQuickCommandPanels;
globalThis.bindQuickCommandPanel = bindQuickCommandPanel;
