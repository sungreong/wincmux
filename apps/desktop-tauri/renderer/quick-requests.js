"use strict";
// 스킬 설치 없이 일반 메시지로 보내는 빠른 요청. 로컬·SSH·Docker·플로팅 입력창이 같은 화면을 쓴다.
// source()는 현재 입력 대상을 돌려주고, 실제 전송은 대상별 standalone.request가 맡는다.
window.wincmuxQuickRequests = (() => {
  const t = text => window.wincmuxI18n?.t(text) ?? text;
  const english = () => (window.wincmuxI18n?.language ?? document.documentElement.lang) === "en";
  const filled = value => typeof value === "string" && value.trim() !== "";
  // 첫 글자가 #, /, $, !이면 CLI가 메시지가 아닌 입력으로 해석할 수 있다. 제목 줄은 빼고 나머지는 제공하지 않는다.
  const plain = text => text.replace(/^\s*#[^\n]*(?:\n+|$)/, "").trim();
  const items = () => (Array.isArray(window.wincmuxBuiltinSkills) ? window.wincmuxBuiltinSkills : [])
    .filter(item => item && /^wincmux-[a-z0-9-]+$/.test(item.name)
      && ["title", "titleEn", "prompt", "promptEn"].every(key => filled(item[key]))
      && [item.prompt, item.promptEn].every(text => plain(text) && !/^[/$!#]/.test(plain(text))));
  const title = item => english() ? item.titleEn : item.title;
  const prompt = item => plain(english() ? item.promptEn : item.prompt);
  // 창·세션·연결은 key가, 같은 세션 안의 에이전트 교체는 provider가 구분한다.
  const identity = target => target?.key && !target.shell ? JSON.stringify([target.key, target.info?.provider || "", target.info?.request_epoch ?? 0]) : "";
  const matches = (session, target) => session.id === identity(target)
    && (session.conversation == null || session.conversation === target?.info?.conversation_id);
  // A floating bridge can lose the receipt even when its owner received it.
  const missing = new Map();
  const outstanding = (session, target, name) => target?.standalone?.unresolved?.()?.find(x => x.name === name)
    ?? missing.get(session.id)?.get(name);
  const changed = () => Error(t("Input target changed"));

  function unavailable(target) {
    if (!target?.key) return "Select a running terminal";
    if (target.shell) return "Quick requests are not sent to a shell.";
    if (!target.standalone) return "This agent does not support quick requests.";
    return items().length ? "" : "Quick requests could not be loaded.";
  }

  let view;
  let active = null;
  const node = (tag, className, parent) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    parent?.append(element);
    return element;
  };
  // 주기적으로 갱신하므로 바뀐 문구만 반영해 화면 낭독기가 같은 내용을 반복하지 않게 한다.
  const setText = (element, text) => {
    if (element.textContent !== text) element.textContent = text;
    element.hidden = !text;
  };

  function build() {
    const dialog = node("dialog", "quick-requests");
    const header = node("div", "quick-requests-header", dialog);
    const heading = node("h2", "", header);
    heading.id = "quickRequestsTitle";
    dialog.setAttribute("aria-labelledby", heading.id);
    const dismiss = node("button", "quick-requests-dismiss", header);
    dismiss.type = "button";
    dismiss.innerHTML = paneIcon.close;
    const target = node("p", "quick-requests-target", dialog);
    target.setAttribute("data-i18n-ignore", "");
    const body = node("div", "quick-requests-body", dialog);
    const choices = node("div", "quick-requests-choices", body);
    choices.setAttribute("role", "radiogroup");
    const preview = node("pre", "quick-requests-preview", body);
    preview.tabIndex = 0;
    preview.setAttribute("role", "region");
    const hint = node("p", "quick-requests-hint", dialog);
    const note = node("p", "quick-requests-note", dialog);
    note.setAttribute("role", "status");
    const error = node("p", "quick-requests-error", dialog);
    error.setAttribute("role", "alert");
    const actions = node("div", "quick-requests-actions", dialog);
    const draft = node("button", "", actions);
    const again = node("button", "quick-requests-again", actions);
    again.type = "button";
    again.addEventListener("click", () => {
      if (!active || active.busy || again.hidden) return;
      if (!active.retry) { active.retry = true; refresh(); }
      else void submit(true);
    });
    const send = node("button", "quick-requests-send", actions);
    draft.type = send.type = "button";
    dismiss.addEventListener("click", () => { if (!active?.busy) dialog.close(); });
    draft.addEventListener("click", addToDraft);
    send.addEventListener("click", () => void submit());
    // 뒤에 있는 터미널 단축키가 함께 실행되지 않게 한다.
    dialog.addEventListener("keydown", event => event.stopPropagation());
    dialog.addEventListener("cancel", event => { if (active?.busy) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      clearInterval(active?.timer);
      active = null;
    });
    window.addEventListener("wincmux:languagechange", () => { if (active) render(); });
    document.body.append(dialog);
    return { dialog, heading, dismiss, target, choices, preview, hint, note, error, draft, again, send };
  }

  function describe(target) {
    const info = target.info || {};
    const kind = { local: t("Local"), ssh: "SSH", docker: "Docker", "ssh-docker": "SSH · Docker" }[info.kind];
    const agent = window.wincmuxProviders.find(p => p.id === info.provider)?.label;
    // 기본 터미널 이름은 이미 Codex 1처럼 에이전트로 시작한다. 이름을 바꾼 터미널에만 따로 붙인다.
    const named = agent && new RegExp("^" + agent + "(?![a-z0-9])", "i").test(info.title?.trim() || "");
    return [kind, info.kind === "local" ? "" : info.host, info.workspace, named ? "" : agent, info.title].filter(Boolean).join(" · ");
  }

  function render() {
    view.heading.textContent = t("Quick request");
    view.dismiss.title = t("Close");
    view.dismiss.setAttribute("aria-label", view.dismiss.title);
    view.choices.setAttribute("aria-label", t("Choose a request"));
    view.preview.setAttribute("aria-label", t("Message preview"));
    view.choices.replaceChildren(...items().map(item => {
      const label = node("label", "quick-requests-choice");
      const radio = node("input", "", label);
      radio.type = "radio";
      radio.name = "quickRequest";
      radio.value = item.name;
      radio.checked = item.name === active.item.name;
      radio.addEventListener("change", () => {
        if (!active || active.busy) return;
        active.item = item;
        active.retry = false;
        active.error = "";
        refresh();
      });
      const name = node("span", "", label);
      name.setAttribute("data-i18n-ignore", "");
      name.textContent = title(item);
      return label;
    }));
    refresh();
  }

  function refresh() {
    if (!active) return;
    const session = active;
    const target = session.source();
    const same = matches(session, target);
    const prior = same && outstanding(session, target, session.item.name);
    const problem = same ? unavailable(target) : "Input target changed";
    const commandMode = same && target.commands?.mode() === "command";
    const locked = !!problem || session.busy || !!target.busy;
    const queue = session.forceQueue || (!problem && !target.standalone.ready());
    const preview = prior?.text ?? prompt(session.item);
    if (view.preview.textContent !== preview) view.preview.textContent = preview;
    setText(view.hint, ["wincmux-verify","wincmux-codegraph"].includes(session.item.name)
      ? t("This request may run commands. The CLI's permission settings apply.") : "");
    setText(view.note, problem ? "" : session.busy ? t(prior ? "Checking receipt…" : "Sending request…")
      : prior ? t(session.retry ? "This may send the request twice." : "Delivery unknown. Check the receipt before sending again.") : [
      queue ? t("Queued without your draft or attachments. It covers the conversation up to when it runs.")
        : t("Sent on its own. Your draft and attachments stay as they are."),
      commandMode ? t("To add to the draft, switch the input to message mode first. The typed command stays.") : ""
    ].filter(Boolean).join("\n"));
    setText(view.error, problem ? t(problem) : session.error);
    setText(view.draft, t("Add to draft"));
    view.again.disabled = locked;
    setText(view.again, prior ? t(session.retry ? "Confirm new request" : "Send as new request") : "");
    setText(view.send, t(prior ? "Check receipt" : queue ? "Send when ready" : "Send request"));
    view.send.dataset.lookup = prior?.id ?? "";
    view.send.dataset.queue = String(queue);
    view.draft.disabled = locked || commandMode || !!target.editor?.disabled || !!target.editor?.readOnly;
    view.send.disabled = locked || session.uncertain;
    for (const label of view.choices.children) label.querySelector("input").disabled = session.busy;
  }

  function addToDraft() {
    const session = active;
    if (!session || session.busy) return;
    refresh();
    if (view.draft.disabled) return;
    const editor = session.source().editor;
    const text = view.preview.textContent;
    view.dialog.close();
    editor.value += (editor.value ? "\n\n" : "") + text;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.setSelectionRange?.(editor.value.length, editor.value.length);
    editor.focus();
  }

  async function submit(replace = false) {
    const session = active;
    if (!session || session.busy || session.uncertain) return;
    // 화면에 보인 선택만 승인으로 본다. 그사이 작업이 시작됐다면 대기열에 몰래 넣지 않는다.
    const queue = view.send.dataset.queue === "true";
    const target = session.source();
    if (!matches(session,target) || unavailable(target) || target.busy) return refresh();
    const name = session.item.name;
    const prior = outstanding(session,target,name);
    if ((prior?.id ?? "") !== view.send.dataset.lookup || (replace && (!prior || !session.retry))) return refresh();
    const text = prior?.text ?? prompt(session.item);
    const intent = target.standalone.unresolved ? (prior && !replace ? {...prior,lookup:true}
      : {id:crypto.randomUUID(), epoch:target.info.request_epoch ?? 0, name, text, replace:prior?.id}) : null;
    if (prior && !intent) return;
    session.retry = false;
    let dispatched = false;
    let done = false;
    session.busy = true;
    session.error = "";
    refresh();
    try {
      const result = await target.standalone.request(text, {
        queue, intent,
        // 비동기 조회가 끝나고 실제로 전송하기 직전에 부른다.
        confirm() {
          if (active !== session || !matches(session,session.source())) throw changed();
          dispatched = true;
        }
      });
      if (result?.status === "unknown") {
        session.error = t("Receipt unavailable. Nothing was resent.");
      } else if (result?.status === "rejected") {
        session.error = result.message;
      } else if (result?.status === "changed") {
        session.error = t("Input target changed");
      } else if (result?.status === "full") {
        session.error = t("The queue is full.");
      } else if (result?.status === "not-ready") {
        session.forceQueue = true;
        session.error = t("The agent became busy, so nothing was sent. Choose Send when ready to queue it.");
      } else {
        missing.get(session.id)?.delete(name);
        if (!missing.get(session.id)?.size) missing.delete(session.id);
        done = true;
      }
    } catch (reason) {
      // 전송을 시작한 뒤의 실패는 도착 여부를 알 수 없으므로 이 창에서 다시 보내지 못하게 한다.
      session.uncertain = dispatched && !intent;
      if (dispatched && intent) {
        if (!missing.has(session.id)) missing.set(session.id, new Map());
        missing.get(session.id).set(name, intent);
      }
      session.error = [t(String(reason?.message ?? reason)),
        dispatched ? t("Check the terminal and queue before sending again.") : ""].filter(Boolean).join("\n");
    } finally {
      session.busy = false;
      if (active === session) {
        if (done) view.dialog.close();
        else refresh();
      }
    }
  }

  function open(source) {
    const target = source();
    if (unavailable(target) || active) return false;
    view ??= build();
    active = { source, id: identity(target), item: items()[0], error: "", busy: false, uncertain: false, forceQueue: false };
    active.conversation = target.info?.conversation_id;
    active.item = items().find(item => outstanding(active,target,item.name)) ?? active.item;
    view.target.textContent = view.target.title = describe(target);
    render();
    view.dialog.showModal();
    view.choices.querySelector("input")?.focus();
    active.timer = setInterval(refresh, 300);
    return true;
  }

  function install(menu, source, choose) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quick-requests-open";
    button.innerHTML = paneIcon.conversation;
    const label = document.createElement("span");
    label.textContent = t("Quick request");
    button.append(label);
    button.setAttribute("aria-haspopup", "dialog");
    const sync = () => {
      const reason = unavailable(source());
      button.disabled = !!reason;
      button.title = t(reason || "Quick request");
    };
    menu.addEventListener("beforetoggle", sync);
    button.addEventListener("click", () => {
      choose?.();
      menu.hidePopover();
      open(source);
    });
    menu.append(button);
    return button;
  }

  return { install, open, items };
})();
