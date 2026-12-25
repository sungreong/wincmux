"use strict";

// Task change comparison inside the workspace viewer's Git tab. Local workspaces only.
// Nothing here polls: lists and diffs are read on user actions, and every reply is checked
// against the view that asked for it so another workspace never receives stale content.
// Sent-input history keeps at most this many bytes of a prompt; longer drafts would be cut there.
const DRAFT_LIMIT = 128 * 1024;

window.wincmuxTaskChanges = function ({ viewer, host, renderDiff, request }) {
  const t = key => window.wincmuxI18n.t(key);
  const node = (tag, cls, text) => {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (cls, label, action) => {
    const control = node("button", cls, label && t(label));
    control.type = "button";
    if (action) control.addEventListener("click", action);
    return control;
  };
  const sidebar = document.querySelector(".workspace-viewer-sidebar");
  const gitList = document.getElementById("viewerGitList");
  const gitPager = document.getElementById("viewerGitPager");
  const preview = document.getElementById("viewerPreview");
  const previewTitle = document.getElementById("viewerPreviewTitle");
  const listTitle = document.getElementById("viewerListTitle");

  const bar = node("div", "task-changes-bar");
  bar.hidden = true;
  const toggle = button("task-changes-toggle", "", () => void changeSetting());
  const controls = node("div", "task-changes-controls");
  const back = button("task-changes-back", "Back to Git status", () => host.leave());
  const scopeAll = button("task-changes-all", "All changes", () => setScope("all"));
  const scopeSince = button("task-changes-since", "Since last check", () => setScope("since_review"));
  const review = button("task-changes-review", "Mark checked up to here", () => void markReviewed());
  controls.append(scopeAll, scopeSince, review, back);
  const worktree = button("task-changes-worktree", "Create worktree", () => openWorktree());
  const settingsRow = node("div", "task-changes-settings");
  settingsRow.append(toggle, worktree);
  bar.append(settingsRow, controls);
  const list = node("div", "workspace-viewer-tree task-changes-list");
  list.hidden = true;
  sidebar.append(bar, list);

  let sequence = 0;
  let settingSequence = 0;
  let fileSequence = 0;
  let enabled = null;
  let scope = "all";
  let shownTarget = null;
  let result = null;
  let selectedPath = null;
  let acting = false; // one repository action at a time
  let actionDialog = null;

  const target = () => viewer.compare;
  const onGit = id => viewer.open && viewer.tab === "git" && viewer.workspaceId === id && host.workspaceId() === id;
  const current = (ticket, compare) => ticket === sequence && target() === compare && onGit(compare.workspaceId);

  function clearPreview() {
    fileSequence += 1;
    preview.removeAttribute("aria-busy");
    preview.replaceChildren();
    previewTitle.textContent = t("Select a file");
  }

  function labels() {
    toggle.textContent = t(enabled === null ? "Task change history: checking"
      : enabled ? "Task change history: on" : "Task change history: off");
    toggle.setAttribute("aria-pressed", String(enabled === true));
    toggle.disabled = enabled === null;
    back.textContent = t("Back to Git status");
    worktree.textContent = t("Create worktree");
    worktree.disabled = acting;
    scopeAll.textContent = t("All changes");
    scopeSince.textContent = t("Since last check");
    review.textContent = t("Mark checked up to here");
    scopeAll.setAttribute("aria-pressed", String(scope === "all"));
    scopeSince.setAttribute("aria-pressed", String(scope === "since_review"));
    review.disabled = result?.status !== "ready" || !result.token;
  }

  // Called whenever the viewer changes tab, workspace or visibility.
  function sync() {
    sequence += 1;
    fileSequence += 1;
    settingSequence += 1;
    const git = viewer.open && viewer.tab === "git" && !String(viewer.workspaceId).startsWith("remote:")
      && Boolean(viewer.workspaceId);
    const compare = git ? target() : null;
    if (compare !== shownTarget) {
      scope = "all";
      selectedPath = null;
      shownTarget = compare;
    }
    result = null;
    enabled = null;
    list.replaceChildren();
    list.hidden = !compare;
    controls.hidden = !compare;
    bar.hidden = !git;
    worktree.hidden = Boolean(compare);
    actionDialog?.dropIfStale();
    if (compare) {
      gitList.hidden = true;
      gitList.replaceChildren();
      gitPager.hidden = true;
      listTitle.textContent = t("Task changes");
    }
    labels();
  }

  function refresh() {
    void loadSettings();
    if (target()) void load();
  }

  async function loadSettings() {
    const id = viewer.workspaceId;
    if (!id || bar.hidden) return;
    const ticket = ++settingSequence;
    try {
      const value = await request("task_changes.settings", { workspace_id: id });
      if (ticket !== settingSequence || !onGit(id)) return;
      enabled = Boolean(value.enabled);
    } catch (error) {
      if (ticket !== settingSequence || !onGit(id)) return;
      enabled = null;
      host.showError(error);
    }
    labels();
  }

  async function changeSetting() {
    const id = viewer.workspaceId;
    if (enabled === null || !onGit(id)) return;
    const next = !enabled;
    const accepted = await window.confirm(t(next
      ? "Turn on task change history for this workspace?\n\nCopies of code file contents are saved on this PC for each new request.\nExcluded: ignored files, secret and key files, build and dependency folders, binary files and files over 1 MB.\nA workspace over 64 MB or 20,000 files is not recorded. Only recent tasks are kept."
      : "Turn off task change history for this workspace?\n\nThe saved change records of this workspace are deleted and cannot be restored."));
    if (!accepted || !onGit(id)) return;
    const ticket = ++settingSequence;
    toggle.disabled = true;
    try {
      const value = await request("task_changes.settings", { workspace_id: id, enabled: next });
      if (ticket !== settingSequence || !onGit(id)) return;
      enabled = Boolean(value.enabled);
      labels();
      if (target()) void load();
    } catch (error) {
      if (ticket !== settingSequence || !onGit(id)) return;
      labels();
      host.showError(error);
    }
  }

  function setScope(next) {
    if (!target() || scope === next) return;
    scope = next;
    selectedPath = null;
    void load();
  }

  const note = (text, cls) => node("div", "workspace-viewer-note" + (cls ? " " + cls : ""), text);

  function renderList() {
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.path : null;
    list.replaceChildren();
    if (result.overlap) {
      list.append(note(t("Another task ran in this folder at the same time. These changes may not all come from this task."), "task-changes-warning"));
    }
    if (result.status === "pending") {
      list.append(note(t("The change record is still being collected. Refresh to check again.")));
      return;
    }
    if (result.status !== "ready") {
      list.append(note(t("Cannot compare") + (result.reason ? " · " + t(result.reason) : ""), "task-changes-warning"));
      if (result.active) list.append(note(t("The task is in progress. Refresh to check again.")));
      return;
    }
    list.append(note(t(scope === "since_review"
      ? result.active ? "Changes since your last check, up to now." : "Changes since your last check, up to the end of the task."
      : result.active ? "Changes from the start of the task, up to now." : "Changes from the start to the end of the task.")));
    if (result.active) list.append(note(t("The task is in progress. Use Refresh to read newer changes.")));
    if (result.reviewed_at) {
      const when = new Date(result.reviewed_at).toLocaleString(window.wincmuxI18n.language);
      list.append(note(t("Last checked") + " · " + when));
    }
    if (result.skipped) {
      list.append(note(t("{count} files were excluded from recording. Their changes are not shown.")
        .replace("{count}", String(result.skipped)), "task-changes-warning"));
    }
    if (!result.files.length) {
      list.append(note(t("No changes in the recorded files.")));
      return;
    }
    list.append(summary(result.files));
    for (const file of result.files) list.append(fileRow(file));
    if (focused) [...list.querySelectorAll(".task-changes-file")].find(row => row.dataset.path === focused)?.focus();
  }

  // Totals cover only the files returned for the scope on screen.
  function summary(files) {
    const total = key => files.reduce((sum, file) => sum + (Number(file[key]) || 0), 0);
    const line = note("", "task-changes-summary");
    line.append(node("span", "", t("{count} files changed").replace("{count}", String(files.length))),
      node("span", "task-changes-added", "+" + total("additions")),
      node("span", "task-changes-removed", "−" + total("deletions")));
    return line;
  }

  // Badges report recorded signals only; neither one identifies who made a change.
  function fileBadges(file) {
    const items = [];
    if (file.evidence === "edit_event") {
      items.push(["Edit signal", "An edit event was recorded for this file. It does not show who made the change.", ""]);
    }
    if (file.concurrent_edit === true) {
      items.push(["Concurrent edit", "Edits to this file overlapped. The author of each change is not determined.", " task-changes-warning"]);
    }
    return items;
  }

  function fileRow(file) {
    const row = button("workspace-viewer-row workspace-viewer-git-row task-changes-file", "", () => void showFile(file.path));
    row.dataset.path = file.path;
    row.title = file.path;
    if (file.path === selectedPath) row.classList.add("selected");
    const kind = { A: ["added", "Added"], D: ["deleted", "Deleted"] }[file.status] || ["modified", "Modified"];
    const status = node("span", "workspace-viewer-git-status " + kind[0], t(kind[1]));
    const parts = file.path.split("/");
    const name = node("span", "workspace-viewer-git-name", parts.pop());
    name.setAttribute("data-i18n-ignore", "");
    const detail = node("span", "workspace-viewer-git-path");
    detail.setAttribute("data-i18n-ignore", "");
    detail.append(node("span", "task-changes-added", "+" + file.additions), " ",
      node("span", "task-changes-removed", "−" + file.deletions), " · " + (parts.join("/") || "."));
    row.append(status, name, detail);
    const items = fileBadges(file);
    if (items.length) {
      const badges = node("span", "task-changes-badges");
      for (const [label, , cls] of items) badges.append(node("span", "task-changes-badge" + cls, t(label)));
      row.append(badges);
      row.title = [file.path, ...items.map(([label, hint]) => t(label) + ": " + t(hint))].join("\n");
    }
    return row;
  }

  async function load() {
    const compare = target();
    if (!compare) return;
    const ticket = ++sequence;
    result = null;
    labels();
    clearPreview();
    list.replaceChildren(note(t("Loading changes…")));
    try {
      const value = await request("task_changes.list", {
        workspace_id: compare.workspaceId, entry_id: compare.entryId, scope
      });
      if (!current(ticket, compare)) return;
      result = value;
      labels();
      renderList();
      if (selectedPath && value.files.some(file => file.path === selectedPath)) void showFile(selectedPath);
      else selectedPath = null;
    } catch (error) {
      if (!current(ticket, compare)) return;
      list.replaceChildren(note(t("Could not load the changes.") + " · " + t(String(error?.message ?? error)), "task-changes-warning"));
    }
  }

  async function showFile(path) {
    const compare = target();
    if (!compare || result?.status !== "ready") return;
    const ticket = sequence;
    const token = result.token;
    clearPreview();
    const read = fileSequence;
    selectedPath = path;
    for (const row of list.querySelectorAll(".task-changes-file")) row.classList.toggle("selected", row.dataset.path === path);
    previewTitle.textContent = path;
    preview.setAttribute("aria-busy", "true");
    preview.append(note(t("Loading changes…")));
    const stale = () => read !== fileSequence || !current(ticket, compare);
    try {
      const value = await request("task_changes.diff", {
        workspace_id: compare.workspaceId, entry_id: compare.entryId, scope, token, path
      });
      if (stale()) return;
      preview.removeAttribute("aria-busy");
      const body = node("div");
      body.setAttribute("data-i18n-ignore", "");
      if (value.diff) renderDiff(body, value.diff);
      else body.append(note(t("There is no text difference to show.")));
      const limit = body.querySelector(".workspace-viewer-note");
      if (limit && value.diff) limit.textContent = t("Only the first 5,000 lines are shown.");
      preview.replaceChildren(body);
      const actions = value.diff ? reviewAction(path, value.diff, () => !stale()) : node("div", "task-changes-send");
      const file = result.files.find(item => item.path === path);
      // Restore is offered only for a finished task; the runtime checks the current file again.
      if (result.active === false && file) actions.append(button("task-changes-restore", "Restore this file",
        () => openRestore(compare, { ...file }, scope, token, () => !stale())));
      if (actions.childElementCount) preview.prepend(actions);
    } catch (error) {
      if (stale()) return;
      preview.removeAttribute("aria-busy");
      preview.replaceChildren(note(t("Could not load the changes.") + " · " + t(String(error?.message ?? error)), "task-changes-warning"));
    }
  }

  // Adds only the file on screen to another agent's draft. The user reads it there and sends it.
  function reviewAction(path, diff, stillShown) {
    const box = node("div", "task-changes-send");
    box.append(button("task-changes-request", "Request review of this file", () => requestReview(path, diff, stillShown)));
    return box;
  }

  function requestReview(path, diff, stillShown) {
    if (!stillShown()) return;
    const source = localSelectionSource(target().workspaceId);
    if (!source) return;
    const origin = result.session_id;
    // A fence longer than any backtick run keeps the diff in one block.
    const fence = "`".repeat((diff.match(/`+/g) || []).reduce((size, run) => Math.max(size, run.length + 1), 3));
    const raw = t("Please review the changes in this file. Do not edit any files before I confirm.")
      + "\n\n" + fence + "diff\n" + diff + (diff.endsWith("\n") ? "" : "\n") + fence;
    const tooLong = t("The draft would exceed 128 KB, so nothing was added. The diff is never cut short. Shorten the draft or ask the agent to read the file.");
    if (new Blob([raw]).size > DRAFT_LIMIT) return host.showError(tooLong);
    window.wincmuxTerminalCopy.chooseTarget({
      title: t("Request a review from another agent"),
      preview: true,
      limit: DRAFT_LIMIT,
      tooLong,
      fields: [...source.fields, ["File", path],
        ["Comparison", t(scope === "since_review" ? "Since last check" : "All changes")]],
      targets: async () => (await source.targets()).filter(row => row.version !== origin),
      async select(row, pending) {
        if (row.version === origin) return;
        if (!stillShown()) return;
        const input = await source.select(row, () => pending() && stillShown());
        if (stillShown()) return input;
      }
    }, raw, text => window.wincmux.clipboardWrite(text)
      .then(() => host.message(t("Copied the review request.")))
      .catch(host.showError));
  }

  // Paths and names stay untranslated: every text here is translated once, when it is built.
  function openAction({ title, lines, field, submitLabel, stillValid, run }) {
    if (acting || actionDialog) return;
    const dialog = node("dialog", "task-changes-dialog");
    dialog.setAttribute("data-i18n-ignore", "");
    dialog.setAttribute("aria-label", title);
    const form = node("form");
    const error = node("p", "task-changes-dialog-error task-changes-warning");
    error.setAttribute("role", "alert");
    const output = node("div", "task-changes-result");
    output.setAttribute("role", "status");
    const submit = button("task-changes-submit", "");
    submit.type = "submit";
    submit.textContent = submitLabel;
    const cancel = button("task-changes-cancel", "Cancel", () => dialog.close());
    const actions = node("div", "task-changes-dialog-actions");
    actions.append(cancel, submit);
    form.append(node("h3", "", title), ...lines.map(line => node("p", "", line)));
    if (field) form.append(field);
    form.append(error, output, actions);
    dialog.append(form);
    const input = field?.querySelector("input");
    let done = false;
    const discard = () => {
      if (actionDialog?.element !== dialog) return;
      actionDialog = null;
      dialog.remove();
    };
    const dismiss = () => { dialog.close(); discard(); };
    actionDialog = {
      element: dialog,
      dropIfStale() { if (!acting && !done && !stillValid()) dismiss(); }
    };
    dialog.addEventListener("cancel", event => { if (acting) event.preventDefault(); });
    // A forced close while running is reopened below so the outcome is not lost.
    dialog.addEventListener("close", () => { if (!acting && !dialog.open) discard(); });
    // Keys stay in the dialog instead of reaching the viewer or terminal shortcuts.
    dialog.addEventListener("keydown", event => event.stopPropagation());
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (acting || done) return;
      if (!stillValid()) return dismiss();
      acting = true;
      submit.disabled = cancel.disabled = true;
      if (input) input.readOnly = true;
      error.textContent = "";
      output.replaceChildren(node("p", "", t("Working…")));
      labels();
      try {
        const value = await run();
        done = true;
        output.replaceChildren(...value);
        submit.hidden = true;
        cancel.textContent = t("Close");
      } catch (failure) {
        output.replaceChildren();
        error.textContent = t(String(failure?.message ?? failure));
        submit.disabled = false;
        if (input) input.readOnly = false;
      } finally {
        acting = false;
        cancel.disabled = false;
        labels();
        if (!dialog.open) dialog.showModal();
      }
    });
    document.body.append(dialog);
    dialog.showModal();
    (input || cancel).focus();
  }

  function copyablePath(label, path) {
    const wrap = node("div", "task-changes-path");
    const input = node("input");
    input.readOnly = true;
    input.value = path;
    input.setAttribute("aria-label", t(label));
    const copy = button("task-changes-copy", "Copy path", () => window.wincmux.clipboardWrite(path)
      .then(() => { copy.textContent = t("Copied"); })
      .catch(() => { input.focus(); input.select(); }));
    wrap.append(node("span", "", t(label)), input, copy);
    return wrap;
  }

  function openWorktree() {
    const id = viewer.workspaceId;
    const stillValid = () => onGit(id) && !target();
    if (!id || !stillValid()) return;
    const field = node("label", "task-changes-field", t("Worktree name"));
    const input = node("input", "task-changes-name");
    input.required = true;
    input.maxLength = 64;
    input.autocomplete = "off";
    input.spellcheck = false;
    field.append(input);
    openAction({
      title: t("Create worktree"), field, stillValid, submitLabel: t("Create"),
      lines: [
        t("A new branch with this name is created from HEAD, in a sibling folder of the repository named <repository>-<name>."),
        t("Uncommitted changes are not copied. A new workspace is not created automatically.")
      ],
      async run() {
        const value = await request("task_changes.worktree", { workspace_id: id, name: input.value.trim() });
        return [node("p", "", t("Worktree created.") + " " + t("Branch") + ": " + value.branch),
          copyablePath("Worktree folder", value.path)];
      }
    });
  }

  function openRestore(compare, file, fileScope, token, stillValid) {
    if (!stillValid()) return;
    const effect = file.status === "A"
      ? "The file will be removed because it did not exist in that version. {added} added lines are removed."
      : file.status === "D"
        ? "The deleted file will be created again. {removed} deleted lines come back."
        : "The file content will be replaced. {added} added lines are removed and {removed} deleted lines come back.";
    openAction({
      title: t("Restore this file"), stillValid, submitLabel: t("Restore file"),
      lines: [
        t("File") + ": " + file.path,
        t("Restore to") + ": " + t(fileScope === "since_review" ? "The version at your last check" : "The version at the start of the task"),
        t(effect).replace("{added}", String(file.additions)).replace("{removed}", String(file.deletions)),
        t("Only this file changes. It must still match the end of the task. An existing file is first moved to a backup folder inside the Git directory."),
        t("The diff shown here is a record of the task and does not change after restoring.")
      ],
      async run() {
        const value = await request("task_changes.restore", {
          workspace_id: compare.workspaceId, entry_id: compare.entryId, scope: fileScope, path: file.path, token
        });
        return [node("p", "", t("File restored.")), value.backup
          ? copyablePath("Backup location", value.backup)
          : node("p", "", t("There was no current file, so no backup was made."))];
      }
    });
  }

  // Sends the token of the list on screen, so edits made after it was read stay unchecked.
  async function markReviewed() {
    const compare = target();
    if (!compare || result?.status !== "ready") return;
    const ticket = sequence;
    review.disabled = true;
    try {
      const value = await request("task_changes.review", {
        workspace_id: compare.workspaceId, entry_id: compare.entryId, token: result.token
      });
      if (!current(ticket, compare)) return;
      result.reviewed_at = value.reviewed_at;
      host.message(t("Marked as checked."));
      if (scope === "since_review") void load();
      else {
        renderList();
        labels();
      }
    } catch (error) {
      if (!current(ticket, compare)) return;
      labels();
      host.showError(t(String(error?.message ?? error)));
    }
  }

  list.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...list.querySelectorAll(".task-changes-file")];
    if (!rows.length) return;
    event.preventDefault();
    event.stopPropagation();
    const index = rows.indexOf(document.activeElement);
    const next = rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))];
    next.focus();
    void showFile(next.dataset.path);
  });
  window.addEventListener("wincmux:languagechange", () => {
    labels();
    if (result && target() && !list.hidden) {
      listTitle.textContent = t("Task changes");
      renderList();
    }
  });
  return { sync, refresh, focus: () => scopeAll.focus() };
};
