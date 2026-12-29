"use strict";
window.wincmuxFolderSaveState = (button, path, registered) => {
  const icon = registered ? "folderSaved" : "folderAdd";
  if (button.dataset.paneIcon !== icon) {
    button.dataset.paneIcon = icon;
    button.innerHTML = paneIcon[icon];
  }
  button.title = registered ? window.wincmuxI18n.t("{path} saved").replace("{path}", () => path)
    : window.wincmuxI18n.t("Save selected folder");
  button.setAttribute("aria-label", button.title);
};
window.wincmuxViewerFilters = function(form, fields, extensions, scopeName) {
  const t = key=>window.wincmuxI18n.t(key);
  let summary = form.querySelector(".viewer-filter-summary");
  if (!summary) {
    summary = document.createElement("div");
    summary.className = "viewer-filter-summary";
    form.append(summary);
  }
  const active = document.activeElement;
  const index = [...summary.children].indexOf(active);
  const previousKey = active?.dataset.filterKey;
  summary.replaceChildren();
  function chip(label, reset) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.dataset.filterKey = label;
    chip.dataset.i18nIgnore = "";
    chip.title = t("Remove filter") + " · " + label;
    chip.setAttribute("aria-label", chip.title);
    const mark = document.createElement("span");
    mark.setAttribute("aria-hidden","true");
    mark.textContent = " ×";
    chip.append(label,mark);
    chip.onclick = () => { reset(); form.requestSubmit(); };
    summary.append(chip);
  }
  for (const [field,label] of [[fields.content,"Contents"],[fields.exclude,"Exclude"]]) {
    if (field.value.trim()) chip(t(label)+" "+field.value.trim(),()=>{
      field.value = ""; field.dispatchEvent(new Event("input"));
    });
  }
  if (fields.scope.checked) chip(t("Folder")+" "+scopeName,()=>{
    fields.scope.checked=false; fields.scope.dispatchEvent(new Event("change"));
  });
  for(const ext of extensions.values()) chip("."+ext,()=>extensions.remove(ext));
  if (index >= 0) {
    const buttons = [...summary.children];
    const target = buttons.find(button=>button.dataset.filterKey===previousKey)
      ?? buttons[Math.min(index,buttons.length-1)] ?? form.querySelector("#viewerSearchInput,#search");
    target?.focus();
  }
  const count = summary.childElementCount;
  const toggle = form.querySelector('[data-pane-icon="filter"]');
  toggle.classList.toggle("is-filtered", count > 0);
  if (count) toggle.dataset.count = String(count);
  else delete toggle.dataset.count;
  toggle.title = count ? t("Filters {count}").replace("{count}", String(count)) : t("Filters");
  toggle.setAttribute("aria-label", toggle.title);
  return count;
};
