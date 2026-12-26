"use strict";

window.wincmuxSkillPicker = function(dialog, {center, work, status, library, showChanges, rowIcon, applied }) {
  const t = window.wincmuxI18n.t;
  const modal = document.createElement("dialog");
  modal.id = "workspaceSkillAdd";
  modal.className = "workspace-skill-subdialog workspace-skill-picker";
  modal.setAttribute("aria-labelledby", "workspaceSkillPickerTitle");
  modal.innerHTML = `
    <header class="workspace-skills-header">
      <h2 id="workspaceSkillPickerTitle">Add to shared library</h2>
      <button type="button" data-picker-close aria-label="Close" data-dismiss-icon title="Close">${paneIcon.close}</button>
    </header>
    <form id="workspaceSkillTransfer" class="workspace-skill-subdialog-body">
      <div class="workspace-skill-library-target">
        <label><span data-target-label>Source workspace</span><select data-library-target></select></label>
        <button type="button" data-load-installed>Reload skills</button>
        <label data-picker-agent hidden><span>Install for</span><select data-picker-provider></select></label>
      </div>
      <p data-picker-feedback role="status"></p>
      <fieldset>
        <input type="search" aria-label="Search installed skills" placeholder="Search installed skills" data-picker-search>
        <small data-picker-hint>Choose one source per skill name. Selections stay checked across pages.</small>
        <div class="workspace-skill-picker-tools">
          <button type="button" data-picker-page-select>Select this page</button>
          <button type="button" data-picker-clear>Clear selection</button>
        </div>
        <div data-picker-items></div>
        <div class="workspace-skill-picker-tools" data-picker-pages>
          <button type="button" data-picker-previous aria-label="Previous page">‹</button>
          <output data-picker-total></output>
          <button type="button" data-picker-next aria-label="Next page">›</button>
        </div>
        <div data-picker-conflicts></div>
      </fieldset>
    </form>
    <footer class="workspace-skill-picker-tools workspace-skill-picker-actions">
      <div class="workspace-skill-add-options" data-other-sources>
        <button type="button" class="workspace-skill-add-button" data-add-author>${paneIcon.edit}<span>Write a skill</span></button>
        <button type="button" class="workspace-skill-add-button" data-add-import>${paneIcon.folder}<span>GitHub · npm</span></button>
      </div>
      <output data-picker-count></output>
      <button type="submit" form="workspaceSkillTransfer" class="workspace-skill-primary" data-picker-save>Save selected skills</button>
    </footer>`;
  dialog.append(modal);
  const get = selector => modal.querySelector(selector);
  const search = get("[data-picker-search]"), list = get("[data-picker-items]");
  const target = get("[data-library-target]"), provider = get("[data-picker-provider]");
  window.wincmuxSkillTargets.fill(provider);
  const reload = rowIcon(get("[data-load-installed]"), paneIcon.sync);
  let installation, loadId = 0;
  const selected = new Map(), conflicts = new Map();
  const pageSize = 10;
  let workspaceId, entries = [], visible = [], page = 0;
  const busy = () => dialog.hasAttribute("aria-busy");
  const sourceName = ({provider, agent}) => installation ? t("Skill library") : window.wincmuxSkillTargets.label(provider) + " · " + agent;
  function updateSelection() {
    for (const input of list.querySelectorAll("input")) {
      const item = entries[Number(input.value)];
      input.checked = selected.get(item.skill.name) === item;
    }
    get("[data-picker-count]").textContent = t("Skills selected") + " " + selected.size;
    get("[data-picker-save]").disabled = !selected.size || !target.value;
    get("[data-picker-clear]").disabled = !selected.size;
    get("[data-picker-page-select]").disabled = !visible.some(item => !selected.has(item.skill.name));
  }
  search.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    if (visible.length === 1) list.querySelector("input")?.click();
  });
  function render() {
    const words = search.value.normalize().toLocaleLowerCase().trim().split(/\s+/);
    const exact = words.length === 1 && /^\d+$/.test(words[0]) && entries[Number(words[0]) - 1];
    const matches = exact ? [exact] : entries.filter(item => words.every(word => item.search.includes(word)));
    const pages = Math.max(1, Math.ceil(matches.length / pageSize));
    page = Math.max(0, Math.min(page, pages - 1));
    visible = matches.slice(page * pageSize, (page + 1) * pageSize);
    list.replaceChildren(...visible.map(item => {
      const row = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = item.index;
      input.onchange = () => {
        if (input.checked) selected.set(item.skill.name, item);
        else selected.delete(item.skill.name);
        updateSelection();
      };
      const name = document.createElement("span");
      name.textContent = item.skill.name;
      name.title = item.skill.name;
      const source = document.createElement("small");
      source.textContent = sourceName(item);
      source.title = [source.textContent, item.summary].filter(Boolean).join(" · ");
      row.append(workspaceSkillNumber(item.index), input, name, source);
      return row;
    }));
    if (!visible.length) list.textContent = t(entries.length ? "No matching skills." : "No workspace skills installed.");
    get("[data-picker-pages]").hidden = pages < 2;
    get("[data-picker-total]").textContent = `${page + 1} / ${pages}`;
    get("[data-picker-previous]").disabled = page === 0;
    get("[data-picker-next]").disabled = page + 1 === pages;
    updateSelection();
  }
  async function install({skill}) {
    const result = await center({operation:"apply", workspace_id:workspaceId, provider:provider.value,
      name:skill.name, source:"wincmux:" + skill.name, folder:"", revision:skill.release.revision});
    if (!result.ok) {
      const failures = result.targets?.filter(item => !item.ok)
        .map(item => window.wincmuxSkillTargets.label(item.provider) + " · " + t(item.error));
      throw Error(failures?.join(" / ") || t("Skill could not be installed."));
    }
    return true;
  }
  async function share(item, decision = {}) {
    const result = await center({
      operation:"share-installed", workspace_id:workspaceId, agent:item.agent,
      name:item.skill.name, revision:item.skill.release?.revision, ...decision
    });
    if (result.shared) {
      conflicts.delete(item.skill.name);
      return true;
    }
    if (!result.changes) throw Error(t("The skill changed. Check the shared library comparison again."));
    conflicts.set(item.skill.name, {item, result});
    return false;
  }
  function reportResult(message, error = false) {
    renderConflicts();
    updateSelection();
    if (!conflicts.size && !selected.size) modal.close();
    status(message, error);
    if (modal.open) get("[data-picker-feedback]").scrollIntoView({block:"nearest"});
  }
  function renderConflicts() {
    get("[data-picker-conflicts]").replaceChildren(...[...conflicts.values()].map(({item, result}) => {
      const details = document.createElement("details");
      const label = document.createElement("summary");
      label.textContent = item.skill.name + " · " + sourceName(item) + " · " + t("Review changes before updating the shared copy.");
      const changes = document.createElement("div");
      showChanges(changes, result.changes);
      const update = document.createElement("button");
      update.type = "button";
      update.textContent = t("Update shared copy");
      update.onclick = () => work(async () => {
        target.disabled = reload.disabled = true;
        let updated;
        try {
          updated = await share(item, {library_previous:result.previous, library_incoming:result.incoming});
          if (updated) await library();
        } finally {
          target.disabled = reload.disabled = false;
        }
        reportResult(updated ? "Skill saved to the WinCMux library." : "Review changes before updating the shared copy.");
      });
      details.append(label, changes, update);
      return details;
    }));
  }
  function close() {
    loadId++;
    modal.close();
  }
  get("[data-picker-close]").onclick = () => { if (!busy()) close(); };
  modal.addEventListener("cancel", event => { if (busy()) event.preventDefault(); });
  function focusNextAvailable(trigger, selectors) {
    if (!trigger?.disabled) return;
    const active = document.activeElement;
    if (active && active !== trigger && active !== document.body && !active.disabled) return;
    for (const selector of selectors) {
      const next = get(selector);
      if (next && !next.disabled && !next.hidden && !next.closest?.("[hidden]")) {
        next.focus();
        return;
      }
    }
  }
  search.oninput = () => { page = 0; render(); };
  for (const [button, direction] of [["previous", -1], ["next", 1]]) {
    const control = get(`[data-picker-${button}]`);
    control.onclick = () => {
      page += direction;
      render();
      focusNextAvailable(control, ["[data-picker-pages]:not([hidden]) button:not(:disabled)", "[data-picker-search]", "[data-picker-page-select]", "[data-picker-clear]"]);
    };
  }
  const pageSelectButton = get("[data-picker-page-select]");
  pageSelectButton.onclick = () => {
    for (const item of visible) if (!selected.has(item.skill.name)) selected.set(item.skill.name, item);
    updateSelection();
    focusNextAvailable(pageSelectButton, ["[data-picker-clear]", "[data-picker-save]", "[data-picker-search]"]);
  };
  const clearButton = get("[data-picker-clear]");
  clearButton.onclick = () => {
    selected.clear();
    updateSelection();
    focusNextAvailable(clearButton, ["[data-picker-page-select]", "[data-picker-search]"]);
  };
  modal.querySelector("form").onsubmit = event => {
    event.preventDefault();
    if (!selected.size || !workspaceId || target.value !== workspaceId) return;
    void work(async () => {
      const items = [...selected.values()];
      let saved = 0;
      const errors = [];
      const fields = get("fieldset"), submit = get("[data-picker-save]");
      fields.disabled = submit.disabled = target.disabled = provider.disabled = reload.disabled = true;
      try {
        for (const item of items) {
          try {
            if (installation ? await install(item) : await share(item)) saved++;
            selected.delete(item.skill.name);
          } catch (error) {
            errors.push(item.skill.name + " · " + t(String(error?.message ?? error)));
          }
        }
        if (installation) await applied(workspaceId);
        else if (saved) await library();
      } finally {
        fields.disabled = target.disabled = provider.disabled = reload.disabled = false;
        updateSelection();
      }
      const summary = installation && saved === 1 && items.length === 1 ? t("Workspace skill imported.") :
        t(installation ? "Skills registered" : "Skills saved to the library") + " " + saved + " / " + items.length;
      const review = conflicts.size ? t("Shared copies to review") + " " + conflicts.size : "";
      reportResult([summary, review, ...errors].filter(Boolean).join(" · "), errors.length > 0);
    });
  };
  async function load() {
    const id = ++loadId;
    modal.removeAttribute("aria-busy");
    workspaceId = target.value;
    target.title = target.selectedOptions[0]?.textContent || "";
    selected.clear();
    conflicts.clear();
    renderConflicts();
    search.value = "";
    page = 0;
    entries = visible = [];
    list.replaceChildren();
    updateSelection();
    const fields = get("fieldset");
    fields.hidden = true;
    reload.disabled = !workspaceId;
    if (!workspaceId) { status(installation ? "Select a workspace first." : "Select a workspace to see its skills."); return; }
    status("Working with workspace skills…");
    modal.setAttribute("aria-busy", "true");
    try {
      const {items} = installation || await center({operation:"list", workspace_id:workspaceId, include_descriptions:true});
      if (!modal.open || id !== loadId) return;
      entries = [...items].sort((a,b) => a.skill.name.localeCompare(b.skill.name,window.wincmuxI18n.language,{numeric:true}))
        .map((item,index) => ({...item, index, search:[item.skill.name, sourceName(item), item.summary]
          .filter(Boolean).join(" ").normalize().toLocaleLowerCase()}));
      if (installation) {
        const item = entries.find(item => item.skill.name === installation.skill.name);
        if (item) {
          selected.set(item.skill.name,item);
          page = Math.floor(item.index / pageSize);
        }
      }
      fields.hidden = false;
      status("");
      render();
    } catch (error) {
      if (modal.open && id === loadId) status(error,true);
    } finally {
      if (id === loadId) modal.removeAttribute("aria-busy");
    }
  }
  target.onchange = reload.onclick = () => { if (!busy()) void load(); };
  return {
    get open() { return modal.open; },
    close,
    setTargets(items) {
      target.replaceChildren(new Option(t("Select a workspace first."), ""),
        ...items.map(({id,name,path}) => new Option(name.endsWith(" · "+path) ? name : name+" · "+path,id)));
    },
    show(id, plan = null) {
      installation = plan;
      target.value = id || "";
      if (target.selectedIndex < 0) target.selectedIndex = 0;
      window.wincmuxSkillTargets.fill(provider);
      provider.value = window.wincmuxSkillTargets.list().some(item => item.id === "claude") ? "claude" : provider.options[0].value;
      get("[data-picker-agent]").hidden = !plan;
      get("[data-other-sources]").hidden = get("[data-picker-hint]").hidden = reload.hidden = !!plan;
      get("#workspaceSkillPickerTitle").textContent = t(plan ? "Install in workspace" : "Add to shared library");
      get("[data-target-label]").textContent = t(plan ? "Target workspace" : "Source workspace");
      get("[data-picker-save]").textContent = t(plan ? "Install selected skills" : "Save selected skills");
      search.placeholder = t(plan ? "Search the skill library" : "Search installed skills");
      search.setAttribute("aria-label", search.placeholder);
      modal.showModal();
      void load();
      target.focus();
    }
  };
};
