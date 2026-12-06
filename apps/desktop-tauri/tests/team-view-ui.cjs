const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, portNumber, connect } = require("./benchmark.cjs");

async function test() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-team-"));
  const port = await portNumber();
  process.env.WINCMUX_TAURI_PIPE = "\\\\.\\pipe\\wincmux-team-" + randomUUID();
  const { callTool } = require("../../../bridge/mcp/server.cjs");
  const exe = process.env.WINCMUX_ACTIVITY_TEST_EXE || path.resolve(__dirname, "../src-tauri/target/release/wincmux-tauri.exe");
  const child = spawn(exe, ["--benchmark-hidden"], { windowsHide: true, stdio: "ignore", env: {
    WINCMUX_TEST_CORE_EXE: path.join(path.dirname(exe),"wincmux-core.exe"),
    ...process.env, WINCMUX_TAURI_DATA_DIR: path.join(temp,"data"), WEBVIEW2_USER_DATA_FOLDER: path.join(temp,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1"
  }});
  let page, remote;
  function windowsInput(text, enter = false) {
    const args = ["-NoProfile","-File",path.join(__dirname,"send-team-input.ps1"),"-TestProcessId",String(child.pid),"-KeyText",text];
    if (enter) args.push("-Enter");
    execFileSync("powershell.exe",args,{windowsHide:true,timeout:10000});
  }
  try {
    page = await connect(port, child);
    await until(() => page.eval("typeof state !== 'undefined' && state.bootstrapReady"), "desktop bootstrap");
    async function workspace(name) {
      const project = path.join(temp,name);
      fs.mkdirSync(project);
      const id = await page.eval("rpc('workspace.create'," + JSON.stringify({name,path:project,backend:"custom"}) + ").then(r=>r.workspace.id)");
      await page.eval("loadWorkspaces().then(()=>switchWorkspace(" + JSON.stringify(id) + "))");
      return id;
    }
    const a = await workspace("Team A");
    const folder = path.join(temp,"Team A");
    fs.mkdirSync(path.join(folder,".agents"),{recursive:true});
    fs.writeFileSync(path.join(folder,".gitignore"),"");
    fs.writeFileSync(path.join(folder,"AGENTS.md"),"# Team A");
    await page.eval("document.getElementById('workspaceViewerBtn').click()");
    await until(()=>page.eval("document.querySelector('#viewerTree [title=\u0022.gitignore\u0022]')?.textContent==='.gitignore'"),"dotfile name is exact");
    assert.equal(await page.eval("document.querySelector('#viewerTree [title=\u0022AGENTS.md\u0022]').textContent"),"AGENTS.md");
    await shot("files");
    await page.eval("document.getElementById('workspaceViewerBtn').click()");
    const receipt = path.join(temp,"received.txt");
    const script = path.join(temp,"agent.cjs");
    fs.writeFileSync(script,`
      function report(text) {
        process.stdout.write("\\x1b]7501;state=blocked:msg="+Buffer.from(text).toString("base64")+"\\x07");
      }
      report("Approve?");
      process.stdin.setRawMode(true);
      process.stdin.on("data", chunk => {
        require("fs").appendFileSync(${JSON.stringify(receipt)},chunk);
        const marker = /measure-[0-9]+/.exec(chunk.toString());
        if (marker) report(marker[0]);
      });
    `);
    const options = { force:true, cmd:process.execPath,args:[script],cwd:temp,focusTerm:false };
    const sid = await page.eval("startSessionForPane(state.selectedPaneId," + JSON.stringify(options) + ")");
    await until(() => page.eval("state.agentStates.get("+JSON.stringify(sid)+")?.state==='blocked'"), "PTY ready");
    if (process.env.WINCMUX_TEAM_TIMING) {
      const team = process.env.WINCMUX_TEAM_TIMING === "team";
      const selector = team ? "#teamView .team-detail" : "#activityList [data-activity-id]";
      await page.eval(team ? "document.getElementById('teamMode').click()" : "if(state.rightCollapsed)toggleNotificationPanel();document.querySelector('#activityPicker button').click()");
      await until(()=>page.eval("document.querySelector("+JSON.stringify(selector)+")?.textContent.includes('Approve?')"),"benchmark surface ready");
      const durations = [];
      for (let n=0;n<11;n++) {
        const marker = "measure-"+(100+n);
        const duration = await page.eval(`new Promise((resolve,reject)=>{
          const started=performance.now();
          const observer=new MutationObserver(()=>{
            if(document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(marker)})) {
              observer.disconnect(); clearTimeout(timer); resolve(Math.round(performance.now()-started));
            }
          });
          const timer=setTimeout(()=>{ observer.disconnect(); reject(Error("Marker did not reach view")); },5000);
          observer.observe(document.querySelector(${JSON.stringify(team?"#teamView":"#activityList")}),{subtree:true,childList:true,characterData:true});
          rpc("session.write",{session_id:${JSON.stringify(sid)},data:${JSON.stringify(marker)}}).catch(reject);
        })`);
        if(n) durations.push(duration);
      }
      console.log(JSON.stringify({surface:process.env.WINCMUX_TEAM_TIMING,exe,unit:"ms",samples:durations}));
      return;
    }
    const b = await workspace("Team B");
    await page.eval("document.getElementById('teamMode').click()");
    await until(() => page.eval("!!document.querySelector('#teamView .team-tag')"), "selected workspace");
    assert.deepEqual(await page.eval("[...document.querySelectorAll('.toolbar button')].filter(b=>b.getClientRects().length).map(b=>b.id)"),["terminalMode","teamMode","toggleWorkspacePanelBtn","toggleNotificationPanelBtn"]);
    await page.eval("window.wincmuxI18n.setLanguage('en')");
    await until(()=>page.eval("document.getElementById('teamMode').textContent==='Team view' && document.querySelector('.team-columns')?.textContent.includes('Task or last reply')"),"English team view");
    await page.eval("window.wincmuxI18n.setLanguage('ko')");
    assert.match(await page.eval("document.querySelector('.team-tag').textContent"), /Team A/);
    await page.eval("document.querySelector('[data-team-key=cards]').click()");
    assert.ok(await page.eval("document.querySelectorAll('.team-workspace-card').length>=2"));
    const metrics = await page.eval("[...document.querySelectorAll('.team-workspace-card')].find(c=>c.querySelector('h2').textContent.includes('Team A')).querySelector('.team-metrics').innerText");
    assert.match(metrics,/열린 터미널/);
    assert.match(metrics,/1/);
    assert.equal(await page.eval("document.querySelectorAll('.team-row').length"),0);
    await page.eval("document.querySelector('[data-team-key=feed]').click()");
    await page.eval("document.querySelector('#teamRail button').click()");
    await until(() => page.eval("document.querySelector('#teamView').textContent.includes('Approve?')"), "inactive workspace member");
    async function shot(name) {
      const result = await page.request("Page.captureScreenshot",{format:"png"});
      fs.writeFileSync(path.join(temp,name+".png"),Buffer.from(result.data,"base64"));
    };
    await shot("01-all");
    const action = "[...document.querySelectorAll('.team-row')].find(row=>row.textContent.includes('Approve?')).lastElementChild";
    const member = "(" + action + ").closest('article')";
    const renamed = "Team member A";
    await page.eval(member + ".querySelector('.team-identity button').click()");
    await page.eval("var aliasInput=document.querySelector('.team-identity input');aliasInput.value=" + JSON.stringify(renamed) + ";aliasInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
    assert.equal(await page.eval(member + ".querySelector('.team-identity button').textContent"), renamed);
    for (const width of [320,375,414,768]) {
      const bounds = await page.eval("(() => {const view=document.getElementById('teamView');view.style.width='"+width+"px';view.style.flex='none';return [view.clientWidth,view.scrollWidth,[...view.querySelectorAll('button')].every(b=>b.offsetWidth<=view.clientWidth)]})()");
      assert.ok(bounds[0] === width && bounds[1] <= bounds[0] && bounds[2], "Team list width " + width + " " + JSON.stringify(bounds));
    }
    await page.eval("document.getElementById('teamView').removeAttribute('style')");
    await page.eval(action+".focus()");
    await shot("02-target");
    await page.eval(action+".click()");
    await until(() => page.eval("state.selectedWorkspaceId==="+JSON.stringify(a)+" && !!document.activeElement.closest('.xterm')"),"input focus");
    const listed = await callTool("wincmux_list_terminals",{workspace_id:a});
    assert.ok(listed.workspaces[0].panes.some(pane => pane.session_id === sid && pane.is_focused));
    if (process.env.WINCMUX_TEAM_OS_KEYS) windowsInput("team-focus");
    else await page.request("Input.insertText",{text:"team-focus"});
    await until(() => fs.existsSync(receipt) && fs.readFileSync(receipt,"utf8").includes("team-focus"), "target PTY received keyboard input");
    await shot("03-terminal");
    await page.eval("document.getElementById('teamMode').click()");
    await until(() => page.eval("!document.getElementById('teamView').hidden && document.querySelector('#teamRail button').getAttribute('aria-current')==='true' && document.querySelector('.team-current')?.textContent.includes('Approve?')"), "original list restored");
    await shot("04-return");
    await page.eval("[...document.querySelectorAll('#teamRail button')].find(el=>el.textContent==='Team B').click()");
    await page.eval("document.querySelector('#teamRail .team-subgroup').click()");
    assert.equal(await page.eval("document.querySelectorAll('#teamRail .team-subgroup[aria-current]').length"),1);
    await page.eval("document.getElementById('terminalMode').click()");
    await until(() => page.eval("state.selectedWorkspaceId === "+JSON.stringify(b)+" && document.querySelector('#teamView').hidden && !document.getElementById('teamMode').disabled"),"toolbar opens empty workspace");
    await page.eval("document.getElementById('teamMode').click()");
    await until(() => page.eval("!document.querySelector('#teamView').hidden && !!document.querySelector('#teamRail .team-subgroup[aria-current]')"),"group scope restored");
    await page.eval("document.querySelector('#teamRail button').click()");
    if (process.env.WINCMUX_TEAM_HOOK_TEST) {
      for (const provider of ["codex","claude"]) {
        const ws = await workspace("Hooks-" + provider);
        const args = [path.join(__dirname,"agent-fixture.cjs"),"--work-report","--numbered-reports"];
        if (provider === "claude") args.push("--claude");
        const session = await page.eval("startSessionForPane(state.selectedPaneId," + JSON.stringify({force:true,cmd:process.execPath,args,cwd:temp,focusTerm:false}) + ")");
        const rpc = (method,params) => page.eval("rpc("+JSON.stringify(method)+","+JSON.stringify(params)+")");
        await until(async () => (await rpc("session.tail",{session_id:session})).output.includes("AGENT_FIXTURE_READY"),"hook fixture");
        for (const turn of [1,2]) {
          const member = "[...document.querySelectorAll('.team-row')].find(n=>n.querySelector('.team-tag').textContent.startsWith('Hooks-"+provider+"'))";
          for (const [event,excerpt] of [["UserPromptSubmit","Request "],["Stop","Result "]]) {
            await rpc("session.write",{session_id:session,data:"#hook:"+event+"#"});
            await until(() => page.eval(member+"?.querySelector('.team-detail')?.textContent==="+JSON.stringify(excerpt + turn)), provider+" "+event);
            if (turn === 2 && event === "UserPromptSubmit") {
              const text = await page.eval(member+".textContent");
              assert.ok(!text.includes("Result 1"));
              await page.eval("document.querySelector('[data-team-key=cards]').click()");
              const current = "[...document.querySelectorAll('.team-workspace-card')].find(c=>c.querySelector('h2').textContent.startsWith('Hooks-"+provider+"'))";
              assert.deepEqual(await page.eval("[..."+current+".querySelectorAll('.team-count b')].map(n=>Number(n.textContent))"),[1,1,0,0]);
              assert.deepEqual((await callTool("wincmux_list_terminals",{workspace_id:ws})).workspaces[0].summary,{open:1,working:1,completed:0});
              await shot("working-"+provider);
              await page.eval("document.querySelector('[data-team-key=feed]').click()");
            }
          }
        }
        const history = await rpc("activity.history",{workspace_id:ws});
        assert.deepEqual(history.items.slice(0,2).map(item=>item.result),["Result 2","Result 1"]);
        await page.eval("document.querySelector('[data-team-key=cards]').click()");
        const card = "[...document.querySelectorAll('.team-workspace-card')].find(c=>c.querySelector('h2').textContent.startsWith('Hooks-"+provider+"'))";
        assert.deepEqual(await page.eval("[..."+card+".querySelectorAll('.team-count b')].map(n=>Number(n.textContent))"),[1,0,1,1]);
        assert.deepEqual((await callTool("wincmux_list_terminals",{workspace_id:ws})).workspaces[0].summary,{open:1,working:0,completed:1});
        const sidebar = "[...document.querySelectorAll('#teamRail button')].find(n=>n.firstChild.textContent==='Hooks-"+provider+"')";
        assert.equal(await page.eval(sidebar+".querySelector('[data-state=unread] b').textContent"),"1");
        await shot("cards-"+provider);
        await page.eval("document.querySelector('[data-team-key=feed]').click()");
      }
      const filter = (name,value) => page.eval("var filter=document.querySelector("+JSON.stringify("[data-team-key='"+name+"']")+");filter.value="+JSON.stringify(value)+";filter.dispatchEvent(new Event('change'))");
      await filter("Agent","claude");
      await filter("Task status","unread");
      await filter("Sort order","completed");
      assert.equal(await page.eval("document.querySelectorAll('.team-row').length"),1);
      assert.match(await page.eval("document.querySelector('.team-row').textContent"),/Claude Code.*Result 2/);
      await page.eval("document.querySelector('.team-detail').click();document.querySelector('.team-row button:last-child').click()");
      await until(()=>page.eval("document.querySelector('#teamView').hidden && !document.querySelector('#teamMode').disabled && document.querySelector('.xterm:focus-within')"),"open filtered result");
      await page.eval("document.getElementById('teamMode').click()");
      await until(()=>page.eval("!document.querySelector('#teamView').hidden && !document.querySelector('.team-row')"),"read result leaves unread list").catch(async cause => {
        throw Error(cause.message+" / "+await page.eval("document.getElementById('teamView').innerText"));
      });
      await filter("Task status","all");
      assert.equal(await page.eval("document.querySelector('.team-detail').getAttribute('aria-expanded')"),"true");
      await filter("Agent","all");
      await filter("Sort order","pane");
      await shot("05-agent-results");
      console.log("Codex and Claude hook turns, result history, unread filtering and expanded reply restore verified.");
    }
    async function verifyRemote(environment) {
      await page.eval("document.querySelector('[data-team-key=cards]').click()");
      const remoteCard = "[...document.querySelectorAll('.team-workspace-card')].find(c=>c.querySelector('h2 small')?.textContent===" + JSON.stringify(environment) + ")";
      await until(()=>page.eval(remoteCard+"?.querySelector('[data-state=open] b')?.textContent==='1'"),environment+" live session count");
      await page.eval(remoteCard+".querySelector('.team-group[aria-expanded=false]')?.click()");
      const remoteAction = remoteCard + "?.querySelector('.team-row button:last-child')";
      await until(() => page.eval("(" + remoteAction + ")?.closest('article').lastElementChild.disabled === false"), environment + " member on main team list");
      await page.eval(remoteAction + ".closest('article').lastElementChild.click()");
      await until(() => page.eval("document.getElementById('teamView').hidden"), environment + " jump acknowledged");
      await until(() => remote.eval("!!document.activeElement.closest('.xterm')"), environment + " input focus").catch(async cause => {
        throw Error(cause.message + " / " + await remote.eval("[document.activeElement.outerHTML.slice(0,180),document.querySelector('#workspaceContext').textContent,document.querySelector('#sshStatus').textContent].join(' ')"));
      });
      const receipt = environment + "-" + randomUUID().slice(0,8);
      const command = "printf '\\033]7501;state=blocked:msg=" + Buffer.from(receipt).toString("base64") + "\\007'";
      async function submit(text) {
        await remote.request("Input.insertText",{text});
        await remote.request("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13,text:"\r"});
        await remote.request("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
      }
      if (process.env.WINCMUX_TEAM_OS_KEYS) {
        await submit("read -r team_input; printf '\\033]7501;state=blocked:msg=%s\\007' \"$(printf %s \"$team_input\" | base64)\"");
        windowsInput(receipt,true);
        await until(() => remote.eval("document.querySelector('#paneGroupTabs [aria-pressed=true] [data-state=blocked]')!==null"),environment+" received OS keyboard input");
      } else await submit(command);
      await remote.eval("document.getElementById('teamMode').click()");
      await until(() => page.eval("!document.getElementById('teamView').hidden && document.querySelector('.team-current')?.textContent.includes(" + JSON.stringify(receipt) + ")"), environment + " result and main-window return").catch(async cause => {
        throw Error(cause.message + " / main " + await page.eval("document.getElementById('teamView').innerText") + " / remote " + await remote.eval("document.getElementById('teamView').hidden"));
      });
      await shot(environment + "-return");
      console.log(environment, "cross-window keyboard input and return verified.");
    }
    if (process.env.WINCMUX_ACTIVITY_CONTAINER) {
      await page.eval("window.__TAURI__.core.invoke('open_docker_workspace')");
      remote = await connect(port, child, target => target.url.includes("ssh-workspace.html"));
      const container = JSON.stringify(process.env.WINCMUX_ACTIVITY_CONTAINER);
      await until(() => remote.eval("[...(document.querySelector('#container')?.options || [])].some(o=>o.value===" + container + ")"), "Docker fixture");
      await remote.eval("document.querySelector('#container').value=" + container + ";document.querySelector('#container').dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#directory').value='/tmp';document.querySelector('#targetForm').requestSubmit()");
      await until(() => remote.eval("!!document.querySelector('.pane .xterm-helper-textarea')"), "Docker terminal");
      await verifyRemote("Docker");
    }
    if (process.env.WINCMUX_ACTIVITY_SSH_PORT) {
      remote?.close();
      await page.eval("window.__TAURI__.core.invoke('open_ssh_workspace')");
      remote = await connect(port, child, target => target.url.includes("ssh-workspace.html") && !target.url.includes("docker"));
      await until(() => remote.eval("!!document.querySelector('#aliasHint')?.textContent"), "SSH profile form");
      const profile = { host:"127.0.0.1", user:process.env.WINCMUX_ACTIVITY_SSH_USER || "root", port:process.env.WINCMUX_ACTIVITY_SSH_PORT, identity:process.env.WINCMUX_ACTIVITY_SSH_KEY };
      await remote.eval("document.querySelector('#newSshMode').click();for(const [k,v] of Object.entries("+JSON.stringify(profile)+"))document.getElementById(k).value=v;document.querySelector('#connectionForm').requestSubmit()");
      await until(() => remote.eval("document.querySelector('#authDialog').open || !document.querySelector('#workspace').hidden"), "SSH connection");
      if (await remote.eval("document.querySelector('#authDialog').open")) {
        const fingerprint = await remote.eval("document.querySelector('#authFingerprint').textContent");
        assert.ok(process.env.WINCMUX_ACTIVITY_SSH_FINGERPRINTS.split(" ").includes(fingerprint), "SSH fixture identity " + fingerprint);
        await remote.eval("document.querySelector('#authSubmit').click()");
      }
      await until(() => remote.eval("!!document.querySelector('.pane .xterm-helper-textarea')"), "SSH terminal");
      await verifyRemote("SSH");
      if (process.env.WINCMUX_TEAM_DROP_HOST === "1") {
        const fixture = process.env.WINCMUX_ACTIVITY_CONTAINER;
        assert.equal(execFileSync("docker",["inspect","--format","{{.Name}}",fixture],{encoding:"utf8"}).trim(),"/wincmux-team-168-test");
        await page.eval(`window.staleHostRows=['Docker','SSH'].map(env=>[...document.querySelectorAll('#teamView h2')].find(h=>h.querySelector('small').textContent===env).nextElementSibling.nextElementSibling.lastElementChild)`);
        execFileSync("docker",["stop","-t","1",fixture],{windowsHide:true,timeout:20000});
        await until(()=>page.eval("window.staleHostRows.every(b=>!document.querySelector('[data-team-key='+CSS.escape(b.dataset.teamKey)+']'))"),"disconnected Docker and SSH targets removed");
        for (const index of [0,1]) {
          await page.eval("window.staleHostRows["+index+"].click()");
          await until(()=>page.eval("!document.getElementById('teamMode').disabled && !document.getElementById('teamView').hidden && !!document.querySelector('#teamView [role=status]')"),"stale host target stays in team view");
        }
        console.log("Closing the fixture host removes both Docker and SSH sessions; neither stale row redirects.");
      }
      if (process.env.WINCMUX_ACTIVITY_SSH_CONTAINER) {
        const container = JSON.stringify(process.env.WINCMUX_ACTIVITY_SSH_CONTAINER);
        await remote.eval("document.querySelector('#dockerAttach').click()");
        await until(() => remote.eval("[...document.querySelector('#container').options].some(o=>o.value===" + container + ")"), "Docker list over SSH");
        const index = await remote.eval("[...document.querySelector('#container').options].filter(o=>o.value).findIndex(o=>o.value===" + container + ")");
        await until(() => remote.eval("!!document.querySelectorAll('#dockerList .docker-choice')["+index+"]"), "Docker picker populated");
        await remote.eval("document.querySelectorAll('#dockerList .docker-choice')["+index+"].click()");
        await until(() => remote.eval("!document.querySelector('#dockerDialog').open && document.querySelector('#directoryDialog').open"), "container folder picker");
        await remote.eval("document.querySelector('#browsePick').click()");
        await until(() => remote.eval("[...document.querySelectorAll('.pane .xterm-helper-textarea')].some(e=>e.getClientRects().length) && document.querySelector('#workspaceContext').textContent.includes('Docker')"), "nested terminal ready");
        await verifyRemote("SSH · Docker");
        if (process.env.WINCMUX_TEAM_STOP_FIXTURE === "1") {
          const target = process.env.WINCMUX_ACTIVITY_SSH_CONTAINER;
          assert.equal(execFileSync("docker",["inspect","--format","{{.Name}}",target],{encoding:"utf8"}).trim(),"/wincmux-team-168-test");
          await page.eval("window.staleRemoteTeamAction=document.querySelector('.team-current').lastElementChild");
          execFileSync("docker",["stop","-t","1",target],{windowsHide:true,timeout:20000});
          await until(()=>page.eval("!document.querySelector('.team-current')"),"stopped fixture disappears from team roster");
          await page.eval("window.staleRemoteTeamAction.click()");
          await until(()=>page.eval("!document.getElementById('teamView').hidden && !!document.querySelector('#teamView [role=status]')"),"stopped remote target reports failure");
          console.log("Stopped SSH Docker pane cannot redirect to its host or a sibling.");
        }
      }
    }
    const sessionSignature = async () => (await callTool("wincmux_list_terminals")).workspaces.flatMap(ws=>ws.sessions.map(s=>s.session_id)).sort();
    const sessionsBefore = await sessionSignature();
    await page.eval("document.querySelector('#teamRail button').click()");
    const changed = await page.eval(`(async () => {
      const view = document.getElementById('teamView');
      const probe = new BroadcastChannel("wincmux-team-view-v1");
      const owner = crypto.randomUUID();
      const initial = new Promise(resolve=>{ probe.onmessage=event=>{ if(event.data.spaces?.some(ws=>ws.name==="Team A")) resolve(event.data.owner); }; });
      probe.postMessage({type:"subscribe",owner});
      const publisher = await initial;
      let broadcasts = 0;
      probe.onmessage=event=>{ if(event.data.type==="spaces" && event.data.owner===publisher) broadcasts++; };
      let updates = 0;
      const observer = new MutationObserver(() => updates++);
      observer.observe(view,{childList:true,subtree:true});
      // Wait for the remote window's subscription handshake and its first snapshot.
      let last;
      for(let attempt=0;attempt<10;attempt++) {
        const sample = updates + broadcasts;
        await new Promise(resolve=>setTimeout(resolve,250));
        if (last===sample && sample===updates+broadcasts) break;
        last=sample;
      }
      updates=0; broadcasts=0;
      for(let i=0;i<50;i++) window.refreshLocalActivity();
      await new Promise(resolve=>setTimeout(resolve,650));
      observer.disconnect();
      probe.postMessage({type:"unsubscribe",owner});
      probe.close();
      return {updates,broadcasts};
    })()`);
    assert.deepEqual(changed,{updates:0,broadcasts:0},"duplicate activity refreshes: "+JSON.stringify(changed));
    assert.deepEqual(await sessionSignature(),sessionsBefore,"team view inspection preserves live sessions");
    if (process.env.WINCMUX_TEAM_LIFECYCLE) {
      const added = await page.eval("rpc('group.create',"+JSON.stringify({workspace_id:a,name:"Moved member"})+")");
      await page.eval("rpc('session.group.set',"+JSON.stringify({workspace_id:a,session_id:sid,group_id:added.group.id})+")");
      await until(()=>page.eval("[...document.querySelectorAll('.team-group')].some(g=>g.textContent.includes('Moved member')&&g.nextElementSibling?.querySelector('.team-identity')?.textContent.includes('Team member A'))"),"alias follows group move");
      await page.eval("window.teamTestReloading = true");
      await page.request("Page.reload");
      await until(()=>page.eval("!window.teamTestReloading && typeof state !== 'undefined' && state.bootstrapReady").catch(()=>false),"reloaded desktop");
      await page.eval("document.getElementById('teamMode').click()");
      await until(()=>page.eval("!!document.querySelector('#teamRail button')"),"reloaded roster");
      await page.eval("document.querySelector('#teamRail button').click()");
      await until(()=>page.eval("[...document.querySelectorAll('.team-identity button')].some(el=>el.textContent==='Team member A')"),"persistent pane alias");
      await page.eval("window.staleTeamAction = [...document.querySelectorAll('.team-row')].find(row=>row.textContent.includes('Team member A')).lastElementChild");
      await page.eval("rpc('session.close',{session_id:"+JSON.stringify(sid)+"})");
      await page.eval("window.staleTeamAction.click()");
      await until(()=>page.eval("!!document.querySelector('#teamView [role=status]') && !document.getElementById('teamView').hidden"),"closed session click explains failure in team view");
      const after = await sessionSignature();
      assert.ok(!after.includes(sid));
      assert.deepEqual(after,sessionsBefore.filter(s=>s!==sid),"stale jump did not launch a replacement shell");
      console.log("Reload retained alias; stale action after session close preserved remaining terminals.");
    }
    console.log("Workspace scope, inactive member, terminal input and list return verified.",temp);
  } finally {
    remote?.close();
    if (page) { await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{}); page.close(); }
    if (child.exitCode === null) child.kill();
  }
}
test().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
