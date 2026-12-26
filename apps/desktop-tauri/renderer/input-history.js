"use strict";

window.wincmuxInputConversation = state => state?.hook?.active ? state.hook.agent_id : null;

window.wincmuxInputHistoryTarget = (row, available) => {
  const sameConversation = pane => pane.conversation_id === row.conversation_id && pane.provider === row.provider;
  const exact = available.find(pane => pane.session_id === row.session_id
    && (!row.conversation_id || !pane.conversation_id || sameConversation(pane)));
  if (exact || !row.conversation_id) return exact;
  const resumed = available.filter(sameConversation);
  return resumed.length === 1 ? resumed[0] : undefined;
};

// `ended` only means the response finished; it never claims the task succeeded.
const inputTaskStates = Object.freeze({
  accepted: "Request accepted", running: "In progress", blocked: "Needs approval",
  ended: "Response ended", error: "Response error", unknown: "Status unknown"
});

window.wincmuxInputHistoryTask = task => {
  if (!task || typeof task !== "object" || !Object.hasOwn(inputTaskStates, task.state)) return null;
  if (!Number.isFinite(task.updated_at) || task.updated_at <= 0) return null;
  const excerpt = typeof task.result_excerpt === "string" && task.result_excerpt.trim() ? task.result_excerpt : null;
  return { state: task.state, label: inputTaskStates[task.state], updated_at: task.updated_at, result_excerpt: excerpt };
};

window.wincmuxInputHistory = function ({ picker, panel, select, request, context, terminals, jump, openConversation, remote }) {
  const t = key => window.wincmuxI18n.t(key);
  const node = (tag, cls) => Object.assign(document.createElement(tag), { className: cls || "" });
  const button = (label, action, cls) => {
    const control = node("button", cls);
    control.type = "button";
    control.textContent = t(label);
    control.onclick = action;
    return control;
  };
  const describe = (element, label) => {
    element.title = t(label);
    element.setAttribute("aria-label", t(label));
  };
  const iconButton = (icon, label, action) => {
    const control = button("", action, "icon-control input-history-icon");
    control.innerHTML = paneIconMarkup(icon);
    describe(control, label);
    return control;
  };
  const tab = button("Sent inputs", select);
  picker.insertBefore(tab, picker.lastElementChild);
  const view = node("section", "input-history");
  view.hidden = true;
  panel.after(view);
  const toolbar = node("div", "input-history-toolbar");
  const visibility = historyVisibility(request, "input_history", resetGroups);
  const hide = filters => {
    if (scope?.workspace_id) return visibility.hide({ workspace_id: scope.workspace_id, ...filters });
  };
  const scopes = node("div", "notice-view-tabs");
  scopes.setAttribute("role", "group");
  scopes.setAttribute("aria-label", "Input scope");
  const current = button("Current terminal", () => changeScope(false));
  const workspace = button("This workspace", () => changeScope(true));
  scopes.append(current, workspace);
  const tools = node("div", "input-history-tools");
  const refresh = iconButton("refresh", "Refresh", resetGroups);
  const compact = iconButton("viewSimple", "Compact view", () => setCompact(true));
  const detailed = iconButton("viewDetail", "Detailed view", () => setCompact(false));
  const filtersButton = iconButton("filter", "Filter and sort", () => toggleFilters(filters.hidden));
  const hideScope = historyHideButton("Hide sent inputs in this view", () => hide({
    all: true, snapshot,
    session_id: scope?.session_id, current_conversation_id: scope?.current_conversation_id,
    current_provider: scope?.current_provider
  }));
  tools.append(compact, detailed, filtersButton, refresh, hideScope);
  toolbar.append(scopes, tools);
  const search = node("input");
  search.type = "search";
  search.maxLength = 200;
  const filters = node("div", "input-history-filters");
  filters.id = "input-history-filters";
  filtersButton.setAttribute("aria-controls", filters.id);
  toggleFilters(false);
  const filterFields = node("div");
  const filterField = (tag, type, container = filterFields) => {
    const label = node("label");
    const caption = node("span");
    const control = node(tag);
    if (type) control.type = type;
    label.append(caption, control);
    container.append(label);
    return [caption, control];
  };
  const [sortLabel, order] = filterField("select");
  order.add(new Option("", "newest"));
  order.add(new Option("", "oldest"));
  const [fromLabel, from] = filterField("input", "date");
  const [untilLabel, until] = filterField("input", "date");
  const clearDates = iconButton("close", "Clear dates", () => {
    from.value = until.value = "";
    void resetGroups();
  });
  filters.append(filterFields, clearDates);
  const pointerKey = "wincmux.input-history.move-pointer";
  let followPointer = localStorage.getItem(pointerKey) === "1";
  const pointer = iconButton("cursorAgent", "Move mouse pointer on jump", () => {
    followPointer = !followPointer;
    localStorage.setItem(pointerKey, followPointer ? "1" : "0");
    pointer.setAttribute("aria-pressed", String(followPointer));
  });
  tools.insertBefore(pointer, refresh);
  const status = node("p", "input-history-status");
  status.setAttribute("role", "status");
  const groups = node("div", "input-history-list");
  const archiveButton = button("", openArchive, "input-history-archive-trigger");
  archiveButton.hidden = true;
  archiveButton.setAttribute("aria-haspopup", "dialog");
  const archive = node("dialog", "input-history-archive-dialog");
  const archiveBody = node("section", "input-history");
  const archiveHeader = node("header");
  const archiveTitle = node("h2");
  archiveTitle.id = "input-history-archive-title";
  archive.setAttribute("aria-labelledby", archiveTitle.id);
  archiveHeader.append(archiveTitle, iconButton("close", "Close", () => archive.close()));
  const archiveLabel = node("span");
  const archiveCount = node("span", "input-history-count");
  const archiveSearch = node("input");
  archiveSearch.type = "search";
  archiveSearch.maxLength = 200;
  const archiveSession = node("select");
  archiveSession.autofocus = true;
  archiveSession.add(new Option("", ""));
  const archiveFilters = node("details", "input-history-filters");
  const archiveFilterSummary = node("summary");
  const archiveFields = node("div");
  const [archiveSortLabel, archiveOrder] = filterField("select", undefined, archiveFields);
  archiveOrder.add(new Option("", "newest"));
  archiveOrder.add(new Option("", "oldest"));
  const [archiveFromLabel, archiveFrom] = filterField("input", "date", archiveFields);
  const [archiveUntilLabel, archiveUntil] = filterField("input", "date", archiveFields);
  archiveFilters.append(archiveFilterSummary, archiveFields, iconButton("close", "Clear dates", () => {
    archiveFrom.value = archiveUntil.value = "";
    void resetArchive();
  }));
  const archiveList = node("div", "input-history-table-wrap");
  const archiveStatus = node("p", "input-history-status");
  archiveStatus.setAttribute("role", "status");
  const conversationsPager = createPager("Conversation pages", (before, index) => loadGroups(before, index, false));
  const archivePageSize = 20;
  const archivePager = createPager("Ended conversation pages", (before, index) => loadGroups(before, index, true), archivePageSize);
  archiveButton.append(archiveLabel, archiveCount);
  archiveBody.append(archiveSession, archiveSearch, archiveFilters, archiveStatus, archiveList, archivePager.nav);
  archive.append(archiveHeader, archiveBody);
  document.body.append(archive);
  view.append(toolbar, visibility.feedback, search, filters, status, groups, conversationsPager.nav, archiveButton);

  const compactKey = "wincmux.input-history.compact";
  setCompact(localStorage.getItem(compactKey) === "1");
  let all = true;
  let scope;
  let archiveScope;
  let generation = 0;
  let archiveGeneration = 0;
  let archiveSnapshot;
  let archiveDebounce;
  let newest;
  let snapshot;
  let debounce;
  let watch;
  let newInputs = false;
  const cards = new Map();
  const taskKeys = new WeakMap();
  const taskKey = task => task ? JSON.stringify([task.state, task.updated_at, task.result_excerpt]) : "";
  const pendingTaskStates = new Set(["accepted", "running", "blocked"]);
  const keyOf = row => JSON.stringify([row.session_id, row.conversation_id]);
  const displayTime = value => new Date(value).toLocaleString(window.wincmuxI18n.language, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit"
  });

  function setCompact(enabled) {
    view.dataset.compact = String(enabled);
    archiveBody.dataset.compact = String(enabled);
    compact.setAttribute("aria-pressed", String(enabled));
    detailed.setAttribute("aria-pressed", String(!enabled));
    localStorage.setItem(compactKey, enabled ? "1" : "0");
  }

  function toggleFilters(open) {
    filters.hidden = !open;
    filtersButton.setAttribute("aria-expanded", String(open));
  }

  function createPager(label, load, pageSize) {
    const nav = node("nav", "input-history-pages");
    const previous = iconButton("pagePrevious", "Previous page", () => go(page - 1));
    const next = iconButton("pageNext", "Next page", () => go(page + 1));
    const indicator = node(pageSize ? "select" : "span");
    if (!pageSize) indicator.setAttribute("aria-live", "polite");
    nav.append(previous, indicator, next);
    let page = 0;
    let pageCount = 1;
    let cursors = [undefined];
    let locked = false;
    let revision = 0;
    const canGo = index => index >= 0 && index < (pageSize ? pageCount : cursors.length);
    function render() {
      nav.hidden = !pageSize && cursors.length === 1;
      nav.setAttribute("aria-label", t(label));
      if (pageSize) {
        describe(indicator, "Select page");
        const pageLabel = t("{page} / {total} pages");
        const firstLabel = pageLabel.replace("{page}", 1).replace("{total}", pageCount);
        if (indicator.options[0]?.text !== firstLabel || indicator.options.length !== pageCount) {
          const options = document.createDocumentFragment();
          for (let index = 0; index < pageCount; index++) {
            options.append(new Option(pageLabel.replace("{page}", index + 1).replace("{total}", pageCount), index));
          }
          indicator.replaceChildren(options);
        }
        indicator.value = String(page);
        indicator.disabled = locked || pageCount === 1;
      } else {
        indicator.textContent = t("History page {page}").replace("{page}", String(page + 1));
      }
      previous.setAttribute("aria-disabled", String(locked || !canGo(page - 1)));
      next.setAttribute("aria-disabled", String(locked || !canGo(page + 1)));
      describe(previous, "Previous page");
      describe(next, "Next page");
    }
    async function go(index) {
      if (locked || !canGo(index)) return;
      const ticket = revision;
      locked = true;
      render();
      try {
        const result = await load(cursors[index], index);
        if (ticket !== revision || !result) return;
        page = index;
        if (pageSize) {
          pageCount = Math.max(1, Math.ceil(result.total / pageSize));
        } else {
          cursors.length = index + 1;
          if (result.next) cursors.push(result.next);
        }
      } finally {
        if (ticket === revision) {
          locked = false;
          render();
        }
      }
    }
    if (pageSize) indicator.onchange = () => void go(Number(indicator.value));
    render();
    return {
      nav, render,
      reset() {
        revision += 1;
        page = 0;
        pageCount = 1;
        cursors = [undefined];
        locked = false;
        render();
        return go(0);
      }
    };
  }

  function labels() {
    const selected = !view.hidden;
    tab.title = t("Sent inputs");
    tab.textContent = t("Sent");
    tab.setAttribute("aria-label", tab.title);
    tab.setAttribute("aria-pressed", String(selected));
    view.setAttribute("aria-label", t("Sent inputs"));
    current.textContent = t("Current terminal");
    workspace.textContent = t("This workspace");
    current.setAttribute("aria-pressed", String(!all));
    workspace.setAttribute("aria-pressed", String(all));
    search.placeholder = t("Search sent inputs");
    search.setAttribute("aria-label", search.placeholder);
    describe(filtersButton, "Filter and sort");
    describe(compact, "Compact view");
    describe(detailed, "Detailed view");
    describe(refresh, newInputs ? "Show new inputs" : "Refresh");
    describe(pointer, "Move mouse pointer on jump");
    pointer.setAttribute("aria-pressed", String(followPointer));
    sortLabel.textContent = t("Sort by time");
    order.options[0].text = t("Newest first");
    order.options[1].text = t("Oldest first");
    fromLabel.textContent = t("Start date");
    untilLabel.textContent = t("End date");
    describe(clearDates, "Clear dates");
    archiveLabel.textContent = t("Ended conversations");
    archiveTitle.textContent = archiveLabel.textContent;
    archiveCount.title = t("Ended conversations in this workspace");
    archiveSearch.placeholder = t("Search prompts or IDs");
    archiveSearch.setAttribute("aria-label", archiveSearch.placeholder);
    describe(archiveSession, "Terminal session");
    archiveSession.options[0].text = t("All terminal sessions");
    archiveFilterSummary.textContent = t("Filter and sort");
    archiveSortLabel.textContent = sortLabel.textContent;
    archiveOrder.options[0].text = order.options[0].text;
    archiveOrder.options[1].text = order.options[1].text;
    archiveFromLabel.textContent = fromLabel.textContent;
    archiveUntilLabel.textContent = untilLabel.textContent;
    conversationsPager.render();
    archivePager.render();
    for (const { pager } of cards.values()) pager.render();
  }

  function archivePaneName(row) {
    const provider = window.wincmuxActivity.providerName(row.provider);
    const identity = [row.group_name, row.pane_name, provider].filter(Boolean).join(" · ") || t("Terminal");
    const session = row.session_id.length > 16 ? row.session_id.slice(0, 8) : row.session_id;
    return identity + " · " + session;
  }

  function live(row, available) {
    return window.wincmuxInputHistoryTarget(row, available);
  }

  function updateCards() {
    const available = terminals();
    const session = context().session;
    for (const { row, meta, badge, details } of cards.values()) {
      const pane = live(row, available);
      let provider = window.wincmuxActivity.providerName(row.provider);
      if (!provider) provider = t(row.provider === "shell" ? "Shell" : "Terminal");
      const name = pane?.pane_name || row.pane_name || t("Terminal") + " " + row.session_id.slice(0, 8);
      meta.textContent = [provider, pane?.group_name || row.group_name, t(name)].filter(Boolean).join(" · ");
      meta.title = meta.textContent + " · " + displayTime(row.sent_at);
      badge.textContent = t(!pane ? "Session ended" : pane.session_id === session ? "Current terminal" : "Open");
      badge.dataset.live = String(Boolean(pane));
      for (const control of details.querySelectorAll("[data-history-jump]")) control.disabled = !pane;
    }
  }

  let jumpGeneration = 0;
  let closeJumpError;
  const dialog = view.closest("dialog");
  dialog?.addEventListener("close", () => {
    if (!dialog.open) closeJumpError?.();
  });
  let selectedInput;
  function selectInput(id) {
    selectedInput = id;
    for (const button of groups.querySelectorAll("[data-input-id]")) {
      if (button.dataset.inputId === String(id)) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
  }
  async function jumpTo(row, item, workspace = scope.workspace_id) {
    const ticket = ++jumpGeneration;
    closeJumpError?.();
    status.textContent = "";
    const newer = selectedInput != null && item.id > selectedInput;
    selectInput(item.id);
    status.removeAttribute("data-target-pane");
    const target = await jump(workspace, row);
    if (ticket !== jumpGeneration) return { status: "superseded" };
    if (!target) {
      showError("Terminal is no longer available.");
      updateCards();
      return { status: "terminal_unavailable" };
    }
    await target.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (ticket !== jumpGeneration || !target.current()) return { status: "superseded" };
    const term = target.term;
    const sameSession = target.sessionId === row.session_id;
    // A newer submission may be missing from the paged history currently on screen.
    const result = await request("input_history.entries", {
      workspace_id: workspace, session_id: row.session_id,
      conversation_id: row.conversation_id, entry_id: item.id, limit: 1
    }).catch(() => null);
    if (ticket !== jumpGeneration || !target.current()) return { status: "superseded" };
    const currentItem = result?.items?.[0];
    const profileMatches = Boolean(currentItem)
      && (sameSession || !currentItem.profile_known || currentItem.profile_id === target.profileId);
    const locate = () => sameSession && currentItem && !(currentItem.offset_count > 1)
      ? window.wincmuxHistoryOutput.locate(term, currentItem.output_offset) : {};
    const count = sameSession ? currentItem?.prompt_count : currentItem?.conversation_prompt_count;
    const navigator = window.wincmuxInputNavigator(term, row.provider, item.prompt);
    const visibleScreen = { markedOnly: true, visibleScreen: true };
    const findMatch = () => {
      if (!profileMatches || item.truncated) return null;
      if (term.buffer.active.type === "alternate") {
        return count === 1 ? navigator.find(visibleScreen) : null;
      }
      const location = locate();
      let match = null;
      if (!location.expired && Number.isInteger(location.anchorLine)) {
        match = navigator.find({
          ...location, exactAnchor: location.restored && count > 1
        });
        if (!match && location.restored && count > 1 && Number.isInteger(currentItem.prompt_rank)) {
          // Claude can redraw the submitted question above its former input row.
          match = navigator.find({
            ...location, markedOnly: true, anchorAfterInput: true,
            occurrence: currentItem.prompt_rank, occurrenceCount: count
          });
        }
      }
      if (!match && count === 1) {
        match = navigator.find({ markedOnly: true });
      }
      return match;
    };
    let match = findMatch();
    if (profileMatches && !item.truncated && count === 1 && navigator.needsSeek(match)) {
      status.textContent = t("Finding the question in {pane}…").replace("{pane}", target.paneName);
      const current = () => ticket === jumpGeneration && target.current();
      const outcome = await navigator.seek(findMatch, current, newer && !match);
      if (!current() || outcome === "superseded") {
        if (ticket === jumpGeneration) status.textContent = "";
        return { status: "superseded" };
      }
      match = outcome === "position_unavailable" ? null : findMatch();
    }
    if (!match) {
      target.restoreHistory?.();
      const visible = profileMatches && !item.truncated && navigator.find({ ...visibleScreen, firstMatch: true });
      const ambiguous = visible && (count > 1 || !navigator.find(visibleScreen));
      showError(ambiguous
        ? "This input appears more than once and its exact location could not be verified."
        : "Could not find this input in the retained terminal output.", target.paneName);
      return { status: ambiguous ? "ambiguous" : "position_unavailable", pane_name: target.paneName };
    }
    status.dataset.targetPane = "";
    status.textContent = t("Moved to {pane}").replace("{pane}", target.paneName || t("Terminal"));
    target.showDestination?.(status.textContent);
    const recheck = term.buffer.active.type === "alternate" || (locate().restored && count > 1)
      ? () => ticket === jumpGeneration && target.current() ? findMatch() : null
      : undefined;
    window.wincmuxRevealInput(term, match, () => ticket === jumpGeneration && target.current(), recheck);
    if (followPointer && document.hasFocus()) {
      const screen = term.element?.querySelector(".xterm-screen");
      if (!screen) return { status: "moved", pane_name: target.paneName };
      const rect = screen.getBoundingClientRect();
      const rowHeight = rect.height / term.rows;
      const rowTop = rect.top + (match.line - term.buffer.active.viewportY) * rowHeight;
      const left = Math.max(0, rect.left);
      const top = Math.max(0, rect.top, rowTop);
      const right = Math.min(innerWidth, rect.right);
      const bottom = Math.min(innerHeight, rect.bottom, rowTop + rowHeight);
      if (right > left && bottom > top) {
        await window.__TAURI__.core.invoke("desktop_action", {
          action: "focus-input-history-pointer", params: { x: (left + right) / 2, y: (top + bottom) / 2 }
        });
      }
    }
    return { status: "moved", pane_name: target.paneName };
  }

  function taskBadge(task) {
    const badge = node("span", "input-history-task");
    badge.dataset.taskState = task.state;
    badge.textContent = t(task.label);
    badge.title = t(task.state === "ended" ? "The response ended. This does not confirm the task succeeded." : task.label);
    return badge;
  }

  function taskDetail(task) {
    const box = node("div", "input-history-task-detail");
    const field = (label, ...values) => {
      const row = node("small");
      const caption = node("span");
      caption.textContent = t(label);
      row.append(caption, ...(values.length ? [" · ", ...values] : []));
      box.append(row);
    };
    const checked = node("time");
    checked.dateTime = new Date(task.updated_at).toISOString();
    checked.textContent = displayTime(task.updated_at);
    field("Response status", taskBadge(task));
    field("Last checked", checked);
    if (task.state === "ended") {
      const note = node("small");
      note.textContent = t("The response ended. This does not confirm the task succeeded.");
      box.append(note);
    }
    if (task.result_excerpt) {
      const excerpt = node("pre", "input-history-result");
      excerpt.setAttribute("data-i18n-ignore", "");
      excerpt.textContent = task.result_excerpt;
      field("Response excerpt");
      box.append(excerpt);
    }
    return box;
  }

  // The comparison lives in the local workspace viewer; remote windows have no record to open.
  function taskChangesAction(entryId, workspaceId, before) {
    const viewerApi = window.wincmuxWorkspaceViewer;
    if (remote || !viewerApi?.openTaskChanges) return "";
    const box = node("div", "input-history-changes");
    const note = node("small");
    note.textContent = t("Only requests made while change recording was on can be compared. Check the setting in the file viewer's Git tab.");
    box.append(button("View changes", () => {
      before?.();
      viewerApi.openTaskChanges(workspaceId, entryId);
    }, "task-changes-open"), note);
    return box;
  }

  function entry(row, item) {
    const article = node("article", "input-history-entry");
    const text = node("details", "input-history-content");
    const go = button("", () => jumpTo(row, item).catch(() => showError("Could not open the terminal.")), "input-history-jump");
    go.dataset.historyJump = "";
    go.dataset.inputId = item.id;
    if (item.id === selectedInput) go.setAttribute("aria-current", "true");
    const line = node("span", "input-history-excerpt");
    line.setAttribute("data-i18n-ignore", "");
    line.textContent = item.prompt;
    const at = node("time");
    at.dateTime = new Date(item.sent_at).toISOString();
    at.title = displayTime(item.sent_at);
    const fullTime = node("span", "input-history-time-full");
    fullTime.textContent = at.title;
    const shortTime = node("span", "input-history-time-short");
    shortTime.textContent = new Date(item.sent_at).toLocaleTimeString(window.wincmuxI18n.language, {
      hour: "numeric", minute: "2-digit"
    });
    at.append(fullTime, shortTime);
    const task = window.wincmuxInputHistoryTask(item.task);
    go.setAttribute("aria-label", t("Go to sent input") + " · " + item.prompt.slice(0, 120)
      + (task ? " · " + t(task.label) : ""));
    if (task) {
      const when = node("span", "input-history-when");
      when.append(at, taskBadge(task));
      go.append(line, when);
    } else {
      go.append(line, at);
    }
    // Deliver keyboard jumps after the key is released so Enter never reaches xterm.
    go.onkeydown = event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
    };
    go.onkeyup = event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      go.click();
    };
    const summary = node("summary");
    summary.innerHTML = paneIconMarkup("files");
    describe(summary, "Read input");
    const body = node("pre");
    body.textContent = item.prompt;
    text.append(summary, body);
    if (item.truncated) {
      const notice = node("small");
      notice.textContent = t("Only the beginning of this long input was saved.");
      text.append(notice);
    }
    if (item.queued_at != null) {
      const queued = node("small");
      queued.textContent = t("Queued at") + " · " + displayTime(item.queued_at);
      text.append(queued);
    }
    if (task) text.append(taskDetail(task), taskChangesAction(item.id, scope.workspace_id));
    article.append(go, text, historyHideButton("Hide this sent input", () => hide({ entry_id: item.id })));
    taskKeys.set(article, taskKey(task));
    return article;
  }

  // Updates only the task markup so focus, expanded text and scroll stay where the user left them.
  function applyTask(article, item) {
    const task = window.wincmuxInputHistoryTask(item.task);
    const key = taskKey(task);
    if (taskKeys.get(article) === key) return;
    taskKeys.set(article, key);
    const go = article.querySelector(".input-history-jump");
    const at = go.querySelector("time");
    let when = go.querySelector(".input-history-when");
    if (task && !when) {
      when = node("span", "input-history-when");
      at.after(when);
      when.append(at);
    } else if (!task && when) {
      when.after(at);
      when.remove();
    }
    if (task) {
      when.querySelector(".input-history-task")?.remove();
      when.append(taskBadge(task));
    }
    go.setAttribute("aria-label", t("Go to sent input") + " · " + item.prompt.slice(0, 120)
      + (task ? " · " + t(task.label) : ""));
    const text = article.querySelector(".input-history-content");
    text.querySelector(".input-history-task-detail")?.remove();
    const actions = text.querySelector(".input-history-changes");
    if (!task) actions?.remove();
    else if (actions) actions.before(taskDetail(task));
    else text.append(taskDetail(task), taskChangesAction(item.id, scope.workspace_id));
  }

  function card(row, open, container) {
    const details = node("details", "input-history-card");
    const summary = node("summary");
    const title = node("strong");
    title.setAttribute("data-i18n-ignore", "");
    title.textContent = row.title;
    const count = node("span", "input-history-count");
    count.textContent = String(row.count);
    count.title = t("Sent input count");
    const meta = node("small");
    const badge = node("span", "input-history-badge");
    summary.append(title, count, meta, badge);
    const entries = node("div", "input-history-entries");
    let loaded = false;
    const pager = createPager("Input pages", loadEntries);
    const retry = iconButton("refresh", "Retry", () => pager.reset());
    retry.hidden = true;
    const resultStatus = node("p", "input-history-status");
    resultStatus.setAttribute("role", "status");
    const hideConversation = historyHideButton("Hide this conversation’s sent inputs", event => {
      event.preventDefault();
      event.stopPropagation();
      return hide({
        session_id: row.session_id, conversation_id: row.conversation_id, snapshot: selectedSnapshot
      });
    });
    summary.append(hideConversation);
    details.append(summary, entries, resultStatus, retry, pager.nav);
    const selectedScope = scope;
    const selectedSnapshot = snapshot;
    const ticket = generation;
    const current = () => ticket === generation;
    let shown;
    let loading = 0;
    let staleTasks = false;
    let taskTicket = 0;
    async function loadEntries(before) {
      retry.hidden = true;
      resultStatus.textContent = t("Loading sent inputs…");
      loading += 1;
      taskTicket += 1;
      try {
        const result = await request("input_history.entries", {
          ...selectedScope, session_id: row.session_id, conversation_id: row.conversation_id,
          before, snapshot: selectedSnapshot, limit: 10
        });
        if (!current() || !details.isConnected) return;
        entries.replaceChildren(...result.items.map(item => entry(row, item)));
        shown = before;
        resultStatus.textContent = "";
        updateCards();
        loaded = true;
        return result;
      } catch {
        resultStatus.textContent = t("Could not load sent inputs.");
        retry.hidden = loaded;
      } finally {
        loading -= 1;
        // A page requested before the change may still carry the previous task state.
        if (!loading && staleTasks) {
          staleTasks = false;
          void refreshTasks();
        }
      }
    }
    async function refreshTasks() {
      if (!loaded || !details.open || !details.isConnected || !current()) return;
      if (loading) {
        staleTasks = true;
        return;
      }
      const taskRequest = ++taskTicket;
      try {
        const result = await request("input_history.entries", {
          ...selectedScope, session_id: row.session_id, conversation_id: row.conversation_id,
          before: shown, snapshot: selectedSnapshot, limit: 10
        });
        if (taskRequest !== taskTicket || !current() || !details.isConnected) return;
        for (const item of result.items) {
          const go = entries.querySelector(`[data-input-id="${Number(item.id)}"]`);
          if (go) applyTask(go.parentElement, item);
        }
      } catch { /* The rows keep their last known status while the connection is unavailable. */ }
    }
    const pendingTasks = () => [...entries.querySelectorAll(".input-history-jump .input-history-task")]
      .some(badge => pendingTaskStates.has(badge.dataset.taskState));
    details.ontoggle = () => { if (details.open && !loaded && current()) void pager.reset(); };
    cards.set(keyOf(row), { row, details, meta, badge, pager, refreshTasks, pendingTasks });
    container.append(details);
    details.open = open;
  }

  function archiveIds(row) {
    const ids = node("div", "input-history-archive-actions");
    for (const [label, copyLabel, id] of [
      ["Session ID", "Copy session ID", row.session_id],
      ["Conversation ID", "Copy conversation ID", row.conversation_id]
    ]) {
      if (!id) continue;
      const value = node("code");
      value.textContent = id;
      const copy = iconButton("copy", copyLabel, async () => {
        try {
          await navigator.clipboard.writeText(id);
          archiveStatus.textContent = t("Copied ID.");
        } catch {
          archiveStatus.textContent = t("Could not copy the ID.");
        }
      });
      const field = node("div");
      field.append(t(label), value, copy);
      ids.append(field);
    }
    return ids;
  }

  function archiveRows(items) {
    const table = node("table", "input-history-table");
    const head = table.createTHead().insertRow();
    for (const label of ["Time", "Question", "Actions"]) {
      const th = node("th");
      th.scope = "col";
      th.textContent = t(label);
      head.append(th);
    }
    const locale = window.wincmuxI18n.language;
    const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
    const timeFormat = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
    let day, body;
    const selected = archiveScope;
    const snapshot = archiveSnapshot;
    for (const row of items) {
      const label = dayFormat.format(row.sent_at);
      if (label !== day) {
        day = label;
        body = table.createTBody();
        const heading = node("th", "input-history-date");
        heading.scope = "rowgroup";
        heading.colSpan = 3;
        heading.textContent = day;
        body.insertRow().append(heading);
      }
      const tr = body.insertRow();
      const time = node("time");
      time.dateTime = new Date(row.sent_at).toISOString();
      time.textContent = timeFormat.format(row.sent_at);
      tr.insertCell().append(time);
      const question = tr.insertCell();
      const actions = tr.insertCell();
      const detail = body.insertRow();
      detail.hidden = true;
      detail.id = "input-history-question-" + row.id;
      const detailContent = detail.insertCell();
      detailContent.colSpan = 3;
      const prompt = node("pre");
      detailContent.append(prompt, archiveIds(row));
      let loaded = false;
      const toggle = button(row.preview, async () => {
        detail.hidden = !detail.hidden;
        toggle.setAttribute("aria-expanded", String(!detail.hidden));
        if (loaded || detail.hidden) return;
        prompt.textContent = t("Loading sent inputs…");
        try {
          const result = await request("input_history.entries", { ...selected, snapshot,
            session_id: row.session_id, conversation_id: row.conversation_id, entry_id: row.id, limit: 1 });
          if (!detail.isConnected) return;
          const item = result.items[0];
          prompt.textContent = item ? item.prompt : t("Could not load sent inputs.");
          const task = item && window.wincmuxInputHistoryTask(item.task);
          if (task) prompt.after(taskDetail(task), taskChangesAction(row.id, selected.workspace_id, () => archive.close()));
          loaded = Boolean(item);
        } catch {
          prompt.textContent = t("Could not load sent inputs.");
        }
      }, "input-history-archive-question");
      toggle.setAttribute("data-i18n-ignore", "");
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-controls", detail.id);
      const tool = node("small");
      tool.textContent = tool.title = archivePaneName(row);
      question.append(toggle, tool);
      actions.append(historyHideButton("Hide this sent input", () => hide({ entry_id: row.id })));
      if (openConversation && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.conversation_id)
        && window.wincmuxProviders.some(provider => provider.id === row.provider && provider.resume && provider.uiEnabled !== false)) {
        const resume = button("Resume conversation", async () => {
          resume.disabled = true;
          try {
            if (await openConversation(selected.workspace_id, row)) archive.close();
          } catch (error) {
            archiveStatus.textContent = error?.message || (typeof error === "string" && error)
              || t("Could not resume this saved conversation.");
          } finally {
            resume.disabled = false;
          }
        });
        actions.append(resume);
      }
    }
    return table;
  }

  function dates(first, last) {
    const start = first && new Date(first + "T00:00:00");
    const end = last && new Date(last + "T00:00:00");
    if (end) end.setDate(end.getDate() + 1);
    return { from_at: start ? start.getTime() : undefined, until_at: end ? end.getTime() : undefined };
  }

  function params() {
    const { workspace, session, conversation_id, provider } = context();
    return {
      workspace_id: workspace, session_id: all ? undefined : session, query: search.value.trim(),
      current_conversation_id: all ? undefined : conversation_id, current_provider: all ? undefined : provider,
      focused_session: all ? session : undefined,
      live_panes: all ? terminals().map(({ session_id, conversation_id, provider }) =>
        ({ session_id, conversation_id, provider })).sort((a, b) => a.session_id.localeCompare(b.session_id)) : undefined,
      order: order.value, ...dates(from.value, until.value)
    };
  }

  function showError(key, paneName) {
    status.textContent = "";
    const message = paneName ? paneName + " · " + t(key) : t(key);
    closeJumpError = window.wincmuxToast.show(message, "error", dialog?.open ? dialog : document.body);
  }

  async function resetGroups() {
    clearTimeout(debounce);
    const ticket = ++generation;
    const previousScope = scope;
    scope = params();
    if (scope.workspace_id !== previousScope?.workspace_id) {
      visibility.reset();
      selectedInput = undefined;
      status.textContent = "";
      status.removeAttribute("data-target-pane");
    }
    if (scope.workspace_id !== previousScope?.workspace_id || !all) {
      archive.close();
      archiveButton.hidden = true;
    }
    groups.replaceChildren();
    for (const [key, { details }] of cards) {
      if (!details.isConnected) cards.delete(key);
    }
    newest = snapshot = undefined;
    setNewInputs(false);
    const pending = conversationsPager.reset();
    if (all && scope.workspace_id) {
      void request("input_history.groups", {
        workspace_id: scope.workspace_id, live_panes: scope.live_panes, activity: "ended", count_only: true
      }).then(async result => {
        if (ticket !== generation) return;
        archiveButton.hidden = !result.total;
        archiveCount.textContent = String(result.total);
        await pending;
        if (ticket === generation && !result.total && !groups.childElementCount && !status.textContent) {
          status.textContent = t(scope.query || scope.from_at || scope.until_at ? "No matching inputs." : "No sent inputs yet.");
        }
      }).catch(() => {});
    }
    if (archive.open) {
      void loadArchiveSessions();
      void resetArchive();
    }
    await pending;
  }

  function openArchive() {
    archiveSearch.value = archiveFrom.value = archiveUntil.value = "";
    archiveOrder.value = "newest";
    archiveSession.replaceChildren(new Option(t("All terminal sessions"), ""));
    archiveFilters.open = false;
    archiveHeader.after(visibility.feedback);
    archive.showModal();
    void loadArchiveSessions();
    void resetArchive();
  }

  async function loadArchiveSessions() {
    const selected = scope;
    try {
      const { items } = await request("input_history.groups", {
        workspace_id: selected.workspace_id, live_panes: selected.live_panes, activity: "ended", sessions_only: true
      });
      if (!archive.open || selected !== scope) return;
      const previous = archiveSession.value;
      archiveSession.replaceChildren(new Option(t("All terminal sessions"), ""),
        ...items.map(row => new Option(archivePaneName(row), row.session_id)));
      if (items.some(row => row.session_id === previous)) archiveSession.value = previous;
      else if (previous) void resetArchive();
    } catch {
      if (archive.open && selected === scope) archiveStatus.textContent = t("Could not load terminal sessions.");
    }
  }

  function resetArchive() {
    clearTimeout(archiveDebounce);
    archiveGeneration += 1;
    archiveSnapshot = undefined;
    archiveScope = { workspace_id: scope.workspace_id, live_panes: scope.live_panes,
      session_id: archiveSession.value || undefined, query: archiveSearch.value.trim(),
      order: archiveOrder.value, search_ids: true, ...dates(archiveFrom.value, archiveUntil.value) };
    archiveList.replaceChildren();
    return archivePager.reset();
  }

  function setNewInputs(available) {
    newInputs = available;
    refresh.dataset.new = String(available);
    describe(refresh, available ? "Show new inputs" : "Refresh");
  }

  async function loadGroups(before, index, ended) {
    const selected = ended ? archiveScope : scope;
    const message = ended ? archiveStatus : status;
    if (!selected.workspace_id || (!ended && !all && !selected.session_id)) {
      message.textContent = t("Choose a terminal to view sent inputs.");
      return;
    }
    if (selected.from_at >= selected.until_at) {
      message.textContent = t("End date must be on or after the start date.");
      return;
    }
    const ticket = ended ? archiveGeneration : generation;
    const current = () => ticket === (ended ? archiveGeneration : generation);
    message.textContent = t("Loading sent inputs…");
    try {
      const result = await request("input_history.groups", {
        ...selected, before, snapshot: ended ? archiveSnapshot : snapshot,
        activity: ended ? "ended" : all ? "live" : undefined, entries_mode: ended,
        offset: ended ? index * archivePageSize : undefined
      });
      if (!current()) return;
      if (ended) {
        archiveSnapshot = result.snapshot;
        archiveList.replaceChildren(...(result.items.length ? [archiveRows(result.items)] : []));
        archiveList.scrollTop = 0;
        message.textContent = result.items.length ? t("{count} sent inputs").replace("{count}", String(result.total)) : t("No matching inputs.");
        return result;
      }
      snapshot = result.snapshot;
      const available = terminals();
      const currentSession = context().session;
      const open = result.items.find(row => live(row, available)?.session_id === currentSession)
        || (!all || scope.query ? result.items[0] : undefined);
      for (const [key, { details }] of cards) {
        if (details.parentElement === groups) cards.delete(key);
      }
      groups.replaceChildren();
      for (const row of result.items) card(row, row === open, groups);
      if (index === 0) newest = result.items[0]?.revision ?? newest ?? null;
      updateCards();
      message.textContent = result.items.length || all ? ""
        : t(scope.query || from.value || until.value ? "No matching inputs." : "No sent inputs yet.");
      return result;
    } catch {
      if (current()) message.textContent = t("Could not load sent inputs.");
    }
  }

  async function checkNew(event) {
    if (view.hidden || newest === undefined || !scope?.workspace_id || !view.getClientRects().length) return;
    // Change events refresh every open card; the remote poll only follows responses still in progress.
    const changed = event?.type === "wincmux:input-history-changed";
    for (const { details, refreshTasks, pendingTasks } of cards.values()) {
      if (details.open && details.parentElement === groups && (changed || pendingTasks())) void refreshTasks();
    }
    const currentScope = scope;
    try {
      const { items } = await request("input_history.groups", { ...currentScope, activity: all ? "live" : undefined });
      if (!view.hidden && scope === currentScope && (items[0]?.revision ?? null) !== newest) {
        if (cards.size === 0 && !view.contains(document.activeElement)) void resetGroups();
        else setNewInputs(true);
      }
    } catch { /* Existing results stay visible while the connection is unavailable. */ }
  }

  function changeScope(workspaceWide) {
    if (all === workspaceWide) return;
    all = workspaceWide;
    labels();
    void resetGroups();
  }

  function refreshContext() {
    if (view.hidden) return;
    const nextScope = params();
    if (scope?.workspace_id !== nextScope.workspace_id || scope?.session_id !== nextScope.session_id
      || scope?.current_conversation_id !== nextScope.current_conversation_id
      || scope?.current_provider !== nextScope.current_provider || scope?.focused_session !== nextScope.focused_session
      || JSON.stringify(scope?.live_panes) !== JSON.stringify(nextScope.live_panes)) {
      void resetGroups();
    } else {
      updateCards();
    }
  }

  search.oninput = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => { if (!view.hidden) void resetGroups(); }, 180);
  };
  filterFields.onchange = () => void resetGroups();
  archiveSearch.oninput = () => {
    clearTimeout(archiveDebounce);
    archiveDebounce = setTimeout(() => { if (archive.open) void resetArchive(); }, 180);
  };
  archiveFields.onchange = () => void resetArchive();
  archiveSession.onchange = () => void resetArchive();
  archive.addEventListener("close", () => {
    toolbar.after(visibility.feedback);
    archiveGeneration += 1;
    clearTimeout(archiveDebounce);
    archiveList.replaceChildren();
  });
  window.addEventListener("wincmux:input-history-context", refreshContext);
  window.addEventListener("wincmux:input-history-changed", checkNew);
  window.addEventListener("wincmux:languagechange", labels);
  labels();
  return {
    showWorkspace() { changeScope(true); },
    openEntry(row, item, workspace) {
      return jumpTo(row, item, workspace);
    },
    show(selected) {
      if (selected === !view.hidden) return;
      view.hidden = !selected;
      labels();
      clearInterval(watch);
      if (selected) {
        void resetGroups();
        if (remote) watch = setInterval(checkNew, 2500);
      } else {
        generation += 1;
        closeJumpError?.();
        archive.close();
      }
    },
    refresh: refreshContext
  };
};
