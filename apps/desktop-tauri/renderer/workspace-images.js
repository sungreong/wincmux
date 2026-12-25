"use strict";

// Each transport owns storage and returns a path readable by its CLI.
// SSH and Docker must supply their own adapter, never a local fallback.
window.workspaceImages = (() => {
  const fail = message => { throw new Error(window.wincmuxI18n.t(message)); };
  const local = {
    remove: (target, id) => window.wincmux.inputAssetDelete(target.root, id),
    read: (target, id) => window.wincmux.inputAssetRead(target.root, id),
    async save({ root, source }, { dataUrl, title }) {
      if (!root || /[\x00-\x1f"]/.test(root)) fail("Invalid workspace image path.");
      const result = await window.wincmux.inputAssetCreateImage(root, { dataUrl, title, source });
      const relative = result?.asset?.relative_path;
      if (!/^\.wincmux\/input-assets\/images\/[\w-]+\.(png|jpeg|gif|webp)$/.test(relative)) {
        fail("Invalid workspace image path.");
      }
      const separator = root.includes("\\") ? "\\" : "/";
      return { ...result, cliPath: root.replace(/[\\/]+$/, "") + separator + relative.replaceAll("/", separator) };
    }
  };

  function capture(paneId) {
    const ws = selectedWorkspace();
    const view = state.paneViews.get(paneId);
    const sessionId = view?.sessionId;
    const root = ws?.path;
    const workspaceId = ws?.id;
    function validate() {
      if (!root || selectedWorkspace()?.id !== workspaceId || selectedWorkspace()?.path !== root
          || (state.selectedPaneId !== paneId && !window.wincmuxInput?.pinned) || !leafPanes().some(p => p.pane_id === paneId)
          || !sessionId || state.paneViews.get(paneId) !== view || view.detached || view.sessionId !== sessionId) {
        fail("Image paste target changed. Paste again.");
      }
    }
    return { root, source: { pane_id: paneId, session_id: sessionId }, validate };
  }

  async function save(adapter, target, image) {
    target.validate();
    if (image.tooLarge || image.size > 20 * 1024 * 1024) fail("The image exceeds 20 MiB.");
    const result = await adapter.save(target, image);
    target.validate();
    return result;
  }

  function reference(path) {
    return window.wincmuxI18n.t("Please read the image files.") + ' "' + path + '" ';
  }

  async function scaled(dataUrl, width, height, dimensions) {
    const image = new Image();
    image.src = dataUrl;
    await image.decode().catch(() => fail("Could not read the image."));
    if (dimensions) Object.assign(dimensions,{width:image.naturalWidth,height:image.naturalHeight});
    if (image.naturalWidth <= width && image.naturalHeight <= height) return dataUrl;
    const canvas = document.createElement("canvas");
    const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/webp", 0.88);
  }

  async function readFile(file) {
    if (file.size > 20 * 1024 * 1024) fail("The image exceeds 20 MiB.");
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    return { dataUrl, title: file.name, size: file.size, thumbnail: await scaled(dataUrl, 144, 104) };
  }

  function remote(request, valid) {
    const validate = () => {
      if (!valid()) fail("Image paste target changed. Paste again.");
    };
    return {
      capture: () => ({ validate }),
      save: (_, image) => request("image-save", { dataUrl: image.dataUrl, title: image.title }),
      read: (_, assetId) => request("image-read", { assetId }),
      remove: (_, assetId) => request("image-delete", { assetId })
    };
  }

  function bindComposer({ editor, getTarget, commandMode, showError, changed, adapter, lookup = $ }) {
    const add = lookup("terminalImageAdd");
    const picker = lookup("terminalImageFiles");
    const strip = lookup("terminalImages");
    const progress = document.createElement("span");
    progress.setAttribute("role", "status");
    progress.hidden = true;
    strip.before(progress);
    const preview = lookup("attachmentPreview");
    const full = preview.querySelector("img");
    const deleteButton = lookup("attachmentDelete");
    const draw = window.imageMarkup.button(null);
    const setHeading = window.imageMarkup.header(preview,lookup("attachmentTitle"),draw,lookup("attachmentClose"));
    window.imageMarkup.decorate(deleteButton,"trash","Delete file");
    deleteButton.title=window.wincmuxI18n.t("Delete saved image");
    deleteButton.parentElement.className="image-preview-foot";
    const dimensions=document.createElement("small");
    deleteButton.after(dimensions);
    preview.onclose = () => {
      full.removeAttribute("src");
      deleteButton.onclick = null;
      draw.onclick = null;
      draw.onresizeImage = null;
    };
    const drafts = new WeakMap();
    const current = () => {
      const target = getTarget();
      const draft = drafts.get(target?.view);
      return draft?.sessionId === target?.sessionId ? draft : undefined;
    };
    const t = key => window.wincmuxI18n.t(key);
    function attachment(image, result) {
      const stamp = result.cliPath.split(/[\\/]/).pop().match(/^(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(\d{2})_/);
      const uploaded = stamp ? stamp[1] + " " + stamp.slice(2).join(":") : "";
      const title = uploaded ? image.title + " · " + uploaded : image.title;
      return { id: result.asset.id, name: image.title, title, uploaded, size:image.size, thumbnail: image.thumbnail, path: result.cliPath };
    }
    function render() {
      const draft = current();
      add.disabled = !getTarget()?.sessionId || editor.disabled || editor.readOnly || commandMode() || !!draft?.busy;
      strip.hidden = !draft?.items.length;
      strip.replaceChildren();
      progress.hidden = !draft?.busy;
      if (draft?.busy) progress.textContent = t("Saving images…");
      for (const [index, item] of (draft?.items ?? []).entries()) {
        const tile = document.createElement("div");
        tile.className = "attachment-tile";
        const action = (label, className) => {
          const button = document.createElement("button");
          button.className = className;
          button.type = "button";
          button.disabled = editor.readOnly || draft.busy;
          button.title = t(label) + " " + (index + 1) + " · " + item.title;
          button.setAttribute("aria-label", button.title);
          tile.append(button);
          return button;
        };
        const button = action("Preview attachment", "attachment-preview");
        const img = new Image();
        img.src = item.thumbnail;
        img.alt = item.title;
        const remove = action("Remove image", "attachment-remove");
        window.imageMarkup.decorate(remove,"close",remove.title,true);
        button.append(img);
        const detach = () => {
          draft.items = draft.items.filter(entry => entry !== item);
          render();
          changed();
          editor.focus();
        };
        remove.onclick = detach;
        button.onclick = async () => {
          try {
            draft.destination.validate();
            const result = await adapter.read(draft.destination, item.id);
            const original={};
            const url = await scaled(result.data_url, 1600, 1600,original);
            draft.destination.validate();
            if (!draft.items.includes(item) || preview.open || editor.readOnly) return;
            setHeading(item.name,item.uploaded);
            dimensions.textContent = imageSize.describe(original.width,original.height,item.size);
            full.src = url;
            full.alt = item.title;
            const targets=draft.items.slice();
            const commit=async (image, batch) => {
              if (current() !== draft || !draft.items.includes(item) || editor.readOnly || draft.busy) {
                fail("Image paste target changed. Paste again.");
              }
              draft.busy = true;
              try {
                const replacements=[];
                for(const [i,read] of (batch||[()=>image]).entries()){
                  const next=await read();
                  const saved=await save(adapter,draft.destination,next);
                  replacements.push([batch?targets[i]:item,attachment(next,saved)]);
                }
                for(const [old,next] of replacements)Object.assign(old,next);
                preview.close();
              } finally {
                draft.busy = false;
                render();
                changed();
              }
            };
            draw.onclick=()=>window.imageMarkup.open(result.data_url,item.name,commit);
            draw.onresizeImage=action=>imageSize.open(action,result.data_url,item.name,commit,false,targets.map(entry=>({
              title:entry.name,
              read:entry===item ? null : async()=>{
                draft.destination.validate();
                return (await adapter.read(draft.destination,entry.id)).data_url;
              }
            })));
            deleteButton.onclick = async () => {
              if (!await imageSize.confirmDelete(item.name,"Delete the workspace copy and remove the attachment?")) return;
              deleteButton.disabled = true;
              try {
                draft.destination.validate();
                await adapter.remove(draft.destination, item.id);
                preview.close();
                detach();
              } catch (error) {
                preview.close();
                showError(String(error?.message ?? error));
              } finally { deleteButton.disabled = false; }
            };
            preview.showModal();
          } catch (error) { showError(String(error?.message ?? error)); }
        };
        strip.append(tile);
      }
    }
    async function attach(files, target) {
      if (!target || target !== getTarget() || !files.length || add.disabled) return;
      const destination = adapter.capture ? adapter.capture() : capture(target.view.paneId);
      const draft = current() ?? { items: [], sessionId: target.sessionId, destination };
      drafts.set(target.view, draft);
      draft.busy = true;
      showError("");
      render();
      try {
        for (const file of files) {
          const image = await readFile(file);
          const result = await save(adapter, destination, image);
          draft.items.push(attachment(image, result));
        }
      } catch (error) {
        showError(String(error?.message ?? error));
      } finally {
        draft.busy = false;
        render();
        changed();
        if (target === getTarget() && editor.isConnected) editor.focus();
      }
    }
    let pickerTarget;
    add.onclick = () => { pickerTarget = getTarget(); picker.click(); };
    picker.onchange = () => {
      const files = Array.from(picker.files);
      picker.value = "";
      void attach(files, pickerTarget);
    };
    editor.addEventListener("paste", event => {
      const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith("image/"));
      if (!files.length || commandMode()) return;
      event.preventDefault();
      if (current()?.busy) return showError(t("Wait for the images to finish saving."));
      void attach(files, getTarget());
    });
    if (adapter === local) window.addEventListener("wincmux:languagechange", render);
    return {
      render,
      hasImages: () => !!current()?.items.length,
      busy: () => !!current()?.busy,
      attachFile: file => attach([file],getTarget()),
      list: () => (current()?.items || []).map(({id,title,thumbnail})=>({id,title,thumbnail})),
      async preview(id) {
        const draft=current();
        const item=draft?.items.find(entry=>entry.id===id);
        if(!item)fail("Image paste target changed. Paste again.");
        draft.destination.validate();
        const result=await adapter.read(draft.destination,id);
        const url=await scaled(result.data_url,1600,1600);
        draft.destination.validate();
        if(current()!==draft || !draft.items.includes(item))fail("Image paste target changed. Paste again.");
        return {url,name:item.name};
      },
      remove(id) {
        const draft=current();
        if (!draft || draft.busy) return;
        draft.items=draft.items.filter(item=>item.id!==id);
        render();
        changed();
      },
      prepare(question) {
        const draft = current();
        if (draft?.busy) fail("Wait for the images to finish saving.");
        if (!draft?.items.length) return question;
        if (commandMode()) fail("Switch to message mode to send images.");
        draft.destination.validate();
        return reference(draft.items.map(item => item.path).join('" "')) + question;
      },
      clear() { drafts.delete(getTarget()?.view); render(); }
    };
  }

  return { local, remote, capture, save, reference, bindComposer, scaled, readFile };
})();
