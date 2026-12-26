const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, portNumber, connect } = require("./benchmark.cjs");

async function run() {
  const root = path.resolve(__dirname,"../../..");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),"wincmux-accounts-"));
  const artifacts = path.join(root,"artifacts","account-profiles");
  fs.mkdirSync(artifacts,{recursive:true});
  let port = await portNumber();
  const fixtureDir = path.join(temp,"bin");
  fs.mkdirSync(fixtureDir);
  fs.writeFileSync(path.join(fixtureDir,"claude.cmd"),'@echo off\r\nif "%1"=="--session-id" (echo PROFILE_DIR=%CLAUDE_CONFIG_DIR% & exit /b 0)\r\nif "%1"=="" if exist "%CLAUDE_CONFIG_DIR%\\qa-user.txt" (node "%~dp0qa-claude.cjs" & exit /b 0)\r\nif "%2"=="status" if exist "%CLAUDE_CONFIG_DIR%\\qa-user.txt" (node "%~dp0qa-status.cjs" & exit /b 0)\r\nif "%2"=="status" (echo {"loggedIn":true,"email":"local@example.org"} & exit /b 0)\r\nexit /b 1\r\n');
  fs.writeFileSync(path.join(fixtureDir,"qa-status.cjs"),`
    const email = require("node:fs").readFileSync(require("node:path").join(process.env.CLAUDE_CONFIG_DIR,"qa-user.txt"),"utf8");
    console.log(JSON.stringify({loggedIn:true,email}));
  `);
  fs.writeFileSync(path.join(fixtureDir,"qa-claude.cjs"),`
    const fs = require("node:fs"), path = require("node:path");
    const dir = process.env.CLAUDE_CONFIG_DIR;
    const config = JSON.parse(fs.readFileSync(path.join(dir,".claude.json")));
    if (!config.hasCompletedOnboarding) throw Error("Interactive onboarding required");
    console.log(config.oauthAccount.emailAddress);
    if (process.env.WINCMUX_QA_CLAUDE_EXE) {
      const output = require("node:child_process").execFileSync(process.env.WINCMUX_QA_CLAUDE_EXE,["auth","status","--json"],{
        env:{...process.env,HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1"}, timeout:20000
      });
      const status = JSON.parse(output);
      if (status.loggedIn && status.storedClaudeAiLogin) console.log("IDENTITY_"+status.email);
    }
  `);
  fs.writeFileSync(path.join(fixtureDir,"codex.cmd"),'@echo off\r\nif "%2"=="--device-auth" (echo LOGIN_TERMINAL_READY & exit /b 0)\r\nif exist "%CODEX_HOME%\\auth.json" exit /b 0\r\nexit /b 1\r\n');
  fs.writeFileSync(path.join(fixtureDir,"cursor-agent.cmd"),'@echo off\r\nnode "%~dp0qa-cursor.cjs" %*\r\n');
  fs.writeFileSync(path.join(fixtureDir,"qa-cursor.cjs"),`
    const fs=require("node:fs"), path=require("node:path"), assert=require("node:assert/strict");
    const dir=process.env.CURSOR_CONFIG_DIR;
    if (!dir || path.basename(dir)==="default-cursor") { console.log("Logged in as environment@example.org"); process.exit(0); }
    assert.equal(process.env.APPDATA,path.join(dir,"roaming"));
    assert.equal(process.env.XDG_CONFIG_HOME,path.join(dir,"xdg"));
    assert.equal(process.env.CURSOR_API_KEY,undefined);
    assert.equal(process.env.CURSOR_AUTH_TOKEN,undefined);
    const marker=path.join(dir,"login.txt");
    if (process.argv[2]==="--trust") {
      assert.ok(fs.existsSync(marker));
      process.stdin.setRawMode(true);
      process.stdout.write("→ Plan, search, build anything");
      let typed="";
      process.stdin.on("data",data=>{
        typed+=data.toString();
        if(typed.endsWith("\\x03\\x03")) process.exit(0);
        if(typed==="/usage")console.log("\\r\\n/usage Show plan and on-demand usage");
        if(typed==="/usage\\r") console.log("\\r\\nUsage • Pro   Resets Dec 28\\r\\nIncluded 7% used\\r\\nAuto 8% used\\r\\nAPI 0% used\\r\\nOn-Demand Disabled\\r\\nEsc to close");
      });
    } else if (process.argv[2]==="login") fs.writeFileSync(marker,path.basename(dir)+"@example.org");
    else if (fs.existsSync(marker)) console.log("✓ Logged in as "+fs.readFileSync(marker,"utf8"));
    else { console.log("Not logged in"); process.exitCode=1; }
  `);
  const pipe = "\\\\.\\pipe\\wincmux-accounts-"+randomUUID();
  const startTestApp = () => spawn(process.env.WINCMUX_ACTIVITY_TEST_EXE || path.join(root,"apps/desktop-tauri/src-tauri/target/release/wincmux-tauri.exe"),["--benchmark-hidden"],{
    windowsHide:true,stdio:"ignore",env:{...process.env, ...((process.argv.includes("--live-usage") || process.argv.includes("--cursor-live")) ? {} : {[Object.keys(process.env).find(key => key.toUpperCase() === "PATH")]:fixtureDir+";"+process.env.PATH, CLAUDE_CONFIG_DIR:path.join(temp,"default-claude"),CODEX_HOME:path.join(temp,"default-codex"),CLAUDE_CODE_OAUTH_TOKEN:"",ANTHROPIC_API_KEY:"fixture-only",OPENAI_API_KEY:"fixture-only",CURSOR_CONFIG_DIR:path.join(temp,"default-cursor"),CURSOR_API_KEY:"fixture-only",CURSOR_AUTH_TOKEN:"fixture-only"}),
      WINCMUX_TAURI_DATA_DIR:path.join(temp,"data"),WINCMUX_TAURI_PIPE:pipe,
      WEBVIEW2_USER_DATA_FOLDER:path.join(temp,"webview"),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port+" --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling"}
  });
  let child = startTestApp();
  let cdp;
  try {
    cdp=await connect(port,child);
    const ev=code=>cdp.eval(code);
    await until(()=>ev('typeof state!=="undefined" && state.bootstrapReady && !!window.wincmuxAccounts'),"app");
    if (process.argv.includes("--cursor-live")) {
      await ev(`window.cursorReads=0;
        window.showCursor=()=>wincmuxAccounts.manage({scope:"qa-cursor",workspace:"test",label:"Local QA"},()=>{},"cursor-agent",
        async (tool,id,usage=false)=>{
          const result=await rpc("account.status",{tool,usage,account_profiles:{[tool]:id}});
          if(usage){cursorReads++;return result}
          return {...result,email:result.authenticated?"demo@example.org":null};
        });
        showCursor()`);
      await until(()=>ev('document.querySelector(".cursor-agent progress") && !!document.querySelector(".cursor-agent .quota-summary")'),"live Cursor usage",35000)
        .catch(async err=>{throw Error(err.message+" "+await ev('document.querySelector(".cursor-agent .profile-usage")?.textContent'))});
      const summary=()=>ev('document.querySelector(".account-manager[open] .quota-summary").textContent');
      const result=await summary();
      assert.match(result,/초기화|Resets/);
      console.log(result,await ev('[...document.querySelectorAll(".cursor-agent progress")].map(n=>[n.ariaLabel,n.value])'));
      const clip=await ev('(()=>{const r=document.querySelector(".account-manager[open]").getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height,scale:1}})()');
      fs.writeFileSync(path.join(artifacts,"cursor-usage-live.png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
      await ev('document.querySelector(".account-manager[open]").close();showCursor()');
      assert.equal(await summary(),result);
      assert.equal(await ev("cursorReads"),1);
      return;
    }
    if (process.argv.includes("--shared-defaults")) {
      await ev(`window.sharedTest = (() => {
        const ctx = {scope:"qa-server",workspace:"/a",label:"SSH QA · /a"};
        const key = (...parts) => "wincmux.accounts.v1."+JSON.stringify(parts);
        const rows = ["first","second"].map(id=>({id,name:id,identityChecked:true,loginEmail:id+"@example.org"}));
        localStorage.setItem(key(ctx.scope,"claude"),JSON.stringify(rows));
        localStorage.setItem(key(ctx.scope,"/b","claude"),JSON.stringify("first"));
        const open = () => wincmuxAccounts.workspace(ctx);
        const change = (level,value) => {
          const select = document.querySelector(".account-defaults[open] select[data-provider=claude][data-level="+level+"]");
          select.value=value;
          select.dispatchEvent(new Event("change"));
        };
        const save = () => document.querySelector(".account-defaults[open] section button").click();
        const get = () => ["/a","/b","/c"].map(workspace=>wincmuxAccounts.defaults({...ctx,workspace}).claude);
        const pick = (success,remember) => {
          wincmuxAccounts.choose(ctx,"claude","second",async()=>success);
          const menu=document.querySelector(".account-menu[open]");
          if (remember) menu.querySelector("input").click();
          menu.querySelector("button[title=first]").click();
        };
        return {ctx,key,open,change,save,get,pick};
      })()`);
      const action = code => ev(`(()=>{const {ctx,key,open,change,save,get,pick}=sharedTest; ${code}})()`);
      await action('open();change("scope","second")');
      await until(()=>ev('document.querySelector(".account-defaults[open]")?.textContent.includes("second")'),"scope defaults");
      const clip=await ev('(()=>{const r=document.querySelector(".account-defaults").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()');
      fs.writeFileSync(path.join(artifacts,"shared-defaults.png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
      assert.deepEqual(await action('save();return get()'),["second","first","second"]);
      await action('pick(false,true)');
      await action('pick(true,false)');
      assert.deepEqual(await action('return get()'),["second","first","second"]);
      await action('pick(true,true)');
      assert.deepEqual(await action('return get()'),["first","first","second"]);
      assert.deepEqual(await action('open();change("workspace","@inherit");save();return get()'),["second","first","second"]);
      assert.equal(await action('return wincmuxAccounts.defaults({...ctx,scope:"other"}).claude'),null);
      assert.deepEqual(await action(`
        localStorage.setItem(key(ctx.scope,"claude","environment"),JSON.stringify({authenticated:true,email:"second@example.org"}));
        localStorage.setItem(key(ctx.scope,null,"claude"),"null");
        open();
        const field = document.querySelector(".account-defaults[open] [data-provider=claude][data-level=scope]");
        const selected = field.value;
        save();
        return [selected,...get()];
      `),["second","second","first","second"]);
      await action('open();change("scope","second");save()');
      await action(`window.qaRefreshes=0;
        const trigger=document.createElement("button");
        wincmuxAccounts.watchRenewal(()=>ctx,async(_,tool,id)=>{
          if(tool==="claude" && id==="first") {qaRefreshes++;return {authenticated:true,email:"first@example.org"};}
          return {state:"unavailable"};
        },trigger)`);
      await until(()=>ev('qaRefreshes===1'),"initial account check");
      await action('wincmuxAccounts.cliStarted(ctx,"claude","first");wincmuxAccounts.cliStarted(ctx,"claude","first")');
      await until(()=>ev('qaRefreshes===2'),"CLI start bypasses identity cache");
      await ev("rpc('runtime.shutdown_all',{confirmed:true})");
      cdp.close();
      cdp = null;
      const stopped = new Promise(resolve=>child.once("exit",resolve));
      child.kill();
      await stopped;
      port = await portNumber();
      child = startTestApp();
      cdp = await connect(port,child);
      await until(()=>ev('typeof state!=="undefined" && state.bootstrapReady && !!window.wincmuxAccounts'),"app restart");
      assert.deepEqual(await ev('["/a","/b","/c"].map(workspace=>wincmuxAccounts.selection({scope:"qa-server",workspace}).claude)'),["second","first","second"]);
      console.log("Shared defaults, workspace precedence, cancelled launches, opt-in, CLI refresh and app restart verified");
      return;
    }
    if (process.argv.includes("--profile-defaults")) {
      await ev(`window.defaultsFixture = (() => {
        const ctx = {scope:"profile-defaults",workspace:"project-a",label:"프로필 테스트"};
        const first = {id:"first",name:"개인 Pro",loginEmail:"first@example.org",identityChecked:true};
        const second = {id:"second",name:"업무 Pro",loginEmail:"second@example.org",identityChecked:true};
        const storage = (...parts) => "wincmux.accounts.v1." + JSON.stringify([ctx.scope,...parts]);
        const write = (parts,value) => localStorage.setItem(storage(...parts),JSON.stringify(value));
        const defaults = workspace => wincmuxAccounts.selection({...ctx,workspace}).claude;
        const open = () => wincmuxAccounts.manage(ctx,()=>{},"all",async (tool,id,usage) => {
          if (usage) return tool === "claude" && id === null
            ? {state:"forbidden"} : {state:"ok",windows:[{name:"five_hour",percent:25}]};
          if (tool !== "claude") return {authenticated:false,state:"signed_out"};
          if (id) return {authenticated:true,email:id+"@example.org"};
          return window.profileEnvironmentStatus ?? {authenticated:true,email:"first@example.org"};
        });
        return {first,second,write,defaults,open};
      })();`);
      const set = code => ev(`(()=>{const {first,second,write,defaults,open}=defaultsFixture; ${code}})()`);
      assert.deepEqual(await set(`write(["claude"],[first]);write(["claude","environment"],true);
        write(["project-a","claude"],null);return [defaults("project-a"),defaults("project-b")];`), ["first","first"]);
      assert.deepEqual(await set(`write(["claude"],[first,second]);write(["project-b","claude"],"missing");
        return [defaults("project-a"),defaults("project-b")];`), ["first","first"]);
      await set('open()');
      await until(()=>ev('document.querySelector(".claude [data-account-id=second] progress")?.value===25'),"registered accounts loaded");
      assert.equal(await ev('document.querySelectorAll(".account-manager .account-environment").length'),0);
      assert.equal(await ev('document.querySelector(".claude .profile-default").closest("article").dataset.accountId'),"first");
      await ev('document.querySelector(".claude [data-account-id=second] [data-action=set-default]").click()');
      assert.deepEqual(await set('return [defaults("project-a"),defaults("project-b")];'),["second","first"]);
      assert.equal(await ev('document.activeElement.closest("article").dataset.accountId'),"second");
      try {
        await cdp.request("Emulation.setDeviceMetricsOverride",{width:420,height:720,deviceScaleFactor:1,mobile:false});
        await until(()=>ev('innerWidth===420'),"narrow profile manager");
        assert.ok(await ev('[...document.querySelectorAll(".account-manager[open],.claude .account-usage-row")].every(n=>n.scrollWidth<=n.clientWidth+1)'));
        const {data}=await cdp.request("Page.captureScreenshot",{format:"png",fromSurface:true});
        fs.writeFileSync(path.join(artifacts,"profile-defaults-narrow.png"),Buffer.from(data,"base64"));
      } finally { await cdp.request("Emulation.clearDeviceMetricsOverride"); }
      await ev('document.querySelector(".account-manager[open]").close()');
      assert.deepEqual(await set(`write(["claude","environment"],{authenticated:true,email:"existing@example.org"});
        write(["project-c","claude"],null);
        return [defaults("project-a"),defaults("project-b"),defaults("project-c")];`),["second","first",null]);
      assert.deepEqual(await set(`write(["claude"],[first,{...second,duplicate:"first"}]);
        return [defaults("project-a"),defaults("project-b"),defaults("project-c")];`),["first","first",null]);
      await set(`write(["claude"],[first,second]); window.profileEnvironmentStatus = {authenticated:false}; open();`);
      const environmentRow = ".account-manager[open] .claude .account-environment";
      await until(()=>ev(`document.querySelector("${environmentRow} .profile-icon-action")?.disabled === false`),"environment profile available for refresh");
      await ev(`document.querySelector("${environmentRow} .profile-icon-action").click()`);
      await until(()=>ev(`!document.querySelector("${environmentRow}") && document.querySelector(".claude [data-account-id=second] progress")?.value===25`),"unconfirmed environment hides after status refresh");
      assert.deepEqual(await set('return [defaults("project-a"),defaults("project-b"),defaults("project-c")];'),["second","first","first"]);
      console.log("Verified profile assignment, legacy environment deduplication, confirmed environment selection, workspace isolation, and narrow layout");
      return;
    }
    if (process.argv.includes("--overview")) {
      const initialRefresh=await ev(`window.calls=[];
        const ctx={scope:"overview",workspace:"qa",label:"로컬 Windows 사용자"};
        for(const provider of ["claude","codex"]){
          const rows=[{id:"personal",name:"기본-프로",loginEmail:"alex@example.org",expected:"alex@example.org",identityChecked:true}];
          if(provider==="claude") rows.push({id:"work",name:"업무용",loginEmail:"work@example.org",expected:"work@example.org",identityChecked:true});
          localStorage.setItem("wincmux.accounts.v1."+JSON.stringify([ctx.scope,provider]),JSON.stringify(rows));
        }
        window.inFlight=new Set();window.peak=0;window.overlap=false;
        window.started=performance.now();
        window.openOverview=()=>wincmuxAccounts.manage(ctx,()=>{},"all",async(tool,id,usage)=>{
          calls.push([tool,id,usage]);
          if(usage){
            if(inFlight.has(tool))window.overlap=true;
            inFlight.add(tool);
            window.peak=Math.max(peak,inFlight.size);
            await new Promise(resolve=>setTimeout(resolve,150));
            inFlight.delete(tool);
            window.elapsed=performance.now()-started;
          }
          if(usage && tool==="cursor-agent")return {state:"ok",plan:"Pro",reset_label:"12월 28일",note:"On-Demand · Disabled",
            windows:[{name:"Included",percent:7},{name:"Auto",percent:8},{name:"API",percent:0}]};
          if(!usage)return {authenticated:true,email:id==="work"?"work@example.org":"alex@example.org",quota_scope:"org",token:"do-not-cache"};
          return {state:"ok",windows:tool==="codex"?[{name:"seven_day",percent:27}]:[
            {name:"five_hour",percent:id==="work"?46:window.personalUsage??100,reset:1796961600},
            {name:"seven_day",percent:id==="work"?9:23,reset:1796961600}]};
        });
        (()=>{
          openOverview();
          // Same task as the first render: the initial lookup cannot have finished yet.
          const refresh=document.querySelector(".account-dialog[open] .quota-refresh");
          const disabled=refresh.disabled;
          let clicks=0;
          refresh.addEventListener("click",()=>clicks++);
          refresh.click();
          return {disabled,clicks};
        })()`);
      assert.deepEqual(initialRefresh,{disabled:true,clicks:0},"full refresh is blocked during the initial load");
      await until(()=>ev('document.querySelectorAll(".account-overview progress").length===8 && document.querySelector(".cursor-agent .profile-identity strong")?.textContent==="alex@example.org"'),"usage loaded");
      await until(()=>ev('!document.querySelector(".account-dialog[open] .quota-refresh").disabled'),"full refresh re-enabled after the initial load");
      const checkParallel=async label=>{
        const [peak,overlap,elapsed]=await ev("[peak,overlap,Math.round(elapsed)]");
        console.log("Overview "+label+" (150ms per usage request) "+elapsed+" ms, peak "+peak);
        assert.deepEqual([peak,overlap],[3,false]);
      };
      await checkParallel("initial load");
      // Order across tools is not fixed; only the order and count within each tool are.
      const usageCalls = ()=>ev('calls.filter(c=>c[2]).reduce((all,[tool,id])=>((all[tool]??=[]).push(id),all),{})');
      const expected={claude:["personal","work"],codex:["personal"],"cursor-agent":[null]};
      const twice=Object.fromEntries(Object.entries(expected).map(([tool,ids])=>[tool,[...ids,...ids]]));
      assert.deepEqual(await usageCalls(),expected);
      assert.equal(await ev('Object.values(localStorage).some(s=>s.includes("do-not-cache"))'),false);
      const count=await ev('calls.length');
      await ev('document.querySelector(".account-dialog[open]").close();openOverview()');
      assert.equal(await ev('document.querySelectorAll(".account-dialog[open] progress").length'),8);
      const capture=async label=>{
        const clip=await ev('(()=>{const r=document.querySelector(".account-dialog[open]").getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height,scale:1}})()');
        fs.writeFileSync(path.join(artifacts,label+".png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
      };
      try {
        for(const [width,height] of [[1120,820],[840,820],[740,820],[360,820],[840,550],[740,550]]){
          await cdp.request("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
          await ev("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
          assert.ok(await ev(`innerWidth===${width} && innerHeight===${height} && [...document.querySelectorAll(".account-dialog[open],.account-overview article,.account-overview .quota-window")].every(n=>n.scrollWidth<=n.clientWidth+1)`),"bounds "+width);
          assert.equal(await ev('document.querySelector(".account-overview .quota-checked").offsetHeight'),0);
          assert.ok(await ev(`(()=>{
            const center=el=>{const r=el.getBoundingClientRect();return r.y+r.height/2;};
            const rows=[...document.querySelectorAll(".account-overview .claude .account-usage-row")];
            const usage=rows.map(row=>row.querySelector(".profile-usage"));
            return rows.length>=2 && rows.every((row,i)=>{
              const y=center(row.querySelector(".profile-actions"));
              if(Math.abs(y-center(row.querySelector(".profile-identity")))>1)return false;
              return innerWidth<840 || (row.offsetHeight<=48 && Math.abs(y-center(usage[i]))<=1
                && usage[i].offsetWidth===usage[0].offsetWidth);
            });
          })()`),"centered account rows "+width);
          await capture("overview-"+width+"-"+height);
          if(height===550)console.log("Short account window",width,await ev(`(()=>{
            const box=document.querySelector(".account-dialog[open]").getBoundingClientRect();
            const row=document.querySelector(".account-usage-row").getBoundingClientRect();
            return {row:row.height,offset:row.top-box.top,height:box.height};
          })()`));
        }
      } finally { await cdp.request("Emulation.clearDeviceMetricsOverride"); }
      await ev('document.querySelector(".account-dialog[open] nav button:nth-child(2)").click()');
      assert.ok(await ev('document.querySelector(".account-dialog[open] .quota-checked").offsetHeight>0 && document.querySelector(".account-dialog[open] .quota-window small").offsetHeight>0'));
      await capture("overview-detail");
      await ev('document.querySelector(".account-dialog[open] nav button").click()');
      assert.equal(await ev('calls.length'),count,"reopen and tab switches use cached profiles and usage");
      await ev('window.peak=0;window.overlap=false;window.elapsed=undefined;window.started=performance.now();document.querySelector(".quota-refresh").click()');
      await until(()=>ev('!document.querySelector(".quota-refresh").disabled'),"batch refresh");
      await checkParallel("full refresh");
      assert.deepEqual(await usageCalls(),twice);
      await ev('window.personalUsage=35;document.querySelector(".claude [data-account-id=personal] .profile-icon-action").click()');
      await until(()=>ev('document.querySelector(".claude [data-account-id=personal] progress")?.value===35'),"registered profile reflects refresh");
      assert.deepEqual(await usageCalls(),{...twice,claude:[...twice.claude,"personal"]});

      await ev('document.querySelector(".account-dialog[open]").close();location.reload()').catch(()=>{});
      await until(()=>ev('typeof window.openOverview==="undefined" && !!window.wincmuxAccounts && state.bootstrapReady').catch(()=>false),"reload");
      assert.deepEqual(await ev(`(()=>{
        window.calls=[];
        wincmuxAccounts.manage({scope:"overview",workspace:"qa",label:"QA"},()=>{},"all",async(...args)=>{calls.push(args);throw Error("unexpected lookup")});
        return [document.querySelectorAll(".account-overview progress").length,document.querySelector(".claude [data-account-id=personal] progress")?.value];
      })()`),[8,35]);
      assert.equal(await ev('calls.length'),0);
      console.log("Compact overview, preserved details, immediate cache and one usage query per account verified");
      return;
    }
    if (process.argv.includes("--docker")) {
      await require("./account-docker-ui.cjs")(cdp,port,child,artifacts);
      return;
    }
    if (process.argv.includes("--profile-renewal")) {
      for (const provider of ["claude","codex"]) {
        await ev(`(()=>{window.profileTest={scope:"qa",workspace:"qa",label:"로컬 Windows 사용자"};
          const rows=[{id:"work",name:"업무용"},{id:"personal",name:"개인 프로젝트"}];
          localStorage.setItem("wincmux.accounts.v1."+JSON.stringify(["qa",${JSON.stringify(provider)}]),JSON.stringify(rows));
          window.renewedProfile=null;
          window.openProfiles=()=>wincmuxAccounts.manage(profileTest,async(tool,id)=>{
            window.renewedProfile=id;
            return {focus(){}};
          },${JSON.stringify(provider)},async(tool,id,usage)=>{
            if(!usage) return {authenticated:true,email:(id||"default")+"@example.org"};
            if(id==="personal" && renewedProfile!==id) return {state:"expired",windows:[]};
            return {state:"ok",windows:[{name:tool==="claude"?"five_hour":18000,percent:18,reset:1796529600},{name:tool==="claude"?"seven_day":604800,percent:42,reset:1796961600}]};
          });
          openProfiles()})()`);
        await until(()=>ev('/사용량 인증 실패|Usage access denied/.test(document.querySelector(".account-dialog[open] [data-account-id=personal] .profile-usage")?.textContent)'),"usage rejection shown separately");
        assert.equal(await ev('document.querySelector(".account-dialog[open] [data-account-id=personal] .profile-email").textContent'),"personal@example.org");
        assert.equal(await ev('document.querySelector(".account-dialog[open] [data-account-id=work] progress").value'),18);
        assert.equal(await ev('document.querySelector(".account-dialog[open] [data-account-id=personal] [data-renew]").hidden'),true);
        const clip=await ev('(()=>{const r=document.querySelector(".account-dialog[open]").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()');
        const shot=await cdp.request("Page.captureScreenshot",{format:"png",clip});
        fs.writeFileSync(path.join(artifacts,provider+"-profile-renewal.png"),Buffer.from(shot.data,"base64"));
        await ev('document.querySelector(".account-dialog[open]").close(); window.renewedProfile="personal"');
        await ev('openProfiles()');
        await until(()=>ev('document.querySelector(".account-dialog[open] [data-account-id=personal] progress")?.value===18'),"renewed profile automatically shows its usage");
        await ev('document.querySelector(".account-dialog[open]").close()');
      }
      await ev(`window.qaProfileTrigger=document.createElement("button");
        window.qaCalls=[];
        window.qaContext={scope:"qa-background",workspace:"project-a",scopeLabel:"QA"};
        localStorage.setItem('wincmux.accounts.v1.'+JSON.stringify(["renewal","qa-background","claude",null]),
          JSON.stringify({needed:true,verified:true,expired:true,next:Date.now()+1800000}));
        wincmuxAccounts.watchRenewal(()=>qaContext,async(ctx,tool,id,usage)=>{
          qaCalls.push([tool,id,usage]);
          if(tool==="codex") return {state:"signed_out"};
          return usage ? {state:"expired"} : {authenticated:true,email:"default@example.org"};
        },qaProfileTrigger)`);
      await until(()=>ev('qaCalls.length===3'),"CLI checks complete");
      assert.equal(await ev('qaProfileTrigger.querySelector(".account-renewal-badge").hidden'),true);
      assert.equal(await ev('qaCalls.some(([, , usage])=>usage)'),false);
      await ev('qaContext.workspace="project-b";window.dispatchEvent(new Event("wincmux-profile-context"));window.dispatchEvent(new Event("focus"))');
      await new Promise(resolve=>setTimeout(resolve,350));
      assert.equal(await ev('qaCalls.length'),3,"same environment does not check again on workspace switch");
      console.log("Usage rejection, recovery, legacy badge cleanup and CLI-only polling verified");
      return;
    }
    const ws=(await ev("rpc('workspace.create',"+JSON.stringify({name:"결제 서비스",path:temp,backend:"custom"})+")")).workspace.id;
    await ev("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(ws)+"))");
    await until(()=>ev('document.querySelectorAll(".account-launch-pair").length>=2'),"launch buttons");
    if (process.argv.includes("--cursor")) {
      await until(()=>ev(`state.selectedWorkspaceId===${JSON.stringify(ws)} && state.paneViews.has(state.selectedPaneId)`),"Cursor login target pane is ready");
      const open = async () => {
        await ev('document.getElementById("localAccountManager").click()');
        await until(()=>ev('!!document.querySelector(".account-dialog[open] nav")'),"profile manager opens");
        await ev('[...document.querySelectorAll(".account-dialog[open] nav button")].find(button=>button.textContent==="Cursor").click()');
      };
      const rows = () => ev(`JSON.parse(localStorage.getItem('wincmux.accounts.v1.["local","cursor-agent"]') || "[]")`);
      for (let count=1;count<=2;count++) {
        await open();
        await ev('document.querySelector(".account-dialog[open] .profile-add").click()');
        await until(async () => (await rows()).length === count,"Cursor profile registered",35000).catch(async error => {
          const state = await ev(`(() => {
            const dialog=document.querySelector(".account-dialog[open]");
            return {dialogOpen:!!dialog,error:dialog?.querySelector("[role=alert]")?.textContent,
              loginRunning:document.querySelectorAll('.pane-leaf [data-connection="running"]').length};
          })()`);
          throw Error(error.message+" "+JSON.stringify(state));
        });
      }
      const profiles = await rows();
      assert.notEqual(profiles[0].loginEmail,profiles[1].loginEmail);
      for (const profile of profiles) {
        const root = path.join(temp,"data","accounts","cursor-agent",profile.id);
        assert.equal(fs.readFileSync(path.join(root,"login.txt"),"utf8"),profile.loginEmail);
        assert.equal(fs.existsSync(path.join(root,"roaming")),true);
        assert.equal(fs.existsSync(path.join(root,"xdg")),true);
      }
      await open();
      await until(()=>ev('document.querySelectorAll(".quota-provider.cursor-agent [data-account-id]").length===2'),"Cursor profiles in the usage tab");
      await until(()=>ev('document.querySelectorAll(".quota-provider.cursor-agent [data-account-id] progress").length===6'),"named Cursor usage",40000);
      assert.ok(await ev('document.querySelector(".cursor-agent [data-action=usage-dashboard]").title'));
      assert.equal(await ev('document.querySelectorAll(".quota-provider.cursor-agent .account-environment:not([data-account-id])").length'),1);
      const args = JSON.stringify({tool:"cursor-agent",usage:true,account_profiles:{"cursor-agent": profiles[0].id}});
      const result = await ev(`(async()=>{
        const order=[];
        const usage=rpc("account.status",${args}).then(value=>{ order.push("usage");return value; });
        await new Promise(r=>setTimeout(r,200));
        await rpc("workspace.list",{});order.push("workspace");
        return {value:await usage,order};
      })()`);
      assert.deepEqual(result.order,["workspace","usage"]);
      assert.equal(result.value.plan,"Pro");
      assert.equal(result.value.windows[2].percent,0);
      assert.equal(await ev('document.querySelector(".account-manager[open] .account-environment [data-renew=true]:not([hidden])")===null'),true);
      console.log("Cursor login, isolated credentials, usage, dashboard fallback and non-blocking RPC verified.");
      return;
    }
    if (process.argv.includes("--mcp-profiles")) {
      const pro = randomUUID(), alternate = randomUUID(), blocked = randomUUID();
      const setStorage = (parts, value) => {
        const key = "wincmux.accounts.v1." + JSON.stringify(parts);
        return ev(`localStorage.setItem(${JSON.stringify(key)},${JSON.stringify(JSON.stringify(value))});
          window.dispatchEvent(new StorageEvent("storage",{key:${JSON.stringify(key)}})); true`);
      };
      const previous = process.env.WINCMUX_TAURI_PIPE;
      process.env.WINCMUX_TAURI_PIPE = pipe;
      const { callTool, coreCall } = require("../../../bridge/mcp/server.cjs");
      if (previous === undefined) delete process.env.WINCMUX_TAURI_PIPE;
      else process.env.WINCMUX_TAURI_PIPE = previous;
      const scope = { workspace_id: ws, provider: "claude" };
      const catalog = () => coreCall("account.catalog.list", scope);
      await setStorage(["local","claude"], [
        { id: pro, name: "기본 Pro" }, { id: alternate, name: "업무" },
        { id: blocked, name: "중복 계정", duplicate: true },
      ]);
      await until(async () => (await catalog()).default_id === pro, "default Claude profile mirrors the WebView");
      await setStorage(["local",null,"claude"], alternate);
      await until(async () => (await catalog()).default_id === alternate, "local shared default propagated to MCP");
      await setStorage(["local",null,"claude"], pro);
      await until(async () => (await catalog()).default_id === pro, "updated local shared default propagated");
      const status = await callTool("wincmux_list_account_profiles", scope);
      assert.equal(status.profiles.find(item => item.id === pro).auth_state, "signed_in");
      assert.equal(status.profiles.find(item => item.id === blocked).usable, false);
      await assert.rejects(callTool("wincmux_start_terminal", { workspace_id: ws, agent: "claude", profile_id: blocked }), /duplicate_account/);
      await setStorage(["local",ws,"claude"], alternate);
      await until(async () => (await catalog()).default_id === alternate, "workspace override propagated");
      for (const [profile_id, expected] of [[undefined, alternate], [pro, pro]]) {
        const launch = await callTool("wincmux_start_terminal", { workspace_id: ws, agent: "claude", profile_id });
        assert.equal(launch.profile.id, expected);
        await until(async () => (await coreCall("session.tail", {session_id: launch.session_id})).output.includes(
          "PROFILE_DIR=" + path.join(temp,"data","accounts","claude",expected)
        ), "launched CLI receives selected account directory");
      }
      await setStorage(["local","claude","environment"], { authenticated:true,email:"local@example.org" });
      await setStorage(["local","claude"], [
        { id: pro,name:"기본 Pro",loginEmail:"local@example.org",identityChecked:true }, { id: alternate,name:"업무" },
        { id: blocked,name:"중복 계정",duplicate:true },
      ]);
      await setStorage(["local",ws,"claude"], null);
      await until(async () => (await catalog()).default_id === pro, "matching registered profile inherited the environment default");
      assert.equal((await callTool("wincmux_list_account_profiles", {...scope,check_auth:false})).profiles.some(row=>row.id==="environment"),false);
      await setStorage(["local","claude","environment"], { authenticated:true,email:"different@example.org" });
      await until(async () => (await callTool("wincmux_list_account_profiles", {...scope,check_auth:false})).default_id === "environment", "distinct verified environment selection");
      console.log("Verified WebView profile sync, MCP CLI status, workspace default, blocked profile, explicit override, and duplicate environment handling");
      return;
    }
    if (process.argv.includes("--login-first")) {
      await ev(`window.signedEmail=null;
        window.rows=tool=>JSON.parse(localStorage.getItem("wincmux.accounts.v1."+JSON.stringify(["identity-test",tool]))||"[]");
        window.manager=tool=>wincmuxAccounts.manage({scope:"identity-test",workspace:"ws",label:"QA"},
          async()=>({focus(){}}),tool,async(provider,id,usage)=>usage?{state:"ok",windows:[]}:
          {authenticated:!!id,email:signedEmail})`);
      const add = async tool => {
        await ev('manager('+JSON.stringify(tool)+');document.querySelector(".account-dialog[open] .profile-add").click()');
        await until(()=>ev('!document.querySelector(".account-dialog[open]")'),"login opened");
      };
      for(const tool of ["claude","codex"]) {
        await ev("signedEmail=null");
        await add(tool);
        await new Promise(resolve=>setTimeout(resolve,2200));
        assert.equal(await ev("rows("+JSON.stringify(tool)+").length"),0);
        await ev('signedEmail="Person@Example.org"');
        await until(()=>ev('rows('+JSON.stringify(tool)+')[0]?.name==="person@example.org"'),"email becomes first name");
        await ev('manager('+JSON.stringify(tool)+');document.querySelector(".account-dialog[open] .profile-options").click();document.querySelector(".profile-menu-actions:popover-open button").click();document.querySelector(".account-dialog[open] input").value="업무";document.querySelector(".account-dialog[open] form").requestSubmit();document.querySelector(".account-dialog[open]").close()');
        await ev('signedEmail="PERSON@example.ORG"');
        await add(tool);
        await until(()=>ev('document.querySelector(".account-dialog[open]")?.textContent.includes("이미 등록된 계정")'),"duplicate blocked");
        assert.deepEqual(await ev('rows('+JSON.stringify(tool)+').map(r=>[r.name,r.loginEmail])'),[["업무","person@example.org"]]);
        await ev('document.querySelector(".account-dialog[open]").close()');
      }
      console.log("Verified login-first naming, nickname persistence and per-provider uniqueness");return;
    }
    if (process.argv.includes("--account-cache")) {
      await cdp.request("Emulation.setDeviceMetricsOverride",{width:1200,height:850,deviceScaleFactor:1,mobile:false});
      await ev(`window.usageReads=[];window.returnLimited=false;
        const ctx={scope:"cache-test",workspace:"test",label:"로컬 Windows 사용자"};
        const profiles=[{id:"alias",name:"개인",duplicate:"old",expected:" ME@EXAMPLE.ORG "},{id:"team",name:"업무"},{id:"wrong",name:"테스트",expected:"old@example.org"}];
        localStorage.setItem("wincmux.accounts.v1."+JSON.stringify([ctx.scope,"claude"]),JSON.stringify(profiles));
        window.openCacheTest=()=>wincmuxAccounts.manage(ctx,()=>{},"claude",async(tool,id,usage)=>{
          if(!usage) return {authenticated:true,email:id==="team"?"team@example.org":"me@example.org",quota_scope:id==="team"?"team":"personal"};
          usageReads.push(id);
          return returnLimited?{state:"limited",retry_after:120}:{state:"ok",windows:[{name:"five_hour",percent:id==="team"?44:16},{name:"seven_day",percent:31}]};
        });openCacheTest()`);
      const done=()=>until(()=>ev('document.querySelector(".account-dialog[open] [data-account-id=wrong] .profile-usage")?.textContent.includes("old@example.org")'),"actual and registered email shown");
      await done();
      assert.deepEqual(await ev("usageReads"),["alias","team"]);
      assert.ok(await ev(`(()=>{
        const row=document.querySelector(".account-dialog[open] [data-account-id=alias]");
        const action=row.querySelector("button");
        const before=action.getBoundingClientRect();
        const trigger=row.querySelector(".profile-options");
        trigger.click();
        const menu=document.querySelector(".profile-menu-actions:popover-open");
        const after=action.getBoundingClientRect();
        const visible=menu && menu.getBoundingClientRect().height>0;
        const clipped=menu && (menu.getBoundingClientRect().bottom>innerHeight+1 || menu.getBoundingClientRect().right>innerWidth+1);
        menu?.hidePopover();
        return visible && !clipped && before.height===after.height && before.y===after.y &&
          !document.querySelector(".profile-menu-actions:popover-open");
      })()`),"menu opens without stretching the usage button");
      await ev(`window.accountTrigger=document.querySelector(".account-dialog[open] [data-account-id=alias] .profile-options");
        accountTrigger.focus();accountTrigger.click();
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))`);
      await until(()=>ev('document.activeElement===accountTrigger && accountTrigger.getAttribute("aria-expanded")==="false"'),"menu Escape restores focus");
      await ev(`accountTrigger.click();document.querySelector(".profile-menu-actions:popover-open").hidePopover();
        window.nextTrigger=document.querySelector(".account-dialog[open] [data-account-id=wrong] .profile-options");nextTrigger.focus()`);
      await until(()=>ev('accountTrigger.getAttribute("aria-expanded")==="false"'),"popover dismissed");
      assert.ok(await ev('document.activeElement===nextTrigger'),"late toggle leaves the other row focused");
      assert.equal(await ev('document.querySelectorAll(".claude .account-environment").length'),0);
      assert.equal(await ev('document.querySelector(".claude [data-account-id=alias] progress").value'),16);
      await ev('document.querySelector(".account-dialog[open]").close();openCacheTest()');
      await done();
      assert.deepEqual(await ev("usageReads"),["alias","team"]);
      assert.equal(await ev('document.querySelector("[data-account-id=wrong] progress")'),null);
      const shot=await ev('(()=>{const r=document.querySelector(".account-dialog[open]").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()');
      fs.writeFileSync(path.join(artifacts,"compact-profile-list.png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip:shot})).data,"base64"));
      await ev('window.returnLimited=true;const priorNow=Date.now;Date.now=()=>priorNow()+310000;document.querySelector(".claude [data-account-id=alias] button").click()');
      await until(()=>ev('document.querySelector(".claude [data-account-id=alias] .profile-usage").textContent.includes("다음 조회")'),"retry window");
      assert.equal(await ev('document.querySelector(".claude [data-account-id=alias] progress").value'),16);
      await ev('document.querySelector(".account-dialog[open] [data-account-id=team] button").click()');
      await until(()=>ev('document.querySelector(".account-dialog[open] [data-account-id=team] .profile-usage").textContent.includes("다음 조회")'),"cooldown across profiles");
      assert.deepEqual(await ev("usageReads"),["alias","team","alias"]);
      console.log("Canonical profile quota, separate organizations, email adoption, cache time and 429 cooldown passed");return;
    }
    if (process.argv.includes("--live-usage")) {
      await ev(`window.liveQuota=new Map(); const rawRpc=rpc; rpc=async(method,params)=>{
        const value=await rawRpc(method,params);
        if(method==="account.status" && params.usage) liveQuota.set(params.tool,value);
        return value;
      }`);
      await ev('document.querySelector("#localAccountManager").click()');
      await until(()=>ev('!!document.querySelector(".quota-refresh")'),"account manager");
      await ev('document.querySelector(".quota-refresh").click()');
      await until(()=>ev('liveQuota.has("claude") && liveQuota.has("codex") && [...document.querySelectorAll(".account-usage-row")].every(row=>!row.querySelector("button").disabled)'),"both live usage reads completed",90000);
      for (const [index,tool] of ["claude","codex"].entries()) {
        const matches=await ev(`(async()=>{
          const {windows,state}=liveQuota.get(${JSON.stringify(tool)});
          const rows=[...document.querySelectorAll(".account-usage-row")[${index}].querySelectorAll(".quota-window")];
          if(state==="expired") return !document.querySelectorAll(".account-usage-row")[${index}].querySelector("button[data-renew=true]:not([hidden])") && rows.length===0;
          if(state!=="ok") return false;
          return rows.length===windows.length && windows.every((w,i)=>{
            const date=w.reset==null?null:new Date(typeof w.reset==="number"?w.reset*1000:w.reset);
            return rows[i].querySelector("progress").value===w.percent && (!date || rows[i].querySelector("small").textContent.includes(date.toLocaleString()));
          });
        })()`);
        assert.ok(matches,tool+" usage and reset match live adapter");
      }
      console.log("Live account usage states matched WebView",await ev('Object.fromEntries([...liveQuota].map(([tool,result])=>[tool,result.state]))'));return;
    }
    if (process.argv.includes("--custom")) {
      const receipt=path.join(temp,"custom-started");
      await require("./custom-account-check.cjs")(cdp,"#localAccountManager",
        [process.execPath,"-e","require('fs').writeFileSync("+JSON.stringify(receipt)+",'ok')"],
        [process.execPath,"-e",'console.log(JSON.stringify({windows:[{name:"weekly",percent:37,reset:1796961600}]}))'],
        ()=>fs.existsSync(receipt));
      console.log("Custom local provider launch and live quota command passed");return;
    }
    const ids={claude:randomUUID(),codex:randomUUID()};
    const probe = (tool,id) => ev("rpc('account.status',"+JSON.stringify({tool,account_profiles:{[tool]:id}})+")");
    assert.deepEqual(await probe("claude",ids.claude),{authenticated:true,email:"local@example.org"});
    assert.equal((await probe("codex",ids.codex)).authenticated,false);
    const claim = Buffer.from(JSON.stringify({email:"local@example.org"})).toString("base64url");
    fs.writeFileSync(path.join(temp,"data","accounts","codex",ids.codex,"auth.json"),JSON.stringify({tokens:{id_token:"test."+claim+".fixture"}}));
    assert.deepEqual(await probe("codex",ids.codex),{authenticated:true,email:"local@example.org"});
    await ev("window.qaCtx="+JSON.stringify({scope:"local",workspace:ws,label:"결제 서비스"})+";window.qaIds="+JSON.stringify(ids));
    await ev(`wincmuxAccounts.manage({...qaCtx,scope:"usage-fixture"},()=>{},"all",async (tool,id,usage)=>usage
      ? {state:"ok",windows:[{name:18000,percent:18,reset:1796529600},{name:604800,percent:42,reset:1796961600}]}
      : {authenticated:true,email:tool+"@example.org"})`);
    await ev('document.querySelector(".quota-refresh").click()');
    await until(()=>ev('document.querySelectorAll(".quota-window progress").length===6'),"provider usage snapshots");
    for (const width of [360,900]) {
      await cdp.request("Emulation.setDeviceMetricsOverride",{width,height:760,deviceScaleFactor:1,mobile:false});
      assert.ok(await ev('document.querySelector(".account-dialog").scrollWidth<=document.querySelector(".account-dialog").clientWidth+1'));
      const shot=await cdp.request("Page.captureScreenshot",{format:"png"});
      fs.writeFileSync(path.join(artifacts,"usage-"+width+".png"),Buffer.from(shot.data,"base64"));
    }
    await ev('document.querySelector(".account-dialog").close()');
    await ev(`for(const tool of ["claude","codex"]){const key=parts=>"wincmux.accounts.v1."+JSON.stringify(parts);localStorage.setItem(key(["local",tool]),JSON.stringify([{id:qaIds[tool],name:"개인 프로젝트 전용 프로필".repeat(4),duplicate:tool==="claude"?"환경 기본":""}]));localStorage.setItem(key(["local",qaCtx.workspace,tool]),JSON.stringify(qaIds[tool]));} localStorage.setItem("wincmux.ui.language","ko");`);
    await ev('document.getElementById("localAccountManager").click()');
    await until(()=>ev('document.querySelectorAll(".account-usage-row").length===4'),"both providers and their default accounts");
    await ev('document.querySelector(".account-dialog nav button:nth-child(2)").click()');
    await until(()=>ev('!!document.querySelector(".account-dialog[open] .account-row")'),"manager");
    await until(()=>ev('wincmuxLocalAccounts.selection(qaCtx.workspace).claude===qaIds.claude').catch(()=>false),"restore existing Claude profile even when default has same email");
    const sizes=[[2560,1440],[1920,1080],[1440,900],[1180,740],[960,640],[900,640],[760,580],[640,640],[420,640],[360,620]];
    async function resize(width,height) {
      await cdp.request("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
      await ev("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    }
    async function measure(label,width,height) {
      await resize(width,height);
      const errors=await ev(`(()=>{const box=document.querySelector(".account-dialog[open]"); const r=box.getBoundingClientRect();const nodes=[...box.querySelectorAll("button,select,input")].filter(n=>n.offsetWidth);const rects=nodes.map(n=>n.getBoundingClientRect());return [r.left<0||r.right>innerWidth+1||r.top<0||r.bottom>innerHeight+1,box.scrollWidth>box.clientWidth+1,rects.some((a,i)=>rects.slice(i+1).some(b=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1))]})()`);

      const shot=await cdp.request("Page.captureScreenshot",{format:"png",fromSurface:true});
      fs.writeFileSync(path.join(artifacts,label+"-"+width+".png"),Buffer.from(shot.data,"base64"));
      if(errors[2]) console.log(await ev(`(()=>{const items=[...document.querySelectorAll(".account-dialog[open] :is(button,select,input)")].filter(n=>n.offsetWidth);return items.flatMap((a,i)=>items.slice(i+1).filter(b=>{const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return Math.min(x.right,y.right)-Math.max(x.left,y.left)>1 && Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>1}).map(b=>[a.textContent,b.textContent]))})()`));
      assert.deepEqual(errors,[false,false,false],label+" "+width+" "+JSON.stringify(errors));
    }
    for(const [w,h] of sizes) await measure("manager",w,h);
    await ev('document.querySelector(".account-row .profile-options").click();document.querySelector(".profile-menu-actions:popover-open button").click()');
    for (const width of [360,420,760,1440,2560]) await measure("nickname",width,740);
    await ev('document.querySelector(".account-dialog input").value="Work";document.querySelector(".account-dialog form").requestSubmit()');
    assert.equal(await ev('document.querySelector(".account-row strong").textContent'),"Work");
    await ev('document.querySelector(".account-dialog").close();wincmuxAccounts.choose(qaCtx,"codex",qaIds.codex,()=>{},true,document.querySelector(".account-launch-pair .account-trigger"))');
    await measure("switch",420,640);
    await ev('document.querySelector(".account-menu[open] section button[aria-pressed=true]").click()');
    await ev('document.querySelector(".account-dialog section button:last-child").click()');
    await measure("confirm",420,640);
    await ev('document.querySelector(".account-dialog").close();wincmuxAccounts.workspace(qaCtx)');
    await measure("defaults",420,640);
    await ev('document.querySelector(".account-dialog").close()');
    for (const [w,h] of sizes) {
      await resize(w,h);
      const geometry = await ev(`(()=>{const rect=n=>n.getBoundingClientRect();const main=rect(document.querySelector(".panel-center"));const manager=rect(document.querySelector("#localAccountManager"));
        const pair=[...document.querySelectorAll(".account-launch-pair")].every(n=>{const [a,b]=[...n.children].map(rect);return a.right<=b.left+1 && b.width>=30 && b.right<=main.right+1});
        return {pane:main.width,manager:manager.width>=30&&manager.left>=0&&manager.right<=innerWidth+1,pair,scroll:document.documentElement.scrollWidth-innerWidth}})()`);
      const fits = geometry.manager && geometry.pair && geometry.pane>=240 && geometry.scroll<=1;
      if (!fits || [360,420,1920,2560].includes(w)) {
        const shot=await cdp.request("Page.captureScreenshot",{format:"png"});
        fs.writeFileSync(path.join(artifacts,"local-"+w+".png"),Buffer.from(shot.data,"base64"));
      }
      assert.ok(fits,w+" main layout "+JSON.stringify(geometry));
    }
    await ev('toggleWorkspacePanel()');
    assert.ok(await ev('!document.querySelector("#appGrid").classList.contains("left-collapsed")'),"compact workspace drawer opens");
    await ev('toggleNotificationPanel()');
    assert.ok(await ev('document.querySelector("#appGrid").classList.contains("left-collapsed") && !document.querySelector("#appGrid").classList.contains("right-collapsed")'),"compact drawers do not overlap");
    await resize(1920,1080);
    assert.ok(await ev('!document.querySelector("#appGrid").classList.contains("left-collapsed") && !document.querySelector("#appGrid").classList.contains("right-collapsed")'),"wide layout restores panels");
    const check = "if ((Split-Path -Leaf $env:CLAUDE_CONFIG_DIR) -eq '"+ids.claude+"' -and (Split-Path -Leaf $env:CODEX_HOME) -eq '"+ids.codex+"' -and !$env:ANTHROPIC_API_KEY -and !$env:OPENAI_API_KEY) {Write-Output 'PROFILE_PAIR_OK'} else {Write-Output 'PROFILE_PAIR_FAIL'}; Start-Sleep 4";
    assert.deepEqual(await ev("wincmuxLocalAccounts.selection(qaCtx.workspace)"),{...ids,"cursor-agent":null});
    const sid=await ev(`startSessionForPane(state.selectedPaneId,{cmd:"powershell.exe",args:["-NoProfile","-Command",${JSON.stringify(check)}]})`);
    await until(async()=>{const out=(await ev("rpc('session.tail',{session_id:"+JSON.stringify(sid)+"})")).output;return out.includes("PROFILE_PAIR_OK")},"both profiles inherited");
    const openManager = async () => {
      await ev('document.getElementById("localAccountManager").click()');
      await until(()=>ev('!!document.querySelector(".account-dialog[open] nav")'),"profile manager");
      await ev('document.querySelector(".account-dialog[open] nav button:nth-child(3)").click()');
    };
    await openManager();
    await ev('document.querySelector(".account-dialog[open] .profile-add").click()');
    async function waitForLogin(previous) {
      await until(async()=>{
        const detail=await ev('document.querySelector(".account-dialog[open] [role=alert]")?.textContent');
        if(detail) throw Error(detail);
        return await ev('!document.querySelector(".account-dialog[open]")');
      },"sign-in terminal opened");
      let session, marker = false, visible = false;
      await until(async()=>{
        session=await ev('state.paneSessions[state.selectedPaneId]');
        if (!session || session===previous) return false;
        const output=await ev("rpc('session.tail',{session_id:"+JSON.stringify(session)+"})");
        marker = output.output.includes("LOGIN_TERMINAL_READY");
        visible = await ev('state.paneCards.get(state.selectedPaneId)?.getBoundingClientRect().width > 0');
        return marker && visible;
      },"visible Codex device login terminal",30000).catch(err=>{throw Error(err.message+" session="+!!session+" fresh="+(session!==previous)+" marker="+marker+" visible="+visible)});
      return session;
    }
    const first=await waitForLogin(sid);
    await ev("rpc('session.close',{session_id:"+JSON.stringify(first)+"})");
    await openManager();
    await ev('document.querySelector(".account-dialog[open] .profile-add").click()');
    await waitForLogin(first);
    await ev('localStorage.removeItem("wincmux.accounts.v1."+JSON.stringify(["local","claude"]));document.getElementById("localAccountManager").click()');
    await ev('document.querySelector(".account-dialog nav button:nth-child(2)").click()');
    await until(()=>ev('!!document.querySelector(".claude .account-environment .profile-default")'),"environment account is shown as the existing default profile");
    await ev('document.querySelector(".account-environment button").click()');
    await until(()=>ev('document.querySelector(".account-environment").textContent.includes("local@example.org")'),"default CLI email");
    assert.equal(await ev('document.querySelectorAll(".account-row:not(.account-environment)").length'),0);
    await ev('document.querySelector(".account-dialog[open] .profile-add").click()');
    await until(()=>ev('!document.querySelector(".account-dialog[open]")'),"first named profile accepted");
    await until(()=>ev('(JSON.parse(localStorage.getItem("wincmux.accounts.v1."+JSON.stringify(["local","claude"])))||[]).some(row=>row.name==="local@example.org" && !row.pending && !row.duplicate && !row.mismatch)'),"profile matching local account is available",30000);
    const firstClaude = await ev('JSON.parse(localStorage.getItem("wincmux.accounts.v1."+JSON.stringify(["local","claude"])))[0].id');
    const secondClaude = randomUUID();
    for (const [id,email] of [[firstClaude,"account-a@example.invalid"],[secondClaude,"account-b@example.invalid"]]) {
      const dir=path.join(temp,"data","accounts","claude",id);
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,".claude.json"),JSON.stringify({projects:{fixture:{hasTrustDialogAccepted:false}},oauthAccount:{accountUuid:randomUUID(),organizationUuid:randomUUID(),emailAddress:email}}));
      fs.writeFileSync(path.join(dir,".credentials.json"),JSON.stringify({claudeAiOauth:{accessToken:"fixture-only",refreshToken:"fixture-only",expiresAt:Date.now()+86400000,scopes:["user:inference","user:profile"]}}));
      fs.writeFileSync(path.join(dir,"qa-user.txt"),email);
    }
    const key=parts=>"wincmux.accounts.v1."+JSON.stringify(parts);
    const listKey=JSON.stringify(key(["local","claude"]));
    const defaultKey=JSON.stringify(key(["local",ws,"claude"]));
    await ev('localStorage.removeItem('+defaultKey+'); const rows=JSON.parse(localStorage.getItem('+listKey+'));Object.assign(rows[0],{expected:"account-a@example.invalid",loginEmail:"account-a@example.invalid"});rows.push({id:'+JSON.stringify(secondClaude)+',name:"Account B"});localStorage.setItem('+listKey+',JSON.stringify(rows))');
    assert.equal(await ev('wincmuxLocalAccounts.selection(qaCtx.workspace).claude'),firstClaude);
    await until(()=>ev('!document.querySelector(".account-dialog[open]")'),"profile login completed");
    await ev('document.getElementById("localAccountManager").click()');
    await until(()=>ev('!!document.querySelector(".account-manager[open] nav")'),"reopened profile manager");
    await ev('document.querySelector(".account-manager[open] nav button:nth-child(2)").click()');
    await ev(`document.querySelector('[data-account-id="${secondClaude}"] [data-action="set-default"]').click()`);
    assert.equal(await ev('wincmuxLocalAccounts.selection(qaCtx.workspace).claude'),secondClaude);
    await ev(`document.querySelector('[data-account-id="${firstClaude}"] [data-action="set-default"]').click()`);
    assert.equal(await ev('wincmuxLocalAccounts.selection(qaCtx.workspace).claude'),firstClaude);
    assert.equal(await ev('wincmuxAccounts.defaults({...qaCtx,workspace:"different-workspace"}).claude'),firstClaude);
    await ev('document.querySelector(".account-dialog").close()');
    for (const [id,email] of [[firstClaude,"account-a@example.invalid"],[secondClaude,"account-b@example.invalid"],[firstClaude,"account-a@example.invalid"]]) {
      await ev('localStorage.setItem('+defaultKey+','+JSON.stringify(JSON.stringify(id))+')');
      const split=await ev('splitPaneInternal(state.selectedPaneId,"horizontal",{autoStartIfMissing:false})');
      const session=await ev('startShellCommandForPane('+JSON.stringify(split.second)+',"claude",{silent:true})');
      const tail=()=>ev("rpc('session.tail',{session_id:"+JSON.stringify(session)+"})");
      await until(async()=>(await tail()).output.includes(email),"reused Claude profile "+email,30000);
      if (process.env.WINCMUX_QA_CLAUDE_EXE) {
        await until(async()=>(await tail()).output.includes("IDENTITY_"+email),"installed CLI reads "+email,30000);
      }
    }
    for (const id of [firstClaude,secondClaude]) {
      const config=JSON.parse(fs.readFileSync(path.join(temp,"data","accounts","claude",id,".claude.json")));
      assert.equal(config.hasCompletedOnboarding,true);
      assert.equal(config.projects.fixture.hasTrustDialogAccepted,false);
    }
    await ev('localStorage.setItem('+defaultKey+',"null")');
    assert.equal(await ev('wincmuxLocalAccounts.selection(qaCtx.workspace).claude'),null,"distinct environment account can be selected");
    console.log("Passed profile inheritance and desktop-to-narrow WebView layout checks:",artifacts);
  } finally {
    if(cdp){await cdp.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});cdp.close();}
    if(child.exitCode===null)child.kill();
  }
}
run().then(()=>process.exit(0),err=>{console.error(err);process.exit(1)});
