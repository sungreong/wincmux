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
    <button data-${actionName}="asset-mode" data-mode="brief" class="${current === "brief" ? "active" : ""}">Brief</button>
    <button data-${actionName}="asset-mode" data-mode="detail" class="${current === "detail" ? "active" : ""}">Detail</button>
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
let pendingInputAssetPrompt = null;
function showInputAssetPrompt({ paneId, text }) {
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
  if (title) title.textContent = "Long paste detected";
  titleInput.value = defaultInputAssetTitle(text);
  const lines = String(text).split(/\r?\n/).length;
  meta.replaceChildren(inputAssetFormatSize(textByteLength(text))+" · ",window.wincmuxI18n.t(lines===1?"1 line":lines+" lines"));
  preview.value = String(text).slice(0, 4000);
  preview.readOnly = true;
  preview.hidden = false;
  if (imagePreview) imagePreview.hidden = true;
  if (imagePreviewImg) imagePreviewImg.removeAttribute("src");
  if (pasteDirectBtn) pasteDirectBtn.hidden = false;
  overlay.hidden = false;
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
  titleInput.focus();
  titleInput.select();
  return true;
}

function closeInputAssetPrompt() {
  const overlay = $("inputAssetPromptOverlay");
  if (overlay) overlay.hidden = true;
  $("inputAssetImagePreviewImg")?.removeAttribute("src");
  pendingInputAssetPrompt = null;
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
      await loadInputAssets(ws);
    }
  } catch (err) {
    setStatus(String(err?.message ?? err), true);
  } finally { pending.saving = false; }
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
  const actions = brief
    ? [
      ["view", "View"],
      ["insert", "Insert"],
      ["insert-path", "Path"],
      ["copy", "Copy"]
    ]
    : [
      ["view", "View"],
      ["insert", "Insert"],
      ["insert-path", "Path"],
      ["copy", "Copy"],
      ["rename", "Rename"],
      ["reveal", revealLabel],
      ["delete", "Delete", "danger"]
    ];
  return `<div class="input-asset-item ${brief ? "input-asset-item-brief" : "input-asset-item-detail"}" data-input-asset-id="${htmlEscape(asset.id)}">
    <div class="input-asset-item-main">
      <div class="input-asset-row">
        <span class="input-asset-type">${icon}</span>
        <span data-i18n-ignore class="input-asset-name" title="${htmlEscape(asset.title)}">${htmlEscape(asset.title)}</span>
        <span class="input-asset-meta input-asset-meta-inline">${htmlEscape(inputAssetFormatSize(asset.size))}</span>
      </div>
      <div data-i18n-ignore class="input-asset-path" title="${htmlEscape(asset.relative_path)}">${htmlEscape(asset.relative_path)}</div>
      ${asset.preview && asset.preview !== asset.relative_path ? `<div data-i18n-ignore class="input-asset-preview" title="${htmlEscape(asset.preview)}">${htmlEscape(asset.preview)}</div>` : ""}
      <div class="input-asset-meta">${htmlEscape(inputAssetFormatSize(asset.size))}${date ? ` · ${htmlEscape(date)}` : ""}</div>
    </div>
    <div class="input-asset-actions">
      ${actions.map(([action, label, cls]) => `<button data-input-action="${action}"${cls ? ` class="${cls}"` : ""}>${label}</button>`).join("")}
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
    : '<div class="input-asset-empty">No input assets yet. Long paste snippets and imported images will appear here.</div>';
  return `<div class="input-asset-toolbar">
    <div>
      <div class="input-asset-title">Input Assets</div>
      <div class="input-asset-subtitle">.wincmux/input-assets · <span>Text</span> ${textCount} · <span>Images</span> ${imageCount}</div>
    </div>
    <div class="input-asset-toolbar-actions">
      ${renderAssetModeToggle("input-action", currentMode)}
      <button data-input-action="new-text">New Text</button>
      <button data-input-action="import-image">Import Image</button>
      <button data-input-action="refresh">Refresh</button>
    </div>
  </div>
  <div class="input-assets-layout input-assets-${currentMode}">
    <div id="inputAssetBrowser" class="input-asset-browser">${body}</div>
    <div id="inputAssetViewer" class="input-asset-viewer">
      <div class="input-asset-viewer-empty">
        <div class="input-asset-viewer-empty-title">Select an input asset</div>
        <div>긴 텍스트는 전체 내용 확인 후 삽입하고, 이미지는 경로를 삽입합니다.</div>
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

async function loadInputAssets(ws) {
  const area = $("wsInputAssets");
  if (!area || !ws?.path) return;
  if (area.style.display !== "none" && area.dataset.wsId === ws.id) {
    area.style.display = "none";
    const panel = $("wsInfoPanel");
    if (panel) panel.classList.remove("ws-info-panel-input-assets");
    const summaryEl = $("wsSessionSummary");
    if (summaryEl) summaryEl.style.display = "";
    return;
  }
  const panel = $("wsInfoPanel");
  if (panel) {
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
  area.dataset.wsId = ws.id;
  area.style.display = "";
  area.innerHTML = '<div class="input-asset-loading">Loading input assets...</div>';
  try {
    const result = await api.inputAssetsList(ws.path);
    area.dataset.assets = JSON.stringify(result?.assets ?? []);
    area.dataset.mode = area.dataset.mode || storedAssetMode("input");
    area.innerHTML = renderInputAssets(result, area.dataset.mode);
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
          await refreshInputAssets(ws);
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

async function refreshInputAssets(ws) {
  const area = $("wsInputAssets");
  if (area) area.style.display = "none";
  await loadInputAssets(ws);
}

async function importInputAssetByPath(ws, filePath) {
  try {
    await api.inputAssetImportFile(ws.path, { filePath, kind: "image" });
    setStatus("Image input asset imported");
    await refreshInputAssets(ws);
  } catch (err) {
    setStatus(String(err?.message ?? err), true);
  }
}

async function handleInputAssetClick(ev, ws) {
  const button = ev.target.closest("[data-input-action]");
  if (!button) return;
  const action = button.dataset.inputAction;
  if (action === "refresh") {
    await refreshInputAssets(ws);
    return;
  }
  if (action === "asset-mode") {
    const area = $("wsInputAssets");
    if (!area) return;
    area.dataset.mode = persistAssetMode("input", button.dataset.mode);
    area.innerHTML = renderInputAssets({ assets: currentInputAssetList() }, area.dataset.mode);
    return;
  }
  if (action === "new-text") {
    showInputAssetPrompt({ paneId: currentPane(), text: "" });
    const preview = $("inputAssetPromptPreview");
    if (preview) preview.readOnly = false;
    return;
  }
  if (action === "import-image") {
    try {
      const result = await api.inputAssetPickFile(ws.path);
      if (result?.asset) {
        setStatus("Image input asset imported");
        await refreshInputAssets(ws);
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
    await api.inputAssetRename(ws.path, viewer.dataset.assetId, input.value).catch((err) => setStatus(String(err?.message ?? err), true));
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
    await refreshInputAssets(ws);
  }
}

async function openInputAssetViewer(ws, asset) {
  const viewer = $("inputAssetViewer");
  if (!viewer) return;
  viewer.dataset.assetId = asset.id;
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
        await refreshInputAssets(ws);
        await openInputAssetViewer(ws,saved.asset);
      });
    });
  } catch (err) {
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
  document.body.insertAdjacentHTML("beforeend",`    <div id="inputAssetPromptOverlay" class="input-asset-prompt-overlay" hidden>
      <section class="input-asset-prompt" role="dialog" aria-modal="true" aria-labelledby="inputAssetPromptTitle">
        <div class="input-asset-prompt-header">
          <div>
            <h2 id="inputAssetPromptTitle">Long paste detected</h2>
            <p id="inputAssetPromptMeta"></p>
          </div>
          <button id="inputAssetPromptCloseBtn" title="Cancel">x</button>
        </div>
        <input id="inputAssetPromptTitleInput" class="input-asset-title-input" placeholder="Asset title" />
        <textarea id="inputAssetPromptPreview" class="input-asset-prompt-preview" readonly></textarea>
        <div id="inputAssetImagePreview" class="input-asset-image-prompt-preview" hidden>
          <img id="inputAssetImagePreviewImg" alt="Image asset preview" />
        </div>
        <div class="input-asset-prompt-actions">
          <button id="inputAssetPasteDirectBtn">Paste Directly</button>
          <button id="inputAssetSaveOnlyBtn">Save Asset</button>
          <button id="inputAssetSaveInsertBtn">Save + Insert</button>
        </div>
      </section>
    </div>`);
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
  $("inputAssetPromptOverlay")?.addEventListener("click", (ev) => {
    if (ev.target === $("inputAssetPromptOverlay")) closeInputAssetPrompt();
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
