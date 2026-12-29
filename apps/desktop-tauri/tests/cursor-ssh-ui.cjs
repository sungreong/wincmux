// Run through run-team-remote.ps1 -CursorChat. Only the isolated SSH fixture is writable.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { until, portNumber, connect } = require('./benchmark.cjs');

async function run() {
  const env = process.env;
  const container = env.WINCMUX_ACTIVITY_CONTAINER;
  assert.match(container, /^[0-9a-f]{64}$/);
  assert.match(execFileSync('docker',['inspect','--format','{{.Name}}',container],{encoding:'utf8'}), /^\/wincmux-team-[a-f0-9]{32}\s*$/);
  const docker = (args,input) => execFileSync('docker',['exec','-i',container,...args],{input,encoding:'utf8'});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'wincmux-ssh-cursor-'));
  const port = await portNumber();
  const exe = env.WINCMUX_ACTIVITY_TEST_EXE || path.resolve(__dirname,'../src-tauri/target/release/wincmux-tauri.exe');
  const child = spawn(exe,['--benchmark-hidden'],{windowsHide:true,stdio:'ignore',env:{
    ...env,WINCMUX_TEST_CORE_EXE:path.join(path.dirname(exe),'wincmux-core.exe'),
    WINCMUX_TAURI_PIPE:'\\\\.\\pipe\\wincmux-ssh-cursor-'+randomUUID(),
    WINCMUX_TAURI_DATA_DIR:path.join(dir,'data'),WEBVIEW2_USER_DATA_FOLDER:path.join(dir,'webview'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port+' --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling'
  }});
  let main, page;
  try {
    main=await connect(port,child);
    await until(()=>main.eval('typeof state!=="undefined" && state.bootstrapReady===true'),'main');
    await main.eval("window.__TAURI__.core.invoke('open_ssh_workspace')");
    page=await connect(port,child,t=>t.url.includes('ssh-workspace.html'));
    const ev = script=>page.eval(script);
    const wait = (expr,label)=>until(()=>ev(expr),label,20000);
    const click = id=>ev('document.getElementById('+JSON.stringify(id)+').click()');
    const rpc = (action,params)=>ev("window.__TAURI__.core.invoke('ssh_workspace',"+JSON.stringify({action,params})+")");
    await wait("!!document.querySelector('#aliasHint')?.textContent",'SSH form');
    const profile={host:'127.0.0.1',user:'root',port:env.WINCMUX_ACTIVITY_SSH_PORT,identity:env.WINCMUX_ACTIVITY_SSH_KEY};
    await ev("document.querySelector('#newSshMode').click();for(const [k,v] of Object.entries("+JSON.stringify(profile)+"))document.getElementById(k).value=v;document.querySelector('#connectionForm').requestSubmit()");
    await wait("document.querySelector('#authDialog').open || !document.querySelector('#workspace').hidden",'SSH connection');
    if(await ev("document.querySelector('#authDialog').open")) {
      const fingerprint=await ev("document.querySelector('#authFingerprint').textContent");
      assert.ok(env.WINCMUX_ACTIVITY_SSH_FINGERPRINTS.split(' ').includes(fingerprint));
      await click('authSubmit');
    }
    await wait("!!document.querySelector('.pane .xterm-helper-textarea')",'SSH terminal');
    if (env.WINCMUX_QA_FOLDERS === "1") {
      const idle = "!document.querySelector('#disconnect').disabled";
      await wait(idle, "connection ready");
      assert.equal(await ev("!!document.querySelector('#openTarget,#targetForm input:not([type=hidden])')"), false);
      await click("browse");
      await wait("document.querySelector('#directoryDialog').open && !document.querySelector('#browsePick').disabled", "browse current path");
      await click("browseCancel");
      assert.equal(await ev("document.querySelector('#openFolderCount').textContent"), "1");
      await click("browse");
      await wait("document.querySelector('#directoryDialog').open && !document.querySelector('#browsePick').disabled", "browse home");
      await ev("document.querySelector('#directoryList > button').click()");
      await wait("!!document.querySelector('.directory-open[title=\"/tmp\"]') && "+idle, "root folders");
      await ev("document.querySelector('.directory-open[title=\"/tmp\"]').click()");
      await wait("document.querySelector('#browsePath').title==='/tmp' && !document.querySelector('#browsePick').disabled", "choose tmp");
      await click("browsePick");
      await wait(idle+" && document.querySelector('#openFolderCount').textContent==='2'", "one-click open");
      const folders = require("./remote-folder-list-ui.cjs");
      await folders.mark(ev, "tmp", "star");
      await folders.mark(ev, "root", "pin");
      async function captureSidebar(file) {
        if (!env.WINCMUX_VIEWER_SCREENSHOT_DIR) return;
        await ev("if(document.querySelector('#workspaceSidebar').hidden) document.querySelector('#workspaceSidebarToggle').click()");
        const clip = await ev(`(() => {
          const {x,y,width} = document.querySelector("#workspaceSidebar").getBoundingClientRect();
          const bottom = document.querySelector("#paneGroupTabs").getBoundingClientRect().bottom;
          return {x,y,width,height:bottom-y+10,scale:1};
        })()`);
        const shot = await page.request("Page.captureScreenshot", {format:"png",clip});
        fs.mkdirSync(env.WINCMUX_VIEWER_SCREENSHOT_DIR, {recursive:true});
        fs.writeFileSync(path.join(env.WINCMUX_VIEWER_SCREENSHOT_DIR, file), Buffer.from(shot.data,"base64"));
      }
      await captureSidebar("ssh-folders.png");
      if (env.WINCMUX_QA_CONTRAST==="1") return await require("./workspace-contrast.cjs")(page,"ssh");
      await ev("window.confirm=()=>true;document.querySelector('#disconnect').click()");
      await wait(idle+" && !document.querySelector('#setup').hidden", "disconnected");
      await ev("document.querySelector('#profiles li button.icon-control').click()");
      await wait(idle+" && document.querySelector('#openFolderCount').textContent==='2' && document.querySelector('#directory').value==='/tmp'", "restore active folder");
      assert.equal(await ev("document.querySelectorAll('.pane .xterm-helper-textarea').length"), 1);
      await ev("document.querySelector('#environmentTabs button').click()");
      await wait(idle+" && document.querySelectorAll('.pane .xterm-helper-textarea').length===2", "lazy shell");
      await folders.check(ev, "root");
      await captureSidebar("ssh-pages.png");
      // Simulate the SSH host's Docker CLI without sharing the real daemon.
      const nestedId = "b".repeat(64);
      docker(["sh","-c","cat >/usr/local/bin/docker && chmod 755 /usr/local/bin/docker"],`#!/bin/sh
set -eu
if [ "$1" = ps ]; then echo '{"ID":"${nestedId}","Names":"nested-folders","Image":"test"}'; exit; fi
[ "$1" = exec ]; shift
case "$1" in -i|-it) shift;; esac
[ "$1" = "${nestedId}" ]; shift
exec "$@"
`);
      await click("dockerAttach");
      await wait(idle+" && !!document.querySelector('.docker-choice')", "nested Docker target");
      await click("dockerCancel");
      await ev(`document.querySelector("#container").value="${nestedId}";
        document.querySelector("#container").dispatchEvent(new Event("change"));
        document.querySelector("#directory").value="/tmp";document.querySelector("#targetForm").requestSubmit()`);
      await wait(idle+" && document.querySelector('#openFolderCount').textContent==='7'", "nested Docker folder");
      const nestedRow = 'document.querySelector("#environmentTabs [aria-pressed=true]").closest(".environment-tab")';
      assert.equal(await ev(nestedRow+'.querySelector(".folder-marks").dataset.favorite'),"false");
      await ev(nestedRow+'.querySelector("[data-action=more]").click()');
      await ev('document.querySelector(".terminal-context-menu:popover-open [data-action=pin]").click()');
      assert.equal(await ev(nestedRow+'.querySelector(".folder-marks").dataset.pinned'),"true");
      await click("folderFavorites");
      assert.equal(await ev("document.querySelector('#openFolderCount').textContent"),"1");
      assert.equal(await ev(nestedRow+".hidden"),true);
      await click("folderCurrent");
      assert.equal(await ev(nestedRow+".hidden"),false);
      console.log("SSH and nested Docker keep distinct marks for /tmp");
      console.log("SSH browse, cancel, open, reconnect, active folder and lazy shell passed");
      return;
    }
    if (process.argv.includes('--task-changes')) {
      const check = require('./remote-task-changes-ui.cjs');
      const first = await check('ssh',ev,docker,'/root');
      await main.eval("window.__TAURI__.core.invoke('open_docker_workspace')");
      const second = await connect(port,child,t=>t.url.includes('ssh-workspace.html')&&t.url.includes('docker'));
      try {
        docker(['mkdir','-p','/project']);
        const evaluate = s=>second.eval(s);
        await until(()=>evaluate("Array.from(document.querySelector('#container')?.options??[]).some(o=>o.value==='"+container+"')"),"Docker container");
        await evaluate("document.querySelector('#container').value='"+container+"';document.querySelector('#container').dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#directory').value='/project';document.querySelector('#targetForm').requestSubmit()");
        await until(()=>evaluate("!!document.querySelector('.pane .xterm-helper-textarea')"),'docker terminal');
        assert.notEqual(await check('docker',evaluate,docker,'/project'),first);
      } finally {second.close();}
      return;
    }
    if (env.WINCMUX_QA_QUICK === '1') {
      return await require('./remote-quick-ui.cjs')({docker,click,wait,ev});
    }
    if (process.argv.includes('--codegraph')) {
      await rpc("set-target",{path:"/tmp",container:null});
      const source=execFileSync("docker",["run","--pull=never","--network","none","--rm","-d","node:18-alpine","sleep","120"],{encoding:"utf8",windowsHide:true}).trim();
      try {
        const node=path.join(dir,"node");
        execFileSync("docker",["cp",source+":/usr/local/bin/node",node],{windowsHide:true});
        execFileSync("docker",["cp",node,container+":/usr/local/bin/node"],{windowsHide:true});
        docker(["chmod","+x","/usr/local/bin/node"]);
        await require("./codegraph-remote.cjs")(ev,container,"ssh");
      } finally {
        execFileSync("docker",["stop","-t","1",source],{windowsHide:true});
      }
      return;
    }
    if(process.argv.includes('--ssh-mcp')){
      await require('./ssh-mcp-ui.cjs')({docker,click,wait,ev,main,page});
      return;
    }
    if (process.argv.includes('--builtin-skills')) {
      await click("workspaceSkillsBtn");
      await wait('document.querySelectorAll("[data-register-builtin]").length===6 && !document.querySelector("#workspaceSkillsDialog[aria-busy=true]")',"SSH inventory");
      await ev('document.querySelector("[data-skill-view=builtins]").click()');
      await ev('document.querySelector("[data-register-builtin=wincmux-impact]").click()');
      await wait('document.querySelector("[data-register-builtin=wincmux-impact]").disabled',"SSH registration");
      assert.match(docker(["cat","/root/.agents/skills/wincmux-impact/SKILL.md"]),/name: wincmux-impact/);
      console.log("SSH project registration passed");
      return;
    }
    assert.equal(await ev("document.getElementById('newCursor-agent').ariaLabel"),'Cursor 터미널 추가');
    assert.equal(await ev("document.getElementById('newCursor-agent').title"),'Cursor 터미널 추가');
    if (process.argv.includes('--composer')) {
      await require('./remote-composer-ui.cjs')(main,page,'ssh',port,child);
      return;
    }
    if (process.argv.includes('--appearance')) {
      docker(['sh','-c','cat > /usr/local/bin/claude && chmod +x /usr/local/bin/claude'],
        '#!/bin/sh\n[ "$#" -eq 0 ] || exit 0\nread -r reply\nexit 7\n');
      await require('./remote-appearance.cjs')(main,page,'ssh');
      execFileSync('docker',['stop','--time','1',container],{windowsHide:true});
      await wait('document.querySelectorAll(".gs-pop:popover-open .gs-item[data-kind=disconnected]").length===2','SSH connection lost');
      console.log('SSH disconnection detected');
      return;
    }
    if (process.argv.includes('--account-defaults')) {
      docker(['sh','-c','cat > /usr/local/bin/claude && chmod +x /usr/local/bin/claude'],`#!/bin/sh
case "$1:$2" in
auth:login) cp /tmp/login-email "$CLAUDE_CONFIG_DIR/mail"; exit 0;;
auth:status)
  if [ -f "$CLAUDE_CONFIG_DIR/mail" ]; then
    echo "$CLAUDE_CONFIG_DIR" >> /tmp/status-checks
    printf '{"loggedIn":true,"email":"%s"}' "$(cat "$CLAUDE_CONFIG_DIR/mail")"
  else
    echo '{"loggedIn":false}'
  fi
  exit 0;;
esac
echo "$CLAUDE_CONFIG_DIR" > /tmp/active-profile
read -r answer
`);
      for (const name of ['work','personal']) {
        docker(['sh','-c','echo '+name+'@example.org > /tmp/login-email']);
        await click('accountManager');
        await wait('!!document.querySelector(".account-manager[open]")','account manager');
        await ev('document.querySelector(".account-manager[open] .claude .account-usage-heading button").click()');
        await wait('!document.querySelector(".account-manager[open]") && !document.querySelector("#newTerminal").disabled && !Object.keys(localStorage).some(k=>k.startsWith("wincmux.signin."))','SSH login '+name);
      }
      await click('accountManager');
      await wait('document.querySelectorAll(".account-manager[open] .claude [data-account-id]").length===2','registered SSH profiles');
      await ev('document.querySelector(".account-manager[open] [data-action=defaults]").click()');
      const selected=await ev(`(()=>{
        const field=document.querySelector(".account-defaults[open] [data-provider=claude][data-level=scope]");
        field.value=[...field.options].find(o=>o.text.includes("personal@example.org")).value;
        field.dispatchEvent(new Event("change"));
        return field.value;
      })()`);
      assert.match(selected,/^[a-f0-9-]{36}$/);
      const artifacts=path.resolve(__dirname,'../../../artifacts/account-profiles');
      fs.mkdirSync(artifacts,{recursive:true});
      fs.writeFileSync(path.join(artifacts,'ssh-defaults.png'),Buffer.from((await page.request('Page.captureScreenshot',{format:'png'})).data,'base64'));
      await ev('document.querySelector(".account-defaults[open] section button").click();document.querySelector(".account-manager[open]").close()');
      await click('newClaude');
      await wait('document.getElementById("remoteHookDialog").open','hook prompt');
      await click('remoteHookWithout');
      const expected='/root/.wincmux/accounts/claude/'+selected;
      await until(()=>docker(['sh','-c','cat /tmp/active-profile 2>/dev/null || true']).trim()===expected,'selected profile in SSH process');
      docker(['sh','-c',': > /tmp/status-checks']);
      await until(()=>docker(['cat','/tmp/status-checks']).includes(expected),'post-launch CLI sync');
      await require("./cursor-usage-fixture.cjs")(source => docker(["sh","-c",
        "cat > /usr/local/bin/cursor-agent && chmod +x /usr/local/bin/cursor-agent"],source),rpc);
      console.log('SSH login, server default, Claude config directory and CLI status refresh passed');
      return;
    }
    const provider='cursor-agent';
    const account=()=>rpc('account-status',{tool:provider,account_profiles:{}});
    assert.equal((await account()).state,'cli_missing');
    assert.equal((await rpc('hooks-ensure',{provider})).registered,true);
    assert.equal((await rpc('hooks-ensure',{provider})).changed,false);
    await click('newCursor-agent');
    await wait("document.getElementById('agentInstallDialog').open",'missing Cursor');
    assert.match(await ev("document.getElementById('agentInstallCommand').textContent"),/cursor.com\/install/);
    await ev("document.getElementById('agentInstallDialog').close()");
    const id=randomUUID();
    const mock = [
      '#!/usr/bin/python3','import sys, json, subprocess, pathlib, time, os',
      'if sys.argv[1:]==["status"]: print("Logged in as qa@example.invalid"); sys.exit()',
      'p=pathlib.Path.cwd()',
      'with open("/tmp/launches","a") as log: print(json.dumps(sys.argv[1:]),file=log)',
      'hooks=json.loads((p/".cursor/hooks.json").read_text())["hooks"]',
      'cid="'+id+'"',
      'def emit(event, **extra):',
      '    data=dict(conversation_id=cid,hook_event_name=event,**extra)',
      '    subprocess.run(hooks[event][-1]["command"],shell=True,input=json.dumps(data).encode(),check=True)',
      'emit("sessionStart")',
      'emit("beforeSubmitPrompt",prompt="SSH 한글 요청")',
      'folder=pathlib.Path.home()/".cursor/projects/check"',
      'file=folder/"agent-transcripts"/cid/(cid+".jsonl")',
      'file.parent.mkdir(parents=True,exist_ok=True)',
      '(folder/".workspace-trusted").write_text(json.dumps(dict(workspacePath=str(p))))',
      'with file.open("a") as out: print(json.dumps(dict(role="user",message=dict(content=[dict(text="<user_query>SSH 한글 요청</user_query>")]))),file=out)',
      'emit("afterAgentResponse",text="SSH response")',
      'emit("stop",status="completed")',
      'import tty',
      'tty.setraw(0)',
      'def draw(value): print("\\033[?2004h\\033[2J\\033[3;1H→ "+value.replace("\\n","\\r\\n")+"\\r\\n\\r\\n\\r\\nAuto",end="",flush=True)',
      'draw("Add a follow-up")',
      'while True:',
      '    raw=b""',
      '    while not raw.endswith(b"\\033[201~"): raw+=os.read(0,1)',
      '    text=raw[6:-6].decode()',
      '    draw(text if len(text)<80 else "[Pasted Content %d chars]" % len(text))',
      '    assert os.read(0,1)==b"\\r"',
      '    emit("beforeSubmitPrompt",prompt=text)',
      '    with open("/tmp/received","a") as out: print(json.dumps(text),file=out)',
      '    emit("afterAgentResponse",text="SSH reply")',
      '    emit("stop",status="completed")',
      '    draw("Add a follow-up")'
    ].join('\n')+'\n';
    docker(['sh','-c','mkdir -p /root/.local/bin && cat > /root/.local/bin/cursor-agent && chmod +x /root/.local/bin/cursor-agent'],mock);
    assert.equal((await account()).authenticated,true);
    await click('newCursor-agent');
    const done = "[...document.querySelectorAll('.remote-agent-state')].filter(e=>e.title.includes('훅 수신') && e.textContent==='작업 완료').length";
    await wait(done+'===1','Cursor hook completion');
    const messages=['SSH 한글 전송 확인','SSH 두 번째 요청',await ev('window.wincmuxBuiltinSkills[0][window.wincmuxI18n.language==="ko"?"prompt":"promptEn"]')];
    for(const [idx,text] of messages.entries()){
      if(idx===2){
        await ev('document.querySelector(".pane[data-agent=cursor-agent] .quick-requests-open").click()');
        await wait('!!document.querySelector(".quick-requests[open]")','Cursor quick request');
        await ev('document.querySelector(".quick-requests-send").click()');
      } else {
        await ev("(()=>{const p=document.querySelector('.pane[data-agent=\"cursor-agent\"]');const t=p.querySelector('textarea[aria-label=\"에이전트 메시지\"]');t.value="+JSON.stringify(text)+";t.dispatchEvent(new Event('input'));p.querySelector('.composer-submit').click()})()");
      }
      await until(()=>Number(docker(['sh','-c','if test -f /tmp/received; then wc -l < /tmp/received; else echo 0; fi']))===idx+1,'SSH chat submission',15000);
      await wait(done+'===1','follow-up completed');
    }
    assert.deepEqual(docker(['cat','/tmp/received']).trim().split('\n').map(s=>JSON.parse(s)),messages);
    await click('remoteConversationBtn');
    const row = 'document.querySelector(\'#remoteConversationDialog [data-id="'+id+'"]\')';
    await wait('!!'+row,'SSH history');
    await ev("const f=document.querySelector('[data-conversation=provider]');f.value='cursor-agent';f.dispatchEvent(new Event('change'))");
    assert.match(await ev(row+'.innerText'),/SSH 한글 요청/);
    assert.equal(await ev(row+".querySelector('.conversation-resume').title"),'cursor-agent --resume '+id);
    assert.doesNotMatch(await ev('document.body.innerText'),/Cursor\s+CLI/i);
    const shot=await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    const artifacts=path.resolve(__dirname,'../../../artifacts/conversations');
    fs.mkdirSync(artifacts,{recursive:true});
    fs.writeFileSync(path.join(artifacts,'cursor-ssh.png'),Buffer.from(shot.data,'base64'));
    await ev(row+".querySelector('.conversation-resume').click()");
    await wait(done+'===2','Cursor saved chat resume');
    await click('remoteConversationBtn');
    await wait('!!'+row,'reopened history');
    await ev("document.querySelector('#remoteConversationDialog [data-picker=\"cursor-agent\"]').click()");
    await wait(done+'===3','Cursor picker');
    assert.deepEqual(docker(['cat','/tmp/launches']).trim().split('\n').map(s=>JSON.parse(s)),[[],['--resume',id],['--resume']]);
    console.log('SSH Cursor fixture passed: connection, missing install, account, hooks, new chat, Korean history, filter, resume ID, picker.');
  } catch(error) {
    if(page) console.error(await page.eval("document.body.innerText.slice(-950)").catch(()=>null));
    throw error;
  } finally {
    page?.close();
    if(main){await main.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});main.close();}
    child.kill();
  }
}
run().then(()=>process.exit(0),err=>{console.error(err);process.exit(1);});
