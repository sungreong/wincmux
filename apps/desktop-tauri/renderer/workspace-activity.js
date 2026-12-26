"use strict";

(() => {
  const sections = [
    ["Needs attention", ["blocked", "error"]],
    ["Working", ["working"]],
    ["Completed", ["done"]],
    ["Idle", ["idle"]],
    ["Status unavailable", ["unknown"]]
  ];
  const labels = { blocked: "Input needed", error: "Failed", working: "Working",
    done: "Completed", idle: "Idle", unknown: "Status unavailable" };
  const statusIcons = { blocked: "!", error: "×", working: "◷", done: "✓" };
  function setupProvider(agent, name) {
    const provider = name?.toLowerCase();
    return (window.wincmuxProviders || []).some(p => p.id === provider && p.uiEnabled !== false) && !agent?.hook?.received ? provider : null;
  }
  const translate = text => window.wincmuxI18n.t(text);
  function stateLabel(item) {
    return translate(item.state === "blocked" && item.source === "pattern" ? "Possible input request" : labels[item.state]);
  }

  function providerName(provider) {
    return (window.wincmuxProviders || []).find(p => p.id === provider)?.label;
  }

  function toolChoices() {
    const providers = (window.wincmuxProviders || []).filter(p => p.uiEnabled !== false);
    return [["all", "All tools"], ...providers.map(p => [p.id, p.label]), ["other", "Other terminals"]];
  }

  // Local desktop open is only wired for Claude Desktop and Codex. Do not invent captions for other CLIs.
  function conversationOpenLabel(row) {
    const provider = row.conversationProvider || row.provider;
    if (!row.conversationId || !providerName(provider)) return null;
    if (row.remoteConversation) return "Open conversation in remote CLI";
    if (provider === "codex") return "Open in Codex";
    if (provider === "claude") return "Open in Claude Desktop";
    return null;
  }

  function description(agent, provider) {
    if (agent?.source === "osc7501") return agent.status_message;
    if (agent?.work_excerpt) return agent.work_excerpt;
    if (setupProvider(agent, provider)) {
      if (provider.toLowerCase() === "codex") return translate("Register hooks, then open /hooks in Codex to review them.");
      return translate("Waiting for hooks. Check registration and the agent’s hook approval.");
    }
    return agent?.status_message;
  }

  function statusCounts(rows) {
    const counts = new Map();
    for (const row of rows) {
      if (!row || row.source === "none") continue;
      counts.set(row.state, (counts.get(row.state) || 0) + 1);
    }
    return ["blocked", "error", "working", "done"].filter(key => counts.has(key))
      .map(key => [key, translate(labels[key]) + " " + counts.get(key), counts.get(key)]);
  }

  function summary(rows) {
    return statusCounts(rows).map(([, label]) => label).join(" · ");
  }

  function renderSummary(node, rows, { compact = false } = {}) {
    const counts = statusCounts(rows);
    const title = counts.map(([, label]) => label).join(" · ");
    if (node.title === title) return;
    node.title = title;
    const visible = compact && counts.length > 2
      ? [counts[0], counts.find(([state]) => state === "done") ?? counts[1]]
      : counts;
    if (compact) node.setAttribute("aria-label", title);
    node.replaceChildren(...visible.map(([state, label, count], index) => {
      const badge = document.createElement("span");
      badge.className = "activity-badge";
      badge.dataset.state = state;
      if (compact) {
        const icon = document.createElement("span");
        icon.textContent = statusIcons[state];
        badge.append(icon, count > 99 ? "99+" : String(count));
        if (index === visible.length - 1 && counts.length > visible.length) badge.append("…");
      } else badge.textContent = label;
      return badge;
    }));
  }

  const filterOptions = {
    status: ["Task status", [["all","All statuses"], ["unread","Unread results"], ["read","Read results"], ["attention","Needs attention"], ["working","Working"], ["completed","Completed"], ["idle","Idle"]]],
    tool: ["Agent", toolChoices()],
    order: ["Sort order", [["priority","Status priority"], ["completed","Latest completion"], ["recent","Latest activity"], ["oldest","Oldest activity"], ["name","Name"]]],
    grouping: ["Group by", [["workspace","Workspace"], ["none","Combined list"]]]
  };

  function activityTool(row) {
    const provider = row.provider || row.conversationProvider || row.setupProvider;
    return providerName(provider) ? provider : "other";
  }

  function matchesActivity(row, filters) {
      if (filters.tool !== "all" && filters.tool !== activityTool(row)) return false;
      switch (filters.status) {
        case "unread": return row.completedAt && !row.resultRead;
        case "read": return row.completedAt && row.resultRead;
        case "attention": return ["blocked","error"].includes(row.state);
        case "completed": return Boolean(row.completedAt);
        case "all": return true;
        default: return row.state === filters.status;
      }
  }
  function activityGroups(rows, filters, all) {
    const matches = rows.filter(row => matchesActivity(row, filters));
    const rank = row => sections.findIndex(([, states]) => states.includes(row.state));
    matches.sort((a, b) => {
      if (filters.order === "priority") return rank(a) - rank(b) || (b.completedAt || b.changedAt || 0) - (a.completedAt || a.changedAt || 0);
      if (filters.order === "completed") return (b.completedAt || 0) - (a.completedAt || 0) || (b.changedAt || 0) - (a.changedAt || 0);
      if (filters.order === "name") return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
      return ((b.changedAt || 0) - (a.changedAt || 0)) * (filters.order === "oldest" ? -1 : 1);
    });
    const groups = new Map();
    for (const row of matches) {
      const key = all && filters.grouping === "workspace" ? JSON.stringify([row.owner, row.workspaceId]) : "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return groups;
  }

  function mount({ notices, read, list, currentTarget, open, report, hookStatus, historyLoad, historyWorkspace, historyDismiss, teamInventory, refreshTeamInventory, teamScope, inputHistory, sendTeamMessage }) {
    const picker = document.getElementById("activityPicker");
    const panel = document.getElementById("activityList");
    const history = historyLoad && window.wincmuxTaskHistory({
      picker, panel, load: historyLoad, workspace: historyWorkspace, selectHistory: () => select("history"),
      request: inputHistory.request, dismiss: historyDismiss
    });
    const inputs = inputHistory && window.wincmuxInputHistory({
      ...inputHistory, picker, panel, select: () => select("inputs")
    });
    let active = false;
    let previous = "";
    let current = new Map();
    const scope = document.createElement("button");
    scope.type = "button";
    const previousPane = document.createElement("button");
    previousPane.type = "button";
    let all = false;
    const controls = document.createElement("div");
    controls.className = "activity-picker";
    const preferences = "wincmux.activity.filters.v1";
    let saved;
    try { saved = JSON.parse(localStorage.getItem(preferences)); } catch { saved = null; }
    const filters = {};
    const filterBox = document.createElement("details");
    filterBox.className = "activity-filters";
    const toggle = document.createElement("summary");
    filterBox.append(toggle);
    const selects = [];
    for (const [key, [caption, choices]] of Object.entries(filterOptions)) {
      const label = document.createElement("label");
      const text = document.createElement("span");
      const select = document.createElement("select");
      select.dataset.filter = key;
      for (const [value] of choices) select.add(new Option("", value));
      filters[key] = choices.some(([value]) => value === saved?.[key]) ? saved[key] : choices[0][0];
      select.value = filters[key];
      select.onchange = () => {
        filters[key] = select.value;
        localStorage.setItem(preferences, JSON.stringify(filters));
        render();
      };
      selects.push({ key, caption, choices, text, select, label });
      label.append(text, select);
      filterBox.append(label);
    }
    controls.append(scope, filterBox, previousPane);
    panel.before(controls);
    const registration = new Map();
    const messages = new Map();
    const rowKey = row => JSON.stringify([row.owner, row.workspaceId, row.id]);
    function registered(row) {
      if (!hookStatus || !row.setupProvider) return;
      const key = JSON.stringify([row.workspaceId, row.setupProvider]);
      const cached = registration.get(key);
      if (!cached || Date.now() >= cached.next) {
        const entry = { value: cached?.value, next: Infinity };
        registration.set(key, entry);
        Promise.resolve().then(() => hookStatus(row)).then(value => { entry.value = value; })
          .catch(() => { entry.value = null; }).finally(() => {
            entry.next = Date.now() + 30000;
            refresh();
          });
      }
      return cached?.value;
    }
    const seen = new Map();
    function annotate(row) {
      const completedAt = row.completedAt || (row.state === "done" ? row.changedAt : null);
      return { ...row, hookRegistered: registered(row), completedAt, resultRead: !!completedAt && (row.state === "idle" || seen.get(row.id) === completedAt) };
    }
    let team;
    const directory = window.wincmuxActivityWindows({
      list: () => list().map(annotate), current: currentTarget,
      async jump(row, activate) {
        if (row.teamView) {
          await activate();
          team.show(true);
          return;
        }
        await open(row, async () => {
          await activate();
          if (row.fromTeam && !row.workspaceOnly) team.hide();
        });
        if (row.setup) {
          registration.set(JSON.stringify([row.workspaceId, row.setupProvider]), {value:true, next:Date.now()+30000});
          refresh();
        }
        if (!row.setup && row.completedAt) {
          seen.set(row.id, row.completedAt);
          directory.publish();
        }
      }, report, changed: render
    });
    window.wincmuxActivity.noticeRows = () => directory.rows();
    directory.request();
    if (teamInventory) team = window.wincmuxTeamView({ directory, inventory: teamInventory, refreshInventory: refreshTeamInventory, scope: teamScope, annotate, report, historyLoad, sendTeamMessage });
    scope.onclick = () => {
      all = !all;
      if (all) directory.request();
      render();
    };
    previousPane.onclick = () => directory.returnToPrevious();
    function refresh() {
      history?.refresh();
      inputs?.refresh();
      directory.publish();
      render();
    }
    function render() {
      window.dispatchEvent(new Event("wincmux:notice-targets"));
      team?.update();
      controls.hidden = !active;

      scope.textContent = translate("All workspaces");
      scope.setAttribute("aria-pressed", String(all));
      previousPane.hidden = !directory.hasBack();
      previousPane.textContent = translate("Previous terminal");
      if (!active) return;
      const modified = selects.filter(({key,choices}) => filters[key] !== choices[0][0]).length;
      toggle.textContent = translate("Filters and sort") + (modified ? " · " + modified : "");
      for (const {key,caption,choices,text,select,label} of selects) {
        text.textContent = translate(caption);
        label.hidden = key === "grouping" && !all;
        choices.forEach(([, title], i) => { select.options[i].text = translate(title); });
      }
      const local = read();
      const title = all ? translate("All workspaces") : local.title;
      const rows = all ? directory.rows() : local.rows.map(row => ({ ...annotate(row), owner: directory.owner }));

      const snapshot = JSON.stringify([all, title, rows, [...messages], filters, window.wincmuxI18n.language]);
      if (snapshot === previous) return;
      previous = snapshot;
      const focusData = document.activeElement?.dataset;
      const focusKey = focusData?.appId ? "appId" : focusData?.setupId ? "setupId" : "activityId";
      const focused = focusData?.[focusKey];
      const expanded = new Set([...panel.querySelectorAll("details[open]")].map(node => node.dataset.section));
      current = new Map(rows.map(row => [rowKey(row), row]));
      const heading = document.createElement("strong");
      heading.textContent = title;
      panel.replaceChildren(heading);
      const groups = activityGroups(rows, filters, all);
      for (const [key, members] of groups) {
        const container = key ? document.createElement("section") : panel;
        if (key) {
          container.className = "activity-workspace";
          const title = document.createElement("h3");
          title.textContent = members[0].workspaceName || members[0].workspaceId;
          container.append(title);
          panel.append(container);
        }
        const buckets = filters.order === "priority" ? sections : [[null, null]];
        for (const [caption, states] of buckets) {
          const items = states ? members.filter(row => states.includes(row.state)) : members;
          if (!items.length) continue;
          const collapsible = states && (states.includes("idle") || states.includes("unknown"));
          const group = document.createElement(collapsible ? "details" : "section");
          group.dataset.section = JSON.stringify([key, caption]);
          if (collapsible) group.open = expanded.has(group.dataset.section) || items.some(item => item.finishedReport);
          const label = document.createElement(collapsible ? "summary" : "h3");
          label.textContent = caption ? translate(caption) + " " + items.length : "";
          if (caption) group.append(label);
          for (const item of items) {
            const button = document.createElement("button");
            button.type = "button";
            button.dataset.activityId = rowKey(item);
            button.dataset.state = item.state;
            const name = document.createElement("strong");
            name.title = name.textContent = item.name;
            const state = document.createElement("span");
            state.className = "activity-badge";
            state.dataset.state = item.state;
            state.textContent = stateLabel(item);
            const header = document.createElement("span");
            header.className = "activity-row-header";
            header.append(name, state);
            button.append(header);
            if (item.message) {
              const message = document.createElement("span");
              message.className = "activity-message";
              message.textContent = item.message;
              button.append(message);
            }
            const meta = document.createElement("span");
            meta.className = "activity-row-meta";
            meta.textContent = [all && !key && item.workspaceName, item.group, item.completedAt && translate(item.resultRead ? "Read" : "Unread")].filter(Boolean).join(" · ");
            const timestamp = item.completedAt || item.changedAt;
            if (timestamp) {
              const time = document.createElement("time");
              time.dateTime = new Date(timestamp).toISOString();
              time.textContent = new Date(timestamp).toLocaleTimeString(window.wincmuxI18n.language, { hour: "2-digit", minute: "2-digit" });
              time.title = new Date(timestamp).toLocaleString(window.wincmuxI18n.language);
              meta.append(time);
            }
            button.append(meta);
            button.title = [item.name, stateLabel(item), item.workspaceName, item.group, item.message].filter(Boolean).join(" · ");
            button.setAttribute("aria-label", button.title);
            const card = document.createElement("article");
            card.className = "activity-agent-card";
            card.append(button);
            group.append(card);
            const openCaption = conversationOpenLabel(item);
            if (openCaption) {
              const app = document.createElement("button");
              app.type = "button";
              app.dataset.appId = rowKey(item);
              app.textContent = translate(openCaption);
              app.title = [app.textContent, item.workspaceName, item.conversationId].filter(Boolean).join(" · ");
              app.setAttribute("aria-label", app.title);
              card.append(app);
            }
            if (!item.conversationId && providerName(item.conversationProvider || item.setupProvider)) {
              const hint = document.createElement("small");
              hint.textContent = item.hookRegistered
                ? translate("Hooks registered. No conversation ID received from this session.")
                : translate("No conversation ID yet. Open the terminal to continue.");
              card.append(hint);
            }
            if (item.setupProvider && item.hookRegistered !== true && item.hookRegistered !== undefined) {
              const setup = document.createElement("button");
              setup.type = "button";
              setup.dataset.setupId = rowKey(item);
              setup.textContent = item.name + " · " + translate("Register hooks");
              setup.setAttribute("aria-label", item.name + " · " + setup.textContent);
              card.append(setup);
            }
            const message = messages.get(rowKey(item));
            if (message) {
              const feedback = document.createElement("div");
              feedback.className = "activity-recovery";
              feedback.setAttribute("role","status");
              feedback.textContent = item.name + " · " + message;
              const terminal = document.createElement("button");
              terminal.textContent = translate("Go to terminal");
              terminal.onclick = () => directory.go(item).catch(report);
              feedback.append(terminal);
              card.append(feedback);
            }

          }
          container.append(group);
        }
      }
      if (!groups.size) panel.append(document.createTextNode(translate("No activity to show.")));
      if (focused) {
        const next = [...panel.querySelectorAll("button")].find(node => node.dataset[focusKey] === focused);
        (next || picker.firstElementChild).focus({ preventScroll: true });
      }
    }
    function select(value) {
      active = value === true;
      history?.show(value === "history");
      inputs?.show(value === "inputs");
      panel.hidden = !active;
      for (const node of notices) node.hidden = value !== false;
      picker.firstElementChild.setAttribute("aria-pressed", String(active));
      picker.lastElementChild.setAttribute("aria-pressed", String(value === false));
      picker.firstElementChild.title = translate("Activity");
      picker.lastElementChild.title = translate("Notifications");
      render();
    }
    picker.firstElementChild.onclick = () => select(true);
    picker.lastElementChild.onclick = () => select(false);
    window.addEventListener("wincmux:languagechange", refresh);
    async function runAction(row, setup) {
      const key = rowKey(row);
      messages.set(key, translate(setup ? "Checking hook registration…" : "Opening conversation…"));
      render();
      try {
        await directory.go({ ...row, ...(setup ? { setup: true } : { openApp: true }) });
        messages.set(key, translate(setup ? "Hooks registered. Waiting for this session." : "Conversation open request sent."));
      } catch (error) {
        messages.set(key, String(error?.message || error));
      }
      render();
    }
    panel.onclick = event => {
      const action = event.target.closest("button")?.dataset;
      if (action?.appId) {
        const target = current.get(action.appId);
        if (target) void runAction(target, false);
        return;
      }
      if (action?.setupId) {
        const target = current.get(action.setupId);
        if (target) void runAction(target, true);
        return;
      }
      const row = current.get(action?.activityId);
      if (row) directory.go(row).catch(report);
    };
    select(false);
    refresh.openWorkspaceInputs = () => {
      inputs.showWorkspace();
      select("inputs");
    };
    refresh.openInput = (row, item, workspace) => {
      select("inputs");
      return inputs.openEntry(row, item, workspace);
    };
    return refresh;
  }
  function taskNotice(row) {
    if (!row.task_report || !["task_done", "agent_error"].includes(row.kind)) return null;
    const title = row.title.replace(/ · (Completed|Failed) · /, (_, status) =>
      ` · ${translate(status)} · `);
    const lines = (row.body || "").split("\n");
    const question = lines.find(line => line.startsWith("Question · "))?.slice("Question · ".length);
    const rest = lines.filter(line => !line.startsWith("Question · ")).map(line =>
      line.replace(/^Response · /, translate("Response") + " · "));
    return { title, question: question ? translate("Question") + " · " + question : "", body: rest.join("\n") };
  }

  window.wincmuxActivity = { mount, summary, renderSummary, description, providerName, setupProvider, stateLabel, activityTool, matchesActivity, toolChoices, conversationOpenLabel, taskNotice };
})();
