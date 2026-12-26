"use strict";
(() => {
  const settings = document.getElementById("terminalRendererDialog");
  const opener = document.getElementById("agentCommandManagerBtn");
  const floating = document.getElementById("commandTools");
  if (!floating && (!settings || !opener)) return;
  const el = (tag, className, text, parent) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    parent?.append(node);
    return node;
  };
  const icon = (button, name) => {
    if (typeof paneIcon !== "undefined" && paneIcon[name]) {
      button.classList.add("agent-manager-icon");
      button.innerHTML = paneIcon[name];
    }
  };
  const dialog = document.createElement("dialog");
  dialog.className = "agent-command-manager";
  dialog.setAttribute("aria-labelledby", "agentCommandManagerTitle");
  const header = el("header", "", "", dialog);
  const title = el("h2", "", "명령·스킬 관리", header);
  title.id = "agentCommandManagerTitle";
  const close = el("button", "agent-manager-close", "닫기", header);
  close.type = "button";
  close.title = "닫기";
  close.setAttribute("aria-label", "닫기");
  close.addEventListener("click", () => dialog.close());

  const label = el("label", "agent-manager-field");
  el("span", "", "명령 또는 스킬", label);
  const input = el("textarea", "", "", label);
  input.rows = 1;
  input.maxLength = 200;
  input.spellcheck = false;
  input.placeholder = "예: /goal 또는 $my-skill";
  const commands = window.wincmuxAgentCommandInput.create(input);
  const panel = commands.panel;
  panel.open = true;
  panel.classList.add("agent-manager-panel");

  const pick = cls => panel.querySelector(cls);
  const provider = pick(".agent-command-provider");
  const mode = pick(".agent-command-mode");
  const saved = pick(".agent-command-saved");
  const description = pick(".agent-command-description");
  const save = pick(".agent-command-save");
  const remove = pick(".agent-command-remove");
  const reload = pick(".agent-command-reload");
  const reference = pick(".agent-command-reference");
  const hint = pick(".agent-command-hint");
  const source = pick(".agent-command-source");
  const scope = pick(".agent-command-scope");
  const feedback = pick(".agent-command-feedback");
  const row = pick(".agent-command-row");
  const field = (text, control, className) => {
    const wrap = el("label", "agent-manager-field " + (className || ""));
    el("span", "", text, wrap);
    wrap.append(control);
    return wrap;
  };

  const targets = el("div", "agent-manager-targets");
  targets.append(field("명령 대상 에이전트", provider), field("입력 처리 방식", mode));
  const select = el("section", "agent-manager-select");
  select.append(field("명령·스킬 선택", saved), scope);
  const edit = el("section", "agent-manager-edit");
  edit.append(label, field("명령 설명", description));
  edit.append(source);

  const actions = el("div", "agent-manager-actions");
  actions.setAttribute("role", "group");
  actions.setAttribute("aria-label", "Command management actions");
  reload.title = "워크스페이스 스킬 새로고침";
  reload.setAttribute("aria-label", reload.title);
  const workspace = el("button", "agent-manager-workspace", "Workspace skills");
  workspace.type = "button";
  workspace.addEventListener("click", () => {
    if (floating) floating.dispatchEvent(new Event("workspace-skills"));
    else document.getElementById("workspaceSkillsBtn")?.click();
  });
  actions.append(save, remove, reload, workspace);

  const help = el("details", "agent-manager-help");
  el("summary", "", "Help", help);
  el("p", "", "에이전트별 기본 예시와 내 명령을 관리합니다. 목록 밖의 스킬도 입력창에서 실행할 수 있습니다.", help);
  help.append(hint, reference);

  row.remove();
  panel.append(targets, select, edit, actions, feedback, help);
  dialog.append(panel);
  document.body.append(dialog);
  function open() {
    settings?.close();
    if (floating) commands.setProvider(floating.dataset.provider);
    icon(close, "close");
    icon(reload, "refresh");
    commands.reload();
    void commands.reloadSkills();
    dialog.showModal();
    saved.focus();
  }
  opener?.addEventListener("click", open);
  window.wincmuxAgentCommandManager = { open };
})();
