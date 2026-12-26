"use strict";

function workspaceSkillNumber(index, tag = "b") {
  const number = document.createElement(tag);
  number.className = "workspace-skill-number";
  number.textContent = String(index + 1);
  return number;
}

function workspaceSkillCommandProvider(input) {
  const [runner, tool, action, address, ...options] = input.trim().split(/\s+/);
  if (runner !== "npx" || tool !== "skills" || action !== "add" || !address) return "";
  const agents = new Set();
  for (let index = 0; index < options.length; index += 1) {
    const flag = options[index];
    if (flag === "-g" || flag === "--global") continue;
    const value = options[++index]?.replace(/^['"]+|['"]+$/g, "");
    if (flag === "--skill" || flag === "-s") continue;
    if (flag !== "-a" && flag !== "--agent") return "";
    const agent = window.wincmuxSkillTargets.npxAgent(value);
    if (!agent) return "";
    agents.add(agent);
  }
  // Only the legacy Claude+Codex pair is a valid multi-target; other mixes are not supported.
  if (agents.size === 2) return agents.has("claude") && agents.has("codex") ? "both" : "";
  return agents.size > 2 ? "" : agents.values().next().value || "";
}

window.wincmuxWorkspaceSkills = {
  bind(trigger, workspace) {
    const dialog = document.createElement("dialog");
    trigger.insertAdjacentHTML("afterbegin", paneIcon.skills);
    dialog.id = "workspaceSkillsDialog";
    dialog.className = "workspace-skills-dialog";
    dialog.setAttribute("aria-labelledby", "workspaceSkillsTitle");
    dialog.innerHTML = `
      <header class="workspace-skills-header"><div><h2 id="workspaceSkillsTitle">Workspace skills</h2><p data-project></p></div>
        <button type="button" data-close aria-label="Close" data-dismiss-icon title="Close">${paneIcon.close}</button></header>
      <p data-status role="status"></p>
      <dialog data-size-dialog class="workspace-skill-subdialog" aria-labelledby="skillSizeTitle">
        <header class="workspace-skills-header"><h2 id="skillSizeTitle">Review large skills</h2></header>
        <div class="workspace-skill-subdialog-body">
          <p>Confirmation is required for a skill over 4.19 MB or a file over 0.52 MB.</p>
          <table class="workspace-skill-size-table">
            <thead><tr><th scope="col">No.</th><th scope="col">Skill name</th><th scope="col">Largest file</th><th scope="col">Skill size</th></tr></thead>
            <tbody data-size-items></tbody>
          </table>
        </div>
        <form method="dialog" class="workspace-skill-size-actions">
          <strong data-size-total></strong>
          <button value="cancel" autofocus>Cancel</button>
          <button class="workspace-skill-primary" value="approve">Import all files</button>
        </form>
      </dialog>
      <div class="workspace-skills-layout">
      <nav class="workspace-skills-nav" aria-label="Workspace skills">
        <button type="button" data-skill-view="installed" aria-controls="workspaceSkillsInstalled" aria-pressed="true">Installed skills</button>
        <button type="button" data-skill-view="builtins" aria-controls="workspaceSkillsBuiltins" aria-pressed="false">Built-in skills</button>
        <button type="button" data-skill-view="library" aria-controls="workspaceSkillsLibrary" aria-pressed="false">Skill library</button>
        <button type="button" data-skill-view="groups" aria-controls="workspaceSkillsGroups" aria-pressed="false">Skill groups</button>
        <button type="button" data-skill-view="candidates" aria-controls="workspaceSkillsImport" aria-pressed="false">Import skills</button>
      </nav>
      <div class="workspace-skills-content">
      <section id="workspaceSkillsBuiltins" data-skill-panel="builtins" hidden>
        <p>Quick requests work without installation. Register individual shortcuts in this project if needed. Restart the agent if a shortcut is missing.</p>
        <p>Registration writes files into the project. Other environments sharing this folder can see them.</p>
        <label>Agent <select data-builtin-provider></select></label>
        <div data-builtin-list></div>
      </section>
      <section id="workspaceSkillsImport" data-skill-panel="candidates" hidden>
      <form class="workspace-skills-source">
        <label><span>Skill source</span><input data-source required maxlength="1000" autocomplete="off" spellcheck="false" aria-describedby="workspaceSkillSourceHelp" placeholder="https://github.com/owner/repo"></label>
        <label data-provider-field hidden><span>Install for</span><select data-provider aria-describedby="workspaceSkillAgentHint"></select></label>
        <button type="submit">Find skills</button>
      </form>
      <p id="workspaceSkillAgentHint" data-agent-hint class="workspace-skill-hint" hidden>The command specifies the agent. Edit or remove -a to change the target.</p>
      <p id="workspaceSkillSourceHelp" class="workspace-skill-hint">GitHub URL, npm package, or npx skills add command.</p>
      <div class="workspace-skill-import-options">
        <label><span>Add to</span> <select data-import-destination><option value="library">Shared library only</option><option value="workspace">This workspace only</option><option value="both">Workspace and shared library</option></select></label>
        <button type="button" data-install-help aria-haspopup="dialog" aria-controls="workspaceSkillInstallHelp">Installation help</button>
        <button type="button" data-github-manage aria-haspopup="dialog" aria-controls="workspaceSkillConnections">Manage connections</button>
      </div>
      <dialog id="workspaceSkillInstallHelp" class="workspace-skill-subdialog" aria-labelledby="workspaceSkillInstallHelpTitle">
        <header class="workspace-skills-header"><h2 id="workspaceSkillInstallHelpTitle">Installation help</h2>
          <button type="button" data-close-install-help aria-label="Close" data-dismiss-icon title="Close">${paneIcon.close}</button></header>
        <div class="workspace-skill-subdialog-body">
      <details class="workspace-skill-guide"><summary>Installation examples</summary>
      <div class="workspace-skill-examples" role="group" aria-label="Skill source examples">
        <button type="button" data-source-example="npx skills add vercel-labs/agent-skills --skill '*' -a codex">All Vercel skills</button>
        <button type="button" data-source-example="npx skills add https://github.com/anthropics/skills/tree/main/skills --skill '*' -a claude-code">Anthropic skills folder</button>
        <button type="button" data-source-example="npx skills add vercel-labs/agent-skills --skill web-design-guidelines -a codex">Vercel Web Design Guidelines</button>
        <button type="button" data-source-example="npm:@arcjet/skills">Arcjet npm package</button>
      </div>
        <p>Use a repository URL for the whole collection. Use a GitHub folder URL to limit the collection to a group.</p>
        <p>In a pasted npx command, --skill '*' selects all skills and --skill NAME selects one. Use -a codex, -a claude-code, or -a cursor to select the agent.</p>
         <p>After finding skills, use Add to to choose where they go. Shared library only saves skills for later use. This workspace only installs them for the selected agent. Workspace and shared library does both. To install globally from a terminal, add -g to the npx command.</p>
      </details>
      <details class="workspace-skill-guide" data-own-skill-guide><summary>Register your own skill</summary>
        <p>In the shared library, select Add skill and Write a skill. Save it, then register it for Claude Code, Codex, or both.</p>
        <p>For a published skill, put SKILL.md in its own folder, then paste your repository URL or that folder URL. Include a name and description at the top of SKILL.md.</p>
        <p><code>https://github.com/YOUR-ACCOUNT/YOUR-REPO/tree/main/skills/my-skill</code></p>
        <p>For private repositories, connect GitHub in Manage connections before finding skills.</p>
      </details>
      <details><summary>Using npx from the terminal</summary><p>WinCMux imports skills without npx. For terminal use, install Node.js LTS and reopen the terminal.</p>
        <p>Update checks follow the original source. A fixed version or commit stays pinned.</p>
        <pre>npx --version
winget install --id OpenJS.NodeJS.LTS -e</pre>
        <button type="button" data-node>Node.js downloads</button>
      </details>
      </div>
      </dialog>
      <dialog id="workspaceSkillConnections" class="workspace-skill-subdialog" aria-labelledby="workspaceSkillConnectionsTitle">
        <header class="workspace-skills-header"><h2 id="workspaceSkillConnectionsTitle">Manage connections</h2>
          <button type="button" data-close-connections aria-label="Close" data-dismiss-icon title="Close">${paneIcon.close}</button></header>
        <div class="workspace-skill-github workspace-skill-subdialog-body">
        <h3>GitHub authentication</h3>
        <p>Public repositories work without sign-in. For a private repository, connect GitHub on this Windows PC.</p>
        <p data-github-status role="status"></p>
        <div class="workspace-skill-actions workspace-skill-auth-actions">
          <button type="button" data-github-cli>Use GitHub CLI sign-in</button>
          <button type="button" data-github-create>Create a GitHub token</button>
          <button type="button" data-github-remove hidden>Disconnect GitHub</button>
        </div>
        <p>For browser sign-in through GitHub CLI, run this on Windows, then select Use GitHub CLI sign-in.</p>
        <pre>gh auth login --hostname github.com --web</pre>
        <p>For a fine-grained token, select the repository and grant Contents read access. WinCMux stores the token in Windows Credential Manager.</p>
        <form data-github-auth-form>
          <label><span>GitHub access token</span><input type="password" data-github-token required maxlength="512" autocomplete="off"></label>
          <button type="submit">Verify and save token</button>
        </form>
        <p data-connection-feedback role="status"></p>
        </div>
      </dialog>
      <div data-found hidden>
        <div class="workspace-skill-results-header"><div><h3>Skills from this source</h3><small data-release></small></div><div data-bulk class="workspace-skill-actions"></div></div>
        <div data-candidates></div>
      </div>
      </section>
      <section id="workspaceSkillsLibrary" data-skill-panel="library" hidden>
        <button type="button" class="workspace-skill-primary workspace-skill-add-button" data-add-skill aria-haspopup="dialog" aria-controls="workspaceSkillAdd">${paneIcon.add}<span>Add skill</span></button>
        <dialog data-author class="workspace-skill-subdialog" aria-labelledby="workspaceSkillAuthorTitle">
          <header class="workspace-skills-header"><h2 id="workspaceSkillAuthorTitle">Write a skill</h2>
            <button type="button" data-close-author aria-label="Close" data-dismiss-icon title="Close">${paneIcon.close}</button></header>
          <form data-library-form class="workspace-skill-subdialog-body">
            <label><span>Skill name</span><input name="skillName" required maxlength="64" placeholder="review-checklist"></label>
            <label><span>Skill description</span><input name="description" required maxlength="300"></label>
            <label><span>Skill instructions</span><textarea name="instructions" required rows="5"></textarea></label>
            <div class="workspace-skill-library-editor-actions">
              <button type="submit">Save to library</button><button type="button" data-cancel-author>Cancel</button>
            </div>
            <p data-author-feedback role="status"></p>
          </form>
        </dialog>
        <div data-library></div>
      </section>
      <section id="workspaceSkillsInstalled" data-skill-panel="installed">
        <div data-installed></div>
      </section>
      <section id="workspaceSkillsGroups" data-skill-panel="groups" hidden></section>
      </div>
      </div>
        <dialog class="workspace-skill-subdialog" data-skill-document aria-labelledby="workspaceSkillDocumentTitle">
          <header class="workspace-skills-header"><div><h2 id="workspaceSkillDocumentTitle" data-i18n-ignore></h2><small data-document-path></small></div>
            <button type="button" data-close-document aria-label="Close" data-dismiss-icon title="Close">${paneIcon.close}</button></header>
          <div class="workspace-skill-subdialog-body" data-document-scroll>
            <div data-document-info></div>
            <div data-document-content></div>
          </div>
        </dialog>
      <footer class="workspace-skills-feedback">
        <div data-confirm hidden role="group" aria-labelledby="workspaceSkillRemovalPrompt">
          <p id="workspaceSkillRemovalPrompt" data-confirm-prompt></p>
          <button type="button" data-confirm-cancel>Cancel</button>
          <button type="button" data-confirm-remove>Move to recovery folder</button>
        </div>
      </footer>`;
    document.body.append(dialog);
    const get = selector => dialog.querySelector(selector);
    const t = key => window.wincmuxI18n.t(key);
    const source = get("[data-source]"), provider = get("[data-provider]");
    const destination = get("[data-import-destination]");
    const libraryForm = get("[data-library-form]");
    const author = get("[data-author]");
    const addSkill = get("[data-add-skill]");
    const githubToken = get("[data-github-token]");
    const connections = get("#workspaceSkillConnections");
    const installHelp = get("#workspaceSkillInstallHelp");
    get("[data-install-help]").onclick = () => {
      if (busy || removal) return;
      status("");
      installHelp.showModal();
    };
    get("[data-close-install-help]").onclick = () => installHelp.close();
    const documentViewer = get("[data-skill-document]");
    let libraryRecords = new Map();
    const center = params => window.__TAURI__.core.invoke("workspace_skill_center", { params });
    const views = [...dialog.querySelectorAll("[data-skill-view]")];
    const groupUI = window.wincmuxSkillGroups(dialog, {
      center, work, status, library, showView, rowIcon, readLibraryDocument, confirmSize, findSource,
      applied: id => id === current?.key ? installed() : undefined
    });
    const installedPicker = window.wincmuxSkillPicker(dialog, {
      center, work, status, library, showChanges, rowIcon,
      applied: id => id === current?.key ? installed() : undefined
    });
    window.wincmuxSkillTargets.fill(provider);
    let current, busy = false, editingRevision, removal, manualProvider = provider.value, detailId = 0;
    const skillDetails = new WeakMap();

    function showView(name) {
      status("");
      window.wincmuxToast.clear(dialog);
      for (const view of views) {
        const active = view.dataset.skillView === name;
        view.setAttribute("aria-pressed", String(active));
        get("#" + view.getAttribute("aria-controls")).hidden = !active;
      }
      get(".workspace-skills-content").scrollTop = 0;
      if (name === "installed") installedList.updateLayout();
      if (name === "groups") void groupUI.loadInventory();
    }
    function findSource(input) {
      destination.value = "library";
      showView("candidates");
      source.value = input;
      source.dispatchEvent(new Event("input"));
      syncImportDestination();
      source.focus();
      source.form.requestSubmit();
    }
    for (const view of views) {
      view.addEventListener("click", () => {
        if (busy || removal || view.getAttribute("aria-pressed") === "true") return;
        showView(view.dataset.skillView);
        if (view.dataset.skillView === "candidates") source.focus();
      });
    }
    function button(label, run) {
      const node = document.createElement("button");
      node.type = "button";
      node.textContent = t(label);
      if (label === "Import skill" || label === "Apply update") node.className = "workspace-skill-primary";
      if (label === "Remove from workspace" || label === "Delete from library") node.className = "workspace-skill-remove";
      node.addEventListener("click", run);
      return node;
    }
    function rowIcon(node, icon, {skill, detail} = {}) {
      const action = window.wincmuxI18n.t(node.textContent, "en");
      const label = t(skill ? action + " · " + skill : action);
      node.setAttribute("aria-label", label);
      node.title = detail ? label + " · " + detail : label;
      node.classList.add("workspace-skill-row-icon");
      node.innerHTML = icon;
      return node;
    }
    function status(message, error = false) {
      const node = get(connections.open ? "[data-connection-feedback]" : author.open ? "[data-author-feedback]" :
        installedPicker.open ? "[data-picker-feedback]" : "[data-status]");
      node.textContent = t(String(message?.message ?? message));
      node.classList.toggle("error", error);
    }
    function showGithubAuth({connected, login}) {
      get("[data-github-status]").textContent = t(connected ? "GitHub credential saved" : "GitHub is not connected") + (login ? " · " + login : "");
      get("[data-github-remove]").hidden = !connected;
    }
    get("[data-github-manage]").onclick = () => {
      if (busy) return;
      status("");
      connections.showModal();
      void work(async () => {
        showGithubAuth(await request({ operation:"github-auth-status" }));
        status("");
      });
    };
    get("[data-close-connections]").onclick = () => { if (!busy) connections.close(); };
    connections.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
    connections.addEventListener("close", () => { githubToken.value = ""; });
    get("[data-close-document]").onclick = () => documentViewer.close();
    get("[data-github-auth-form]").onsubmit = event => {
      event.preventDefault();
      void work(async () => {
        const token = githubToken.value;
        githubToken.value = "";
        showGithubAuth(await request({ operation:"github-auth-token", token }));
        status("GitHub authentication verified.");
      });
    };
    get("[data-github-cli]").onclick = () => work(async () => {
      showGithubAuth(await request({ operation:"github-auth-cli" }));
      status("GitHub authentication verified.");
    });
    get("[data-github-remove]").onclick = () => work(async () => {
      showGithubAuth(await request({ operation:"github-auth-remove" }));
      status("GitHub credential removed.");
    });
    get("[data-github-create]").onclick = () => window.__TAURI__.core.invoke("open_terminal_url",
      {url:"https://github.com/settings/personal-access-tokens/new"}).catch(error => status(error, true));
    function syncProvider(requestedAgent = workspaceSkillCommandProvider(source.value)) {
      if (!provider.options.length) window.wincmuxSkillTargets.fill(provider);
      provider.value = requestedAgent || manualProvider;
      provider.disabled = Boolean(requestedAgent);
      get("[data-agent-hint]").hidden = !requestedAgent || destination.value === "library";
    }
    function syncImportDestination() {
      const libraryOnly = destination.value === "library";
      get("[data-provider-field]").hidden = libraryOnly;
      get("[data-agent-hint]").hidden = libraryOnly || !provider.disabled;
      for (const action of dialog.querySelectorAll("[data-import-one]")) {
        action.textContent = t(libraryOnly ? "Save to library" : "Import skill");
      }
      const batch = get("[data-apply-all]");
      if (batch) batch.textContent = t(libraryOnly ? "Save all found skills" : "Install all found skills") + " (" + batch.dataset.applyAll + ")";
    }
    destination.onchange = syncImportDestination;
    provider.addEventListener("change", () => {
      if (!provider.disabled) manualProvider = provider.value;
    });
    source.addEventListener("input", () => {
      get("[data-found]").hidden = true;
      syncProvider();
    });
    for (const example of dialog.querySelectorAll("[data-source-example]")) {
      example.title = example.dataset.sourceExample;
      example.onclick = () => {
        if (busy) return;
        if (installHelp.open) installHelp.close();
        source.value = example.dataset.sourceExample;
        source.dispatchEvent(new Event("input"));
        source.focus();
        source.setSelectionRange(0, 0);
      };
    }
    function revisionLabel(revision) {
      return /^[a-f\d]{40,64}$/i.test(revision) ? revision.slice(0, 12) : revision;
    }
    function releaseText(release) {
      const parts = [revisionLabel(release.revision)];
      if (release.published && !Number.isNaN(Date.parse(release.published))) {
        parts.push(new Date(release.published).toLocaleDateString(window.wincmuxI18n.language));
      }
      return parts.join(" · ");
    }
    function ensure() {
      if ((workspace()?.key ?? null) !== (current?.key ?? null)) throw Error(t("The workspace changed. Reopen workspace skills."));
    }
    function sizeLabel(bytes) {
      if (bytes == null) return "";
      return bytes > 0 && bytes < 10000 ? "< 0.01 MB" : (bytes / 1000000).toFixed(2) + " MB";
    }
    async function confirmSize(items) {
      if (!items.some(item => item.requires_confirmation)) return {};
      const prompt = get("[data-size-dialog]");
      const total = items.reduce((sum, item) => sum + item.bytes, 0);
      get("[data-size-total]").textContent = t("Total") + " · " + sizeLabel(total);
      const rows = items.map((item, index) => {
        const line = document.createElement("tr");
        line.append(workspaceSkillNumber(item.listIndex ?? index, "td"));
        line.insertCell().textContent = item.name;
        const file = line.insertCell();
        file.textContent = sizeLabel(item.largest_file);
        const size = line.insertCell();
        size.textContent = sizeLabel(item.bytes);
        if (item.requires_confirmation) {
          line.classList.add("large");
          file.classList.toggle("over", item.confirm_file);
          size.classList.toggle("over", item.confirm_skill);
        }
        return line;
      });
      get("[data-size-items]").replaceChildren(...rows);
      prompt.querySelector(".workspace-skill-subdialog-body").scrollTop = 0;
      prompt.returnValue = "";
      await new Promise(resolve => {
        prompt.addEventListener("close", resolve, { once:true });
        prompt.showModal();
      });
      if (prompt.returnValue !== "approve") { status(""); return null; }
      ensure();
      return { approved_bytes:total };
    }
    async function request(params) {
      ensure();
      const result = await (current ? current.request(params) : center(params));
      ensure();
      return result;
    }
    async function work(run, { announce = true } = {}) {
      if (busy || removal) return;
      busy = true;
      dialog.setAttribute("aria-busy", "true");
      if (announce) status("Working with workspace skills…");
      try { await run(); }
      catch (error) { status(error, true); }
      finally {
        busy = false;
        dialog.removeAttribute("aria-busy");
      }
    }
    async function importSkill(params) {
      const result = await request({ operation:"apply", ...params });
      await installed();
      if (result.sharing?.shared) await library();
      const shared = result.sharing?.shared ? t("Available in the shared skill library.")
        : result.sharing ? t(result.sharing.error || "A different skill with this name already exists in the shared library.") : "";
      if (result.ok) {
        status([t("Workspace skill imported."), shared].filter(Boolean).join(" "), result.sharing?.shared === false);
        return;
      }
      const details = result.targets.map(target => {
        const agent = window.wincmuxSkillTargets.label(target.provider);
        return agent + " · " + t(target.ok ? "Workspace skill imported." : target.error);
      });
      status([...details, shared].filter(Boolean).join(" / "), true);
    }
    function row(name, detail) {
      const article = document.createElement("article");
      const text = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = name;
      const subtitle = document.createElement("small");
      subtitle.textContent = detail;
      subtitle.title = detail;
      text.append(title, subtitle);
      article.append(text);
      return article;
    }
    const skillAgents = new Proxy({}, {
      get: (_, id) => typeof id === "string" ? window.wincmuxSkillTargets.label(id) : undefined,
      ownKeys: () => window.wincmuxSkillTargets.list().map(item => item.id),
      getOwnPropertyDescriptor: () => ({ enumerable:true, configurable:true }),
    });
    function dateCell(row, value) {
      const cell = row.insertCell();
      cell.className = "workspace-skill-date";
      if (!value || Number.isNaN(Date.parse(value))) {
        cell.textContent = "—";
        cell.title = t("Date unavailable");
        return;
      }
      const date = new Date(value);
      const time = document.createElement("time");
      time.dateTime = value;
      time.textContent = date.toLocaleDateString("sv-SE");
      time.title = date.toLocaleString(window.wincmuxI18n.language);
      cell.append(time);
    }
    function installedTable(list, entries, grouped) {
      const viewport = document.createElement("div");
      viewport.className = "workspace-skill-table-scroll";
      const table = document.createElement("table");
      table.className = "workspace-skill-table";
      table.setAttribute("aria-label", t("Installed skills"));
      const header = table.createTHead().insertRow();
      for (const label of ["No.", "Skill name", "Source", "Version", "Source or creation date", "First installed", "Last updated", "Actions"]) {
        const heading = document.createElement("th");
        heading.scope = "col";
        heading.textContent = t(label);
        header.append(heading);
      }
      let body, lastAgent;
      for (const {agent, row} of entries) {
        if (!body || (grouped && agent !== lastAgent)) {
          body = table.createTBody();
          if (grouped) {
            const heading = document.createElement("th");
            heading.scope = "rowgroup";
            heading.colSpan = header.cells.length;
            heading.className = "workspace-skill-agent-heading";
            heading.textContent = skillAgents[agent];
            body.insertRow().append(heading);
          }
          lastAgent = agent;
        }
        const detail = skillDetails.get(row);
        detail.firstElementChild.colSpan = header.cells.length;
        body.append(row, detail);
      }
      viewport.append(table);
      list.append(viewport);
    }
    function pagedList(attribute, searchLabel, emptyMessage, grouped = false) {
      const list = get(`[${attribute}]`);
      const controls = document.createElement("div");
      controls.className = "workspace-skill-list-controls";
      const tools = document.createElement("div");
      tools.className = "workspace-skill-list-tools";
      tools.innerHTML = `
        <input type="search" data-skill-search maxlength="200">
        <label><span>Per page</span> <select data-skill-page-size>
          <option value="10">10</option><option value="20">20</option><option value="50">50</option>
        </select></label>`;
      const search = tools.querySelector("input");
      search.placeholder = searchLabel;
      search.setAttribute("aria-label", searchLabel);
      const size = tools.querySelector("select");
      const isLibrary = attribute === "data-library";
      let groupFilter, groupLabel, groupOptions = [], knownGroups = new Set();
      if (isLibrary) {
        groupLabel = document.createElement("label");
        groupLabel.className = "workspace-skill-library-group";
        const text = document.createElement("span");
        text.textContent = "Group";
        groupFilter = document.createElement("select");
        groupFilter.dataset.libraryGroupFilter = "";
        groupLabel.append(text, groupFilter);
        size.closest("label").before(groupLabel);
      }
      const pager = document.createElement("div");
      pager.className = "workspace-skill-pager";
      const count = document.createElement("output");
      count.setAttribute("aria-label", "Visible skills");
      const pagePicker = document.createElement("select");
      pagePicker.setAttribute("aria-label", "Go to page");
      pagePicker.dataset.skillPagePicker = "";
      let entries = [], page = 1, activeAgent = "";
      function scrollToList() {
        const viewport = get(".workspace-skills-content");
        viewport.scrollTop += list.getBoundingClientRect().top - viewport.getBoundingClientRect().top - controls.offsetHeight;
      }
      function goToPage(nextPage, trigger) {
        page = nextPage;
        render();
        scrollToList();
        if (trigger?.disabled) pagePicker.focus({preventScroll:true});
      }
      const previous = button("Previous page", event => goToPage(page - 1, event.currentTarget));
      const next = button("Next page", event => goToPage(page + 1, event.currentTarget));
      pagePicker.addEventListener("change", () => goToPage(Number(pagePicker.value)));
      previous.dataset.skillPrevious = "";
      next.dataset.skillNext = "";
      pager.append(count, previous, pagePicker, next);
      const filters = {};
      if (grouped) {
        const group = document.createElement("div");
        group.className = "workspace-skill-agent-filters";
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", "Filter by agent");
        for (const [agent, name] of [["", "All"], ...Object.entries(skillAgents)]) {
          const filter = button(name, () => {
            activeAgent = agent;
            page = 1;
            render();
            scrollToList();
          });
          filter.dataset.skillAgentFilter = agent || "all";
          const label = document.createElement("span");
          const total = document.createElement("span");
          total.className = "workspace-skill-agent-total";
          label.textContent = name;
          filter.replaceChildren(label, total);
          filters[agent] = {filter, total};
          group.append(filter);
        }
        controls.append(group);
      }
      if (attribute === "data-library") tools.append(addSkill);
      controls.append(tools, pager);
      list.before(controls);

      function layoutInstalledTable() {
        const table = list.querySelector(".workspace-skill-table");
        // Measure controls: same content width as the list, without tracking table height
        // changes that would retrigger ResizeObserver after colspan/compact updates.
        if (!table || !controls.clientWidth) return;
        const compact = controls.clientWidth < 650;
        const offset = `${controls.offsetHeight}px`;
        const span = compact ? 3 : table.tHead.rows[0].cells.length;
        if (table.hasAttribute("data-compact") !== compact) table.toggleAttribute("data-compact", compact);
        if (table.style.getPropertyValue("--skill-heading-offset") !== offset) {
          table.style.setProperty("--skill-heading-offset", offset);
        }
        for (const cell of table.querySelectorAll(".workspace-skill-agent-heading, .workspace-skill-detail > td")) {
          if (cell.colSpan !== span) cell.colSpan = span;
        }
      }
      if (grouped) {
        const layout = new ResizeObserver(layoutInstalledTable);
        // The table is outside the observed controls, so resizing its columns cannot resize their height.
        layout.observe(controls, { box: "border-box" });
      }
      function render() {
        const query = search.value.normalize().toLocaleLowerCase().trim();
        const terms = query.split(/\s+/).filter(Boolean);
        const exact = /^\d+$/.test(query) && entries[Number(query) - 1];
        const group = groupFilter?.value || "";
        const inGroup = entry => !group || (group === "ungrouped"
          ? !entry.groups.some(id => knownGroups.has(id)) : entry.groups.includes(group.slice(6)));
        const matches = entries.filter(entry => (!activeAgent || activeAgent === entry.agent) && inGroup(entry)
          && (exact ? entry === exact : terms.every(term => entry.search.includes(term))));
        const pageSize = Number(size.value);
        const pages = Math.max(1, Math.ceil(matches.length / pageSize));
        page = Math.min(Math.max(page, 1), pages);
        const offset = (page - 1) * pageSize;
        list.replaceChildren();
        const visible = matches.slice(offset, offset + pageSize);
        if (grouped && visible.length) installedTable(list, visible, !activeAgent);
        else list.append(...visible.map(entry => entry.row));
        const empty = !entries.length && !query;
        controls.hidden = empty && attribute !== "data-library";
        if (isLibrary) {
          search.hidden = size.closest("label").hidden = empty;
          groupLabel.hidden = empty || !groupOptions.length;
        }
        if (grouped) {
          for (const [agent, {filter, total}] of Object.entries(filters)) {
            filter.setAttribute("aria-pressed", String(agent === activeAgent));
            total.textContent = agent ? entries.filter(entry => entry.agent === agent).length : entries.length;
          }
        }
        pager.hidden = !matches.length || (attribute === "data-candidates" && pages < 2);
        previous.hidden = next.hidden = pagePicker.hidden = pages < 2;
        previous.disabled = page === 1;
        next.disabled = page === pages;
        if (pagePicker.options.length !== pages) {
          pagePicker.replaceChildren(...Array.from({length:pages}, (_, index) => new Option(`${index + 1} / ${pages}`, index + 1)));
        }
        pagePicker.value = String(page);
        count.textContent = `${offset + 1}–${Math.min(offset + pageSize, matches.length)} / ${matches.length}`;
        if (grouped) layoutInstalledTable();
        if (!matches.length && isLibrary && group && entries.length) groupEmpty(query, group);
        else if (!matches.length) list.textContent = t(query ? "No matching skills." : activeAgent ? "No skills installed for this agent." : emptyMessage);
        if (grouped && !entries.length && !query) {
          const open = button("Open shared skill library", () => {
            showView("library");
            get('[data-skill-view="library"]').focus();
          });
          open.className = "workspace-skill-library-shortcut";
          list.append(open);
        }
      }
      function groupEmpty(query, group) {
        const message = document.createElement("p");
        message.setAttribute("role", "status");
        message.textContent = t(query ? "No skills match this search in the selected group."
          : group === "ungrouped" ? "Every library skill belongs to a group." : "No library skills are in this group.");
        const clear = button(query ? "Clear search and group filter" : "Show all groups", () => {
          if (query) search.value = "";
          groupFilter.value = "";
          page = 1;
          render();
          (query ? search : groupFilter).focus();
        });
        clear.className = "workspace-skill-library-shortcut";
        list.replaceChildren(message, clear);
      }
      function syncGroupFilter() {
        if (!groupFilter) return;
        const selected = groupFilter.value;
        const counts = new Map();
        let ungrouped = 0;
        for (const entry of entries) {
          const ids = new Set(entry.groups.filter(id => knownGroups.has(id)));
          if (!ids.size) ungrouped++;
          for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
        }
        const option = (label, value) => {
          const node = new Option(label, value);
          node.dataset.i18nIgnore = "";
          return node;
        };
        groupFilter.replaceChildren(
          option(`${t("All groups")} (${entries.length})`, ""),
          option(`${t("Ungrouped")} (${ungrouped})`, "ungrouped"),
          ...groupOptions.map(({id, name}) => option(`${name} (${counts.get(id) || 0})`, "group:" + id)));
        const kept = groupOptions.length && [...groupFilter.options].some(node => node.value === selected);
        groupFilter.value = kept ? selected : "";
        if (selected && !kept) page = 1;
      }
      function setGroups(options) {
        groupOptions = options.map(({id, name}) => ({id:String(id), name:String(name)}));
        knownGroups = new Set(groupOptions.map(({id}) => id));
      }
      if (groupFilter) {
        groupFilter.addEventListener("change", () => { page = 1; render(); });
        window.addEventListener("wincmux:languagechange", syncGroupFilter);
      }
      for (const [field, event] of [[search, "input"], [size, "change"]]) {
        field.addEventListener(event, () => { page = 1; render(); });
      }
      search.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing || !/^\d+$/.test(search.value.trim())) return;
        const row = entries[Number(search.value.trim()) - 1]?.row;
        if (!row?.isConnected) return;
        event.preventDefault();
        if (grouped || attribute === "data-library") row.querySelector(".workspace-skill-document-link").click();
        else row.querySelector("button")?.focus();
      });
      function set(rows, reset = false) {
        entries = rows.map(row => ({
          row,
          agent:row.dataset.skillAgent || "",
          groups:JSON.parse(row.dataset.skillGroupIds || "[]").map(String),
          search:(row.dataset.skillSearch || [...row.firstElementChild.children].slice(0, 2)
            .map(field => field.textContent).join(" ")).normalize().toLocaleLowerCase()
        }));
        if (attribute !== "data-candidates") entries.sort((a, b) => a.agent.localeCompare(b.agent) ||
          a.search.localeCompare(b.search, window.wincmuxI18n.language, {numeric:true}));
        entries.forEach(({row}, index) => {
          row.prepend(workspaceSkillNumber(index, grouped ? "td" : "b"));
        });
        if (reset) {
          search.value = "";
          page = 1;
          activeAgent = "";
          if (groupFilter) groupFilter.value = "";
        }
        syncGroupFilter();
        render();
      }
      return { set, setGroups, updateLayout: layoutInstalledTable };
    }
    const candidateList = pagedList("data-candidates", "Search skills from this source", "No skills found.");
    const libraryList = pagedList("data-library", "Search the skill library", "The WinCMux skill library is empty.");
    const installedList = pagedList("data-installed", "Search installed skills", "No workspace skills installed.", true);
    function removeButton(label, prompt, detail, params, refresh) {
      return button(label, event => {
        if (busy || removal) return;
        removal = { trigger:event.currentTarget, params, refresh };
        status("");
        get("[data-confirm-prompt]").textContent = t(prompt) + "\n" + detail;
        get("[data-confirm]").hidden = false;
        get("[data-confirm-cancel]").focus();
      });
    }
    function cancelRemoval() {
      const pending = removal;
      removal = undefined;
      get("[data-confirm]").hidden = true;
      return pending;
    }
    get("[data-confirm-cancel]").onclick = () => cancelRemoval()?.trigger.focus();
    get("[data-confirm-remove]").onclick = () => {
      const pending = cancelRemoval();
      if (!pending) return;
      void work(async () => {
        const { path } = await request(pending.params);
        await pending.refresh();
        status(t("Skill moved to the recovery folder.") + " " + path);
        get('[data-skill-view][aria-pressed="true"]').focus({preventScroll:true});
      });
    };
    function showHistory(container, skill, collapsible = true) {
      if (!skill.history?.length) return;
      const details = document.createElement(collapsible ? "details" : "section");
      details.className = "workspace-skill-history";
      const label = document.createElement(collapsible ? "summary" : "h3");
      label.textContent = t("Update history");
      const events = document.createElement("ol");
      for (const event of skill.history) {
        const item = document.createElement("li");
        const date = new Date(event.applied).toLocaleString(window.wincmuxI18n.language);
        item.textContent = date + " · " + releaseText({ revision:event.from }) + " → " + releaseText({ revision:event.to });
        events.append(item);
      }
      details.append(label, events);
      container.append(details);
    }
    function showChanges(container, changes) {
      const preview = document.createElement("div");
      preview.className = "workspace-skill-changes";
      const title = document.createElement("strong");
      title.textContent = t(changes.length ? "Files changed in this update" : "No file contents changed in this update.");
      preview.append(title);
      if (changes.length) {
        const list = document.createElement("ul");
        const labels = { added:"File added", modified:"File modified", removed:"File removed" };
        for (const change of changes) {
          const item = document.createElement("li");
          item.textContent = t(labels[change.kind]) + " · " + change.path;
          list.append(item);
        }
        preview.append(list);
      }
      container.replaceChildren(preview);
    }
    function updateButton(changes, check, applyUpdate, skill) {
      const checkButton = button("Check for update", () => work(async () => {
        const update = await check();
        if (!update.available) { status("This skill is up to date."); return; }
        showChanges(changes, update.changes);
        const apply = button("Apply update", () => work(async () => {
          const approval = await confirmSize(update.candidate ? [update.candidate] : []);
          if (approval) await applyUpdate(update, approval);
        }));
        rowIcon(apply, paneIcon.save, {skill, detail:releaseText(update.release)});
        checkButton.replaceWith(apply);
        apply.focus();
        status(t("Update available") + " · " + releaseText(update.release));
      }));
      return rowIcon(checkButton, paneIcon.sync, {skill});
    }
    function libraryReset() {
      editingRevision = undefined;
      libraryForm.reset();
      libraryForm.elements.skillName.readOnly = false;
    }
    function closeLibraryEditor() {
      libraryReset();
      if (author.open) author.close();
    }
    function openLibraryEditor(title, field) {
      status("");
      get("#workspaceSkillAuthorTitle").textContent = t(title);
      get("[data-author-feedback]").textContent = "";
      author.showModal();
      field.focus();
    }
    addSkill.onclick = () => {
      if (busy || removal) return;
      status("");
      installedPicker.show(current?.key);
    };
    get("[data-add-author]").onclick = () => {
      if (busy) return;
      installedPicker.close();
      libraryReset();
      openLibraryEditor("Write a skill", libraryForm.elements.skillName);
    };
    get("[data-add-import]").onclick = () => {
      if (busy) return;
      installedPicker.close();
      destination.value = "library";
      syncImportDestination();
      showView("candidates");
      source.focus();
    };
    get("[data-close-author]").onclick = get("[data-cancel-author]").onclick = () => {
      if (busy || removal) return;
      closeLibraryEditor();
      addSkill.focus();
    };
    author.addEventListener("cancel", event => {
      if (busy || removal) event.preventDefault();
      else libraryReset();
    });
    libraryForm.onsubmit = event => {
      event.preventDefault();
      void work(async () => {
        const fields = libraryForm.elements;
        await request({ operation:"library-save", name:fields.skillName.value.trim(),
          description:fields.description.value, instructions:fields.instructions.value, previous:editingRevision });
        closeLibraryEditor();
        await library();
        status("Skill saved to the WinCMux library.");
        addSkill.focus({preventScroll:true});
      });
    };
    async function library() {
      const { items } = await request({ operation:"library-list" });
      libraryRecords = new Map(items.map(item => [item.skill.name, item]));
      groupUI.setSkills(items);
      libraryList.setGroups(groupUI.groupOptions());
      libraryList.set(items.map(({ skill, description, summary, origin, editable, upstream }) => {
        const entry = document.createElement("article");
        const heading = document.createElement("div");
        heading.className = "workspace-skill-library-title";
        heading.append(documentButton(skill.name, () => readLibraryDocument(skill.name)));
        if (origin) {
          const source = rowIcon(button("View skill source", () => readLibraryDocument(skill.name, true)), paneIcon.link, {skill:skill.name});
          source.dataset.skillSource = "";
          source.setAttribute("aria-haspopup", "dialog");
          heading.append(source);
        }
        entry.append(heading);
        const memberships = groupUI.memberships(skill.name);
        const groups = document.createElement("div");
        groups.className = "workspace-skill-memberships";
        const first = document.createElement("span");
        first.textContent = memberships[0] || "—";
        groups.append(first);
        if (memberships.length > 1) {
          const extra = document.createElement("span");
          extra.textContent = "+" + (memberships.length - 1);
          groups.append(extra);
        }
        groups.title = memberships.join(", ");
        groups.setAttribute("aria-label", t("Skill groups") + " · " + (groups.title || "—"));
        const stamp = skill.history?.[0]?.applied || skill.first_installed || skill.installed;
        const date = document.createElement("time");
        if (stamp && !Number.isNaN(Date.parse(stamp))) {
          date.dateTime = stamp;
          date.textContent = new Date(stamp).toLocaleDateString("sv-SE");
          date.title = t(skill.history?.length ? "Last updated" : "First installed") + " · " +
            new Date(stamp).toLocaleString(window.wincmuxI18n.language);
        }
        entry.append(groups, date);
        entry.dataset.skillGroupIds = JSON.stringify(groupUI.membershipIds(skill.name));
        entry.dataset.skillSearch = [skill.name, origin, description, summary, ...memberships,
          releaseText(upstream || skill.release), skill.release.revision, stamp].filter(Boolean).join(" ");
        const actions = document.createElement("div");
        actions.className = "workspace-skill-actions workspace-skill-library-actions";
        const install = rowIcon(button("Install in workspace", () => {
          if (busy || removal) return;
          status("");
          installedPicker.show(current?.key, {skill, items:[...libraryRecords.values()]});
        }), paneIcon.install, {skill:skill.name});
        install.setAttribute("aria-haspopup", "dialog");
        install.dataset.libraryInstall = "";
        actions.append(install);
        if (editable) actions.append(rowIcon(button("Edit library skill", () => work(async () => {
          const record = await request({ operation:"library-read", name:skill.name });
          editingRevision = record.revision;
          const fields = libraryForm.elements;
          fields.skillName.value = record.name;
          fields.skillName.readOnly = true;
          fields.description.value = record.description;
          fields.instructions.value = record.instructions;
          openLibraryEditor("Edit library skill", fields.instructions);
          status("");
        })), paneIcon.edit, {skill:skill.name}));
        const record = { name:skill.name, previous:skill.release.revision };
        const changes = document.createElement("div");
        changes.className = "workspace-skill-library-changes";
        if (origin) actions.append(updateButton(changes, () => request({ operation:"library-check", ...record }), async ({ release }, approval) => {
          await request({ operation:"library-update", ...record, ...approval, revision:release.revision });
          await library();
          status("Library skill updated.");
        }, skill.name));
        actions.append(rowIcon(removeButton("Delete from library", "Move this skill out of the WinCMux library? Existing workspace copies will stay installed.",
          skill.name, { operation:"library-remove", ...record }, async () => {
            if (libraryForm.elements.skillName.readOnly && libraryForm.elements.skillName.value === skill.name) closeLibraryEditor();
            await library();
          }), paneIcon.trash, {skill:skill.name}));
        entry.append(actions, changes);
        return entry;
      }));
    }
    async function saveShared(run, changes, decision = {}) {
      const result = await run(decision);
      if (result.shared) {
        changes.replaceChildren();
        await library();
        status("Skill saved to the WinCMux library.");
        return;
      }
      if (!result.changes) throw Error(t("The skill changed. Check the shared library comparison again."));
      showChanges(changes, result.changes);
      changes.append(button("Update shared copy", () => work(() => saveShared(run, changes, {
        library_previous:result.previous, library_incoming:result.incoming
      }))));
      status("Review changes before updating the shared copy.");
    }
    async function loadSkillDocument(content, load) {
      const notice = document.createElement("p");
      notice.setAttribute("role", "status");
      notice.textContent = t("Loading SKILL.md…");
      content.replaceChildren(notice);
      try {
        const {text} = await load();
        if (notice.parentElement !== content) return;
        content.replaceChildren();
        if (text.trim()) {
          window.wincmuxViewerMarkdown.render(content, text);
          content.firstElementChild.setAttribute("data-i18n-ignore", "");
        } else content.textContent = t("SKILL.md is empty.");
      } catch (error) {
        notice.textContent = t(String(error?.message ?? error));
        notice.classList.add("error");
      }
    }
    const installedDocument = (agent, name) => request({operation:"read-installed", agent, name});
    function documentButton(name, open) {
      const title = button(name, open);
      title.className = "workspace-skill-document-link";
      title.setAttribute("data-i18n-ignore", "");
      title.setAttribute("aria-haspopup", "dialog");
      title.title = name + " · " + t("View SKILL.md");
      title.innerHTML = paneIcon.files;
      const label = document.createElement("span");
      label.textContent = name;
      title.append(label);
      return title;
    }
    function readLibraryDocument(name, showSource = false) {
      openSkillDocument(name, t("Skill library") + " · SKILL.md",
        () => center({operation:"library-document", name}), libraryRecords.get(name), showSource);
    }
    function documentInfo(record, expanded) {
      const info = get("[data-document-info]");
      info.replaceChildren();
      if (!record) return;
      const {skill, origin, source_url, upstream, description, editable} = record;
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = t("Skill details");
      details.append(summary);
      details.open = expanded;
      const fields = document.createElement("dl");
      function field(key, value) {
        if (!value) return;
        const label = document.createElement("dt");
        label.textContent = t(key);
        const data = document.createElement("dd");
        data.setAttribute("data-i18n-ignore", "");
        data.textContent = value;
        fields.append(label, data);
        return data;
      }
      const source = field("Source", origin || (editable ? t("Skill library") : skill.source?.replace(/^workspace:/, "")) || t("Local files"));
      if (source_url) {
        const link = button("Open source in browser", async () => {
          try { await window.__TAURI__.core.invoke("open_terminal_url", {url:source_url}); }
          catch (error) { window.wincmuxToast.show(error, "error", documentViewer); }
        });
        link.title = source_url;
        link.dataset.openSkillSource = "";
        source.append(document.createElement("br"), link);
      }
      if (editable) field("Skill description", description);
      field("Version", (upstream || skill.release)?.revision);
      for (const [key, stamp] of [["First installed", skill.first_installed || skill.file_created || skill.installed],
        ["Last updated", skill.history?.[0]?.applied || skill.file_modified]]) {
        if (stamp && !Number.isNaN(Date.parse(stamp))) field(key, new Date(stamp).toLocaleString(window.wincmuxI18n.language));
      }
      if (libraryRecords.get(skill.name) === record) field("Skill groups", groupUI.memberships(skill.name).join(", "));
      details.append(fields);
      showHistory(details, skill, false);
      info.append(details);
    }
    function openSkillDocument(name, path, load, record, showSource = false) {
      if (busy || removal || documentViewer.open) return;
      status("");
      get("#workspaceSkillDocumentTitle").textContent = name;
      get("[data-document-path]").textContent = path;
      documentInfo(record, showSource);
      void loadSkillDocument(get("[data-document-content]"), load);
      documentViewer.showModal();
      get("[data-document-scroll]").scrollTop = 0;
    }
    function installedDetails(row, agent, skill) {
      const detailRow = document.createElement("tr");
      detailRow.hidden = true;
      detailRow.className = "workspace-skill-detail";
      const cell = detailRow.insertCell();
      const panel = document.createElement("section");
      panel.className = "workspace-skill-detail-panel";
      panel.id = "workspaceSkillDetail" + ++detailId;
      cell.append(panel);
      skillDetails.set(row, detailRow);

      const path = document.createElement("code");
      path.textContent = `${agent}/skills/${skill.name}/SKILL.md`;
      panel.append(path);
      if (skill.source) {
        const source = document.createElement("p");
        source.textContent = skill.source;
        panel.append(source);
      }
      const changes = document.createElement("div");
      const sharing = document.createElement("div");
      panel.append(button("Save to library", () => work(() =>
        saveShared(decision => request({operation:"share-installed", agent, name:skill.name, revision:skill.release?.revision, ...decision}), sharing))), sharing);
      panel.append(changes);
      showHistory(panel, skill, false);
      const heading = document.createElement("h3");
      heading.textContent = "SKILL.md";
      const content = document.createElement("div");
      content.className = "workspace-skill-inline-document";
      panel.append(heading, content);

      const expand = rowIcon(button("Skill details", () => {
        detailRow.hidden = !detailRow.hidden;
        expand.setAttribute("aria-expanded", String(!detailRow.hidden));
        if (!detailRow.hidden && !content.hasChildNodes()) void loadSkillDocument(content, () => installedDocument(agent, skill.name));
      }), paneIcon.expand, {skill:skill.name});
      expand.setAttribute("aria-expanded", "false");
      expand.setAttribute("aria-controls", panel.id);
      return {expand, changes};
    }
    let inventory;
    const builtinProvider = get("[data-builtin-provider]");
    const adapters = new Map();
    for (const p of window.wincmuxProviders) {
      if (!p.quickRequest || !p.skillProvider || p.uiEnabled === false) continue;
      adapters.set(p.skillProvider, p.quickRequest);
      builtinProvider.add(new Option(p.label, p.skillProvider));
    }
    if (adapters.has("codex")) builtinProvider.value = "codex";
    function renderBuiltins() {
      const list = get("[data-builtin-list]");
      list.replaceChildren();
      if (!inventory) return;
      const provider = builtinProvider.value;
      const adapter = adapters.get(provider);
      if (!adapter) return;
      for (const [index, item] of (window.wincmuxBuiltinSkills || []).entries()) {
        const {name} = item;
        const source = "builtin:" + name;
        const existing = inventory.find(entry => entry.provider === provider && entry.skill.name === name);
        const shortcut = adapter.prefix + name;
        const folder = adapter.folder + "/skills/" + name;
        const note = name === "wincmux-codegraph" ? " · " + t("Agents may use this skill automatically. CodeGraph must be enabled in this workspace.") : "";
        const article = row(window.wincmuxI18n.language === "ko" ? item.title : item.titleEn, shortcut + " · " + folder + note);
        const label = !existing ? "Register shortcut" : existing.skill.source === source ? "Registered" : "Name in use";
        const action = button(label, () => work(() => importSkill({name, provider, source, share:false})));
        action.disabled = !!existing;
        action.dataset.registerBuiltin = name;
        action.setAttribute("aria-label", t(label) + " · " + shortcut);
        article.prepend(workspaceSkillNumber(index));
        article.append(action);
        list.append(article);
      }
    }
    builtinProvider.addEventListener("change", renderBuiltins);
    window.addEventListener("wincmux:languagechange", renderBuiltins);
    async function installed() {
      const { items } = await request({ operation: "list" });
      inventory = items;
      renderBuiltins();
      installedList.set(items.map(({ provider, agent, skill }) => {
        const tool = skillAgents[provider];
        const location = agent + "/skills/" + skill.name;
        const row = document.createElement("tr");
        row.dataset.skillAgent = provider;
        const identity = document.createElement("th");
        identity.scope = "row";
        const path = location + "/SKILL.md";
        const title = documentButton(skill.name, () => openSkillDocument(skill.name, path,
          () => installedDocument(agent, skill.name), {skill, origin:skill.source}));
        title.title = path;
        identity.append(title);
        row.append(identity);
        const origin = row.insertCell();
        origin.className = "workspace-skill-origin";
        const address = skill.source?.match(/^npx skills add\s+(\S+)/)?.[1] || skill.source;
        origin.textContent = address?.startsWith("wincmux:") ? t("Skill library")
          : address?.replace(/^https?:\/\/(?:www\.)?/, "").replace(/^(?:github\.com\/|npmjs\.com\/package\/)/, "")
          || t("Local files");
        origin.title = skill.source || origin.textContent;
        const version = row.insertCell();
        version.className = "workspace-skill-version";
        version.textContent = skill.release ? revisionLabel(skill.release.revision) : "—";
        if (skill.release) version.title = skill.release.revision;
        dateCell(row, skill.release?.published ?? skill.file_created);
        dateCell(row, skill.first_installed ?? (skill.history?.length ? undefined : skill.installed));
        dateCell(row, skill.history?.[0]?.applied ?? skill.file_modified);
        // Narrow layouts hide the metadata columns; this line keeps the same values under the name.
        const meta = document.createElement("small");
        meta.className = "workspace-skill-meta";
        const dates = Array.from(row.querySelectorAll(".workspace-skill-date"), cell => cell.textContent.trim()).filter(value => value && value !== "—");
        const sourceLabel = document.createElement("span");
        sourceLabel.textContent = origin.textContent;
        const extra = [version.textContent !== "—" ? version.textContent : "", ...new Set(dates)].filter(Boolean);
        meta.append(sourceLabel);
        if (extra.length) meta.append(" · " + extra.join(" · "));
        meta.title = [origin.title, version.title].filter(Boolean).join(" · ");
        identity.append(meta);
        row.dataset.skillSearch = [tool, location, skill.source, ...Array.from(row.cells, cell => cell.textContent)].join(" ");
        const {expand, changes} = installedDetails(row, agent, skill);
        const actions = document.createElement("div");
        actions.className = "workspace-skill-actions";
        if (skill.source && agent !== ".codex") {
          const target = { source:skill.source, previous:skill.release.revision, provider, folder:skill.folder, name:skill.name };
          actions.append(updateButton(changes, () => request({ operation:"check", ...target }), async ({ release }, approval) => {
            await request({ operation:"apply", ...target, ...approval, revision:release.revision });
            await installed();
            status("Workspace skill updated.");
          }, skill.name));
        }
        const remove = removeButton("Remove from workspace", "Move this workspace skill to the recovery folder?",
          current.title + " · " + tool + "\n" + location,
          { operation:"remove", agent, name:skill.name, previous:skill.release?.revision }, installed);
        actions.append(rowIcon(remove, paneIcon.trash, {skill:skill.name}), expand);
        const actionCell = row.insertCell();
        actionCell.className = "workspace-skill-row-actions";
        actionCell.append(actions);
        return row;
      }));
    }
    get(".workspace-skills-source").addEventListener("submit", event => {
      event.preventDefault();
      void work(async () => {
        const input = source.value.trim();
        get("[data-found]").hidden = true;
        const { release, items, provider:requestedAgent } = await request({ operation: "preview", source: input });
        if (source.value.trim() !== input) return;
        items.sort((a, b) => a.name.localeCompare(b.name, window.wincmuxI18n.language, {numeric:true}));
        items.forEach((item, index) => { item.listIndex = index; });
        syncProvider(requestedAgent || "");
        get("[data-release]").textContent = releaseText(release);
        get("[data-found]").hidden = false;
        const bulk = get("[data-bulk]");
        bulk.replaceChildren();
        const saveGroup = button("Save source as group", () => groupUI.capture({source:input, revision:release.revision}, items));
        saveGroup.dataset.saveSourceGroup = "";
        bulk.append(saveGroup);
        if (items.length > 1) {
          const applyAll = button("Install all found skills", () => work(async () => {
            const target = destination.value;
            const libraryOnly = target === "library";
            const approval = await confirmSize(items);
            if (!approval) return;
            const result = await request({ ...approval, operation:libraryOnly ? "library-copy-all" : "apply-all", source:input, revision:release.revision, provider:provider.value, share:target === "both" });
            if (!libraryOnly) await installed();
            await library();
            const failed = result.items.filter(item => !item.result.ok);
            const count = result.items.length - failed.length;
            const total = result.items.length;
            const messages = [];
            if (!libraryOnly) messages.push(t(`Skills installed in this workspace: ${count} / ${total}`));
            if (target !== "workspace") {
              const shared = libraryOnly ? count : result.items.filter(item => item.result.sharing?.shared === true).length;
              messages.push(t(`Skills saved to the shared library: ${shared} / ${total}`));
            }
            const failures = failed.map(item => item.name + " · " + t(item.result.error ||
              item.result.targets?.find(target => !target.ok)?.error || "Skill could not be installed."));
            const unshared = result.items.filter(item => item.result.sharing?.shared === false);
            if (unshared.length) failures.push(t("Installed without sharing") + " · " + unshared.map(item => item.name).join(", "));
            status([...messages, ...failures].join(" · "), failed.length > 0 || unshared.length > 0);
          }));
          applyAll.dataset.applyAll = String(items.length);
          bulk.append(applyAll);
        }
        candidateList.set(items.map(skill => {
          const article = row(skill.name, [sizeLabel(skill.bytes), skill.folder, skill.description].filter(Boolean).join(" · "));
          const actions = document.createElement("div");
          actions.className = "workspace-skill-actions";
          const changes = document.createElement("div");
          article.firstElementChild.append(changes);
          const add = button("Save to library", () => work(async () => {
            const approval = await confirmSize([skill]);
            if (!approval) return;
            const params = {...approval, source:input, revision:release.revision, folder:skill.folder, name:skill.name};
            if (destination.value === "library") {
              await saveShared(decision => request({operation:"library-copy", ...params, ...decision}), changes);
            } else {
              await importSkill({...params, provider:provider.value, share:destination.value === "both"});
            }
          }));
          add.dataset.importOne = "";
          actions.append(add);
          article.append(actions);
          return article;
        }), true);
        syncImportDestination();
        status("");
      });
    });
    get("[data-close]").onclick = () => { if (!busy) { cancelRemoval(); dialog.close(); } };
    dialog.addEventListener("close", () => {
      window.wincmuxToast.clear(dialog);
      trigger.focus({preventScroll:true});
    });
    dialog.addEventListener("cancel", event => {
      if (busy || removal) event.preventDefault();
      if (removal) cancelRemoval().trigger.focus();
    });
    get("[data-node]").onclick = () => window.__TAURI__.core.invoke("open_terminal_url", {url:"https://nodejs.org/en/download"}).catch(error => status(error, true));
    trigger.addEventListener("click", () => {
      if (dialog.open) return;
      current = workspace();
      get("[data-project]").textContent = current?.title || t("Skill library");
      const installedView = get('[data-skill-view="installed"]');
      installedView.hidden = !current;
      get('[data-skill-view="builtins"]').hidden = !current;
      inventory = null;
      renderBuiltins();
      destination.value = "library";
      for (const option of destination.options) option.disabled = !current && option.value !== "library";
      syncImportDestination();
      get("[data-found]").hidden = true;
      candidateList.set([], true);
      installedList.set([], true);
      libraryList.set([], true);
      closeLibraryEditor();
      source.value = "";
      syncProvider();
      githubToken.value = "";
      showView(current ? "installed" : "library");
      dialog.showModal();
      get('[data-skill-view][aria-pressed="true"]').focus();
      void work(async () => {
        const [, , {items}] = await Promise.all([current ? installed() : null, groupUI.refresh(null).then(library), center({operation:"targets"})]);
        installedPicker.setTargets(items);
        groupUI.setTargets(items, current?.key);
        status("");
      });
    });
  }
};
