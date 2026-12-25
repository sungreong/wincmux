"use strict";
// The regular viewer keeps its live preview behind a modal. The editor owns a
// separate snapshot, including the original workspace/session used for writes.
window.wincmuxViewerEditor = (anchor, snapshot) => {
  const t = key => window.wincmuxI18n.t(key);
  const edit = document.createElement("button");
  edit.id = "viewerEditFile";
  edit.type = "button";
  edit.hidden = true;
  edit.textContent = t("Edit");
  anchor.before(edit);
  let active = false;
  edit.onclick = () => {
    const file = snapshot();
    if (!file || active) return;
    active = true;
    const dialog = document.createElement("dialog");
    dialog.className = "viewer-editor-dialog";
    dialog.setAttribute("aria-labelledby", "viewerEditTitle");
    const title = document.createElement("strong");
    title.id = "viewerEditTitle";
    title.dataset.i18nIgnore = "";
    title.title = title.textContent = file.title;
    const body = document.createElement("div");
    dialog.append(title, body);
    document.body.append(dialog);
    const preview = window.createFocusPreview({
      t,
      request: async data => {
        if (!file.valid()) throw Error(t("The workspace changed. Reopen the file before saving."));
        return file.request(data);
      },
      onExit: async dirty => {
        if (dirty && !await window.confirm(t("Discard unsaved changes?"))) return;
        dialog.close();
      }
    });
    dialog.addEventListener("keydown", event => event.stopPropagation());
    dialog.addEventListener("cancel", event => {
      if (!preview.canClose()) event.preventDefault();
    });
    dialog.addEventListener("close", () => {
      preview.dispose();
      dialog.remove();
      active = false;
      if (file.valid()) file.refresh();
    }, { once: true });
    dialog.showModal();
    preview.open(body, file.path, {kind:"text", text:file.text}, true);
  };
  return visible => { edit.hidden = !visible; };
};
