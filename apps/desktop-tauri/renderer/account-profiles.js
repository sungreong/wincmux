(() => {
  "use strict";
  const accountProviders = window.wincmuxProviders.filter(provider => provider.account && provider.uiEnabled !== false);
  const providers = accountProviders.map(provider => provider.id);
  const names = Object.fromEntries(accountProviders.map(provider => [provider.id, provider.label]));
  const dashboards = Object.fromEntries(accountProviders.map(provider => [provider.id, provider.usageDashboard]));
  const key = (...parts) => "wincmux.accounts.v1." + JSON.stringify(parts);
  function read(keyName, fallback) {
    const raw = localStorage.getItem(keyName);
    return raw ? JSON.parse(raw) : fallback;
  }
  function profiles(ctx, tool) {
    return read(key(ctx.scope, tool), []);
  }
  const environmentKey = (ctx, tool) => key(ctx.scope, tool, "environment");
  function environmentAccount(ctx, tool) {
    const saved = read(environmentKey(ctx, tool), null);
    const status = saved?.authenticated ? saved : snapshot(snapshotKey(ctx.scope, tool, null), identityTTL);
    return status?.authenticated ? { id: null, name: status.email || "Environment account", loginEmail: status.email } : null;
  }
  function matchingProfile(rows, environment) {
    const email = normalizeEmail(environment?.loginEmail);
    return email ? rows.find(row => available(row) && normalizeEmail(row.loginEmail) === email) : undefined;
  }
  function accountRows(ctx, tool) {
    const rows = profiles(ctx, tool);
    const environment = environmentAccount(ctx, tool);
    return environment && !matchingProfile(rows, environment) ? [...rows, environment] : rows;
  }
  function catalogChanged(scope) {
    if (scope === "local") window.dispatchEvent(new Event("wincmux-local-account-catalog"));
  }
  function localCatalog() {
    const prefix = key("local").slice(0, -1) + ",";
    const defaults = Object.keys(localStorage).filter(storage => storage.startsWith(prefix)).flatMap(storage => {
      const [, workspace, tool, ...extra] = JSON.parse(storage.slice("wincmux.accounts.v1.".length));
      return workspace !== null && !extra.length && providers.includes(tool)
        ? [[workspace, tool, configuredDefault({ scope: "local", workspace }, tool, read(storage, null))]]
        : [];
    });
    const entries = Object.fromEntries(providers.map(tool => [tool, profiles({ scope: "local" }, tool).map(row => ({
      id: row.id, name: row.name, blocked: row.pending ? "pending" : row.mismatch ? "account_mismatch" : row.duplicate ? "duplicate_account" : null,
    }))]));
    const ctx = { scope: "local" };
    const environment = Object.fromEntries(providers.flatMap(tool => {
      const row = accountRows(ctx, tool).find(profile => profile.id === null);
      return row ? [[tool, row.name]] : [];
    }));
    const fallback = Object.fromEntries(providers.map(tool => [tool, configuredDefault({...ctx,workspace:null}, tool)]));
    return { entries, defaults, environment, fallback };
  }
  const monitoring = new Set();
  const normalizeEmail = value => typeof value === "string" ? value.trim().toLowerCase() : "";
  function updateProfile(ctx, tool, id, patch) {
    const list = profiles(ctx, tool);
    const row = list.find(item => item.id === id);
    if (row) {
      Object.assign(row, patch);
      localStorage.setItem(key(ctx.scope, tool), JSON.stringify(list));
      catalogChanged(ctx.scope);
    }
  }
  // Display snapshots never authorize a launch. Keep credentials and raw CLI output out of storage.
  const lookups = new Map();
  const cooldowns = new Map();
  const quotaRequests = new Map();
  const identityTTL = 30 * 60 * 1000;
  const usageTTL = 5 * 60 * 1000;
  const snapshotKey = (...parts) => "wincmux.accountSnapshot.v1." + JSON.stringify(parts);
  function snapshot(storage, ttl) {
    try {
      const value = read(storage,null);
      if (value && Date.now() >= value.time && Date.now() - value.time < ttl &&
          (value.authenticated && typeof value.email === "string" || value.state === "ok" && Array.isArray(value.windows))) return value;
      if (value) localStorage.removeItem(storage);
    } catch { /* Storage may be unavailable. */ }
  }
  function saveSnapshot(storage,value) {
    try {
      if (value) localStorage.setItem(storage,JSON.stringify(value));
      else localStorage.removeItem(storage);
    } catch { /* The in-memory cache still works. */ }
  }
  function usageKey(scope,tool,id,email,quotaScope) {
    return email && quotaScope ? snapshotKey(scope,tool,"account",email,quotaScope)
      : snapshotKey(scope,tool,"profile",id,email);
  }
  function forgetProfile(scope,tool,id) {
    const storage = snapshotKey(scope,tool,id);
    const saved = snapshot(storage,identityTTL);
    if (saved) saveSnapshot(usageKey(scope,tool,id,normalizeEmail(saved.email),saved.quota_scope),null);
    saveSnapshot(storage,null);
    for (const usage of [false,true]) lookups.delete(key(scope,tool,id,usage));
  }
  function cachedProbe(ctx,tool,id,usage,probe,{manual=false,email="",quotaScope=""}={}) {
    const cacheKey = key(ctx.scope,tool,id,usage);
    const providerKey = key(ctx.scope,tool);
    const now = Date.now();
    if (lookups.size >= 128) {
      for (const [k,item] of lookups) {
        if (!item.pending && now - (item.time ?? 0) >= identityTTL) lookups.delete(k);
      }
      for (const [k,until] of cooldowns) if (until <= now) cooldowns.delete(k);
    }
    let entry = lookups.get(cacheKey);
    const accountKey = usage ? usageKey(ctx.scope,tool,id,email,quotaScope) : null;
    const storage = accountKey || snapshotKey(ctx.scope,tool,id);
    if (!entry || entry.email !== email || entry.accountKey !== accountKey) {
      entry = {email,accountKey};
      lookups.set(cacheKey,entry);
    }
    const batch = manual instanceof Set ? manual : null;
    const force = manual === true || (batch && !batch.has(storage));
    if (entry.pending) {
      batch?.add(storage);
      return entry.pending;
    }
    if (usage && quotaRequests.has(storage)) {
      batch?.add(storage);
      return quotaRequests.get(storage).then(result => result.state === "ok"
        ? {...result,shared:true} : cachedProbe(ctx,tool,id,true,probe,{manual,email,quotaScope}));
    }
    if (!force) {
      if (entry.value && entry.value.state !== "ok" && !entry.value.authenticated && now - entry.time < 30000) return entry.value;
      const saved = snapshot(storage,usage ? usageTTL : identityTTL);
      if (saved && usage) entry.lastGood = saved;
      if (saved) return usage ? {...saved,shared:saved.owner !== id} : saved;
      if (entry.value?.authenticated && now - entry.time < identityTTL) return entry.value;
    }
    const until = cooldowns.get(providerKey);
    if (usage && until > now) return {state:"limited",until,previous:entry.lastGood};
    batch?.add(storage);
    entry.pending = Promise.resolve().then(()=>probe(tool,id,usage)).then(result=>{
      const time = Date.now();
      if (lookups.get(cacheKey) !== entry) return result;
      if (!usage) {
        if (!result.authenticated || (entry.value && result.email !== entry.value.email)) lookups.delete(key(ctx.scope,tool,id,true));
        saveSnapshot(storage,result.authenticated && result.email ? {
          authenticated:true,email:result.email,quota_scope:result.quota_scope,time
        } : null);
        if (id === null && typeof result.authenticated === "boolean") {
          const registration = environmentKey(ctx, tool);
          const identity = result.authenticated ? { authenticated: true, email: normalizeEmail(result.email) } : null;
          const serialized = JSON.stringify(identity);
          if (localStorage.getItem(registration) !== serialized) {
            localStorage.setItem(registration, serialized);
            catalogChanged(ctx.scope);
            window.dispatchEvent(new CustomEvent("wincmux-environment-account", { detail: { scope: ctx.scope, tool } }));
          }
        }
      }
      if (usage && result.state === "limited") {
        const until = time + Math.max(60,Number(result.retry_after) || 60)*1000;
        cooldowns.set(providerKey,until);
        result = {...result,until,previous:entry.lastGood};
      }
      if (usage && result.state === "ok") {
        result = {...result,time};
        entry.lastGood = result;
        const {plan,reset_label,note} = result;
        saveSnapshot(storage,{state:"ok",time,owner:id,plan,reset_label,note,
          windows:result.windows.map(({name,percent,reset})=>({name,percent,reset}))});
      }
      if (usage && result.state === "expired") {
        // Only the usage request was rejected. The CLI owns credential refresh.
        // Read both again on reopen, even inside the normal cache intervals.
        lookups.delete(key(ctx.scope,tool,id,false));
        saveSnapshot(snapshotKey(ctx.scope,tool,id),null);
        result = {state:"usage_unauthorized"};
        delete entry.lastGood;
        saveSnapshot(storage,null);
      }
      entry.value = result.state === "usage_unauthorized" ? undefined : result;
      entry.time = time;
      return result;
    }).finally(()=>{
      if (usage && quotaRequests.get(storage) === entry.pending) quotaRequests.delete(storage);
      delete entry.pending;
    });
    if (usage) quotaRequests.set(storage,entry.pending);
    return entry.pending;
  }
  async function probeEnvironment(ctx, tool, probe) {
    try { return (await cachedProbe(ctx, tool, null, false, probe)).authenticated === true; }
    catch { return false; }
  }
  const signInKey = (ctx,tool) => "wincmux.signin." + JSON.stringify([ctx.scope,tool]);
  async function inspect(ctx, tool, id, probe, knownStatus) {
    const status = knownStatus ?? await probe(tool,id);
    const email = normalizeEmail(status.email);
    const pendingKey = signInKey(ctx,tool);
    return navigator.locks.request(key(ctx.scope,tool),async()=>{
      const staged = localStorage.getItem(pendingKey) === id;
      const list = profiles(ctx,tool);
      const row = list.find(p=>p.id===id);
      if (!staged && !row) return;
      if (!status.authenticated || !email) return {connected:false,blocked:false,message:status.authenticated ? "계정 이메일 확인 불가" : "로그인 필요"};
      if (row?.expected && normalizeEmail(row.expected)!==email) {
        updateProfile(ctx,tool,id,{mismatch:true});
        return {connected:true,blocked:true,message:"요청한 이메일과 로그인 계정을 일치시킬 수 없습니다."};
      }
      // Earlier verified profiles retain their aliases and workspace assignments.
      const candidates = staged ? list : list.slice(0,list.findIndex(p=>p.id===id));
      for (const other of candidates) {
        let identity = other.loginEmail;
        if (!identity) {
          const actual = await cachedProbe(ctx,tool,other.id,false,probe);
          if (actual.authenticated) identity = normalizeEmail(actual.email);
          if (identity) updateProfile(ctx,tool,other.id,{loginEmail:identity});
        }
        if (identity!==email) continue;
        if (staged && localStorage.getItem(pendingKey) === id) localStorage.removeItem(pendingKey);
        else updateProfile(ctx,tool,id,{loginEmail:email,duplicate:other.id,pending:false});
        return {connected:true,blocked:true,message:email+" · 이미 등록된 계정입니다. "+other.name+" 프로필을 사용하세요."};
      }
      if (staged) {
        const latest = profiles(ctx,tool);
        const env = environmentAccount(ctx, tool);
        if (env && configuredDefault(ctx, tool) === null && normalizeEmail(env.loginEmail) !== email) {
          saveWorkspaceDefault(ctx, tool, null);
        }
        latest.push({id,name:email,expected:email,loginEmail:email,identityChecked:true});
        localStorage.setItem(key(ctx.scope,tool),JSON.stringify(latest));
        catalogChanged(ctx.scope);
        localStorage.removeItem(pendingKey);
        window.dispatchEvent(new CustomEvent("wincmux-profile-added",{detail:{scope:ctx.scope,tool}}));
      } else {
        updateProfile(ctx,tool,id,{loginEmail:email,expected:email,identityChecked:true,name:row.pending && !row.loginEmail ? email : row.name,duplicate:"",pending:false,mismatch:false});
      }
      return {connected:true,blocked:false,message:"연결됨 · "+email};
    });
  }
  async function watchLogin(ctx, tool, id, probe) {
    const token = key(ctx.scope, tool, id);
    if (monitoring.has(token)) return;
    monitoring.add(token);
    try {
      for (let attempt = 0; attempt < 80; attempt++) {
        await new Promise(resolve => setTimeout(resolve, attempt < 3 ? 2000 : 5000));
        if (localStorage.getItem(signInKey(ctx,tool)) !== id && !profiles(ctx,tool).some(row => row.id === id && row.pending)) return;
        const result = await inspect(ctx, tool, id, probe);
        if (result?.blocked) {
          const notice = dialog("로그인 계정 확인",ctx);
          notice.body.append(element("p",result.message),button("확인",()=>notice.box.close()));
        }
        if (result?.connected) {
          forgetProfile(ctx.scope,tool,id);
          if (!result.blocked) recordRenewal(ctx,tool,{id},"ok");
          return;
        }
      }
    } catch { /* The manager can retry after a disconnect. */ }
    finally { monitoring.delete(token); }
  }
  function available(row) {
    return !row.pending && !row.mismatch && !row.duplicate;
  }
  const renewalKey = (scope, tool, id) => key("renewal", scope, tool, id);
  const renewalInterval = identityTTL;
  const renewalNotices = new Map();
  let noticeTimer;
  function recordRenewal(ctx, tool, row, state, delay = renewalInterval) {
    const storage = renewalKey(ctx.scope, tool, row.id);
    const prior = read(storage, {});
    const needed = state === "signed_out" && !!(row.id || prior.verified);
    const verified = state === "ok" || !!prior.verified;
    localStorage.setItem(storage, JSON.stringify({ needed, verified, next: Date.now() + delay }));
    window.dispatchEvent(new Event("wincmux-profile-health"));
    if (!needed) renewalNotices.delete(storage);
    if (!needed || (prior.needed && !prior.expired)) return;
    // Keep raw parts and translate when shown: the language may change between recording and display.
    renewalNotices.set(storage, { scope: ctx.scopeLabel, tool: names[tool], profile: row.id ? row.name : null });
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (!renewalNotices.size) return;
      const host = [...document.querySelectorAll("dialog:modal")].at(-1) || document.body;
      // 관리 화면 행에 이미 만료·로그인 필요 상태가 보이면 같은 경고 토스트로 탭을 덮지 않는다.
      if (host.classList?.contains("account-manager")) {
        renewalNotices.clear();
        return;
      }
      const t = window.wincmuxI18n.t;
      const message = [...renewalNotices.values()].map(({ scope, tool, profile }) => [
        scope && t(scope), tool, profile ?? t("Environment account"),
        t("로그인 필요"),
      ].filter(Boolean).join(" · ")).join("\n");
      window.wincmuxToast.show(message, "warning", host);
      renewalNotices.clear();
    }, 200);
  }
  function renewalStatus(storage) {
    const saved = read(storage, {});
    // Older versions treated a usage API 401 as a signed-out CLI.
    return saved.expired ? {verified: saved.verified} : saved;
  }
  function loginState(status,row) {
    const email = normalizeEmail(status.email);
    if (status.state === "signed_out" || (status.authenticated && email && row.expected && email !== normalizeEmail(row.expected))) return "signed_out";
    if (status.authenticated) return "ok";
  }
  const launchChecks = new Map();
  function cliStarted(ctx, tool, id = null) {
    if (!providers.includes(tool)) return;
    const storage = renewalKey(ctx.scope, tool, id);
    clearTimeout(launchChecks.get(storage));
    launchChecks.set(storage, setTimeout(() => {
      launchChecks.delete(storage);
      forgetProfile(ctx.scope,tool,id);
      window.dispatchEvent(new CustomEvent("wincmux-cli-started", {detail:{scope:ctx.scope,tool,id}}));
    }, 2500));
  }
  function watchRenewal(context, probe, trigger) {
    const badge = element("span");
    badge.className = "account-renewal-badge";
    badge.hidden = true;
    badge.setAttribute("aria-hidden", "true");
    trigger.append(badge);
    const label = trigger.getAttribute("aria-label") || trigger.textContent.trim();
    const t = window.wincmuxI18n.t;
    const candidates = (ctx, discover = false) => providers.flatMap(tool => {
      const rows = accountRows(ctx, tool);
      if (discover && !rows.some(row => row.id === null)) rows.push({ id: null, discovery: true });
      return rows
      .filter(row => !row.id || (row.identityChecked && available(row)))
      .map(row => ({ tool, row, storage: renewalKey(ctx.scope, tool, row.id) }));
    });
    function paint() {
      const ctx = context();
      const count = ctx ? candidates(ctx).filter(({storage}) => renewalStatus(storage).needed).length : 0;
      badge.hidden = count === 0;
      badge.textContent = count > 99 ? "99+" : String(count);
      trigger.setAttribute("aria-label", count ? t("{count} profiles need sign-in").replace("{count}", count) : t(label));
      trigger.title = trigger.getAttribute("aria-label");
    }
    let running = false;
    async function check() {
      paint();
      const ctx = context();
      if (!ctx || running) return;
      running = true;
      try {
        for (const { tool, row, storage } of candidates(ctx, true)) {
          if (context()?.scope !== ctx.scope) break;
          if (renewalStatus(storage).next > Date.now()) continue;
          await navigator.locks.request(storage, { ifAvailable: true }, async lock => {
            const before = renewalStatus(storage);
            if (!lock || before.next > Date.now()) return;
            let state;
            let delay = 300000;
            try {
              const request = (tool, id, usage) => probe(ctx, tool, id, usage);
              const status = await cachedProbe(ctx, tool, row.id, false, request);
              if (context()?.scope !== ctx.scope) return;
              if (row.discovery && !accountRows(ctx, tool).some(profile => profile.id === null)) {
                localStorage.setItem(storage, JSON.stringify({ next: Date.now() + renewalInterval }));
                return;
              }
              state = loginState(status,row);
              if (state) delay = renewalInterval;
            } catch { /* A connection or CLI failure does not establish expiry. */ }
            if (context()?.scope !== ctx.scope || (row.id && !profiles(ctx, tool).some(item => item.id === row.id))) return;
            if (renewalStatus(storage).next !== before.next) return;
            if (state) recordRenewal(ctx, tool, row, state, delay);
            else localStorage.setItem(storage, JSON.stringify({...before, next: Date.now() + delay}));
          });
        }
      } finally {
        running = false;
        if (context()?.scope !== ctx.scope) refresh();
      }
    }
    const refresh = () => { void check().catch(console.error); };
    window.addEventListener("wincmux-cli-started", async ({detail:{scope,tool,id}}) => {
      const ctx = context();
      if (ctx?.scope !== scope) return;
      const row = id === null ? {id} : profiles(ctx,tool).find(item => item.id === id);
      if (!row || !available(row)) return;
      try {
        const status = await cachedProbe(ctx,tool,id,false,(provider,profile,usage) =>
          probe(ctx,provider,profile,usage), {manual:true});
        if (context()?.scope !== scope) return;
        const state = loginState(status,row);
        if (state) recordRenewal(ctx,tool,row,state);
        window.dispatchEvent(new CustomEvent("wincmux-profile-refreshed",{detail:{scope,tool}}));
      } catch { /* An unavailable CLI does not establish sign-out. */ }
    });
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", paint);
    window.addEventListener("wincmux-profile-health", paint);
    window.addEventListener("wincmux-profile-added", refresh);
    window.addEventListener("wincmux-profile-context", refresh);
    setInterval(refresh, 60000);
    refresh();
  }
  function configuredDefault(ctx, tool, id = read(key(ctx.scope, ctx.workspace, tool), undefined)) {
    // A null workspace stores the scope default. A null value selects the environment account.
    if (id === undefined && ctx.workspace !== null) id = read(key(ctx.scope, null, tool), undefined);
    const rows = accountRows(ctx, tool).filter(available);
    if (rows.some(row => row.id === id)) return id;
    if (id === null) {
      const named = matchingProfile(rows, environmentAccount(ctx, tool));
      if (named) return named.id;
    }
    return rows[0]?.id ?? null;
  }
  function defaults(ctx) {
    return Object.fromEntries(providers.map(tool => [tool, configuredDefault(ctx, tool)]));
  }
  function saveWorkspaceDefault(ctx, tool, id) {
    localStorage.setItem(key(ctx.scope, ctx.workspace, tool), JSON.stringify(id));
  }
  function selection(ctx, overrides = {}) {
    const result = { ...defaults(ctx), ...overrides };
    for (const tool of providers) {
      if (result[tool] && !profiles(ctx, tool).some(row => row.id === result[tool] && available(row))) {
        throw new Error("도구 프로필 관리에서 계정 상태를 확인하고 워크스페이스 기본 프로필을 다시 선택하세요.");
      }
    }
    return result;
  }
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    return node;
  }
  function button(label, action) {
    const node = element("button", label);
    node.type = "button";
    node.onclick = action;
    return node;
  }
  function compactAction(node, icon) {
    node.title = node.textContent;
    node.setAttribute("aria-label", node.title);
    node.classList.add("profile-icon-action");
    node.innerHTML = paneIconMarkup(icon);
  }
  function labeledAction(node, icon) {
    const label = node.textContent.replace(/^\+\s*/, "").trim();
    node.title = label;
    node.setAttribute("aria-label", label);
    node.classList.add("profile-text-action");
    node.replaceChildren();
    node.insertAdjacentHTML("afterbegin", paneIconMarkup(icon));
    const text = element("span", label);
    text.className = "profile-action-label";
    node.append(text);
  }
  function setActionLabel(node, label) {
    node.title = label;
    node.setAttribute("aria-label", label);
    const text = node.querySelector(".profile-action-label");
    if (text) text.textContent = label;
    else node.textContent = label;
  }
  function providerIcon(tool) {
    return paneIconMarkup(tool === "cursor-agent" ? "cursorAgent" : tool);
  }
  function dialog(title, ctx) {
    const box = element("dialog");
    box.className = "account-dialog";
    box.setAttribute("aria-label", title);
    const header = element("header");
    const close = button("", () => box.close());
    close.title = "닫기";
    close.dataset.dismissIcon = "";
    close.innerHTML = paneIcon.close;
    close.setAttribute("aria-label", "닫기");
    header.append(element("strong", title), close);
    const detail = element("p", ctx.label);
    detail.className = "account-context";
    detail.title = ctx.label;
    const body = element("section");
    const error = element("p");
    error.setAttribute("role", "alert");
    box.append(header, detail, body, error);
    document.body.append(box);
    box.addEventListener("close", () => box.remove(), { once: true });
    box.showModal();
    return { box, body, error, header, detail, close };
  }
  const profileActionMenu = (() => {
    const menu = element("div");
    menu.className = "account-profile-menu profile-menu-actions";
    menu.setAttribute("popover", "auto");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Manage");
    menu.tabIndex = -1; // A click on the padding keeps keys inside the menu.
    let owner = null;
    menu.addEventListener("toggle", () => {
      if (menu.matches(":popover-open")) return;
      // toggle arrives late: focus may already be in another row, a form or a new dialog.
      owner?.setAttribute("aria-expanded", "false");
      owner = null;
    });
    menu.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        const anchor = owner;
        menu.hidePopover();
        if (anchor?.isConnected) anchor.focus({ preventScroll: true });
        return;
      }
      const items = [...menu.querySelectorAll("button:enabled")];
      const index = items.indexOf(document.activeElement);
      const next = { ArrowDown: (index + 1) % items.length, ArrowUp: (index - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      items[next]?.focus();
    });
    return {
      open(anchor, items) {
        if (menu.matches(":popover-open") && owner === anchor) {
          menu.hidePopover();
          return;
        }
        // modal dialog는 바깥 노드를 inert 처리하므로 열린 dialog 안에 붙여 클릭·포커스가 되게 한다.
        const host = anchor.closest("dialog[open]") || document.body;
        if (menu.parentElement !== host) host.append(menu);
        owner?.setAttribute("aria-expanded", "false");
        owner = anchor;
        menu.replaceChildren(...items.map(({ label, run, danger }) => {
          const item = button(label, () => {
            menu.hidePopover();
            run();
          });
          item.setAttribute("role", "menuitem");
          if (danger) item.classList.add("account-menu-danger");
          return item;
        }));
        anchor.setAttribute("aria-expanded", "true");
        menu.showPopover({ source: anchor });
        const hostRect = host.getBoundingClientRect();
        const bounds = anchor.getBoundingClientRect();
        const width = menu.offsetWidth;
        const height = menu.offsetHeight;
        const maxRight = Math.min(innerWidth, hostRect.right) - 6;
        const maxBottom = Math.min(innerHeight, hostRect.bottom) - 6;
        const minLeft = Math.max(6, hostRect.left + 6);
        const minTop = Math.max(6, hostRect.top + 6);
        let left = Math.max(minLeft, Math.min(bounds.right - width, maxRight - width));
        let top = bounds.bottom + 4;
        if (top + height > maxBottom) top = Math.max(minTop, bounds.top - height - 4);
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
        menu.querySelector("button")?.focus({ preventScroll: true });
      },
      hide() {
        if (menu.matches(":popover-open")) menu.hidePopover();
      }
    };
  })();
  function chooser(ctx, tool, current) {
    const node = element("select");
    node.setAttribute("aria-label", names[tool] + " 프로필");
    for (const row of accountRows(ctx, tool).filter(available)) node.add(new Option(row.name, row.id ?? ""));
    if (!node.options.length) {
      const empty = new Option(window.wincmuxI18n.t("No registered profiles."), "");
      empty.disabled = true;
      node.add(empty);
      node.disabled = true;
    }
    if (current && !Array.from(node.options).some(option => option.value === current)) {
      const option = new Option(alias(ctx, tool, current), current);
      option.disabled = true;
      node.add(option);
    }
    node.value = current ?? "";
    if (node.selectedIndex === -1) node.selectedIndex = 0;
    return node;
  }
  function workspace(ctx, onSave) {
    const { box, body, error } = dialog("기본 프로필", ctx);
    box.classList.add("account-defaults");
    const scopeLabel = ctx.scope === "local" ? "Local default" : ctx.container ? "Container default" : "Server default";
    const changes = new Map();
    const t = window.wincmuxI18n.t;
    for (const tool of providers) {
      const group = element("div");
      group.className = "profile-default-group";
      group.append(element("strong", names[tool]));
      const field = (workspace, title, placeholder) => {
        const storage = key(ctx.scope, workspace, tool);
        const saved = read(storage, undefined);
        // A previously selected environment account can now be a named profile.
        const effective = saved === undefined ? undefined : configuredDefault(ctx,tool,saved);
        const select = chooser(ctx, tool, effective);
        select.dataset.level = workspace === null ? "scope" : "workspace";
        select.dataset.provider = tool;
        select.setAttribute("aria-label", names[tool] + " · " + t(title));
        if (!select.disabled) {
          select.add(new Option(t(placeholder), "@inherit"), 0);
          select.value = saved === undefined ? "@inherit" : (effective ?? "");
          select.onchange = () => changes.set(storage, {tool, value:select.value});
        }
        const label = element("label", title);
        label.append(select);
        group.append(label);
        return select;
      };
      const shared = field(null, scopeLabel, "Automatic");
      const override = field(ctx.workspace, "This workspace", "Use shared default");
      if (!override.disabled) {
        const update = () => {
          const profile = shared.value === "@inherit" ? shared.options[1] : shared.selectedOptions[0];
          override.options[0].text = t("Use shared default") + " · " + profile.text;
          shared.title = shared.selectedOptions[0].text;
          override.title = override.selectedOptions[0].text;
        };
        shared.addEventListener("change", update);
        override.addEventListener("change", update);
        update();
      }
      body.append(group);
    }
    body.append(element("p", "Workspace choices take priority. Changes apply to new terminals."), button("저장", () => {
      for (const {tool,value} of changes.values()) {
        if (value !== "@inherit" && !accountRows(ctx,tool).some(row => available(row) && row.id === (value || null))) {
          error.textContent = "도구 프로필 관리에서 계정 상태를 확인하고 워크스페이스 기본 프로필을 다시 선택하세요.";
          return;
        }
      }
      for (const [storage,{value}] of changes) {
        if (value === "@inherit") localStorage.removeItem(storage);
        else localStorage.setItem(storage, JSON.stringify(value || null));
      }
      catalogChanged(ctx.scope);
      box.close();
      onSave?.();
    }));
  }
  function manage(ctx, auth, initial = "claude", probe) {
    const { box, body, error, header, detail, close } = dialog("도구 프로필 관리", ctx);
    box.classList.add("account-manager");
    close.title = "닫기";
    close.innerHTML = paneIconMarkup("close");
    header.replaceChildren(header.querySelector("strong"), detail, close);
    let currentTab = initial;
    const onAdded = ({detail}) => {
      if (box.open && detail.scope===ctx.scope && (currentTab==="all" || currentTab===detail.tool) && !body.querySelector("form")) render(currentTab);
    };
    window.addEventListener("wincmux-profile-added",onAdded);
    window.addEventListener("wincmux-profile-refreshed",onAdded);
    window.addEventListener("wincmux-environment-account",onAdded);
    box.addEventListener("close",()=>{
      window.removeEventListener("wincmux-profile-added",onAdded);
      window.removeEventListener("wincmux-profile-refreshed",onAdded);
      window.removeEventListener("wincmux-environment-account",onAdded);
      profileActionMenu.hide();
    },{once:true});
    async function openLogin(tool, id, email) {
      try {
        if (tool === "cursor-agent" && (await probe(tool, id, false)).state === "cli_missing") {
          error.textContent = window.wincmuxI18n.t("Install Cursor in this environment before signing in.");
          return;
        }
        const terminal = await auth(tool,id,"login",email);
        if (!terminal) throw new Error("로그인 터미널을 열 수 없습니다. 다시 시도하세요.");
        forgetProfile(ctx.scope,tool,id);
        box.close();
        if (id) watchLogin(ctx,tool,id,probe);
        await terminal.focus?.();
      } catch (err) {
        render(tool);
        error.textContent = String(err.message ?? err);
      }
    }
    function loginButton(tool,row) {
      const node = button("Sign in", async event => {
        const login = event.currentTarget;
        login.disabled = true;
        try {
          if (row.id && login.dataset.renew !== "true") {
            const result = await inspect(ctx,tool,row.id,probe);
            if (!result || !login.isConnected || !box.open) return;
            if (result.connected) { error.textContent = result.message; return; }
            updateProfile(ctx,tool,row.id,{pending:true});
          }
          await openLogin(tool,row.id,row.expected);
        } catch (err) { error.textContent = String(err.message ?? err); }
        finally { login.disabled = false; }
      });
      labeledAction(node, "login");
      return node;
    }
    async function addAccount(tool,event) {
      const trigger = event.currentTarget;
      trigger.disabled = true;
      try {
        await probeEnvironment(ctx, tool, probe);
        if (!box.open) return;
        const pendingKey = signInKey(ctx,tool);
        const id = await navigator.locks.request(key(ctx.scope,tool),()=>{
          const id = localStorage.getItem(pendingKey) || crypto.randomUUID();
          localStorage.setItem(pendingKey,id);
          return id;
        });
        await openLogin(tool,id);
      } finally { trigger.disabled = false; }
    }
    function render(tool) {
      currentTab = tool;
      profileActionMenu.hide();
      const overviewMode = tool === "all";
      body.classList.toggle("account-overview", overviewMode);
      body.replaceChildren();
      error.textContent = "";
      const toolbar = element("div");
      toolbar.className = "account-manager-toolbar";
      const tabs = element("nav");
      tabs.className = "account-manager-tabs";
      tabs.setAttribute("aria-label", "Providers");
      const overview = button("All accounts", () => render("all"));
      overview.className = "account-tab";
      overview.setAttribute("aria-pressed", String(tool === "all"));
      overview.insertAdjacentHTML("afterbegin", paneIconMarkup("bothAgents"));
      tabs.append(overview);
      for (const provider of providers) {
        const tab = button(names[provider], () => render(provider));
        tab.className = "account-tab";
        tab.setAttribute("aria-pressed", String(provider === tool));
        tab.insertAdjacentHTML("afterbegin", providerIcon(provider));
        tabs.append(tab);
      }
      const tools = element("div");
      tools.className = "account-manager-tools";
      const settings = button("Default profiles", () => workspace(ctx, () => render(tool)));
      settings.dataset.action = "defaults";
      compactAction(settings, "settings");
      tools.append(settings);
      toolbar.append(tabs, tools);
      body.append(toolbar);
      body.append(Object.assign(element("p", "Applies to new terminals."), { className: "account-manager-hint" }));
      const storage = key(ctx.scope, tool);
      function edit(row, remove = false) {
        body.replaceChildren();
        const form = element("form");
        const label = element("label", remove ? "등록 해제할 프로필" : "별명");
        const input = element("input");
        input.value = row?.name ?? "";
        input.maxLength = 64;
        input.required = true;
        input.readOnly = remove;
        label.append(input);
        const submit = element("button", remove ? "등록 해제" : "저장");
        form.append(label);
        const refs = [];
        let replacement;
        if (remove) {
          const prefix = "wincmux.accounts.v1.";
          for (const storageKey of Object.keys(localStorage)) {
            if (!storageKey.startsWith(prefix)) continue;
            const parts = JSON.parse(storageKey.slice(prefix.length));
            if (parts.length === 3 && parts[0] === ctx.scope && parts[2] === tool && read(storageKey,null) === row.id) refs.push(storageKey);
          }
          if (refs.length) {
            const label = element("label", "Replacement for saved defaults");
            replacement = chooser(ctx,tool,configuredDefault(ctx, tool));
            Array.from(replacement.options).find(opt=>opt.value===row.id)?.remove();
            if (replacement.options.length) {
              if (replacement.selectedIndex === -1) replacement.selectedIndex = 0;
              label.append(replacement);
              form.append(label);
            }
          }
          form.append(element("p", "실행 중인 작업과 인증 파일은 유지됩니다."));
        }
        form.append(button("뒤로", () => render(tool)), submit);
        form.onsubmit = async event => {
          event.preventDefault();
          if (submit.disabled) return;
          const list = profiles(ctx, tool);
          const name = input.value.trim();
          if (row && !list.some(p => p.id === row.id)) { render(tool); return; }
          if (!remove && (!name || list.some(p => p.id !== row?.id && p.name === name))) {
            error.textContent = "비어 있지 않은 다른 이름을 입력하세요."; return;
          }
          const id = row.id;
          const next = list.filter(p => p.id !== id);
          if (!remove && row) list.find(p => p.id === id).name = name;
          for (const ref of refs) if (read(ref,null) === id) {
            if (replacement?.options.length) localStorage.setItem(ref, JSON.stringify(replacement.value || null));
            else localStorage.removeItem(ref);
          }
          localStorage.setItem(storage, JSON.stringify(row && !remove ? list : next));
          if (remove) forgetProfile(ctx.scope,tool,id);
          catalogChanged(ctx.scope);
          render(tool);
        };
        body.append(form);
        input.focus();
      }
      const groups = [];
      // Respect provider cooldowns and profile order while independent tools
      // load in parallel. Match the local pipe's three usage slots.
      async function loadGroups(batch) {
        const pending = groups.values();
        async function worker() {
          for (const group of pending) {
            for (const load of batch ? group.readers : group.uncached) {
              if (!tabs.isConnected) return;
              await load(batch);
            }
          }
        }
        await Promise.all(Array.from({length:Math.min(groups.length,3)},worker));
      }
      const visibleQuotas = new Map();
      const refresh = button("Refresh usage", async () => {
        refresh.disabled = true;
        try {
          await loadGroups(new Set());
        } finally { refresh.disabled = false; }
      });
      refresh.className = "quota-refresh";
      compactAction(refresh, "refresh");
      if (tool === "all") tools.append(refresh);
      else {
        const add = button("Add profile", event => addAccount(tool, event));
        add.className = "profile-add";
        labeledAction(add, "add");
        tools.append(add);
      }
      for (const provider of tool === "all" ? providers : [tool]) {
        const readers = [];
        const uncached = [];
        groups.push({readers,uncached});
        const cursor = provider === "cursor-agent";
        const heading = element("div");
        heading.className = "account-usage-heading";
        const headingTitle = element("strong", names[provider]);
        headingTitle.insertAdjacentHTML("afterbegin", providerIcon(provider));
        const addAccountBtn = button("Add account", event => addAccount(provider, event));
        labeledAction(addAccountBtn, "add");
        heading.append(headingTitle, addAccountBtn);
        const panel = element("section");
        panel.className = "quota-provider " + provider;
        if (tool === "all") panel.append(heading);
        body.append(panel);
        const rows = accountRows(ctx, provider);
        if (!rows.some(row => row.id === null) && !environmentAccount(ctx, provider)) {
          uncached.push(() => probeEnvironment(ctx, provider, probe));
        }
        if (!rows.length) {
          panel.append(Object.assign(element("p", "No registered profiles."), { className: "account-manager-hint" }));
        }
        const defaultId = configuredDefault(ctx, provider);
        for (const row of rows) {
          const item = element("article");
          item.className = "account-usage-row";
          if (row.id) { item.dataset.accountId = row.id; item.classList.add("account-row"); }
          else item.classList.add("account-environment");
          const identity = element("strong", row.name);
          identity.title = row.name;
          if (row.id) identity.dataset.i18nIgnore = "";
          const details = element("div");
          details.setAttribute("aria-live", "polite");
          const email = element("p", row.expected || "조회 중…");
          email.className = "profile-email";
          email.dataset.i18nIgnore = "";
          email.title = email.textContent;
          const title = element("div");
          title.className = "profile-identity";
          const nameLine = element("div");
          nameLine.className = "profile-name-line";
          nameLine.append(identity);
          const isDefault = defaultId === row.id;
          if (isDefault) {
            const badge = element("span", "Default");
            badge.className = "profile-default";
            badge.tabIndex = -1;
            nameLine.append(badge);
          }
          title.append(nameLine, email);
          function applyIdentity(name, emailText) {
            const raw = String(emailText ?? "").trim();
            const plain = raw.replace(/^등록 이메일 · /, "").replace(/^Registered email · /i, "");
            const nameTrim = String(name ?? "").trim();
            const same = nameTrim && plain && (nameTrim === plain || normalizeEmail(nameTrim) === normalizeEmail(plain));
            if (same || (!nameTrim && plain)) {
              identity.textContent = plain || nameTrim || "—";
              identity.title = identity.textContent;
              email.hidden = true;
              email.textContent = "";
              email.removeAttribute("title");
            } else {
              identity.textContent = nameTrim || "—";
              identity.title = identity.textContent;
              if (raw) {
                email.hidden = false;
                email.textContent = plain.includes("@") ? plain : raw;
                email.title = plain || raw;
              } else {
                email.hidden = true;
                email.textContent = "";
                email.removeAttribute("title");
              }
            }
          }
          applyIdentity(row.name, row.expected || "조회 중…");
          if (row.pending) details.textContent = "로그인 확인 필요";
          const readUsage = button("Check usage", () => load(true));
          compactAction(readUsage, "refresh");
          const actions = element("div");
          const login = loginButton(provider, row);
          login.hidden = !row.pending;
          actions.append(readUsage, login);
          if (dashboards[provider]) {
            const openDashboard = button("Open usage dashboard", async () => {
              try { await window.__TAURI__.core.invoke("open_terminal_url", { url: dashboards[provider] }); }
              catch (cause) { error.textContent = String(cause.message ?? cause); }
            });
            compactAction(openDashboard, "search");
            openDashboard.dataset.action = "usage-dashboard";
            actions.append(openDashboard);
          }
          if (!isDefault && available(row)) {
            const useAsDefault = button("Use as default profile", () => {
              if (!accountRows(ctx, provider).some(profile => profile.id === row.id && available(profile))) {
                render(tool);
                return;
              }
              saveWorkspaceDefault(ctx, provider, row.id);
              catalogChanged(ctx.scope);
              render(tool);
              body.querySelector(`.quota-provider.${provider} .profile-default`)?.focus();
            });
            useAsDefault.dataset.action = "set-default";
            compactAction(useAsDefault, "star");
            actions.append(useAsDefault);
          }
          if (row.id && overviewMode) {
            const manageBtn = button("Manage", () => {
              render(provider);
              body.querySelector('[data-account-id="' + CSS.escape(row.id) + '"] button')?.focus();
            });
            compactAction(manageBtn, "settings");
            actions.append(manageBtn);
          }
          if (row.id && tool !== "all") {
            const options = button("Manage", event => {
              profileActionMenu.open(event.currentTarget, [
                { label: "Edit nickname", run: () => edit(row) },
                { label: "Remove profile registration", run: () => edit(row, true), danger: true }
              ]);
            });
            options.className = "profile-options profile-icon-action";
            options.setAttribute("aria-haspopup", "menu");
            options.setAttribute("aria-expanded", "false");
            options.title = "Manage profile";
            options.setAttribute("aria-label", "Manage profile");
            options.innerHTML = paneIconMarkup("more");
            options.addEventListener("keydown", event => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                options.click();
              }
            });
            actions.append(options);
          }
          actions.className = "profile-actions";
          details.className = "profile-usage";
          item.append(title, actions, details);
          panel.append(item);
          function showQuota(usage,storage) {
            visibleQuotas.set(item,{storage,showQuota});
            item.dataset.quotaState = "ok";
            const summary = [usage.plan, usage.reset_label && window.wincmuxI18n.t("Resets {date}").replace("{date}", usage.reset_label),
              usage.note && window.wincmuxI18n.t(usage.note)].filter(Boolean);
            if (summary.length) {
              const meta = element("small",summary.join(" · "));
              meta.className = "quota-summary";
              details.append(meta);
            }
            for (const window of usage.windows) {
              const labels = {five_hour:"5시간",seven_day:"7일",18000:"5시간",604800:"7일",86400:"1일"};
              const period = labels[window.name] || (typeof window.name === "number" ? window.name / 3600 + "h" : window.name) || "사용 한도";
              const line = element("p");
              line.className = "quota-window";
              line.append(element("span",period),element("b",window.percent+"%"));
              const meter = element("progress"); meter.max = 100; meter.value = window.percent;
              meter.setAttribute("aria-label",period);
              line.append(meter);
              const date = window.reset == null ? null : new Date(typeof window.reset === "number" ? window.reset * 1000 : window.reset);
              if (!usage.reset_label) line.append(element("small",date && Number.isFinite(date.getTime()) ? "초기화 · " + date.toLocaleString() : "초기화 시각 미제공"));
              details.append(line);
            }
            const checked = element("small",(usage.shared ? "동일 계정 조회값 · " : "마지막 조회 · ") + new Date(usage.time).toLocaleTimeString());
            checked.className = "quota-checked";
            details.append(checked);
          }
          function restore() {
            if (row.id && (!available(row) || !row.identityChecked)) return false;
            const status = snapshot(snapshotKey(ctx.scope,provider,row.id),identityTTL);
            if (!status || renewalStatus(renewalKey(ctx.scope,provider,row.id)).needed) return false;
            const address = normalizeEmail(status.email);
            if (!address || (row.expected && normalizeEmail(row.expected) !== address)) return false;
            applyIdentity(row.name, status.email);
            const storage = usageKey(ctx.scope,provider,row.id,address,status.quota_scope);
            const saved = snapshot(storage,usageTTL);
            if (!saved) return false;
            showQuota({...saved,shared:saved.owner !== row.id},storage);
            return true;
          }
          async function load(manual=false) {
            if (readUsage.disabled || !item.isConnected) return;
            readUsage.disabled = true;
            visibleQuotas.delete(item);
            delete item.dataset.quotaState;
            login.dataset.renew = "false";
            setActionLabel(login, "Sign in");
            details.textContent = "조회 중…";
            try {
              const status = await cachedProbe(ctx,provider,row.id,false,probe,{manual});
              if (!item.isConnected) return;
              if (row.id && status.authenticated && (!row.identityChecked || row.pending || row.duplicate || row.mismatch || row.loginEmail !== normalizeEmail(status.email))) {
                const result = await inspect(ctx,provider,row.id,probe,status);
                if (!item.isConnected) return;
                if (!result) return;
                const nextRows = accountRows(ctx, provider);
                if (nextRows.length !== rows.length || configuredDefault(ctx, provider) !== defaultId) {
                  render(tool);
                  return;
                }
                const saved = profiles(ctx,provider).find(p=>p.id===row.id);
                if (saved?.duplicate) {
                  applyIdentity(row.name, status.email);
                  details.textContent = result.message;
                  return;
                }
                if (saved) applyIdentity(saved.name, status.email || row.expected || email.textContent);
              }
              applyIdentity(
                profiles(ctx, provider).find(p => p.id === row.id)?.name ?? row.name,
                status.authenticated ? (status.email || "계정 이메일 확인 불가") : (row.expected || "—")
              );
              if (cursor && status.state === "cli_missing") {
                login.hidden = true;
                details.textContent = "Install Cursor in this environment before signing in.";
                return;
              }
              if (!status.authenticated) {
                if (status.state === "signed_out") recordRenewal(ctx,provider,row,"signed_out");
                login.hidden = false; details.textContent = "로그인 필요"; return;
              }
              if (row.expected && normalizeEmail(status.email) !== normalizeEmail(row.expected)) {
                updateProfile(ctx,provider,row.id,{mismatch:true});
                if (normalizeEmail(status.email)) recordRenewal(ctx,provider,row,"signed_out");
                applyIdentity(row.name, row.expected);
                details.textContent = "등록 이메일 · " + row.expected;
                login.hidden = false;
                login.dataset.renew = "true";
                setActionLabel(login, "Sign in again");
                return;
              }
              login.hidden = true;
              recordRenewal(ctx, provider, row, "ok");
              const address = normalizeEmail(status.email);
              const storage = usageKey(ctx.scope,provider,row.id,address,status.quota_scope);
              let usage = await cachedProbe(ctx,provider,row.id,true,probe,{manual,email:address,quotaScope:status.quota_scope});
              if (!item.isConnected) return;
              details.replaceChildren();

              if (usage.state !== "ok") {
                const reason = { usage_unauthorized:"Usage access denied. Open the CLI, then refresh.", forbidden:"이 계정에는 사용량 조회 권한이 없습니다",
                  limited:"조회 요청이 많습니다. 잠시 후 다시 시도하세요.", python:"사용량을 조회하려면 이 환경에 Python 3가 필요합니다" };
                details.append(element("p",reason[usage.state] || "사용량 정보를 가져올 수 없습니다"));
                if (usage.until) details.append(element("small","다음 조회 · " + new Date(usage.until).toLocaleTimeString()));
                if (!usage.previous) return;
                usage = usage.previous;
              }
              if (manual === true && usage.state === "ok" && !details.childElementCount) {
                for (const [other,view] of visibleQuotas) {
                  if (view.storage !== storage) continue;
                  other.querySelector(".profile-usage").replaceChildren();
                  view.showQuota({...usage,shared:true},storage);
                }
              }
              showQuota(usage,storage);
            } catch { details.textContent = "계정 조회에 실패했습니다. 연결 상태를 확인하세요."; }
            finally { readUsage.disabled = false; }
          }
          readers.push(load);
          if (!restore()) uncached.push(load);
        }
      }
      if (tool === "all") window.wincmuxCustomAgents({ctx,body,box,error,element,button,refresh:()=>render("all")});
      refresh.disabled = true;
      void loadGroups().finally(() => { refresh.disabled = false; });
    }
    for (const tool of providers) {
      const pending = localStorage.getItem(signInKey(ctx,tool));
      if (pending) watchLogin(ctx,tool,pending,probe);
    }
    render(initial);
  }
  function choose(ctx, tool, current, start, running = false, anchor = null, manager = null) {
    const { body, box } = dialog(names[tool] + " 프로필 선택", ctx);
    box.classList.add("account-menu");
    const remember = element("input");
    remember.type = "checkbox";
    const label = element("label");
    label.className = "remember-profile";
    label.append(remember, element("span", "Remember for this workspace"));
    async function run(id,replace) {
      box.close();
      const launched = await start(tool,id,replace);
      if (launched && remember.checked && accountRows(ctx,tool).some(row => row.id === id && available(row))) {
        saveWorkspaceDefault(ctx,tool,id);
        catalogChanged(ctx.scope);
      }
    }
    function pick(id) {
      if (!running) { run(id,false); return; }
      box.classList.remove("account-menu"); box.removeAttribute("style");
      body.replaceChildren(element("strong",names[tool]+" · "+alias(ctx,tool,id)),
        button("새 창에서 시작",()=>run(id,false)),
        button("이 창에서 다시 시작",()=>body.replaceChildren(
          element("p","현재 작업을 종료하고 선택한 프로필로 새 대화를 시작합니다."),
          button("취소",()=>box.close()),button("종료하고 다시 시작",()=>run(id,true)))));
      body.querySelector("button").focus();
    }
    const rows = accountRows(ctx, tool).filter(available);
    for (const row of rows) {
      const item = button(row.name,()=>pick(row.id));
      item.setAttribute("aria-pressed", String(row.id === (current ?? null)));
      item.title=row.name; body.append(item);
    }
    if (rows.length) body.append(label);
    if (manager) body.append(button("도구 프로필 관리",()=>{box.close();manager(tool);}));
    const position = () => {
      if (!box.open || !box.classList.contains("account-menu")) return;
      const rect = anchor.getBoundingClientRect();
      const w=box.offsetWidth,h=box.offsetHeight;
      box.style.left = Math.max(8,Math.min(rect.left,innerWidth-w-8))+"px";
      box.style.top = Math.max(8,rect.bottom+6+h<=innerHeight ? rect.bottom+6 : Math.min(rect.top-h-6,innerHeight-h-8))+"px";
    };
    if (anchor) {
      position();
      window.addEventListener("resize",position);
      box.addEventListener("close",()=>window.removeEventListener("resize",position),{once:true});
    }
    (body.querySelector('button[aria-pressed="true"]') ?? body.querySelector("button"))?.focus();
  }
  function alias(ctx, tool, id) {
    return id ? profiles(ctx, tool).find(row => row.id === id)?.name ?? "해제된 프로필"
      : environmentAccount(ctx, tool)?.name ?? "Environment account";
  }
  function renderPaneTrigger(button, ctx, tool, id) {
    const profileName = alias(ctx, tool, id);
    const title = `${names[tool]} · ${profileName}`;
    if (button.dataset.profileTitle === title) return;
    button.dataset.profileTitle = title;
    button.dataset.tool = tool;
    button.title = title;
    button.setAttribute("aria-label", title);
    button.innerHTML = paneIcon[tool === "cursor-agent" ? "cursorAgent" : tool];
    const provider = element("span", names[tool]);
    provider.className = "pane-profile-tool";
    const profile = element("span", profileName);
    profile.className = "pane-profile-name";
    if (id) profile.setAttribute("data-i18n-ignore", "");
    button.append(provider, profile);
    button.insertAdjacentHTML("beforeend", paneIcon.expand);
  }
  window.wincmuxAccounts = { cliStarted, manage, workspace, selection, defaults, choose, alias, button, watchRenewal, localCatalog, renderPaneTrigger };
})();
