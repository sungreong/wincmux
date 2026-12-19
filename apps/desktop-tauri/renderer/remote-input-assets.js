"use strict";

window.bindRemoteInputAssets = ({ rpc, invoke, focused, reveal, report }) => {
  const el = id => document.getElementById(id);
  const dialog = el("inputAssetsDialog");
  const area = el("wsInputAssets");
  const picker = el("inputAssetsPicker");
  const status = el("inputAssetsStatus");
  const clipboard = (action, params = {}) => invoke("desktop_action", { action, params });
  let pane;
  let assets = new Map();
  const t = key => window.wincmuxI18n.t(key);
  function valid(record) {
    return record?.id && !record.ended && record === focused() && pane === record;
  }
  function guard(record) {
    if (!valid(record)) throw Error(t("Image paste target changed. Paste again."));
  }
  function select(record) {
    pane = record;
    guard(record);
  }
  function workspace() {
    guard(pane);
    return { id: pane.id, path: pane.environment.project.path };
  }
  function setStatus(message, error) {
    if (dialog.open) status.textContent = message;
    else if (error) report(message);
    else window.wincmuxToast?.show(message);
  }
  async function call(action, params = {}) {
    const record = pane;
    guard(record);
    const result = await rpc(action, { ...params, id: record.id });
    guard(record);
    return result;
  }
  const imageAdapter = workspaceImages.remote(call, () => valid(pane));
  function capture(id) {
    const record = pane;
    guard(record);
    if (record.id !== id) throw Error(t("Terminal is no longer available."));
    return { validate: () => guard(record) };
  }
  const kind = id => id.endsWith(".md") ? "snippet" : "image";
  async function importFiles(files) {
    const target = capture(pane.id);
    let result;
    for (const file of files) {
      const image = await workspaceImages.readFile(file);
      result = await workspaceImages.save(imageAdapter, target, image);
    }
    return result;
  }
  const api = {
    clipboardRead: () => clipboard("clipboard-read"),
    clipboardReadImage: () => clipboard("clipboard-read-image"),
    clipboardWrite: text => clipboard("clipboard-write", { text }),
    async inputAssetsList() {
      const result = await call("assets-list");
      assets = new Map(result.assets.map(asset => [asset.id, asset]));
      return result;
    },
    async inputAssetRead(_, assetId) {
      const asset = assets.get(assetId);
      if (!asset) throw Error(t("Input asset unavailable."));
      return { asset, ...await call(kind(assetId) + "-read", { assetId }) };
    },
    inputAssetCreateText: (_, params) => call("snippet-save", params),
    inputAssetRename: (_, assetId, title) => call("asset-title", { assetId, title }),
    inputAssetDelete: (_, assetId) => call(kind(assetId) + "-delete", { assetId }),
    async inputAssetReveal(root, id) {
      guard(pane);
      const asset = assets.get(id);
      dialog.close();
      await reveal(inputAssetAbsolutePath(root, asset.relative_path), pane.environment, pane.id);
    },
    importFiles,
    inputAssetPickFile() {
      const record = pane;
      return new Promise((resolve, reject) => {
        picker.value = "";
        picker.oncancel = () => resolve(null);
        picker.onchange = () => {
          if (!valid(record)) return reject(Error(t("Image paste target changed. Paste again.")));
          importFiles(Array.from(picker.files)).then(resolve, reject);
        };
        picker.click();
      });
    }
  };
  const ui = window.createInputAssets({
    api, imageAdapter, capture, selectedWorkspace: workspace, setStatus,
    paneId: () => pane?.id, sessionId: id => id, revealLabel: "Files",
    async writeTextToPaneChunked(id, value) {
      capture(id).validate();
      if (dialog.open) dialog.close();
      pane.term.paste(value);
      pane.term.focus();
    }
  });
  ui.bindInputAssetPrompt();
  const overlay = el("inputAssetPromptOverlay");
  dialog.addEventListener("close", () => {
    ui.closeInputAssetPrompt();
    document.body.append(overlay);
    area.style.display = "none";
    area.replaceChildren();
    area.dataset.assets = "[]";
    assets.clear();
  });
  el("inputAssetsClose").onclick = () => dialog.close();
  el("inputAssetsBtn").onclick = async () => {
    try {
      select(focused());
      const ws = workspace();
      el("inputAssetsLocation").textContent = ws.path;
      status.textContent = "";
      dialog.append(overlay);
      dialog.showModal();
      await ui.loadInputAssets(ws);
    } catch (error) { report(error); }
  };
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !overlay.hidden && !document.querySelector(".asset-zoom[open],.image-markup[open],.image-size-dialog[open],.asset-confirm[open]")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      ui.closeInputAssetPrompt();
    }
  }, true);
  return {
    async preview(record) {
      try {
        select(record);
        await ui.handlePaneClipboardPaste(record.id, true);
      } catch (error) { report(error); }
    },
    longPaste(record, text) {
      try {
        select(record);
        ui.showInputAssetPrompt({ paneId: record.id, text });
      } catch (error) { report(error); }
    }
  };
};
