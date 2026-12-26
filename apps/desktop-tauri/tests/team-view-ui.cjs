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
  function seedScrollNotices(workspace) {
    const sql="INSERT INTO notifications(id,workspace_id,title,body,level,source,created_at) VALUES(hex(randomblob(16)),?,?,'Scroll test','info','test',strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 seconds'))";
    execFileSync("python",["-c","import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.executemany(sys.argv[2],[(sys.argv[3],f'Notice {i}') for i in range(60)]); db.commit()",path.join(temp,"data","wincmux.db"),sql,workspace]);
  }
  async function scrollList(client,selector) {
    const rect=await client.eval(`(()=>{const list=document.querySelector(${JSON.stringify(selector)});list.scrollTop=0;const r=list.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,height:r.height,range:list.scrollHeight-list.clientHeight,tab:document.querySelector('#noticeTimeline').getBoundingClientRect().top}})()`);
    assert.ok(rect.height>0 && rect.range>100,selector+" has its own scroll range");
    await client.request("Input.dispatchMouseEvent",{type:"mouseWheel",x:rect.x,y:rect.y,deltaX:0,deltaY:rect.range+100});
    await until(()=>client.eval("document.querySelector("+JSON.stringify(selector)+").scrollTop>0"),selector+" wheel input");
    assert.equal(await client.eval("document.querySelector('#noticeTimeline').getBoundingClientRect().top"),rect.tab,"tab stays visible");
  }
  async function nextHistoryPage(client) {
    await scrollList(client,"#noticeTimelineList");
    const point=await until(()=>client.eval("(()=>{const b=document.querySelector('#noticeTimelineList > button');if(!b)return false;const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return document.elementFromPoint(x,y)===b && {x,y}})()"),"load more reached by scrolling");
    for(const type of ["mousePressed","mouseReleased"]) await client.request("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1});
    await until(()=>client.eval("document.querySelectorAll('#noticeTimelineList article').length>50"),"older page appended");
  }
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
      await until(()=>page.eval(`state.selectedWorkspaceId===${JSON.stringify(id)} && !workspaceTransition.switchInFlight &&
        leafPanes().some(p=>p.pane_id===state.selectedPaneId) && state.paneCards.has(state.selectedPaneId)`),"selected workspace pane ready");
      return id;
    }
    if (process.argv.includes("--empty-return")) {
      const selected = await workspace("Empty return");
      await page.eval(`window.teamTransitions=[];
        new MutationObserver(records=>teamTransitions.push(...records.map(r=>r.oldValue)))
          .observe(document.querySelector('#teamView'),{attributes:true,attributeFilter:['hidden'],attributeOldValue:true});
        window.initialTerminal=document.querySelector('#paneSurface .pane-leaf');
        if (${process.argv.includes('--dormant')}) {
          state.dormantPaneSessions[initialTerminal.dataset.paneId]={session_id:crypto.randomUUID()};
        }
        document.querySelector('#teamMode').click()`);
      await until(()=>page.eval("document.querySelector('#teamRail').textContent.includes('Empty return')"),'empty team loaded');
      await page.eval("document.querySelector('[data-team-key=feed]').click()");
      assert.equal(await page.eval("document.querySelectorAll('#teamView .team-row').length"),0);
      const captureReturn=async name=>{
        if (!process.env.WINCMUX_VIEWER_SCREENSHOT_DIR || !process.argv.includes('--dormant')) return;
        await require('./check-hidden-window.cjs')(page,child);
        const shot=await page.request('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,name+'.png'),Buffer.from(shot.data,'base64'));
      };
      await captureReturn('empty-team');
      const clickTab=async id=>{
        const point=await page.eval(`(()=>{const r=document.getElementById('${id}').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
        for(const type of ["mousePressed","mouseReleased"]) await page.request("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1});
      };
      for(let i=0;i<3;i++){
        if(i) await clickTab("teamMode");
        await page.eval("teamTransitions.length=0");
        await clickTab("terminalMode");
        await new Promise(resolve=>setTimeout(resolve,550));
        const result=await page.eval(`[document.querySelector('#teamView').hidden,document.querySelector('#paneSurface').checkVisibility(),
          state.selectedWorkspaceId,teamTransitions.length,initialTerminal===document.querySelector('#paneSurface .pane-leaf')]`);
        assert.deepEqual(result,[true,true,selected,1,true]);
      }
      console.log("Empty team returned cleanly three times, same workspace and pane");
      await captureReturn('terminal-return');
      await clickTab("teamMode");
      await page.eval("[...document.querySelectorAll('#teamRail [data-nav-kind=workspace]')].find(n=>n.textContent.includes('Empty return')).click()");
      await clickTab("terminalMode");
      await until(()=>page.eval("document.querySelector('#teamView').hidden && initialTerminal===document.querySelector('#paneSurface .pane-leaf')"),"selected workspace retained");
      const other=await workspace("Second empty workspace");
      await clickTab("teamMode");
      await until(()=>page.eval("document.querySelector('#teamRail').textContent.includes('Second empty workspace')"),"second workspace loaded");
      await page.eval("[...document.querySelectorAll('#teamRail [data-nav-kind=workspace]')].find(n=>n.textContent.includes('Empty return')).click()");
      await clickTab("terminalMode");
      await until(()=>page.eval(`document.querySelector('#teamView').hidden && state.selectedWorkspaceId===${JSON.stringify(selected)}`),"switch to selected empty workspace");
      assert.notEqual(other, selected);
      console.log('Explicit empty workspace navigation verified');
      return;
    }
    if (process.argv.includes("--pane-overview")) {
      await workspace("Compact panes");
      await require("./pane-overview.cjs")(page,child);
      return;
    }
    if (process.argv.includes("--remote-live-scope")) {
      const data=path.join(temp,"data");
      fs.mkdirSync(data,{recursive:true});
      const profiles=Array.from({length:17},(_,i)=>({
        name:"개발 서버 "+i+" 긴 이름의 테스트 프로젝트",host:"staging-"+i+".example.invalid",
        port:22,user:"dev",project:{path:"/workspace/example/app-"+i}
      }));
      fs.writeFileSync(path.join(data,"ssh-profiles.json"),JSON.stringify(profiles));
      for (const mode of ['docker','ssh']) {
        const isDocker = mode === 'docker';
        await page.eval(`window.__TAURI__.core.invoke('open_${mode}_workspace')`);
        remote = await connect(port, child, target=>target.url.includes('ssh-workspace.html') && target.url.includes('docker')===isDocker);
        if (isDocker) {
          const id = JSON.stringify(process.env.WINCMUX_ACTIVITY_CONTAINER);
          await until(()=>remote.eval(`[...(document.querySelector('#container')?.options || [])].some(option=>option.value===${id})`),'Docker fixture');
          await remote.eval(`(() => {
            const select=document.querySelector('#container'); select.value=${id};
            select.dispatchEvent(new Event('change',{bubbles:true}));
            document.querySelector('#directory').value='/tmp'; document.querySelector('#targetForm').requestSubmit();
          })()`);
        } else {
          const profile = {host:'127.0.0.1',user:'root',port:process.env.WINCMUX_ACTIVITY_SSH_PORT,identity:process.env.WINCMUX_ACTIVITY_SSH_KEY};
          await until(()=>remote.eval("!!document.querySelector('#aliasHint')?.textContent"),'SSH profile form');
          await until(()=>remote.eval('document.querySelectorAll("#profiles li").length===17'),'17 saved SSH profiles');
          const menuErrors=await remote.eval(`(()=>{
          const errors=[];
          const filter=document.querySelector("#profileFilter");
          filter.value="staging-16";
          filter.dispatchEvent(new Event("input"));
          const rows=document.querySelectorAll("#profiles li:not([hidden])");
          if(rows.length!==1) errors.push(["SSH filter",rows.length]);
          const summary=rows[0]?.querySelector("summary");
          summary?.click();
          if(!summary?.closest("details[open]") || !summary.getBoundingClientRect().width) errors.push(["SSH menu open"]);
          summary?.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
          if(document.querySelector("#profiles details[open]")) errors.push(["SSH menu Escape"]);
          filter.value="";
          filter.dispatchEvent(new Event("input"));
          return errors;
          })()`);
          assert.deepEqual(menuErrors,[]);
          console.log("SSH saved connection filter, menu and Escape passed with 17 entries.");
          await remote.eval(`document.querySelector('#newSshMode').click();for(const [k,v] of Object.entries(${JSON.stringify(profile)}))document.getElementById(k).value=v;document.querySelector('#connectionForm').requestSubmit()`);
          await until(()=>remote.eval("document.querySelector('#authDialog').open || !document.querySelector('#workspace').hidden"),'SSH connection');
          if (await remote.eval("document.querySelector('#authDialog').open")) {
            const fingerprint = await remote.eval("document.querySelector('#authFingerprint').textContent");
            assert.ok(process.env.WINCMUX_ACTIVITY_SSH_FINGERPRINTS.split(' ').includes(fingerprint));
            await remote.eval("document.querySelector('#authSubmit').click()");
          }
        }
        await until(()=>remote.eval("!!document.querySelector('.pane .xterm-helper-textarea')"),mode+' terminal');
        assert.equal(await remote.eval('window.__TAURI__.window.getCurrentWindow().isVisible()'),false);
        await remote.eval("document.querySelector('#terminalRendererSettingsBtn').click();document.querySelector('#agentCommandManagerBtn').click()");
        assert.ok(await remote.eval("!!document.querySelector('.agent-command-manager[open] .agent-command-reload svg')"),mode+" command manager");
        await remote.eval("document.querySelector('.agent-manager-close').click()");
        await remote.eval("document.querySelector('#workspaceAlerts').click();document.querySelector('#activityPicker button').click()");
        const terminalId = await until(()=>remote.eval("JSON.parse(document.querySelector('#activityList [data-activity-id]')?.dataset.activityId || '[]')[2]"),mode+' terminal identity');
        await remote.eval("document.querySelector('#closeWorkspaceAlerts').click()");
        if (!isDocker) {
          // BusyBox ash may still be reading the cursor-position reply after printing its first prompt.
          const ready={id:terminalId,text:"\r"};
          await until(()=>remote.eval("document.querySelector('.xterm-rows')?.textContent.includes('#')"),'SSH fixture shell prompt');
          await until(async ()=>{
            await remote.eval(`window.__TAURI__.core.invoke('ssh_workspace',{action:'terminal-input',params:${JSON.stringify(ready)}})`);
            await new Promise(resolve=>setTimeout(resolve,400));
            return remote.eval("document.querySelector('.xterm-rows')?.textContent.split('#').length>=3");
          },'SSH fixture accepted input',6000);
        }
        const result = Buffer.from(`${mode} report ready`).toString('base64');
        const send = (state, message) => {
          const params = {id:terminalId,text:`printf '\\033]7501;state=${state}:msg=${message}\\007'\r`};
          return remote.eval(`window.__TAURI__.core.invoke('ssh_workspace',{action:'terminal-input',params:${JSON.stringify(params)}})`);
        };
        await remote.eval("document.getElementById('teamMode').click()");
        await until(()=>remote.eval("!!document.querySelector('.team-freshness time[datetime]')"),mode+' team inventory');
        await remote.eval("document.querySelector('#terminalMode').click()");
        await until(()=>remote.eval("document.querySelector('#teamView').hidden && document.querySelector('#panes').checkVisibility()"),mode+' plain terminal return');
        await remote.eval("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
        await remote.eval("document.querySelector('#teamMode').click()");
        await remote.eval("document.querySelector('[data-team-key=feed]').click()");
        await send('working',Buffer.from(`${mode} in progress`).toString('base64'));
        await until(()=>remote.eval("!!document.querySelector('#teamView .team-status[data-state=working]')"),mode+' live working status').catch(async error=>{
          await remote.eval("document.querySelector('#terminalMode').click()");
          await new Promise(resolve=>setTimeout(resolve,300));
          throw Error(error.message+' / '+await remote.eval("[document.querySelector('#sshStatus')?.textContent,document.querySelector('.xterm-rows')?.textContent?.slice(-400)].join(' | ')").catch(()=>''));
        });
        await remote.eval("document.querySelector('[data-team-key=cards]').click();document.querySelector('.team-card-open').click();document.querySelector('#teamRail [data-nav-kind=group]').click()");
        await send('done',result);
        await until(()=>remote.eval(`document.querySelector('.team-member-grid .team-detail')?.textContent.includes('${mode} report ready')`),mode+' completion in room card');
        await require("./team-density-ui.cjs")(remote,child,mode);
        await remote.eval("document.querySelector('.team-inspect').click()");
        assert.equal(await remote.eval("document.querySelector('.team-timeline[open] textarea').disabled"),true,'shell cannot receive agent instructions');
        await remote.eval("document.querySelector('[data-close-timeline]').click()");
        await remote.eval("document.getElementById('workspaceSkillsBtn').click()");
        await until(()=>remote.eval("!!document.querySelector('#workspaceSkillsDialog[open]:not([aria-busy])')"),mode+' shared skill manager');
        assert.equal(await remote.eval("!!document.querySelector('[data-library-group-filter]')"),true);
        console.log(`${mode}: live updates, room scope and shared skill filter verified.`);
        if (process.env.WINCMUX_TEAM_MOCK_CLAUDE === '1') {
          await remote.eval("document.querySelector('#workspaceSkillsDialog').close();document.querySelector('#newClaude').click()");
          await until(()=>remote.eval("document.querySelector('#remoteHookDialog').open || !!document.querySelector('.team-row[data-state=working]')"),'mock Claude launch');
          await remote.eval("if(document.querySelector('#remoteHookDialog').open)document.querySelector('#remoteHookRegister').click()");
          await until(()=>remote.eval("!!document.querySelector('.team-row[data-state=working] .team-inspect')"),mode+' mock agent',12000).catch(async e=>{
            throw Error(e.message+await remote.eval("document.body.innerText.slice(-900)"));
          });
          await remote.eval("document.querySelector('.team-row[data-state=working] .team-inspect').click()");
          assert.equal(await remote.eval("document.querySelector('#teamMessage').disabled"),false);
          await remote.eval("document.querySelector('#teamMessage').value='Review UI';document.querySelector('.team-timeline form').requestSubmit()");
          await until(()=>remote.eval("!document.querySelector('#teamMessage').disabled"),'queue receipt');
          assert.equal(await remote.eval("document.querySelector('#teamMessage').value"),'',await remote.eval("document.querySelector('.team-timeline footer').textContent"));
          console.log(mode+' mock agent queue accepted');
          await remote.eval("document.querySelector('[data-close-timeline]').click();document.querySelector('#terminalMode').click()");
          await until(()=>remote.eval("document.querySelector('#compactPanes').checkVisibility()"),mode+' pane overview button');
          await remote.eval("document.querySelector('#compactPanes').click();document.querySelector('.po-mode[data-view=table]').click()");
          assert.ok(await remote.eval("!!document.querySelector('.po-table tr[data-status=working]')"),mode+' remote working row');
          await remote.eval("document.querySelector('.po-table tr[data-status=working] .po-open').click()");
          assert.equal(await remote.eval("document.querySelectorAll('#panes .po-expanded').length"),1);
          await remote.eval("document.querySelector('#compactPanes').click();document.querySelector('.po-mode[data-view=cards]').click()");
          assert.ok(await remote.eval("document.querySelector('.pane-overview').open && !!document.querySelector('.po-cards .po-open')"));
          console.log(mode+' compact pane list and card verified');
        }
        remote.close();
        remote = null;
      }
      return;
    }
    if (process.argv.includes("--live-scope")) {
      const id = await workspace("Live team fixture");
      const args = [path.join(__dirname,"agent-fixture.cjs"),"--work-report","--numbered-reports","--claude"];
      const rpc = (method,params) => page.eval(`rpc(${JSON.stringify(method)},${JSON.stringify(params)})`);
      const sid = await page.eval(`startSessionForPane(state.selectedPaneId,${JSON.stringify({force:true,cmd:process.execPath,args,cwd:temp,focusTerm:false})})`);
      await until(async () => (await rpc('session.tail',{session_id:sid})).output.includes('AGENT_FIXTURE_READY'),'team agent ready');
      const secondArgs = args.filter(arg=>arg!=='--claude');
      const second = await page.eval(`(async () => {
        const {second} = await splitPaneInternal(state.selectedPaneId,'horizontal',{autoStartIfMissing:false});
        return startSessionForPane(second,${JSON.stringify({force:true,cmd:process.execPath,args:secondArgs,cwd:temp,focusTerm:false})});
      })()`);
      await until(async () => (await rpc('session.tail',{session_id:second})).output.includes('AGENT_FIXTURE_READY'),'second team agent ready');
      const group = await page.eval(`rpc('group.create',${JSON.stringify({workspace_id:id,name:"Empty team group"})})`);
      assert.ok(group.group.id);
      await page.eval("loadPaneGroups()");
      await page.eval("document.querySelector('#compactPanes').click();document.querySelector('.po-mode[data-view=table]').click()");
      const send = event => rpc('session.write',{session_id:sid,data:`#hook:${event}#`});
      await send('SessionStart');
      await until(async ()=>(await rpc('session.tail',{session_id:sid})).output.includes('HOOK_EXIT:SessionStart:0'),'Claude started');
      await send('UserPromptSubmit');
      await until(()=>page.eval("document.querySelector('.po-table tbody tr[data-status=working]')?.textContent.includes('Request 1')"),'live request while compact table is open');
      await page.eval("document.querySelector('.po-close').click();document.querySelector('#teamMode').click()");
      await until(() => page.eval("!!document.querySelector('.team-freshness time[datetime]')"),"team inventory loaded");
      await until(() => page.eval("!!document.querySelector('#teamView .team-status[data-state=working]')"),"working event reached the central feed");
      await page.eval(`(() => {
        const filters = document.querySelector('.team-filter-toggle');
        if (filters.checkVisibility() && filters.getAttribute('aria-expanded')==='false') filters.click();
        window.teamSearch=document.querySelector('.team-member-search input');
        teamSearch.focus();
        teamSearch.value='typing a draft';
      })()`);
      assert.equal(await page.eval('document.activeElement===teamSearch'),true,'search received focus');
      await send('Stop');
      await until(() => page.eval("!!document.querySelector('#teamView .team-status[data-state=done]')"),"completion rendered during search input");
      assert.equal(await page.eval("document.activeElement===teamSearch && teamSearch.value==='typing a draft'"),true);
      const secondTail = async () => (await rpc('session.tail',{session_id:second})).output;
      await rpc('session.write',{session_id:second,data:'#hook:SessionStart#'});
      await until(async ()=>(await secondTail()).includes('HOOK_EXIT:SessionStart:0'),'agent session started');
      await rpc('session.write',{session_id:second,data:'#paste-on#'});
      await until(async ()=>(await secondTail()).includes('PASTE_MODE_ON'),'agent input ready');
      await rpc('session.write',{session_id:second,data:'#hook:UserPromptSubmit#'});
      await until(() => page.eval("!!document.querySelector('#teamView .team-status[data-state=working]')"),"second member working");
      await page.eval(`teamSearch.blur(); document.querySelector('[data-team-key=cards]').click();
        [...document.querySelectorAll('.team-workspace-card')].find(card=>card.querySelector('.team-card-name').textContent==='Live team fixture').querySelector('.team-card-open').click()`);
      assert.equal(await page.eval("document.querySelector('#teamRail [data-nav-kind=workspace][aria-current=true]').textContent.includes('Live team fixture')"),true);
      assert.ok(await page.eval("document.querySelector('.team-card-detail .team-row .team-status[data-state=done]')?.checkVisibility()"));
      assert.match(await page.eval("document.querySelector('.team-card-detail [data-state=done].team-row .team-work').textContent"),/Request 1.*Result 1/);
      await page.eval("[...document.querySelectorAll('#teamRail [data-nav-kind=group]')].find(node=>!node.textContent.includes('Empty team group')).click()");
      assert.equal(await page.eval("document.querySelector('.team-card-detail h2 .team-card-name').textContent===document.querySelector('#teamRail [aria-current=true] .team-nav-name').textContent"),true);
      assert.equal(await page.eval("document.querySelectorAll('.team-member-grid .team-row').length"),2);
      await require("./team-density-ui.cjs")(page,child,"local");
      assert.equal(await page.eval("document.querySelector('.team-member-grid .team-row').dataset.state"),'working');
      const providers = await page.eval(`[...document.querySelectorAll('.team-member-grid .team-tool')].map(node=>[node.textContent,node.querySelector('svg path')?.getAttribute('d')])`);
      assert.deepEqual(providers.map(([name])=>name),['Codex','Claude Code']);
      assert.ok(providers.every(([,glyph])=>glyph) && providers[0][1]!==providers[1][1]);
      await page.eval(`(() => {
        const picker = document.querySelector('.team-member-picker');
        picker.value=[...picker.options].find(option=>option.textContent.includes('Claude')).value;
        picker.dispatchEvent(new Event('change'));
      })()`);
      assert.equal(await page.eval("document.querySelectorAll('.team-member-grid .team-row').length"),1);
      assert.equal(await page.eval("document.querySelector('.team-member-grid .team-row').dataset.state"),'done');
      await page.eval("const picker=document.querySelector('.team-member-picker'); picker.value=''; picker.dispatchEvent(new Event('change'))");
      const captureTeam = async name => {
        if (!process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) return;
        await require('./check-hidden-window.cjs')(page, child);
        const shot = await page.request('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,name+'.png'),Buffer.from(shot.data,'base64'));
      };
      await page.eval("document.querySelector('.team-row[data-state=done] .team-inspect').click()");
      await until(()=>page.eval("document.querySelector('[data-team-history]').textContent.includes('Result 1')"),'Claude completion history');
      await captureTeam('teammate-history');
      await page.eval("document.querySelector('[data-close-timeline]').click(); document.querySelector('.team-row[data-state=working] .team-inspect').click()");
      const signal = event => rpc('session.write',{session_id:second,data:'#hook:'+event+'#'});
      await signal('PermissionRequest');
      await until(()=>page.eval("document.querySelectorAll('[data-task-steps] li').length===2"),'input needed');
      await signal('PostToolUse');
      await until(()=>page.eval("document.querySelectorAll('[data-task-steps] li').length===3"),'tool activity');
      assert.equal(await page.eval("document.querySelector('[data-team-history]').textContent.includes('Result 1')"),false,'no history from other teammate');
      const submit = async text => {
        await page.eval(`document.querySelector('#teamMessage').value=${JSON.stringify(text)};document.querySelector('.team-timeline form').requestSubmit()`);
        await until(()=>page.eval("!document.querySelector('#teamMessage').disabled"),'composer ready');
        assert.equal(await page.eval("document.querySelector('#teamMessage').value"),'',await page.eval("document.querySelector('.team-timeline footer').textContent"));
      };
      await submit('Review the filtered cards');
      assert.ok((await rpc('followup.list',{session_id:second})).items.some(item=>item.prompt==='Review the filtered cards'));
      assert.equal((await rpc('followup.list',{session_id:sid})).items.length,0);
      await captureTeam('teammate-steps');
      await page.eval("document.querySelector('[data-close-timeline]').click()");
      if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
        const checkHidden = require('./check-hidden-window.cjs');
        const initial = await checkHidden(page, child);
        try {
          for (const [name, size] of [['team-live-card',null],['team-live-card-narrow',[800,620]]]) {
            await checkHidden(page, child, size);
            assert.ok(await page.eval("[...document.querySelectorAll('#teamView,.team-member-grid,.team-member-grid .team-row')].every(node=>node.scrollWidth<=node.clientWidth+1)"),name+' has no horizontal overflow');
            const shot = await page.request('Page.captureScreenshot',{format:'png'});
            fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,name+'.png'),Buffer.from(shot.data,'base64'));
          }
        } finally { await checkHidden(page, child, initial); }
      }
      await signal('Stop');
      const received = async text => (await rpc('session.tail',{session_id:second})).output.includes('RECEIVED:'+Buffer.from(text).toString('base64'));
      await until(()=>received('Review the filtered cards'),'queued instruction delivered',12000).catch(async error=>{
        console.error(await secondTail(),await rpc('followup.list',{session_id:second}));
        throw error;
      });
      await signal('UserPromptSubmit');
      await until(()=>page.eval("!!document.querySelector('.team-row[data-state=working]')"),'new turn');
      await page.eval("document.querySelector('.team-row[data-state=working] .team-inspect').click()");
      await until(()=>page.eval("document.querySelectorAll('[data-task-steps] li').length===1 && document.querySelector('[data-current-task]').textContent.includes('Request 2')"),'second request resets timeline');
      await submit('Please verify again');
      await signal('Stop');
      await until(()=>received('Please verify again'),'follow-up reply delivered',12000);
      await page.eval("document.querySelector('[data-close-timeline]').click();document.querySelector('.team-back').click()");
      await captureTeam('workspace-overview');
      await page.eval("[...document.querySelectorAll('.team-workspace-card')].find(card=>card.querySelector('.team-card-name').textContent==='Live team fixture').querySelector('.team-card-open').click()");
      await page.eval("[...document.querySelectorAll('#teamRail [data-nav-kind=group]')].find(node=>node.textContent.includes('Empty team group')).click()");
      assert.equal(await page.eval("document.querySelector('#teamView .team-empty').textContent.includes('Empty team group') && !document.querySelector('#teamView .team-workspace-card')"),true);
      const last = await page.eval("document.querySelector('.team-freshness time').dateTime");
      await page.eval("document.querySelector('[data-team-key=refresh]').click()");
      await until(() => page.eval(`document.querySelector('.team-freshness time').dateTime > ${JSON.stringify(last)} && document.querySelector('[data-team-key=refresh]').getAttribute('aria-disabled')==='false'`),"manual refresh completed");
      await page.eval("document.querySelector('#terminalMode').click()");
      await until(()=>page.eval(`document.querySelector('#teamView').hidden && state.selectedGroupId===${JSON.stringify(group.group.id)}`),"empty group returned");
      await page.eval("document.querySelector('#teamMode').click()");
      await until(()=>page.eval("!document.querySelector('#teamView').hidden && !!document.querySelector('#teamRail [aria-current=true][data-nav-kind=group]')"),"restore team group");
      await page.eval("document.querySelector('#teamRail [data-nav-kind=root]').click();document.querySelector('[data-team-key=feed]').click()");
      await until(()=>page.eval("!!document.querySelector('.team-row > button:last-child')"),"teammate jump available");
      await page.eval("document.querySelector('[data-team-key=density-simple]').click();document.querySelector('.team-short-row button:last-child').click()");
      await until(()=>page.eval("document.querySelector('#teamView').hidden && !document.querySelector('#teamMode').disabled && !!document.querySelector('.pane-leaf.active .xterm')"),"open live teammate");
      await page.eval("window.teamTestReloading=true");
      await page.request("Page.reload");
      await until(()=>page.eval("!window.teamTestReloading && typeof state !== 'undefined' && state.bootstrapReady").catch(()=>false),"reloaded team UI");
      await page.eval("document.querySelector('#teamMode').click()");
      await until(()=>page.eval("document.querySelector('[data-team-key=density-simple]')?.ariaPressed==='true'"),"saved density after reload");
      console.log("Live Team feed, search focus, synchronized card scope, empty group, teammate jump and manual refresh verified.");
      return;
    }
    if (process.argv.includes("--bulk-move")) {
      const project = path.join(temp,"Bulk terminal move");
      fs.mkdirSync(project);
      const created = await page.eval(`(async()=>{
        try {
          const {workspace}=await rpc("workspace.create",{name:"Bulk terminal move",path:${JSON.stringify(project)},backend:"custom"});
          await loadWorkspaces();
          await runWorkspaceTransition(workspace.id,{reason:"test",autoSession:false});
          return {id:workspace.id};
        } catch(error) { return {error:String(error?.message ?? error)}; }
      })()`);
      assert.ok(created.id,created.error);
      const workspaceId = created.id;
      const result = await page.eval(`(async()=>{
        let step="split";
        try {
          const workspaceId=${JSON.stringify(workspaceId)};
          await loadPanes(workspaceId);
          const split=await splitPaneInternal(leafPanes()[0].pane_id,"horizontal",{autoStartIfMissing:false});
          const panes=[split.first,split.second];
          const args=["-e","setInterval(()=>{},1000)"];
          const ids=[];
          step="start terminals";
          for(const pane of panes) ids.push(await startSessionForPane(pane,{force:true,cmd:${JSON.stringify(process.execPath)},args,focusTerm:false}));
          step="create destination";
          const {group}=await rpc("group.create",{workspace_id:workspaceId,name:"Moved terminals"});
          await loadPaneGroups(workspaceId);
          openLocalTerminalManager(null);
          return {panes,sessions:ids,group:group.id};
        } catch (error) { return {error:step+": "+String(error?.message ?? error)}; }
      })()`);
      assert.ok(!result.error,result.error);
      assert.equal(new Set(result.sessions).size,2);
      await page.eval('document.querySelector(".terminal-management [data-select]").click()');
      await page.eval('document.querySelector(".terminal-management [data-move]").click()');
      await until(()=>page.eval('!document.querySelector(".terminal-management[open]")'),'terminal manager closes after bulk move');
      const moved = await page.eval(`(async ({panes,sessions,group})=>{
        const bindings=(await rpc("session.group.list",{workspace_id:${JSON.stringify(workspaceId)}})).bindings;
        const saved=(await rpc("session.list",{workspace_id:${JSON.stringify(workspaceId)}})).sessions;
        return state.selectedGroupId===group && panes.every((pane,i)=>state.paneSessions[pane]===sessions[i]) &&
          sessions.every(id=>bindings.some(binding=>binding.session_id===id && binding.group_id===group)
            && saved.some(session=>session.id===id && session.status==="running"));
      })(${JSON.stringify(result)})`);
      assert.equal(moved,true,'same pane and live session IDs after moving');
      await page.eval(`(()=>{
        state.agentStates.set(${JSON.stringify(result.sessions[0])},{
          session_id:${JSON.stringify(result.sessions[0])},workspace_id:${JSON.stringify(workspaceId)},
          work_provider:"cursor-agent",state:"done",source:"hook",work_excerpt:"Cursor review finished",
          hook:{provider:"cursor-agent",active:true,received:true},completed_at_ms:Date.now()
        });
        document.getElementById("teamMode").click();
      })()`);
      await until(()=>page.eval('document.getElementById("teamView").textContent.includes("Cursor review finished")'),'Cursor task visible in Team view');
      const cursor = await page.eval(`(()=>{
        const filter=[...document.querySelectorAll("#teamView .team-filter-fields select")].find(select=>[...select.options].some(option=>option.value==="cursor-agent"));
        filter.value="cursor-agent";
        filter.dispatchEvent(new Event("change",{bubbles:true}));
        return document.getElementById("teamView").textContent.includes("Cursor review finished");
      })()`);
      assert.equal(cursor,true,'Cursor filters the Team feed');
      console.log("Two running terminals moved together without restarting and Cursor filtered in Team view.");
      return;
    }
    const a = await workspace("Team A");
    const folder = path.join(temp,"Team A");
    fs.mkdirSync(path.join(folder,".agents"),{recursive:true});
    fs.writeFileSync(path.join(folder,".gitignore"),"");
    fs.writeFileSync(path.join(folder,"AGENTS.md"),"# Team A");
    const fileKinds={"AGENTS.md":"document",".gitignore":"config","main.PY":"code","logo.svg":"image","records.csv":"data","backup.tar.gz":"archive","LICENSE":"generic"};
    for(const name of Object.keys(fileKinds).slice(2)) fs.writeFileSync(path.join(folder,name),"");
    const imageTest = require("./image-preview.cjs");
    await imageTest.writeImages(page,(name,bytes)=>fs.writeFileSync(path.join(folder,name),bytes));
    await page.eval("document.getElementById('workspaceViewerBtn').click()");
    await until(()=>page.eval("document.querySelector('#viewerTree [title=\u0022.gitignore\u0022]')?.textContent==='.gitignore'"),"dotfile name is exact");
    assert.equal(await page.eval("document.querySelector('#viewerTree [title=\u0022AGENTS.md\u0022]').textContent"),"AGENTS.md");
    const kinds=await page.eval("Object.fromEntries([...document.querySelectorAll('#viewerTree [data-file-type]')].map(n=>[n.textContent,n.dataset.fileType]))");
    for(const [name,type] of Object.entries(fileKinds)) assert.equal(kinds[name],type,name);
    assert.equal(await page.eval("new Set([...document.querySelectorAll('#viewerTree [data-file-type]')].map(n=>getComputedStyle(n,'::before').backgroundImage)).size"),7);
    await until(()=>page.eval("document.querySelector('#viewerTree [title=\".agents\"]')?.textContent==='.agents'"),"dot-directory name is exact");
    await page.eval("document.querySelector('#viewerTree [title=\".agents\"]').click()");
    await until(()=>page.eval("document.querySelector('#viewerTree [title=\".agents\"]').getAttribute('aria-expanded')==='true'"),"expand dot-directory");
    await shot("files");
    await imageTest.verify(page,"#viewerTree",shot);
    await page.eval("document.getElementById('viewerSearchOptionsToggle').click();const field=document.getElementById('viewerContentInput');field.value='Team A';field.dispatchEvent(new Event('input'));document.getElementById('viewerSearchOptionsToggle').click()");
    const chip = "#viewerSearchForm .viewer-filter-summary button";
    assert.ok(await page.eval("document.querySelector("+JSON.stringify(chip)+").getClientRects().length"));
    await page.eval("document.querySelector("+JSON.stringify(chip)+").focus()");
    assert.ok(await page.eval("document.activeElement.getAttribute('aria-label')?.includes('Team A')"));
    await page.eval("document.activeElement.click()");
    assert.equal(await page.eval("document.activeElement.id"),"viewerSearchInput");
    assert.equal(await page.eval("document.getElementById('viewerContentInput').value"),"");
    await page.eval("document.getElementById('viewerSearchInput').value='.gitignore';document.getElementById('viewerSearchForm').requestSubmit()");
    await until(()=>page.eval("document.querySelector('.workspace-viewer-search-result .workspace-viewer-git-name')?.textContent==='.gitignore'"),"dotfile search preserves the leading dot");
    assert.equal(await page.eval("document.querySelector('.workspace-viewer-search-result [data-file-type]').dataset.fileType"),"config");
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
    for (const [workspaceId,title] of [[a,"Notice A"],[b,"Notice B"]]) {
      await page.eval("rpc('notify.push',"+JSON.stringify({workspace_id:workspaceId,title,body:title+" body",level:"info"})+")");
    }
    for(const kind of ["assistant_prompt","task_done","agent_error"]) {
      await page.eval("rpc('notify.push',"+JSON.stringify({workspace_id:b,title:kind,kind})+")");
    }
    await page.eval("loadUnread()");
    const group = id => "document.querySelector('#notificationList .notification-workspace[data-workspace-id="+JSON.stringify(id)+"]')";
    assert.deepEqual(await page.eval("[..."+group(b)+".querySelectorAll('[data-kind]')].map(n=>[n.dataset.kind,Number(n.textContent.match(/[0-9]+/)[0])])"),[["unread",4],["waiting",1],["done",1],["error",1],["other",1]]);
    await page.eval(group(a)+".querySelector('.notification-group-toggle').click()");
    await page.eval("renderNotifications()");
    assert.ok(await page.eval("!"+group(a)+".querySelector('ul').hidden && "+group(b)+".querySelector('ul').hidden"));
    await page.eval("if(state.rightCollapsed)toggleNotificationPanel();document.querySelector('#activityPicker button:last-child').click()");
    await shot("notification-groups");
    const notice = title => "[...document.querySelectorAll('#notificationList details')].find(n=>n.innerText.includes("+JSON.stringify(title)+") || n.textContent.includes("+JSON.stringify(title)+"))";
    await page.eval(notice("Notice A")+".querySelector('summary').click()");
    assert.equal(await page.eval(notice("Notice A")+".open"),true);
    assert.equal(await page.eval("state.selectedWorkspaceId"),b);
    assert.ok(await page.eval("document.getElementById('markLatestReadBtn').textContent.includes('Team B')"));
    await page.eval("document.getElementById('markLatestReadBtn').click()");
    await until(()=>page.eval("!state.notifications.some(n=>n.title==='Notice B') && state.notifications.some(n=>n.title==='Notice A')"),"selected workspace read scope");
    const old = await page.eval("rpc('notify.push',"+JSON.stringify({workspace_id:a,title:"Older approval",kind:"assistant_prompt"})+")");
    execFileSync("python",["-c","import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute(\"UPDATE notifications SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days') WHERE id=?\",(sys.argv[2],)); db.commit()",path.join(temp,"data","wincmux.db"),old.notification.id]);
    await page.eval("loadUnread()");
    await page.eval("document.querySelector('#noticeTimeline').click()");
    await until(()=>page.eval("[...document.querySelectorAll('#noticeTimelineList article')].some(n=>n.querySelector('strong').textContent==='Notice B' && /읽음|Read/.test(n.querySelector('small').textContent))"),"read notice retained in history");
    const historyTimes=await page.eval("[...document.querySelectorAll('#noticeTimelineList time')].map(t=>t.dateTime)");
    assert.deepEqual(historyTimes,[...historyTimes].sort().reverse(),"newest notifications first");
    assert.ok(await page.eval("[...document.querySelectorAll('#noticeTimelineList article')].some(n=>n.querySelector('strong').textContent==='Notice A' && /안 읽음|Unread/.test(n.querySelector('small').textContent))"));
    await shot("notification-timeline");
    await page.eval("document.querySelector('.notice-age-filters input').click();var agePicker=document.querySelector('.notice-age-filters select');agePicker.value='weeks';agePicker.dispatchEvent(new Event('change'))");
    await until(()=>page.eval("document.querySelectorAll('#noticeTimelineList article').length===1 && document.querySelector('#noticeTimelineList article strong').textContent==='Older approval'"),"week-old unread only");
    await page.eval("document.querySelector('#noticeTimelineList header button').click()");
    await until(()=>page.eval("!document.querySelector('#noticeTimelineList article') && state.notifications.some(n=>n.title==='Notice A') && !state.notifications.some(n=>n.title==='Older approval')"),"mark only the old period read");
    await page.eval("document.querySelector('.notice-age-filters input').click()");
    await until(()=>page.eval("document.querySelector('#noticeTimelineList article')?.textContent.includes('Older approval')"),"old notice remains in history");
    seedScrollNotices(a);
    await page.eval("loadUnread()");
    await page.eval("agePicker.value='';agePicker.dispatchEvent(new Event('change'))");
    await until(()=>page.eval("!!document.querySelector('#noticeTimelineList > button')"),"local history has next page");
    await nextHistoryPage(page);
    await page.eval("document.querySelector('#noticeGrouped').click()");
    await scrollList(page,"#notificationList");
    assert.ok(await page.eval(`(()=>{
      const list=${group(a)}.querySelector(".notification-group-items");
      return list.children.length>1 && [...list.children].every(row=>Math.abs(row.getBoundingClientRect().right-list.getBoundingClientRect().right)<1);
    })()`),"local notification rows fill the group");
    await page.eval("document.getElementById('teamMode').click()");
    await until(() => page.eval("!!document.querySelector('#teamView .team-tag')"), "selected workspace");
    assert.deepEqual(await page.eval("[...document.querySelectorAll('.toolbar button')].filter(b=>b.getClientRects().length).map(b=>b.id)"),["terminalMode","teamMode","toggleWorkspacePanelBtn","toggleNotificationPanelBtn"]);
    const badgeSizes=await page.eval(`(() => {
      const badge=document.getElementById("notificationToolbarCount"), btn=badge.closest("button"), group=btn.parentElement;
      const saved=[badge.textContent,badge.hidden];
      try {return ["","4","24","100"].map(count=>{
        badge.textContent=count; badge.hidden=!count;
        const outer=group.getBoundingClientRect(), inner=btn.getBoundingClientRect(), number=badge.getBoundingClientRect();
        return {count,width:outer.width,gap:outer.right-inner.right,fits:!count || number.right<=inner.right};
      });} finally {[badge.textContent,badge.hidden]=saved;}
    })()`);
    for(const size of badgeSizes) assert.ok(size.gap<=5 && size.fits && size.width<=68,JSON.stringify(size));
    console.log("Team notification widths",badgeSizes.map(s=>s.width));
    await page.eval("window.wincmuxI18n.setLanguage('en')");
    await until(()=>page.eval("document.getElementById('teamMode').textContent==='Team view' && document.querySelector('.team-columns')?.textContent.includes('Task or last reply')"),"English team view");
    await page.eval("window.wincmuxI18n.setLanguage('ko')");
    assert.match(await page.eval("document.querySelector('.team-tag').textContent"), /Team A/);
    assert.equal(await page.eval("document.querySelector('.team-row').firstElementChild.className"),"team-workspace-cell");
    assert.equal(await page.eval("document.querySelector('.team-columns').children[0].textContent"),"워크스페이스 이름");
    await page.eval("[...document.querySelectorAll('#teamRail button')].find(b=>b.firstChild.textContent==='Team A').click()");
    assert.equal(await page.eval("document.querySelector('.team-row > :first-child .team-tag').textContent"),"Team A");
    await page.eval("document.querySelector('#teamRail button').click()");
    const searchFor = value=>page.eval("{const input=document.querySelector('.team-member-search input');input.focus();input.value="+JSON.stringify(value)+";input.form.requestSubmit()}");
    await searchFor("no-such-workspace-914");
    assert.equal(await page.eval("document.querySelectorAll('.team-row').length"),0);
    assert.ok(await page.eval("document.activeElement.matches('.team-member-search input')"),"search keeps focus");
    await page.eval("document.querySelector('#teamView [data-team-key=reset]').click()");
    assert.ok(await page.eval("document.activeElement.matches('.team-member-search input') && !document.activeElement.value"),"reset returns to search");
    await searchFor("team a");
    assert.ok(await page.eval("document.querySelector('.team-row')?.textContent.includes('Team A')"));
    await searchFor("");
    await page.eval("document.querySelector('[data-team-key=cards]').click()");
    assert.ok(await page.eval("document.querySelectorAll('.team-workspace-card').length>=2"));
    const metrics = await page.eval("[...document.querySelectorAll('.team-workspace-card')].find(c=>c.querySelector('h2').textContent.includes('Team A')).querySelector('.team-metrics').innerText");
    assert.match(metrics,/팀원/);
    assert.match(metrics,/1/);
    assert.equal(await page.eval("document.querySelectorAll('.team-row').length"),0);
    assert.equal(await page.eval("document.querySelectorAll('.team-card-grid .team-group').length"),0);
    for (const width of [320,1100]) {
      const geometry=await page.eval(`(() => {
        const view=document.querySelector('#teamView');view.style.width='${width}px';view.style.flex='none';
        const cards=[...view.querySelectorAll('.team-workspace-card')];
        return {heights:[...new Set(cards.map(c=>c.offsetHeight))],fits:view.scrollWidth<=view.clientWidth};
      })()`);
      assert.equal(geometry.heights.length,1);
      assert.ok(geometry.fits);
    }
    await page.eval("document.querySelector('#teamView').removeAttribute('style')");
    await shot("workspace-summary");
    await page.eval("document.querySelector('.team-card-open[aria-label^=\"Team A\"]').click()");
    assert.ok(await page.eval("!!document.querySelector('.team-card-detail .team-row')"));
    await shot("workspace-detail");
    await page.eval("document.querySelector('[data-team-key=back-cards]').click()");
    assert.ok(await page.eval("document.activeElement.matches('.team-card-open[aria-label^=\"Team A\"]')"));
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
    await page.eval(member + ".querySelector('.team-alias-menu summary').click()");
    await page.eval(member + ".querySelector('.team-alias-menu button').click()");
    await page.eval("var aliasInput=document.querySelector('.team-identity input');aliasInput.value=" + JSON.stringify(renamed) + ";aliasInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
    assert.equal(await page.eval(member + ".querySelector('.team-member-name').textContent"), renamed);
    for (const width of [320,375,414,768]) {
      const bounds = await page.eval("(() => {const view=document.getElementById('teamView');view.style.width='"+width+"px';view.style.flex='none';return [view.clientWidth,view.scrollWidth,[...view.querySelectorAll('button')].every(b=>b.offsetWidth<=view.clientWidth)]})()");
      assert.ok(bounds[0] === width && bounds[1] <= bounds[0] && bounds[2], "Team list width " + width + " " + JSON.stringify(bounds));
      const workspace=await page.eval("(()=>{const row=document.querySelector('.team-row');const a=row.querySelector('.team-identity').getBoundingClientRect(),b=row.querySelector('.team-tag').getBoundingClientRect();return {before:b.right<=a.left,above:b.bottom<=a.top,width:b.width};})()");
      assert.ok(workspace.width>0 && (width<=650 ? workspace.above : workspace.before),"workspace position at "+width);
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
      await shot("workspace-tool-columns");
      const geometry = await page.eval(`(()=>{
        const bar=document.querySelector('.team-controls');
        const controls=[...bar.querySelectorAll('button,select,input')].filter(n=>n.getClientRects().length);
        const go=[...document.querySelectorAll('.team-row > button:last-child')];
        return {heights:controls.map(n=>n.getBoundingClientRect().height),actionFits:go.every(n=>n.scrollWidth<=n.clientWidth+1)};
      })()`);
      assert.ok(geometry.heights.length>=7 && geometry.heights.every(h=>h===32),JSON.stringify(geometry));
      assert.ok(geometry.actionFits,"terminal action label fully visible");
      const localSelects=await page.eval("[...document.querySelectorAll('select:not([multiple]):not([size])')].map(n=>[n.id||n.className,getComputedStyle(n).height,getComputedStyle(n).borderTopLeftRadius])");
      assert.ok(localSelects.every(([,h,r])=>h==="32px"&&r==="6px"),JSON.stringify(localSelects));
      const toolPoint=await page.eval("(()=>{const r=document.querySelector('select[data-team-key=Tool]').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()");
      for(const type of ["mousePressed","mouseReleased"]) await page.request("Input.dispatchMouseEvent",{type,...toolPoint,button:"left",clickCount:1});
      await until(()=>page.eval("document.querySelector('select[data-team-key=Tool]').matches(':open')"),"open tool selector");
      await shot("tool-picker-open");
      for(const type of ["keyDown","keyUp"]) await page.request("Input.dispatchKeyEvent",{type,key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      await until(()=>page.eval("!document.querySelector('select[data-team-key=Tool]').matches(':open')"),"dismiss tool selector");
      for (const [column,selector] of Object.entries({
        workspace:".team-tag", member:".team-member-name", tool:".team-tool",
        status:".team-status", reply:".team-detail,.team-no-result"
      })) {
        for (const direction of ["asc","desc"]) {
          await page.eval("document.querySelector('[data-team-key=sort-"+column+"]').click()");
          assert.equal(await page.eval("document.querySelector('[data-team-key=\"Sort order\"]').value"),column+"-"+direction);
          const texts=await page.eval("[...document.querySelectorAll('.team-row')].map(row=>row.querySelector("+JSON.stringify(selector)+").firstChild?.textContent || '')");
          const collator=new Intl.Collator("ko",{numeric:true,sensitivity:"base"});
          assert.deepEqual(texts,[...texts].sort((a,b)=>collator.compare(a,b)*(direction==="asc"?1:-1)),column+" "+direction+" "+JSON.stringify(texts));
          if (column==="workspace" && direction==="asc") await shot("workspace-sorted");
        }
      }
      await filter("Sort order","completed");
      for (const [tool,label] of [["codex","Codex"],["other","터미널"],["claude","Claude Code"]]) {
        await filter("Tool",tool);
        const visible=await page.eval("[...document.querySelectorAll('.team-row > .team-tool')].map(n=>n.textContent)");
        assert.ok(visible.length && visible.every(name=>name===label),tool+" filter");
      }
      await filter("Task status","unread");
      await filter("Sort order","completed");
      await page.eval("document.querySelector('[data-team-key=cards]').click()");
      assert.equal(await page.eval("document.querySelectorAll('.team-workspace-card').length"),1);
      assert.ok(await page.eval("document.querySelector('.team-workspace-card h2').textContent.includes('Hooks-claude')"));
      assert.match(await page.eval("document.querySelector('.team-workspace-card h2').textContent"),/1 \/ 2|1 \/ 1/);
      await page.eval("document.querySelector('[data-team-key=feed]').click()");
      assert.equal(await page.eval("document.querySelectorAll('.team-row').length"),1);
      assert.match(await page.eval("document.querySelector('.team-row').textContent"),/Claude Code.*Result 2/);
      await page.eval("document.querySelector('.team-detail').click();document.querySelector('.team-row > button:last-child').click()");
      await until(()=>page.eval("document.querySelector('#teamView').hidden && !document.querySelector('#teamMode').disabled && document.querySelector('.xterm:focus-within')"),"open filtered result");
      await page.eval("document.getElementById('teamMode').click()");
      await until(()=>page.eval("!document.querySelector('#teamView').hidden && !document.querySelector('.team-row')"),"read result leaves unread list").catch(async cause => {
        throw Error(cause.message+" / "+await page.eval("document.getElementById('teamView').innerText"));
      });
      await filter("Task status","all");
      assert.equal(await page.eval("document.querySelector('.team-detail').getAttribute('aria-expanded')"),"true");
      await filter("Tool","all");
      await filter("Sort order","pane");
      await shot("05-agent-results");
      console.log("Codex and Claude hook turns, result history, unread filtering and expanded reply restore verified.");
    }
    async function verifyRemote(environment) {
      assert.equal(await remote.eval(`(()=>{
        const toggle=document.getElementById("hiddenRemotePanes");
        toggle.click();
        const list=document.getElementById("hiddenRemotePanesList");
        const open=list.classList.contains("open") && list.clientWidth>0;
        document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
        return open && !list.classList.contains("open");
      })()`),true,environment+" hidden terminals");
      await remote.eval('window.wincmuxInput.change("modal",false)');
      try {
        await until(()=>remote.eval('!!document.querySelector(".pane .open-terminal-input")?.offsetWidth'),"remote input action");
        await remote.eval('document.querySelector(".pane .open-terminal-input").click()');
        await until(()=>remote.eval('!!document.querySelector(".remote-input-dialog[open] .remote-composer")'),"expanded remote composer");
        await remote.eval('document.querySelector(".remote-input-dialog[open] .icon-control").click()');
        await until(()=>remote.eval('!document.querySelector(".remote-input-dialog[open]")'),"modal dismissed");
      } finally {
        await remote.eval('window.wincmuxInput.change("dock")');
      }
      const selectStyles=await remote.eval("[...document.querySelectorAll('select:not([multiple]):not([size])')].map(n=>[n.id||n.className,getComputedStyle(n).height,getComputedStyle(n).borderTopLeftRadius])");
      assert.ok(selectStyles.length && selectStyles.every(([id,height,radius])=>height===(id==='previewLimit'?'28px':'32px')&&radius==='6px'),environment+" "+JSON.stringify(selectStyles));
      await remote.eval("document.querySelector('#teamMode').click()");
      await until(()=>remote.eval("!!document.querySelector('[data-team-key=cards]')"),"remote team controls");
      await remote.eval("document.querySelector('[data-team-key=cards]').click()");
      const remoteCard = "document.querySelector('.team-workspace-card')";
      await until(()=>remote.eval(remoteCard+"?.querySelector('[data-state=open] b')?.textContent==='1'"),environment+" live session count");
      assert.ok(await remote.eval("[...document.querySelectorAll('.team-workspace-card h2 small')].every(n=>n.textContent==="+JSON.stringify(environment)+")"));
      await remote.eval(remoteCard+".querySelector('.team-card-open').click()");
      await remote.eval("document.querySelector('.team-row > button:last-child').click()");
      await until(() => remote.eval("document.getElementById('teamView').hidden"), environment + " jump acknowledged");
      await until(() => remote.eval("!!document.activeElement.closest('.xterm')"), environment + " input focus").catch(async cause => {
        throw Error(cause.message + " / " + await remote.eval("[document.activeElement.outerHTML.slice(0,180),document.querySelector('#workspaceContext').textContent,document.querySelector('#sshStatus').textContent].join(' ')"));
      });
      const roster=await until(async()=>{
        const {workspaces}=await callTool("wincmux_list_terminals",{scope:"all"});
        return workspaces.find(space=>space.environment===environment && space.summary.open===1);
      },environment+" remote MCP inventory",20000);
      assert.equal(roster.read_only,true);
      seedScrollNotices(roster.workspace_id);
      await page.eval("rpc('notify.push',"+JSON.stringify({workspace_id:roster.workspace_id,title:"Remote input",kind:"assistant_prompt",body:"작업을 계속할까요? "+"긴메시지".repeat(80)})+")");
      await remote.eval("document.querySelector('#workspaceAlerts').click()");
      await remote.eval("document.querySelector('#activityPicker button:last-child').click()");
      const remoteGroup="document.querySelector('#workspaceAlertList [data-workspace-id="+JSON.stringify(roster.workspace_id)+"]')";
      await until(()=>remote.eval(remoteGroup+"?.querySelector('[data-kind=waiting]')?.textContent.endsWith('1')"),environment+" grouped waiting notice");
      await remote.eval(remoteGroup+".querySelector('.notification-group-toggle').click()");
      assert.ok(await remote.eval("!"+remoteGroup+".querySelector('.notification-group-items').hidden"));
      for(const width of [360,1000]) {
        await remote.request("Emulation.setDeviceMetricsOverride",{width,height:740,deviceScaleFactor:1,mobile:false});
        const fits=await remote.eval(`(()=>{
          const list=${remoteGroup}.querySelector(".notification-group-items");
          const rows=[...list.querySelectorAll("button")];
          const right=list.getBoundingClientRect().right;
          const dialog=document.querySelector("#workspaceAlertDialog").getBoundingClientRect();
          return rows.length>1 && rows.every(b=>Math.abs(b.getBoundingClientRect().right-right)<1 && b.scrollWidth<=b.clientWidth+1)
            && dialog.left>=0 && dialog.right<=innerWidth;
        })()`);
        assert.ok(fits,environment+" equal-width notifications at "+width);
      }
      const clip=await remote.eval('(()=>{const r=document.querySelector("#workspaceAlertDialog").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()');
      const alerts=await remote.request("Page.captureScreenshot",{format:"png",clip});
      fs.writeFileSync(path.join(temp,environment+"-alerts.png"),Buffer.from(alerts.data,"base64"));
      await remote.request("Emulation.clearDeviceMetricsOverride");
      await scrollList(remote,"#workspaceAlertList");
      await remote.eval("document.querySelector('#noticeTimeline').click()");
      await until(()=>remote.eval("[...document.querySelectorAll('#noticeTimelineList strong')].some(n=>n.textContent==='Remote input')"),environment+" chronological notices");
      await nextHistoryPage(remote);
      await remote.eval("document.querySelector('#noticeGrouped').click()");
      await remote.eval("document.querySelector('#closeWorkspaceAlerts').click()");
      assert.equal((await callTool("wincmux_list_terminals",{workspace_id:roster.workspace_id})).workspaces[0].panes.length,1);
      const targetContext = await remote.eval("document.getElementById('workspaceContext').textContent");
      await remote.eval("if(!document.getElementById('workspaceSidebar').hidden)document.getElementById('collapseWorkspaceSidebar').click()");
      assert.equal(await remote.eval("document.getElementById('workspaceContext').innerText.replace(/\\n/g,'')"),targetContext);
      assert.equal(await remote.eval("document.getElementById('workspaceContext').title"),targetContext);
      await remote.eval("document.getElementById('workspaceSidebarToggle').click()");
      await remote.eval("document.querySelector('.environment-tab:has([aria-pressed=true]) .environment-close').click()");
      assert.ok(await remote.eval("document.getElementById('closeEnvironmentDialog').open && document.getElementById('closeEnvironmentTarget').innerText.includes("+JSON.stringify(targetContext)+")"));
      await remote.eval("document.getElementById('cancelCloseEnvironment').click()");
      await remote.eval("[...document.querySelectorAll('.pane .xterm-helper-textarea')].find(n=>n.getClientRects().length).focus()");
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
      await until(() => remote.eval("!document.getElementById('teamView').hidden && document.querySelector('.team-current')?.textContent.includes(" + JSON.stringify(receipt) + ")"), environment + " result and same-window return");
      console.log(environment, "scoped team and terminal return verified.");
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
      await remote.eval(`document.querySelector("#windowsSshMode").click()`);
      assert.equal(await remote.eval(`!document.querySelector("#windowsSsh").hidden && document.querySelector("#manual").disabled`),true);
      await remote.eval(`document.querySelector("#newSshMode").click()`);
      assert.equal(await remote.eval(`document.activeElement.id==="host" && document.querySelector("#windowsSsh").disabled`),true);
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
        await remote.eval("window.staleHostRow=document.querySelector('.team-current').lastElementChild");
        execFileSync("docker",["stop","-t","1",fixture],{windowsHide:true,timeout:20000});
        await until(()=>remote.eval("!document.querySelector('.team-current')"),"disconnected SSH target removed");
        await remote.eval("window.staleHostRow.click()");
        await until(()=>remote.eval("!document.getElementById('teamView').hidden && !!document.querySelector('#teamView [role=status]')"),"stale host target stays in team view");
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
          await remote.eval("window.staleRemoteTeamAction=document.querySelector('.team-current').lastElementChild");
          execFileSync("docker",["stop","-t","1",target],{windowsHide:true,timeout:20000});
          await until(()=>remote.eval("!document.querySelector('.team-current')"),"stopped fixture disappears from team roster");
          await remote.eval("window.staleRemoteTeamAction.click()");
          await until(()=>remote.eval("!document.getElementById('teamView').hidden && !!document.querySelector('#teamView [role=status]')"),"stopped remote target reports failure");
          console.log("Stopped SSH Docker pane cannot redirect to its host or a sibling.");
        }
      }
    }
    if (!process.env.WINCMUX_ACTIVITY_CONTAINER && !process.env.WINCMUX_ACTIVITY_SSH_PORT) {
      for (const mode of ["ssh","docker"]) {
        await page.eval("window.__TAURI__.core.invoke('open_"+mode+"_workspace')");
        const client = await connect(port,child,target=>target.url.includes("ssh-workspace.html") && target.url.includes("docker")===(mode==="docker"));
        try {
          await until(()=>client.eval("Boolean(document.querySelector('#teamRail'))").catch(()=>false),mode+" team mount");
          await client.eval("document.querySelector('#teamMode').click()");
          await until(()=>client.eval("!!document.querySelector('#teamRail button')"),mode+" team open");
          await client.eval("document.querySelector('[data-team-key=cards]').click()");
          await page.eval(`new BroadcastChannel("wincmux-team-view-v1").postMessage({type:"spaces",owner:"other-window",spaces:[{id:"foreign",name:"Foreign workspace",groups:[]}]})`);
          await new Promise(resolve=>setTimeout(resolve,250));
          assert.equal(await client.eval("document.querySelectorAll('#teamRail button').length"),1,mode+" only the all-workspaces filter");
          assert.equal(await client.eval("document.querySelectorAll('.team-workspace-card').length"),0,mode+" no foreign workspaces");
        } finally {client.close();}
      }
    }
    const sessionSignature = async () => (await callTool("wincmux_list_terminals")).workspaces.flatMap(ws=>ws.sessions.map(s=>s.session_id)).sort();
    const sessionsBefore = await sessionSignature();
    await page.eval("document.querySelector('#teamRail button').click()");
    const changed = await page.eval(`(async () => {
      const view = document.getElementById('teamView');
      const probe = new BroadcastChannel("wincmux-team-view-v1");
      const owner = crypto.randomUUID();
      probe.postMessage({type:"spaces",owner,spaces:[{id:"foreign",name:"Foreign workspace",groups:[]}]});
      let broadcasts=0;
      probe.onmessage=event=>{ if(event.data.type==="spaces") broadcasts++; };
      probe.postMessage({type:"subscribe",owner});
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
      if(document.querySelector('#teamRail').textContent.includes("Foreign workspace")) throw Error("Foreign workspace visible");
      updates=0;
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
      await until(()=>page.eval("[...document.querySelectorAll('.team-member-name')].some(el=>el.textContent==='Team member A')"),"persistent pane alias");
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
