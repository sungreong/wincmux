// A small, on-demand companion pane. It creates no terminal and loads only open folders.
(() => {
  const $v = (id) => document.getElementById(id);
  const { limit: previewLimit, maxPreviewBytes } = window.wincmuxPreviewSize;
  const beginReveal = window.wincmuxViewerPanel.revealGate();
  const viewer = { open: false, tab: "files", workspaceId: null, selected: null, copied: null, previewText: null, markdownText: null, markdownSource: false, generation: 0, listGeneration: 0, highlightGeneration: 0, gitPage: 0, codeLines: [], findMatches: [], findIndex: -1, expandedByWorkspace: new Map(), agentCollapsedByWorkspace: new Map(), searchFolder: null, focusFolder: "", listMode: "tree", previewKind: null };
  const extensionFilter = window.wincmuxViewerExtensions($v("viewerSearchExtensions"), () => { updateSearchOptionsLabel(); if (viewer.open && viewer.tab === "files") void loadFiles(); });
  const savedFolderKey = () => `wincmux.viewer.savedFolders.${JSON.stringify(["local", typeof selectedWorkspace === "function" ? selectedWorkspace()?.path || "" : ""])}`;
  // Parsed once per stored value: tree rows ask for this on every folder, so avoid repeated JSON.parse.
  const { savedFolders, savedFolderSet, saveFolders, showSavedFolderFeedback, treeLoading } =
    window.wincmuxViewerSavedFolders(savedFolderKey, $v("viewerSavedFolderFeedback"));
  const hiddenFolders = window.wincmuxHiddenFolders({
    trigger: $v("manageHiddenFolders"), getKey: () => JSON.stringify(["local", viewer.workspaceId]),
    absolutePath: path => fullPath(path), writeText: text => window.wincmux.clipboardWrite(text),
    readFile: path => call("viewer-preview", { relativePath: path, maxPreviewBytes: maxPreviewBytes() }),
    download: downloadFile, copyFile, pasteFile, canPaste: () => Boolean(viewer.copied),
    notify: text => message(text), onError: error => showError(error),
    onChange: () => {
      const visible = hiddenFolders.visible();
      if (!visible(viewer.focusFolder) || !visible(viewer.searchFolder) || !visible(viewer.selected?.relativePath, viewer.selected?.directory)) {
        ++viewer.generation;
        focusFolder(visible(viewer.focusFolder) ? viewer.focusFolder : "");
      } else void loadFiles();
    }
  });
  let folderPicker;
  const savedMode = () => folderPicker.mode() === "saved";
  folderPicker = window.wincmuxViewerFolderPicker({
    trigger: $v("viewerSavedFolderMode"), getFolders: savedFolders, getKey: savedFolderKey,
    onChange: () => { updateScope(); updateFolderBar(); if (viewer.open && viewer.tab === "files") void loadFiles(); }
  });
  previewLimit.addEventListener("change", () => {
    if (viewer.selected && !viewer.selected.directory && (viewer.tab === "files" || viewer.tab === "git")) select(viewer.selected);
  });
  const expanded = () => {
    if (!viewer.expandedByWorkspace.has(viewer.workspaceId)) viewer.expandedByWorkspace.set(viewer.workspaceId, new Set());
    return viewer.expandedByWorkspace.get(viewer.workspaceId);
  };
  const collapsedSavedByWorkspace = new Map();
  const collapsedSaved = () => {
    const key = savedFolderKey();
    if (!collapsedSavedByWorkspace.has(key)) collapsedSavedByWorkspace.set(key, new Set());
    return collapsedSavedByWorkspace.get(key);
  };
  const collapsedAgentGroups = () => {
    if (!viewer.agentCollapsedByWorkspace.has(viewer.workspaceId)) viewer.agentCollapsedByWorkspace.set(viewer.workspaceId, new Set());
    return viewer.agentCollapsedByWorkspace.get(viewer.workspaceId);
  };
  // Agent Assets filter tabs, normalized once. `tab` is the provider catalog id; `asset` is the
  // provider tag the workspace asset scanner puts on files (.cursor/* is tagged "cursor").
  // Only entries with `hooks` have the hook setup bar, so other providers keep their own controls.
  const agentProviders = [
    { tab: "codex", asset: "codex", label: "Codex", hooks: true },
    { tab: "claude", asset: "claude", label: "Claude", hooks: true },
    { tab: "cursor-agent", asset: "cursor", label: "Cursor" }
  ];
  const agentProvider = () => agentProviders.find((entry) => entry.tab === viewer.tab) ?? null;
  const agentTab = () => viewer.tab === "agents" || Boolean(agentProvider());
  const hookProvider = () => agentProvider()?.hooks ? viewer.tab : null;
  const activeList = () => $v(viewer.tab === "git" ? "viewerGitList" : agentTab() ? "viewerAgentList" : "viewerTree");
  // Visible navigable rows are cached until the lists change, so selection and arrow keys do not rescan the tree.
  const navSelector = ".workspace-viewer-row, .viewer-saved-toggle, .workspace-viewer-agent-group-toggle";
  let rowsCache = null;
  const rowsObserver = new MutationObserver(() => { rowsCache = null; });
  const navRows = () => {
    if (rowsObserver.takeRecords().length) rowsCache = null;
    const list = activeList();
    if (rowsCache?.list !== list) {
      const rows = [...list.querySelectorAll(navSelector)].filter((row) => (row.viewerItem || row.viewerToggle) && !row.parentElement.closest("[hidden]") && !row.hidden);
      rowsCache = { list, rows, items: rows.filter((row) => row.viewerItem) };
    }
    return rowsCache;
  };
  const identity = (item) => `${item?.section || viewer.tab}:${item?.relativePath ?? ""}`;
  const restoreSelection = (previous, list) => {
    if (!previous) return;
    const row = [...list.querySelectorAll(".workspace-viewer-row")].find((el) => el.viewerItem && identity(el.viewerItem) === previous);
    if (row) select(row.viewerItem);
    else { viewer.selected = null; viewer.previewText = null; updateActions(); }
  };
  const updateScope = () => {
    const scope = viewer.focusFolder || viewer.searchFolder;
    $v("viewerSearchScope").disabled = savedMode() || !scope;
    if (savedMode() || !scope) $v("viewerSearchScope").checked = false;
    $v("viewerScopeName").textContent = scope ? `(${scope})` : "";
    $v("viewerScopeName").title = scope || "";
    updateSearchOptionsLabel();
  };
  function updateSearchOptionsLabel() {
    window.wincmuxViewerFilters($v("viewerSearchForm"),{content:$v("viewerContentInput"),scope:$v("viewerSearchScope"),exclude:$v("viewerSearchExclude")},extensionFilter,viewer.focusFolder || viewer.searchFolder);
  }
  const updateFolderBar = () => {
    $v("viewerFolderBar").hidden = viewer.tab !== "files";
    $v("viewerFolderPath").textContent = viewer.focusFolder || "워크스페이스 전체";
    $v("viewerFolderPath").title = $v("viewerFolderPath").textContent;
    $v("viewerFocusFolder").disabled = viewer.tab !== "files" || !viewer.selected?.directory || viewer.selected.relativePath === viewer.focusFolder;
    $v("viewerParentFolder").disabled = !viewer.focusFolder;
    $v("viewerWorkspaceRoot").disabled = !viewer.focusFolder;
    const path = viewer.selected?.relativePath;
    const registered = Boolean(path && savedFolders().includes(path));
    $v("viewerSaveFolder").disabled = viewer.tab !== "files" || !viewer.selected?.directory || !path || registered || savedFolders().length >= 20;
    window.wincmuxFolderSaveState($v("viewerSaveFolder"), path, registered);
    folderPicker.refresh();
    hiddenFolders.refresh();
  };
  const focusFolder = (path) => {
    viewer.focusFolder = path;
    viewer.selected = null;
    viewer.previewText = null;
    viewer.markdownText = null;
    viewer.searchFolder = path || null;
    $v("viewerSearchScope").checked = Boolean(path);
    $v("viewerPreviewTitle").textContent = "파일을 선택하세요";
    $v("viewerPreview").replaceChildren();
    $v("viewerFindBar").hidden = true;
    updateScope();
    updateActions();
    if (viewer.open && viewer.tab === "files") void loadFiles();
  };
  const message = (text) => { $v("viewerMessage").textContent = text; };
  const workspace = () => selectedWorkspace();
  const call = (action, payload = {}) => {
    const ws = workspace();
    if (!ws) throw new Error("워크스페이스를 선택하세요.");
    return window.wincmux.viewerAction(action, ws.path, payload);
  };
  const fullPath = (rel) => rel ? `${workspace().path.replace(/[\\/]$/, "")}\\${rel.replaceAll("/", "\\")}` : workspace().path;
  let refreshWebPreview;
  let nextCompare = null;
  let taskChanges;
  window.addEventListener("focus", () => refreshWebPreview?.());
  void window.__TAURI__.event.listen("wincmux-vite-preview-closed", () => refreshWebPreview?.()).catch(() => {});

  function showWebPreviewCard(body, root, relativePath) {
    const t = window.wincmuxI18n.t;
    const invoke = (command) => window.__TAURI__.core.invoke(command, { root, relativePath });
    const card = document.createElement("section");
    card.className = "vite-preview-card";
    const header = document.createElement("div");
    header.className = "vite-preview-heading";
    const title = document.createElement("h3");
    title.textContent = t("Web preview");
    const state = document.createElement("span");
    state.className = "vite-preview-state";
    state.setAttribute("role", "status");
    header.append(title, state);

    const help = document.createElement("p");
    const launch = document.createElement("button");
    launch.type = "button";
    launch.textContent = t("Open web preview");
    const link = document.createElement("a");
    link.className = "vite-preview-link";
    const address = document.createElement("span");
    const icon = document.createElement("span");
    icon.textContent = "↗";
    icon.setAttribute("aria-hidden", "true");
    link.append(address, icon);
    card.append(header, help, launch, link);
    body.append(card);

    let url = null;
    let pending = false;
    let refreshId = 0;
    function render() {
      card.dataset.running = String(Boolean(url));
      state.textContent = t(url ? "Running" : pending ? "Starting web preview…" : "Not started");
      help.textContent = t(url
        ? "Select the address below to return to the open preview window."
        : "Select Open web preview to start the server and open a separate WinCMux window.");
      launch.hidden = Boolean(url);
      launch.disabled = pending;
      link.hidden = !url;
      address.textContent = url || "";
      if (url) {
        link.href = url;
        link.title = t("Focus the web preview window");
        link.setAttribute("aria-label", link.title + " · " + url);
      } else {
        link.removeAttribute("href");
      }
    }
    async function refresh() {
      if (!card.isConnected || pending) return;
      const id = ++refreshId;
      const current = await invoke("vite_preview_status").catch(() => null);
      if (id !== refreshId || !card.isConnected) return;
      url = current;
      render();
    }
    async function open() {
      if (pending) return;
      refreshId += 1;
      pending = true;
      render();
      try {
        url = await invoke("open_vite_preview");
      } catch (error) {
        if (card.isConnected) showError(error);
      } finally {
        pending = false;
        if (card.isConnected) {
          render();
          void refresh();
        }
      }
    }
    launch.addEventListener("click", open);
    link.addEventListener("click", event => { event.preventDefault(); void open(); });
    refreshWebPreview = refresh;
    render();
    void refresh();
  }

  const showError = (error) => {
    message(String(error?.message ?? error));
    window.wincmuxToast.show(error, "error");
  };

  function copyFile(path) {
    viewer.copied = path;
    message("대상 폴더를 선택한 뒤 '여기에 붙여넣기'를 누르세요.");
    updateActions();
  }
  async function pasteFile(path) {
    const result = await call("viewer-copy", { sourcePath: viewer.copied, destinationPath: path });
    message(`복사 완료: ${result.relativePath}`);
    if (viewer.tab === "files") await loadFiles();
  }
  async function downloadFile(path) {
    const result = await call("viewer-download", { relativePath: path, language: window.wincmuxI18n.language });
    if (!result.cancelled) message(`다운로드 완료: ${result.path}`);
  }

  const previewLineLimit = 5000;
  // Splits only the displayed head of a large file instead of the whole (up to 64MB) text.
  function firstLines(value, limit = previewLineLimit) {
    let cut = -1;
    for (let count = 0; count < limit; count++) {
      cut = value.indexOf("\n", cut + 1);
      if (cut < 0) break;
    }
    const head = cut < 0 ? value : value.slice(0, value[cut - 1] === "\r" ? cut - 1 : cut);
    const lines = head.replace(/\r\n?/g, "\n").split("\n");
    return { lines: lines.length > limit ? lines.slice(0, limit) : lines, more: cut >= 0 || lines.length > limit };
  }

  function renderDiff(body, value) {
    if (!value) { body.textContent = "표시할 diff가 없습니다."; return; }
    const { lines, more } = firstLines(value);
    const fragment = document.createDocumentFragment();
    const diff = document.createElement("div");
    diff.className = "workspace-viewer-diff";
    for (const line of lines) {
      const row = document.createElement("div");
      row.className = "workspace-viewer-diff-line";
      if (line.startsWith("+") && !line.startsWith("+++")) row.classList.add("added");
      else if (line.startsWith("-") && !line.startsWith("---")) row.classList.add("removed");
      else if (line.startsWith("@@")) row.classList.add("hunk");
      else if (/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode)/.test(line)) row.classList.add("meta");
      const text = document.createElement("span");
      text.textContent = line || " ";
      row.append(text);
      fragment.append(row);
    }
    diff.append(fragment);
    body.append(diff);
    if (more) {
      const note = document.createElement("div");
      note.className = "workspace-viewer-note";
      note.textContent = "처음 5,000줄만 표시합니다.";
      body.append(note);
    }
  }

  const { paintCode, findInPreview } = window.wincmuxViewerFind(viewer, () => {
    if (viewer.markdownText === null || viewer.markdownSource) return false;
    showMarkdownPreview(true);
    return true;
  });

  // Lines whose tokens did not change are not repainted (a live refresh repaints only edited lines).
  const sameTokens = (a, b) => a === b || Boolean(a && b && a.length === b.length && a.every((token, index) =>
    token.text === b[index].text && String(token.classes) === String(b[index].classes)));

  function highlightCode(path, entries) {
    const request = ++viewer.highlightGeneration;
    const source = entries.map((entry) => entry.text).join("\n");
    window.wincmuxViewerHighlighter.highlight(source, path, $v("viewerLanguageSelect").value || null).then(({ language, lines }) => {
      if (request !== viewer.highlightGeneration || viewer.codeLines !== entries) return;
      $v("viewerLanguageSelect").options[0].textContent = `언어 자동 · ${language || "일반 텍스트"}`;
      $v("viewerLanguageSelect").title = language ? `자동 감지: ${language} · 내장 강조` : "자동 감지: 일반 텍스트";
      const repaint = [];
      for (const [index, entry] of entries.entries()) {
        const before = entry.tokens;
        entry.tokens = lines?.[index] || null;
        if (!sameTokens(before, entry.tokens)) repaint.push(entry);
      }
      // Paint visible lines first, then the rest in frame-sized chunks so a 5,000-line file stays responsive.
      const view = entries[0]?.row.parentElement?.parentElement;
      const first = view ? Math.max(0, Math.floor(view.scrollTop / Math.max(1, entries[0].row.offsetHeight || 18)) - 20) : 0;
      const ordered = first ? [...repaint.filter((entry) => entry.line > first), ...repaint.filter((entry) => entry.line <= first)] : repaint;
      const paintChunk = (start) => {
        if (request !== viewer.highlightGeneration || viewer.codeLines !== entries) return;
        const current = viewer.findMatches[viewer.findIndex];
        const end = Math.min(ordered.length, start + 300);
        for (let index = start; index < end; index++) {
          const entry = ordered[index];
          const active = current?.entry === entry ? { start: current.start, length: current.length } : undefined;
          paintCode(entry.code, entry.text, entry.tokens, active);
        }
        if (end < ordered.length) requestAnimationFrame(() => paintChunk(end));
      };
      paintChunk(0);
    }).catch((error) => {
      if (request !== viewer.highlightGeneration) return;
      $v("viewerLanguageSelect").options[0].textContent = "언어 자동 · 강조 불가";
      $v("viewerLanguageSelect").title = `내장 언어 강조를 불러오지 못했습니다: ${String(error?.message ?? error)}`;
      message("언어 강조 모듈을 불러오지 못했습니다. 앱을 업데이트하거나 다시 설치하세요.");
    });
  }

  // Clone one prepared row: cheaper than building three elements per line. Tokens are painted later.
  const codeRowTemplate = document.createElement("div");
  codeRowTemplate.className = "workspace-viewer-code-line";
  codeRowTemplate.append(Object.assign(document.createElement("span"), { className: "workspace-viewer-line-number" }), Object.assign(document.createElement("span"), { className: "workspace-viewer-code-text" }));
  function appendCodeRows(parent, entries, lines, from, line) {
    for (let index = from; index < lines.length; index++) {
      const text = lines[index];
      const row = codeRowTemplate.cloneNode(true);
      if (line === index + 1) row.classList.add("target");
      row.firstChild.textContent = String(index + 1);
      const code = row.lastChild;
      code.textContent = text || " ";
      parent.append(row);
      entries.push({ row, code, text, line: index + 1, tokens: null, lower: null });
    }
  }
  const codeLimitNote = () => Object.assign(document.createElement("div"), { className: "workspace-viewer-note", textContent: "처음 5,000줄만 표시합니다." });

  // Live refresh of the shown code: only edited, added or removed lines change, so scroll position,
  // focus and unchanged rows stay as they are; the current find match is kept and not scrolled to.
  function updateCodeInPlace(value) {
    const entries = viewer.codeLines;
    const codeView = entries[0]?.row.parentElement;
    if (!codeView?.isConnected) return false;
    const { lines, more } = firstLines(value);
    const active = viewer.findMatches[viewer.findIndex];
    const keep = active ? { line: active.line, start: active.start } : null;
    const shared = Math.min(lines.length, entries.length);
    for (let index = 0; index < shared; index++) {
      const entry = entries[index];
      if (entry.text === lines[index]) continue;
      entry.text = lines[index];
      entry.lower = null;
      entry.tokens = null;
      entry.code.textContent = lines[index] || " ";
    }
    if (lines.length < entries.length) {
      if (keep?.line > lines.length) viewer.findIndex = -1;
      for (const entry of entries.splice(lines.length)) entry.row.remove();
    } else if (lines.length > entries.length) {
      const fragment = document.createDocumentFragment();
      appendCodeRows(fragment, entries, lines, entries.length, viewer.selected?.line);
      codeView.append(fragment);
    }
    const note = codeView.nextElementSibling?.classList.contains("workspace-viewer-note") ? codeView.nextElementSibling : null;
    if (more && !note) codeView.after(codeLimitNote());
    else if (!more && note) note.remove();
    if ($v("viewerFindInput").value || viewer.findMatches.length) findInPreview(keep?.line, { scroll: false, start: keep?.start });
    highlightCode(viewer.selected?.relativePath, entries);
    return true;
  }

  function renderCode(body, value, line, preserveFind = false) {
    const codeView = document.createElement("div");
    codeView.className = "workspace-viewer-code";
    viewer.codeLines = [];
    const fragment = document.createDocumentFragment();
    const { lines, more } = firstLines(value);
    const entries = viewer.codeLines;
    const path = viewer.selected?.relativePath;
    appendCodeRows(fragment, entries, lines, 0, line);
    codeView.append(fragment);
    body.append(codeView);
    if (more) body.append(codeLimitNote());
    $v("viewerFindBar").hidden = false;
    $v("viewerLanguageSelect").hidden = false;
    $v("viewerLanguageSearchBtn").hidden = false;
    if (!preserveFind) $v("viewerFindInput").value = viewer.tab === "files" && line ? $v("viewerContentInput").value.trim() : "";
    findInPreview(line);
    if (line && !viewer.findMatches.length) viewer.codeLines[line - 1]?.row.scrollIntoView({ block: "center" });
    highlightCode(path, entries);
  }

  function addAgentEditor(body, item, content) {
    if (viewer.tab !== "agents" || !item?.editable) return;
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "편집";
    // The content belongs to the workspace and view that are current now, not at save time.
    const { id: workspaceId, path: root } = workspace();
    const generation = viewer.generation;
    // Outlives the editor, so reopening a file cannot start a second write while one is running.
    const pending = addAgentEditor.pending ??= new Set();
    const key = JSON.stringify([root, item.relativePath]);
    // Keep drafts in this window only, across preview replacement and workspace switches.
    const drafts = addAgentEditor.drafts ??= new Map();
    const draftKey = JSON.stringify([workspaceId, root, item.relativePath]);
    if (drafts.has(draftKey)) edit.textContent = "이어서 편집";
    edit.addEventListener("click", () => {
      const editor = document.createElement("textarea");
      editor.className = "workspace-viewer-agent-editor";
      editor.ariaLabel = item.relativePath;
      editor.value = content;
      const initial = editor.value;
      const draft = drafts.get(draftKey);
      const conflict = draft && draft.original !== content;
      if (draft) editor.value = draft.value;
      editor.addEventListener("input", () => {
        if (editor.value === initial && !conflict) drafts.delete(draftKey);
        else drafts.set(draftKey, { original: draft?.original ?? content, value: editor.value });
      });
      const save = document.createElement("button");
      save.type = "button";
      save.textContent = "저장";
      save.title = "저장 (Ctrl+S)";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "취소";
      if (conflict) {
        editor.readOnly = save.disabled = true;
        message("원본 파일이 변경되었습니다. 초안을 복사한 뒤 취소하세요.");
      }
      let busy = false;
      const current = () => editor.isConnected && viewer.generation === generation && workspace()?.id === workspaceId;
      const close = () => { select(item); item.element?.focus(); };
      // A textarea reports LF only. Unchanged leading and trailing lines keep their own line endings.
      const restoreLineEndings = (value) => {
        const parts = content.split(/(\r\n|\r|\n)/);
        const before = parts.filter((_, index) => index % 2 === 0);
        const endings = parts.filter((_, index) => index % 2 === 1);
        const count = (ending) => endings.filter((entry) => entry === ending).length;
        const common = ["\r\n", "\n", "\r"].sort((a, b) => count(b) - count(a))[0];
        const lines = value.split("\n");
        let head = 0, tail = 0;
        while (head < lines.length && lines[head] === before[head]) head++;
        while (tail < lines.length - head && tail < before.length - head && lines[lines.length - 1 - tail] === before[before.length - 1 - tail]) tail++;
        const shift = before.length - lines.length;
        return lines.map((line, index) => {
          if (index === lines.length - 1) return line;
          const from = index >= lines.length - tail ? index + shift : index < Math.max(head, before.length - tail) ? index : -1;
          return line + (endings[from] ?? common);
        }).join("");
      };
      const submit = async () => {
        if (busy || conflict || !current()) return;
        if (pending.has(key)) { message("이 파일은 이미 저장 중입니다."); return; }
        const submitted = drafts.get(draftKey);
        busy = true;
        pending.add(key);
        save.disabled = cancel.disabled = editor.readOnly = true;
        try {
          await window.wincmux.agentAssetWrite(root, item.relativePath, restoreLineEndings(editor.value));
          if (drafts.get(draftKey) === submitted) drafts.delete(draftKey);
          // A reply that arrives after the view changed must not replace what is shown now.
          if (current()) { message("Agent 파일을 저장했습니다."); close(); }
        } catch (error) {
          busy = false;
          save.disabled = cancel.disabled = editor.readOnly = false;
          showError(current() ? error : `${item.relativePath}: ${String(error?.message ?? error)}`);
        } finally { pending.delete(key); }
      };
      save.addEventListener("click", submit);
      cancel.addEventListener("click", async () => {
        if (busy || !current()) return;
        busy = true;
        const discard = editor.value === initial || await window.confirm("저장하지 않은 변경 사항을 버릴까요?");
        busy = false;
        if (discard && current()) {
          drafts.delete(draftKey);
          close();
        }
      });
      editor.addEventListener("keydown", (event) => {
        // Viewer shortcuts such as Alt+Arrow would replace the editor and lose the draft.
        event.stopPropagation();
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.code !== "KeyS") return;
        event.preventDefault();
        if (!event.repeat && !event.isComposing) void submit();
      });
      $v("viewerMarkdownToggle").hidden = true;
      // Find and language controls would redraw the preview over the editor.
      $v("viewerFindBar").hidden = true;
      $v("viewerLanguageSelect").hidden = true;
      $v("viewerLanguageSearchBtn").hidden = true;
      $v("viewerLanguageSearch").hidden = true;
      body.replaceChildren(editor, save, cancel);
      editor.focus();
    });
    body.prepend(edit);
  }

  function showMarkdownPreview(source) {
    const body = $v("viewerPreview");
    body.replaceChildren();
    viewer.markdownSource = source;
    $v("viewerMarkdownToggle").textContent = source ? "문서 보기" : "원문 보기";
    if (source) renderCode(body, viewer.markdownText, viewer.selected?.line, true);
    else {
      viewer.codeLines = [];
      $v("viewerLanguageSelect").hidden = true;
      $v("viewerLanguageSearchBtn").hidden = true;
      $v("viewerLanguageSearch").hidden = true;
      viewer.findMatches = [];
      viewer.findIndex = -1;
      $v("viewerFindCount").textContent = "0/0";
      $v("viewerFindBar").hidden = false;
      window.wincmuxViewerMarkdown.render(body, viewer.markdownText);
    }
    addAgentEditor(body, viewer.selected, viewer.markdownText);
  }

  const showFileEdit = window.wincmuxViewerEditor($v("viewerMarkdownToggle"), () => {
    const item = viewer.selected;
    const owner = viewer.previewOwner;
    if (!owner || !item || viewer.tab !== "files" || viewer.previewKind !== "text" || viewer.previewText == null) return;
    const path = item.relativePath;
    const valid = () => workspace()?.id === owner.id && workspace()?.path === owner.path;
    if (!valid()) return;
    return {
      path, text: viewer.previewText, title: fullPath(path), valid,
      request: ({op, original, text}) => window.wincmux.viewerAction(
        op === "save" ? "viewer-save-text" : "viewer-preview", owner.path,
        {relativePath: path, original, text}),
      refresh: () => {
        if (viewer.open && viewer.tab === "files" && viewer.selected?.relativePath === path)
          select(viewer.selected);
      }
    };
  });
  function updateActions() {
    const selected = viewer.selected;
    showFileEdit(viewer.tab === "files" && !!selected && viewer.previewKind === "text" && viewer.previewText != null);
    updateFolderBar();
    const path = selected ? fullPath(selected.relativePath) : "";
    $v("viewerPreviewTitle").title = path;
    $v("viewerCopyPathText").textContent = path;
    $v("viewerCopyOptions").disabled = !selected;
    if (!selected) $v("viewerCopyMenu").hidePopover();
    $v("viewerCopyPath").disabled = !selected;
    $v("viewerDownload").disabled = !selected || selected.directory;
    $v("viewerCopyContent").disabled = viewer.previewText == null;
    $v("viewerCopyFile").disabled = !selected || selected.directory;
    $v("viewerPasteFile").disabled = !viewer.copied || !selected?.directory;
    const rows = navRows().items;
    const index = rows.findIndex((row) => row.viewerItem === selected);
    $v("viewerPrevious").disabled = index <= 0;
    $v("viewerNext").disabled = index < 0 || index >= rows.length - 1;
  }

  function navigate(delta) {
    const rows = navRows().items;
    const index = rows.findIndex((row) => row.viewerItem === viewer.selected);
    const next = rows[index + delta];
    if (next) { select(next.viewerItem); next.focus(); next.scrollIntoView({ block: "nearest" }); }
  }

  // VS Code-style list keys: arrows move and preview (deferred), Right/Left expand, enter or leave folders,
  // Home/End jump, and typed letters find a row by name. Enter/Space keep the native button click.
  let typeahead = { text: "", at: 0 };
  const parentRow = (row) => {
    const owner = row.parentElement?.closest("[data-viewer-children]")?.viewerOwner;
    if (owner) return owner;
    const root = activeList().querySelector(":scope > .workspace-viewer-root");
    return root && root !== row ? root : null;
  };
  function focusRow(row) {
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (row.viewerItem && row.viewerItem !== viewer.selected) select(row.viewerItem, { defer: true });
  }
  function onListKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { rows } = navRows();
    if (!rows.length) return;
    const current = event.target.closest?.(navSelector);
    const from = current && rows.includes(current) ? current : viewer.selected?.element;
    const index = rows.indexOf(from);
    const expandedState = from?.getAttribute("aria-expanded");
    let target = null;
    if (event.key === "ArrowDown") target = rows[index < 0 ? 0 : Math.min(rows.length - 1, index + 1)];
    else if (event.key === "ArrowUp") target = rows[index < 0 ? 0 : Math.max(0, index - 1)];
    else if (event.key === "Home") target = rows[0];
    else if (event.key === "End") target = rows[rows.length - 1];
    else if (event.key === "ArrowRight") {
      if (!from?.viewerToggle) return;
      if (expandedState === "false") from.viewerToggle(true);
      else if (rows[index + 1] && parentRow(rows[index + 1]) === from) target = rows[index + 1];
      else { event.preventDefault(); return; }
    } else if (event.key === "ArrowLeft") {
      if (!from) return;
      if (from.viewerToggle && expandedState === "true") from.viewerToggle(false);
      else target = parentRow(from);
    } else if (event.key.length === 1 && event.key !== " ") {
      const now = Date.now();
      typeahead = { text: (now - typeahead.at < 700 ? typeahead.text : "") + event.key.toLocaleLowerCase(), at: now };
      const label = (row) => (row.viewerItem?.name || row.textContent || "").trim().toLocaleLowerCase();
      const start = typeahead.text.length > 1 ? Math.max(index, 0) : index + 1;
      target = [...rows.slice(start), ...rows.slice(0, start)].find((row) => label(row).startsWith(typeahead.text));
      if (!target) return;
    } else return;
    event.preventDefault();
    event.stopPropagation();
    focusRow(target);
  }

  function select(item, options = {}) {
    ++viewer.generation;
    const owner = workspace();
    viewer.previewOwner = owner && {id: owner.id, path: owner.path};
    $v("viewerCopyMenu").hidePopover();
    viewer.selected = item;
    viewer.previewText = null;
    viewer.previewKind = null;
    viewer.markdownText = null;
    $v("viewerLanguageSelect").value = "";
    $v("viewerLanguageSelect").options[0].textContent = "언어 자동 · 확인 중";
    $v("viewerLanguageSelect").hidden = true;
    $v("viewerLanguageSearchBtn").hidden = true;
    $v("viewerLanguageSearch").hidden = true;
    viewer.codeLines = [];
    viewer.findMatches = [];
    viewer.findIndex = -1;
    $v("viewerFindBar").hidden = true;
    $v("viewerMarkdownToggle").hidden = true;
    $v("viewerPreviewTitle").textContent = [item.relativePath || workspace()?.path, ({staged:"스테이징됨",unstaged:"작업 트리",untracked:"추적되지 않음"})[item.section]].filter(Boolean).join(" · ");
    $v("viewerPreview").replaceChildren();
    $v("viewerPreview").removeAttribute("aria-busy");
    if (viewer.selectedElement !== item.element) {
      viewer.selectedElement?.classList.remove("selected");
      viewer.selectedElement?.removeAttribute("aria-selected");
      viewer.selectedElement?.removeAttribute("aria-current");
    }
    viewer.selectedElement = item.element || null;
    item.element?.classList.add("selected");
    item.element?.setAttribute(item.element.getAttribute("role") === "treeitem" ? "aria-selected" : "aria-current", "true");
    if (viewer.tab === "files" && item.directory) { viewer.searchFolder = item.relativePath || null; updateScope(); }
    updateActions();
    if (item.directory) {
      $v("viewerPreview").textContent = "폴더를 펼쳐 파일을 선택하세요.";
      return;
    }
    const generation = viewer.generation;
    const loading = document.createElement("div");
    loading.className = "viewer-preview-loading";
    loading.setAttribute("role", "status");
    loading.textContent = "미리보기 불러오는 중…";
    $v("viewerPreview").append(loading);
    $v("viewerPreview").setAttribute("aria-busy", "true");
    // Arrow-key browsing shows the selection and loading state now but waits briefly before reading,
    // so passing over files does not queue one read per row. Older replies are dropped by generation.
    const start = () => {
      if (generation !== viewer.generation || !viewer.open) return;
      try { return viewer.tab === "git"
        ? (item.section === "untracked" ? call("viewer-preview", { relativePath: item.relativePath, maxPreviewBytes: maxPreviewBytes() }) : call("viewer-git-diff", { relativePath: item.relativePath, section: item.section }))
        : agentTab() ? window.wincmux.agentAssetRead(workspace().path, item.relativePath).then((result) => ({ kind: "text", text: result.content ?? "" }))
        : call("viewer-preview", { relativePath: item.relativePath, dataView: !item.line && !options.raw, ...options.data, maxPreviewBytes: maxPreviewBytes() });
      } catch (error) { return Promise.reject(error); }
    };
    const task = options.defer
      ? new Promise((resolve) => setTimeout(resolve, 120)).then(start)
      : start();
    Promise.resolve(task).then((result) => {
      if (!result) return;
      if (generation !== viewer.generation || !viewer.open) return;
      const body = $v("viewerPreview");
      body.removeAttribute("aria-busy");
      body.replaceChildren();
      if (result.kind === "data") {
        window.wincmuxDataViewer(body, result, options.data || {}, (data, raw) => {
          if (viewer.generation === generation && viewer.open) select(item, {data, raw});
        });
      } else if (result.kind === "image") {
        window.wincmuxViewerMedia.image(body, result.dataUrl, item.relativePath);
      } else if (result.kind === "pdf") {
        window.wincmuxViewerMedia.pdf(body, result.dataUrl);
      } else if (result.kind === "html") {
        viewer.previewText = result.text;
        if (result.vitePreview && viewer.tab === "files") {
          showWebPreviewCard(body, workspace().path, item.relativePath);
        } else {
          window.wincmuxViewerMedia.html(body, result.text);
        }
      } else if (result.kind === "text") {
        if (viewer.tab === "git" && item.section !== "untracked") {
          renderDiff(body, result.text);
        } else if (/\.mdx?$/i.test(item.relativePath)) {
          viewer.markdownText = result.text;
          $v("viewerMarkdownToggle").hidden = false;
          showMarkdownPreview(Boolean(item.line));
        } else {
          renderCode(body, result.text, item.line);
        }
        if (viewer.markdownText === null) addAgentEditor(body, item, result.text);
        viewer.previewText = result.text;
      } else {
        if (result.kind === "large") window.wincmuxPreviewSize.explain(body);
        else body.textContent = "이 파일은 미리보기를 지원하지 않습니다.";
      }
      viewer.previewKind = result.kind;
      updateActions();
    }).catch((error) => {
      if (generation !== viewer.generation) return;
      $v("viewerPreview").removeAttribute("aria-busy");
      $v("viewerPreview").textContent = "미리보기를 열 수 없습니다.";
      showError(error);
    });
  }

  // Builds a level in one fragment, then opens remembered subfolders in parallel instead of one by one.
  async function appendItems(container, items, depth, reveal) {
    const visible = hiddenFolders.visible();
    const saved = savedFolderSet();
    const fragment = document.createDocumentFragment();
    const pending = [];
    for (const child of items) {
      if (!visible(child.relativePath, child.directory)) continue;
      fragment.append(makeRow(child, depth, reveal, saved));
      if (child.directory && expanded().has(child.relativePath)) pending.push(child);
    }
    container.append(fragment);
    await Promise.all(pending.map((child) => child.expand()));
  }

  function makeRow(item, depth, reveal, saved = savedFolderSet()) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "workspace-viewer-row";
    button.setAttribute("role", "treeitem");
    button.setAttribute("aria-level", String(depth + (savedMode() ? 1 : 0)));
    if (item.directory) button.classList.toggle("is-saved", saved.has(item.relativePath));
    button.style.paddingLeft = `${8 + depth * 15}px`;
    button.style.setProperty("--tree-depth", String(depth));
    button.classList.add("file-tree-entry");
    button.dataset.kind = item.directory ? "folder" : item.symlink ? "link" : "file";
    button.textContent = item.name;
    if (button.dataset.kind === "file") window.wincmuxFileIcon(button,item.name);
    if (item.directory) button.setAttribute("aria-expanded","false");
    button.title = item.relativePath;
    item.element = button;
    button.viewerItem = item;
    if (item.relativePath === reveal?.relativePath) reveal.row = button;
    hiddenFolders.bind(button, item.relativePath, Boolean(item.directory));
    if (!item.directory) {
      button.addEventListener("click", () => select(item));
      return button;
    }
    const wrap = document.createElement("div");
    const children = document.createElement("div");
    children.setAttribute("role", "group");
    children.dataset.viewerChildren = "";
    children.viewerOwner = button;
    children.hidden = true;
    wrap.append(button, children);
    let isExpanded = false;
    let loading = null;
    let loaded = false;
    // The row stays enabled while reading so keyboard focus is never lost; one read is shared by repeated toggles.
    const setExpanded = (open) => {
      isExpanded = open;
      if (open) expanded().add(item.relativePath); else expanded().delete(item.relativePath);
      button.setAttribute("aria-expanded", String(open));
      children.hidden = !open;
      if (!open || loaded) return Promise.resolve();
      return loading ??= (async () => {
        const wsId = viewer.workspaceId;
        const listGeneration = viewer.listGeneration;
        button.setAttribute("aria-busy", "true");
        children.replaceChildren(treeLoading(`${item.name} 폴더 읽는 중…`));
        children.setAttribute("aria-busy", "true");
        try {
          const result = await listFolder(item.relativePath, reveal);
          if (viewer.workspaceId !== wsId) return;
          children.replaceChildren();
          registerFolder(item.relativePath, children, depth + 1, reveal, listGeneration);
          await appendItems(children, result.items, depth + 1, reveal);
          if (result.truncated) {
            const note = document.createElement("div");
            note.className = "workspace-viewer-note";
            note.textContent = "처음 500개 항목만 표시합니다.";
            children.append(note);
          }
          loaded = true;
        } catch (error) {
          showError(error);
          children.replaceChildren();
          isExpanded = false;
          expanded().delete(item.relativePath);
          children.hidden = true;
        } finally {
          loading = null;
          children.removeAttribute("aria-busy");
          button.removeAttribute("aria-busy");
          button.setAttribute("aria-expanded", String(isExpanded));
        }
      })();
    };
    const toggle = (force = false) => {
      if (!force) select(item);
      return setExpanded(force ? true : !isExpanded);
    };
    button.viewerToggle = (open) => { if (open !== isExpanded) void setExpanded(open); };
    item.expand = () => toggle(true);
    button.addEventListener("click", () => void toggle());
    return wrap;
  }

  async function searchFiles(pattern) {
    viewer.listMode = "search";
    const tree = $v("viewerTree");
    const previous = viewer.selected && identity(viewer.selected);
    const scroll = tree.scrollTop;
    tree.textContent = "파일을 찾는 중…";
    const wsId = viewer.workspaceId;
    const listGeneration = ++viewer.listGeneration;
    try {
      const result = await call("viewer-search", {
        pattern,
        contentQuery: $v("viewerContentInput").value.trim(),
        scopePath: $v("viewerSearchScope").checked ? (viewer.focusFolder || viewer.searchFolder) : "",
        scopePaths: savedMode() ? folderPicker.activePaths() : undefined,
        exclude: $v("viewerSearchExclude").value,
        includeExcluded: true, folderRules: hiddenFolders.searchRules(),
        extensions: extensionFilter.values()
      });
      if (viewer.workspaceId !== wsId || viewer.tab !== "files" || !viewer.open || viewer.listGeneration !== listGeneration) return;
      tree.replaceChildren();
      tree.setAttribute("role", "list");
      const summary = document.createElement("div");
      summary.className = "workspace-viewer-note";
      const visible = hiddenFolders.visible(true);
      const hits = result.items.filter(item => visible(item.relativePath, false));
      summary.replaceChildren(`${hits.length}개 파일 · ${result.scanned.toLocaleString()}개 항목 확인`,result.skippedLarge ? ` · 큰 파일 ${result.skippedLarge}개 제외` : "",result.truncated ? " · 결과 일부만 표시" : "");
      tree.append(summary);
      for (const item of hits) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "workspace-viewer-row workspace-viewer-search-result";
        button.title = item.relativePath;
        const parts = item.relativePath.replaceAll("\\", "/").split("/");
        const name = document.createElement("span");
        name.className = "workspace-viewer-git-name";
        name.textContent = parts.pop();
        window.wincmuxFileIcon(name,name.textContent);
        const directory = document.createElement("span");
        directory.className = "workspace-viewer-git-path";
        directory.textContent = parts.join("/") || ".";
        button.append(name, directory);
        if (item.line) {
          const snippet = document.createElement("span");
          snippet.className = "workspace-viewer-search-snippet";
          const line = document.createElement("strong");
          line.textContent = `${item.line}행 · `;
          const value = item.snippet || "";
          snippet.title = `${item.line}행 · ${value}`;
          const query = $v("viewerContentInput").value.trim();
          const match = value.toLowerCase().indexOf(query.toLowerCase());
          snippet.append(line);
          if (!query || match < 0) snippet.append(document.createTextNode(value));
          else {
            const mark = document.createElement("mark");
            mark.textContent = value.slice(match, match + query.length);
            snippet.append(document.createTextNode(value.slice(0, match)), mark, document.createTextNode(value.slice(match + query.length)));
          }
          button.append(snippet);
        }
        button.viewerItem = { ...item, element: button };
        hiddenFolders.bind(button, item.relativePath, false);
        button.addEventListener("click", () => select(button.viewerItem));
        const resultRow = document.createElement("div");
        resultRow.setAttribute("role", "listitem");
        resultRow.append(button);
        tree.append(resultRow);
      }
      restoreSelection(previous, tree);
      tree.scrollTop = scroll;
      message(result.truncated ? "검색이 500개 결과, 10만 항목 또는 5초 제한에 도달했습니다." : "");
    } catch (error) {
      if (viewer.listGeneration === listGeneration) { tree.replaceChildren(); showError(error); }
    }
  }

  function listFolder(relativePath, reveal) {
    return call("viewer-list", {
      relativePath,
      extensions: extensionFilter.values(),
      includeName: reveal?.next.get(relativePath)
    });
  }

  // ---- Live refresh (files tab only). viewer-live.js probes the shown folders and the selected file and
  // calls back only for those whose stamp changed. Folders are patched by diff; nothing is rebuilt. ----
  // The first update for a newly shown path re-reads it once and diffs: anything created or saved since
  // it was shown appears, and an unchanged folder/file causes no DOM change.
  const liveFolders = new Set();
  // listGeneration is the list render the read started in. A reply from an older render (closed viewer,
  // other tab, re-render) is dropped here, so detached containers are never re-registered. isConnected
  // cannot be used: the root and saved containers register before they are attached.
  function registerFolder(path, container, depth, reveal, listGeneration) {
    if (listGeneration !== viewer.listGeneration) return;
    for (const record of liveFolders) if (record.container === container) liveFolders.delete(record);
    liveFolders.add({ path, container, depth, includeName: reveal?.next.get(path), listGeneration });
  }
  const liveRecordShown = (record) => record.listGeneration === viewer.listGeneration && record.container.isConnected && !record.container.closest("[hidden]");
  function liveSnapshot() {
    const ws = workspace();
    if (!viewer.open || viewer.tab !== "files" || !ws || viewer.workspaceId !== ws.id) return null;
    const key = JSON.stringify([ws.id, viewer.listMode, viewer.focusFolder, savedMode(), savedMode() ? folderPicker.activePaths() : [], extensionFilter.values(), hiddenFolders.searchRules()]);
    const dirs = [];
    if (viewer.listMode === "tree") {
      for (const record of liveFolders) {
        if (!record.container.isConnected || record.listGeneration !== viewer.listGeneration) liveFolders.delete(record);
        else if (!record.container.closest("[hidden]")) dirs.push(record.path);
      }
    }
    const item = viewer.selected;
    // Rust preview kinds: text, html, binary, large, image, pdf. Only plain text is refreshed in place.
    const file = item && !item.directory && viewer.previewKind === "text" ? item.relativePath : null;
    return { key, dirs, file };
  }

  const rowOfNode = (node) => {
    const row = node.classList?.contains("workspace-viewer-row") ? node : node.firstElementChild?.classList?.contains("workspace-viewer-row") ? node.firstElementChild : null;
    return row?.viewerItem && !row.classList.contains("workspace-viewer-root") ? row : null;
  };
  // Reuses existing row nodes by path and kind, inserts new ones and removes missing ones. With no
  // difference it touches nothing; selection, focus, scroll and expanded subfolders are kept.
  function patchFolder(record, result) {
    const { container } = record;
    const existing = new Map();
    const current = [];
    for (const node of container.children) {
      const row = rowOfNode(node);
      if (!row) continue;
      existing.set(`${row.viewerItem.directory ? "d" : "f"}:${row.viewerItem.relativePath}`, node);
      current.push(node);
    }
    const visible = hiddenFolders.visible();
    const saved = savedFolderSet();
    const desired = [];
    const created = [];
    for (const item of result.items) {
      if (!visible(item.relativePath, item.directory)) continue;
      const id = `${item.directory ? "d" : "f"}:${item.relativePath}`;
      let node = existing.get(id);
      if (node) existing.delete(id);
      else { node = makeRow(item, record.depth, undefined, saved); created.push(item); }
      desired.push(node);
    }
    // A truncated listing may omit the selected row (it was included by name); keep it rather than drop it.
    if (result.truncated) {
      for (const [id, node] of existing) if (viewer.selected?.element && node.contains(viewer.selected.element)) { desired.push(node); existing.delete(id); }
    }
    if (!created.length && !existing.size && desired.every((node, index) => node === current[index])) return false;
    const active = document.activeElement;
    let focusIndex = -1;
    for (const node of existing.values()) {
      if (node.contains(active)) focusIndex = current.indexOf(node);
      node.remove();
    }
    const remaining = current.filter((node) => node.parentNode === container);
    const tail = remaining.length ? remaining[remaining.length - 1].nextSibling : container.querySelector(":scope > .workspace-viewer-note");
    let cursor = 0;
    for (const node of desired) {
      if (remaining[cursor] === node) { cursor++; continue; }
      container.insertBefore(node, remaining[cursor] || tail);
      const at = remaining.indexOf(node, cursor);
      if (at >= 0) remaining.splice(at, 1);
    }
    if (focusIndex >= 0) {
      const next = desired[Math.min(focusIndex, desired.length - 1)];
      (next && (rowOfNode(next) || next) || container.closest("[data-viewer-children]")?.viewerOwner)?.focus({ preventScroll: true });
    }
    for (const item of created) if (item.directory && expanded().has(item.relativePath)) void item.expand();
    return true;
  }

  async function liveRefreshFolder(record, valid) {
    const generation = viewer.listGeneration;
    const result = await call("viewer-list", { relativePath: record.path, extensions: extensionFilter.values(), includeName: record.includeName });
    if (!valid() || generation !== viewer.listGeneration || !liveFolders.has(record) || !liveRecordShown(record)) return false;
    return patchFolder(record, result);
  }

  // The selected file is re-read in the background; only a different text is applied, in place.
  async function liveRefreshFile(path, valid) {
    const item = viewer.selected;
    if (!item || item.directory || item.relativePath !== path || viewer.previewKind !== "text") return;
    const generation = viewer.generation;
    const result = await call("viewer-preview", { relativePath: path, maxPreviewBytes: maxPreviewBytes() });
    if (!valid() || generation !== viewer.generation || viewer.selected !== item || viewer.previewKind !== "text") return;
    if (result.kind !== "text" || result.text === viewer.previewText) return;
    const body = $v("viewerPreview");
    if (body.querySelector("textarea")) return;
    viewer.previewText = result.text;
    if (viewer.markdownText !== null) viewer.markdownText = result.text;
    if (viewer.codeLines.length && updateCodeInPlace(result.text)) return;
    if (viewer.markdownText !== null && !viewer.markdownSource) {
      const { scrollTop, scrollLeft } = body;
      showMarkdownPreview(false);
      body.scrollTop = scrollTop;
      body.scrollLeft = scrollLeft;
    }
  }

  // missing: paths the probe reported as gone (null stamp). Their rows/preview stay as shown and are not
  // re-read; the scheduler records the null stamp, so nothing retries until the path reappears.
  // Other read failures are thrown so the scheduler retries; a path deleted between probe and read is
  // reported as missing on that retry.
  async function liveUpdate({ dirs, file, valid, missing = new Set() }) {
    const failures = [];
    const records = [];
    for (const dir of dirs) {
      if (missing.has(dir)) continue;
      for (const record of liveFolders) {
        if (record.path === dir && liveRecordShown(record)) records.push(record);
      }
    }
    let changed = false;
    // A few folders at a time: bounded by the folders the user has open, never the whole tree.
    for (let index = 0; index < records.length; index += 4) {
      const results = await Promise.allSettled(records.slice(index, index + 4).map((record) => liveRefreshFolder(record, valid)));
      for (const result of results) {
        if (result.status === "rejected") failures.push(result.reason);
        else if (result.value) changed = true;
      }
      if (!valid()) return;
    }
    if (changed) updateActions();
    if (file !== null && !missing.has(file)) await liveRefreshFile(file, valid).catch((error) => failures.push(error));
    // Deleted or unreadable paths keep what is shown; throwing makes the scheduler retry later.
    if (failures.length) throw failures[0];
  }

  let live = null;
  const liveControl = () => live ??= window.wincmuxViewerLive?.({
    remote: false,
    snapshot: liveSnapshot,
    probe: (paths) => call("viewer-probe", { paths }),
    update: liveUpdate
  }) ?? null;

  async function loadFiles(reveal) {
    const ws = workspace();
    if (!ws) { message("워크스페이스를 선택하세요."); return; }
    const pattern = $v("viewerSearchInput").value.trim();
    if (savedMode() && !folderPicker.activePaths().length) { $v("viewerTree").textContent = "등록한 폴더가 없습니다. 전체 폴더에서 폴더를 선택해 등록하세요."; return; }
    if (pattern || $v("viewerContentInput").value.trim()) { await searchFiles(pattern); return; }
    viewer.listMode = "tree";
    const tree = $v("viewerTree");
    const previous = viewer.selected && identity(viewer.selected);
    const scroll = tree.scrollTop;
    tree.setAttribute("role", "tree");
    tree.replaceChildren();
    tree.append(treeLoading("폴더를 읽는 중…"));
    tree.setAttribute("aria-busy", "true");
    const wsId = ws.id;
    const listGeneration = ++viewer.listGeneration;
    try {
      const folder = viewer.focusFolder;
      const result = savedMode() ? null : await listFolder(folder, reveal);
      if (viewer.workspaceId !== wsId || !viewer.open || viewer.tab !== "files" || viewer.listGeneration !== listGeneration) return;
      tree.removeAttribute("aria-busy");
      tree.replaceChildren();
      const visible = hiddenFolders.visible();
      // Rows become clickable before remembered subfolders finish loading. If the user selects
      // something in that window, keep their choice instead of restoring the pre-refresh selection.
      const selectionGeneration = viewer.generation;
      const restoreIfUntouched = () => { if (viewer.generation === selectionGeneration) restoreSelection(previous, tree); };
      if (savedMode()) {
        const paths = folderPicker.activePaths().filter(path => visible(path));
        if (!paths.length) tree.textContent = "선택한 폴더가 모두 숨겨져 있습니다.";
        // Every heading renders at once; only open groups are read (in parallel), collapsed ones on first open.
        const fragment = document.createDocumentFragment();
        const reads = [];
        for (const path of paths) {
          const group = document.createElement("div");
          group.className = "workspace-viewer-saved-group";
          const heading = document.createElement("div");
          heading.className = "workspace-viewer-saved-heading";
          const children = document.createElement("div");
          children.className = "workspace-viewer-saved-children";
          children.setAttribute("role", "group");
          children.hidden = collapsedSaved().has(path);
          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.className = "viewer-saved-toggle";
          toggle.setAttribute("role", "treeitem");
          toggle.setAttribute("aria-level", "1");
          hiddenFolders.bind(toggle, path);
          toggle.title = path;
          toggle.setAttribute("aria-expanded", String(!children.hidden));
          const groupReveal = reveal?.savedRoot === path ? reveal : undefined;
          if (groupReveal?.relativePath === path) {
            toggle.viewerItem = { directory: true, relativePath: path, element: toggle };
            groupReveal.row = toggle;
          }
          children.dataset.viewerChildren = "";
          children.viewerOwner = toggle;
          const updateToggle = () => { toggle.textContent = `${children.hidden ? "▸" : "▾"} 📁 ${path}`; };
          updateToggle();
          let read = null;
          const readGroup = () => read ??= (async () => {
            children.replaceChildren(treeLoading(`${path} 폴더 읽는 중…`));
            children.setAttribute("aria-busy", "true");
            try {
              const result = await listFolder(path, groupReveal);
              if (viewer.listGeneration !== listGeneration) return;
              children.replaceChildren();
              registerFolder(path, children, 1, groupReveal, listGeneration);
              await appendItems(children, result.items, 1, groupReveal);
            } catch { children.replaceChildren(Object.assign(document.createElement("div"), { className: "workspace-viewer-note", textContent: "폴더를 읽을 수 없습니다." })); }
            finally { children.removeAttribute("aria-busy"); }
          })();
          const setGroupOpen = (open) => {
            children.hidden = !open;
            if (open) collapsedSaved().delete(path); else collapsedSaved().add(path);
            toggle.setAttribute("aria-expanded", String(open));
            updateToggle();
            if (open) void readGroup();
          };
          toggle.viewerToggle = (open) => { if (open === children.hidden) setGroupOpen(open); };
          toggle.addEventListener("click", () => setGroupOpen(children.hidden));
          const remove = document.createElement("button");
          remove.type = "button";
          remove.className = "viewer-saved-remove";
          remove.textContent = "해제";
          remove.title = `${path} 등록 해제`;
          remove.setAttribute("aria-label", remove.title);
          remove.addEventListener("click", () => {
            saveFolders(savedFolders().filter(value => value !== path));
            collapsedSaved().delete(path);
            folderPicker.refresh();
            showSavedFolderFeedback(`${path} 등록을 해제했습니다.`);
            updateFolderBar();
            void loadFiles();
          });
          heading.append(toggle, remove);
          group.append(heading, children);
          fragment.append(group);
          if (!children.hidden) reads.push(readGroup());
        }
        tree.append(fragment);
        await Promise.all(reads);
        if (viewer.listGeneration !== listGeneration) return;
        restoreIfUntouched();
        tree.scrollTop = scroll;
        return;
      }
      const root = { name: folder ? folder.split("/").pop() : ws.name || ws.path, relativePath: folder, directory: true };
      const rootRow = document.createElement("button");
      rootRow.className = "workspace-viewer-row workspace-viewer-root";
      rootRow.classList.add("file-tree-entry");
      rootRow.dataset.kind = "folder";
      rootRow.textContent = root.name;
      hiddenFolders.bind(rootRow, folder);
      root.element = rootRow;
      rootRow.viewerItem = root;
      if (root.relativePath === reveal?.relativePath) reveal.row = rootRow;
      rootRow.type = "button";
      rootRow.addEventListener("click", () => select(root));
      tree.append(rootRow);
      registerFolder(folder, tree, 1, reveal, listGeneration);
      await appendItems(tree, result.items, 1, reveal);
      if (viewer.listGeneration !== listGeneration) return;
      restoreIfUntouched();
      tree.scrollTop = scroll;
      if (result.truncated) message("루트의 처음 500개 항목만 표시합니다.");
    } catch (error) { tree.removeAttribute("aria-busy"); tree.replaceChildren(); showError(error); }
  }

  async function loadGit() {
    const list = $v("viewerGitList");
    const previous = viewer.selected && identity(viewer.selected);
    const scroll = list.scrollTop;
    list.textContent = "Git 상태를 읽는 중…";
    $v("viewerGitPrevPage").disabled = true;
    $v("viewerGitNextPage").disabled = true;
    const wsId = viewer.workspaceId;
    const listGeneration = ++viewer.listGeneration;
    try {
      const page = viewer.gitPage;
      const result = await call("viewer-git-status", { page });
      if (viewer.workspaceId !== wsId || !viewer.open || viewer.tab !== "git" || viewer.listGeneration !== listGeneration) return;
      list.replaceChildren();
      const header = document.createElement("div");
      header.className = "workspace-viewer-note";
      header.replaceChildren(`${result.branch || "(detached)"} · ${page + 1}페이지 · ${result.items.length}개 표시`,result.hasMore ? " · 다음 페이지 있음" : "");
      list.append(header);
      $v("viewerGitPageLabel").textContent = `${page + 1}페이지`;
      $v("viewerGitPrevPage").disabled = page === 0;
      $v("viewerGitNextPage").disabled = !result.hasMore;
      if (!result.items.length) {
        const empty = document.createElement("div");
        empty.className = "workspace-viewer-note";
        empty.textContent = "변경된 파일이 없습니다.";
        list.append(empty);
      }
      for (const section of ["staged", "unstaged", "untracked"]) {
        const sectionItems = result.items.filter((item) => item.section === section);
        const sectionHeader = document.createElement("div");
        sectionHeader.className = "workspace-viewer-section-title";
        sectionHeader.textContent = `${{ staged: "스테이징됨", unstaged: "스테이징 전", untracked: "추적되지 않음" }[section]} (${sectionItems.length})`;
        list.append(sectionHeader);
        for (const item of sectionItems) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "workspace-viewer-row workspace-viewer-git-row";
        const statusLabel = section === "untracked" ? "새 파일" : item.status.includes("D") ? "삭제" : item.status.includes("R") ? "이름 변경" : item.status.includes("A") ? "추가" : "수정";
        const status = document.createElement("span");
        status.className = `workspace-viewer-git-status ${item.status.includes("D") ? "deleted" : section === "untracked" || item.status.includes("A") ? "added" : "modified"}`;
        status.textContent = statusLabel;
        const parts = item.relativePath.replaceAll("\\", "/").split("/");
        const name = document.createElement("span");
        name.className = "workspace-viewer-git-name";
        name.textContent = parts.pop();
        const directory = document.createElement("span");
        directory.className = "workspace-viewer-git-path";
        directory.textContent = parts.join("/") || ".";
        button.append(status, name, directory);
        button.title = item.relativePath;
        button.viewerItem = { ...item, directory: false, element: button };
        button.addEventListener("click", () => select(button.viewerItem));
        list.append(button);
        }
      }
      restoreSelection(previous, list);
      list.scrollTop = scroll;
    } catch (error) { if (viewer.listGeneration === listGeneration) { list.replaceChildren(); showError(error); } }
  }

  function changeGitPage(delta) {
    viewer.gitPage = Math.max(0, Math.min(999, viewer.gitPage + delta));
    viewer.selected = null;
    viewer.previewText = null;
    viewer.markdownText = null;
    ++viewer.generation;
    $v("viewerPreviewTitle").textContent = "파일을 선택하세요";
    $v("viewerPreview").replaceChildren();
    $v("viewerFindBar").hidden = true;
    $v("viewerMarkdownToggle").hidden = true;
    $v("viewerLanguageSelect").hidden = true;
    $v("viewerLanguageSearchBtn").hidden = true;
    $v("viewerLanguageSearch").hidden = true;
    updateActions();
    void loadGit();
  }

  async function loadAgents() {
    const list = $v("viewerAgentList");
    const previous = viewer.selected && identity(viewer.selected);
    const scroll = list.scrollTop;
    list.textContent = `${agentProvider()?.label || "Agent"} 파일을 찾는 중…`;
    const wsId = viewer.workspaceId;
    const listGeneration = ++viewer.listGeneration;
    try {
      const result = await window.wincmux.agentAssetsScan(workspace().path);
      if (viewer.workspaceId !== wsId || !agentTab() || !viewer.open || viewer.listGeneration !== listGeneration) return;
      list.replaceChildren();
      const provider = agentProvider();
      const items = (result.items || []).filter((item) => item.exists && (!provider || item.providers?.includes(provider.asset) || (item.providers?.includes("shared") && item.category === "mcp")));
      const summary = document.createElement("div");
      summary.className = "workspace-viewer-note";
      summary.textContent = `${provider?.label ?? "에이전트"} 관련 파일 ${items.length}개`;
      list.append(summary);
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "workspace-viewer-note";
        empty.textContent = "관련 파일이 없습니다.";
        list.append(empty);
      }
      const groups = new Map();
      for (const item of items) {
        const parts = item.relativePath.replaceAll("\\", "/").split("/");
        const group = parts.length > 1 ? parts[0] : "";
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(item);
      }
      const groupNames = [...groups.keys()].sort((a, b) => !a ? -1 : !b ? 1 : a.localeCompare(b));
      for (const group of groupNames) {
        const groupItems = groups.get(group).sort((a, b) => a.relativePath.localeCompare(b.relativePath));
        const section = document.createElement("section");
        section.className = "workspace-viewer-agent-group";
        const header = document.createElement("button");
        header.type = "button";
        header.className = "workspace-viewer-agent-group-toggle";
        const glyph = document.createElement("span");
        glyph.className = "viewer-agent-folder-icon";
        glyph.innerHTML = paneIcon.folder;
        glyph.setAttribute("aria-hidden", "true");
        const groupLabel = document.createElement("span");
        groupLabel.className = "workspace-viewer-git-name";
        groupLabel.textContent = group || "워크스페이스 루트";
        const count = document.createElement("span");
        count.className = "viewer-agent-file-count";
        count.textContent = groupItems.length;
        header.append(glyph, groupLabel, count);
        const children = document.createElement("div");
        children.className = "workspace-viewer-agent-group-items";
        const setOpen = (open) => {
          children.hidden = !open;
          header.setAttribute("aria-expanded", String(open));
          if (open) collapsedAgentGroups().delete(group); else collapsedAgentGroups().add(group);
          updateActions();
        };
        header.addEventListener("click", () => setOpen(children.hidden));
        header.viewerToggle = (open) => { if (open === children.hidden) setOpen(open); };
        children.dataset.viewerChildren = "";
        children.viewerOwner = header;
        section.append(header, children);
        list.append(section);
        for (const item of groupItems) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "workspace-viewer-row workspace-viewer-search-result viewer-agent-file";
          button.title = item.relativePath;
          const name = document.createElement("span");
          name.className = "workspace-viewer-git-name";
          name.textContent = item.name;
          const path = document.createElement("span");
          path.className = "workspace-viewer-git-path";
          path.textContent = `${group ? item.relativePath.slice(group.length + 1) : item.relativePath} · ${item.category}`;
          button.append(name, path);
          button.viewerItem = { ...item, directory: false, element: button };
          button.addEventListener("click", () => select(button.viewerItem));
          children.append(button);
        }
        setOpen(!collapsedAgentGroups().has(group));
      }
      restoreSelection(previous, list);
      list.scrollTop = scroll;
    } catch (error) { if (viewer.listGeneration === listGeneration) { list.replaceChildren(); showError(error); } }
  }

  async function loadHookStatus() {
    const provider = hookProvider();
    if (!provider) return;
    const wsId = viewer.workspaceId;
    const label = $v("viewerAgentHookStatus");
    const button = $v("viewerAgentHookRegister");
    label.textContent = `${provider} 훅 상태 확인 중…`;
    button.disabled = true;
    try {
      const result = await rpc("workspace.hooks.status", { workspace_id: wsId, provider });
      if (!viewer.open || viewer.workspaceId !== wsId || hookProvider() !== provider) return;
      const relative = provider === "codex" ? ".codex/hooks.json" : ".claude/settings.local.json";
      label.replaceChildren(`${provider === "codex" ? "Codex" : "Claude"} 훅 ${result.events}/${result.total}개`, " · ", result.registered ? "등록됨" : "작업 요약 비활성 · 훅 등록 후 새 세션을 시작하세요", " · "+relative);
      button.textContent = result.registered ? "훅 다시 등록" : "훅 등록";
      button.disabled = false;
    } catch (error) {
      if (!viewer.open || viewer.workspaceId !== wsId || hookProvider() !== provider) return;
      label.textContent = `훅 상태를 읽지 못했습니다: ${String(error?.message ?? error)}`;
      button.disabled = false;
    }
  }

  function refresh() {
    if (viewer.tab === "git") { taskChanges?.refresh(); if (!viewer.compare) void loadGit(); }
    else if (agentTab()) { void loadAgents(); if (hookProvider()) void loadHookStatus(); }
    else void loadFiles();
  }

  function setTab(tab, reveal) {
    viewer.tab = tab;
    viewer.compare = tab === "git" ? nextCompare : null;
    nextCompare = null;
    // A Git status read still in flight must not fill the list behind a comparison.
    ++viewer.listGeneration;
    liveFolders.clear();
    const listTitle = tab === "files" ? "파일 목록" : tab === "git" ? "Git 목록" : "Agent 목록";
    $v("viewerListTitle").textContent = listTitle;
    viewer.selected = null;
    viewer.previewText = null;
    viewer.markdownText = null;
    ++viewer.generation;
    $v("viewerFilesTab").classList.toggle("active", tab === "files");
    $v("viewerGitTab").classList.toggle("active", tab === "git");
    $v("viewerAgentsTab").classList.toggle("active", agentTab());
    $v("viewerProviders").hidden = !agentTab();
    $v("viewerAllAgents").classList.toggle("active",tab === "agents");
    for (const button of $v("viewerProviders").querySelectorAll("[data-agent-tab]")) button.classList.toggle("active", button.dataset.agentTab === tab);
    $v("viewerAgentSetup").hidden = !hookProvider();
    $v("workspaceViewer").classList.toggle("has-agent-setup", Boolean(hookProvider()));
    $v("viewerTree").hidden = tab !== "files";
    $v("viewerGitList").hidden = tab !== "git";
    $v("viewerAgentList").hidden = !agentTab();
    $v("viewerGitPager").hidden = tab !== "git";
    $v("viewerSearchForm").hidden = tab !== "files";
    updateFolderBar();
    $v("viewerPreviewTitle").textContent = "파일을 선택하세요";
    $v("viewerPreview").replaceChildren();
    $v("viewerFindBar").hidden = true;
    $v("viewerMarkdownToggle").hidden = true;
    $v("viewerLanguageSelect").hidden = true;
    $v("viewerLanguageSearchBtn").hidden = true;
    $v("viewerLanguageSearch").hidden = true;
    updateActions();
    message("");
    taskChanges?.sync();
    if (reveal) return loadFiles(reveal);
    refresh();
  }

  function setOpen(open, reveal) {
    viewer.open = open;
    window.wincmuxViewerPanel.setOpen({
      button: $v("workspaceViewerBtn"), content: $v("workspaceContent"),
      panel: $v("workspaceViewer"), divider: $v("workspaceViewerResize")
    }, open);
    let loading;
    if (open) {
      viewer.workspaceId = workspace()?.id ?? null;
      $v("viewerRootName").textContent = workspace()?.name ?? "";
      loading = setTab(viewer.tab, reveal);
      liveControl()?.start();
    } else {
      viewer.compare = null;
      taskChanges?.sync();
      live?.stop();
      liveFolders.clear();
      ++viewer.generation;
      ++viewer.listGeneration;
      $v("viewerTree").replaceChildren();
      $v("viewerGitList").replaceChildren();
      $v("viewerAgentList").replaceChildren();
      $v("viewerPreview").replaceChildren();
    }
    requestAnimationFrame(() => globalThis.fitAllPanes?.());
    return loading;
  }

  function init() {
    taskChanges = window.wincmuxTaskChanges?.({
      viewer, renderDiff, request: (method, params) => rpc(method, params),
      host: { workspaceId: () => workspace()?.id, leave: () => { setTab("git"); $v("viewerGitTab").focus(); }, message, showError }
    });
    window.wincmuxViewerSelection($v("viewerPreview"), () => {
      if (!viewer.open || viewer.tab !== "files" || !viewer.selected?.relativePath ||
          workspace()?.id !== viewer.workspaceId) return;
      const {workspaceId, selected, generation} = viewer;
      return {
        path: selected.relativePath, lines: viewer.codeLines,
        current: () => viewer.open && viewer.tab === "files" && viewer.generation === generation &&
          viewer.selected === selected && workspace()?.id === workspaceId,
        source: () => localSelectionSource(workspaceId),
        copy: text => window.wincmux.clipboardWrite(text).then(() => message("선택한 글자를 복사했습니다.")).catch(showError)
      };
    });
    for (const language of window.wincmuxHighlightLanguages || []) {
      const option = document.createElement("option");
      option.value = language;
      option.textContent = language;
      $v("viewerLanguageSelect").append(option);
      $v("viewerLanguageOptions").append(option.cloneNode(true));
    }
    $v("viewerLanguageSelect").addEventListener("change", () => {
      if (viewer.previewText !== null && viewer.codeLines.length) highlightCode(viewer.selected?.relativePath, viewer.codeLines);
    });
    const languageSearch = $v("viewerLanguageSearch");
    const commitLanguageSearch = () => {
      const query = languageSearch.value.trim().toLowerCase();
      const language = query && (window.wincmuxHighlightLanguages || []).find((name) => name.toLowerCase() === query)
        || (query && (window.wincmuxHighlightLanguages || []).find((name) => name.toLowerCase().startsWith(query)));
      if (query && !language) { languageSearch.setCustomValidity("일치하는 언어가 없습니다."); languageSearch.reportValidity(); return; }
      languageSearch.setCustomValidity("");
      $v("viewerLanguageSelect").value = language || "";
      $v("viewerLanguageSelect").dispatchEvent(new Event("change"));
      languageSearch.hidden = true;
      $v("viewerLanguageSelect").focus();
    };
    $v("viewerLanguageSearchBtn").addEventListener("click", () => {
      languageSearch.hidden = !languageSearch.hidden;
      if (!languageSearch.hidden) { languageSearch.value = ""; languageSearch.focus(); }
    });
    languageSearch.addEventListener("change", () => { if (languageSearch.value.trim()) commitLanguageSearch(); });
    languageSearch.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") { event.preventDefault(); commitLanguageSearch(); }
      if (event.key === "Escape") { languageSearch.hidden = true; $v("viewerLanguageSearchBtn").focus(); }
    });
    $v("workspaceViewerBtn").addEventListener("click", () => setOpen(!viewer.open));
    $v("viewerClose").addEventListener("click", () => setOpen(false));
    $v("viewerRefresh").addEventListener("click", refresh);
    $v("viewerFocusFolder").addEventListener("click", () => {
      if (viewer.selected?.directory) focusFolder(viewer.selected.relativePath);
    });
    $v("viewerParentFolder").addEventListener("click", () => {
      if (viewer.focusFolder) focusFolder(viewer.focusFolder.split("/").slice(0, -1).join("/"));
    });
    $v("viewerWorkspaceRoot").addEventListener("click", () => focusFolder(""));
    $v("viewerFilesTab").addEventListener("click", () => setTab("files"));
    $v("viewerGitTab").addEventListener("click", () => setTab("git"));
    $v("viewerAgentsTab").addEventListener("click", () => setTab("agents"));
    $v("viewerAllAgents").addEventListener("click", () => setTab("agents"));
    for (const button of $v("viewerProviders").querySelectorAll("[data-agent-tab]")) {
      if (agentProviders.some((entry) => entry.tab === button.dataset.agentTab)) button.addEventListener("click", () => setTab(button.dataset.agentTab));
    }
    $v("viewerAgentHookRegister").addEventListener("click", async () => {
      const provider = hookProvider();
      const wsId = viewer.workspaceId;
      if (!provider || !wsId) return;
      const button = $v("viewerAgentHookRegister");
      button.disabled = true;
      try {
        await rpc("workspace.hooks.ensure", { workspace_id: wsId, provider });
        if (viewer.workspaceId !== wsId || hookProvider() !== provider) return;
        message(`${provider === "codex" ? "Codex" : "Claude"} 훅을 등록했습니다.`);
        await loadHookStatus();
        await loadAgents();
      } catch (error) { showError(error); button.disabled = false; }
    });
    $v("viewerPrevious").addEventListener("click", () => navigate(-1));
    $v("viewerNext").addEventListener("click", () => navigate(1));
    $v("viewerGitPrevPage").addEventListener("click", () => changeGitPage(-1));
    $v("viewerGitNextPage").addEventListener("click", () => changeGitPage(1));
    $v("viewerMarkdownToggle").addEventListener("click", () => showMarkdownPreview(!viewer.markdownSource));
    for (const listId of ["viewerTree", "viewerGitList", "viewerAgentList"]) {
      $v(listId).addEventListener("keydown", onListKey);
      rowsObserver.observe($v(listId), { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
      // Scroll-to-top/bottom for this left list only; the preview and terminal are not touched.
      window.wincmuxViewerScrollJump($v(listId));
    }
    window.wincmuxViewerScrollJump($v("viewerPreview"), true);
    $v("workspaceViewer").addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && !$v("viewerFindBar").hidden) {
        event.preventDefault(); event.stopPropagation(); $v("viewerFindInput").focus(); $v("viewerFindInput").select();
      }
      if (event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault(); event.stopPropagation(); navigate(event.key === "ArrowDown" ? 1 : -1);
      }
    });
    $v("viewerSearchForm").addEventListener("submit", (event) => {
      event.preventDefault();
      if (viewer.open && viewer.tab === "files") void loadFiles();
    });
    window.wincmuxBindViewerFilters($v("viewerSearchOptionsToggle"));
    $v("viewerSearchScope").addEventListener("change", updateSearchOptionsLabel);
    $v("viewerSearchExclude").addEventListener("input", updateSearchOptionsLabel);
    $v("viewerContentInput").addEventListener("input", updateSearchOptionsLabel);
    updateSearchOptionsLabel();
    $v("viewerSaveFolder").addEventListener("click", () => {
      const path = viewer.selected?.relativePath;
      const paths = savedFolders();
      if (!path || !viewer.selected?.directory || paths.includes(path) || paths.length >= 20) return;
      saveFolders([...paths, path]);
      folderPicker.refresh();
      viewer.selected.element?.classList.add("is-saved");
      updateFolderBar();
      showSavedFolderFeedback(`✓ ${path} 등록 완료 · 등록 폴더 ${paths.length + 1}개`);
      message(`${path} 폴더를 등록했습니다.`);
    });
    $v("viewerSearchClear").addEventListener("click", () => {
      $v("viewerSearchInput").value = "";
      $v("viewerContentInput").value = "";
      $v("viewerSearchExclude").value = "";
      updateSearchOptionsLabel();
      if (viewer.open && viewer.tab === "files") void loadFiles();
      $v("viewerSearchInput").focus();
    });

    for (const type of ["keydown", "keyup", "paste", "cut", "copy"]) {
      for (const id of ["viewerSearchInput", "viewerContentInput", "viewerSearchExclude", "viewerFindInput", "viewerLanguageSearch"]) $v(id).addEventListener(type, (event) => event.stopPropagation());
    }
    $v("viewerCopyPath").addEventListener("click", () => window.wincmux.clipboardWrite(fullPath(viewer.selected.relativePath)).then(() => message("경로를 복사했습니다.")).catch(showError));
    $v("viewerDownload").addEventListener("click", async () => {
      const item = viewer.selected;
      if (!item || item.directory) return;
      $v("viewerDownload").disabled = true;
      try {
        await downloadFile(item.relativePath);
      } catch (error) { showError(error); }
      finally { updateActions(); }
    });
    $v("viewerCopyContent").addEventListener("click", () => window.wincmux.clipboardWrite(viewer.previewText).then(() => message("내용을 복사했습니다.")).catch(showError));
    $v("viewerCopyFile").addEventListener("click", () => copyFile(viewer.selected.relativePath));
    $v("viewerPasteFile").addEventListener("click", () => pasteFile(viewer.selected.relativePath).catch(showError));
    window.wincmuxViewerPanel.bindViewerWidth($v("workspaceContent"), $v("workspaceViewer"), $v("workspaceViewerResize"), () => globalThis.fitAllPanes?.());
    const innerSplitter = $v("viewerInnerResize");
    const main = $v("viewerMain");
    const sidebar = main.querySelector(".workspace-viewer-sidebar");
    const maxWidth = () => Math.max(140, main.clientWidth - 180);
    const resizeList = width => {
      const next = Math.max(140, Math.min(width, maxWidth()));
      main.style.setProperty("--viewer-nav-width", next + "px");
    };
    const sizes = new ResizeObserver(() => {
      if (!sidebar.clientWidth) return;
      innerSplitter.setAttribute("aria-valuemin", "140");
      innerSplitter.setAttribute("aria-valuemax", String(maxWidth()));
      innerSplitter.setAttribute("aria-valuenow", String(sidebar.offsetWidth));
    });
    sizes.observe(main);
    sizes.observe(sidebar);
    innerSplitter.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const width = sidebar.offsetWidth;
      const next = { ArrowLeft: width - 16, ArrowRight: width + 16, Home: 140, End: maxWidth() }[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      event.stopPropagation();
      resizeList(next);
    });
    innerSplitter.addEventListener("pointerdown", event => {
      innerSplitter.setPointerCapture(event.pointerId);
      const move = ev => resizeList(ev.clientX - main.getBoundingClientRect().left);
      innerSplitter.addEventListener("pointermove", move);
      innerSplitter.addEventListener("lostpointercapture", () => innerSplitter.removeEventListener("pointermove", move), {once:true});
    });
  }

  function workspaceChanged() {
    viewer.workspaceId = workspace()?.id ?? null;
    viewer.copied = null;
    viewer.searchFolder = null;
    viewer.focusFolder = "";
    viewer.gitPage = 0;
    updateScope();
    ++viewer.generation;
    if (viewer.open) {
      $v("viewerRootName").textContent = workspace()?.name ?? "";
      setTab(viewer.tab);
    }
  }
  function open(tab = "files") {
    if (!workspace()) throw new Error("워크스페이스를 먼저 선택하세요.");
    if (!viewer.open) {
      viewer.tab = tab;
      setOpen(true);
    } else {
      setTab(tab);
    }
    $v(({ git: "viewerGitTab", agents: "viewerAgentsTab", codex: "viewerCodexTab", claude: "viewerClaudeTab" })[tab] || "viewerFilesTab").focus();
  }

  // Opened from the sent-input history: compares one task's recorded changes in the Git tab.
  function openTaskChanges(workspaceId, entryId) {
    if (!taskChanges || workspace()?.id !== workspaceId) return;
    if (typeof compactPanelLayout !== "undefined" && compactPanelLayout.matches && compactPanel === "right") toggleCompactPanel("right");
    nextCompare = { workspaceId, entryId };
    if (!viewer.open) { viewer.tab = "git"; setOpen(true); }
    else setTab("git");
    taskChanges.focus();
  }

  async function revealPath(absolutePath, workspaceId, line, searchMissing = true) {
    const ws = workspace();
    if (!ws || workspaceId !== ws.id) return;
    const panel = window.wincmuxViewerPanel;
    // Intent: a newer click, closing, another workspace/tab or a direct pick cancels; refreshes do not.
    const ticket = beginReveal(() => ({ ws: workspace()?.id, open: viewer.open, tab: viewer.tab, pick: viewer.selected ? identity(viewer.selected) : null }));
    const t = window.wincmuxI18n.t;
    const normalize = path => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    if (!panel.within(normalize(absolutePath), normalize(ws.path))) {
      throw Object.assign(Error(t("The terminal path is outside this workspace.")), { code: "outside" });
    }
    const searchInput = $v("viewerSearchInput");
    const contentInput = $v("viewerContentInput");
    const typed = searchInput.value;
    const content = contentInput.value;
    let result;
    try {
      result = await call("viewer-locate-path", { absolutePath, extensions: extensionFilter.values() });
    } catch (error) {
      if (ticket.current()) throw error;
      return;
    }
    if (!ticket.current()) return;
    const errors = {
      outside: "The terminal path is outside this workspace.",
      unsupported: "The file tree does not support this type of path.",
      unavailable: "The terminal path does not exist or cannot be accessed.",
      hidden: "The terminal path is hidden by the current file filters."
    };
    const { kind, relativePath } = result;
    const missingName = searchMissing && kind === "unavailable" ? panel.fallbackFileName(absolutePath) : "";
    if (missingName) {
      // Text typed while the path was being checked is newer than this click.
      if (workspace()?.path !== ws.path || searchInput.value !== typed || contentInput.value !== content) return;
      // Keep folder and extension filters, but don't combine the link with a previous content query.
      searchInput.value = missingName;
      contentInput.value = "";
      updateScope();
      // setTab drops the old selection and starts the existing search; the user picks a result.
      $v("viewerTree").removeAttribute("aria-busy");
      viewer.tab = "files";
      setOpen(true);
      searchInput.focus();
      return;
    }
    if (kind !== "file" && kind !== "directory") {
      throw Object.assign(Error(t(errors[kind] || "The terminal path could not be checked.")), { code: kind });
    }
    if (!hiddenFolders.visible()(relativePath, kind === "directory")) {
      throw Object.assign(Error(t(errors.hidden)), { code: "hidden" });
    }

    const plan = panel.planReveal(relativePath, kind === "directory", folderPicker.activePaths(), viewer.focusFolder);
    if (plan.savedRoot !== undefined) collapsedSaved().delete(plan.savedRoot);
    else if (savedMode()) folderPicker.showAll();
    viewer.focusFolder = plan.focusRoot;
    $v("viewerSearchInput").value = "";
    $v("viewerContentInput").value = "";
    updateScope();
    for (const folder of plan.open) expanded().add(folder);
    const next = new Map(plan.steps.map(([parent, child]) => [parent, child.slice(parent ? parent.length + 1 : 0)]));
    const reveal = { relativePath, savedRoot: plan.savedRoot, next, row: null };
    viewer.tab = "files";
    const row = await panel.renderReveal(ticket, async first => {
      reveal.row = null;
      const loading = first ? setOpen(true, reveal) : loadFiles(reveal);
      const rendered = viewer.listGeneration;
      if (first) ticket.rebase();
      await loading;
      const stale = viewer.listGeneration !== rendered;
      return { stale, row: !stale && reveal.row?.isConnected && reveal.row.getClientRects().length ? reveal.row : null };
    }, t("The terminal path could not be shown in the file tree."));
    if (!row) return;
    // Always reselect so the same file opened at a different line moves to that line.
    row.viewerItem.line = line || undefined;
    select(row.viewerItem);
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  async function findTerminalPaths(name, workspaceId) {
    if (workspace()?.id !== workspaceId) return { paths: [], truncated: false };
    const result = await call("viewer-search", {
      pattern: name, folderRules: hiddenFolders.searchRules(), extensions: extensionFilter.values()
    });
    const visible = hiddenFolders.visible(true);
    return { paths: result.items.map(item => item.relativePath).filter(path => visible(path, false)), truncated: result.truncated };
  }
  window.wincmuxWorkspaceViewer = { init, workspaceChanged, open, revealPath, findTerminalPaths, openTaskChanges };
})();
