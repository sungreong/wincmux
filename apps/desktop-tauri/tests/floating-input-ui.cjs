const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const os=require("node:os");
const {randomUUID}=require("node:crypto");
const {spawn}=require("node:child_process");
const {until,connect,portNumber}=require("./benchmark.cjs");

async function run(){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"wincmux-input-"));
  const root=path.resolve(__dirname,"../../../artifacts/terminal-input");
  fs.mkdirSync(root,{recursive:true});
  const port=await portNumber();
  const exe=process.argv[2]||path.resolve(__dirname,"../src-tauri/target/debug/wincmux-tauri.exe");
  const app=spawn(exe,["--benchmark-hidden"],{windowsHide:true,stdio:"ignore",env:{...process.env,
    WINCMUX_TAURI_PIPE:"\\\\.\\pipe\\wincmux-input-"+randomUUID(),
    WINCMUX_TEST_CORE_EXE:path.join(path.dirname(exe),"wincmux-core.exe"),
    WINCMUX_TAURI_DATA_DIR:path.join(temp,"data"),
    WEBVIEW2_USER_DATA_FOLDER:path.join(temp,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port+" --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling"}});
  let page,f;
  try{
    page=await connect(port,app);
    const ev=s=>page.eval(s);
    await until(()=>ev("typeof state!=='undefined' && state.bootstrapReady"),"main");
    const ws=await ev("rpc('workspace.create',"+JSON.stringify({name:"테스트 프로젝트",path:temp,backend:"custom"})+")");
    await ev("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(ws.workspace.id)+"))");
    await until(()=>ev("state.paneViews.size>0"),"view");
    let pane=await ev("[...state.paneViews.keys()][0]");
    const start=id=>ev("startSessionForPane("+JSON.stringify(id)+","+JSON.stringify({
      force:true,hookPromptChecked:true,cmd:process.execPath,cwd:temp,focusTerm:false,
      args:["-e","process.stdin.setRawMode(true);process.stdin.on('data',d=>process.stdout.write(d)); console.log('Ready')"]
    })+")");
    const pick=id=>ev("selectPane("+JSON.stringify(id)+",{focusTerm:false,persist:false})");
    const sid=await start(pane);
    const imagesOnly=process.argv.includes("--images");
    const split=imagesOnly ? {first:pane} : await ev("splitPaneInternal("+JSON.stringify(pane)+",'horizontal',{autoStartIfMissing:false})");
    pane=split.first;
    const other=imagesOnly ? null : await start(split.second);
    await pick(pane);
    await until(()=>ev('!document.querySelector("#terminalPromptText").disabled'),"composer ready");
    if(imagesOnly){
      await ev('window.wincmuxInput.change("modal")');
      await until(()=>ev('document.querySelector("#terminalPrompt").open'),"agent modal");
      const shot=async name=>{
        const rect=await ev('(()=>{const {x,y,width,height}=document.querySelector("#terminalPrompt").getBoundingClientRect();return {x,y,width,height,scale:1}})()');
        fs.writeFileSync(path.join(root,name+".png"),Buffer.from((await page.request("Page.captureScreenshot",{format:"png",clip:rect})).data,"base64"));
      };
      await shot("modal-empty");
      assert.ok(await ev('document.querySelector("#terminalPromptText").getBoundingClientRect().top-document.querySelector("#terminalPrompt").getBoundingClientRect().top<65'));
      const paste=selector=>`(()=>{
        const dt=new DataTransfer();
        const canvas=document.createElement("canvas");
        const g=canvas.getContext("2d");
        g.fillStyle="#218c77";g.fillRect(0,0,300,150);
        const bytes=Uint8Array.from(atob(canvas.toDataURL().split(",")[1]),c=>c.charCodeAt(0));
        for(const name of ["a.png","b.png"])dt.items.add(new File([bytes],name,{type:"image/png"}));
        document.querySelector("${selector}").dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt,bubbles:true,cancelable:true}));
      })()`;
      await ev(paste("#terminalPromptText"));
      await until(()=>ev('document.querySelectorAll("#terminalImages .attachment-preview").length===2'),"modal paste");
      await shot("modal-images");
      await ev('document.querySelector("#terminalImages .attachment-preview").click()');
      await until(()=>ev('document.querySelector("#attachmentPreview").open'),"modal preview");
      await ev('document.querySelector("#attachmentClose").click()');
      await ev('document.querySelector("#terminalPromptForm .detach-input").click()');
      f=await connect(port,app,p=>p.url.includes("floating-input.html"));
      await until(()=>f.eval('document.querySelectorAll("#images img").length===2'),"floating transfer");
      await f.eval(paste("#draft"));
      await until(()=>f.eval('document.querySelectorAll("#images img").length===4'),"floating paste",4500);
      assert.equal(await f.eval('document.getElementById("file").multiple'),true);
      await until(()=>f.eval('!document.querySelector("#draft").readOnly'),"upload done");
      await f.eval('document.querySelector("#images img").click()');
      await until(()=>f.eval('document.getElementById("preview").open && document.getElementById("previewImage").naturalWidth===300'),"floating preview");
      await f.eval('document.getElementById("preview").close();document.querySelector("#images span button:last-child").click()');
      await until(()=>f.eval('document.querySelectorAll("#images img").length===3 && !document.querySelector("#draft").readOnly'),"remove");
      await f.eval('const select=document.getElementById("placementChoice");select.value="modal";select.dispatchEvent(new Event("change"))');
      await until(()=>ev('document.querySelector("#terminalPrompt").open && document.querySelectorAll("#terminalImages .attachment-preview").length===3'),"return to modal");
      await ev('document.querySelector("#terminalPromptText").value="images-check";document.querySelector("#terminalPromptSend").click()');
      await until(()=>ev("rpc('session.tail',{session_id:"+JSON.stringify(sid)+"}).then(r=>r.output.includes('images-check') && r.output.split('.png').length===4)"),"three image paths reached terminal");
      console.log("Modal upload, preview, floating multi-paste, preview, removal, modal return and delivery passed");
      return;
    }
    await ev('document.querySelector("#terminalPromptText").value="첫 번째 초안";document.querySelector("#terminalPromptText").dispatchEvent(new Event("input"));document.querySelector("#terminalPromptForm .detach-input").click()');
    f=await connect(port,app,p=>p.url.includes("floating-input.html"));
    const fl=s=>f.eval(s);
    const waitText=value=>until(()=>fl('document.querySelector("#draft")?.readOnly===false && document.querySelector("#draft").value==='+JSON.stringify(value)),"draft "+value,6000);
    const write=value=>fl('document.querySelector("#draft").value='+JSON.stringify(value)+';document.querySelector("#draft").dispatchEvent(new Event("input"))');
    await waitText("첫 번째 초안");
    assert.equal(await fl('document.querySelector("#workspace").textContent'),"테스트 프로젝트");
    await fl('document.querySelector("#pin").click()');
    await until(()=>fl('document.querySelector("#pin").ariaPressed==="true"'),"pin");
    await pick(split.second);
    await write("고정한 초안");
    await until(()=>ev("state.paneViews.get("+JSON.stringify(pane)+").promptDraft==='고정한 초안'"),"pinned edit",2200);
    await fl('document.querySelector("#pin").click()');
    await waitText("");
    await write("두 번째 초안");
    await until(()=>ev('document.querySelector("#terminalPromptText").value==="두 번째 초안"'),"draft sync");
    await pick(pane);
    await waitText("고정한 초안");
    await fl('document.querySelector("#draft").dispatchEvent(new CompositionEvent("compositionstart"))');
    await write("한글 마지막 글자");
    await pick(split.second);
    await until(()=>fl('document.querySelector("#send").disabled && document.querySelector("#state").textContent.includes("조합")'),"defer IME switch");
    await fl('document.querySelector("#draft").dispatchEvent(new CompositionEvent("compositionend"))');
    await waitText("두 번째 초안");
    await pick(pane);
    await waitText("한글 마지막 글자");
    await fl('document.querySelector("#compact").click()');
    await until(()=>fl('document.body.classList.contains("compact")'),"compact");
    await fl('document.querySelector("#compact").click()');
    await until(()=>fl('!document.body.classList.contains("compact")'),"expand");
    await write("floating-qa-123");
    await fl('document.querySelector("#send").click()');
    const tail=id=>ev("rpc('session.tail',{session_id:"+JSON.stringify(id)+"}).then(r=>r.output)");
    await until(async()=>(await tail(sid)).includes("floating-qa-123"),"received in first terminal");
    assert.ok(!(await tail(other)).includes("floating-qa-123"));
    await waitText("");
    await pick(split.second);
    await waitText("두 번째 초안");
    const burst=value=>fl(`(()=>{
      const d=document.querySelector("#draft"),send=document.querySelector("#send");
      for(const x of ["discard-1","discard-2",${JSON.stringify(value)}]){
        d.value=x;d.dispatchEvent(new Event("input"));
      }
      if(send.disabled)throw Error("unexpected disabled send");
      for(let i=0;i<8;i++)send.click();
    })()`);
    for(let i=0;i<4;i++){
      await burst("burst-B-"+i);
      await until(()=>ev("document.querySelector('#terminalPromptText').readOnly"),"B accepted",2000);
      await pick(pane);
      await waitText("");
      await burst("burst-A-"+i);
      await until(()=>ev("document.querySelector('#terminalPromptText').readOnly"),"A accepted",2000);
      await pick(split.second);
      await waitText("");
    }
    for(const [id,prefix] of [[sid,"A"],[other,"B"]]){
      const output=await tail(id);
      assert.deepEqual(output.match(/burst-[AB]-[0-9]+/g),[0,1,2,3].map(i=>"burst-"+prefix+"-"+i));
      assert.ok(!output.includes("discard-"));
    }
    await write("두 번째 초안");
    await until(()=>ev('document.querySelector("#terminalPromptText").value==="두 번째 초안"'),"restore draft");
    fs.writeFileSync(path.join(root,"floating-local.png"),Buffer.from((await f.request("Page.captureScreenshot",{format:"png"})).data,"base64"));
    await fl('document.querySelector("#dock").click()');
    await until(()=>ev('document.querySelector("#terminalPromptText").offsetHeight>0 && document.querySelector("#terminalPromptText").value==="두 번째 초안"'),"redock");
    await ev('window.wincmuxInput.change("modal")');
    await until(()=>ev('document.querySelector("#terminalPrompt").open'),"modal");
    await ev('document.querySelector("#terminalPromptForm .detach-input").click()');
    await waitText("두 번째 초안");
    const pages=await fetch("http://127.0.0.1:"+port+"/json/list").then(r=>r.json());
    assert.equal(pages.filter(p=>p.url.includes("floating-input.html")).length,1);
    await fl('document.querySelector("#menu select").value="modal"; document.querySelector("#menu select").dispatchEvent(new Event("change"))');
    await until(()=>ev('document.querySelector("#terminalPrompt").open && document.querySelector("#terminalPromptText").value==="두 번째 초안"'),"float to modal");
    await ev('document.getElementById("terminalPromptClose").click()');
    await ev('window.wincmuxInput.change("dock")');
    const agents=await Promise.all(["codex","claude"].map(async(name,i)=>{
      const cmd=path.join(temp,name+".exe");
      fs.copyFileSync(process.execPath,cmd);
      const args=[path.join(__dirname,"terminal-followup-fixture.cjs"),"--slow-paste",
        ...(i?["--startup-claude","--defer-startup"]:["--osc-codex"])];
      const session_id=await ev("startSessionForPane("+JSON.stringify(i?split.second:pane)+","+JSON.stringify({
        force:true,hookPromptChecked:true,cmd,cwd:temp,args,focusTerm:false
      })+")");
      const call=(method,params={})=>ev("rpc("+JSON.stringify(method)+","+JSON.stringify({session_id,...params})+")");
      await until(async()=>(await tail(session_id)).includes(i?"Claude fixture loading":"Ask Codex"),name+" loaded");
      return {call,session_id,name};
    }));
    const jobs=agents.flatMap(({call,name})=>[1,2,3].map(n=>{
      const prompt=(name==="codex"?"Codex UI second":"Claude")+" overlap "+n;
      return {call,name,prompt};
    }));
    await Promise.all(jobs.map(async job=>{
      const result=await job.call("followup.schedule",{prompt:job.prompt,delivery_mode:"when_ready"});
      job.id=result.id;
    }));
    await agents[1].call("session.write",{data:"#startup#"});
    const received=async a=>[...(await tail(a.session_id)).matchAll(/RECEIVED:([A-Za-z0-9+/=]+)/g)].map(m=>Buffer.from(m[1],"base64").toString());
    await Promise.all(agents.map(async a=>{

      const rows=(await a.call("followup.list")).items.filter(row=>jobs.some(j=>j.id===row.id));
      assert.equal(rows.length,3);
      const expected=rows.reverse().map(row=>row.prompt);
      assert.deepEqual([...expected].sort(),jobs.filter(j=>j.name===a.name).map(j=>j.prompt).sort());
      for(let n=1;n<=3;n++){
        await until(async()=> (await received(a)).length>=n,a.name+" receipt "+n,20000).catch(async e=>{
          throw Error(e.message+" "+JSON.stringify((await a.call("followup.list")).items.map(r=>[r.status,r.prompt,r.last_error]))+" "+JSON.stringify(await received(a)));
        });
        assert.deepEqual(await received(a),expected.slice(0,n));
        await until(async()=> (await a.call("followup.list")).items.filter(r=>r.status==="sent").length===n,a.name+" confirmed "+n);
        if(n<3)await a.call("session.write",{data:"#finish#"});
      }
      a.expected=expected;
    }));
    for(const a of agents)assert.deepEqual(await received(a),a.expected);
    console.log("8 alternating submissions with repeated clicks, 6 concurrent Codex / Claude queue entries verified in FIFO order.");
    console.log("Floating input, IME, compact, per-pane drafts, pin, delivery, re-dock and modal passed");
  }catch(e){
    console.error(e.message);
    for(const p of [page,f])if(p) console.log(await p.eval('({text:document.body.innerText.slice(-90),images:document.querySelectorAll("#images img,#terminalImages img").length,pin:window.wincmuxInput?.pinned,buttons:document.querySelector("#terminalPromptText")?.disabled,ids:typeof state!=="undefined"?[...state.paneViews?.keys()||[]]:null,mode:document.documentElement.dataset.inputMode,draft:document.getElementById("draft")?.value,selected:typeof state!=="undefined"?state.selectedPaneId:""})').catch(String));
    throw e;
  }finally{
    f?.close();
    await page?.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});
    page?.close();
    if(app.exitCode===null)app.kill();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1});
