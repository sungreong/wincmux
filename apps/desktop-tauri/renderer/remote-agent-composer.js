"use strict";
let remoteComposerCount = 0;
window.wincmuxRemoteComposer = (request, button, provider = "codex") => {
  const panel = document.createElement("form");
  panel.className = "remote-composer agent-composer-form";
  const icon = (control, name, label) => {
    control.innerHTML = paneIcon[name];
    if (label) {
      control.className = "composer-icon-button";
      control.title = label;
      control.setAttribute("aria-label", label);
    }
    return control;
  };
  const input = document.createElement("textarea");
  input.rows = 1;
  input.placeholder = "메시지 입력 (Ctrl+Enter로 전송 또는 대기열 추가)";
  input.setAttribute("aria-label", "에이전트 메시지");
  const commands = window.wincmuxAgentCommandInput.create(input, provider, true, true);
  commands.setActive(window.wincmuxProviders.some(p => p.id === provider && p.quick));
  const queue = document.createElement("div");
  queue.className = "remote-composer-queue";
  const queueDetails = document.createElement("details");
  queueDetails.className = "composer-queue";
  queueDetails.hidden = true;
  const queueSummary = document.createElement("summary");
  queueDetails.append(queueSummary, queue);
  const message = document.createElement("span");
  message.className = "remote-composer-message";
  message.setAttribute("role", "status");
  message.hidden = true;
  const state = document.createElement("span");
  state.className = "remote-agent-state";
  state.textContent = "시작 중";
  const actions = document.createElement("div");
  actions.className = "remote-composer-actions";
  const toolbar = document.createElement("div");
  toolbar.className = "composer-toolbar";
  const toolbarActions = document.createElement("div");
  toolbarActions.className = "composer-toolbar-actions";
  const entry = document.createElement("div");
  entry.className = "composer-entry";
  const options = document.createElement("div");
  options.id = `remote-composer-options-${++remoteComposerCount}`;
  options.className = "composer-options";
  options.setAttribute("popover", "auto");
  const optionsButton = icon(button("입력 옵션"), "more");
  optionsButton.className = "composer-icon-button";
  optionsButton.title = "입력 옵션";
  optionsButton.setAttribute("aria-label", "입력 옵션");
  optionsButton.setAttribute("aria-controls", options.id);
  optionsButton.setAttribute("popovertarget", options.id);
  const due = document.createElement("input");
  due.type = "datetime-local";
  due.setAttribute("aria-label", "후속 입력 시각");
  due.hidden = true;
  const report = error => {
    message.textContent = error;
    message.hidden = !error;
  };
  let pending = false;
  let handedOff = false;
  let items = [];
  let ready;
  async function send(action) {
    if (handedOff || pending || !input.value.trim()) return;
    const commandMode = commands.mode() === "command";
    if (commandMode && action !== "agent-submit") return;
    if (!commandMode && action === "agent-submit" && items.length >= 32) return report("대기 입력은 최대 32개입니다.");
    const due_at = !commandMode && !due.hidden && due.value ? new Date(due.value).getTime() : undefined;
    if (due_at !== undefined && (!Number.isFinite(due_at) || due_at <= Date.now())) return report("현재 이후의 예약 시각을 선택하세요.");
    options.hidePopover();
    const draft = input.value;
    try {
      const text = commands.prepare(draft);
      pending = true;
      await request(commandMode ? "agent-command" : action, { text, due_at });
      if (input.value === draft) input.value = "";
      due.value = "";
      due.hidden = true;
    } catch (error) {
      report(String(error));
    } finally {
      pending = false;
      syncMode();
    }
  }
  const toggle = icon(button("후속 예약", () => {
    options.hidePopover();
    due.hidden = !due.hidden;
    if (due.hidden) input.focus();
    else due.focus();
    syncMode();
  }), "clock");
  const toggleLabel = document.createElement("span");
  toggle.append(toggleLabel);
  const submit = icon(button("전송 / 대기열", () => send("agent-submit")), "send");
  submit.className = "composer-submit";
  const submitLabel = document.createElement("span");
  submitLabel.className = "composer-submit-label";
  submit.append(submitLabel);
  const insert = icon(button("삽입만", () => send("agent-insert")), "insert");
  insert.append(document.createTextNode("삽입만"));
  let expanded = false;
  const expand = icon(button("Expand input", () => {
    expanded = !expanded;
    panel.classList.toggle("remote-composer-expanded", expanded);
    expand.setAttribute("aria-pressed", String(expanded));
    expand.title = expanded ? "Collapse input" : "Expand input";
    expand.setAttribute("aria-label", expand.title);
    input.focus();
  }), "expandInput");
  expand.className = "composer-icon-button";
  expand.title = "Expand input";
  expand.setAttribute("aria-label", expand.title);
  expand.setAttribute("aria-pressed", "false");
  const syncMode = () => {
    const commandMode = commands.mode() === "command";
    let label = "전송 / 대기열";
    if (ready !== undefined) label = ready && !items.length ? "전송" : "대기열에 추가";
    if (!due.hidden && due.value) label = "예약 전송";
    submit.title = submitLabel.textContent = commandMode ? "CLI 명령 실행" : label;
    insert.disabled = toggle.disabled = commandMode;
    if (commandMode) due.hidden = true;
    toggleLabel.textContent = due.hidden ? "후속 입력 예약" : "Hide scheduled time";
    toggle.setAttribute("aria-expanded", String(!due.hidden));
  };
  commands.panel.addEventListener("change", syncMode);
  commands.panel.addEventListener("agentmodechange", () => { report(""); syncMode(); });
  due.addEventListener("input", syncMode);
  syncMode();
  toolbarActions.append(expand, optionsButton);
  toolbar.append(commands.modeBar, toolbarActions);
  options.append(insert, toggle);
  actions.append(submit);
  entry.append(input, actions);
  panel.append(queueDetails, toolbar, commands.panel, due, entry, options, message);
  panel.addEventListener("submit", event => event.preventDefault());
  input.addEventListener("keydown", event => {
    if (!event.isComposing && event.keyCode !== 229 && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      send("agent-submit");
    }
  });
  return {
    panel, state,
    handoff() {
      handedOff = true;
      state.remove();
      queueDetails.remove();
      toolbar.remove();
      actions.remove();
      commands.panel.remove();
      due.remove();
      options.remove();
      if (input.value.trim()) {
        input.readOnly = true;
        input.setAttribute("aria-label", "종료된 에이전트의 미전송 초안");
        report("에이전트가 종료되어 초안이 전송되지 않았습니다. 필요하면 복사해 사용하세요.");
      } else {
        panel.remove();
      }
    },
    update(value) {
      const status = { working:"작업 중", idle:"입력 가능", done:"작업 완료", blocked:"확인 필요", error:"오류", unknown:"상태 확인 중" };
      state.textContent = status[value.state] ?? "상태 확인 중";
      state.dataset.state = value.state || "unknown";
      state.title = value.hook?.received
        ? `${window.wincmuxProviders.find(p => p.id === value.hook.provider)?.label ?? value.hook.provider} 훅 수신 · ${value.hook.count}회 · 최근 ${value.hook.last_event}`
        : value.source === "pattern" && value.state === "done" ? "터미널에서 작업 완료를 감지했습니다." : "훅 수신 전 · 터미널 출력으로 상태를 감지합니다.";
      items = value.queue ?? [];
      ready = value.terminal_ready === true && value.terminal_prompt_empty === true;
      syncMode();
      queue.replaceChildren();
      queueDetails.hidden = !items.length;
      if (!items.length) queueDetails.open = false;
      queueSummary.textContent = `Waiting input (${items.length})`;
      for (const item of items) {
        const row = document.createElement("div");
        row.className = "remote-composer-item";
        const label = document.createElement("span");
        const when = item.due_at ? ` · ${new Date(item.due_at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}` : "";
        const delivery = item.submitting ? "전송 중" : item.pasted ? "초안 확인" : item.paused ? "일시 정지" : "대기";
        label.textContent = `${delivery}${when} · ${item.preview}`;
        row.append(label);
        if (!item.pasted) {
          const sendNow = icon(button("↑ 지금 보내기", () => {
            sendNow.disabled = true;
            request("agent-send-now", { item:item.id }).catch(error => { report(String(error)); sendNow.disabled = false; });
          }), "send", "지금 보내기");
          sendNow.title = "대기 순서를 건너뛰고 터미널에 즉시 입력합니다. 에이전트 수신은 확인되지 않을 수 있습니다.";
          const action = item.paused ? "재개" : "일시 정지";
          row.append(sendNow, icon(button(action, () => request("agent-toggle", { item:item.id }).catch(error => report(String(error)))),
            item.paused ? "start" : "pause", action));
        }
        row.append(icon(button("취소", () => request("agent-cancel", { item:item.id }).catch(error => report(String(error)))), "close", "취소"));
        queue.append(row);
      }
      report(value.message ?? "");
    },
    close() {
      for (const node of panel.querySelectorAll("input, textarea, button, select")) node.disabled = true;
      state.textContent = "종료됨";
    }
  };
};
