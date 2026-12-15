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
  let visibleSpaces = [];
  const opened = new Set();
  let detailSpace = "", overviewScroll = 0, memberSearch = "";
  const expanded = new Set();
  const opening = new Set();
  let selected = "", selectedGroup = "", selectedPane = "", queryStatus = "all", queryTool = "all", order = "completed";
  let layout = localStorage.getItem("wincmux.team.layout") === "cards" ? "cards" : "feed";
  let previousGroup = "", previousSpace = "";
  let columnOrder = "";
  const columnLabels = {workspace:"Workspace name",member:"Team member",tool:"Tool",status:"Task status",reply:"Task or last reply"};
  let marker = "", timer, publishing = false, repeat = false, forceNext = false, snapshot, active = false;
  let message = "";
  let filtersOpen = false;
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
        visibleSpaces = spaces.map(space => ({ ...space, windowId: owner, key: key(owner, space.id) }));
        render();
      }
    } catch (cause) { error(cause); }
    finally {
      publishing = false;
      if (repeat) { repeat = false; update(); }
    }
  }
  function update() {
    if (!active || timer != null) return;
    timer = setTimeout(() => { timer = null; void publish(); }, 16);
  }
  window.addEventListener("pagehide", () => clearTimeout(timer), { once: true });

  function hide() {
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
      detailSpace = "";
    }
    active = true;
    root.hidden = false;
    document.body.classList.add("team-mode");
    toggle.setAttribute("aria-pressed", "true");
    terminalTab.setAttribute("aria-pressed", "false");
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
    const spaces = visibleSpaces;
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
    const spaces = visibleSpaces;
    if (!spaces.some(ws => ws.key === detailSpace)) detailSpace = "";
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
      if (!card) {
        counts.splice(0,counts.length,
          ["attention","Needs attention",rows.filter(row=>["blocked","error"].includes(row.state)).length],
          counts[3],counts[1]);
      }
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
      const node = button(null, () => { selected = workspace; selectedGroup = group; detailSpace = ""; root.scrollTop = 0; render(); }, key("scope",workspace,group));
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
      const switcher = button(t(label), () => { detailSpace = ""; layout = id; localStorage.setItem("wincmux.team.layout",id); render(); },id);
      switcher.setAttribute("aria-pressed",String(layout === id));
      bar.append(switcher);
    }
    const filterCount = Number(queryStatus!=="all")+Number(queryTool!=="all")+Number(Boolean(memberSearch));
    const hasFilters = filterCount>0;
    const filterButton = button(t("Filter and sort")+(filterCount ? " "+filterCount : ""),()=>{
      filtersOpen=!filtersOpen; render();
    },"filters");
    filterButton.className="team-filter-toggle";
    filterButton.setAttribute("aria-expanded",String(filtersOpen));
    const controls = element("div",null,"team-filter-fields");
    controls.dataset.open=String(filtersOpen);
    bar.append(filterButton,controls);
    const sortOptions = [["pane","Pane order"],["completed","Latest completion"]];
    if (layout === "feed") {
      for (const [column,label] of Object.entries(columnLabels)) {
        for (const direction of ["asc","desc"]) sortOptions.push([column+"-"+direction,t(label)+" "+(direction==="asc" ? "↑" : "↓")]);
      }
    }
    controls.append(choice("Task status", [["all","All statuses"],["unread","Unread results"],["working","Working"],["idle","Idle"],["completed","Completed"],["attention","Needs attention"]], queryStatus, value => { queryStatus = value; }),
      choice("Tool", window.wincmuxActivity.toolChoices(), queryTool, value => { queryTool = value; }),
      choice("Sort order",sortOptions,(layout==="feed" && columnOrder) || order,value=>{
        if (value==="pane" || value==="completed") {order=value;columnOrder="";}
        else columnOrder=value;
      }));
    const search = element("form",null,"team-member-search");
    const field = element("input");
    field.type = "search";
    field.value = memberSearch;
    field.placeholder = t("Member or workspace");
    field.setAttribute("aria-label",field.placeholder);
    const submit = element("button",t("Search"));
    submit.type = "submit";
    search.append(field,submit);
    const applySearch = () => { memberSearch=field.value.trim(); field.blur(); render(); };
    search.onsubmit = event => { event.preventDefault(); applySearch(); };
    field.onsearch = () => { if (!field.value && memberSearch) applySearch(); };
    controls.prepend(search);
    function matchesMember(ws,row) {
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
      const aliasMenu = element("details",null,"team-alias-menu");
      const menuTrigger = element("summary","⋯");
      menuTrigger.setAttribute("aria-label",name+" · "+t("Member alias"));
      const alias = button(t("Member alias"), () => {
        const input = element("input");
        input.value = name;
        input.setAttribute("aria-label", t("Member alias"));
        aliasMenu.replaceWith(input);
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
      const tool = window.wincmuxActivity.activityTool(row);
      const toolName = window.wincmuxActivity.providerName(tool) || t("Terminal");
      aliasMenu.append(menuTrigger,alias);
      identity.append(element("span",name,"team-member-name"),aliasMenu);
      if (layout !== "feed") identity.append(element("small",toolName));
      const label = row.ended ? t("Session ended") : window.wincmuxActivity.stateLabel({ ...row, state: row.state || "unknown" });
      const status = element("span", label, "team-status");
      status.dataset.state = row.ended ? "ended" : row.state || "unknown";
      const setupHint = row.setupProvider && row.hookRegistered;
      if (setupHint) status.append(element("small",t("Waiting for hook signal")));
      const excerpt = setupHint ? "" : row.message;
      const detail = button((expanded.has(id) ? excerpt : agentReport(excerpt)) || "—", () => {
        if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
        render();
      }, id + "detail");
      detail.className = expanded.has(id) ? "team-detail expanded" : "team-detail";
      detail.setAttribute("aria-expanded", String(expanded.has(id)));
      const go = button(t("Go to terminal"), () => jump(ws, row), id);
      go.disabled = row.canOpen === false;

      if (layout === "feed") {
        const workspace = element("div",null,"team-workspace-cell");
        const name = element("span",ws.name,"team-tag");
        name.title = ws.name;
        const context = group.name==="Default" && ws.groups.length===1 ? t(ws.environment) : t(ws.environment)+" · "+group.name;
        workspace.append(name,element("small",context));
        line.append(workspace);
      }
      const stamp = row.completedAt || row.changedAt;
      if (stamp) {
        const date = new Date(stamp);
        const locale = window.wincmuxI18n.language;
        const options = {hour:"numeric",minute:"2-digit"};
        if (date.toDateString() !== new Date().toDateString()) Object.assign(options,{month:"numeric",day:"numeric"});
        const time = element("small",date.toLocaleString(locale,options));
        time.title = date.toLocaleString(locale);
        status.append(time);
      }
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
      if (layout === "feed") line.append(element("span",toolName,"team-tool"));
      line.append(status, excerpt ? detail : element("span","—","team-no-result"), go);
      return line;
    }
    const visible = spaces.filter(ws => !selected || ws.key === selected);
    function emptyMessage() {
      const empty=element("div",null,"team-empty");
      const scopeName=visible.find(ws=>ws.key===selected)?.name || t("All workspaces");
      const conditions=[scopeName,...Array.from(controls.querySelectorAll("select")).slice(0,2).map(node=>node.selectedOptions[0].textContent)];
      empty.append(element("p",conditions.join(" · ")+" — "+t("No matching tasks")));
      if (hasFilters) empty.append(button(t("Reset filters"),()=>{queryTool=queryStatus="all";memberSearch="";render();},"reset"));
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
            case "reply": return row.hookRegistered && row.setupProvider ? "" : agentReport(row.message);
          }
        };
        const keys=new Map(entries.map(entry=>[entry,t(value(entry))]));
        entries.sort((a,b)=>collator.compare(keys.get(a),keys.get(b))*(direction==="asc" ? 1 : -1));
      } else if (order === "completed") entries.sort((a,b)=> (b.row.completedAt || 0)-(a.row.completedAt || 0)
        || (b.row.changedAt || 0)-(a.row.changedAt || 0));
      for (const {ws,group,row} of entries) content.append(member(ws,group,row));
      if (!entries.length) content.append(emptyMessage());
    } else {
      const grid = element("div",null,"team-card-grid");
      if (detailSpace) {
        const back = button("‹ " + t("Workspace cards"), () => {
          marker = key("card",detailSpace);
          detailSpace = "";
          render();
          root.scrollTop = overviewScroll;
        },"back-cards");
        content.append(back);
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
        const name = element("span", ws.name, "team-card-name");
        name.title = ws.name;
        title.append(name);
        title.append(element("small", t(ws.environment)));
        const card = element("section",null,"team-workspace-card");

        const groups = ws.groups.filter(item => !selectedGroup || item.id === selectedGroup);
        const allRows=groups.flatMap(group=>group.members);
        const matches=row=>matchesMember(ws,row) && window.wincmuxActivity.matchesActivity(row,{status:queryStatus,tool:queryTool});
        const matchCount=allRows.filter(matches).length;
        if(hasFilters && !matchCount && !detailSpace) continue;
        grid.append(card);
        if(hasFilters) title.append(element("small",t("Matches")+" "+matchCount+" / "+allRows.length));
        const metrics=counters(allRows,true);
        for(const metric of metrics.children) metric.classList.toggle("team-match",metric.dataset.state===queryStatus);
        card.append(title,metrics);
        if (!detailSpace) {
          const action = button("›", () => {
            overviewScroll = root.scrollTop;
            detailSpace = ws.key;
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
          const rows = group.members.filter(matches);
          if (hasFilters && !rows.length) continue;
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
      if (!grid.childElementCount) content.append(emptyMessage());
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
  // pane-icons.js는 이 파일보다 늦게 로드되므로 로드 완료 후 아이콘을 한 번 더 채운다.
  window.addEventListener("load", modeLabels, { once: true });
  window.addEventListener("wincmux:languagechange", labels);
  window.addEventListener("storage", event => { if (event.key?.startsWith("wincmux.team.alias.")) render(); });
  labels();
  return { update, hide, show(restore) { marker = selectedPane; show(restore); } };
};
