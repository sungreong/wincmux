"use strict";
window.wincmuxRemoteConversations = ({ context, list, resume, profiles, terminals = () => [], jump }) => {
  const dialog = document.getElementById("remoteConversationDialog");
  const get = name => dialog.querySelector(`[data-conversation="${name}"]`);
  const search = get("search"), provider = get("provider"), from = get("from"), to = get("to");
  const visibility = get("visibility"), favorites = get("favorites"), children = get("children");
  const compact = get("compact"), sort = get("sort"), pageSize = get("size");
  const rows = get("rows"), info = get("info"), warning = get("warning"), error = get("error"), pageLabel = get("page");
  const previous = get("previous"), next = get("next");
  const pickers = get("pickers");
  const key = "wincmux.remote.conversations.preferences.v1";
  let marks;
  try { marks = JSON.parse(localStorage.getItem(key) || "{}"); } catch { marks = {}; }
  if (!marks || typeof marks !== "object" || Array.isArray(marks)) marks = {};
  let items = [], current, page = 1, generation = 0, busy = false;
  const resumable = window.wincmuxProviders.filter(tool => tool.resume && tool.uiEnabled !== false);
  const resumeShortName = tool => tool.id === "claude" ? "Claude" : tool.id === "cursor-agent" ? "Cursor" : tool.label;
  const resumeToolList = resumable.map(resumeShortName).join(" · ");
  const emptyHistoryMessage = () => window.wincmuxI18n?.t(
    "No saved Claude, Codex, or Cursor conversations found here. Check Include subfolders."
  ) ?? `이 작업환경에 저장된 ${resumeToolList} 대화를 찾지 못했습니다. 하위 폴더 포함을 확인하세요.`;
  const providerGlyph = { claude: "☀", codex: "⌘", gemini: "✦", "cursor-agent": "➤" };
  for (const tool of resumable) provider.add(new Option(tool.label, tool.id));
  if (pickers) {
    pickers.replaceChildren();
    for (const tool of resumable) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.conversation = `${tool.id}-picker`;
      button.dataset.picker = tool.id;
      button.textContent = `${resumeShortName(tool)} resume`;
      button.title = [tool.id, tool.resume].join(" ");
      button.addEventListener("click", () => { void launch(tool.id, null, { type: "picker", picker: tool.id }); });
      pickers.append(button);
    }
  }
  const itemKey = item => `${current?.identity}:${item.provider}:${String(item.id || "").toLowerCase()}`;
  const mark = (item, field) => marks[itemKey(item)]?.[field] === true;
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const report = failure => { error.textContent = String(failure?.message ?? failure); error.hidden = false; };
  const sameContext = () => {
    if (context()?.identity !== current?.identity) throw Error("작업환경이 변경되었습니다. 해당 폴더에서 대화 이력을 다시 여세요.");
  };
  function render() {
    rows.replaceChildren();
    const openPanes = paneTracker.read();
    const visible = controls.pageItems(items, openPanes);
    for (let rowIndex = 0; rowIndex < visible.length; rowIndex++) {
      const item = visible[rowIndex];
      const entry = openPanes.get(itemKey(item));
      const row = element("article", "conversation-row");
      row.dataset.id = item.id;
      row.dataset.provider = item.provider;
      const icon = element("span", `conversation-icon conversation-${item.provider}`);
      icon.textContent = providerGlyph[item.provider] || "⌘";
      const details = element("div", "conversation-detail");
      const title = element("strong", "conversation-title", item.title);
      const locale = window.wincmuxI18n?.language === "ko" ? "ko-KR" : "en-US";
      const meta = element("span", "conversation-meta", `${window.wincmuxProviders.find(p => p.id === item.provider)?.label ?? item.provider} · ${new Date(item.updated_at * 1000).toLocaleString(locale)} · ${controls.formatBytes(item.size_bytes)}${item.archived ? ` · ${window.wincmuxI18n?.t("보관됨") ?? "보관됨"}` : ""}`);
      const cwd = element("span", "conversation-cwd", item.cwd); cwd.title = item.cwd;
      const id = element("span", "conversation-id", item.id);
      details.append(title, meta, cwd, id);
      let missingId = null;
      const missingText = window.wincmuxI18n?.t("Restore the original folder for this conversation.") ?? "대화를 실행했던 원래 폴더를 복원하세요.";
      if (!entry && !item.cwd_exists) {
        const missing = element("span", "conversation-meta conversation-missing-cwd", missingText);
        missingId = `remote-conversation-missing-${rowIndex}`;
        missing.id = missingId;
        details.append(missing);
      }
      const actions = element("div", "conversation-actions");
      for (const [field, label] of [["favorite", mark(item, "favorite") ? "★" : "☆"], ["hidden", mark(item, "hidden") ? "복원" : "숨기기"]]) {
        const control = element("button", "conversation-mark", label);
        control.type = "button";
        control.dataset.action = field;
        control.setAttribute("aria-label", field === "favorite" ? "즐겨찾기" : "대화 숨기기 또는 복원");
        control.setAttribute("aria-pressed", String(mark(item, field)));
        control.addEventListener("click", () => {
          const focusSnapshot = controls.captureFocus({ type: "row", provider: item.provider, id: item.id, action: field, index: rowIndex });
          marks[itemKey(item)] = { ...marks[itemKey(item)], [field]: !mark(item, field) };
          localStorage.setItem(key, JSON.stringify(marks));
          render();
          controls.restoreFocus(focusSnapshot);
        });
        actions.append(control);
      }
      const open = element("button", "conversation-resume", item.cwd_exists ? "이 대화 재개" : "폴더 없음");
      const providerDisabled = window.wincmuxProviders.some(p => p.id === item.provider && p.uiEnabled === false);
      open.type = "button"; open.disabled = busy || providerDisabled;
      if (!entry && !item.cwd_exists) {
        open.setAttribute("aria-disabled", "true");
        open.setAttribute("aria-describedby", missingId);
        open.title = missingText;
      } else {
        open.title = item.resume_command;
      }
      controls.decorateOpen(row, details, open, entry);
      open.addEventListener("click", () => paneTracker.select(item, entry, () => {
        if (!item.cwd_exists) return;
        void launch(item.provider, item.id, { type: "row", provider: item.provider, id: item.id, action: "resume", index: rowIndex });
      }));
      row.append(icon, details, actions, open); rows.append(row);
    }
    if (!visible.length) {
      rows.append(element("p", "conversation-empty", items.length
        ? (window.wincmuxI18n?.t("No conversations match the filters.") ?? "검색 조건에 맞는 대화가 없습니다.")
        : emptyHistoryMessage()));
    }
    for (const button of dialog.querySelectorAll("[data-picker]")) button.disabled = busy;
  }
  async function refresh() {
    paneTracker.stop();
    const sequence = ++generation;
    error.hidden = true;
    rows.replaceChildren(element("p", "conversation-empty", "대화 이력을 조회하고 있습니다…"));
    try {
      sameContext();
      const selected = profiles ? profiles(current.accountProfiles) : current.accountProfiles;
      const result = await list(children.checked, selected);
      if (sequence !== generation || !dialog.open) return;
      sameContext();
      items = result.items ?? [];
      current.accountProfiles = selected;
      warning.textContent = (result.warnings ?? []).join(" ");
      render();
      paneTracker.watch();
    } catch (failure) {
      if (sequence === generation) { items = []; render(); report(failure); }
    }
  }
  async function launch(providerName, id = null, focusTarget = null) {
    if (busy) return;
    const focusSnapshot = controls.captureFocus(
      focusTarget ?? (id ? { type: "row", provider: providerName, id, action: "resume" } : { type: "picker", picker: providerName })
    );
    try {
      sameContext(); error.hidden = true;
      // Recheck just before launch so a conversation opened after the list appeared is not started twice.
      if (id) {
        const live = paneTracker.read().get(itemKey({ provider: providerName, id }));
        if (live) {
          render();
          if (live.current) return;
          const focus = await live.jump();
          if (!focus) return render();
          dialog.close();
          if (typeof focus === "function") focus();
          return;
        }
      }
      busy = true; render();
      const started = await resume(providerName, id, current.accountProfiles);
      sameContext();
      if (started) {
        dialog.close();
      } else if (started === null) {
        report(window.wincmuxI18n?.t("Could not start the conversation. Select the terminal again.") ?? "대화를 시작하지 못했습니다. 터미널을 다시 선택하세요.");
      }
    } catch (failure) { report(failure); }
    finally {
      busy = false;
      render();
      if (dialog.open) controls.restoreFocus(focusSnapshot);
    }
  }
  function open(options = {}) {
    current = context();
    if (!current) return;
    current.accountProfiles = options.accountProfiles;
    get("heading").textContent = `${current.title} · 이전 대화 불러오기`;
    search.value = provider.value = from.value = to.value = "";
    if (options.provider) provider.value = options.provider;
    visibility.value = "visible"; favorites.checked = false;
    page = 1; items = []; error.hidden = true; warning.textContent = "";
    if (!dialog.open) dialog.showModal();
    search.focus(); void refresh();
  }
  const controls = window.wincmuxConversationControls({ dialog, list: rows, info, search, provider, fromDate: from, toDate: to,
    view: visibility, favoritesOnly: favorites, compact, pageSize, sortOrder: sort, pageLabel, previous, next, marked: mark,
    itemKey, render, getPage: () => page, setPage: value => { page = value; } });
  const paneTracker = window.wincmuxConversationPanes({ dialog, controls, render, itemKey, report, jump,
    terminals: () => current && context()?.identity === current.identity ? terminals() : [],
    profiles: () => current?.accountProfiles });
  children.addEventListener("change", () => { void refresh(); });
  get("refresh").addEventListener("click", () => { void refresh(); });
  get("close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { generation++; });
  window.addEventListener("wincmux:languagechange", () => { if (dialog.open) render(); });
  return { open, close: () => dialog.open && dialog.close() };
};
