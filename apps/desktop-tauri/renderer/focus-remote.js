"use strict";

// SSH and Docker side of workspace focus windows. The host window keeps every PTY, xterm and layout node;
// a focus window only borrows a pane, so moving one never restarts or closes the remote process.
window.wincmuxFocusRemote = ({ kind, mount, context, resolve, find, create, hide, files, inventory, finish, accountContext, caption, activity, openInputs }) => {
  const encoder = new TextEncoder();
  const owners = new Map();
  const queues = new WeakMap();
  const serializers = new WeakMap();
  const backlogs = new Map();
  const maxInput = 4 * 1024 * 1024;
  const maxBacklog = 4 * 1024 * 1024;
  const say = (ko, en) => window.wincmuxI18n?.language === "en" ? en : ko;
  const fail = (ko, en) => { throw Error(say(ko, en)); };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  function lock(record, label) {
    record.focusOwner = label;
    record.closeInput();
    record.term.options.disableStdin = Boolean(label);
    // The cover is a sibling of these parts, so it stays clickable while they cannot take focus.
    for (const part of record.focusIo.parts()) {
      // inert alone keeps the current focus until the next frame.
      if (label && part.contains(document.activeElement)) document.activeElement.blur();
      part.inert = Boolean(label);
    }
  }
  function sync(record) {
    if (record.focusOwner) lock(record, record.focusOwner);
    window.wincmuxFocus?.mark?.(record.node, record.managementId);
  }
  function release(record) {
    lock(record, undefined);
    window.wincmuxFocus?.mark?.(record.node, record.managementId);
    if (record.ended) return;
    record.fit();
    // The PTY may still have the focus window's size even when the host size did not change.
    record.focusIo.resize();
  }
  function setOwners(next) {
    const added = [...next.keys()].filter(id => !owners.has(id));
    const removed = [...owners.keys()].filter(id => !next.has(id));
    owners.clear();
    for (const [id, label] of next) owners.set(id, label);
    for (const [id, label] of owners) {
      const record = find(id);
      if (!record) continue;
      if (record.focusOwner !== label) lock(record, label);
      sync(record);
    }
    for (const id of removed) {
      const record = find(id);
      if (record) release(record);
    }
    for (const id of added) {
      flush(id);
      const record = find(id);
      if (!record || record.ended) window.wincmuxFocus?.ended?.(id);
    }
    window.dispatchEvent(new Event("wincmux:input-history-context"));
  }

  // Output that arrives after an opening window's snapshot, but before it owns the pane.
  function hold(id) {
    drop(id);
    backlogs.set(id, { size: 0, chunks: [], timer: setTimeout(() => drop(id), 35000) });
  }
  function drop(id) {
    clearTimeout(backlogs.get(id)?.timer);
    backlogs.delete(id);
  }
  function flush(id) {
    const backlog = backlogs.get(id);
    drop(id);
    for (const [data, offset] of backlog?.chunks ?? []) window.wincmuxFocus?.output?.(id, data, offset);
  }
  function output(id, data, offset) {
    const backlog = backlogs.get(id);
    if (backlog && !owners.has(id)) {
      backlog.size += data.length;
      // Past the limit the window sees a gap in offsets and has to take a new snapshot.
      if (backlog.size > maxBacklog) drop(id);
      else backlog.chunks.push([data, offset]);
    }
    window.wincmuxFocus?.output?.(id, data, offset);
  }
  function ended(id) {
    window.wincmuxFocus?.ended?.(id);
  }

  function queued(record, work) {
    const next = (queues.get(record) ?? Promise.resolve()).then(work);
    queues.set(record, next.catch(() => {}));
    return next;
  }
  function owned(record) {
    if (!owners.has(record.managementId)) fail("터미널 창에서 사용 중인 터미널이 아닙니다.", "This terminal is not open in a terminal window.");
  }
  function running(record) {
    if (record.ended || !record.id) fail("종료된 터미널에는 입력할 수 없습니다.", "This terminal has ended and cannot take input.");
  }
  function editor(record) {
    const state = record.inputState();
    if (!state?.editor) fail("이 터미널에는 입력창이 없습니다.", "This terminal has no input box.");
    return state;
  }
  function write(state, text) {
    if (state.shell && /[\r\n]/.test(text)) fail("셸에는 한 줄 명령만 입력할 수 있습니다.", "Enter a single-line shell command.");
    if (state.editor.value === text) return;
    state.editor.value = text;
    state.editor.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function draft(record) {
    const { baseY, viewportY } = record.term.buffer.active;
    const state = record.inputState();
    return { text: state?.editor.value ?? "", shell: !!state?.shell, queued: record.activity?.queue?.length ?? 0, scroll: baseY - viewportY };
  }
  function saveDraft(record, { text, scroll }) {
    if (typeof text === "string") write(editor(record), text);
    if (Number.isFinite(scroll)) {
      const { baseY } = record.term.buffer.active;
      record.term.scrollToLine(Math.max(0, Math.min(baseY, Math.round(baseY - scroll))));
    }
    return null;
  }
  async function submit(record, { text }) {
    owned(record);
    running(record);
    if (typeof text !== "string" || !text.trim()) fail("보낼 내용을 입력하세요.", "Enter something to send.");
    // Keys typed before this submission must reach the terminal first.
    await record.focusIo.ordered(() => {});
    const state = editor(record);
    if (state.busy || state.editor.disabled || state.editor.readOnly) {
      fail("이전 입력을 처리하고 있습니다. 잠시 후 다시 시도하세요.", "The previous input is still being processed. Try again shortly.");
    }
    write(state, text);
    await state.submit("send");
    // Both composers clear the text only after the terminal accepted it.
    if (state.editor.value === text) {
      throw Error(state.error && !state.error.hidden && state.error.textContent
        || say("입력을 보내지 못했습니다. 터미널을 확인하세요.", "The input was not sent. Check the terminal."));
    }
    return draft(record);
  }

  function* pieces(text, size = 32000) {
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + size);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
      yield text.slice(start, end);
      start = end;
    }
  }
  function input(record, { data }) {
    owned(record);
    running(record);
    if (typeof data !== "string") fail("입력 형식이 올바르지 않습니다.", "Invalid terminal input.");
    if (!data) return null;
    if (data.length > maxInput || encoder.encode(data).length > maxInput) {
      fail("한 번에 붙여넣을 수 있는 크기를 넘었습니다.", "The pasted text is too large.");
    }
    return record.focusIo.ordered(async rpc => {
      for (const text of pieces(data)) await rpc("terminal-input", { text });
      return null;
    });
  }
  function resize(record, { cols, rows }) {
    owned(record);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 1000 || rows > 1000) {
      fail("터미널 크기가 올바르지 않습니다.", "Invalid terminal size.");
    }
    if (record.ended) return { cols: record.term.cols, rows: record.term.rows };
    return record.focusIo.ordered(async rpc => {
      const label = owners.get(record.managementId);
      if (!label) return null;
      await rpc("terminal-resize", { cols, rows });
      if (owners.get(record.managementId) === label) record.term.resize(cols, rows);
      return { cols: record.term.cols, rows: record.term.rows };
    });
  }

  function serialize(term) {
    let addon = serializers.get(term);
    if (!addon) {
      if (!window.SerializeAddon?.SerializeAddon) fail("터미널 화면을 복사하는 구성 요소가 없습니다.", "The terminal snapshot component is missing.");
      addon = new window.SerializeAddon.SerializeAddon();
      term.loadAddon(addon);
      serializers.set(term, addon);
    }
    let ansi = addon.serialize();
    // The addon leaves these out; full-screen apps depend on them.
    const core = term._core;
    const buffer = core?._bufferService?.buffer;
    if (buffer && !term.modes.originMode && (buffer.scrollTop > 0 || buffer.scrollBottom < term.rows - 1)) {
      ansi += `\x1b[${buffer.scrollTop + 1};${buffer.scrollBottom + 1}r\x1b[${buffer.y + 1};${Math.min(buffer.x, term.cols - 1) + 1}H`;
    }
    const encoding = core?.coreMouseService?.activeEncoding;
    if (encoding === "SGR") ansi += "\x1b[?1006h";
    else if (encoding === "SGR_PIXELS") ansi += "\x1b[?1016h";
    if (core?.coreService?.isCursorHidden) ansi += "\x1b[?25l";
    return ansi;
  }
  // A character or escape sequence split between two chunks cannot be part of the serialized text.
  function settled(term) {
    const handler = term._core?._inputHandler;
    return !handler?._parser?.currentState && !handler?._utf8Decoder?.interim?.[0];
  }
  function capture(record, last) {
    const { term } = record;
    // xterm parses in order: when this callback runs, exactly the bytes counted here have been parsed.
    const offset = record.focusIo.offset();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(say("터미널 화면을 준비하지 못했습니다.", "The terminal screen was not ready."))), 10000);
      term.write("", () => {
        clearTimeout(timer);
        try {
          if (!last && !settled(term)) return resolve(null);
          const result = { cols: term.cols, rows: term.rows, ansi: serialize(term), offset };
          const backlog = backlogs.get(record.managementId);
          if (backlog) backlog.chunks = backlog.chunks.filter(chunk => chunk[1] >= offset);
          resolve(result);
        } catch (error) { reject(error); }
      });
    });
  }
  async function snapshot(record) {
    if (!owners.has(record.managementId)) hold(record.managementId);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const result = await capture(record, attempt === 19 || record.ended);
      if (result) return result;
      await wait(20);
    }
  }

  async function handle(action, pane, payload = {}) {
    const record = find(pane?.id);
    if (!record) {
      // The host already closed it. Let the focus window drop the pane instead of trapping it there.
      if (["return", "background", "terminate"].includes(action)) return null;
      if (action === "draft") return { text: "", queued: 0, scroll: 0 };
      fail("터미널이 이미 닫혔습니다.", "This terminal is already closed.");
    }
    if (pane.session !== record.id) fail("터미널이 바뀌었습니다. 다시 여세요.", "The terminal changed. Open it again.");
    switch (action) {
      case "files": return files(record, payload);
      case "history":
      case "openComparison": return activity(record, action, payload);
      case "draft": {
        if (!payload.selectionTarget) return draft(record);
        const tool = window.wincmuxActivity.providerName(record.launch);
        if (!tool || record.ended || record.disconnected || record.stopped || record.inputState()?.shell) return null;
        return {provider:record.launch, tool, session:record.id, conversation:record.activity?.conversation_id,
          epoch:record.activity?.request_epoch};
      }
      case "snapshot": return snapshot(record);
      case "input": return input(record, payload);
      case "resize": return resize(record, payload);
      case "saveDraft":
        owned(record);
        return queued(record, () => saveDraft(record, payload));
      case "submit": return queued(record, () => submit(record, payload));
      case "return":
      case "background":
        // Finish keys and drafts already accepted from the focus window before the host takes over.
        await queued(record, () => {});
        if (!record.ended) await record.focusIo.ordered(() => {}).catch(error => { if (!record.ended) throw error; });
        if (action === "background") hide(record);
        return null;
      case "terminate":
        await record.dispose();
        return null;
      default: fail("지원하지 않는 터미널 동작입니다.", "Unsupported terminal action.");
    }
  }

  const adapter = { kind, mount, context, resolve, create, setOwners, handle, inventory, finish, accountContext, caption, openInputs, select:id=>find(id)?.focus() };
  const register = () => window.wincmuxFocus?.register?.(adapter);
  if (window.wincmuxFocus) register();
  else if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", register, { once: true });

  return {
    adapter, sync, output, ended,
    // Navigation inside the host: true when the pane was shown in its focus window instead.
    reveal(record) {
      if (!record.focusOwner) return false;
      window.wincmuxFocus?.reveal?.(record.managementId);
      return true;
    },
    blocked: () => Error(say("이 터미널은 터미널 창에서 사용 중입니다. 그 창에서 입력하세요.", "This terminal is open in a terminal window. Type there instead.")),
    warning(records, choosing = false) {
      const count = records.filter(record => record.focusOwner && !record.ended).length;
      if (count && choosing) return say(`터미널 창에 열린 터미널 ${count}개도 선택하면 종료됩니다.`, `${count} terminals here are open in terminal windows; selecting them ends them too.`);
      return count ? say(`터미널 창에 열린 터미널 ${count}개도 함께 종료됩니다.`, `${count} terminals open in terminal windows will also end.`) : "";
    }
  };
};
