"use strict";

window.wincmuxTeamView = function ({ directory, inventory, refreshInventory, scope, annotate, report, historyLoad, sendTeamMessage }) {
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
  const timeline = window.wincmuxTeamTimeline({historyLoad, sendTeamMessage});
  let visibleSpaces = [];
  const opened = new Set();
  let detailSpace = "", overviewScroll = 0, memberSearch = "";
  const expanded = new Set();
  const opening = new Set();
  let selected = "", selectedGroup = "", selectedMember = "", selectedPane = "", queryStatus = "all", queryTool = "all", order = "priority";
  let layout = localStorage.getItem("wincmux.team.layout") === "cards" ? "cards" : "feed";
  const densityKey = "wincmux.team.density";
  const densities = [
    ["simple", "Brief view", "viewSimple"],
    ["summary", "Summary view", "viewCompact"],
    ["detail", "Detailed view", "viewDetail"]
  ];
  const readDensity = () => {
    const saved = localStorage.getItem(densityKey);
    return densities.some(([id]) => id === saved) ? saved : "detail";
  };
  let density = readDensity();
  let previousGroup = "", previousSpace = "";
  let columnOrder = "";
  const columnLabels = {workspace:"Workspace name",member:"Team member",tool:"Tool",status:"Task status",reply:"Task or last reply"};
  let marker = "", timer, publishing = false, repeat = false, forceNext = false, snapshot, active = false;
  let updatedAt, refreshing = false, live = true;
  let message = "";
  let filtersOpen = false;
  const key = (...parts) => JSON.stringify(parts);
  const priority = { blocked: 0, error: 0, working: 1, done: 2, idle: 3, unknown: 4 };
  const latest = row => row.changedAt || row.completedAt || 0;
  const isTeammate = row => Boolean(row.id || row.running || row.message || row.completedAt);
  function memberOrder(a, b) {
    if (order === "completed") return (b.completedAt || 0) - (a.completedAt || 0) || latest(b) - latest(a);
    return (a.ended ? 5 : priority[a.state] ?? 4) - (b.ended ? 5 : priority[b.state] ?? 4) || latest(b) - latest(a);
  }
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
  // One search form for every render: a draft typed during live updates is never rebuilt or lost.
  const search = element("form",null,"team-member-search");
  const field = element("input");
  const submit = element("button");
  field.type = "search";
  field.dataset.teamKey = "search";
  submit.type = "submit";
  submit.dataset.teamKey = "search-submit";
  search.append(field,submit);
  let composing = false, renderAfterComposition = false;
  function applySearch() {
    memberSearch = field.value.trim();
    if (field.value !== memberSearch) field.value = memberSearch;
    render(true);
  }
  search.onsubmit = event => { event.preventDefault(); if (!composing) applySearch(); };
  field.onsearch = () => { if (!composing && !field.value && memberSearch) applySearch(); };
  field.onkeydown = event => {
    if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) event.preventDefault();
  };
  field.addEventListener("compositionstart",() => { composing = true; });
  field.addEventListener("compositionend",() => {
    composing = false;
    // The next syllable may start right away; wait until it has.
    setTimeout(() => { if (renderAfterComposition && !composing) render(); });
  });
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
    if (force) {
      refreshing = true;
      render(true);
    }
    try {
      if (force) await refreshInventory?.();
      const spaces = await inventory();
      for (const space of spaces) for (const group of space.groups) {
        group.members = group.members.map(row => annotate(row));
      }
      const serialized = JSON.stringify(spaces);
      if ((force || live || !snapshot) && (force || serialized !== snapshot || message)) {
        message = "";
        updatedAt = new Date();
        snapshot = serialized;
        visibleSpaces = spaces.map(space => ({ ...space, windowId: owner, key: key(owner, space.id) }));
        timeline.update(visibleSpaces, force);
        render(true);
      }
    } catch (cause) { error(cause); }
    finally {
      publishing = false;
      if (refreshing) {
        refreshing = false;
        render(true);
      }
      if (repeat) {
        const force = forceNext;
        repeat = forceNext = false;
        if (force && active) void publish(true);
        else update();
      }
    }
  }
  function update() {
    if (!active || !live || timer != null) return;
    timer = setTimeout(() => { timer = null; if (active && live) void publish(); }, 16);
  }
  window.addEventListener("pagehide", () => clearTimeout(timer), { once: true });

  function hide() {
    if (!active) return;
    active = false;
    root.hidden = true;
    document.body.classList.remove("team-mode");
    toggle.setAttribute("aria-pressed", "false");
    terminalTab.setAttribute("aria-pressed", "true");
  }
  function show(restore = false) {
    if (!restore) {
      message = "";
      selected = "";
      selectedGroup = "";
      selectedMember = "";
      detailSpace = "";
    }
    active = true;
    root.hidden = false;
    document.body.classList.add("team-mode");
    toggle.setAttribute("aria-pressed", "true");
    terminalTab.setAttribute("aria-pressed", "false");
    if (live || !snapshot) void publish();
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
    if (terminalTab.disabled) return;
    // Mode changes must work even if the inventory contains only dormant sessions.
    const space = visibleSpaces.find(item => item.key === selected);
    if (!space || (space.id === scope() && !selectedGroup)) return hide();
    toggle.disabled = terminalTab.disabled = true;
    try {
      await directory.go({owner:space.windowId, workspaceId:space.id, groupId:selectedGroup,
        fromTeam:true, workspaceOnly:true}, {teamView:true});
    } catch (cause) {
      report(cause);
    } finally {
      hide();
      toggle.disabled = terminalTab.disabled = false;
    }
  }
  function render(keepToolbar = false) {
    if (!active) return;
    if (document.activeElement?.matches("[data-team-alias-editor]")) return;
    const focus = (root.contains(document.activeElement) || rail.contains(document.activeElement)) ? document.activeElement.dataset.teamKey : null;
    const scroll = root.scrollTop;
    const currentBar = root.querySelector(":scope > .team-controls");
    // Moving the field would cancel the composition, so rebuild the toolbar afterwards.
    renderAfterComposition = composing && (renderAfterComposition || !keepToolbar);
    const keepBar = Boolean(currentBar) && (keepToolbar || composing);
    const spaces = visibleSpaces;
    if (selected && !spaces.some(ws => ws.key === selected)) selected = selectedGroup = selectedMember = detailSpace = "";
    const bar = element("header", null, "team-controls");
    const header = element("div", null, "team-header-row");
    const switchers = element("div", null, "team-view-switch");
    root.dataset.density = density;
    const modes = element("div", null, "team-density");
    modes.setAttribute("role", "group");
    modes.setAttribute("aria-label", t("Team view density"));
    for (const [id, caption, icon] of densities) {
      const control = button(null, () => {
        if (density === id) return;
        density = id;
        localStorage.setItem(densityKey,id);
        render();
      }, "density-"+id);
      control.title = t(caption);
      control.setAttribute("aria-label",control.title);
      control.setAttribute("aria-pressed",String(density === id));
      control.innerHTML = paneIcon[icon];
      modes.append(control);
    }
    header.append(switchers,modes);
    bar.append(header);
    const navigation = document.createDocumentFragment();
    function counters(rows,card) {
      const badges = element("span",null,card ? "team-metrics" : "team-counts");
      const counts = [
        ["open","Teammates",rows.length],
        ["working","Working",rows.filter(row=>row.state==="working" && !row.ended).length],
        ["completed","Completed",rows.filter(row=>row.completedAt).length],
        ["unread","Unread results",rows.filter(row=>row.completedAt && !row.resultRead).length]
      ];
      const attention = ["attention","Needs attention",rows.filter(row=>["blocked","error"].includes(row.state)).length];
      if (!card) {
        counts.splice(0,counts.length,attention,counts[3],counts[1]);
      } else if (detailSpace) counts.splice(3,1,attention);
      for (const [state,label,count] of counts) {
        if (!card && (!count || state==="open")) continue;
        const badge = element("small",null,"team-count");
        badge.dataset.state = state;
        badge.title = t(label);
        badge.append(element("span",t(card && state==="unread" ? "Unread" : label)),element("b",String(count)));
        badges.append(badge);
      }
      return badges;
    }
    function scopeButton(text, workspace, group = "", rows = [], kind = "root", target = navigation) {
      const node = button(null, () => {
        selected = workspace;
        selectedGroup = group;
        selectedMember = "";
        detailSpace = workspace;
        opened.clear();
        for (const item of spaces.find(space => space.key === workspace)?.groups ?? []) {
          if (!group || group === item.id) opened.add(key(workspace, item.id));
        }
        root.scrollTop = 0;
        render();
      }, key("scope",workspace,group));
      node.classList.add("team-nav-row");
      node.dataset.navKind = kind;
      const name = element("span", text, "team-nav-name");
      name.title = text;
      node.append(name);
      if (kind !== "root") {
        const glyph = element("span", null, "team-nav-icon");
        glyph.setAttribute("aria-hidden", "true");
        const icon = kind === "group" ? "group" : "folder";
        if (typeof paneIcon !== "undefined") glyph.innerHTML = paneIcon[icon];
        node.append(glyph);
      }
      if (selected === workspace && selectedGroup === group) node.setAttribute("aria-current","true");
      else if (kind === "workspace" && selected === workspace) node.classList.add("team-parent-open");
      if (kind === "group") node.classList.add("team-subgroup");
      node.append(counters(rows,false));
      target.append(node);
    }
    const members = ws => ws.groups.flatMap(group => group.members);
    scopeButton(t("All workspaces"), "", "", spaces.flatMap(members));
    for (const ws of spaces) {
      scopeButton(ws.name, ws.key, "", members(ws), "workspace");
      if (selected !== ws.key) continue;
      const tree = element("div", null, "team-tree");
      tree.setAttribute("role", "group");
      tree.setAttribute("aria-label", ws.name);
      navigation.append(tree);
      for (const group of ws.groups) scopeButton(group.name, ws.key, group.id, group.members, "group", tree);
    }
    rail.replaceChildren(navigation);
    for (const [id,label] of [["feed","All tasks"],["cards","Workspace cards"]]) {
      const switcher = button(t(label), () => { detailSpace = selected; layout = id; localStorage.setItem("wincmux.team.layout",id); render(); },id);
      switcher.setAttribute("aria-pressed",String(layout === id));
      switchers.append(switcher);
    }
    const visible = spaces.filter(ws => !selected || ws.key === selected);
    const memberOptions = visible.flatMap(ws => ws.groups.filter(group => !selectedGroup || selectedGroup === group.id)
      .flatMap(group => group.members.filter(isTeammate).map(row => {
        const name = localStorage.getItem("wincmux.team.alias."+key(ws.environment,ws.id,row.paneId)) || row.name || t("Terminal");
        return [key(ws.key,row.paneId), `${name} · ${selectedGroup ? window.wincmuxActivity.providerName(window.wincmuxActivity.activityTool(row)) || t("Terminal") : group.name + (selected ? "" : " · " + ws.name)}`];
      })));
    if (!memberOptions.some(([id]) => id === selectedMember)) selectedMember = "";
    const filterCount = Number(queryStatus!=="all")+Number(queryTool!=="all")+Number(Boolean(memberSearch))+Number(Boolean(selectedMember));
    const hasFilters = filterCount>0;
    const filterButton = button(t("Filter and sort")+(filterCount ? " "+filterCount : ""),()=>{
      filtersOpen=!filtersOpen; render();
    },"filters");
    filterButton.className="team-filter-toggle";
    filterButton.setAttribute("aria-expanded",String(filtersOpen));
    const controls = element("div",null,"team-filter-fields");
    controls.dataset.open=String(filtersOpen);
    bar.append(controls);
    const sortOptions = [["priority","Status priority"],["pane","Pane order"],["completed","Latest completion"]];
    if (layout === "feed") {
      for (const [column,label] of Object.entries(columnLabels)) {
        for (const direction of ["asc","desc"]) sortOptions.push([column+"-"+direction,t(label)+" "+(direction==="asc" ? "↑" : "↓")]);
      }
    }
    controls.append(choice("Task status", [["all","All statuses"],["unread","Unread results"],["working","Working"],["idle","Idle"],["completed","Completed"],["attention","Needs attention"]], queryStatus, value => { queryStatus = value; }),
      choice("Tool", window.wincmuxActivity.toolChoices(), queryTool, value => { queryTool = value; }),
      choice("Sort order",sortOptions,(layout==="feed" && columnOrder) || order,value=>{
        if (["priority","pane","completed"].includes(value)) {order=value;columnOrder="";}
        else columnOrder=value;
      }));
    if (!keepBar) {
      field.placeholder = t("Member or workspace");
      field.setAttribute("aria-label",field.placeholder);
      submit.textContent = t("Search");
      controls.prepend(search);
    }
    const memberPicker = choice("Team member", [["","All teammates"], ...memberOptions], selectedMember, value => { selectedMember = value; });
    memberPicker.className = "team-member-picker";
    memberPicker.disabled = !memberOptions.length;
    controls.append(memberPicker);
    const freshness = element("div", null, "team-freshness");
    const liveToggle = button(t("Live updates"), () => {
      live = !live;
      render(true);
      if (live) update();
    }, "live-updates");
    liveToggle.setAttribute("aria-pressed", String(live));
    const reload = button(t("Refresh"), () => { if (!refreshing) void publish(true); }, "refresh");
    reload.setAttribute("aria-disabled", String(refreshing));
    if (typeof paneIcon !== "undefined") reload.insertAdjacentHTML("afterbegin", paneIcon.sync);
    const clock = element("time");
    if (updatedAt) {
      clock.dateTime = updatedAt.toISOString();
      clock.textContent = `${t("Team view updated")} ${updatedAt.toLocaleTimeString(window.wincmuxI18n.language)}`;
    }
    const refreshStatus = element("span", refreshing ? t("Refreshing team activity…") : "", "team-refresh-status");
    refreshStatus.setAttribute("role", "status");
    freshness.append(liveToggle, reload, clock, refreshStatus);
    header.append(freshness, filterButton);
    function matchesMember(ws,row) {
      if (selectedMember && selectedMember !== key(ws.key,row.paneId)) return false;
      if (!memberSearch) return true;
      const alias = localStorage.getItem("wincmux.team.alias."+key(ws.environment,ws.id,row.paneId));
      return [alias,row.name,row.provider,ws.name].some(value=>value?.toLowerCase().includes(memberSearch.toLowerCase()));
    }
    const content = document.createDocumentFragment();
    content.append(bar);
    const columns = element("div", null, "team-columns");
    for (const [column,label] of Object.entries(columnLabels)) {
      const ascending = columnOrder===column+"-asc", descending = columnOrder===column+"-desc";
      const heading = button(t(label),()=>{
        columnOrder=column+(ascending ? "-desc" : "-asc");
        render();
      },"sort-"+column);
      heading.dataset.arrow = ascending ? "↑" : descending ? "↓" : "↕";
      heading.setAttribute("aria-pressed",String(ascending || descending));
      heading.setAttribute("aria-label",t(label)+" · "+t(ascending ? "Sort descending" : "Sort ascending"));
      columns.append(heading);
    }
    if (layout === "feed" && density === "detail") content.append(columns);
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
      const label = row.ended ? t("Session ended") : window.wincmuxActivity.stateLabel({ ...row, state: row.state || "unknown" });
      const setupHint = row.setupProvider && row.hookRegistered;
      const activity = setupHint || row.message === row.reply || (row.source === "hook" && row.request) ? "" : row.message;
      const excerpt = row.reply || activity || row.request;
      const go = button(t("Go to terminal"), () => jump(ws, row), id);
      go.disabled = row.canOpen === false;
      if (density !== "detail") {
        const short = element("article",null,"team-short-row");
        if (id === selectedPane) short.classList.add("team-current");
        if (layout === "feed") {
          const space = element("span",ws.name,"team-short-space");
          space.title = [ws.name,t(ws.environment),group.name].join(" · ");
          space.dataset.i18nIgnore = "";
          short.append(space);
        }
        const toolName = window.wincmuxActivity.providerName(window.wincmuxActivity.activityTool(row)) || t("Terminal");
        const title = row.id ? button(name,()=>timeline.open(ws,row,name,toolName),id+"timeline") : element("span",name);
        title.className = "team-short-name";
        title.dataset.i18nIgnore = "";
        title.title = row.id ? name+" · "+t("Activity and messages") : name;
        if (row.id) {
          title.setAttribute("aria-haspopup","dialog");
          title.setAttribute("aria-label",title.title);
        }
        const state = element("span",label,"team-status");
        state.dataset.state = row.ended ? "ended" : row.state || "unknown";
        state.title = label;
        short.append(title,state);
        go.title = t("Go to terminal")+" · "+name;
        go.setAttribute("aria-label",go.title);
        go.innerHTML = paneIcon.modeTerminal;
        short.append(go);
        if (density === "summary") {
          const summary = element("span",excerpt ? agentReport(excerpt) || excerpt : "—","team-short-report");
          summary.title = excerpt || "";
          summary.dataset.i18nIgnore = "";
          short.append(summary);
        }
        return short;
      }
      const line = element("article", null, "team-row");
      if (id === selectedPane) line.classList.add("team-current");
      const aliasMenu = element("details",null,"team-alias-menu");
      const menuTrigger = element("summary","⋯");
      menuTrigger.setAttribute("aria-label",name+" · "+t("Member alias"));
      const alias = button(t("Member alias"), () => {
        const input = element("input");
        input.value = name;
        input.dataset.teamAliasEditor = "";
        input.setAttribute("aria-label", t("Member alias"));
        aliasMenu.replaceWith(input);
        input.focus(); input.select();
        input.onblur = () => setTimeout(() => render(true), 0);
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
      const tool = window.wincmuxActivity.activityTool(row);
      const toolName = window.wincmuxActivity.providerName(tool) || t("Terminal");
      const toolLabel = element(layout === "feed" ? "span" : "small", null, "team-tool");
      if (typeof paneIcon !== "undefined") {
        const iconKey = tool.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
        toolLabel.innerHTML = (Object.hasOwn(paneIcon,iconKey) && paneIcon[iconKey]) || paneIcon.modeTerminal;
      }
      const toolText = element("span", toolName);
      toolText.title = toolName;
      toolLabel.append(toolText);
      aliasMenu.append(menuTrigger,alias);
      identity.append(element("span",name,"team-member-name"),aliasMenu);
      if (layout !== "feed") identity.append(toolLabel);
      const status = element("span", label, "team-status");
      status.dataset.state = row.ended ? "ended" : row.state || "unknown";
      const step = row.steps?.at(-1);
      if (row.state === "working" && step) status.append(element("small",timeline.stepName(step[0])));
      line.dataset.state = status.dataset.state;
      if (setupHint) status.append(element("small",t("Waiting for hook signal")));
      const detail = button((expanded.has(id) || excerpt === row.request ? excerpt : agentReport(excerpt)) || "—", () => {
        if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
        render();
      }, id + "detail");
      detail.className = expanded.has(id) ? "team-detail expanded" : "team-detail";
      detail.setAttribute("aria-expanded", String(expanded.has(id)));
      const work = element("div", null, "team-work");
      if (row.request && (row.reply || activity)) {
        const request = element("div", null, "team-work-entry");
        const requestText = element("span", row.request);
        requestText.title = row.request;
        request.append(element("small", t("Task request")), requestText);
        work.append(request);
      }
      if (excerpt) {
        const caption = t(row.reply ? "Agent reply" : activity ? "Activity message" : "Task request");
        const entry = element("div", null, "team-work-entry");
        const label = element("small", caption);
        detail.setAttribute("aria-label", caption + " · " + detail.textContent);
        entry.append(label,detail);
        work.append(entry);
      }
      if (row.request && !row.reply && (row.state === "working" || row.completedAt)) {
        work.append(element("small",t(row.state === "working" ? "Waiting for a reply" : "No reply recorded"),"team-no-result"));
      }

      if (layout === "feed") {
        const workspace = element("div",null,"team-workspace-cell");
        const name = element("span",ws.name,"team-tag");
        name.title = ws.name;
        const context = group.name==="Default" && ws.groups.length===1 ? t(ws.environment) : t(ws.environment)+" · "+group.name;
        workspace.append(name,element("small",context));
        line.append(workspace);
      }
      const stamp = row.state === "working" || row.state === "blocked" ? latest(row) : row.completedAt || row.changedAt;
      if (stamp) {
        const date = new Date(stamp);
        const locale = window.wincmuxI18n.language;
        const options = {hour:"numeric",minute:"2-digit"};
        if (date.toDateString() !== new Date().toDateString()) Object.assign(options,{month:"numeric",day:"numeric"});
        const time = element("time",date.toLocaleString(locale,options));
        time.dateTime = date.toISOString();
        time.title = date.toLocaleString(locale);
        status.append(time);
      }
      if (row.completedAt && !row.resultRead) status.append(element("small",t("Unread"),"team-unread"));
      const openCaption = window.wincmuxActivity.conversationOpenLabel(row);
      if (openCaption) {
        const app = button(t(openCaption), async () => {
          if (opening.has(id)) return;
          opening.add(id);
          app.disabled = true;
          try {
            await directory.go({...row, owner:ws.windowId, workspaceId:ws.id, openApp:true}, {teamView:true});
            message = t("Conversation open request sent.");
          } catch (cause) { error(cause); }
          finally { opening.delete(id); render(); }
        },id+"app");
        app.disabled = !row.conversationId || opening.has(id);
        app.title = !row.conversationId ? t("No conversation ID yet. Open the terminal to continue.") : t(openCaption);
        identity.append(app);
      }
      line.append(identity);
      if (row.id) {
        const inspect = button(t("Activity and messages"), () => timeline.open(ws, row, name, toolName), id+"timeline");
        inspect.className = "team-inspect";
        inspect.setAttribute("aria-haspopup","dialog");
        inspect.setAttribute("aria-label",name+" · "+inspect.textContent);
        identity.append(inspect);
      }
      if (layout === "feed") line.append(toolLabel);
      line.append(status, work.childElementCount ? work : element("span","—","team-no-result"), go);
      return line;
    }
    let resetShown = false;
    function emptyMessage() {
      const empty=element("div",null,"team-empty");
      const workspace = visible.find(ws=>ws.key===selected);
      const scopeName = workspace?.groups.find(group => group.id === selectedGroup)?.name || workspace?.name || t("All workspaces");
      const conditions=[scopeName,...Array.from(controls.querySelectorAll("select")).slice(0,2).map(node=>node.selectedOptions[0].textContent)];
      empty.append(element("p",conditions.join(" · ")+" — "+t("No matching tasks")));
      if (hasFilters && !resetShown) {
        resetShown = true;
        empty.append(button(t("Reset filters"),()=>{
          queryTool=queryStatus="all";
          memberSearch=selectedMember=field.value="";
          marker="search";
          render();
        },"reset"));
      }
      return empty;
    }
    if (layout === "feed") {
      const entries = visible.flatMap(ws => ws.groups.filter(g=>!selectedGroup || g.id===selectedGroup)
        .flatMap(group=>group.members.filter(row=> (row.message || row.completedAt || (row.state && row.state !== "unknown"))
          && matchesMember(ws,row) && window.wincmuxActivity.matchesActivity(row,{status:queryStatus,tool:queryTool})).map(row=>({ws,group,row}))));
      if (columnOrder) {
        const [column,direction]=columnOrder.split("-");
        const collator=new Intl.Collator(window.wincmuxI18n.language,{numeric:true,sensitivity:"base"});
        const value=({ws,row})=>{
          switch(column) {
            case "workspace": return ws.name;
            case "member": return localStorage.getItem("wincmux.team.alias."+key(ws.environment,ws.id,row.paneId)) || row.name || t("Terminal");
            case "tool": return window.wincmuxActivity.providerName(window.wincmuxActivity.activityTool(row)) || t("Terminal");
            case "status": return row.ended ? t("Session ended") : window.wincmuxActivity.stateLabel({...row,state:row.state || "unknown"});
            case "reply": return row.hookRegistered && row.setupProvider ? "" : agentReport(row.reply || row.message || row.request);
          }
        };
        const keys=new Map(entries.map(entry=>[entry,t(value(entry))]));
        entries.sort((a,b)=>collator.compare(keys.get(a),keys.get(b))*(direction==="asc" ? 1 : -1));
      } else if (order !== "pane") entries.sort((a,b)=>memberOrder(a.row,b.row));
      for (const {ws,group,row} of entries) content.append(member(ws,group,row));
      if (!entries.length) content.append(emptyMessage());
    } else {
      const grid = element("div",null,"team-card-grid");
      let back;
      if (detailSpace) {
        back = button(null, () => {
          marker = key("card",detailSpace);
          selected = selectedGroup = selectedMember = detailSpace = "";
          render();
          root.scrollTop = overviewScroll;
        },"back-cards");
        back.className = "team-back";
        back.title = t("Back to workspace cards");
        back.setAttribute("aria-label",back.title);
        back.innerHTML = paneIcon.back;
        grid.className = "team-card-detail";
      }
      content.append(grid);
      if (order === "completed") {
        const latest = ws => members(ws).reduce((time,row)=>Math.max(time,row.completedAt || 0),0);
        visible.sort((a,b)=>latest(b)-latest(a));
      }
      for (const ws of visible) {
        if (detailSpace && detailSpace !== ws.key) continue;
        const title = element("h2");
        if (back) title.append(back);
        const room = ws.groups.find(group => group.id === selectedGroup);
        const name = element("span", room?.name || ws.name, "team-card-name");
        name.title = name.textContent;
        title.append(name);
        title.append(element("small", room ? `${ws.name} · ${t(ws.environment)}` : t(ws.environment)));
        const card = element("section",null,"team-workspace-card");

        const groups = ws.groups.filter(item => !selectedGroup || item.id === selectedGroup);
        const allRows=groups.flatMap(group=>group.members.filter(isTeammate));
        const matches=row=>matchesMember(ws,row) && window.wincmuxActivity.matchesActivity(row,{status:queryStatus,tool:queryTool});
        const matchCount=allRows.filter(matches).length;
        if ((hasFilters && !matchCount && !detailSpace) || (selectedGroup && !allRows.length)) continue;
        grid.append(card);
        if(hasFilters) title.append(element("small",t("Matches")+" "+matchCount+" / "+allRows.length));
        const metrics=counters(allRows,true);
        for(const metric of metrics.children) metric.classList.toggle("team-match",metric.dataset.state===queryStatus);
        card.append(title,metrics);
        if (!detailSpace) {
          const action = button("›", () => {
            overviewScroll = root.scrollTop;
            selected = detailSpace = ws.key;
            selectedGroup = "";
            for (const group of groups) opened.add(key(ws.key,group.id));
            marker = "back-cards";
            root.scrollTop = 0;
            render();
          },key("card",ws.key));
          action.className = "team-card-open";
          action.setAttribute("aria-label", ws.name + " · " + t("Workspace details"));
          card.append(action);
          continue;
        }
        if (hasFilters && !matchCount) card.append(emptyMessage());
        for (const group of groups) {
          const groupKey = key(ws.key, group.id);
          const rows = group.members.filter(row => isTeammate(row) && matches(row));
          if (!rows.length) continue;
          if (order !== "pane") rows.sort(memberOrder);
          const heading = button((opened.has(groupKey) ? "▾ " : "▸ ") + group.name + " · " + rows.length, () => {
          if (opened.has(groupKey)) opened.delete(groupKey); else opened.add(groupKey);
            render();
          }, groupKey);
          heading.setAttribute("aria-expanded", String(opened.has(groupKey)));
          heading.className = "team-group";
          if (!room) card.append(heading);
          if (!room && !opened.has(groupKey)) continue;
          const teammates = element("div",null,"team-member-grid");
          for (const row of rows) teammates.append(member(ws,group,row));
          card.append(teammates);
        }
      }
      if (!grid.childElementCount) {
        if (back) grid.append(back);
        grid.append(emptyMessage());
      }
    }
    if (keepBar) {
      const currentPicker = currentBar.querySelector(".team-member-picker");
      if (currentPicker.innerHTML !== memberPicker.innerHTML) currentPicker.replaceChildren(...memberPicker.options);
      currentPicker.value = selectedMember;
      currentPicker.disabled = memberPicker.disabled;
      currentBar.querySelector(".team-filter-toggle").textContent = filterButton.textContent;
      const currentFreshness = currentBar.querySelector(".team-freshness");
      currentFreshness.querySelector('[data-team-key="live-updates"]').setAttribute("aria-pressed", String(live));
      currentFreshness.querySelector('[data-team-key="refresh"]').setAttribute("aria-disabled", String(refreshing));
      currentFreshness.querySelector("time").replaceWith(clock);
      currentFreshness.querySelector('[role="status"]').textContent = refreshStatus.textContent;
      bar.remove();
      while (currentBar.nextSibling) currentBar.nextSibling.remove();
      root.append(content);
    } else root.replaceChildren(content);
    root.scrollTop = scroll;
    if (focus || marker) {
      const candidates = [marker || focus, previousGroup, key("scope",previousSpace,"")];
      let target = candidates.map(id => document.querySelector('[data-team-key="' + CSS.escape(id) + '"]')).find(Boolean);
      // Collapsed filters hide the search field; their toggle stands in for it.
      if (search.contains(target) && !target.getClientRects().length) target = root.querySelector(".team-filter-toggle");
      if (target !== document.activeElement) (target || rail.firstElementChild)?.focus({ preventScroll: true });
    }
    marker = "";
  }
  // 터미널/팀 보기 세그먼트: 18px 공통 아이콘 + 짧은 이름. 좁은 폭에서는 CSS가 이름만 숨기고 aria-label/title이 이름을 유지한다.
  function modeLabel(node, text, icon) {
    node.classList.add("mode-segment");
    node.title = node.dataset.modeTitle || text;
    node.setAttribute("aria-label", text);
    const label = element("span", text, "mode-label");
    if (typeof paneIcon === "undefined" || !paneIcon[icon]) { node.replaceChildren(label); return; }
    const glyph = element("span", null, "mode-icon");
    glyph.setAttribute("aria-hidden", "true");
    glyph.innerHTML = paneIcon[icon];
    node.replaceChildren(glyph, label);
  }
  function modeLabels() {
    modeLabel(toggle, t("Team view"), "modeTeam");
    modeLabel(terminalTab, t("Terminal"), "modeTerminal");
  }
  function labels() {
    modeLabels();
    render();
  }
  window.addEventListener("wincmux:languagechange", labels);
  window.addEventListener("storage", event => {
    if (event.key === densityKey) { density = readDensity(); render(); }
    else if (event.key?.startsWith("wincmux.team.alias.")) render();
  });
  labels();
  return { update, hide, show(restore) { marker = selectedPane; show(restore); } };
};
