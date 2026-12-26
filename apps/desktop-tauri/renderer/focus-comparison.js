"use strict";
// Local task change comparison for focus windows. Read-only: the host owns the dialog, styles and data access.
window.wincmuxFocusComparison = ({ root, request, t, back, entryId, full }) => {
  const LIMIT = 5000;
  const node = (tag, cls, text) => {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const texts = [];
  const label = (element, key) => {
    if (key) texts.push([element,key]);
    return element;
  };
  const button = (cls, key, action) => {
    const control = label(node("button", cls), key);
    control.type = "button";
    control.addEventListener("click", action);
    return control;
  };
  let scope = "all", listTicket = 0, diffTicket = 0, disposed = false;
  let result = null, failure = null, selected = null, shown = null; // shown: { value } or { error }

  const all = button("fc-scope", "All changes", () => setScope("all"));
  const since = button("fc-scope", "Since last check", () => setScope("since_review"));
  const head = node("div", "fc-head"), list = node("div", "fc-list"), body = node("div", "fc-body");
  const path = node("div", "fc-path"), preview = node("div", "fc-preview"), main = node("div", "fc-main");
  head.append(button("fc-back", "Back", () => back()), all, since,
    button("fc-refresh", "Refresh", () => void load()), button("fc-full", "Open full comparison", () => full()));
  preview.tabIndex = 0;
  main.append(path, preview);
  body.append(list, main);
  root.setAttribute("data-i18n-ignore", ""); // Translated here; paths and diff text stay as they are.
  root.replaceChildren(head, body);

  const note = (text, warning) => node("div", warning ? "fc-note fc-warning" : "fc-note", text);
  const problem = error => {
    const element = note(t("Could not load the changes.") + " · " + t(String(error?.message ?? error)), true);
    element.setAttribute("role", "alert");
    return element;
  };

  function renderList() {
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.path : null;
    list.replaceChildren();
    if (failure) return list.append(problem(failure));
    if (!result) return list.append(note(t("Loading changes…")));
    if (result.overlap) list.append(note(t("Another task ran in this folder at the same time. These changes may not all come from this task."), true));
    if (result.status === "pending") return list.append(note(t("The change record is still being collected. Refresh to check again.")));
    if (result.status !== "ready") {
      list.append(note(t("Cannot compare") + (result.reason ? " · " + t(result.reason) : ""), true));
      if (result.active) list.append(note(t("The task is in progress. Refresh to check again.")));
      return;
    }
    list.append(note(t(scope === "since_review"
      ? result.active ? "Changes since your last check, up to now." : "Changes since your last check, up to the end of the task."
      : result.active ? "Changes from the start of the task, up to now." : "Changes from the start to the end of the task.")));
    if (result.active) list.append(note(t("The task is in progress. Use Refresh to read newer changes.")));
    if (result.reviewed_at) list.append(note(t("Last checked") + " · " + new Date(result.reviewed_at).toLocaleString(window.wincmuxI18n?.language)));
    if (result.skipped) list.append(note(t("{count} files were excluded from recording. Their changes are not shown.").replace("{count}", String(result.skipped)), true));
    if (!result.files.length) return list.append(note(t("No changes in the recorded files.")));
    list.append(note(t("{count} files changed").replace("{count}", String(result.files.length))));
    for (const file of result.files) {
      const row = button("fc-file", "", () => void showFile(file.path));
      const kind = { A: "Added", D: "Deleted" }[file.status] ?? "Modified";
      row.dataset.path = row.title = file.path;
      row.setAttribute("aria-pressed", String(file.path === selected));
      row.append(node("span", "fc-kind", t(kind)), node("span", "fc-name", file.path),
        node("span", "fc-add", "+" + file.additions), node("span", "fc-del", "−" + file.deletions));
      list.append(row);
    }
    if (focused) [...list.querySelectorAll(".fc-file")].find(row => row.dataset.path === focused)?.focus();
  }

  function renderDiff() {
    preview.removeAttribute("aria-busy");
    preview.replaceChildren();
    path.textContent = path.title = selected ?? t("Select a file");
    if (!selected) return;
    if (!shown) {
      preview.setAttribute("aria-busy", "true");
      return preview.append(note(t("Loading changes…")));
    }
    if (shown.error) return preview.append(problem(shown.error));
    if (!shown.value) return preview.append(note(t("There is no text difference to show.")));
    const lines = shown.value.split("\n", LIMIT + 1), pre = node("pre", "fc-diff");
    for (const line of lines.slice(0, LIMIT)) {
      const cls = line.startsWith("@@") ? "fc-hunk" : line.startsWith("+") && !line.startsWith("+++") ? "fc-add"
        : line.startsWith("-") && !line.startsWith("---") ? "fc-del" : "";
      pre.append(node("span", cls, line + "\n"));
    }
    preview.append(pre);
    if (lines.length > LIMIT) preview.append(note(t("Only the first 5,000 lines are shown.")));
  }

  async function showFile(file) {
    if (disposed || result?.status !== "ready") return;
    const ticket = ++diffTicket, token = result.token;
    selected = file;
    shown = null;
    for (const row of list.querySelectorAll(".fc-file")) row.setAttribute("aria-pressed", String(row.dataset.path === file));
    renderDiff();
    let next;
    try { next = { value: (await request("diffTask", { entry_id: entryId, scope, token, path: file })).diff }; }
    catch (error) { next = { error }; }
    if (disposed || ticket !== diffTicket) return;
    shown = next;
    renderDiff();
  }

  async function load() {
    if (disposed) return;
    const ticket = ++listTicket, keep = selected;
    diffTicket += 1; // A new list brings a new token, so earlier diff replies are dropped.
    result = failure = selected = shown = null;
    renderList();
    renderDiff();
    try {
      const value = await request("changes", { entry_id: entryId, scope });
      if (disposed || ticket !== listTicket) return;
      result = value;
    } catch (error) {
      if (disposed || ticket !== listTicket) return;
      failure = error;
    }
    renderList();
    since.disabled = !result?.reviewed_at && scope === "all";
    const file = result?.files?.find(item=>item.path===keep) || result?.files?.[0];
    if (file) await showFile(file.path);
  }

  function setScope(next) {
    if (disposed || scope === next) return;
    scope = next;
    selected = null;
    translate();
    void load();
  }
  function translate() {
    for (const [element, key] of texts) if (key) element.textContent = t(key);
    all.setAttribute("aria-pressed", String(scope === "all"));
    since.setAttribute("aria-pressed", String(scope === "since_review"));
    list.setAttribute("aria-label", t("Changed files"));
  }
  const relabel = () => { translate(); renderList(); renderDiff(); };
  list.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...list.querySelectorAll(".fc-file")];
    if (!rows.length) return;
    event.preventDefault();
    const index = rows.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : -1);
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    row.focus();
    void showFile(row.dataset.path);
  });
  window.addEventListener("wincmux:languagechange", relabel);
  translate();
  function dispose() {
    disposed = true;
    window.removeEventListener("wincmux:languagechange", relabel);
    root.replaceChildren();
  }
  return { load, dispose };
};
