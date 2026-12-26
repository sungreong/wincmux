function htmlEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const LONG_PASTE_BYTES = 2048;
const LONG_PASTE_LINES = 20;
const INPUT_ASSET_INSERT_CHUNK = 4096;
const ASSET_MODE_KEYS = {
  agent: "wincmux.agentAssets.mode",
  input: "wincmux.inputAssets.mode"
};


function normalizeAssetMode(mode) {
  return mode === "detail" ? "detail" : "brief";
}

function storedAssetMode(kind) {
  return normalizeAssetMode(localStorage.getItem(ASSET_MODE_KEYS[kind]));
}

function persistAssetMode(kind, mode) {
  const normalized = normalizeAssetMode(mode);
  localStorage.setItem(ASSET_MODE_KEYS[kind], normalized);
  return normalized;
}

function renderAssetModeToggle(actionName, mode) {
  const current = normalizeAssetMode(mode);
  return `<div class="asset-view-toggle" aria-label="Asset list density">
    <button data-${actionName}="asset-mode" data-mode="brief" aria-pressed="${current === "brief"}" class="${current === "brief" ? "active" : ""}">Brief</button>
    <button data-${actionName}="asset-mode" data-mode="detail" aria-pressed="${current === "detail"}" class="${current === "detail" ? "active" : ""}">Detail</button>
  </div>`;
}

function textByteLength(text) {
  return new Blob([String(text ?? "")]).size;
}

function isLongPasteText(text) {
  const value = String(text ?? "");
  return textByteLength(value) >= LONG_PASTE_BYTES || value.split(/\r?\n/).length >= LONG_PASTE_LINES;
}

function defaultInputAssetTitle(text) {
  const first = String(text ?? "").split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  if (first) return first.slice(0, 80);
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return window.wincmuxI18n.t("Snippet")+" "+stamp;
}

function inputAssetFormatSize(size) {
  const bytes = Number(size ?? 0);
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function inputAssetAbsolutePath(workspacePath, relativePath) {
  const base = String(workspacePath ?? "");
  const rel = String(relativePath ?? "").trim();
  if (!rel) return base;
  if (/^[a-zA-Z]:[\\/]/.test(rel) || rel.startsWith("\\\\") || rel.startsWith("/")) {
    return rel;
  }
  if (!base) return rel;
  const sep = base.startsWith("/") ? "/" : base.includes("\\") ? "\\" : "/";
  return `${base.replace(/[\\/]+$/, "")}${sep}${rel.replace(/^[\\/]+/, "")}`;
}

function inputAssetReferenceText(asset, workspacePath) {
  if (!asset) return "";
  const assetPath = inputAssetAbsolutePath(workspacePath, asset.relative_path);
  if (window.wincmuxI18n.language === "en") {
    return asset.type === "image" ? workspaceImages.reference(assetPath).trimEnd() : `Please work from the document at "${assetPath}".`;
  }
  const label = asset.type === "image" ? "이미지 작업 문서 경로" : "작업 문서 경로";
  const noun = asset.type === "image" ? "이미지 작업 문서" : "작업 문서";
  return `${label}: "${assetPath}" 위의 경로에 적힌 ${noun}로 작업 진행해줘`;
}

function inputAssetInsertText(asset, content, mode = "reference", workspacePath = "") {
  if (!asset) return "";
  if (mode === "reference") {
    return inputAssetReferenceText(asset, workspacePath);
  }
  if (mode === "path") {
    return inputAssetAbsolutePath(workspacePath, asset.relative_path);
  }
  if (asset.type === "image") {
    return inputAssetAbsolutePath(workspacePath, asset.relative_path);
  }
  return String(content ?? "");
}


window.createInputAssets = function createInputAssets({
  api, paneId: currentPane, selectedWorkspace, setStatus, writeTextToPaneChunked,
  imageAdapter, capture, revealLabel = "Explorer", sessionId, clampWsInfoPanelToViewport
}) {
const $ = id => document.getElementById(id);
// The query belongs to one workspace view: refreshes keep it, reopening or switching starts empty.
let assetSearch = { key: "", query: "" };
const assetSearchKey = ws => JSON.stringify([ws.id, ws.path]);
let pendingInputAssetPrompt = null;
function showInputAssetPrompt({ paneId, text, compose = false }) {
  const overlay = $("inputAssetPromptOverlay");
  const title = $("inputAssetPromptTitle");
  const meta = $("inputAssetPromptMeta");
  const titleInput = $("inputAssetPromptTitleInput");
  const preview = $("inputAssetPromptPreview");
  const imagePreview = $("inputAssetImagePreview");
  const imagePreviewImg = $("inputAssetImagePreviewImg");
  const pasteDirectBtn = $("inputAssetPasteDirectBtn");
  if (!overlay || !meta || !titleInput || !preview) {
    return false;
  }
  pendingInputAssetPrompt = { kind: "text", paneId, text };
  if (title) title.textContent = compose ? "New Text" : "Long paste detected";
  meta.hidden = compose;
  titleInput.value = compose ? "" : defaultInputAssetTitle(text);
  const lines = String(text).split(/\r?\n/).length;
  meta.replaceChildren(inputAssetFormatSize(textByteLength(text))+" · ",window.wincmuxI18n.t(lines===1?"1 line":lines+" lines"));
  preview.value = String(text).slice(0, 4000);
  preview.readOnly = !compose;
  preview.hidden = false;
  if (imagePreview) imagePreview.hidden = true;
  if (imagePreviewImg) imagePreviewImg.removeAttribute("src");
  if (pasteDirectBtn) pasteDirectBtn.hidden = compose;
  overlay.hidden = false;
  if (!overlay.open) overlay.showModal();
  titleInput.focus();
  titleInput.select();
  return true;
}

function showInputAssetImagePrompt({ paneId, image, target }) {
  const overlay = $("inputAssetPromptOverlay");
  const title = $("inputAssetPromptTitle");
  const meta = $("inputAssetPromptMeta");
  const titleInput = $("inputAssetPromptTitleInput");
  const preview = $("inputAssetPromptPreview");
  const imagePreview = $("inputAssetImagePreview");
  const imagePreviewImg = $("inputAssetImagePreviewImg");
  const pasteDirectBtn = $("inputAssetPasteDirectBtn");
  if (!overlay || !meta || !titleInput || !imagePreview || !imagePreviewImg || !image?.dataUrl) {
    return false;
  }
  pendingInputAssetPrompt = { kind: "image", paneId, image, target };
  if (title) title.textContent = "Image paste detected";
  meta.hidden = false;
  const stamp = new Date().toLocaleString(window.wincmuxI18n.language, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  titleInput.value = window.wincmuxI18n.t("Image")+" "+stamp;
  meta.textContent = `${inputAssetFormatSize(image.size)} · ${image.width}×${image.height}`;
  if (preview) {
    preview.value = "";
    preview.hidden = true;
  }
  imagePreviewImg.src = image.dataUrl;
  imagePreview.hidden = false;
  if (pasteDirectBtn) pasteDirectBtn.hidden = true;
  overlay.hidden = false;
  if (!overlay.open) overlay.showModal();
  titleInput.focus();
  titleInput.select();
  return true;
}

function closeInputAssetPrompt() {
  const overlay = $("inputAssetPromptOverlay");
  if (overlay?.open) overlay.close();
  if (overlay) overlay.hidden = true;
  $("inputAssetImagePreviewImg")?.removeAttribute("src");
  pendingInputAssetPrompt = null;
  $("inputAssetPromptError").textContent = "";
  setPromptBusy(false);
}

function setPromptBusy(busy) {
  const prompt = $("inputAssetPromptOverlay");
  prompt.setAttribute("aria-busy", String(busy));
  for (const control of prompt.querySelectorAll(".input-asset-prompt-actions button, input, textarea")) {
    control.disabled = busy;
  }
}

async function savePendingInputAsset(insertAfterSave = false) {
  if (!pendingInputAssetPrompt || pendingInputAssetPrompt.saving) return;
  const pending = pendingInputAssetPrompt;
  const ws = selectedWorkspace();
  const titleInput = $("inputAssetPromptTitleInput");
  const preview = $("inputAssetPromptPreview");
  const { paneId } = pendingInputAssetPrompt;
  const content = preview && !preview.readOnly ? preview.value : pendingInputAssetPrompt.text;
  if (!ws?.path) {
    setStatus("Workspace path is required to save input assets.", true);
    return;
  }
  pending.saving = true;
  setPromptBusy(true);
  $("inputAssetPromptError").textContent = "";
  try {
    const source = {
      pane_id: paneId ?? null,
      session_id: paneId ? (sessionId(paneId) ?? null) : null
    };
    const result = pendingInputAssetPrompt.kind === "image"
      ? await workspaceImages.save(imageAdapter, pendingInputAssetPrompt.target, {
        ...pendingInputAssetPrompt.image,
        title: titleInput?.value || window.wincmuxI18n.t("Image asset"),
      })
      : await api.inputAssetCreateText(ws.path, {
        title: titleInput?.value || defaultInputAssetTitle(content),
        content,
        source
      });
    if (pendingInputAssetPrompt !== pending) return;
    closeInputAssetPrompt();
    setStatus(`Input asset saved: ${result?.asset?.title ?? "snippet"}`);
    if (insertAfterSave && paneId && result?.asset) {
      if (result.cliPath && result.asset.type === "image") await writeTextToPaneChunked(paneId, workspaceImages.reference(result.cliPath));
      else await writeTextToPaneChunked(paneId, inputAssetReferenceText(result.asset, ws.path));
    }
    const inputArea = $("wsInputAssets");
    if (inputArea && inputArea.style.display !== "none") {
      inputArea.style.display = "none";
      // Start without a query so the asset just saved is visible.
      await loadInputAssets(ws);
    }
  } catch (err) {
    const message = String(err?.message ?? err);
    if (pendingInputAssetPrompt === pending) $("inputAssetPromptError").textContent = window.wincmuxI18n.t(message);
    setStatus(message, true);
  } finally {
    pending.saving = false;
    if (pendingInputAssetPrompt === pending) setPromptBusy(false);
  }
}

async function handlePanePasteText(paneId, text, options = {}) {
  if (!paneId || !text) return;
  if (!options.forceDirect && isLongPasteText(text) && showInputAssetPrompt({ paneId, text })) {
    return;
  }
  await writeTextToPaneChunked(paneId, text);
}

async function handlePaneClipboardPaste(paneId, preview = false) {
  if (!paneId) return;
  const target = capture(paneId);
  const text = await api.clipboardRead();
  if (text && !preview) {
    await handlePanePasteText(paneId, text);
    return;
  }
  if (typeof api.clipboardReadImage !== "function") {
    if (text) await handlePanePasteText(paneId, text);
    return;
  }
  const image = await api.clipboardReadImage();
  if (!image?.hasImage) {
    if (text) await handlePanePasteText(paneId, text);
    return;
  }
  if (image.tooLarge) {
    setStatus(`Clipboard image is too large: ${inputAssetFormatSize(image.size)}`, true);
    return;
  }
  target.validate();
  if (preview) return showInputAssetImagePrompt({ paneId, image, target });
  const result = await workspaceImages.save(imageAdapter, target, image);
  await writeTextToPaneChunked(paneId, workspaceImages.reference(result.cliPath));
  setStatus(`Input asset saved: ${result.asset.title}`);
}

function renderInputAssetItem(asset, mode = "brief") {
  const brief = normalizeAssetMode(mode) === "brief";
  const icon = asset.type === "image" ? "Image" : "Text";
  const created = new Date(asset.created_at);
  const date = asset.created_at && Number.isFinite(created.getTime())
    ? new Date(created.getTime() - created.getTimezoneOffset()*60000).toISOString().slice(0,16).replace("T"," ") : "";
  return `<div class="input-asset-item ${brief ? "input-asset-item-brief" : "input-asset-item-detail"}" data-input-asset-id="${htmlEscape(asset.id)}">
    <button type="button" data-input-action="view" class="input-asset-item-main" aria-controls="inputAssetViewer" aria-pressed="false">
      <div class="input-asset-row">
        <span class="input-asset-type">${icon}</span>
        <span data-i18n-ignore class="input-asset-name" title="${htmlEscape(asset.title)}">${htmlEscape(asset.title)}</span>
        <span class="input-asset-meta input-asset-meta-inline">${htmlEscape(inputAssetFormatSize(asset.size))}</span>
      </div>
      <div data-i18n-ignore class="input-asset-path" title="${htmlEscape(asset.relative_path)}">${htmlEscape(asset.relative_path)}</div>
      ${asset.preview && asset.preview !== asset.relative_path ? `<div data-i18n-ignore class="input-asset-preview" title="${htmlEscape(asset.preview)}">${htmlEscape(asset.preview)}</div>` : ""}
      <div class="input-asset-meta">${htmlEscape(inputAssetFormatSize(asset.size))}${date ? ` · ${htmlEscape(date)}` : ""}</div>
    </button>
    <div class="input-asset-actions">
      <button data-input-action="insert">Insert</button>
      <button data-input-action="more" aria-expanded="false" title="More actions" aria-label="More actions">${paneIconMarkup("more")}</button>
    </div>
    <div class="input-asset-actions secondary" hidden>
      <button data-input-action="insert-path">Insert path</button>
      <button data-input-action="copy">Copy prompt</button>
      <button data-input-action="rename">Rename</button>
      <button data-input-action="reveal">${revealLabel}</button>
      <button data-input-action="delete" class="danger">Delete asset</button>
    </div>
  </div>`;
}

function renderInputAssets(result, mode = storedAssetMode("input")) {
  const currentMode = normalizeAssetMode(mode);
  const assets = result?.assets ?? [];
  const textCount = assets.filter((asset) => asset.type === "text").length;
  const imageCount = assets.filter((asset) => asset.type === "image").length;
  const body = assets.length
    ? assets.map((asset) => renderInputAssetItem(asset, currentMode)).join("")
      + '<div class="input-asset-empty input-asset-no-match" hidden>No matching inputs.</div>'
    : '<div class="input-asset-empty">No input assets yet. Long paste snippets and imported images will appear here.</div>';
  return `<div class="input-asset-toolbar">
    <div>
      <div class="input-asset-title">Input Assets</div>
      <div class="input-asset-subtitle"><span>Text</span> ${textCount} · <span>Images</span> ${imageCount}</div>
    </div>
    <div class="input-asset-toolbar-actions">
      ${renderAssetModeToggle("input-action", currentMode)}
      <div class="input-asset-tools">
      <button data-input-action="new-text" aria-label="New Text" title="New Text">${paneIconMarkup("add")}<span>New Text</span></button>
      <button data-input-action="import-image" aria-label="Import Image" title="Import Image">${paneIconMarkup("imageImport")}<span>Import Image</span></button>
      <button data-input-action="refresh" title="Refresh" aria-label="Refresh">${paneIconMarkup("sync")}</button>
      <button class="danger" data-input-action="delete-all" aria-describedby="inputAssetDeleteHint"${assets.length ? "" : " disabled"}>Delete all</button>
      </div>
    </div>
  </div>
  <div class="input-asset-search">
    <input type="search" id="inputAssetSearch" placeholder="Search by name or path" aria-label="Search by name or path" aria-controls="inputAssetBrowser" autocomplete="off" spellcheck="false" />
    <button type="button" data-input-action="clear-search" title="Clear search" aria-label="Clear search" hidden>${paneIconMarkup("close")}</button>
    <span id="inputAssetSearchStatus" role="status"><span></span><span hidden>Preview outside search results</span></span>
    <span id="inputAssetDeleteHint" hidden>Clear search to enable Delete all.</span>
  </div>
  <div class="input-assets-layout input-assets-${currentMode}">
    <div id="inputAssetBrowser" class="input-asset-browser">${body}</div>
    <div id="inputAssetViewer" class="input-asset-viewer">
      <div class="input-asset-viewer-empty">
        <div class="input-asset-viewer-empty-title">Select an input asset</div>
        <div>Select a title to preview. Insert adds a request with the file path to the terminal.</div>
      </div>
    </div>
  </div>`;
}

function currentInputAssetList() {
  const area = $("wsInputAssets");
  if (!area?.dataset.assets) return [];
  try {
    return JSON.parse(area.dataset.assets);
  } catch {
    return [];
  }
}

function findInputAsset(assetId) {
  return currentInputAssetList().find((asset) => asset.id === assetId);
}

function inputAssetSearchActive() {
  return !!$("inputAssetSearch")?.value.trim();
}

// Rows are only shown or hidden, so the open viewer and its unsaved title stay as they are.
function bindInputAssetSearch(area, assets) {
  const input = $("inputAssetSearch");
  const normalize = value => String(value ?? "").normalize("NFC").toLowerCase();
  const byId = new Map(assets.map(asset => [String(asset.id), normalize(asset.title) + "\n" + normalize(asset.relative_path)]));
  const rows = [...area.querySelectorAll(".input-asset-item")].map(row => [row, byId.get(row.dataset.inputAssetId) ?? ""]);
  const browser = $("inputAssetBrowser");
  const clear = area.querySelector('[data-input-action="clear-search"]');
  const deleteAll = area.querySelector('[data-input-action="delete-all"]');
  const noMatch = area.querySelector(".input-asset-no-match");
  const status = $("inputAssetSearchStatus");
  const apply = () => {
    const query = normalize(input.value.trim());
    let count = 0;
    for (const [row, text] of rows) {
      row.hidden = !text.includes(query);
      if (!row.hidden) count++;
    }
    assetSearch.query = input.value;
    clear.hidden = !input.value;
    deleteAll.disabled = !assets.length || !!query;
    $("inputAssetDeleteHint").hidden = !query || !assets.length;
    if (noMatch) noMatch.hidden = !query || count > 0;
    const t = window.wincmuxI18n.t;
    const selected = $("inputAssetViewer").dataset.assetId;
    const message = query ? t(`${count} matches shown`) : "";
    if (status.firstElementChild.textContent !== message) status.firstElementChild.textContent = message;
    status.lastElementChild.hidden = !query || !selected || byId.get(selected)?.includes(query);
    status.hidden = !query;
  };
  input.value = assetSearch.query;
  browser.addEventListener("selectionchange", apply);
  input.addEventListener("input", () => { apply(); browser.scrollTop = 0; });
  input.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (event.isComposing || event.keyCode === 229) return event.stopPropagation();
    if (!input.value) return;
    event.preventDefault();
    event.stopPropagation();
    clearInputAssetSearch();
  });
  apply();
}

function clearInputAssetSearch() {
  const input = $("inputAssetSearch");
  if (!input) return;
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}

async function loadInputAssets(ws, query = "") {
  const area = $("wsInputAssets");
  if (!area || !ws?.path) return;
  const toggle = document.querySelector('#wsQuickActions [aria-controls="wsInputAssets"]');
  if (area.style.display !== "none" && area.dataset.wsId === ws.id) {
    assetSearch = { key: "", query: "" };
    toggle?.setAttribute("aria-expanded","false");
    area.style.display = "none";
    const panel = $("wsInfoPanel");
    if (panel) panel.classList.remove("ws-info-panel-input-assets");
    const summaryEl = $("wsSessionSummary");
    if (summaryEl) summaryEl.style.display = "";
    return;
  }
  const panel = $("wsInfoPanel");
  if (panel) {
    toggle?.setAttribute("aria-expanded","true");
    panel.classList.add("ws-info-panel-input-assets");
    requestAnimationFrame(() => {
      clampWsInfoPanelToViewport(panel);
    });
  }
  const summaryEl = $("wsSessionSummary");
  if (summaryEl) summaryEl.style.display = "none";
  const scanArea = $("wsScanArea");
  if (scanArea) scanArea.style.display = "none";
  const gitArea = $("wsGitSummary");
  if (gitArea) gitArea.style.display = "none";
  const agentArea = $("wsAgentAssets");
  if (agentArea) agentArea.style.display = "none";
  assetSearch = { key: assetSearchKey(ws), query };
  area.dataset.wsId = ws.id;
  area.style.display = "";
  area.innerHTML = '<div class="input-asset-loading">Loading input assets...</div>';
  try {
    const result = await api.inputAssetsList(ws.path);
    if (area.dataset.wsId !== String(ws.id)) return;
    area.dataset.assets = JSON.stringify(result?.assets ?? []);
    area.dataset.mode = area.dataset.mode || storedAssetMode("input");
    area.innerHTML = renderInputAssets(result, area.dataset.mode);
    bindInputAssetSearch(area, result?.assets ?? []);
    area.onclick = ev => handleInputAssetClick(ev, ws).catch(err => setStatus(String(err?.message ?? err), true));
    area.ondragover = (ev) => {
      ev.preventDefault();
      area.classList.add("drag-over");
    };
    area.ondragleave = () => area.classList.remove("drag-over");
    area.ondrop = async (ev) => {
      ev.preventDefault();
      area.classList.remove("drag-over");
      const file = ev.dataTransfer?.files?.[0];
      const filePath = file?.path;
      if (api.importFiles && file) {
        try {
          await api.importFiles(Array.from(ev.dataTransfer.files));
          await refreshInputAssets(ws, false);
        } catch (err) { setStatus(String(err?.message ?? err), true); }
      } else if (filePath) {
        await importInputAssetByPath(ws, filePath);
      } else {
        setStatus("Use Import Image for this file source.", true);
      }
    };
  } catch (err) {
    area.innerHTML = `<div class="input-asset-loading">Input assets unavailable: ${htmlEscape(String(err?.message ?? err))}</div>`;
  }
}

// Pass keepSearch=false after adding an asset, so a query cannot hide it.
async function refreshInputAssets(ws, keepSearch = true) {
  const area = $("wsInputAssets");
  const same = keepSearch && assetSearch.key === assetSearchKey(ws);
  const query = same ? assetSearch.query : "";
  const viewer = same && $("inputAssetViewer");
  const title = viewer && viewer.querySelector(".input-asset-title-edit");
  const dirty = title && title.value !== title.defaultValue;
  if (area) area.style.display = "none";
  await loadInputAssets(ws, query);
  if (dirty && assetSearch.key === assetSearchKey(ws)) {
    const row = [...area.querySelectorAll(".input-asset-item")].find(el => el.dataset.inputAssetId === viewer.dataset.assetId);
    if (row) {
      $("inputAssetViewer").replaceWith(viewer);
      row.querySelector('[data-input-action="view"]').setAttribute("aria-pressed", "true");
      $("inputAssetBrowser").dispatchEvent(new Event("selectionchange"));
    }
  }
}

// Returns a function that moves focus to the nearest visible neighbour once the list is rebuilt.
function focusAfterDelete(ws, itemEl) {
  const area = $("wsInputAssets");
  const visible = [...area.querySelectorAll(".input-asset-item")].filter(row => row === itemEl || !row.hidden);
  const index = visible.indexOf(itemEl);
  const ids = [...visible.slice(index + 1), ...visible.slice(0, Math.max(index, 0)).reverse()].map(row => row.dataset.inputAssetId);
  const active = document.activeElement;
  const owned = !active || active === document.body || area.contains(active) || active.contains(area);
  return () => {
    if (!owned || area.dataset.wsId !== String(ws.id) || area.style.display === "none") return;
    const rows = new Map([...area.querySelectorAll(".input-asset-item:not([hidden])")].map(row => [row.dataset.inputAssetId, row]));
    const next = ids.map(id => rows.get(id)).find(Boolean);
    (next?.querySelector('[data-input-action="view"]') ?? $("inputAssetSearch"))?.focus();
  };
}

async function importInputAssetByPath(ws, filePath) {
  try {
    await api.inputAssetImportFile(ws.path, { filePath, kind: "image" });
    setStatus("Image input asset imported");
    await refreshInputAssets(ws, false);
  } catch (err) {
    setStatus(String(err?.message ?? err), true);
  }
}

async function deleteAllInputAssets(ws, button) {
  const area = $("wsInputAssets");
  const assets = currentInputAssetList();
  if (!assets.length || button.disabled || inputAssetSearchActive()) return;
  const t = window.wincmuxI18n.t;
  const path = ws.path;
  const textCount = assets.filter(asset => asset.type === "text").length;
  const summary = path + " · " + t("Text") + " " + textCount + " · " + t("Images") + " " + (assets.length - textCount);
  const current = () => {
    if (!button.isConnected || area.style.display === "none") return false;
    try {
      const target = selectedWorkspace();
      return target?.id === ws.id && target.path === path;
    } catch {
      return false;
    }
  };
  button.disabled = true;
  let deleted = 0;
  try {
    if (!await imageSize.confirmDelete(summary, "Delete all saved text and images listed here? This cannot be undone.", "Delete all")) return;
    area.inert = true;
    setStatus(t("Deleting input assets…"));
    for (const asset of assets) {
      if (!current()) throw Error(t("Workspace changed"));
      await api.inputAssetDelete(path, asset.id);
      deleted++;
    }
    setStatus(t(`Deleted ${deleted} of ${assets.length} input assets.`));
  } catch (err) {
    setStatus(t(`Deleted ${deleted} of ${assets.length} input assets.`) + " " + (err.message || err), true);
  } finally {
    area.inert = false;
    button.disabled = inputAssetSearchActive();
    if (!deleted && button.isConnected) button.focus();
    if (deleted && current()) {
      await refreshInputAssets(ws);
      area.querySelector('[data-input-action="refresh"]')?.focus();
    }
  }
}

async function handleInputAssetClick(ev, ws) {
  const button = ev.target.closest("[data-input-action]");
  if (!button) return;
  const action = button.dataset.inputAction;
  if (action === "delete-all") return deleteAllInputAssets(ws, button);
  if (action === "clear-search") return clearInputAssetSearch();
  if (action === "more") {
    const actions = button.closest(".input-asset-item").querySelector(".secondary");
    actions.hidden = !actions.hidden;
    button.setAttribute("aria-expanded", String(!actions.hidden));
    if (!actions.hidden) actions.scrollIntoView({ block: "nearest" });
    return;
  }
  if (action === "refresh") {
    await refreshInputAssets(ws);
    $("wsInputAssets").querySelector('[data-input-action="refresh"]')?.focus();
    return;
  }
  if (action === "asset-mode") {
    const area = $("wsInputAssets");
    if (!area) return;
    area.dataset.mode = persistAssetMode("input", button.dataset.mode);
    const mode = area.dataset.mode;
    area.querySelector(".input-assets-layout").className = "input-assets-layout input-assets-" + mode;
    for (const row of area.querySelectorAll(".input-asset-item")) {
      row.className = "input-asset-item input-asset-item-" + mode;
    }
    for (const toggle of area.querySelectorAll("[data-input-action=asset-mode]")) {
      toggle.classList.toggle("active", toggle === button);
      toggle.setAttribute("aria-pressed", String(toggle === button));
    }
    return;
  }
  if (action === "new-text") {
    showInputAssetPrompt({ paneId: currentPane(), text: "", compose: true });
    return;
  }
  if (action === "import-image") {
    try {
      const result = await api.inputAssetPickFile(ws.path);
      if (result?.asset) {
        setStatus("Image input asset imported");
        await refreshInputAssets(ws, false);
      }
    } catch (err) {
      setStatus(String(err?.message ?? err), true);
    }
    return;
  }
  if (action === "save-viewer-title") {
    const viewer = $("inputAssetViewer");
    const input = viewer?.querySelector(".input-asset-title-edit");
    if (!viewer?.dataset.assetId || !input) return;
    const title = input.value;
    await api.inputAssetRename(ws.path, viewer.dataset.assetId, title);
    if (!viewer.isConnected) return;
    input.defaultValue = title;
    await refreshInputAssets(ws);
    return;
  }
  const itemEl = ev.target.closest("[data-input-asset-id]");
  const assetId = itemEl?.dataset.inputAssetId;
  const asset = assetId ? findInputAsset(assetId) : null;
  if (!asset) return;
  if (action === "view") {
    await openInputAssetViewer(ws, asset);
  } else if (action === "insert" || action === "insert-path") {
    const paneId = currentPane();
    if (!paneId) {
      setStatus("Select a pane before inserting an input asset.", true);
      return;
    }
    const text = inputAssetInsertText(asset, null, action === "insert-path" ? "path" : "reference", ws.path);
    await writeTextToPaneChunked(paneId, text);
    setStatus(action === "insert-path" ? "Input asset path inserted" : "Input asset work prompt inserted");
  } else if (action === "copy") {
    const text = inputAssetInsertText(asset, null, "reference", ws.path);
    await api.clipboardWrite(text);
    setStatus("Input asset copied");
  } else if (action === "rename") {
    await openInputAssetViewer(ws, asset);
    const input = $("inputAssetViewer")?.querySelector(".input-asset-title-edit");
    input?.focus();
    input?.select();
  } else if (action === "reveal") {
    await api.inputAssetReveal(ws.path, asset.id).catch((err) => setStatus(String(err?.message ?? err), true));
  } else if (action === "delete") {
    if (!await imageSize.confirmDelete(asset.title,"Delete this saved input asset?")) return;
    try {
      await api.inputAssetDelete(ws.path, asset.id);
    } catch (err) {
      setStatus(String(err?.message ?? err), true);
      return;
    }
    setStatus("Input asset deleted");
    const area = $("wsInputAssets");
    // The view may have been closed or moved to another workspace while deleting.
    if (!itemEl.isConnected || !area || area.style.display === "none" || area.dataset.wsId !== String(ws.id)) return;
    const restoreFocus = focusAfterDelete(ws, itemEl);
    await refreshInputAssets(ws);
    restoreFocus();
  }
}

async function openInputAssetViewer(ws, asset) {
  const viewer = $("inputAssetViewer");
  if (!viewer) return;
  for (const row of $("inputAssetBrowser").querySelectorAll("[data-input-asset-id]")) {
    row.querySelector("[data-input-action=view]").setAttribute("aria-pressed", String(row.dataset.inputAssetId === asset.id));
  }
  viewer.dataset.assetId = asset.id;
  $("inputAssetBrowser").dispatchEvent(new Event("selectionchange"));
  viewer.innerHTML = `<div class="input-asset-loading">Loading asset: ${htmlEscape(asset.title)}</div>`;
  try {
    const result = await api.inputAssetRead(ws.path, asset.id);
    const row = result.asset;
    const preview = row.type === "image"
      ? `<div class="input-asset-image-wrap"><img src="${htmlEscape(await workspaceImages.scaled(result.data_url, 1600, 1600))}" alt="${htmlEscape(row.title)}" /></div>`
      : `<textarea data-i18n-ignore class="input-asset-editor" readonly spellcheck="false">${htmlEscape(result.content ?? "")}</textarea>`;
    if (!viewer.isConnected || viewer.dataset.assetId !== asset.id) return;
    viewer.innerHTML = `<div class="input-asset-viewer-header">
      <div class="input-asset-viewer-title-group">
        <input class="input-asset-title-edit" value="${htmlEscape(row.title)}" />
        <div class="input-asset-viewer-meta">${htmlEscape(row.relative_path)} · ${htmlEscape(inputAssetFormatSize(row.size))}</div>
      </div>
      <div class="input-asset-viewer-actions">
        <button data-input-action="save-viewer-title">Save Title</button>
      </div>
    </div>${preview}`;
    bindImageZoom(viewer.querySelector("img"), editor => {
      const target = capture(currentPane());
      editor.open(result.data_url, row.title, async image => {
        if (selectedWorkspace()?.path !== ws.path) throw Error(window.wincmuxI18n.t("Image paste target changed. Paste again."));
        const saved = await workspaceImages.save(imageAdapter,target,image);
        await refreshInputAssets(ws, false);
        await openInputAssetViewer(ws,saved.asset);
      });
    });
  } catch (err) {
    if (viewer.dataset.assetId !== asset.id) return;
    viewer.innerHTML = `<div class="input-asset-loading">Preview unavailable: ${htmlEscape(String(err?.message ?? err))}</div>`;
  }
}

function bindImageZoom(image, edit) {
  if (!image) return;
  image.tabIndex = 0;
  image.setAttribute("role", "button");
  image.title = window.wincmuxI18n.t("Enlarge image");
  const open = () => {
    const dialog = document.createElement("dialog");
    dialog.className = "asset-zoom";
    dialog.setAttribute("aria-label", image.alt || image.title);
    const full = new Image();
    full.src = image.src;
    full.alt = image.alt;
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = window.wincmuxI18n.t("Close");
    const start = editor => {
      dialog.close();
      edit(editor);
    };
    const draw = window.imageMarkup.button(() => start(window.imageMarkup));
    draw.onresizeImage=action=>start({open:(...args)=>window.imageSize.open(action,...args)});
    dialog.append(full);
    const title=document.createElement("strong");
    window.imageMarkup.header(dialog,title,draw,close)(image.alt || image.title);
    document.body.append(dialog);
    full.onclick = () => dialog.close();
    dialog.onclose = () => { dialog.remove(); image.focus(); };
    dialog.showModal();
  };
  image.onclick = open;
  image.onkeydown = event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  };
}

function bindInputAssetPrompt() {
  document.body.insertAdjacentHTML("beforeend",`    <dialog id="inputAssetPromptOverlay" class="input-asset-prompt-overlay" aria-labelledby="inputAssetPromptTitle" hidden>
      <section class="input-asset-prompt">
        <div class="input-asset-prompt-header">
          <div>
            <h2 id="inputAssetPromptTitle">Long paste detected</h2>
            <p id="inputAssetPromptMeta"></p>
          </div>
          <button type="button" id="inputAssetPromptCloseBtn" title="Cancel" aria-label="Cancel">${paneIconMarkup("close")}</button>
        </div>
        <input id="inputAssetPromptTitleInput" class="input-asset-title-input" aria-label="Asset title" placeholder="Asset title" />
        <textarea id="inputAssetPromptPreview" class="input-asset-prompt-preview" aria-label="Asset content" placeholder="Asset content" readonly></textarea>
        <div id="inputAssetImagePreview" class="input-asset-image-prompt-preview" hidden>
          <img id="inputAssetImagePreviewImg" alt="Image asset preview" />
        </div>
        <div id="inputAssetPromptError" role="alert" data-i18n-ignore></div>
        <div class="input-asset-prompt-actions">
          <button id="inputAssetPasteDirectBtn">Paste Directly</button>
          <button id="inputAssetSaveOnlyBtn">Save Asset</button>
          <button id="inputAssetSaveInsertBtn">Save + Insert</button>
        </div>
      </section>
    </dialog>`);
  const prompt = $("inputAssetPromptOverlay");
  prompt.addEventListener("cancel", event => {
    event.preventDefault();
    closeInputAssetPrompt();
  });
  prompt.addEventListener("close", () => {
    if (!prompt.open) closeInputAssetPrompt();
  });
  bindImageZoom($("inputAssetImagePreviewImg"), editor => {
    const pending = pendingInputAssetPrompt;
    if (pending?.kind !== "image") return;
    editor.open(pending.image.dataUrl, $("inputAssetPromptTitleInput").value, image => {
      if (pending !== pendingInputAssetPrompt) return;
      pending.target.validate();
      pending.image = image;
      $("inputAssetImagePreviewImg").src = image.dataUrl;
      $("inputAssetPromptMeta").textContent = `${inputAssetFormatSize(image.size)} · ${image.width}×${image.height}`;
    }, true);
  });
  $("inputAssetPromptCloseBtn")?.addEventListener("click", () => closeInputAssetPrompt());
  $("inputAssetPasteDirectBtn")?.addEventListener("click", () => {
    const pending = pendingInputAssetPrompt;
    closeInputAssetPrompt();
    if (pending?.paneId && pending.text) {
      writeTextToPaneChunked(pending.paneId, pending.text).catch((err) => setStatus(String(err?.message ?? err), true));
    }
  });
  $("inputAssetSaveOnlyBtn")?.addEventListener("click", () => {
    savePendingInputAsset(false).catch((err) => setStatus(String(err?.message ?? err), true));
  });
  $("inputAssetSaveInsertBtn")?.addEventListener("click", () => {
    savePendingInputAsset(true).catch((err) => setStatus(String(err?.message ?? err), true));
  });
  let backdropPressed = false;
  prompt.addEventListener("pointerdown", ev => { backdropPressed = ev.target === prompt; });
  prompt.addEventListener("click", ev => {
    if (backdropPressed && ev.target === prompt) closeInputAssetPrompt();
    backdropPressed = false;
  });
  for (const id of ["inputAssetPromptTitleInput", "inputAssetPromptPreview"]) {
    const el = $(id);
    if (!el) continue;
    for (const type of ["keydown", "keyup", "paste", "cut", "copy"]) {
      el.addEventListener(type, (ev) => ev.stopPropagation());
    }
  }
}

return { handlePaneClipboardPaste, handlePanePasteText, loadInputAssets, bindInputAssetPrompt, closeInputAssetPrompt, showInputAssetPrompt };
};
