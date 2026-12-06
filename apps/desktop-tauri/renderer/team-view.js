"use strict";

window.wincmuxTeamView = function ({ directory, inventory, scope, annotate, report }) {
  const root = document.getElementById("teamView");
  const toggle = document.getElementById("teamMode");
  const terminalTab = document.createElement("button");
  terminalTab.type = "button";
  terminalTab.id = "terminalMode";
  terminalTab.setAttribute("aria-pressed", "true");
  toggle.before(terminalTab);
  const rail = document.createElement("nav");
  rail.id = "teamRail";
  (document.querySelector(".panel-left") || document.getElementById("workspaceSidebar")).append(rail);
  const t = text => window.wincmuxI18n.t(text);
  const owner = directory.owner;
  const channel = new BroadcastChannel("wincmux-team-view-v1");
  const peers = new Map();
  const subscribers = new Set();
  const opened = new Set();
  const expanded = new Set();
  let selected = "", selectedGroup = "", selectedPane = "", queryStatus = "all", queryTool = "all", order = "completed";
  let layout = localStorage.getItem("wincmux.team.layout") === "cards" ? "cards" : "feed";
  let previousGroup = "", previousSpace = "";
  let marker = "", timer, publishing = false, repeat = false, forceNext = false, snapshot, active = false;
  let message = "";
  const key = (...parts) => JSON.stringify(parts);
  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function button(text, action, id) {
    const node = element("button", text);
    node.type = "button";
    node.dataset.teamKey = id;
    node.onclick = action;
    return node;
  }
  function choice(label, options, value, apply) {
    const node = element("select");
    node.setAttribute("aria-label", t(label));
    node.dataset.teamKey = label;
    for (const [id, title] of options) node.add(new Option(t(title), id));
    node.value = value;
    node.onchange = () => { apply(node.value); render(); };
    return node;
  }
  function error(cause) {
    message = String(cause?.message ?? cause);
    render();
    if (!active) report(cause);
  }
  async function publish(force = false) {
    if (publishing) { repeat = true; forceNext ||= force; return; }
    publishing = true;
    try {
      const spaces = await inventory();
      for (const space of spaces) for (const group of space.groups) {
        group.members = group.members.map(row => annotate(row));
      }
      const serialized = JSON.stringify(spaces);
      if (force || forceNext || serialized !== snapshot) {
        forceNext = false;
        snapshot = serialized;
        peers.set(owner, spaces);
        if (subscribers.size) channel.postMessage({ type: "spaces", owner, spaces });
        render();
      }
    } catch (cause) { error(cause); }
    finally {
      publishing = false;
      if (repeat) { repeat = false; update(); }
    }
  }
  function update() {
    if ((!active && !subscribers.size) || timer != null) return;
    // A background owner still needs to publish when its WebView stops painting.
    timer = setTimeout(() => { timer = null; void publish(); }, 16);
  }
  channel.onmessage = ({ data }) => {
    if (data.type === "subscribe") { subscribers.add(data.owner); void publish(true); }
    if (data.type === "unsubscribe") subscribers.delete(data.owner);
    if (data.type === "spaces") { peers.set(data.owner, data.spaces); render(); }
    if (data.type === "gone") {
      if (peers.get(data.owner)?.some(ws => selected === key(data.owner,ws.id))) {
        selected = ""; selectedGroup = "";
        message = t("Workspace window was closed.");
      }
      peers.delete(data.owner); subscribers.delete(data.owner); render();
    }
    if (data.type === "hello" && active) channel.postMessage({ type: "subscribe", owner });
  };
  channel.postMessage({ type: "hello", owner });
  window.addEventListener("pagehide", () => {
    clearTimeout(timer);
    channel.postMessage({ type: "gone", owner });
    channel.close();
  }, { once: true });

  function hide() {
    active = false;
    root.hidden = true;
    document.body.classList.remove("team-mode");
    toggle.setAttribute("aria-pressed", "false");
    terminalTab.setAttribute("aria-pressed", "true");
    channel.postMessage({ type: "unsubscribe", owner });
  }
  function show(restore = false) {
    if (!restore) {
      message = "";
      selected = "";
      selectedGroup = "";
    }
    active = true;
    root.hidden = false;
    document.body.classList.add("team-mode");
    toggle.setAttribute("aria-pressed", "true");
    terminalTab.setAttribute("aria-pressed", "false");
    channel.postMessage({ type: "subscribe", owner });
    void publish(true);
    render();
    if (!restore) rail.querySelector("[aria-current=true]")?.focus();
  }
  toggle.onclick = async () => {
    if (!active && directory.hasTeamOrigin()) {
      if (!await directory.returnToPrevious()) show();
    }
    else if (!active) show();
  };
  terminalTab.onclick = () => { if (active) void terminal(); };
  function workspaces() {
    return [...peers].flatMap(([windowId, spaces]) =>
      spaces.map(space => ({ ...space, windowId, key: key(windowId, space.id) })));
  }
  async function jump(space, row) {
    if (toggle.disabled) return;
    toggle.disabled = terminalTab.disabled = true;
    message = "";
    selectedPane = key(space.key, row.paneId);
    previousGroup = key(space.key, row.groupId);
    previousSpace = space.key;
    try {
      await directory.go({ ...row, owner: space.windowId, workspaceId: space.id, fromTeam: true }, { teamView: true });
      hide();
    } catch (cause) { show(true); error(cause); }
    finally { toggle.disabled = terminalTab.disabled = false; }
  }
  async function terminal() {
    const spaces = workspaces();
    let space = spaces.find(item => item.key === selected);
    if (!selected) {
      const candidates = spaces.flatMap(ws => ws.groups.flatMap(group => group.members.map(row => ({ ws, row }))));
      candidates.sort((a,b) => (b.row.usedAt || 0) - (a.row.usedAt || 0));
      if (candidates[0]?.row.usedAt) return jump(candidates[0].ws, candidates[0].row);
      space = spaces.find(item => item.windowId === owner && item.id === scope());
    }
    if (space) {
      const rows = space.groups.flatMap(group => group.members);
      const target = rows.find(row => row.focused) ?? rows[0];
      if (target) return jump(space, target);
      try {
        await directory.go({ owner:space.windowId, workspaceId:space.id, fromTeam:true, workspaceOnly:true }, { teamView:true });
      } catch (cause) { show(true); error(cause); return; }
    }
    hide();
  }
  function render() {
    if (!active) return;
    if (root.contains(document.activeElement) && document.activeElement.matches("input")) return;
    const focus = (root.contains(document.activeElement) || rail.contains(document.activeElement)) ? document.activeElement.dataset.teamKey : null;
    const scroll = root.scrollTop;
    const spaces = workspaces();
    const bar = element("header", null, "team-controls");
    const navigation = document.createDocumentFragment();
    function counters(rows,card) {
      const badges = element("span",null,card ? "team-metrics" : "team-counts");
      const counts = [
        ["open","Open terminals",rows.filter(row=>row.running).length],
        ["working","Working",rows.filter(row=>row.state==="working" && !row.ended).length],
        ["completed","Completed",rows.filter(row=>row.completedAt).length],
        ["unread","Unread results",rows.filter(row=>row.completedAt && !row.resultRead).length]
      ];
      for (const [state,label,count] of counts) {
        if (!card && (!count || state==="open")) continue;
        const badge = element("small",null,"team-count");
        badge.dataset.state = state;
        badge.append(element("span",t(label)),element("b",String(count)));
        badges.append(badge);
      }
      return badges;
    }
    function scopeButton(text, workspace, group = "", rows = []) {
      const node = button(text, () => { selected = workspace; selectedGroup = group; render(); }, key("scope",workspace,group));
      if (selected === workspace && selectedGroup === group) node.setAttribute("aria-current","true");
      if (group) node.className = "team-subgroup";
      node.append(counters(rows,false));
      navigation.append(node);
    }
    const members = ws => ws.groups.flatMap(group => group.members);
    scopeButton(t("All workspaces"), "", "", spaces.flatMap(members));
    for (const ws of spaces) {
      scopeButton(ws.name, ws.key, "", members(ws));
      if (selected === ws.key) for (const group of ws.groups) scopeButton(group.name, ws.key, group.id, group.members);
    }
    rail.replaceChildren(navigation);
    for (const [id,label] of [["feed","All tasks"],["cards","Workspace cards"]]) {
      const switcher = button(t(label), () => { layout = id; localStorage.setItem("wincmux.team.layout",id); render(); },id);
      switcher.setAttribute("aria-pressed",String(layout === id));
      bar.append(switcher);
    }
    bar.append(choice("Task status", [["all","All statuses"],["unread","Unread results"],["working","Working"],["idle","Idle"],["completed","Completed"],["attention","Needs attention"]], queryStatus, value => { queryStatus = value; }),
      choice("Agent", [["all","All tools"],["codex","Codex"],["claude","Claude Code"],["other","Other terminals"]], queryTool, value => { queryTool = value; }),
      choice("Sort order", [["pane","Pane order"],["completed","Latest completion"]], order, value => { order = value; }));
    const content = document.createDocumentFragment();
    content.append(bar);
    const columns = element("div", null, "team-columns");
    columns.append(element("span",t("Team member")), element("span",t("Task status")), element("span",t("Task or last reply")));
    if (layout === "feed") content.append(columns);
    if (message) {
      const status = element("p", message);
      status.setAttribute("role", "status");
      content.append(status);
    }
    function member(ws,group,row) {
      const id = key(ws.key, row.paneId);
      const aliasKey = "wincmux.team.alias." + key(ws.environment, ws.id, row.paneId);
      const nickname = localStorage.getItem(aliasKey);
      const name = nickname || row.name || t("Terminal");
      const line = element("article", null, "team-row");
      if (id === selectedPane) line.classList.add("team-current");
      const alias = button(name, () => {
        const input = element("input");
        input.value = name;
        input.setAttribute("aria-label", t("Member alias"));
        alias.replaceWith(input);
        input.focus(); input.select();
        input.onkeydown = event => {
          if (event.key === "Enter") {
            if (input.value.trim()) localStorage.setItem(aliasKey, input.value.trim());
            else localStorage.removeItem(aliasKey);
            input.blur(); render();
          } else if (event.key === "Escape") { input.blur(); render(); }
        };
      }, id + "alias");
      alias.title = t("Member alias");
      const identity = element("div", null, "team-identity");
      if (nickname) {
        const initial = element("span", Array.from(nickname)[0], "team-initial");
        initial.setAttribute("aria-hidden","true");
        identity.append(initial);
      }
      const tool = window.wincmuxActivity.providerName(row.provider) || row.provider;
      identity.append(alias);
      if (tool) identity.append(element("small", tool));
      const label = row.ended ? t("Session ended") : window.wincmuxActivity.stateLabel({ ...row, state: row.state || "unknown" });
      const status = element("span", label, "team-status");
      status.dataset.state = row.ended ? "ended" : row.state || "unknown";
      const excerpt = row.hookRegistered && row.setupProvider ? t("Hooks registered. Waiting for this session.") : row.message;
      const detail = button(excerpt || "—", () => {
        if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
        render();
      }, id + "detail");
      detail.className = expanded.has(id) ? "team-detail expanded" : "team-detail";
      detail.setAttribute("aria-expanded", String(expanded.has(id)));
      const go = button(t("Go to terminal"), () => jump(ws, row), id);
      go.disabled = row.canOpen === false;
      if (layout === "feed") {
        const meta = element("small",ws.name + " · " + group.name,"team-tag");
        meta.title = t(ws.environment);
        identity.append(meta);
      }
      const stamp = row.completedAt || row.changedAt;
      if (stamp) {
        const time = element("small",new Date(stamp).toLocaleString(window.wincmuxI18n.language));
        status.append(time);
      }
      line.append(identity, status, detail, go);
      return line;
    }
    const visible = spaces.filter(ws => !selected || ws.key === selected);
    if (layout === "feed") {
      const entries = visible.flatMap(ws => ws.groups.filter(g=>!selectedGroup || g.id===selectedGroup)
        .flatMap(group=>group.members.filter(row=> (row.message || row.completedAt || (row.state && row.state !== "unknown"))
          && window.wincmuxActivity.matchesActivity(row,{status:queryStatus,tool:queryTool})).map(row=>({ws,group,row}))));
      if (order === "completed") entries.sort((a,b)=> (b.row.completedAt || 0)-(a.row.completedAt || 0)
        || (b.row.changedAt || 0)-(a.row.changedAt || 0));
      for (const {ws,group,row} of entries) content.append(member(ws,group,row));
      if (!entries.length) content.append(element("p",t("No matching tasks")));
    } else {
      const grid = element("div",null,"team-card-grid");
      content.append(grid);
      if (order === "completed") {
        const latest = ws => members(ws).reduce((time,row)=>Math.max(time,row.completedAt || 0),0);
        visible.sort((a,b)=>latest(b)-latest(a));
      }
      for (const ws of visible) {
        const title = element("h2", ws.name);
        title.append(element("small", t(ws.environment)));
        const card = element("section",null,"team-workspace-card");
        grid.append(card);
        const groups = ws.groups.filter(item => !selectedGroup || item.id === selectedGroup);
        card.append(title,counters(groups.flatMap(group=>group.members),true));
        for (const group of groups) {
          const groupKey = key(ws.key, group.id);
          const rows = group.members.filter(row => window.wincmuxActivity.matchesActivity(row, { status:queryStatus, tool:queryTool }));
          if (order === "completed") rows.sort((a,b) => (b.completedAt || 0) - (a.completedAt || 0));
          const heading = button((opened.has(groupKey) ? "▾ " : "▸ ") + group.name + " · " + rows.length, () => {
            if (opened.has(groupKey)) opened.delete(groupKey); else opened.add(groupKey);
            render();
          }, groupKey);
          heading.setAttribute("aria-expanded", String(opened.has(groupKey)));
          heading.className = "team-group";
          card.append(heading);
          if (!opened.has(groupKey)) continue;
          if (!rows.length) card.append(element("p", t("No matching team members")));
          for (const row of rows) card.append(member(ws,group,row));
        }
      }
    }
    root.replaceChildren(content);
    root.scrollTop = scroll;
    if (focus || marker) {
      const candidates = [marker || focus, previousGroup, key("scope",previousSpace,"")];
      const target = candidates.map(id => document.querySelector('[data-team-key="' + CSS.escape(id) + '"]')).find(Boolean);
      (target || rail.firstElementChild)?.focus({ preventScroll: true });
    }
    marker = "";
  }
  function labels() {
    toggle.textContent = t("Team view");
    terminalTab.textContent = t("Terminal");
    render();
  }
  window.addEventListener("wincmux:languagechange", labels);
  window.addEventListener("storage", event => { if (event.key?.startsWith("wincmux.team.alias.")) render(); });
  labels();
  return { update, hide, show(restore) { marker = selectedPane; show(restore); } };
};
