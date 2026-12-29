"use strict";
let remoteComposerCount = 0;
window.wincmuxRemoteComposer = (request, button, provider = "codex", imageAdapter) => {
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
  let terminalMessage = "";
  let pending = false;
  let handedOff = false;
  let items = [];
  let ready;
  let attachments;
  const queueBusy = new Set();
  const cancelled = window.wincmuxCancelledInputs({ getEditor: () => input, report, onChange: () => renderQueue() });
  async function send(action) {
    if (window.wincmuxVoice?.blocked(input)) return;
    if (handedOff || pending || (!input.value.trim() && !attachments?.hasImages())) return;
    const commandMode = commands.mode() === "command";
    if (commandMode && action !== "agent-submit") return;
    if (!commandMode && action === "agent-submit" && items.length >= 32) return report("대기 입력은 최대 32개입니다.");
    const due_at = !commandMode && !due.hidden && due.value ? new Date(due.value).getTime() : undefined;
    if (due_at !== undefined && (!Number.isFinite(due_at) || due_at <= Date.now())) return report("현재 이후의 예약 시각을 선택하세요.");
    options.hidePopover();
    const draft = input.value;
    try {
      const text = commands.prepare(attachments ? attachments.prepare(draft) : draft);
      window.wincmuxAgentCommandInput.checkSize(text);
      if (message.textContent !== terminalMessage) report("");
      pending = true;
      if (attachments) {
        input.readOnly = true;
        attachments.render();
      }
      await request(commandMode ? "agent-command" : action, { text, due_at });
      attachments?.clear();
      if (input.value === draft) {
        input.value = "";
        panel.closest?.(".remote-input-dialog[open]")?.close();
      }
      due.value = "";
      due.hidden = true;
    } catch (error) {
      const reason = String(error?.message ?? error);
      report(window.wincmuxI18n?.t(reason) ?? reason);
    } finally {
      pending = false;
      if (attachments && !handedOff) {
        input.readOnly = false;
        attachments.render();
      }
      syncMode();
    }
  }
  // 입력창의 초안·첨부와 별개인 메시지 하나를 보낸다. 영수증을 요구해 셸로 돌아간 터미널은 오류로 거부된다.
  // One owner per terminal, shared by dock, modal and floating views.
  let epoch = 0;
  const unresolved = new Map();
  async function requestStandalone(text, { queue: allowQueue, confirm, intent }) {
    if (handedOff || pending) throw Error("Terminal input is in progress. Try again.");
    const immediate = ready === true && !items.length;
    if (intent && intent.epoch !== epoch) return {status:"changed"};
    const previous = intent && unresolved.get(intent.name);
    if (previous && !intent.lookup && intent.replace !== previous.id) return {status:"unknown", intent:previous};
    if (!intent?.lookup && !immediate && !allowQueue) return { status:"not-ready" };
    if (!intent?.lookup && items.length >= 32) throw Error("대기 입력은 최대 32개입니다.");
    confirm();
    pending = true;
    try {
      const payload = {receipt:true};
      if (!intent?.lookup) payload.text = text;
      if (intent) {
        if (!intent.lookup) unresolved.set(intent.name, intent);
        Object.assign(payload, {requestId:intent.id, epoch, lookup:!!intent.lookup});
      }
      const receipt = await request("agent-submit", payload);
      if (intent && ["pending","changed","full"].includes(receipt?.status) && unresolved.get(intent.name)?.id === intent.id) {
        unresolved.delete(intent.name);
      }
      if (intent && ["unknown","changed","full"].includes(receipt?.status)) return {status:receipt.status};
      if (intent?.lookup && receipt?.status === "pending") return {status:"accepted"};
      if (receipt?.status !== "pending") throw Error("대기열 작업 결과를 확인하지 못했습니다. 터미널과 대기열을 확인하세요.");
      return { status: immediate ? "sent" : "queued" };
    } finally { pending = false; }
  }
  const standalone = window.wincmuxProviders.some(p => p.id === provider && p.uiEnabled !== false && p.quickRequest)
    ? { ready: () => ready === true && !items.length, request: requestStandalone, unresolved: () => [...unresolved.values()] } : null;
  function renderQueue() {
    const active = document.activeElement;
    const focus = queue.contains?.(active) ? active.dataset : null;
    let nextFocus;
    queue.replaceChildren();
    window.wincmuxQueueDisclosure(queueDetails, queueSummary, items.length, cancelled.count);
    for (const item of items) {
      const when = item.due_at ? ` · ${new Date(item.due_at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}` : "";
      const delivery = item.stale ? "이전 대화 · 보류" : item.submitting ? "전송 중" : item.pasted ? "초안 확인" : item.paused ? "일시 정지" : "대기";
      const action = (label, method, applyReceipt, params = {}) => {
        const control = button(label, async () => {
          if (queueBusy.has(item.id)) return;
          queueBusy.add(item.id);
          control.disabled = true;
          report("");
          try {
            applyReceipt(await request(method, { item:item.id, ...params }));
          } catch (error) {
            report(String(error?.message ?? error));
          } finally {
            queueBusy.delete(item.id);
            renderQueue();
          }
        });
        control.disabled = queueBusy.has(item.id);
        control.dataset.queueItem = String(item.id);
        control.dataset.queueAction = method;
        if (focus?.queueItem === control.dataset.queueItem && focus.queueAction === method && !control.disabled) nextFocus = control;
        return control;
      };
      const send = !item.stale && !item.pasted && action("↑ 지금 보내기", "agent-send-now", receipt => {
        if (receipt?.status !== "submitted") throw Error("대기열 작업 결과를 확인하지 못했습니다. 터미널과 대기열을 확인하세요.");
        items = items.filter(entry => entry.id !== item.id);
        report("대기 입력을 터미널에 제출했습니다. 에이전트 수신은 확인되지 않았습니다.");
      });
      const toggle = !item.stale && !item.pasted && action(item.paused ? "재개" : "일시 정지", "agent-toggle", receipt => {
        if (typeof receipt?.paused !== "boolean") throw Error("대기열 작업 결과를 확인하지 못했습니다. 터미널과 대기열을 확인하세요.");
        items = items.map(entry => entry.id === item.id ? {...entry, paused:receipt.paused} : entry);
        report(receipt.paused ? "대기 입력을 일시 정지했습니다." : "대기 입력을 재개했습니다.");
      }, {paused:!item.paused});
      const cancel = action("취소", "agent-cancel", receipt => {
        if (receipt?.ok === true) items = items.filter(entry => entry.id !== item.id);
        if (typeof receipt?.restore_text === "string") cancelled.add(receipt.restore_text);
        else if (receipt?.draft_left) report("취소했지만 이미 붙여넣은 초안이 터미널 입력창에 남아 있습니다. 직접 지우거나 제출하세요.");
      });
      queue.append(window.wincmuxQueueRow({
        className: "remote-composer-item", statusText: delivery + when,
        preview: `${delivery}${when} · ${item.preview}`, name: item.preview, send, paused: item.paused,
        toggle, cancel
      }));
    }
    queue.append(...cancelled.rows(button));
    if (focus?.queueAction) (nextFocus ?? (queueSummary.hidden ? input : queueSummary)).focus();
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
  expand.className = "composer-icon-button composer-expand";
  expand.title = "Expand input";
  expand.setAttribute("aria-label", expand.title);
  expand.setAttribute("aria-pressed", "false");
  let dictation;
  const syncMode = () => {
    dictation?.refresh();
    const commandMode = commands.mode() === "command";
    let label = "전송 / 대기열";
    if (ready !== undefined) label = ready && !items.length ? "전송" : "대기열에 추가";
    if (!due.hidden && due.value) label = "예약 전송";
    updateComposerSubmit(submit, submitLabel, commandMode ? "CLI 명령 실행" : label);
    insert.disabled = toggle.disabled = commandMode;
    if (commandMode) due.hidden = true;
    toggleLabel.textContent = due.hidden ? "후속 입력 예약" : "Hide scheduled time";
    toggle.setAttribute("aria-expanded", String(!due.hidden));
  };
  commands.panel.addEventListener("change", syncMode);
  commands.panel.addEventListener("agentmodechange", () => { report(""); syncMode(); attachments?.render(); });
  due.addEventListener("input", syncMode);
  syncMode();
  toolbarActions.append(expand, optionsButton);
  toolbar.append(commands.modeBar, toolbarActions);
  options.append(insert, toggle);
  actions.append(submit);
  entry.append(input, actions);
  panel.append(queueDetails, toolbar, commands.panel, due, entry, options, message);
  dictation = window.wincmuxVoice?.bind({
    editor: input, bar: toolbarActions, entry, options, key: () => panel,
    available: () => !handedOff && !pending && commands.mode() === "message"
  });
  if (imageAdapter) {
    const nodes = document.getElementById("remoteImageControls").content.cloneNode(true);
    toolbarActions.prepend(nodes.querySelector(".terminalImageFiles"), nodes.querySelector(".terminalImageAdd"));
    entry.before(nodes.querySelector(".terminalImages"));
    panel.append(nodes.querySelector(".attachmentPreview"));
    const target = { view: panel, sessionId: options.id };
    attachments = window.workspaceImages.bindComposer({
      editor: input, adapter: imageAdapter, lookup: name => panel.querySelector("." + name),
      getTarget: () => handedOff ? null : target, commandMode: () => commands.mode() === "command",
      showError: report, changed: syncMode
    });
    attachments.render();
  }
  panel.addEventListener("submit", event => event.preventDefault());
  input.addEventListener("keydown", event => {
    if (!event.altKey && !event.isComposing && event.keyCode !== 229 && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      send("agent-submit");
    }
  });
  return {
    panel, state, options,
    floating: () => ({editor:input,commands,attachments,queue,error:message,label:submitLabel,busy:pending||handedOff||!!window.wincmuxVoice?.blocked(input),standalone,
      schedule: async time=>{
        const previous=due.value, hidden=due.hidden;
        const date=new Date(time);
        due.value=new Date(time-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
        due.hidden=false;
        try { await send("agent-submit"); }
        finally { if(input.value) {due.value=previous;due.hidden=hidden;syncMode();} }
      },
      submit: action => send(action==="insert"?"agent-insert":"agent-submit")}),
    handoff() {
      dictation?.dispose();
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
      if (value.request_epoch != null && value.request_epoch !== epoch) {
        epoch = value.request_epoch;
        unresolved.clear();
      }
      items = value.queue ?? [];
      ready = value.terminal_ready === true && value.terminal_prompt_empty === true;
      syncMode();
      renderQueue();
      const nextMessage = value.message ?? "";
      if (nextMessage && terminalMessage !== nextMessage) report(nextMessage);
      else if (!nextMessage && terminalMessage && message.textContent === terminalMessage) report("");
      terminalMessage = nextMessage;
    },
    close() {
      dictation?.dispose();
      for (const node of panel.querySelectorAll("input, textarea, button, select")) node.disabled = true;
      state.textContent = "종료됨";
    }
  };
};
