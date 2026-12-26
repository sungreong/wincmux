"use strict";
window.wincmuxTerminalCopy = (() => {
  const tr = text => window.wincmuxI18n?.t(text) || text;
  const notices = new WeakMap();
  let closeActiveCopy;
  function notice(term, text) {
    const host = term.element;
    if (!host?.isConnected) return;
    const last = notices.get(host);
    if (last) { clearTimeout(last.timer); last.node.remove(); }
    const node = document.createElement("div");
    node.className = "terminal-copy-notice";
    node.setAttribute("role", "status");
    node.textContent = tr(text);
    host.append(node);
    const timer = setTimeout(() => { node.remove(); notices.delete(host); }, 4500);
    notices.set(host, {node, timer});
  }
  function screenText(term) {
    const buffer = term.buffer.active;
    const lines = [];
    for (let y = buffer.viewportY; y < buffer.viewportY + term.rows; y++) {
      const line = buffer.getLine(y);
      if (!line) break;
      const wraps = y + 1 < buffer.viewportY + term.rows && buffer.getLine(y + 1)?.isWrapped;
      const text = line.translateToString(!wraps);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.join("\r\n");
  }
  function button(getTerm, write, selection = term => term.getSelection()) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "terminal-copy-button";
    const label = "선택한 글자 또는 현재 보이는 터미널 출력 복사";
    // pane-icons.js는 이 파일보다 늦게 로드되므로 호출 시점에 공통 아이콘을 읽는다.
    if (typeof paneIcon !== "undefined" && paneIcon.copy) btn.innerHTML = paneIcon.copy;
    else btn.textContent = "복사";
    btn.title = label;
    btn.setAttribute("aria-label", tr("복사"));
    btn.addEventListener("mousedown", event => event.preventDefault());
    btn.onclick = async event => {
      event.stopPropagation();
      const term = getTerm();
      if (!term) return;
      const selected = selection(term);
      const text = selected || screenText(term);
      if (!text) return notice(term, "복사할 터미널 출력이 없습니다.");
      try {
        await write(text);
        notice(term, selected ? "선택한 글자를 복사했습니다." : "현재 보이는 터미널 출력을 복사했습니다.");
      } catch (error) { notice(term, String(error?.message ?? error)); }
    };
    return btn;
  }
  function chooseTarget(source, raw, copy) {
    const dialog = document.createElement("dialog");
    dialog.className = "selection-transfer";
    dialog.setAttribute("data-i18n-ignore", "");
    const title = source.title || tr("Add selection to an agent draft");
    dialog.setAttribute("aria-label", title);
    const heading = document.createElement("strong");
    heading.textContent = title;
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.textContent = tr("Checking running agents…");
    const search = document.createElement("input");
    // type="search" clears itself on Escape, even while an IME is composing.
    search.type = "text";
    search.setAttribute("role", "searchbox");
    search.autocomplete = "off";
    search.spellcheck = false;
    search.className = "transfer-search";
    search.placeholder = tr("Terminal, group, agent or number");
    search.setAttribute("aria-label", tr("Find an agent"));
    search.hidden = true;
    const list = document.createElement("div");
    list.className = "transfer-targets";
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", title);
    const empty = document.createElement("p");
    empty.className = "transfer-empty";
    empty.textContent = tr("No matching agents. Press Esc to clear the search.");
    empty.hidden = true;
    let entries = [];
    const shown = () => entries.filter(entry => !entry.button.hidden).map(entry => entry.button);
    // One Tab stop for the whole list; arrow keys move inside it.
    function tabStop(target) {
      for (const {button} of entries) button.tabIndex = button === target ? 0 : -1;
    }
    function filter() {
      const query = search.value.normalize("NFC").trim().toLowerCase();
      const words = query.split(/\s+/);
      // List numbers stay fixed while filtering, and an exact number wins over names.
      const numbered = /^\d+$/.test(query) && Number(query) >= 1 && Number(query) <= entries.length;
      entries.forEach(({button, text}, index) => {
        button.hidden = numbered ? index + 1 !== Number(query) : !words.every(word => text.includes(word));
      });
      const matches = shown();
      tabStop(matches[0]);
      empty.hidden = matches.length > 0;
      status.textContent = query ? tr("{count} of {total} agents shown")
        .replace("{count}", matches.length).replace("{total}", entries.length) : tr("Review and edit before sending.");
      list.scrollTop = 0;
    }
    search.oninput = filter;
    dialog.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
      const searching = event.target === search;
      const buttons = shown();
      const at = buttons.indexOf(event.target);
      if (!searching && at < 0) return;
      let next;
      if (event.key === "Escape" && search.value) {
        search.value = "";
        filter();
        next = search;
      } else if (event.key === "ArrowDown") next = buttons[Math.min(at + 1, buttons.length - 1)];
      else if (event.key === "ArrowUp" && !searching) next = at ? buttons[at - 1] : search.hidden ? buttons[0] : search;
      else if (event.key === "Home" && !searching) next = buttons[0];
      else if (event.key === "End" && !searching) next = buttons.at(-1);
      else if (event.key === "Enter" && searching) {
        // Choose only an unambiguous result; otherwise let the user pick from the list.
        if (!event.repeat && search.value.trim() && buttons.length === 1) buttons[0].click();
        else next = buttons[0];
      } else if (event.key === "Enter" && event.repeat) next = event.target;
      else return;
      event.preventDefault();
      event.stopPropagation();
      if (!next) return;
      if (next !== search) tabStop(next);
      next.focus();
    };
    function action(label, run) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = button.title = label;
      button.onclick = run;
      return button;
    }
    const copyButton = action(tr("Copy"), () => copy(raw));
    const cancel = action(tr("Cancel"), () => dialog.close());
    dialog.append(heading, status, search, list, empty, copyButton, cancel);
    if (source.preview) {
      const details = document.createElement("details");
      details.className = "transfer-preview";
      const summary = document.createElement("summary");
      summary.textContent = tr("Check the content to add");
      const content = document.createElement("pre");
      content.textContent = [...source.fields.filter(([,value]) => value)
        .map(([label,value]) => tr(label) + ": " + value), "", raw].join("\n");
      details.append(summary, content);
      search.before(details);
    }
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
    const failed = () => {
      status.textContent = tr("Target unavailable or changed. Your selection is still available to copy.");
    };
    async function load() {
      const rows = await source.targets();
      if (!dialog.open) return;
      status.textContent = rows.length ? tr("Review and edit before sending.") : tr("No other running agent in this workspace.");
      rows.forEach((row, index) => {
        const name = /^(Terminal \d+|Hidden terminal)$/.test(row.name) ? tr(row.name) : row.name;
        const group = row.group === "Default" ? tr(row.group) : row.group;
        const details = [group, row.tool].filter(Boolean).join(" · ");
        const button = action([index+1, name, details].filter(Boolean).join(" · "), async () => {
          const focused = document.activeElement;
          for (const item of [search, ...list.children]) item.disabled = true;
          try {
            const input = await source.select(row, () => dialog.open);
            if (!dialog.open) return;
            const editor = input?.editor;
            if (!editor?.isConnected || editor.disabled || editor.readOnly || input.busy || input.shell
              || input.attachments?.busy()) return failed();
            const header = source.fields.filter(([,value]) => value)
              .map(([label,value]) => tr(label) + ": " + value).join("\n");
            if (input.commands?.mode() === "command") input.commands.modeBar.querySelector('[value="message"]').click();
            const added = (editor.value ? "\n\n" : "") + header + "\n\n" + raw;
            // Refuse instead of truncating, and leave the existing draft as it is.
            if (source.limit && new Blob([editor.value, added]).size > source.limit) {
              status.textContent = source.tooLong;
              return;
            }
            dialog.close();
            editor.value += added;
            editor.dispatchEvent(new Event("input", {bubbles:true}));
            editor.setSelectionRange(editor.value.length, editor.value.length);
            if (input.focusDraft) input.focusDraft();
            else {
              if (window.wincmuxInput.mode === "dock") editor.focus();
              else window.wincmuxInput.open();
              window.wincmuxInput.sync(true);
            }
          } catch { failed(); }
          finally {
            for (const item of [search, ...list.children]) item.disabled = false;
            // Disabling the focused control drops focus; return it when the dialog stays open.
            if (dialog.open && (focused === search || focused === button)) focused.focus();
          }
        });
        button.setAttribute("aria-label", button.title);
        button.textContent = "";
        for (const [className, text] of [["transfer-number", index+1], ["transfer-name", name], ["transfer-details", details]]) {
          const part = document.createElement("span");
          part.className = className;
          part.textContent = text;
          button.append(part);
        }
        entries.push({button, text:[row.name, name, row.group, details, row.provider].filter(Boolean).join("\n").normalize("NFC").toLowerCase()});
        list.append(button);
      });
      list.style.setProperty("--transfer-rows", rows.length);
      search.hidden = rows.length < 2;
      tabStop(entries[0]?.button);
      // showModal focuses Copy first. Move on only if the user has not.
      if (document.activeElement === copyButton) (search.hidden ? list.firstChild : search)?.focus();
    }
    void load().catch(failed);
  }
  function bindDragCopy(term, write, selection = term => term.getSelection(), capture) {
    const host = term.element;
    const screen = host.querySelector(".xterm-screen");
    const popup = document.createElement("button");
    popup.type = "button";
    popup.popover = "manual";
    popup.className = "terminal-selection-copy";
    popup.textContent = tr("Copy");
    const transfer = document.createElement("button");
    transfer.type = "button";
    transfer.popover = "manual";
    transfer.className = "terminal-selection-transfer";
    transfer.textContent = tr("Transfer");
    transfer.setAttribute("aria-haspopup", "dialog");
    let selected = "";
    let drag;
    let dismiss;
    function close() {
      dismiss?.abort();
      popup.remove();
      transfer.remove();
      selected = "";
      if (closeActiveCopy === close) closeActiveCopy = null;
    }
    function show(text, end, raw, source) {
      closeActiveCopy?.();
      selected = text;
      closeActiveCopy = close;
      document.body.append(popup);
      popup.showPopover();
      if (source) {
        document.body.append(transfer);
        transfer.showPopover();
        transfer.onclick = () => { close(); chooseTarget(source, raw, copy); };
      }
      const left = Math.max(0, Math.min(end.clientX+6, innerWidth-popup.offsetWidth-transfer.offsetWidth-3));
      popup.style.left = left+"px";
      popup.style.top = Math.max(0, end.clientY+8+popup.offsetHeight < innerHeight
        ? end.clientY+8 : end.clientY-popup.offsetHeight-6)+"px";
      transfer.style.left = left+popup.offsetWidth+3+"px";
      transfer.style.top = popup.style.top;
      dismiss = new AbortController();
      const options = {capture:true, signal:dismiss.signal};
      document.addEventListener("pointerdown", event => {
        if (!popup.contains(event.target) && !transfer.contains(event.target)) close();
      }, options);
      document.addEventListener("keydown", event => {
        if (event.key === "Tab" && source) {
          event.preventDefault();
          event.stopPropagation();
          (document.activeElement === popup ? transfer : document.activeElement === transfer ? popup
            : event.shiftKey ? transfer : popup).focus();
          return;
        }
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
        term.focus();
      }, options);
    }
    // Keep focus in xterm so pressing the button doesn't clear its selection.
    popup.addEventListener("mousedown", event => { event.preventDefault(); event.stopPropagation(); });
    transfer.onmousedown = event => event.preventDefault();
    async function copy(text) {
      if (!text) return;
      try { await write(text); notice(term, "선택한 글자를 복사했습니다."); }
      catch (error) { notice(term, String(error?.message ?? error)); }
    }
    popup.onclick = event => {
      event.stopPropagation();
      const text = selected;
      close();
      void copy(text);
    };
    function offset(event) {
      const rect = screen.getBoundingClientRect();
      const x = Math.max(0, Math.min(term.cols, Math.round((event.clientX-rect.left)*term.cols/rect.width)));
      const y = Math.max(0, Math.min(term.rows-1, Math.floor((event.clientY-rect.top)*term.rows/rect.height)));
      return (term.buffer.active.viewportY+y)*term.cols + x;
    }
    host.addEventListener("pointerdown", event => {
      if (event.target === popup || event.button !== 0 || event.pointerType === "touch") return;
      drag?.abort();
      drag = new AbortController();
      const {signal} = drag;
      const start = screen.contains(event.target) ? offset(event) : null;
      const buffer = term.buffer.active;
      const cols = term.cols;
      const up = end => {
        if (end.pointerId !== event.pointerId) return;
        drag.abort();
        if (!host.isConnected || Math.hypot(end.clientX-event.clientX,end.clientY-event.clientY)<4) return;
        if (!term.hasSelection() && term.modes.mouseTrackingMode !== "none") {
          if (start !== null && buffer === term.buffer.active && cols === term.cols) {
            const finish = offset(end);
            const first = Math.min(start,finish);
            if (finish !== start) term.select(first % cols, Math.floor(first/cols), Math.abs(finish-start));
          }
          if (!term.hasSelection()) {
            notice(term, "화면 전체는 위쪽 복사 버튼, 일부는 Shift를 누르고 드래그하세요.");
            return;
          }
        }
        const snapshot = selection(term);
        const raw = term.getSelection();
        const source = capture?.();
        // xterm can finalize the selection on mouseup or clear it on fresh output.
        setTimeout(() => {
          const text = snapshot || selection(term);
          if (host.isConnected && text) show(text, end, raw || term.getSelection(), source);
        }, 0);
      };
      window.addEventListener("pointerup", up, {capture:true, signal});
      window.addEventListener("pointercancel", () => drag.abort(), {signal});
      window.addEventListener("blur", () => drag.abort(), {signal});
    }, true);
  }
  return {button, bindDragCopy, chooseTarget};
})();
