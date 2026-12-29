"use strict";
// WINCMUX_QA_QUICK=1 with run-team-remote.ps1 -CursorChat or account-profiles-ui.cjs --docker.
// Only the disposable test container receives these CLI fixtures.
const assert = require("node:assert/strict");
const {until} = require("./benchmark.cjs");
module.exports = async function verify({docker,click,wait,ev,local,recreate}) {
  const nested = !local && process.env.WINCMUX_QA_NESTED === "1";
  async function attachNested() {
    // Emulate the remote Docker CLI without access to the host daemon.
    docker(["sh","-c","cat >/usr/local/bin/docker && chmod 755 /usr/local/bin/docker"],[
      "#!/bin/sh","set -eu",
      'if [ "$1" = ps ]; then echo \'{"ID":"'+"a".repeat(64)+'","Names":"quick-test","Image":"test"}\'; exit; fi',
      '[ "$1" = exec ]','shift','case "$1" in -i|-it) shift;; esac',
      '[ "$1" = "'+"a".repeat(64)+'" ]','shift','exec "$@"'
    ].join("\n")+"\n");
    await click("dockerAttach");
    await wait('!!document.querySelector(".docker-choice")',"container choice");
    await click("dockerCancel");
    await ev('(()=>{const c=document.querySelector("#container");c.value="a".repeat(64);c.dispatchEvent(new Event("change"));document.querySelector("#directory").value="/tmp";document.querySelector("#targetForm").requestSubmit()})()');
    await wait('document.querySelector("#workspaceContext").textContent.includes("quick-test") && !document.querySelector("#newTerminal").disabled',"nested shell");
  }
  if(nested) await attachNested();
  await ev('window.wincmuxInput.change("modal",false)');
  const inputs = {
    "cursor-agent":"\x1b[2;1H→ @\x1b[5;1HAuto",
    claude:"\x1b[1;1H──────────\x1b[2;1H❯ @\x1b[3;1H──────────\x1b[2;3H",
    codex:"\x1b[1;1HOpenAI Codex\x1b[2;1H› @\x1b[5;1H? for shortcuts\x1b[2;3H"
  };
  const placeholders = {"cursor-agent":"Add a follow-up",claude:"",codex:"Ask Codex to do anything"};
  const mode = local ? "docker" : nested ? "ssh-docker-stub" : "ssh";
  for (const [agent,screen] of Object.entries(inputs)) {
    const path="/tmp/quick-"+agent;
    const script=[
      "#!/usr/bin/env python3","import tty,os,sys",
      "if not os.isatty(0) or sys.argv[1:2] in (['--help'],['login'],['status'],['--version']): sys.exit()",
      "tty.setraw(0)","import time; time.sleep(0.5)",
      "def draw(text): print("+JSON.stringify("\x1b[?2004h\x1b[2J"+screen)+".replace('@',text),end='',flush=True)",
      "draw("+JSON.stringify(placeholders[agent])+")",
      "with open('"+path+"','wb',buffering=0) as out:",
      "    data=b''",
      "    while True:",
      "        b=os.read(0,1)",
      "        if not b: break",
      "        out.write(b); data+=b",
      "        if data.endswith(b'\\033[201~'): draw('received')",
      "        if b==b'\\r': draw("+JSON.stringify(placeholders[agent])+")"
    ].join("\n")+"\n";
    docker(["sh","-c","cat >/usr/local/bin/"+agent+" && chmod 755 /usr/local/bin/"+agent],script);
    await click("new"+agent[0].toUpperCase()+agent.slice(1));
    await wait('document.getElementById("remoteHookDialog").open',"hook prompt "+agent);
    await click("remoteHookWithout");
    const current="window.wincmuxInput.current()";
    await wait(current+'?.info.provider==="'+agent+'" && '+current+'?.standalone?.ready()',mode+" ready "+agent).catch(async error=>{
      console.error(await ev('JSON.stringify([window.wincmuxInput.current()?.info,window.wincmuxInput.current()?.standalone?.ready(),document.querySelectorAll(".pane").length])'));
      throw error;
    });
    // Drop one successful response at the UI boundary, then use the real lookup.
    await ev('(()=>{const t='+current+';t.editor.value="preserved";const s=t.standalone;const send=s.request;s.request=async(...a)=>{const r=await send(...a);s.request=send;throw Error("lost receipt")};window.wincmuxQuickRequests.open(()=>window.wincmuxInput.current())})()');
    const submit='document.querySelector(".quick-requests-send").click()';
    await ev(submit);
    await wait('document.querySelector(".quick-requests-error").textContent.includes("lost receipt")',"lost receipt");
    await ev('document.querySelector(".quick-requests-dismiss").click()');
    await wait('!document.querySelector(".quick-requests[open]")',"closed");
    await wait('window.wincmuxQuickRequests.open(()=>window.wincmuxInput.current())',"reopen after close event");
    assert.ok(await ev('!!document.querySelector(".quick-requests[open] .quick-requests-send")?.dataset.lookup'),"lookup only");
    const body=await ev('document.querySelector(".quick-requests-preview").textContent');
    await ev(submit);
    await wait('!document.querySelector(".quick-requests[open]")',"receipt found");
    const bytes=()=>docker(["cat",path]);
    await until(()=>bytes().endsWith("\r"),mode+" enter "+agent,12000);
    assert.equal(bytes(),"\x1b[200~"+body+"\x1b[201~\r");
    assert.equal(await ev(current+".editor.value"),"preserved");
    console.log(mode,agent,"one paste, one Enter, receipt lookup, preserved draft");
    if(agent!=="codex") continue;
    const previous=JSON.parse(await ev(current+".key"))[2];
    const replacement=local ? await recreate(script) : null;
    if(!local) {
      await ev('window.confirm=()=>true;document.getElementById("disconnect").click()');
      await wait('!document.getElementById("setup").hidden && !document.getElementById("connect").disabled',"disconnected");
      await ev('document.querySelector("#connectionForm").requestSubmit()');
      await wait('!!document.querySelector(".pane .xterm-helper-textarea") && !document.getElementById("newTerminal").disabled',"SSH reconnected");
      if(nested) await attachNested();
      await click("newCodex");
    }
    await wait('document.getElementById("remoteHookDialog").open',"new hook prompt");
    await click("remoteHookWithout");
    await wait(current+'?.info.provider==="codex" && '+current+'?.standalone?.ready()',"replacement ready");
    const next=JSON.parse(await ev(current+".key"));
    assert.notEqual(next[2],previous);
    if(local) assert.equal(JSON.parse(next[0])[0],replacement);
    const rejected=await ev('window.__TAURI__.core.invoke("ssh_workspace",{action:"agent-submit",params:{id:'+JSON.stringify(previous)+',requestId:crypto.randomUUID(),epoch:0,receipt:true,text:"stale"}}).then(()=>false,err=>String(err))');
    assert.match(rejected,/종료|닫혔/);
    assert.equal(bytes(),"");
    console.log(mode,"previous terminal rejected, replacement received zero bytes");
  }
};
