"use strict";
// 로컬·SSH·Docker 대기열이 함께 쓰는 행 렌더러와 "취소한 입력 복원" 보관함.
(() => {
  const shortPreview = (text, max = 24) => {
    const flat = String(text ?? "").replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max)}…` : flat;
  };
  window.wincmuxQueuePreview = shortPreview;
  window.wincmuxQueueDisclosure = (details, summary, count, cancelled, session = "") => {
    const total = count + cancelled;
    const mode = total > 1 ? "multiple" : total ? "single" : "empty";
    if (details.dataset.mode !== mode || details.dataset.session !== session) {
      details.open = mode === "single";
      details.dataset.mode = mode;
      details.dataset.session = session;
    }
    details.hidden = !total;
    summary.hidden = total < 2;
    summary.textContent = cancelled
      ? `Waiting input (${count}) · Cancelled (${cancelled})`
      : `Waiting input (${count})`;
  };
  window.wincmuxQueueRow = ({className, status, statusText, preview, name, send, toggle, cancel, paused}) => {
    const row = document.createElement("div");
    row.className = className + " composer-queue-row";
    // The floating input shows the message and its state on separate lines.
    row.dataset.queueBody = name ?? preview;
    if (statusText) row.dataset.queueStatus = statusText;
    const label = document.createElement("span");
    label.textContent = label.title = preview;
    if (status) row.append(status);
    row.append(label);
    const subject = shortPreview(name ?? preview);
    function action(button, icon, title) {
      if (!button) return;
      const accessible = subject ? `${title}: ${subject}` : title;
      button.dataset.queueIcon = icon;
      button.className = "composer-icon-button";
      button.type = "button";
      button.innerHTML = paneIcon[icon];
      button.setAttribute("aria-label", accessible);
      button.title = accessible;
      row.append(button);
    }
    action(send, "send", "지금 보내기");
    if (send) send.title = `대기 순서를 건너뛰고 터미널에 즉시 입력합니다. 에이전트 수신은 확인되지 않을 수 있습니다. (${subject})`;
    action(toggle, paused ? "start" : "pause", paused ? "재개" : "일시 정지");
    action(cancel, "close", "취소");
    return row;
  };
  let cancelledSerial = 0;
  window.wincmuxCancelledInputs = ({getEditor, report, onChange}) => {
    let entries = [];
    let notice = "";
    let focusIndex = null;
    return {
      get count() { return entries.length; },
      add(text) {
        if (typeof text !== "string" || !text.trim()) return;
        entries.unshift({id:`cancelled-${++cancelledSerial}`, text});
        notice = "";
        onChange();
      },
      rows(makeButton) {
        const nodes = [];
        if (notice) {
          const note = document.createElement("div");
          note.className = "composer-cancelled-note";
          note.setAttribute("role", "status");
          note.textContent = notice;
          nodes.push(note);
        }
        const restores = [];
        for (const [index, entry] of entries.entries()) {
          const row = document.createElement("div");
          row.className = "composer-cancelled-row composer-queue-row";
          row.dataset.queueId = entry.id;
          row.dataset.queueBody = entry.text;
          const label = document.createElement("span");
          const cancelledLabel = window.wincmuxI18n?.t("Cancelled") ?? "취소됨";
          row.dataset.queueStatus = cancelledLabel;
          label.textContent = label.title = `${cancelledLabel} · ${entry.text}`;
          const subject = shortPreview(entry.text);
          const restore = makeButton("복원", () => {
            const editor = getEditor();
            if (!editor || editor.disabled || editor.readOnly) {
              notice = "입력창을 사용할 수 없습니다.";
              report(notice, true);
            } else if (editor.value.trim()) {
              notice = "입력창에 작성 중인 내용이 있어 덮어쓰지 않았습니다. 전송하거나 비운 뒤 복원하세요.";
              report(notice, true);
            } else {
              editor.value = entry.text;
              editor.dispatchEvent(new Event("input", {bubbles: true}));
              entries = entries.filter(item => item !== entry);
              notice = "";
              report("", false);
              editor.focus();
              onChange();
              return;
            }
            focusIndex = index;
            onChange();
          });
          const drop = makeButton("삭제", () => {
            entries = entries.filter(item => item !== entry);
            focusIndex = index;
            notice = "";
            onChange();
          });
          for (const [control, title, icon] of [[restore, "입력창에 복원", "insert"], [drop, "취소 기록 삭제", "close"]]) {
            control.className = "composer-icon-button";
            control.dataset.queueIcon = icon;
            control.type = "button";
            control.innerHTML = paneIcon[icon];
            control.title = `${title}: ${subject}`;
            control.setAttribute("aria-label", control.title);
          }
          restores.push(restore);
          row.append(label, restore, drop);
          nodes.push(row);
        }
        if (focusIndex !== null) {
          // 삭제 뒤 포커스가 사라지지 않도록 같은 위치의 다음 항목, 없으면 입력창으로 보낸다.
          const target = restores[Math.min(focusIndex, restores.length - 1)] ?? getEditor();
          focusIndex = null;
          queueMicrotask(() => target?.focus());
        }
        return nodes;
      }
    };
  };
})();
