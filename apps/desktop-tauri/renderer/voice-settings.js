"use strict";
(() => {
  const MINUTES = [0, 1, 3, 5, 15];
  const t = (ko, en) => document.documentElement.lang.startsWith("en") ? en : ko;
  const ignore = el => { el.setAttribute("data-i18n-ignore", ""); return el; };
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  const empty = () => ({
    installed: false, enabled: false, loaded: false, busy: false, recording: false,
    minutes: 1, deviceId: "", error: ""
  });

  let page, lead, enable, enableHint, notice, modelName, modelMeta, modelState, installBtn,
    unloadBtn, deleteBtn, minutesSelect, minutesHint, deviceSelect, deviceHint, alertEl, scope;
  let state = empty(), devices = [], lastOp = "", actionError = "", pending = false, seq = 0, tab, heading;

  function chrome() {
    const name = t("음성 입력", "Voice input");
    if (tab) {
      const text = [...tab.childNodes].find(item => item.nodeType === Node.TEXT_NODE);
      if (text) text.nodeValue = name;
      else tab.append(document.createTextNode(name));
      tab.title = name;
    }
    if (heading) heading.textContent = name;
  }

  function normalize(raw) {
    const minutes = MINUTES.includes(Number(raw?.minutes)) ? Number(raw.minutes) : 1;
    return {
      installed: !!raw?.installed, enabled: !!raw?.enabled, loaded: !!raw?.loaded,
      busy: !!raw?.busy, recording: !!raw?.recording, minutes,
      deviceId: typeof raw?.deviceId === "string" ? raw.deviceId : "",
      error: raw?.error == null || raw.error === "" ? "" : String(raw.error)
    };
  }

  function locked() { return pending || state.busy; }

  function statusText() {
    if (state.busy) {
      if (lastOp === "install") return t("다운로드 중", "Downloading");
      if (lastOp === "delete") return t("삭제 중", "Deleting");
      return t("작업 중", "Working");
    }
    if (!state.installed) return t("설치 안 됨", "Not installed");
    if (state.recording) return t("듣는 중", "Listening");
    if (state.loaded) return t("메모리에 로드됨", "Loaded in memory");
    return t("설치됨 · 메모리 사용 안 함", "Installed · not using memory");
  }

  function enableText() {
    if (state.recording) return t("끄면 이번 받아쓰기를 취소합니다. 기존 초안은 남습니다.", "Turning this off cancels the current dictation. The existing draft stays.");
    if (state.enabled) return t("일반 메시지에서 마이크를 누르고 ‘듣는 중’이 표시되면 말씀하세요.", "Click the microphone in a message and wait for Listening before speaking.");
    if (state.installed) return t("꺼져 있습니다. 모델 파일은 이 PC에 남아 있습니다.", "Off. The model files stay on this PC.");
    return t("켜려면 한국어 모델을 먼저 내려받으세요.", "Download the Korean model before enabling voice input.");
  }

  function fillNotice() {
    notice.textContent = t(
      "설치 시 36 MiB 한국어 모델과 인식 엔진, 음성 감지(VAD) 파일을 내려받습니다.",
      "Install downloads the 36 MiB Korean model plus the recognition engine and voice activity detection (VAD) files."
    );
  }

  function fillMinutes() {
    const current = String(state.minutes);
    minutesSelect.replaceChildren(
      new Option(t("즉시", "Immediately"), "0"),
      new Option(t("1분 후", "After 1 minute"), "1"),
      new Option(t("3분 후", "After 3 minutes"), "3"),
      new Option(t("5분 후", "After 5 minutes"), "5"),
      new Option(t("15분 후", "After 15 minutes"), "15")
    );
    minutesSelect.value = MINUTES.includes(state.minutes) ? current : "1";
  }

  function deviceLabel(device, index) {
    const name = (device.label || "").trim();
    return name || t("마이크 " + (index + 1), "Microphone " + (index + 1));
  }

  function fillDevices() {
    if (!deviceSelect) return;
    const selected = state.deviceId;
    const options = [new Option(t("Windows 기본 장치", "Windows default device"), "")];
    let unnamed = 0;
    for (const device of devices) {
      if (!device.deviceId || device.deviceId === "default" || device.deviceId === "communications") continue;
      options.push(new Option(deviceLabel(device, unnamed++), device.deviceId));
    }
    if (selected && !options.some(option => option.value === selected)) {
      options.push(new Option(t("선택한 장치를 찾을 수 없음", "Selected device not found"), selected));
    }
    deviceSelect.replaceChildren(...options);
    deviceSelect.value = options.some(option => option.value === selected) ? selected : "";
  }

  function draw() {
    if (!page) return;
    const busy = locked();
    page.setAttribute("aria-busy", String(busy));
    lead.textContent = t(
      "로컬·SSH·Docker에서 같이 쓰는 설정입니다. 음성은 이 PC에서 처리하며, 기능을 켜도 녹음은 시작하지 않습니다.",
      "This setting is shared by local, SSH, and Docker. Speech is processed on this PC, and enabling the feature does not start recording."
    );
    enable.checked = state.enabled;
    enable.setAttribute("aria-checked", String(state.enabled));
    enable.disabled = !state.installed || busy;
    enable.setAttribute("aria-label", t("음성 입력 사용", "Enable voice input"));
    enableHint.textContent = enableText();
    notice.hidden = state.installed;
    fillNotice();
    modelName.textContent = t("TinyASR · 한국어", "TinyASR · Korean");
    modelMeta.textContent = t("36 MiB · CPU · GPL-3.0", "36 MiB · CPU · GPL-3.0");
    modelState.textContent = statusText();
    installBtn.hidden = state.installed;
    installBtn.disabled = busy;
    installBtn.textContent = t("다운로드하고 켜기", "Download and enable");
    unloadBtn.hidden = !state.loaded;
    unloadBtn.disabled = state.recording || busy;
    unloadBtn.textContent = t("메모리에서 내리기", "Unload model");
    deleteBtn.hidden = !state.installed;
    deleteBtn.disabled = state.recording || busy;
    deleteBtn.textContent = t("모델 파일 삭제", "Delete model file");
    minutesSelect.disabled = busy;
    minutesSelect.setAttribute("aria-label", t("메모리 자동 해제", "Automatic memory unload"));
    fillMinutes();
    minutesHint.textContent = t("마지막 받아쓰기가 끝난 뒤 모델을 내립니다.", "Unloads the model after the last dictation ends.");
    deviceSelect.disabled = busy || state.recording;
    deviceSelect.setAttribute("aria-label", t("마이크", "Microphone"));
    fillDevices();
    deviceHint.textContent = t("시작을 누를 때만 마이크를 사용합니다. 목록을 불러올 때 권한은 요청하지 않습니다.", "The microphone is used only after you start dictation. Listing devices does not request permission.");
    const error = state.error || actionError || (!window.wincmuxVoice ? t("음성 입력 제어를 사용할 수 없습니다.", "Voice input controls are unavailable.") : "");
    alertEl.hidden = !error;
    alertEl.textContent = error;
    modelState.classList.toggle("is-idle", !state.loaded && !state.recording && !state.busy);
    scope.textContent = t("로컬 · SSH · Docker 공통 설정", "Shared local, SSH, and Docker setting");
    page.querySelector(".voice-enable-title").textContent = t("음성 입력 사용", "Enable voice input");
    page.querySelector(".voice-model-heading").textContent = t("이 PC의 모델", "Model on this PC");
    page.querySelector(".voice-minutes-title").textContent = t("메모리 자동 해제", "Automatic memory unload");
    page.querySelector(".voice-dictation-heading").textContent = t("받아쓰기", "Dictation");
    page.querySelector(".voice-device-title").textContent = t("마이크", "Microphone");
    chrome();
  }

  async function refresh() {
    const ticket = ++seq;
    if (!window.wincmuxVoice?.status) {
      state = empty();
      state.error = t("음성 입력 제어를 사용할 수 없습니다.", "Voice input controls are unavailable.");
      draw();
      return;
    }
    try {
      const next = normalize(await window.wincmuxVoice.status());
      if (ticket !== seq) return;
      state = next;
    } catch (error) {
      if (ticket !== seq) return;
      state = {...state, error: error?.message || String(error)};
    }
    draw();
  }

  async function listDevices() {
    if (page.hidden || !page.closest("dialog")?.open) return;
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) {
      devices = [];
      fillDevices();
      return;
    }
    try {
      const found = await media.enumerateDevices();
      devices = found.filter(device => device.kind === "audioinput");
    } catch {
      devices = [];
    }
    fillDevices();
  }

  async function act(op, value) {
    if (locked() || !window.wincmuxVoice?.action) return;
    pending = true;
    lastOp = op;
    actionError = "";
    draw();
    try {
      await window.wincmuxVoice.action(op, value);
      await refresh();
    } catch (error) {
      actionError = error?.message || String(error);
      await refresh();
    } finally {
      pending = false;
      if (!state.busy) lastOp = "";
      draw();
    }
  }

  async function remove() {
    if (state.recording || locked() || !state.installed) return;
    const message = t(
      "한국어 모델 파일과 인식 엔진, 음성 감지 파일을 삭제할까요?\n음성 입력이 꺼집니다. 다시 사용하려면 36 MiB 모델과 엔진, 음성 감지 파일을 내려받아야 합니다. 작성한 초안은 유지됩니다.",
      "Delete the Korean model, recognition engine, and voice detection files?\nVoice input will turn off. To use it again, download the 36 MiB model plus the engine and voice detection files. Drafts are kept."
    );
    if (!await window.confirm(message)) return;
    try {
      const current = window.wincmuxVoice?.status ? normalize(await window.wincmuxVoice.status()) : state;
      if (current.recording) {
        state = current;
        draw();
        return;
      }
    } catch { /* Use the last known state and let the backend reject the delete if needed. */ }
    await act("delete");
    if (!state.installed) installBtn.focus();
  }

  function build(container) {
    page = ignore(container);
    page.classList.add("voice-settings-page");
    const root = ignore(node("div", "voice-settings"));
    lead = node("p", "voice-lead");
    const enableRow = node("div", "voice-row");
    enableHint = node("small", "voice-enable-hint");
    enable = node("input", "voice-switch");
    enable.type = "checkbox";
    enable.id = "voiceEnable";
    enable.setAttribute("role", "switch");
    enable.onchange = () => act("enable", enable.checked);
    const enableLabel = node("label", "voice-copy");
    enableLabel.htmlFor = enable.id;
    enableLabel.append(node("strong", "voice-enable-title"), enableHint);
    enableRow.append(enableLabel, enable);
    notice = node("p", "voice-lead");
    const modelRow = node("div", "voice-row");
    modelMeta = node("small", "voice-model-meta");
    modelState = node("small", "voice-model-state");
    modelState.setAttribute("role", "status");
    const modelCopy = node("div", "voice-copy");
    modelName = node("strong", "voice-model-name");
    modelCopy.append(modelName, modelMeta, modelState);
    const actions = node("div", "voice-actions");
    installBtn = node("button", "voice-primary");
    unloadBtn = node("button");
    deleteBtn = node("button", "voice-danger");
    for (const button of [installBtn, unloadBtn, deleteBtn]) button.type = "button";
    installBtn.onclick = () => act("install");
    unloadBtn.onclick = () => act("unload");
    deleteBtn.onclick = () => remove();
    actions.append(installBtn, unloadBtn, deleteBtn);
    modelRow.append(modelCopy, actions);
    minutesHint = node("small", "voice-minutes-hint");
    minutesSelect = node("select", "voice-select");
    minutesSelect.id = "voiceMinutes";
    minutesSelect.onchange = () => act("minutes", Number(minutesSelect.value));
    const minutesRow = node("div", "voice-row");
    const minutesLabel = node("label", "voice-copy");
    minutesLabel.htmlFor = minutesSelect.id;
    minutesLabel.append(node("strong", "voice-minutes-title"), minutesHint);
    minutesRow.append(minutesLabel, minutesSelect);
    deviceHint = node("small", "voice-device-hint");
    deviceSelect = node("select", "voice-select");
    deviceSelect.id = "voiceDevice";
    deviceSelect.onchange = () => act("device", deviceSelect.value);
    const deviceRow = node("div", "voice-row");
    const deviceLabelEl = node("label", "voice-copy");
    deviceLabelEl.htmlFor = deviceSelect.id;
    deviceLabelEl.append(node("strong", "voice-device-title"), deviceHint);
    deviceRow.append(deviceLabelEl, deviceSelect);
    alertEl = node("p", "voice-error");
    alertEl.setAttribute("role", "alert");
    scope = node("p", "voice-scope");
    root.append(
      lead, enableRow, node("h4", "voice-model-heading"), notice, modelRow, minutesRow,
      node("h4", "voice-dictation-heading"), deviceRow, alertEl, scope
    );
    container.append(root);
    heading = container.querySelector(".settings-heading");
    ignore(heading);
    draw();
  }

  async function open() {
    if (page.hidden || !page.closest("dialog")?.open) return;
    actionError = "";
    await refresh();
    await listDevices();
  }

  window.addEventListener("voicechange", () => { if (!page.hidden && page.closest("dialog")?.open) void refresh(); });
  window.addEventListener("wincmux:languagechange", () => { draw(); void listDevices(); });
  navigator.mediaDevices?.addEventListener?.("devicechange", () => { void listDevices(); });
  window.wincmuxSettings.register({id: "voice", label: "Voice input", icon: "settings", build, open});
  tab = document.getElementById("settings-tab-voice");
  new MutationObserver(() => { if (!page.hidden) void open(); }).observe(page, {attributes:true,attributeFilter:["hidden"]});
  ignore(tab);
  chrome();
})();
