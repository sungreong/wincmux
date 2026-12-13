"use strict";
window.wincmuxViewerFilters = function(form, fields, extensions, scopeName) {
  const t = key=>window.wincmuxI18n.t(key);
  let summary = form.querySelector(".viewer-filter-summary");
  if (!summary) {
    summary = document.createElement("div");
    summary.className = "viewer-filter-summary";
    form.append(summary);
  }
  summary.replaceChildren();
  function chip(label, reset) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.textContent = label + " ×";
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
  return summary.childElementCount;
};
