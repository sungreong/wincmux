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
    assert.equal(await ev("document.getElementById('newCursor-agent').ariaLabel"),'Cursor 터미널 추가');
    assert.equal(await ev("document.getElementById('newCursor-agent').title"),'Cursor 터미널 추가');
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
      'def draw(value): print("\\033[?2004h\\033[2J\\033[3;1H→ "+value+"\\033[7;1HAuto",end="",flush=True)',
      'draw("Add a follow-up")',
      'while True:',
      '    raw=b""',
      '    while not raw.endswith(b"\\033[201~"): raw+=os.read(0,1)',
      '    text=raw[6:-6].decode()',
      '    draw(text)',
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
    const messages=['SSH 한글 전송 확인','SSH 두 번째 요청'];
    for(const [idx,text] of messages.entries()){
      await ev("(()=>{const p=document.querySelector('.pane[data-agent=\"cursor-agent\"]');const t=p.querySelector('textarea[aria-label=\"에이전트 메시지\"]');t.value="+JSON.stringify(text)+";t.dispatchEvent(new Event('input'));p.querySelector('.composer-submit').click()})()");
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
