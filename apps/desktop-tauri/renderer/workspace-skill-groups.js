"use strict";

// Shared skill target metadata. Single targets come from window.wincmuxProviders (skillProvider),
// falling back to Claude/Codex. "both" is the legacy Claude+Codex value and is never extended.
window.wincmuxSkillTargets = window.wincmuxSkillTargets || (() => {
  const fallback = { claude:"Claude Code", codex:"Codex", cursor:"Cursor" };
  const npx = { claude:"claude-code", codex:"codex", cursor:"cursor" };
  const list = () => {
    const seen = new Map();
    for (const p of window.wincmuxProviders || []) {
      const id = typeof p.skillProvider === "string" ? p.skillProvider.trim() : "";
      if (id && id !== "both" && p.uiEnabled !== false && !seen.has(id)) seen.set(id, p.label || fallback[id] || id);
    }
    if (!seen.size) for (const id of ["claude", "codex"]) seen.set(id, fallback[id]);
    return [...seen].map(([id, label]) => ({ id, label }));
  };
  const label = id => id === "both" ? label("claude") + " + " + label("codex")
    : list().find(item => item.id === id)?.label || fallback[id] || id || "";
  const hasBoth = () => list().some(item => item.id === "claude") && list().some(item => item.id === "codex");
  // Fill a <select> with single targets (+ legacy both when requested and available), keeping the value if possible.
  const fill = (select, withBoth = true) => {
    const previous = select.value;
    const options = list().map(item => new Option(item.label, item.id));
    if (withBoth && hasBoth()) options.push(new Option(label("both"), "both"));
    select.replaceChildren(...options);
    select.value = [...select.options].some(option => option.value === previous) ? previous : select.options[0].value;
  };
  const npxAgent = value => {
    const key = String(value || "").toLowerCase();
    if (key === "cursor-agent") return "cursor";
    if (key === "claude-code") return "claude";
    return list().some(item => item.id === key) ? key : "";
  };
  return { list, label, fill, npxAgent, npx };
})();

window.wincmuxSkillGroups =function(dialog, { center, work, status, library, showView, applied, rowIcon, readLibraryDocument, confirmSize }) {
  const t = key => window.wincmuxI18n.t(key);
  const panel = dialog.querySelector("[data-skill-panel=groups]");
  panel.innerHTML = `
    <section data-group-overview>
      <div class="workspace-skill-group-toolbar">
        <input type="search" data-group-list-search aria-label="Search skill groups" placeholder="Search skill groups">
        <button type="button" class="workspace-skill-primary workspace-skill-add-button" data-group-new aria-haspopup="dialog">${paneIcon.add}<span>New group</span></button>
      </div>
      <div class="workspace-skill-group-table-scroll">
        <table class="workspace-skill-members workspace-skill-group-table" aria-label="Skill groups">
          <thead><tr><th scope="col">No.</th><th scope="col">Skill group</th><th scope="col" class="workspace-skill-group-description-column">Group description</th>
            <th scope="col">Skill count</th><th scope="col">Group updated</th>
            <th scope="col" title="A workspace counts when one agent has every skill in the group.">Complete workspaces</th><th scope="col" data-group-install-heading hidden>Install</th></tr></thead>
          <tbody data-group-list></tbody>
        </table>
      </div>
      <div data-group-list-pages class="workspace-skill-group-pages"></div>
    </section>
    <section data-group-details hidden>
      <div class="workspace-skill-group-heading">
        <button type="button" data-group-back>${paneIcon.back}<span>Back to groups</span></button>
        <div>
          <h3 data-group-detail-title></h3>
          <p data-group-description hidden></p>
          <p data-group-dates hidden></p>
        </div>
      </div>
      <div class="workspace-skill-agent-filters" role="group" aria-label="Group details">
        <button type="button" data-group-tab="members">Group members</button>
        <button type="button" data-group-tab="placements">Installation status</button>
        <button type="button" data-group-tab="install">Install group</button>
      </div>
    <section data-group-panel="members">
      <div class="workspace-skill-group-toolbar">
        <input aria-label="Search by number, name or description" placeholder="Search by number, name or description" data-member-search type="search">
        <button type="button" data-group-edit class="workspace-skill-primary workspace-skill-add-button" aria-haspopup="dialog">${paneIcon.edit}<span>Edit group</span></button>
        <button type="button" data-group-remove>Remove group</button>
      </div>
      <table class="workspace-skill-members workspace-skill-member-table" aria-label="Group skills">
        <thead><tr><th scope="col">No.</th><th scope="col">Skill name</th><th scope="col">Skill description</th></tr></thead>
        <tbody data-group-members></tbody>
      </table>
      <div data-member-pages class="workspace-skill-group-pages"></div>
    </section>
    <section data-group-panel="placements" hidden>
      <p data-group-placement-note role="status"></p>
      <div class="workspace-skill-group-table-scroll">
      <table class="workspace-skill-members workspace-skill-placement-table" aria-label="Installation status">
        <thead><tr><th scope="col">No.</th><th scope="col">Workspace</th></tr></thead>
        <tbody data-group-placements></tbody>
      </table>
      </div>
      <div data-placement-pages class="workspace-skill-group-pages"></div>
    </section>
    <form data-group-apply data-group-panel="install" hidden>
      <label class="workspace-skill-group-field"><span>Workspace for sharing or installing</span><select data-group-target required></select></label>
      <div class="workspace-skill-group-actions">
        <label><span>Install for</span> <select data-group-provider></select></label>
        <button type="submit">Install group</button>
      </div>
    </form>
    </section>`;
  window.wincmuxSkillTargets.fill(panel.querySelector("[data-group-provider]"));
  panel.querySelector(".workspace-skill-placement-table thead tr").append(...window.wincmuxSkillTargets.list().map(({ label }) => {
    const heading = document.createElement("th");
    heading.scope = "col";
    heading.textContent = label;
    return heading;
  }));
  const modal = document.createElement("dialog");
  modal.className = "workspace-skill-subdialog";
  modal.setAttribute("aria-labelledby", "workspaceSkillCaptureTitle");
  modal.innerHTML = `
    <header class="workspace-skills-header"><h2 id="workspaceSkillCaptureTitle">Save as skill group</h2>
      <button type="button" data-close-group aria-label="Close">×</button></header>
    <form class="workspace-skill-subdialog-body">
      <label class="workspace-skill-group-field"><span>Group name</span><input name="name" maxlength="64" required></label>
      <label class="workspace-skill-group-field"><span>Group description</span><textarea name="description" rows="2" maxlength="500"></textarea></label>
      <p data-group-feedback role="status"></p>
      <button type="submit">Save group</button>
    </form>`;
  dialog.append(modal);
  const editor = document.createElement("dialog");
  editor.className = "workspace-skill-subdialog workspace-skill-group-editor";
  editor.setAttribute("aria-labelledby", "workspaceSkillGroupEditorTitle");
  editor.innerHTML = `
    <header class="workspace-skills-header"><h2 id="workspaceSkillGroupEditorTitle"></h2>
      <button type="button" data-close-group-editor aria-label="Close">×</button></header>
    <form data-group-form class="workspace-skill-subdialog-body">
      <fieldset>
        <label class="workspace-skill-group-field"><span>Group name</span><input name="name" maxlength="64" required></label>
        <label class="workspace-skill-group-field"><span>Group description</span><textarea name="description" rows="2" maxlength="500"></textarea></label>
        <div class="workspace-skill-group-toolbar workspace-skill-group-editor-tools">
          <input data-group-search type="search" aria-label="Find shared skills" placeholder="Find shared skills">
          <label><input data-group-selected-only type="checkbox"> Show selected only</label>
        </div>
        <div data-group-available role="group" aria-label="Available shared skills"></div>
        <div data-group-available-pages class="workspace-skill-group-pages"></div>
      </fieldset>
      <p data-group-editor-feedback role="status"></p>
      <div class="workspace-skill-picker-tools workspace-skill-picker-actions">
        <output data-group-selected-count></output>
        <button type="submit" class="workspace-skill-primary">Save group</button>
      </div>
    </form>`;
  dialog.append(editor);
  const removal = document.createElement("dialog");
  removal.className = "workspace-skill-subdialog";
  removal.setAttribute("aria-labelledby", "workspaceSkillGroupRemovalTitle");
  removal.innerHTML = `
    <header class="workspace-skills-header"><div>
      <h2 id="workspaceSkillGroupRemovalTitle">Remove group</h2>
      <small data-group-removal-name></small>
    </div></header>
    <form class="workspace-skill-subdialog-body">
      <p>Shared and installed skills will stay available.</p>
      <p data-group-removal-error class="error" role="alert"></p>
      <div class="workspace-skill-group-actions">
        <button type="button" data-group-removal-cancel>Cancel</button>
        <button type="submit" class="workspace-skill-remove" data-group-removal-confirm>Remove group</button>
      </div>
    </form>`;
  dialog.append(removal);
  const get = selector => panel.querySelector(selector);
  const editorGet = selector => editor.querySelector(selector);
  const search = editorGet("[data-group-search]"), listSearch = get("[data-group-list-search]");
  const memberSearch = get("[data-member-search]");
  const form = editorGet("[data-group-form]"), target = get("[data-group-target]");
  const apply = get("[data-group-apply]"), captureForm = modal.querySelector("form");
  let groups = [], skills = new Map(), draft = new Set(), captureSource, captureItems, currentId = null, editingGroup;
  let inventory, inventoryRun = 0, listPage = 0, memberPage = 0, placementPage = 0, pickerPage = 0;
  let placementTask, currentWorkspace, installingHere = false;
  const placementErrors = new Map();
  const selectedOnly = editorGet("[data-group-selected-only]");
  const working = () => dialog.hasAttribute("aria-busy");
  const placementKey = (workspace, agent) => JSON.stringify([currentId, workspace, agent]);

  const selected = () => groups.find(group => group.id === currentId);
  function selection() {
    const item = selected();
    return item && {group_id:item.id, group_revision:item.revision};
  }
  function action(label, title, icon, run) {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = t(label);
    rowIcon(node, icon, title);
    node.setAttribute("aria-label", t(label) + " · " + title);
    node.onclick = run;
    return node;
  }
  function pageRows(items, tools, page, navigate) {
    const size = 10, total = Math.max(1, Math.ceil(items.length / size));
    page = Math.min(page, total - 1);
    tools.hidden = total < 2;
    tools.replaceChildren();
    if (total > 1) {
      const count = document.createElement("output");
      count.textContent = `${page + 1} / ${total}`;
      tools.append(count);
      for (const [step, title] of [[-1,"Previous page"],[1,"Next page"]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = t(title);
        button.disabled = page + step < 0 || page + step >= total;
        button.onclick = () => {
          navigate(page + step);
          const available = [...tools.querySelectorAll("button:not(:disabled)")];
          (available.find(candidate => candidate.textContent === button.textContent) || available[0])?.focus();
        };
        tools.append(button);
      }
    }
    return items.slice(page * size, (page + 1) * size);
  }
  function date(cell, stamp) {
    if (!stamp) { cell.textContent = "—"; return; }
    const time = document.createElement("time");
    const formatted = new Date(stamp);
    time.dateTime = stamp;
    time.textContent = formatted.toLocaleDateString("sv-SE");
    time.title = formatted.toLocaleString(window.wincmuxI18n.language);
    cell.append(time);
  }
  function emptyRow(body, text, span) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = span;
    cell.textContent = t(text);
  }
  function renderOverview() {
    const body = get("[data-group-list]");
    const query = listSearch.value.trim().toLocaleLowerCase();
    const exact = /^\d+$/.test(query) && groups[Number(query) - 1];
    const matches = exact ? [exact] : groups.filter(group => [group.name, group.description ?? ""].some(text => text.toLocaleLowerCase().includes(query)));
    body.replaceChildren();
    for (const group of pageRows(matches, get("[data-group-list-pages]"), listPage, next => { listPage = next; renderOverview(); })) {
      const row = body.insertRow();
      row.dataset.groupId = group.id;
      row.append(workspaceSkillNumber(groups.indexOf(group), "td"));
      const link = document.createElement("button");
      link.className = "workspace-skill-group-link";
      link.type = "button";
      link.textContent = group.name;
      link.title = group.name;
      link.onclick = () => { if (!working()) openDetails(group.id); };
      const title = row.insertCell();
      title.append(link);
      const description = row.insertCell();
      description.className = "workspace-skill-group-description-column";
      const preview = document.createElement("span");
      preview.textContent = group.description || "—";
      preview.title = group.description ?? "";
      description.append(preview);
      if (group.description) {
        const compact = preview.cloneNode(true);
        compact.className = "workspace-skill-group-compact-description";
        title.append(compact);
      }
      row.insertCell().textContent = group.skills.length;
      date(row.insertCell(), group.updated);
      const installed = row.insertCell();
      if (currentWorkspace) {
        const shortcut = action("Install in current workspace", group.name + " · " + currentWorkspace.name, paneIcon.install, () => {
          if (working()) return;
          openDetails(group.id, false);
          installingHere = true;
          target.value = currentWorkspace.id;
          target.disabled = true;
          apply.querySelector('[type="submit"]').textContent = t("Install missing skills");
          showPane("install");
          get("[data-group-provider]").focus();
        });
        shortcut.dataset.groupInstallHere = group.id;
        shortcut.disabled = !group.skills.length;
        row.insertCell().append(shortcut);
      }
      if (!inventory?.checked || !group.skills.length) {
        installed.textContent = "—";
        continue;
      }
      const count = document.createElement("button");
      count.type = "button";
      count.className = "workspace-skill-placement-link";
      count.textContent = (inventory.placements[group.id] || []).filter(item => item.complete).length;
      count.title = t("View installation status") + " · " + group.name;
      count.setAttribute("aria-label", count.title + " · " + count.textContent);
      count.onclick = () => {
        if (working()) return;
        openDetails(group.id, false);
        showPane("placements");
        get('[data-group-tab="placements"]').focus();
      };
      installed.append(count);
    }
    if (!matches.length) emptyRow(body, query ? "No matching skill groups." : "No skill groups yet.", currentWorkspace ? 7 : 6);
  }
  function renderPlacements() {
    const body = get("[data-group-placements]");
    const group = selected();
    const note = get("[data-group-placement-note]");
    const counts = new Map((inventory?.placements[currentId] || []).map(item => [item.id, item]));
    const matches = group?.skills.length ? inventory?.workspaces || [] : [];
    note.textContent = !inventory ? t("Checking workspace installations…") :
      inventory.unavailable ? t("Workspaces unavailable") + " " + inventory.unavailable : "";
    note.hidden = !note.textContent;
    body.replaceChildren();
    for (const placement of pageRows(matches, get("[data-placement-pages]"), placementPage, next => { placementPage = next; renderPlacements(); })) {
      const row = body.insertRow();
      row.dataset.workspaceId = placement.id;
      row.append(workspaceSkillNumber(matches.indexOf(placement), "td"));
      const location = row.insertCell();
      const suffix = " · " + placement.path;
      const name = placement.name.endsWith(suffix) ? placement.name.slice(0, -suffix.length) : placement.name;
      const label = document.createElement("span");
      label.className = "workspace-skill-placement-name";
      label.textContent = name;
      label.title = placement.name;
      const path = document.createElement("span");
      path.className = "workspace-skill-placement-path";
      const segments = placement.path.split(/[\\/]/).filter(Boolean);
      path.textContent = segments.length > 2 ? "…/" + segments.slice(-2).join("/") : placement.path;
      path.title = placement.path;
      location.append(label, path);
      for (const { id:agent, label } of window.wincmuxSkillTargets.list()) {
        const cell = row.insertCell();
        const key = placementKey(placement.id, agent);
        const error = placementErrors.get(key);
        const installed = counts.get(placement.id)?.[agent] ?? 0;
        const total = group.skills.length;
        const state = installed === total ? "complete" : installed ? "partial" : "missing";
        const layout = document.createElement("div");
        layout.className = "workspace-skill-placement-cell";
        layout.dataset.placementState = state;
        const stats = document.createElement("div");
        const statusLabel = document.createElement("span");
        statusLabel.className = "workspace-skill-placement-state";
        statusLabel.textContent = t(key === placementTask ? "Installing…" :
          state === "complete" ? "Installation complete" : state === "partial" ? "Partially installed" : "Not installed");
        const tally = document.createElement("span");
        tally.className = "workspace-skill-placement-count";
        tally.textContent = installed + " / " + total;
        stats.append(statusLabel, tally);
        layout.append(stats);
        cell.append(layout);
        if (installed < total) {
          const install = action(error ? "Retry skill installation" : "Install missing skills",
            placement.name + " · " + label, error ? paneIcon.restart : paneIcon.install, () => {
            if (!working()) installGroup(placement.id, agent, name, install);
          });
          install.dataset.installMissing = agent;
          install.setAttribute("aria-disabled", String(key === placementTask));
          layout.append(install);
        }
        if (error) {
          const feedback = document.createElement("p");
          feedback.className = "workspace-skill-placement-error error";
          feedback.setAttribute("role", "alert");
          feedback.textContent = error;
          cell.append(feedback);
        }
      }
    }
    if (!matches.length) emptyRow(body, !inventory ? "Checking workspace installations…" :
      !group?.skills.length ? "No skills in this group." : "No workspaces could be checked.", 4);
  }
  async function loadInventory() {
    const run = ++inventoryRun;
    if (!groups.length) return;
    try {
      const result = await center({operation:"group-inventory"});
      if (run !== inventoryRun) return;
      inventory = result;
    } catch {
      if (run !== inventoryRun) return;
      inventory = {placements:{},checked:0,unavailable:0};
    }
    renderOverview();
    renderPlacements();
  }
  function showPane(name) {
    if (get(`[data-group-tab="${name}"]`).getAttribute("aria-pressed") !== "true") {
      status("");
      window.wincmuxToast.clear(dialog);
    }
    for (const tab of panel.querySelectorAll("[data-group-tab]")) {
      const active = tab.dataset.groupTab === name;
      tab.setAttribute("aria-pressed", String(active));
      get(`[data-group-panel="${tab.dataset.groupTab}"]`).hidden = !active;
    }
  }
  function overview() {
    status("");
    window.wincmuxToast.clear(dialog);
    currentId = null;
    get("[data-group-overview]").hidden = false;
    get("[data-group-details]").hidden = true;
    renderOverview();
  }
  function openDetails(id, focus = true) {
    status("");
    installingHere = false;
    target.disabled = false;
    apply.querySelector('[type="submit"]').textContent = t("Install group");
    currentId = id;
    get("[data-group-overview]").hidden = true;
    get("[data-group-details]").hidden = false;
    get("[data-group-detail-title]").textContent = selected()?.name || t("New group");
    const group = selected();
    const description = get("[data-group-description]");
    description.textContent = group?.description ?? "";
    description.hidden = !description.textContent;
    const dates = get("[data-group-dates]");
    dates.replaceChildren();
    for (const [label, stamp] of [["Group created",group?.created],["Last group change",group?.updated]]) {
      if (!stamp) continue;
      if (dates.hasChildNodes()) dates.append(" · ");
      dates.append(t(label) + " ");
      date(dates, stamp);
    }
    dates.hidden = !dates.hasChildNodes();
    memberSearch.value = "";
    memberPage = placementPage = 0;
    get('[data-group-tab="install"]').disabled = !group?.skills.length;
    renderMembers();
    renderPlacements();
    showPane("members");
    if (focus) get('[data-group-tab="members"]').focus();
  }
  function renderPicker() {
    const list = editorGet("[data-group-available]");
    const query = search.value.trim().toLocaleLowerCase();
    const names = [...new Set([...skills.keys(), ...draft])].sort();
    const exact = /^\d+$/.test(query) && names[Number(query) - 1];
    const matches = names.filter(name => (!selectedOnly.checked || draft.has(name))
      && (exact ? name === exact : name.toLocaleLowerCase().includes(query)));
    list.replaceChildren();
    for (const name of pageRows(matches, editorGet("[data-group-available-pages]"), pickerPage, next => { pickerPage = next; renderPicker(); })) {
      const row = document.createElement("div");
      const choice = document.createElement("label");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = name;
      check.checked = draft.has(name);
      check.onchange = () => {
        if (check.checked) draft.add(name);
        else draft.delete(name);
        if (selectedOnly.checked || !skills.has(name)) {
          renderPicker();
          search.focus();
        } else updatePickerCount();
      };
      const label = document.createElement("span");
      label.textContent = name;
      label.title = name;
      choice.append(workspaceSkillNumber(names.indexOf(name)), check, label);
      row.append(choice);
      if (skills.has(name)) row.append(documentAction(name));
      else {
        const hint = document.createElement("small");
        hint.textContent = t("Missing from the library");
        row.append(hint);
      }
      list.append(row);
    }
    if (!list.childElementCount) list.textContent = t(query ? "No matching skills." :
      selectedOnly.checked ? "No skills in this group." : "No shared skills yet.");
    updatePickerCount();
  }
  function updatePickerCount() {
    editorGet("[data-group-selected-count]").textContent = t("Skills selected") + " " + draft.size;
  }
  function documentAction(name) {
    const button = action("View SKILL.md", name, paneIcon.files, () => readLibraryDocument(name));
    button.dataset.groupSkillDocument = name;
    button.setAttribute("aria-haspopup", "dialog");
    return button;
  }
  function renderMembers() {
    const list = get("[data-group-members]");
    list.replaceChildren();
    const query = memberSearch.value.trim().toLocaleLowerCase();
    const entries = [...(selected()?.skills ?? [])].sort().map((name, index) => ({
      name, number: index + 1, summary: skills.get(name) || ""
    }));
    const numbered = /^\d+$/.test(query) && entries[Number(query) - 1];
    const matches = numbered ? [numbered] : entries.filter(({name, summary}) =>
      name.toLocaleLowerCase().includes(query) || summary.toLocaleLowerCase().includes(query));
    for (const {name, number, summary} of pageRows(matches, get("[data-member-pages]"), memberPage, next => { memberPage = next; renderMembers(); })) {
      const row = list.insertRow();
      row.insertCell().textContent = number;
      const label = row.insertCell();
      if (skills.has(name)) {
        const view = documentAction(name);
        view.classList.remove("workspace-skill-row-icon");
        view.classList.add("workspace-skill-group-document");
        const labelText = document.createElement("span");
        labelText.textContent = name;
        labelText.title = name;
        view.append(labelText);
        label.append(view);
      } else label.textContent = name;
      const preview = document.createElement("span");
      preview.textContent = skills.has(name) ? summary || "—" : t("Missing from the library");
      preview.title = summary;
      row.insertCell().append(preview);
    }
    if (!matches.length) emptyRow(list, query ? "No matching skills." : "No skills in this group.", 3);
  }
  function edit(group) {
    editingGroup = group;
    form.elements.name.value = group?.name ?? "";
    form.elements.description.value = group?.description ?? "";
    draft = new Set(group?.skills ?? []);
    search.value = "";
    selectedOnly.checked = false;
    pickerPage = 0;
    editorGet("#workspaceSkillGroupEditorTitle").textContent = t(group ? "Edit group" : "New group");
    editorGet("[data-group-editor-feedback]").textContent = "";
    status("");
    renderPicker();
    editor.showModal();
    form.elements.name.focus();
  }
  async function refresh(id = currentId) {
    groups = (await center({operation:"group-list"})).items;
    if (groups.some(group => group.id === id)) openDetails(id, false);
    else overview();
  }
  listSearch.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing && /^\d+$/.test(listSearch.value.trim())) {
      event.preventDefault();
      get("[data-group-list] .workspace-skill-group-link")?.click();
    }
  };
  search.onkeydown = event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const choices = editorGet("[data-group-available]").querySelectorAll("input");
    if (choices.length === 1) choices[0].click();
  };
  listSearch.oninput = () => { listPage = 0; renderOverview(); };
  memberSearch.oninput = () => { memberPage = 0; renderMembers(); };
  memberSearch.onkeydown = event => {
    if (event.key !== "Enter" || event.isComposing || !memberSearch.value.trim()) return;
    const rows = get("[data-group-members]").rows;
    if (rows.length === 1 && get("[data-member-pages]").hidden) {
      rows[0].querySelector("[data-group-skill-document]")?.click();
    }
  };
  get("[data-group-new]").onclick = () => { if (!working()) edit(); };
  get("[data-group-edit]").onclick = () => { if (!working()) edit(selected()); };
  rowIcon(get("[data-group-remove]"), paneIcon.trash);
  get("[data-group-back]").onclick = () => {
    if (working()) return;
    const id = currentId;
    overview();
    const row = [...get("[data-group-list]").rows].find(row => row.dataset.groupId === id);
    (row?.querySelector(".workspace-skill-group-link") || listSearch).focus();
  };
  for (const tab of panel.querySelectorAll("[data-group-tab]")) tab.onclick = () => {
    if (!working()) showPane(tab.dataset.groupTab);
  };
  search.oninput = selectedOnly.onchange = () => { pickerPage = 0; renderPicker(); };
  editorGet("[data-close-group-editor]").onclick = () => { if (!working()) editor.close(); };
  editor.addEventListener("cancel", event => { if (working()) event.preventDefault(); });
  form.onsubmit = event => {
    event.preventDefault();
    void work(async () => {
      const fields = form.elements;
      const identifier = editingGroup ? {group_id:editingGroup.id, group_revision:editingGroup.revision} : {};
      const feedback = editorGet("[data-group-editor-feedback]");
      form.querySelector("fieldset").disabled = form.querySelector('button[type="submit"]').disabled = true;
      try {
        const receipt = await center({operation:"group-save", ...identifier, name:fields.name.value,
          description:fields.description.value, skills:[...draft]});
        editor.close();
        await refresh(receipt.id);
        await library();
        void loadInventory();
        status("Skill group saved.");
        get("[data-group-edit]").focus({preventScroll:true});
      } catch (error) {
        if (!editor.open) throw error;
        feedback.textContent = t(String(error?.message ?? error));
      } finally {
        form.querySelector("fieldset").disabled = form.querySelector('button[type="submit"]').disabled = false;
      }
    }, {announce:false});
  };
  get("[data-group-remove]").onclick = () => {
    if (working() || !selected()) return;
    status("");
    const cancel = removal.querySelector("[data-group-removal-cancel]");
    removal.querySelector("[data-group-removal-name]").textContent = selected().name;
    removal.querySelector("[data-group-removal-error]").textContent = "";
    removal.showModal();
    cancel.focus();
  };
  removal.querySelector("[data-group-removal-cancel]").onclick = () => { if (!working()) removal.close(); };
  removal.addEventListener("cancel", event => { if (working()) event.preventDefault(); });
  removal.querySelector("form").onsubmit = event => {
    event.preventDefault();
    void work(async () => {
      try {
        await center({operation:"group-remove", ...selection()});
        removal.close();
        await refresh(null);
        await library();
        status("Skill group removed.");
        listSearch.focus({preventScroll:true});
      } catch (error) {
        if (!removal.open) throw error;
        removal.querySelector("[data-group-removal-error]").textContent = t(String(error?.message ?? error));
      }
    }, {announce:false});
  };
  function installGroup(workspace_id, provider, workspaceName, button) {
    if (!selection()) {
      status("Save the group before installing it.", true);
      return;
    }
    const key = placementKey(workspace_id, provider);
    const direct = !!button;
    void work(async () => {
      if (direct) {
        status("");
        window.wincmuxToast.clear(dialog);
        placementTask = key;
        button.setAttribute("aria-disabled", "true");
        button.parentElement.querySelector(".workspace-skill-placement-state").textContent = t("Installing…");
      }
      let message, errors;
      try {
        const receipt = await center({operation:"group-apply", ...selection(), workspace_id, provider, missing_only:direct || installingHere});
        const failed = receipt.items.filter(item => !item.result.ok);
        message = receipt.items.length
          ? t("Skills registered") + " " + (receipt.items.length - failed.length) + " / " + receipt.items.length
          : t("All group skills are already installed.");
        errors = failed.map(({name, result}) => name + " · " + t(result.error || result.targets?.find(item => !item.ok)?.error || "Skill could not be installed."));
        await applied(workspace_id);
      } catch (error) {
        if (!direct) throw error;
        errors = [t(String(error?.message ?? error))];
      }
      placementTask = undefined;
      const restoreFocus = direct && document.activeElement === button;
      if (direct) {
        if (errors.length) placementErrors.set(key, [message, ...errors.slice(0, 3)].filter(Boolean).join(" / "));
        else placementErrors.delete(key);
      }
      await loadInventory();
      if (direct) {
        if (!errors.length) {
          window.wincmuxToast.show([`✓ ${message}`, workspaceName, window.wincmuxSkillTargets.label(provider)].join(" · "), "info", dialog);
        }
        if (restoreFocus) {
          const row = [...get("[data-group-placements]").rows].find(row => row.dataset.workspaceId === workspace_id);
          const updated = row?.querySelector(`[data-install-missing="${provider}"]`);
          (updated || get('[data-group-tab="placements"]')).focus({preventScroll:true});
        }
      } else {
        status([message, ...errors.slice(0, 3)].join(" / "), !!errors.length);
      }
    }, {announce: !direct});
  }
  apply.onsubmit = event => {
    event.preventDefault();
    installGroup(target.value, get("[data-group-provider]").value);
  };
  modal.querySelector("[data-close-group]").onclick = () => modal.close();
  captureForm.onsubmit = event => {
    event.preventDefault();
    void work(async () => {
      const feedback = modal.querySelector("[data-group-feedback]");
      try {
        const approval = await confirmSize(captureItems);
        if (!approval) return;
        const receipt = await center({operation:"group-import", ...captureSource, ...approval, name:captureForm.elements.name.value,
          description:captureForm.elements.description.value});
        const failures = receipt.errors.map(item => item.name + " · " + t(item.error)).join(" / ");
        if (!receipt.id) {
          feedback.textContent = failures || t("No skills could be saved to the shared group.");
          status("");
          return;
        }
        modal.close();
        await refresh(receipt.id);
        await library();
        showView("groups");
        status(failures ? t("Skill group saved.") + " · " + failures : "Skill group saved.", !!failures);
      } catch (error) {
        feedback.textContent = t(String(error?.message ?? error));
        status("");
      }
    });
  };
  return {
    refresh,
    loadInventory,
    memberships: name => groups.filter(group => group.skills.includes(name)).map(group => group.name),
    setSkills(items) {
      skills = new Map(items.map(({skill, summary}) => [skill.name, summary]));
      renderMembers();
    },
    setTargets(items, current) {
      currentWorkspace = items.find(item => item.id === current);
      get("[data-group-install-heading]").hidden = !currentWorkspace;
      target.replaceChildren(new Option(t("Select a workspace first."), ""), ...items.map(item => new Option(item.name, item.id)));
      target.value = items.some(item => item.id === current) ? current : "";
      renderOverview();
    },
    capture(source, items) {
      captureItems = items;
      status("");
      captureSource = source;
      captureForm.reset();
      modal.querySelector("[data-group-feedback]").textContent = "";
      modal.showModal();
    }
  };
};
