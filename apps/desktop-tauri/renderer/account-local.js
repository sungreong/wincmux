(() => {
  const accounts = window.wincmuxAccounts;
  let catalogSync = Promise.resolve();
  function publishCatalog() {
    catalogSync = catalogSync.then(() => rpc("account.catalog.sync", accounts.localCatalog())).catch(() => {});
  }
  window.addEventListener("wincmux-local-account-catalog", publishCatalog);
  window.addEventListener("storage", event => {
    if (event.key === null || event.key.startsWith('wincmux.accounts.v1.["local",')) publishCatalog();
  });
  window.addEventListener("focus", publishCatalog);
  publishCatalog();
  const controls = new WeakMap();
  function context(id = state.selectedWorkspaceId) {
    const ws = workspaceRowById(id);
    if (!ws) throw new Error("워크스페이스를 선택하세요.");
    return {scope:"local", scopeLabel:"로컬 Windows 사용자", workspace:id, label:ws.name + " · " + ws.path};
  }
  const report = fn => (...args) => Promise.resolve().then(() => fn(...args)).catch(err => setStatus(String(err.message ?? err), true));
  async function launch(ctx, paneId, command, selected, replace) {
    if (ctx.workspace !== state.selectedWorkspaceId || !state.paneViews.has(paneId)) throw new Error("작업환경이 변경되었습니다.");
    const view = state.paneViews.get(paneId);
    if (!replace && (view.sessionId || state.paneSessions[paneId] || dormantPaneSession(paneId))) {
      const split = await splitPaneInternal(paneId,"horizontal",{autoStartIfMissing:false});
      if (!split?.second) throw new Error("새 터미널을 만들지 못했습니다.");
      paneId = split.second;
    }
    const accountAuth = command.startsWith("claude auth login") || command === "codex login --device-auth" || command === "cursor-agent login";
    const sid = await startShellCommandForPane(paneId,command,{workspaceId:ctx.workspace,force:replace,accountAuth,accountProfiles:selected,focusTerm:true});
    if (!accountAuth || !sid) return sid;
    return {focus: async () => {
      if (state.selectedWorkspaceId !== ctx.workspace) return;
      const group = groupForPane(paneId)?.id;
      if (state.selectedGroupId && group && state.selectedGroupId !== group) {
        setWorkspaceSelectedGroup(group);
        renderGroupBar();
        paneApi.renderPaneSurface(true);
        paneApi.refreshPaneBindings();
      }
      await paneApi.selectPane(paneId,{persist:true,focusTerm:true});
      state.paneCards.get(paneId)?.scrollIntoView({block:"nearest",inline:"nearest"});
    }};
  }
  function manager(initial="all") {
    const ctx = context();
    ctx.customUsage = argv => window.__TAURI__.core.invoke("desktop_action",{action:"custom-agent-usage",params:{argv,cwd:workspaceRowById(ctx.workspace).path}});
    ctx.customLaunch = async argv => {
      if (ctx.workspace !== state.selectedWorkspaceId) throw Error("작업환경이 변경되었습니다.");
      const pane=state.selectedPaneId;
      const newPane = await splitPaneInternal(pane,"horizontal",{autoStartIfMissing:false});
      if (!newPane?.second) throw Error("새 터미널을 열 수 없습니다.");
      await startSessionForPane(newPane.second,{workspaceId:ctx.workspace,force:true,cmd:argv[0],args:argv.slice(1),cwd:workspaceRowById(ctx.workspace).path,focusTerm:true});
    };
    accounts.manage(ctx, (tool,id,action,email) => {
      const commands = {
        claude: { login:"claude auth login", status:"claude auth status" },
        codex: { login:"codex login --device-auth", status:"codex login status" },
        "cursor-agent": { login:"cursor-agent login", status:"cursor-agent status" }
      };
      const cmd = commands[tool][action];
      const hint = tool === "claude" && /^[a-z0-9_.+@-]+$/i.test(email || "") ? " --email " + email : "";
      return launch(ctx,state.selectedPaneId,cmd + hint,{[tool]:id},false);
    },initial,(tool,id,usage=false)=>rpc("account.status",{tool,usage,account_profiles:{[tool]:id}}));
  }
  const managerButton = document.getElementById("localAccountManager");
  managerButton.onclick = report(() => manager());
  accounts.watchRenewal(() => selectedWorkspace() ? context() : null,
    (_ctx, tool, id, usage) => rpc("account.status",{tool,usage,account_profiles:{[tool]:id}}), managerButton);

  function attach(parent,paneId) {
    const btn = accounts.button("",report(() => {
      const view = state.paneViews.get(paneId);
      const tool = btn.dataset.provider;
      if (!view?.sessionId || !tool) return;
      const sid = view.sessionId;
      const ctx = context();
      const current = JSON.parse(localStorage.getItem("wincmux.accounts.session."+sid) || "{}");
      accounts.choose(ctx,tool,current[tool],report(async (provider,id,replace) => {
        if (view.sessionId !== sid) throw new Error("터미널이 변경되었습니다.");
        const selected = accounts.selection(ctx,{...current,[provider]:id});
        const status = await rpc("account.status",{tool:provider,account_profiles:selected});
        if (!status.authenticated) throw new Error("도구 프로필 관리에서 먼저 로그인하세요.");
        if (view.sessionId !== sid) throw new Error("터미널이 변경되었습니다.");
        return launch(ctx,paneId,provider,selected,replace);
      }),true,btn,manager);
    }));
    btn.className = "account-trigger pane-profile-trigger"; btn.hidden = true;
    parent.append(btn); controls.set(parent,btn);
  }
  function sync(view,tool) {
    const parent = state.paneCards.get(view.paneId)?.querySelector(".pane-id-wrap");
    if (!parent) return;
    const btn = controls.get(parent);
    if (!btn) return;
    btn.hidden = !tool || !view.sessionId;
    btn.dataset.provider = tool || "";
    if (btn.hidden) delete btn.dataset.activeCli;
    if (!btn.hidden) {
      const current = JSON.parse(localStorage.getItem("wincmux.accounts.session."+view.sessionId) || "{}");
      const ctx = context();
      const active = JSON.stringify([view.sessionId,tool,current[tool]]);
      if (btn.dataset.activeCli !== active) {
        btn.dataset.activeCli = active;
        accounts.cliStarted(ctx,tool,current[tool]);
      }
      accounts.renderPaneTrigger(btn, ctx, tool, current[tool]);
    }
  }
  function launchChoice(view,profile,card) {
    const tool = workspaceHookProvider(profile.command);
    if (!window.wincmuxProviders.some(p => p.id === tool && p.account)) return null;
    const pair = document.createElement("div");
    pair.className = "account-launch-pair";
    const btn = accounts.button("▾",report(() => {
      const ctx = context();
      accounts.choose(ctx,tool,accounts.defaults(ctx)[tool],report((provider,id) =>
        launch(ctx,view.paneId,profile.command,accounts.selection(ctx,{[provider]:id}),false)),false,btn,manager);
    }));
    btn.className = "account-trigger"; btn.title = profile.name + " 프로필 선택";
    btn.setAttribute("aria-label",btn.title);
    pair.append(card,btn); return pair;
  }
  window.wincmuxLocalAccounts = {attach,sync,launchChoice,workspace:id=>accounts.workspace(context(id)),selection:(id,overrides)=>accounts.selection(context(id),overrides)};
})();
