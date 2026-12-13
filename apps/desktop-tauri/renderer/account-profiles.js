(() => {
  "use strict";
  const providers = ["claude", "codex"];
  const names = { claude: "Claude Code", codex: "Codex" };
  const key = (...parts) => "wincmux.accounts.v1." + JSON.stringify(parts);
  function read(keyName, fallback) {
    const raw = localStorage.getItem(keyName);
    return raw ? JSON.parse(raw) : fallback;
  }
  function profiles(ctx, tool) {
    return read(key(ctx.scope, tool), []);
  }
  function catalogChanged(scope) {
    if (scope === "local") window.dispatchEvent(new Event("wincmux-local-account-catalog"));
  }
  function localCatalog() {
    const prefix = key("local").slice(0, -1) + ",";
    const defaults = Object.keys(localStorage).filter(storage => storage.startsWith(prefix)).flatMap(storage => {
      const [, workspace, tool, ...extra] = JSON.parse(storage.slice("wincmux.accounts.v1.".length));
      return !extra.length && providers.includes(tool) ? [[workspace, tool, read(storage, null)]] : [];
    });
    const entries = Object.fromEntries(providers.map(tool => [tool, profiles({ scope: "local" }, tool).map(row => ({
      id: row.id, name: row.name, blocked: row.pending ? "pending" : row.mismatch ? "account_mismatch" : row.duplicate ? "duplicate_account" : null,
    }))]));
    return { entries, defaults, fallback: { claude: entries.claude.find(row => !row.blocked)?.id ?? null } };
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
  // Cache only in this window. Auth sessions stay scoped to their own profile.
  const lookups = new Map();
  const cooldowns = new Map();
  const accountQuotas = new Map();
  function forgetProfile(scope,tool,id) {
    for (const usage of [false,true]) lookups.delete(key(scope,tool,id,usage));
  }
  function cachedProbe(ctx,tool,id,usage,probe,{manual=false,email="",quotaScope="",share=true}={}) {
    const cacheKey = key(ctx.scope,tool,id,usage);
    const providerKey = key(ctx.scope,tool);
    const now = Date.now();
    let entry = lookups.get(cacheKey);
    const accountKey = email && quotaScope ? key(ctx.scope,tool,email,quotaScope) : null;
    if (!entry || entry.email !== email || entry.accountKey !== accountKey) {
      entry = {email,accountKey};
      lookups.set(cacheKey,entry);
    }
    if (entry.pending) return entry.pending;
    const ttl = usage && entry.value?.state === "ok" && !manual ? 300000 : 30000;
    if (entry.value && now - entry.time < ttl) return entry.value;
    const shared = accountKey && accountQuotas.get(accountKey);
    if (usage && share && manual !== true && !entry.value && shared && now - shared.time < 300000) {
      return {...shared,shared:true};
    }
    const until = cooldowns.get(providerKey);
    if (usage && until > now) return {state:"limited",until,previous:entry.lastGood};
    entry.pending = Promise.resolve().then(()=>probe(tool,id,usage)).then(result=>{
      const time = Date.now();
      if (usage && result.state === "limited") {
        const until = time + Math.max(60,Number(result.retry_after) || 60)*1000;
        cooldowns.set(providerKey,until);
        result = {...result,until,previous:entry.lastGood};
      }
      if (usage && result.state === "ok") {
        result = {...result,time};
        entry.lastGood = result;
        if (accountKey) accountQuotas.set(accountKey,result);
      }
      if (usage && result.state === "expired") delete entry.lastGood;
      entry.value = result;
      entry.time = time;
      return result;
    }).finally(()=>{delete entry.pending;});
    return entry.pending;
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
        if (result?.connected) { forgetProfile(ctx.scope,tool,id); return; }
      }
    } catch { /* The manager can retry after a disconnect. */ }
    finally { monitoring.delete(token); }
  }
  function available(row) {
    return !row.pending && !row.mismatch && !row.duplicate;
  }
  const renewalKey = (scope, tool, id) => key("renewal", scope, tool, id);
  const renewalInterval = 30 * 60 * 1000;
  const environmentAccount = { id:null, name:"환경 기본 계정" };
  const renewalNotices = new Map();
  let noticeTimer;
  function recordRenewal(ctx, tool, row, state, delay = renewalInterval) {
    const storage = renewalKey(ctx.scope, tool, row.id);
    const prior = read(storage, {});
    const expired = state === "expired";
    const needed = expired || (state === "signed_out" && !!(row.id || prior.verified));
    const verified = state === "ok" || expired || !!prior.verified;
    localStorage.setItem(storage, JSON.stringify({ needed, verified, expired, next: Date.now() + delay }));
    window.dispatchEvent(new Event("wincmux-profile-health"));
    if (!needed) renewalNotices.delete(storage);
    if (!needed || (prior.needed && (!expired || prior.expired))) return;
    const t = window.wincmuxI18n.t;
    const profile = row.id ? row.name : t("Environment default account");
    const reason = expired ? t("Authorization expired · sign in again") : t("로그인 필요");
    renewalNotices.set(storage, [ctx.scopeLabel, names[tool], profile, reason].filter(Boolean).join(" · "));
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (!renewalNotices.size) return;
      const host = [...document.querySelectorAll("dialog[open]")].at(-1) || document.body;
      window.wincmuxToast.show([...renewalNotices.values()].join("\n"), "warning", host);
      renewalNotices.clear();
    }, 200);
  }
  function watchRenewal(context, probe, trigger) {
    const badge = element("span");
    badge.className = "account-renewal-badge";
    badge.hidden = true;
    badge.setAttribute("aria-hidden", "true");
    trigger.append(badge);
    const label = trigger.getAttribute("aria-label") || trigger.textContent.trim();
    const t = window.wincmuxI18n.t;
    const candidates = ctx => providers.flatMap(tool => [environmentAccount, ...profiles(ctx, tool)]
      .filter(row => row === environmentAccount || (row.id && row.identityChecked && !row.pending && !row.duplicate))
      .map(row => ({ tool, row, storage: renewalKey(ctx.scope, tool, row.id) })));
    function paint() {
      const ctx = context();
      const count = ctx ? candidates(ctx).filter(({storage}) => read(storage, {}).needed).length : 0;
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
        for (const { tool, row, storage } of candidates(ctx)) {
          if (context()?.scope !== ctx.scope) break;
          if (read(storage, {}).next > Date.now()) continue;
          await navigator.locks.request(storage, { ifAvailable: true }, async lock => {
            const before = read(storage, {});
            if (!lock || before.next > Date.now()) return;
            let state;
            let delay = 300000;
            try {
              const request = (tool, id, usage) => probe(ctx, tool, id, usage);
              const status = await cachedProbe(ctx, tool, row.id, false, request);
              if (context()?.scope !== ctx.scope) return;
              const email = normalizeEmail(status.email);
              if (status.state === "signed_out" || (status.authenticated && email && row.expected && email !== normalizeEmail(row.expected))) {
                state = "signed_out";
                delay = renewalInterval;
              } else if (status.authenticated) {
                const usage = await cachedProbe(ctx, tool, row.id, true, request, {email,quotaScope:status.quota_scope,share:false});
                if (usage.state === "expired" || usage.state === "ok") {
                  state = usage.state;
                  delay = renewalInterval;
                } else if (usage.state === "forbidden" || usage.state === "python") {
                  delay = renewalInterval;
                } else if (usage.until) {
                  delay = Math.max(delay, usage.until - Date.now());
                }
              }
            } catch { /* A connection or CLI failure does not establish expiry. */ }
            if (context()?.scope !== ctx.scope || (row.id && !profiles(ctx, tool).some(item => item.id === row.id))) return;
            if (read(storage, {}).next !== before.next) return;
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
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", paint);
    window.addEventListener("wincmux-profile-health", paint);
    window.addEventListener("wincmux-profile-added", refresh);
    window.addEventListener("wincmux-profile-context", refresh);
    setInterval(refresh, 60000);
    refresh();
  }
  function defaults(ctx) {
    return Object.fromEntries(providers.map(tool => {
      const storage = key(ctx.scope, ctx.workspace, tool);
      const saved = localStorage.getItem(storage);
      if (saved !== null) return [tool, JSON.parse(saved)];
      const first = ctx.scope === "local" && tool === "claude" ? profiles(ctx, tool).find(available) : null;
      if (first) {
        localStorage.setItem(storage, JSON.stringify(first.id));
        catalogChanged(ctx.scope);
      }
      return [tool, first?.id ?? null];
    }));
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
  function dialog(title, ctx) {
    const box = element("dialog");
    box.className = "account-dialog";
    box.setAttribute("aria-label", title);
    const header = element("header");
    const close = button("×", () => box.close());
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
    return { box, body, error };
  }
  function chooser(ctx, tool, current) {
    const node = element("select");
    node.setAttribute("aria-label", names[tool] + " 프로필");
    node.add(new Option("환경 기본", ""));
    for (const row of profiles(ctx, tool).filter(available)) node.add(new Option(row.name, row.id));
    node.value = current ?? "";
    return node;
  }
  function workspace(ctx) {
    const { box, body } = dialog("기본 프로필", ctx);
    const fields = providers.map(tool => {
      const label = element("label", names[tool]);
      const select = chooser(ctx, tool, defaults(ctx)[tool]);
      label.append(select);
      body.append(label);
      return [tool, select];
    });
    body.append(element("p", "새로 여는 터미널부터 적용됩니다."), button("저장", () => {
      for (const [tool, select] of fields) localStorage.setItem(key(ctx.scope, ctx.workspace, tool), JSON.stringify(select.value || null));
      catalogChanged(ctx.scope);
      box.close();
    }));
  }
  function manage(ctx, auth, initial = "claude", probe) {
    const { box, body, error } = dialog("도구 프로필 관리", {label:ctx.scopeLabel || ctx.label});
    let currentTab = initial;
    const onAdded = ({detail}) => {
      if (box.open && detail.scope===ctx.scope && (currentTab==="all" || currentTab===detail.tool) && !body.querySelector("form")) render(currentTab);
    };
    window.addEventListener("wincmux-profile-added",onAdded);
    box.addEventListener("close",()=>window.removeEventListener("wincmux-profile-added",onAdded),{once:true});
    async function openLogin(tool, id, email) {
      try {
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
      return button("로그인", async event => {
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
    }
    async function addAccount(tool,event) {
      const trigger = event.currentTarget;
      trigger.disabled = true;
      try {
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
      body.replaceChildren();
      error.textContent = "";
      const tabs = element("nav");
      const overview = button("전체 계정", () => render("all"));
      overview.setAttribute("aria-pressed", String(tool === "all"));
      tabs.append(overview);
      for (const provider of providers) {
        const tab = button(names[provider], () => render(provider));
        tab.setAttribute("aria-pressed", String(provider === tool));
        tabs.append(tab);
      }
      body.append(tabs);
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
            const label = element("label", "기본값을 사용하는 워크스페이스 " + refs.length + "개 · 대체 프로필");
            replacement = chooser(ctx,tool,null);
            Array.from(replacement.options).find(opt=>opt.value===row.id)?.remove();
            label.append(replacement); form.append(label);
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
          for (const ref of refs) if (read(ref,null) === id) localStorage.setItem(ref, JSON.stringify(replacement?.value || null));
          localStorage.setItem(storage, JSON.stringify(row && !remove ? list : next));
          catalogChanged(ctx.scope);
          render(tool);
        };
        body.append(form);
        input.focus();
      }
      const readers = [];
      const refresh = button("사용량 새로고침", async () => {
        refresh.disabled = true;
        try {
          for (const load of readers) {
            if (!refresh.isConnected) break;
            await load("batch");
          }
        } finally { refresh.disabled = false; }
      });
      refresh.className = "quota-refresh";
      if (tool === "all") body.append(refresh);
      for (const provider of tool === "all" ? providers : [tool]) {
        const heading = element("div");
        heading.className = "account-usage-heading";
        heading.append(element("strong",names[provider]),button("+ 계정 추가",event=>addAccount(provider,event)));
        const panel = element("section");
        panel.className = "quota-provider " + provider;
        if (tool === "all") panel.append(heading);
        else {
          const add = button("+ 프로필 추가",event=>addAccount(provider,event));
          add.className = "profile-add";
          body.append(add);
        }
        body.append(panel);
        for (const row of [environmentAccount,...profiles(ctx,provider)]) {
          const item = element("article");
          item.className = "account-usage-row";
          if (row.id) { item.dataset.accountId = row.id; item.classList.add("account-row"); }
          else item.classList.add("account-environment");
          const identity = element("strong",row.name);
          identity.title = row.name;
          if (row.id) identity.dataset.i18nIgnore = "";
          const details = element("div");
          details.setAttribute("aria-live","polite");
          const email = element("p",row.expected ? "등록 이메일 · " + row.expected : "조회 중…");
          email.className = "profile-email";
          email.dataset.i18nIgnore = "";
          const title = element("div");
          title.className = "profile-identity";
          title.append(identity,email);
          if (row.pending) details.textContent = "로그인 확인 필요";
          const readUsage = button("사용량 조회",()=>load(true));
          const actions = element("div");
          const login = loginButton(provider,row);
          login.hidden = !row.pending;
          actions.append(readUsage,login);
          if (row.id && tool === "all") actions.append(button("계정 관리",()=>{
            render(provider);
            body.querySelector('[data-account-id="'+CSS.escape(row.id)+'"] button')?.focus();
          }));
          if (row.id && tool !== "all") {
            const options = element("details");
            options.className = "profile-options";
            const summary = element("summary","관리");
            const menu = element("div");
            menu.className = "profile-menu-actions";
            menu.append(button("별명 변경",()=>edit(row)),button("등록 해제",()=>edit(row,true)));
            options.append(summary,menu);
            actions.append(options);
          }
          actions.className = "profile-actions";
          details.className = "profile-usage";
          item.append(title,actions,details);
          panel.append(item);
          async function load(manual=false) {
            if (readUsage.disabled || !item.isConnected) return;
            readUsage.disabled = true;
            delete item.dataset.quotaState;
            login.dataset.renew = "false";
            login.textContent = "로그인";
            details.textContent = "조회 중…";
            try {
              const status = await cachedProbe(ctx,provider,row.id,false,probe,{manual});
              if (!item.isConnected) return;
              if (row.id && status.authenticated && (!row.identityChecked || row.pending || row.duplicate || row.mismatch || row.loginEmail !== normalizeEmail(status.email))) {
                const result = await inspect(ctx,provider,row.id,probe,status);
                if (!item.isConnected) return;
                if (!result) return;
                const saved = profiles(ctx,provider).find(p=>p.id===row.id);
                if (saved?.duplicate) {
                  email.textContent = status.email;
                  details.textContent = result.message;
                  return;
                }
                if (saved) { identity.textContent = saved.name; identity.title = saved.name; }
              }
              email.textContent = status.authenticated ? status.email || "계정 이메일 확인 불가" : row.expected ? "등록 이메일 · " + row.expected : "—";
              if (!status.authenticated) {
                if (status.state === "signed_out") recordRenewal(ctx,provider,row,"signed_out");
                login.hidden = false; details.textContent = "로그인 필요"; return;
              }
              if (row.expected && normalizeEmail(status.email) !== normalizeEmail(row.expected)) {
                updateProfile(ctx,provider,row.id,{mismatch:true});
                if (normalizeEmail(status.email)) recordRenewal(ctx,provider,row,"signed_out");
                details.textContent = "등록 이메일 · " + row.expected;
                login.hidden = false;
                login.dataset.renew = "true";
                login.textContent = "다시 로그인";
                return;
              }
              login.hidden = true;
              email.title = email.textContent;
              let usage = await cachedProbe(ctx,provider,row.id,true,probe,{manual,email:normalizeEmail(status.email),quotaScope:status.quota_scope});
              if (!item.isConnected) return;
              if (!usage.shared && (usage.state === "expired" || usage.state === "ok")) recordRenewal(ctx,provider,row,usage.state);
              details.replaceChildren();

              if (usage.state !== "ok") {
                login.dataset.renew = String(usage.state === "expired");
                if (usage.state === "expired") {
                  item.dataset.quotaState = "expired";
                  login.hidden = false;
                  login.textContent = "다시 로그인";
                }
                const reason = { expired:"인증 만료 · 다시 로그인하세요", forbidden:"이 계정에는 사용량 조회 권한이 없습니다",
                  limited:"조회 요청이 많습니다. 잠시 후 다시 시도하세요.", python:"사용량을 조회하려면 이 환경에 Python 3가 필요합니다" };
                details.append(element("p",reason[usage.state] || "사용량 정보를 가져올 수 없습니다"));
                if (usage.until) details.append(element("small","다음 조회 · " + new Date(usage.until).toLocaleTimeString()));
                if (!usage.previous) return;
                usage = usage.previous;
              }
              item.dataset.quotaState = "ok";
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
                line.append(element("small",date && Number.isFinite(date.getTime()) ? "초기화 · " + date.toLocaleString() : "초기화 시각 미제공"));
                details.append(line);
              }
              const checked = element("small",(usage.shared ? "동일 계정 조회값 · " : "마지막 조회 · ") + new Date(usage.time).toLocaleTimeString());
              checked.className = "quota-checked";
              details.append(checked);
            } catch { details.textContent = "계정 조회에 실패했습니다. 연결 상태를 확인하세요."; }
            finally { readUsage.disabled = false; }
          }
          readers.push(load);
        }
      }
      if (tool === "all") window.wincmuxCustomAgents({ctx,body,box,error,element,button,refresh:()=>render("all")});
      void (async () => {
        for (const load of readers) {
          if (!tabs.isConnected) break;
          await load();
        }
      })();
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
    function run(id,replace) { box.close(); start(tool,id,replace); }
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
    for (const row of [{id:null,name:"환경 기본"},...profiles(ctx,tool).filter(available)]) {
      const item = button((row.id === (current ?? null) ? "✓  " : "") + row.name,()=>pick(row.id));
      item.title=row.name; body.append(item);
    }
    if (manager) body.append(button("도구 프로필 관리",()=>{box.close();manager(tool);}));
    const position = () => {
      if (!box.open || !box.classList.contains("account-menu")) return;
      const rect = anchor.getBoundingClientRect();
      const w=box.offsetWidth,h=box.offsetHeight;
      box.style.left = Math.max(8,Math.min(rect.left,innerWidth-w-8))+"px";
      box.style.top = Math.max(8,rect.bottom+6+h<=innerHeight ? rect.bottom+6 : Math.min(rect.top-h-6,innerHeight-h-8))+"px";
    };
    position();
    window.addEventListener("resize",position);
    box.addEventListener("close",()=>window.removeEventListener("resize",position),{once:true});
    body.querySelector("button").focus();
  }
  function alias(ctx, tool, id) {
    return profiles(ctx, tool).find(row => row.id === id)?.name ?? (id ? "해제된 프로필" : "환경 기본");
  }
  window.wincmuxAccounts = { manage, workspace, selection, defaults, choose, alias, button, watchRenewal, localCatalog };
})();
