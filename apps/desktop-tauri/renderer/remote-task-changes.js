"use strict";

// Per-request change comparison for SSH·Docker workspaces. Snapshots live in the remote
// repository; this window only keeps the list on screen and shows diffs while open.
// Every reply is checked against the workspace and request that asked for it.
(() => {
  const { invoke } = window.__TAURI__.core;
  const t = key => window.wincmuxI18n?.t(key) ?? key;
  const call = params => invoke("ssh_workspace", { action: "task-changes", params });
  const node = (tag, cls, text) => {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (cls, label, action) => {
    const control = node("button", cls, t(label));
    control.type = "button";
    control.addEventListener("click", action);
    return control;
  };
  const errorText = error => t(String(error?.message ?? error));

  const gitTab = document.getElementById("gitTab");
  if (!gitTab) return;
  const open = button("remote-task-open", "작업 변경", () => void show());
  open.title = t("요청별 변경 비교");
  open.setAttribute("aria-haspopup", "dialog");
  gitTab.after(open);

  const dialog = node("dialog", "remote-task-dialog");
  dialog.id = "remoteTaskChangesDialog";
  dialog.setAttribute("aria-labelledby", "remoteTaskTitle");
  const title = node("h2", "", t("Task changes"));
  title.id = "remoteTaskTitle";
  const where = node("span", "remote-task-where");
  where.setAttribute("data-i18n-ignore", "");
  const toggle = button("remote-task-toggle", "", () => void changeSetting());
  const titleInput = node("input", "remote-task-label");
  titleInput.placeholder = t("기록 이름 (선택)");
  titleInput.maxLength = 120;
  titleInput.setAttribute("aria-label", titleInput.placeholder);
  const start = button("remote-task-start", "기록 시작", () => void startManual());
  start.title = t("훅으로 요청을 인식하지 못하는 터미널에서 직접 시작과 종료를 표시합니다.");
  const reload = button("remote-task-reload", "새로 고침", () => void load());
  const close = button("remote-task-close", "×", () => dialog.close());
  close.innerHTML = paneIcon.close;
  close.setAttribute("aria-label", t("닫기"));
  const head = node("header", "remote-task-head");
  head.append(title, where, toggle, titleInput, start, reload, close);
  const status = node("p", "remote-task-status");
  status.setAttribute("role", "status");
  const records = node("ul", "remote-task-records");
  records.setAttribute("aria-label", t("요청 목록"));
  const scopeAll = button("", "All changes", () => setScope("all"));
  const scopeSince = button("", "Since last check", () => setScope("since_review"));
  const review = button("", "Mark checked up to here", () => void markReviewed());
  const end = button("", "여기서 종료", () => void endRecord());
  const tools = node("div", "remote-task-tools");
  tools.append(scopeAll, scopeSince, review, end);
  const files = node("ul", "remote-task-files");
  files.setAttribute("aria-label", t("변경 파일"));
  const diff = node("pre", "remote-task-diff");
  diff.setAttribute("data-i18n-ignore", "");
  diff.tabIndex = 0;
  const side = node("div", "remote-task-side");
  side.append(records, tools, files);
  const body = node("div", "remote-task-body");
  body.append(side, diff);
  dialog.append(head, status, body);
  document.body.append(dialog);

  let workspace = null;
  let enabled = false;
  let list = [];
  let selected = null;
  let scope = "all";
  let result = null;
  let sequence = 0;
  let fileRequest = 0;
  let busy = false;

  const note = (text, warn) => {
    status.textContent = text;
    status.classList.toggle("warning", Boolean(warn));
  };
  const time = value => value ? new Date(value).toLocaleString(window.wincmuxI18n?.language === "en" ? "en-US" : "ko-KR") : "";
  const stateLabel = record => ({
    capturing: "시작 시점 수집 중", active: "진행 중", ending: "종료 시점 수집 중",
    done: record.error_end ? "오류로 종료" : "종료됨", failed: "비교할 수 없음"
  })[record.state] ?? record.state;

  function controls() {
    toggle.textContent = t(enabled ? "Task change history: on" : "Task change history: off");
    toggle.setAttribute("aria-pressed", String(enabled));
    toggle.disabled = busy || !workspace;
    start.disabled = busy || !enabled;
    titleInput.hidden = !enabled;
    titleInput.disabled = busy;
    const record = list.find(item => item.id === selected);
    tools.hidden = !record;
    scopeAll.setAttribute("aria-pressed", String(scope === "all"));
    scopeSince.setAttribute("aria-pressed", String(scope === "since_review"));
    scopeSince.disabled = !record?.reviewed_at;
    reload.disabled = busy;
    review.disabled = busy || result?.status !== "ready" || !result.token || Boolean(result.truncated);
    end.hidden = !record || record.state !== "active";
    end.disabled = busy;
  }

  async function show() {
    workspace = null;
    selected = null;
    titleInput.value = "";
    scope = "all";
    enabled = false;
    list = [];
    where.textContent = "";
    clearFiles();
    renderRecords();
    if (!dialog.open) dialog.showModal();
    await load();
  }

  function adopt(value) {
    if (workspace && value.workspace_id !== workspace) selected = null;
    workspace = value.workspace_id;
    where.textContent = value.name ?? "";
    enabled = Boolean(value.enabled);
    list = value.records ?? [];
    if (!list.some(item => item.id === selected)) {
      selected = null;
      result = null;
    }
    renderRecords();
  }

  async function load() {
    const ticket = ++sequence;
    clearFiles();
    controls();
    note(t("Loading changes…"));
    try {
      const value = await call({ op: "open" });
      if (ticket !== sequence) return;
      adopt(value);
      note(enabled ? (list.length ? "" : t("기록된 요청이 없습니다. 에이전트에 새 요청을 보내거나 기록 시작을 누르세요."))
        : t("작업 변경 기록이 꺼져 있습니다. 켜면 새 요청부터 기록합니다."));
      if (selected) await compare();
      else clearFiles();
    } catch (error) {
      if (ticket === sequence) note(t("Could not load the changes.") + " · " + errorText(error), true);
    }
    controls();
  }

  // Mutations carry the workspace on screen; the backend rejects them after a switch.
  async function mutate(params, confirmText) {
    if (!workspace || busy) return null;
    const owner = workspace;
    busy = true;
    controls();
    try {
      if (confirmText && !await window.confirm(t(confirmText))) return null;
      if (!dialog.open || workspace !== owner) return null;
      const reply = await call({ ...params, workspace_id: owner });
      return dialog.open && workspace === owner ? reply : null;
    } catch (error) {
      note(errorText(error), true);
      return null;
    } finally {
      busy = false;
      controls();
    }
  }

  async function changeSetting() {
    const next = !enabled;
    const value = await mutate({ op: "settings", enabled: next }, next
      ? "이 원격 작업공간에서 작업 변경 기록을 켤까요?\n\n파일 내용은 원격 Git 객체로 저장되며 기록을 꺼도 Git이 정리할 때까지 남을 수 있습니다. 이 PC에는 요청 제목과 비교 정보가 저장됩니다.\n일부 비밀 파일과 링크, 1 MiB 초과 파일 등은 제외하지만 소스에 포함된 비밀값은 저장될 수 있습니다.\nGit 저장소 루트에서만 사용할 수 있습니다."
      : "이 원격 작업공간의 작업 변경 기록을 끌까요?\n\n이 PC의 비교 기록을 삭제합니다. 원격 객체는 Git이 정리할 때까지 남을 수 있습니다.");
    if (value) {
      adopt(value);
      await load();
    }
  }

  async function startManual() {
    const name = titleInput.value.trim();
    const value = await mutate({ op: "start", title: name.slice(0, 120) });
    if (value) {
      titleInput.value = "";
      adopt(value);
      selected = list[0]?.id ?? null;
      scope = "all";
      await load();
    }
  }

  async function endRecord() {
    const value = await mutate({ op: "end", id: selected }, "이 요청의 기록을 지금 시점으로 종료할까요?\n종료 뒤에는 이 시점의 파일로 비교를 고정합니다.");
    if (value) {
      adopt(value);
      await load();
    }
  }

  function renderRecords() {
    records.replaceChildren();
    for (const record of list) {
      const item = node("li");
      const row = button("remote-task-record", "", () => select(record.id));
      row.setAttribute("aria-pressed", String(record.id === selected));
      const name = node("span", "remote-task-name", record.title || t("제목 없는 요청"));
      name.setAttribute("data-i18n-ignore", "");
      const meta = node("small", "", [t(stateLabel(record)), time(record.started_at)].join(" · "));
      row.append(name, meta);
      if (record.overlap) row.append(node("small", "warning", t("동시 작업 있음")));
      row.title = [record.title, record.reason && t(record.reason)].filter(Boolean).join("\n");
      item.append(row);
      records.append(item);
    }
    controls();
  }

  function select(id) {
    selected = id;
    scope = "all";
    renderRecords();
    void compare();
  }

  function setScope(next) {
    if (scope === next || !selected) return;
    scope = next;
    void compare();
  }

  function clearFiles() {
    result = null;
    files.replaceChildren();
    diff.replaceChildren();
  }

  async function compare() {
    const id = selected;
    const ticket = ++sequence;
    clearFiles();
    controls();
    note(t("Loading changes…"));
    try {
      const value = await call({ op: "compare", workspace_id: workspace, id, scope });
      if (ticket !== sequence || id !== selected) return;
      result = value;
      renderFiles();
    } catch (error) {
      if (ticket === sequence) note(t("Could not load the changes.") + " · " + errorText(error), true);
    }
    controls();
  }

  // A failed or pending capture is never shown as an empty change list.
  function renderFiles() {
    const notes = [];
    if (result.status === "pending") return note(t("The change record is still being collected. Refresh to check again."));
    if (result.status !== "ready") return note(t("Cannot compare") + (result.reason ? " · " + t(result.reason) : ""), true);
    notes.push(t(scope === "since_review"
      ? result.active ? "Changes since your last check, up to now." : "Changes since your last check, up to the end of the task."
      : result.active ? "Changes from the start of the task, up to now." : "Changes from the start to the end of the task."));
    if (result.overlap) notes.push(t("Another task ran in this folder at the same time. These changes may not all come from this task."));
    if (result.branch_changed) notes.push(t("작업 중 브랜치가 바뀌었습니다. 비교 범위를 확인하세요."));
    if (result.error_end) notes.push(t("요청이 오류로 끝났습니다."));
    if (result.truncated) notes.push(t("Only part of the file list is visible. You cannot mark the full set as checked."));
    if (result.reviewed_at) notes.push(t("Last checked") + " · " + time(result.reviewed_at));
    note(notes.join(" "), Boolean(result.overlap || result.branch_changed || result.truncated));
    if (!result.files.length) {
      files.append(node("li", "remote-task-empty", t("No changes in the recorded files.")));
      return;
    }
    for (const file of result.files) {
      const row = button("remote-task-file", "", () => void showFile(file.path, row));
      const kind = { A: "Added", D: "Deleted" }[file.status] ?? "Modified";
      const path = node("span", "remote-task-path", file.path);
      path.setAttribute("data-i18n-ignore", "");
      row.append(node("span", "remote-task-kind " + kind.toLowerCase(), t(kind)), path,
        node("small", "", file.binary ? t("바이너리") : `+${file.additions} −${file.deletions}`));
      row.title = file.path;
      const item = node("li");
      item.append(row);
      files.append(item);
    }
  }

  async function showFile(path, row) {
    const ticket = sequence;
    const request = ++fileRequest;
    const token = result?.token;
    const current = () => ticket === sequence && request === fileRequest && token === result?.token;
    for (const other of files.querySelectorAll(".remote-task-file")) other.setAttribute("aria-pressed", String(other === row));
    diff.replaceChildren(t("Loading changes…"));
    try {
      const value = await call({ op: "diff", workspace_id: workspace, id: selected, scope, token, path });
      if (!current()) return;
      renderDiff(value.diff);
    } catch (error) {
      if (current()) diff.replaceChildren(t("Could not load the changes.") + " · " + errorText(error));
    }
  }

  function renderDiff(text) {
    diff.replaceChildren();
    if (!text) return diff.append(t("There is no text difference to show."));
    const lines = text.split("\n");
    for (const line of lines.slice(0, 5000)) {
      const cls = line.startsWith("@@") ? "hunk" : line.startsWith("+") && !line.startsWith("+++") ? "add"
        : line.startsWith("-") && !line.startsWith("---") ? "del" : "";
      diff.append(node("span", cls, line + "\n"));
    }
    if (lines.length > 5000) diff.append(node("span", "hunk", t("Only the first 5,000 lines are shown.")));
  }

  // Saves the snapshot whose list is on screen, so later edits stay unchecked.
  async function markReviewed() {
    if (result?.status !== "ready" || result.truncated) return;
    const current = result;
    const value = await mutate({ op: "review", id: selected, scope, token: result.token });
    if (!value || current !== result) return;
    const record = list.find(item => item.id === selected);
    if (record) record.reviewed_at = value.reviewed_at;
    result.reviewed_at = value.reviewed_at;
    if (scope === "since_review") return compare();
    note(t("Marked as checked."));
    controls();
  }

  dialog.addEventListener("close", () => {
    sequence += 1;
    clearFiles();
  });
  window.addEventListener("wincmux:languagechange", () => {
    open.textContent = t("작업 변경");
    if (dialog.open) void load();
  });
})();
