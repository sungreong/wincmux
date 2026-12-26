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

  // The docked, dialog and floating inputs share this preview and its editors.
  // The caller supplies storage so SSH and Docker images never fall back to a local path.
  function bindPreview(lookup) {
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
    return async function show({ item, items, dataUrl, store, showError, ready }) {
      const original={};
      const url = await scaled(dataUrl, 1600, 1600,original);
      if (preview.open || !ready()) return;
      setHeading(item.name,item.uploaded);
      dimensions.textContent = imageSize.describe(original.width,original.height,item.size);
      dimensions.title = dimensions.textContent;
      full.src = url;
      full.alt = item.title;
      const commit=async (image, batch) => {
        await store.replace(batch ? batch.map((read,i)=>[items[i].id,read]) : [[item.id,()=>image]]);
        preview.close();
      };
      draw.onclick=()=>window.imageMarkup.open(dataUrl,item.name,commit);
      draw.onresizeImage=action=>imageSize.open(action,dataUrl,item.name,commit,false,items.map(entry=>({
        title:entry.name,
        read:entry.id===item.id ? null : ()=>store.read(entry.id)
      })));
      deleteButton.onclick = async () => {
        if (!await imageSize.confirmDelete(item.name,"Delete the workspace copy and remove the attachment?")) return;
        deleteButton.disabled = true;
        try {
          await store.remove(item.id);
          preview.close();
        } catch (error) {
          preview.close();
          showError(String(error?.message ?? error));
        } finally { deleteButton.disabled = false; }
      };
      preview.showModal();
    };
  }

  function thumbnail(item,index,count,disabled) {
    const tile=document.createElement("div");
    tile.className="attachment-tile";
    const action=(label,cls)=>{
      const button=document.createElement("button");
      button.type="button";
      button.className=cls;
      button.disabled=disabled;
      button.title=window.wincmuxI18n.t(label)+" "+(index+1)+"/"+count+" · "+item.title;
      button.setAttribute("aria-label",button.title);
      tile.append(button);
      return button;
    };
    const button=action("Preview attachment","attachment-preview");
    const img=new Image();
    img.src=item.thumbnail;
    img.alt=item.title;
    button.append(img);
    const remove=action("Remove image","attachment-remove");
    window.imageMarkup.decorate(remove,"close",remove.title,true);
    return {tile,button,remove};
  }
  function focusThumbnail(strip,index,editor){
    const buttons=strip.querySelectorAll(".attachment-preview");
    (buttons[Math.min(index,buttons.length-1)] || editor).focus();
  }

  function bindComposer({ editor, getTarget, commandMode, showError, changed, adapter, lookup = $ }) {
    const add = lookup("terminalImageAdd");
    const picker = lookup("terminalImageFiles");
    const strip = lookup("terminalImages");
    const progress = document.createElement("span");
    progress.setAttribute("role", "status");
    progress.hidden = true;
    strip.before(progress);
    const preview = bindPreview(lookup);
    const drafts = new WeakMap();
    const current = () => {
      const target = getTarget();
      const draft = drafts.get(target?.view);
      return draft?.sessionId === target?.sessionId ? draft : undefined;
    };
    const t = key => window.wincmuxI18n.t(key);
    function find(draft, id) {
      const item = draft?.items.find(entry => entry.id === id);
      if (!item || current() !== draft) fail("Image paste target changed. Paste again.");
      return item;
    }
    async function readImage(draft, id) {
      find(draft,id);
      draft.destination.validate();
      const result = await adapter.read(draft.destination, id);
      draft.destination.validate();
      find(draft,id);
      return result.data_url;
    }
    // Replacements apply together, after every edited copy has been saved.
    async function locked(draft, work) {
      if (!draft || current() !== draft || editor.readOnly || draft.busy) fail("Image paste target changed. Paste again.");
      draft.busy = true;
      render();
      try { return await work(); }
      finally {
        draft.busy = false;
        render();
        changed();
      }
    }
    const saveCopy = async (draft, image) => attachment(image,await save(adapter,draft.destination,image));
    const replaceImages = (draft, pairs) => {
      for (const [item,next] of pairs.map(([id,next])=>[find(draft,id),next])) Object.assign(item,next);
    };
    async function deleteImage(draft, id) {
      const item = find(draft,id);
      draft.destination.validate();
      await adapter.remove(draft.destination, id);
      draft.items = draft.items.filter(entry => entry !== item);
      render();
      changed();
    }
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
        const {tile,button,remove}=thumbnail(item,index,draft.items.length,editor.readOnly || draft.busy);
        remove.onclick = () => {
          draft.items = draft.items.filter(entry => entry !== item);
          render();
          changed();
          focusThumbnail(strip,index,editor);
        };
        button.onclick = async () => {
          try {
            const dataUrl = await readImage(draft,item.id);
            await preview({
              item, items:draft.items.slice(), dataUrl, showError,
              ready:()=>draft.items.includes(item) && !editor.readOnly,
              store:{
                read:id=>readImage(draft,id),
                replace:pairs=>locked(draft,async()=>{
                  const copies=[];
                  for(const [id,read] of pairs)copies.push([id,await saveCopy(draft,await read())]);
                  replaceImages(draft,copies);
                }),
                async remove(id) {
                  await deleteImage(draft,id);
                  editor.focus();
                }
              }
            });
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
    return {
      render,
      hasImages: () => !!current()?.items.length,
      busy: () => !!current()?.busy,
      attachFile: file => attach([file],getTarget()),
      list: () => (current()?.items || []).map(({id,title,thumbnail})=>({id,title,thumbnail})),
      // The floating window runs the same preview; these calls keep storage with this terminal.
      async preview(id) {
        const draft=current();
        const dataUrl=await readImage(draft,id);
        const info=({id,name,title,uploaded,size})=>({id,name,title,uploaded,size});
        return {item:info(find(draft,id)),items:draft.items.map(info),dataUrl};
      },
      read: id => readImage(current(),id),
      async saveCopy(id,image) {
        const draft=current();
        find(draft,id);
        return locked(draft,async()=>{
          const copy=await saveCopy(draft,image);
          (draft.copies??=new Map()).set(copy.id,copy);
          return copy.id;
        });
      },
      replace(pairs) {
        const draft=current();
        return locked(draft,()=>{
          const copies=pairs.map(([id,copy])=>[id,draft.copies?.get(copy) || fail("Image paste target changed. Paste again.")]);
          replaceImages(draft,copies);
          draft.copies.clear();
        });
      },
      deleteFile: id => deleteImage(current(),id),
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

  return { local, remote, capture, save, reference, bindComposer, bindPreview, thumbnail, focusThumbnail, scaled, readFile };
})();
