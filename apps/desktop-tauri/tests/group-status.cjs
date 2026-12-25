const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {until}=require("./benchmark.cjs");

module.exports=async(page,target,folder)=>{
  const local=target==="local";
  const badge=local?"#groupBar [data-activity-group] .gs-badge":"#paneGroupTabs [aria-pressed=true] .gs-badge";
  const ev=code=>page.eval(code);
  const run=code=>ev("(()=>{const q=s=>document.querySelector(s),b=q("+JSON.stringify(badge)+");"+code+"})()");
  if(local){
    const id=(await ev("rpc('workspace.create',"+JSON.stringify({name:"Status",path:folder,backend:"custom"})+")")).workspace.id;
    await ev("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(id)+"))");
    await ev('startSessionForPane(state.selectedPaneId,{cmd:"cmd.exe",args:["/d"]})');
  }
  await until(()=>run('return b?.textContent.includes("1/1")'),target+" first shell");
  const check=await run(`const c=wincmuxGroupStatus.classify;
    return [c({running:true,launch:"codex",activity:{state:"working"}}).tool,
      c({running:true,shellReady:true,activity:{state:"working",work_provider:"codex"}}).kind,
      c({ended:true,disconnected:true}).kind,c({ended:true,disconnected:true,stopped:true}).kind,
      c({running:true,activity:{state:"done"}}).active]`);
  assert.deepEqual(check,["Codex","shell","disconnected","stopped",true]);
  if (local) await ev("prepareTerminalInGroup(defaultPaneGroup().id).then(id=>startSessionForPane(id,{cmd:'cmd.exe',args:['/d']}))");
  else await run('q("#newTerminal").click()');
  await until(()=>run('return b?.textContent.includes("2/2")'),target+" two shells");
  const height=await run('return b.closest("button").offsetHeight');
  for(const mode of ["dots","tools","off","count","summary"]){
    const result=await run(`const s=q(".gs-mode");s.value="${mode}";s.dispatchEvent(new Event("change"));return [b.dataset.mode,b.closest("button").offsetHeight,b.querySelectorAll(".gs-dot").length]`);
    assert.equal(result[0],mode);
    assert.ok(result[1]<=height+1,mode+" changed height "+result[1]+" vs "+height);
    if(mode==="dots") assert.equal(result[2],2);
  }
  await run('b.click()');
  await until(()=>run('return !!q(".gs-pop:popover-open .gs-item[aria-current]")'),target+" current pane");
  const first=await run('const item=q(".gs-item:not([aria-current])");item.click();return item.dataset.gsId');
  await until(()=>run('return !q(".gs-pop:popover-open")'),target+" jump");
  await run('b.closest("button").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",altKey:true,bubbles:true}))');
  assert.equal(await run('return q(".gs-item[aria-current]")?.dataset.gsId'),first);
  await run('q(".gs-close").click()');
  if(local) await ev('rpc("session.write",{session_id:state.paneSessions[state.selectedPaneId],data:"exit 7\\r"})');
  else {
    await run('q(".current-pane .xterm-helper-textarea").focus()');
    await page.request("Input.insertText",{text:"exit 7"});
    for(const type of ["keyDown","keyUp"]) await page.request("Input.dispatchKeyEvent",{type,key:"Enter",code:"Enter",windowsVirtualKeyCode:13,text:type==="keyDown"?"\r":""});
  }
  await until(()=>run('return b?.textContent.includes("1/2")'),target+" shell exited",15000);
  await run('b.click()');
  await until(()=>run('return !!q(".gs-pop:popover-open .gs-item[data-kind=ended]")'),target+" exit reason");
  assert.match(await run('return q(".gs-item[data-kind=ended]").textContent'),/\(7\)/);
  console.log(target,await run('return q(".gs-pop").innerText'));
  const dir=path.resolve(__dirname,"../../../artifacts/group-status");
  fs.mkdirSync(dir,{recursive:true});
  const clip=await run('const r=q(".gs-pop").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}');
  fs.writeFileSync(path.join(dir,target+".png"),Buffer.from((await page.request("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
  await run('q(".gs-close").click()');
  if(!local){
    await run('q("#newClaude").click()');
    await until(()=>run('return q("#remoteHookDialog").open || b.title.includes("Claude Code 1")'),"agent hook");
    await run('if(q("#remoteHookDialog").open)q("#remoteHookWithout").click()');
    await until(()=>run('return b.title.includes("Claude Code 1") && b.textContent.includes("2/3")'),"agent active");
    for(const mode of ["tools","dots","summary"]){
      await run(`const s=q(".gs-mode");s.value="${mode}";s.dispatchEvent(new Event("change"))`);
      if(mode==="tools") assert.equal(await run('return b.querySelectorAll(".gs-counts").length'),2);
      const bounds=await run('const r=b.closest(".pane-group-tab").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}');
      fs.writeFileSync(path.join(dir,target+"-"+mode+".png"),Buffer.from((await page.request("Page.captureScreenshot",{format:"png",clip:bounds})).data,"base64"));
    }
    await run('b.click()');
    assert.match(await run('return q(".gs-tools").textContent'),/Claude Code 1/);
    const area=await run('const r=q(".gs-pop").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}');
    fs.writeFileSync(path.join(dir,target+"-agent.png"),Buffer.from((await page.request("Page.captureScreenshot",{format:"png",clip:area})).data,"base64"));
    await run('q(".gs-close").click();q(".current-pane .xterm-helper-textarea").focus()');
    for(const type of ["keyDown","keyUp"]) await page.request("Input.dispatchKeyEvent",{type,key:"Enter",code:"Enter",windowsVirtualKeyCode:13,text:type==="keyDown"?"\r":""});
    await until(()=>run('return !b.title.includes("Claude Code 1 ·") && b.textContent.includes("2/3") && b.title.includes("에이전트 종료")'),"agent returns to shell");
    await run('b.click()');
    assert.equal(await run('return q(".gs-tools").textContent'),"셸 2");
    assert.equal(await run('return q(".gs-item[aria-current]").dataset.kind'),"shell");
    console.log(target+" agent handoff passed");
    await run('q(".gs-item[data-kind=running]").click()');
    const enter=async()=>{
      for(const type of ["keyDown","keyUp"]) await page.request("Input.dispatchKeyEvent",{type,key:"Enter",code:"Enter",windowsVirtualKeyCode:13,text:type==="keyDown"?"\r":""});
    };
    await run('q(".current-pane .xterm-helper-textarea").focus()');
    await page.request("Input.insertText",{text:"claude"});
    await enter();
    await until(()=>run('return b.title.includes("Claude Code 1")'),"foreground agent in shell",10000);
    await enter();
    await until(()=>run('return !b.title.includes("Claude Code 1")'),"foreground returns to shell",10000);
    await run('b.click()');
    console.log(target+" foreground probe passed");
    await run('q(".gs-close").click();q(".current-pane").dispatchEvent(new KeyboardEvent("keydown",{code:"KeyH",ctrlKey:true,altKey:true,bubbles:true,cancelable:true}))');
    await until(()=>run('return b.dataset.ratio==="2/3" && b.title.includes("숨김")'),"hidden count");
    await run('b.click();[...document.querySelectorAll(".gs-item")].find(item=>item.innerText.includes("숨김")).click()');
    await until(()=>run('return b.dataset.ratio==="2/3" && !b.title.includes("숨김")'),"restore hidden");
    await run('b.click()');
  }
};
