const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { connect, until } = require("./benchmark.cjs");

module.exports = async function checkDockerProfiles(main, port, app, artifacts) {
  const docker = (...args) => execFileSync("docker", args, {windowsHide:true,encoding:"utf8"}).trim();
  const createContainer = (...options) => docker("run","--pull=never","--network","none","--rm","-d",...options,process.env.WINCMUX_TEST_DOCKER_IMAGE || "python:3.12-slim","sleep","600");
  let id = createContainer();
  let remote, stopped=false;
  try {
    const fixture = [
      "#!/bin/sh",
      'if [ "$1" = "--help" ]; then echo "Options: --no-daemon"; exit 0; fi',
      'profile=$CODEX_HOME; case "$0" in */claude) profile=$CLAUDE_CONFIG_DIR;; esac',
      'case "$1:$2" in',
      'login:status|auth:status) test -f "$profile/mail" && test ! -f "$profile/test-expired" || exit 1; printf \'{"loggedIn":true,"email":"%s"}\\n\' "$(cat "$profile/mail")"; exit 0;;',
      'login:--device-auth|auth:login) email=$(cat /tmp/login-email 2>/dev/null || echo "${profile##*/}@example.org"); echo "$email" > "$profile/mail";',
      'python3 -c \'import sys,base64,json; payload=base64.urlsafe_b64encode(json.dumps({"email":sys.argv[1]}).encode()).decode();print(json.dumps({"tokens":{"id_token":"test."+payload+".fixture"}}))\' "$email" > "$profile/auth.json"; exit 0;;',
      'esac',
      'printf "%s" "$profile" > "/tmp/wincmux-received-${0##*/}"',
      'printf "PROFILE=%s\\n" "${profile##*/}"',
      'read -r answer',
    ].join("\n");
    for (const tool of ["codex","claude"]) execFileSync("docker",["exec","-i",id,"sh","-c","cat > /usr/local/bin/"+tool+" && chmod 755 /usr/local/bin/"+tool],{input:fixture,windowsHide:true});
    await main.eval('window.__TAURI__.core.invoke("open_docker_workspace")');
    remote=await connect(port,app,page=>page.url.includes("ssh-workspace.html"));
    const ev=code=>remote.eval(code);
    const pickProfile = name => ev(`Array.from(document.querySelectorAll(".account-menu[open] section button")).find(button => button.title === ${JSON.stringify(name)}).click()`);
    const selectProvider = name => ev(`Array.from(document.querySelectorAll(".account-dialog[open] nav button")).find(button => button.textContent.trim() === ${JSON.stringify(name)}).click()`);
    const addProfile = () => ev('document.querySelector(".account-dialog[open] .profile-add").click()');
    await until(()=>ev('Array.from(document.querySelector("#container")?.options??[]).some(o=>o.value==='+JSON.stringify(id)+')'),"test container");
    await until(()=>ev('!document.querySelector("#connect").disabled'),"container discovery complete");
    await ev('(()=>{const c=document.querySelector("#container");c.value='+JSON.stringify(id)+';c.dispatchEvent(new Event("change"));document.querySelector("#directory").value="/tmp";document.querySelector("#targetForm").requestSubmit()})()');
    await until(async()=>{const state=await ev('({ready:!!document.querySelector(".pane") && !document.querySelector("#newTerminal").disabled,error:document.querySelector("#notice").textContent})');if (state.error)throw Error(state.error);return state.ready;},"Docker shell",30000);
    if (process.env.WINCMUX_QA_QUICK === "1") {
      const exec=(args,input)=>execFileSync("docker",["exec","-i",id,...args],{input,encoding:"utf8",windowsHide:true});
      const click=name=>ev('document.getElementById('+JSON.stringify(name)+').click()');
      const wait=(code,label)=>until(()=>ev(code),label,20000);
      const recreate=async(script)=>{
        const name=docker("inspect","--format","{{.Name}}",id).slice(1);
        const previous=id;
        docker("stop","--time","1",previous);
        stopped=true;
        await until(()=>!docker("ps","-aq","--filter","id="+previous),"old fixture removed");
        id=createContainer("--name",name);
        stopped=false;
        assert.notEqual(id,previous);
        exec(["sh","-c","cat >/usr/local/bin/codex && chmod 755 /usr/local/bin/codex"],script);
        await click("dockerPicker");
        await wait('Array.from(document.getElementById("container").options).some(o=>o.value==='+JSON.stringify(id)+')',"replacement container");
        await wait('!document.getElementById("connect").disabled',"container discovery complete");
        await click("dockerCancel");
        await ev('(()=>{const c=document.querySelector("#container");c.value='+JSON.stringify(id)+';c.dispatchEvent(new Event("change"));document.querySelector("#directory").value="/tmp";document.querySelector("#targetForm").requestSubmit()})()');
        // Opening a second workspace inherits the previously focused CLI.
        return id;
      };
      return await require("./remote-quick-ui.cjs")({docker:exec,click,wait,ev,local:true,recreate});
    }
    if (process.argv.includes("--ssh-mcp")) {
      const exec=(args,input)=>execFileSync("docker",["exec","-i",id,...args],{input,encoding:"utf8",windowsHide:true});
      const click=name=>ev('document.getElementById('+JSON.stringify(name)+').click()');
      const wait=(code,label)=>until(()=>ev(code),label,20000);
      await require("./ssh-mcp-ui.cjs")({docker:exec,click,wait,ev,main,page:remote,localId:id,stopContainer:()=>{docker("stop","--time","1",id);stopped=true;}});
      return;
    }
    if (process.argv.includes("--codegraph")) {
      await require("./codegraph-remote.cjs")(ev,id,"docker");
      return;
    }
    if (process.argv.includes("--composer")) {
      await require("./remote-composer-ui.cjs")(main,remote,"docker",port,app);
      return;
    }
    if (process.argv.includes("--appearance")) {
      await require("./remote-appearance.cjs")(main,remote,"docker");
      docker("stop","--time","1",id);
      stopped=true;
      await until(()=>ev('document.querySelectorAll(".gs-pop:popover-open .gs-item[data-kind=stopped]").length===2'),"Docker stopped");
      console.log("Container shutdown detected");
      return;
    }
    if (process.argv.includes("--cursor-usage")) {
      await ev('document.querySelector("#directory").value="/var";document.querySelector("#targetForm").requestSubmit()');
      const restored = 'document.querySelector("#openFolderCount")?.textContent==="2" && document.querySelector("#directory").value==="/var" && !document.querySelector("#connect").disabled';
      await until(()=>ev(restored),"two Docker folders");
      const folders = require("./remote-folder-list-ui.cjs");
      await folders.mark(ev,"tmp","star");
      await folders.mark(ev,"var","pin");
      await ev("window.beforeFolderReload=true;setTimeout(()=>location.reload(),0)");
      await until(()=>ev("!window.beforeFolderReload && "+restored).catch(()=>false),"restore Docker folders",30000);
      assert.equal(await ev("document.querySelector('#container').value"), id);
      assert.equal(await ev("document.querySelectorAll('.pane .xterm-helper-textarea').length"), 1);
      console.log("Docker reload restored both folders and selected only the active shell");
      if (process.env.WINCMUX_QA_CONTRAST==="1") return await require("./workspace-contrast.cjs")(remote,"docker");
      await folders.check(ev,"var");
      let selected;
      const probe = (action,params) => {
        selected = params;
        return ev("window.__TAURI__.core.invoke('ssh_workspace',"+JSON.stringify({action,params})+")");
      };
      await require("./cursor-usage-fixture.cjs")(source => execFileSync("docker",["exec","-i",id,"sh","-c",
        "cat > /usr/local/bin/cursor-agent && chmod +x /usr/local/bin/cursor-agent"],{input:source,windowsHide:true}),
        probe);
      docker("exec",id,"mv","/usr/local/bin/cursor-agent","/usr/local/bin/grok");
      const standalone = await probe("account-status", selected);
      assert.equal(standalone.windows[0]?.percent, 42.5);
      assert.equal((await probe("account-status", {...selected, usage:false})).authenticated, true);
      console.log("Standalone Grok quota and account probe passed");
      return;
    }
    if (process.argv.includes("--custom")) {
      await require("./custom-account-check.cjs")(remote,"#accountManager",
        ["touch","/tmp/custom-agent-started"],["python3","-c",`print('{"windows":[{"name":"week","percent":37,"reset":1796961600}]}')`],
        ()=>docker("exec",id,"sh","-c","test -f /tmp/custom-agent-started && echo yes || echo no")==="yes");
      console.log("Custom Docker provider launch and live quota command passed");return;
    }
    docker("exec",id,"mkdir","-p","/tmp/.agents");
    docker("exec",id,"touch","/tmp/.gitignore","/tmp/AGENTS.md");
    const imageTest = require("./image-preview.cjs");
    await imageTest.writeImages(remote,(name,bytes)=>execFileSync("docker",["exec","-i",id,"sh","-c",'cat > "/tmp/$1"',"sh",name],{input:bytes,windowsHide:true}));
    await ev('document.getElementById("toggleRemoteViewer").click()');
    await until(()=>ev('[...document.querySelectorAll("#entries .file-tree-entry")].some(n=>n.textContent===".gitignore" && n.dataset.kind==="file")'),"Docker dotfile");
    assert.ok(await ev('[...document.querySelectorAll("#entries .file-tree-entry")].some(n=>n.textContent===".agents" && n.dataset.kind==="folder")'));
    assert.equal(await ev('[...document.querySelectorAll("#entries [data-file-type]")].find(n=>n.textContent===".gitignore")?.dataset.fileType'),"config");
    assert.equal(await ev('[...document.querySelectorAll("#entries [data-file-type]")].find(n=>n.textContent==="AGENTS.md")?.dataset.fileType'),"document");
    docker("exec",id,"touch","/tmp/.agents/scoped.txt");
    await ev('document.querySelector("#entries [data-scope=\\".agents\\"]").click()');
    await ev('document.querySelector("#focusTreeFolder").closest("details").open=true;document.querySelector("#focusTreeFolder").click()');
    await until(()=>ev('document.getElementById("entries").innerText.includes("scoped.txt") && !document.getElementById("entries").innerText.includes("AGENTS.md")'),"focused remote folder");
    await ev('document.querySelector("#restoreTreeRoot").closest("details").open=true;document.querySelector("#restoreTreeRoot").click()');
    await until(()=>ev('document.getElementById("entries").innerText.includes("AGENTS.md")'),"restored remote root");
    if (process.env.WINCMUX_TEST_DOCKER_IMAGE) {
      docker("exec","-w","/tmp",id,"sh","-ec","git init -q && echo base > tracked && git add tracked && git -c user.name=Fixture -c user.email=test@example.org commit -qm base && echo staged > tracked && git add tracked && echo working > tracked");
      await ev('document.querySelector("#gitTab").click()');
      for (const [section,marker,label] of [["staged","staged","스테이징됨"],["unstaged","working","작업 트리"]]) {
        const selector = '#entries button[data-relative="tracked"][data-diff="'+section+'"]';
        await until(()=>ev('!!document.querySelector('+JSON.stringify(selector)+')'),"Git list "+section);
        await ev('document.querySelector('+JSON.stringify(selector)+').click()');
        await until(()=>ev('document.getElementById("previewTitle").textContent.includes('+JSON.stringify(label)+') && document.getElementById("preview").innerText.includes('+JSON.stringify(marker)+')'),"Git diff "+section);
        assert.equal(await ev('document.querySelectorAll("#entries button.active").length'),1);
      }
      await ev('document.querySelector("#fileTab").click()');
      await until(()=>ev('document.getElementById("entries").innerText.includes("preview.png")'),"files after Git");
    }
    await imageTest.verify(remote,"#entries");
    await ev('document.getElementById("toggleRemoteViewer").click()');
    docker("exec",id,"sh","-c","echo work@example.org > /tmp/login-email");
    await ev('document.querySelector("#accountManager").click()');
    await until(()=>ev('!!document.querySelector(".account-dialog[open]")'),"server account manager");
    await selectProvider("Codex");
    await addProfile();
    await until(()=>ev('document.querySelectorAll(".pane").length===2 && !document.querySelector("#newTerminal").disabled'),"profile login terminal");
    const settled = () => until(()=>ev('!Object.keys(localStorage).some(k=>k.startsWith("wincmux.signin."))'),"provider identity confirmed",30000);
    await settled();
    docker("exec",id,"sh","-c","echo personal@example.org > /tmp/login-email");
    await ev('document.querySelector("#accountManager").click()');
    await selectProvider("Codex");
    await addProfile();
    await until(()=>ev('document.querySelectorAll(".pane").length===3 && !document.querySelector("#newTerminal").disabled'),"second login terminal");
    await settled();
    await ev('document.querySelector("#accountManager").click()');
    await selectProvider("Codex");
    await until(()=>ev('document.querySelector(".codex .profile-default")?.closest("article").textContent.includes("work@example.org")'),"first registered Codex profile selected");
    const profileId=await ev(`(() => {
      const rows = [...document.querySelectorAll(".account-dialog[open] .codex [data-account-id]")];
      const work = rows.find(row => row.textContent.includes("work@example.org"));
      rows.find(row => row.textContent.includes("personal@example.org")).querySelector("[data-action=set-default]").click();
      return work.dataset.accountId;
    })()`);
    assert.match(profileId,/^[a-f0-9-]{36}$/);
    await until(()=>ev('document.querySelector(".codex .profile-default")?.closest("article").textContent.includes("personal@example.org")'),"personal profile became the Docker workspace default");
    await ev(`document.querySelector('[data-account-id="${profileId}"] [data-action=set-default]').click();
      document.querySelector(".account-dialog[open]").close()`);
    await ev('document.querySelector("#newTerminal").click()');
    await until(()=>ev('document.querySelectorAll(".pane").length===4 && !document.querySelector("#newTerminal").disabled'),"profiled shell");
    await ev('(()=>{const s=[...document.querySelectorAll(".remote-shell-composer")].at(-1);s.querySelector("input").value="codex";s.querySelector("button").click()})()');
    await until(()=>ev('Array.from(document.querySelectorAll(".pane-title .account-trigger")).some(n=>!n.hidden && n.title.includes("work@example.org"))'),"typed Codex detection",20000);
    const launchTitle=await ev('Array.from(document.querySelectorAll(".pane-title .account-trigger")).find(n=>!n.hidden).title');
    assert.match(launchTitle,/Codex/);
    await ev('document.querySelector(".pane-title .account-trigger:not([hidden])").click()');
    for (const width of [2560,1920,1440,1180,960,760,640,420,360,1920]) {
      await remote.request("Emulation.setDeviceMetricsOverride",{width,height:740,deviceScaleFactor:1,mobile:false});
      await ev("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      await until(()=>ev('!!document.querySelector(".account-menu[open]")'),"account switch menu");
      const bounds=await ev('(()=>{const b=document.querySelector(".account-menu");const r=b.getBoundingClientRect();return {left:r.left,right:r.right,bottom:r.bottom,h:innerHeight,w:innerWidth,scroll:b.scrollWidth,client:b.clientWidth}})()');

      const shot=await remote.request("Page.captureScreenshot",{format:"png"});
      fs.writeFileSync(path.join(artifacts,"docker-"+width+".png"),Buffer.from(shot.data,"base64"));
      assert.ok(bounds.left>=0 && bounds.right<=bounds.w+1 && bounds.bottom<=bounds.h+1 && bounds.scroll<=bounds.client+1,"Docker "+width+" "+JSON.stringify(bounds));
    }
    await ev('document.querySelector(".account-menu").close()');
    await ev('document.querySelector(".pane-title .account-trigger:not([hidden])").click()');
    await ev('document.querySelector(".account-menu[open] .remember-profile input").click()');
    await pickProfile("personal@example.org");
    await ev('document.querySelector(".account-dialog[open] section button").click()');
    await until(async()=>{
      const s=await ev('({hook:document.querySelector("#remoteHookDialog").open,notice:document.querySelector("#notice").textContent,dialogs:[...document.querySelectorAll("dialog[open]")].map(d=>d.textContent.slice(0,100))})');
      if(s.notice)throw Error("Switch failed: "+s.notice);
      return s.hook;
    },"switch hook prompt");
    await ev('document.querySelector("#remoteHookWithout").click()');
    await until(()=>ev('document.querySelectorAll(".pane").length===5 && !document.querySelector("#newTerminal").disabled && Array.from(document.querySelectorAll(".pane-title .account-trigger")).some(b=>!b.hidden&&b.title.includes("personal@example.org"))'),"new personal pane");
    await ev('document.querySelector("#accountManager").click();document.querySelector(".account-manager[open] [data-action=defaults]").click()');
    await until(()=>ev('document.querySelector(".account-defaults[open] [data-provider=codex][data-level=workspace]").selectedOptions[0].text.includes("personal@example.org")'),"remembered Docker profile");
    await ev('document.querySelector(".account-defaults[open]").close();document.querySelector(".account-manager[open]").close()');
    const home = docker("exec",id,"sh","-c",'for d in "$HOME"/.wincmux/accounts/codex/*;do basename "$d";done').split(/\s+/).find(value=>value!==profileId);
    assert.match(home,/^[0-9a-f-]{36}$/);
    await until(()=>ev('Array.from(document.querySelectorAll(".xterm-rows")).some(n=>n.textContent.includes('+JSON.stringify(home)+'))'),"personal profile environment");
    const headerCheck=await ev('(()=>{const b=[...document.querySelectorAll(".pane-title .account-trigger")].find(n=>n.title.includes("personal@example.org"));const r=b.getBoundingClientRect();const actions=b.closest("header").querySelector(".remote-pane-actions").getBoundingClientRect();return r.width>20 && (r.right<=actions.left+1 || r.bottom<=actions.top+1)})()');
    assert.ok(headerCheck,"profile button and pane actions must not overlap");
    await ev('Array.from(document.querySelectorAll(".pane-title .account-trigger")).find(n=>n.title.includes("personal@example.org")).click()');
    await pickProfile("work@example.org");
    await ev('document.querySelector(".account-dialog[open] section button:last-child").click();document.querySelector(".account-dialog[open] section button:last-child").click()');
    await until(()=>ev('document.querySelector("#remoteHookDialog").open'),"same-pane restart");
    await ev('document.querySelector("#remoteHookWithout").click()');
    await until(()=>ev('document.querySelectorAll(".pane").length===5 && !document.querySelector("#newTerminal").disabled && !Array.from(document.querySelectorAll(".pane-title .account-trigger")).some(b=>!b.hidden&&b.title.includes("personal@example.org"))'),"replace only selected pane");
    docker("exec",id,"touch","/root/.wincmux/accounts/codex/"+home+"/test-expired");
    await ev('document.querySelector(".pane-title .account-trigger:not([hidden])").click()');
    await pickProfile("personal@example.org");
    await ev('document.querySelector(".account-dialog[open] section button:last-child").click();document.querySelector(".account-dialog[open] section button:last-child").click()');
    await until(()=>ev('!document.querySelector("#notice").hidden && !document.querySelector("#newTerminal").disabled'),"expired profile blocks replacement");
    assert.equal(await ev('document.querySelectorAll(".pane").length'),5);
    docker("exec",id,"sh","-c","echo work@example.org > /tmp/login-email");
    await ev('document.querySelector("#accountManager").click()');
    await selectProvider("Claude Code");
    await addProfile();
    await until(()=>ev('document.querySelectorAll(".pane").length===6 && !document.querySelector("#newTerminal").disabled'),"Claude login shell");
    await settled();
    await ev('document.querySelector("#newClaude").parentElement.querySelector(".account-trigger").click()');
    await until(()=>ev('!!document.querySelector(".account-menu[open]") && !document.querySelector("#newClaude").disabled'),"Claude profile picker");
    await pickProfile("work@example.org");
    await until(()=>ev('document.querySelector("#remoteHookDialog").open'),"Claude launch hook prompt");
    await ev('document.querySelector("#remoteHookWithout").click()');
    await until(()=>ev('Array.from(document.querySelectorAll(".pane-title .account-trigger")).some(b=>!b.hidden&&b.title.includes("work@example.org")) && !document.querySelector("#newTerminal").disabled'),"Claude button uses its own profile");
    const claudeId=docker("exec",id,"sh","-c",'for d in "$HOME"/.wincmux/accounts/claude/*;do basename "$d";done');
    await until(()=>docker("exec",id,"sh","-c","if test -f /tmp/wincmux-received-claude; then printf yes; fi") === "yes", "Claude test CLI wrote its profile");
    assert.equal(docker("exec",id,"cat","/tmp/wincmux-received-claude"),"/root/.wincmux/accounts/claude/"+claudeId,"Claude inherits selected account");
    for (const tool of ["claude","codex"]) {
      const expected = "work@example.org";
      const panes = await ev('document.querySelectorAll(".pane").length');
      await ev('document.querySelector("#accountManager").click()');
      await selectProvider(tool === "claude" ? "Claude Code" : "Codex");
      await ev('document.querySelector(".account-dialog[open] .account-row button:nth-of-type(2)").click()');
      await until(()=>ev('document.querySelector(".account-dialog[open] [role=alert]")?.textContent.includes('+JSON.stringify(expected)+')'),tool+" already signed in");
      assert.equal(await ev('document.querySelectorAll(".pane").length'),panes);
      docker("exec",id,"sh","-c","echo "+expected+" > /tmp/login-email");
      await addProfile();
      await until(()=>ev('document.querySelector(".account-dialog[open]")?.textContent.includes("이미 등록된 계정")'),tool+" rejects duplicate",30000);
      assert.equal(await ev('document.querySelectorAll(".pane").length'),panes+1);
      await ev('document.querySelector(".account-dialog[open]").close()');

    }
    console.log("Docker Claude and Codex launch, profile changes, failed authentication and responsive menu checks passed");
  } finally {
    if(remote)remote.close();
    if (!stopped) docker("stop","--time","1",id);
  }
};
