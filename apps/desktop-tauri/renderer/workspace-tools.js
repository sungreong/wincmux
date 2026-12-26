"use strict";
(() => {
  const byId = id => document.getElementById(id);
  const t = text => window.wincmuxI18n.t(text);
  let state, pending, sshAlias;
  const hints = {
    vscode: "Install VS Code on Windows, then check again.",
    git: "Install Git for Windows or add Git to PATH, then restart WinCMux."
  };
  function reason(tool) {
    if (state === undefined) return t("Checking available tools…");
    if (!state) return t("Could not check tools. Try again.");
    return state[tool] ? "" : t(hints[tool]);
  }
  function apply(button, message) {
    if (!button) return;
    button.dataset.toolTitle ??= button.title;
    button.title = message || t(button.dataset.toolTitle);
    button.disabled = Boolean(message);
    if (message) button.setAttribute("aria-description", message);
    else button.removeAttribute("aria-description");
  }
  function update() {
    const git = reason("git");
    const code = reason("vscode");
    const notes = byId("wsToolNotice");
    if (notes) {
      for (const btn of document.querySelectorAll("#wsQuickActions [data-tool]")) apply(btn,reason(btn.dataset.tool));
      notes.hidden = !(git || code);
      notes.querySelector("span").textContent = [...new Set([code,git].filter(Boolean))].join(" ");
      notes.querySelector("button").disabled = state === undefined;
      apply(byId("viewerGitTab"),git);
      for (const btn of document.querySelectorAll('.launch-viewer-card[data-viewer-tab="git"]')) apply(btn,git);
      const form = byId("workspaceCloneForm");
      if (form && !form.hidden && !byId("workspaceAddMode").disabled) {
        apply(form.querySelector('[type="submit"]'),git);
        const hint=byId("cloneToolHint");
        hint.hidden=!git;
        hint.textContent=git;
      }
    }
    if (sshAlias !== undefined) {
      const btn=byId("openCode");
      btn.hidden=false;
      const why = code || (!sshAlias ? t("Connect using a Windows SSH alias to open this folder in VS Code.") : "");
      apply(btn,why);
      byId("sshCodeHint").textContent=why;
      byId("sshCodeHint").hidden=!why;
    }
  }
  function refresh() {
    if (pending) return pending;
    pending=window.__TAURI__.core.invoke("desktop_action",{action:"workspace-tools",params:{}})
      .then(value=>{state=value;},()=>{state=null;})
      .finally(()=>{pending=null; update();});
    return pending;
  }
  window.wincmuxWorkspaceTools={
    refresh, update,
    gitCard(btn){ if (byId("wsToolNotice")) apply(btn,reason("git")); },
    ssh(alias){ sshAlias=Boolean(alias); update(); void refresh(); }
  };
  if (byId("wsToolNotice")) {
    byId("wsToolNotice").querySelector("button").onclick=()=>{state=undefined;update();void refresh();};
    update();
    void refresh();
  }
  window.addEventListener("focus",()=>{ if (byId("wsToolNotice") || sshAlias !== undefined) void refresh(); });
})();
