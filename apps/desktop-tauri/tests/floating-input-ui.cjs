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
      args:["-e","process.stdin.setRawMode(true);process.stdin.on('data',d=>process.stdout.write(d.toString().replace(/\\r/g,'[ENTER]'))); console.log('Ready')"]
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
        canvas.width=480;canvas.height=300;
        const g=canvas.getContext("2d");
        g.fillStyle="#0d1117";g.fillRect(0,0,480,300);
        g.fillStyle="#222936";g.fillRect(0,0,480,38);
        g.font="bold 15px Consolas";
        g.fillStyle="#b2c9ea";g.fillText(">_  WinCMux   /   Terminal 1",16,24);
        g.font="16px Consolas";
        g.fillStyle="#e5eaf2";g.fillText("> dir ./sample",20,75);
        ["assets","docs","src"].forEach((label,i)=>{
          g.fillStyle="#73d3ba";g.fillText("<DIR>",20,115+i*30);
          g.fillStyle="#b2bdcb";g.fillText(label,85,115+i*30);
        });
        g.fillStyle="#e5eaf2";g.fillText("3 directories",20,225);
        g.fillStyle="#9ab9df";g.fillText("> _",20,267);
        const bytes=Uint8Array.from(atob(canvas.toDataURL().split(",")[1]),c=>c.charCodeAt(0));
        for(let i=0;i<2;i++)dt.items.add(new File([bytes],"sample.png",{type:"image/png"}));
        document.querySelector("${selector}").dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt,bubbles:true,cancelable:true}));
      })()`;
      await ev(paste("#terminalPromptText"));
      await until(()=>ev('document.querySelectorAll("#terminalImages .attachment-preview").length===2'),"modal paste");
      const tileLabels=selector=>`Array.from(document.querySelectorAll("${selector} .attachment-tile"),tile=>{
        const [view,remove]=tile.querySelectorAll("button");
        const a=view.getBoundingClientRect(),b=remove.getBoundingClientRect();
        if(a.right>b.left || b.width<24 || b.height<24)throw Error("Overlapping or undersized controls");
        return [view.getAttribute("aria-label"),remove.getAttribute("aria-label")];
      })`;
      const labels=await ev(tileLabels("#terminalImages"));
      assert.match(labels[0][0],/1\/2/);
      assert.match(labels[1][1],/2\/2/);
      await shot("modal-images");
      await ev('document.querySelector("#terminalImages .attachment-preview").click()');
      await until(()=>ev('document.querySelector("#attachmentPreview").open'),"modal preview");
      await ev('document.querySelector("#attachmentClose").click()');
      await ev('document.querySelector("#terminalPromptForm .detach-input").click()');
      f=await connect(port,app,p=>p.url.includes("floating-input.html"));
      await f.eval(`window.imageFocusLog=[];
        for(const type of ["focusin","focusout","close"])document.addEventListener(type,event=>{
          imageFocusLog.push([type,event.target.id||event.target.className,document.activeElement.className||document.activeElement.id]);
          if(imageFocusLog.length>12)imageFocusLog.shift();
        },true)`);
      await until(()=>f.eval('document.querySelectorAll("#images img").length===2'),"floating transfer");
      assert.deepEqual(await f.eval(tileLabels("#images")),labels);
      await f.eval('window.wincmuxI18n.setLanguage("en",false)');
      const englishLabels=await f.eval(tileLabels("#images"));
      assert.match(englishLabels[0][0],/^Preview attachment 1\/2/);
      assert.match(englishLabels[1][1],/^Remove image 2\/2/);
      await f.eval('window.wincmuxI18n.setLanguage("ko",false)');
      assert.deepEqual(await f.eval(tileLabels("#images")),labels);
      fs.writeFileSync(path.join(root,"floating-thumbnails.png"),Buffer.from((await f.request("Page.captureScreenshot",{format:"png"})).data,"base64"));
      await f.eval('document.querySelector("#images img").click()');
      await until(()=>f.eval('document.querySelector("dialog[open] .image-preview-foot small")?.textContent.includes("480 × 300")'),"floating dimensions");
      assert.match(await f.eval('document.querySelector(".image-preview-head").textContent'),/\d{4}-\d\d-\d\d/);
      const checkHidden=async()=>{
        const size=await ev(`(async()=>{
          const w=window.__TAURI__.window.getCurrentWindow().constructor;
          const target=new w('floating-input',{skip:true});
          return !await target.isVisible() && await target.innerSize();
        })()`);
        assert.ok(size && await f.eval(`Math.abs(innerWidth*devicePixelRatio-${size.width})<=1 && Math.abs(innerHeight*devicePixelRatio-${size.height})<=1`));
      };
      const esc=async()=>{
        for(const type of ["rawKeyDown","keyUp"])await f.request("Input.dispatchKeyEvent",{type,key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      };
      await checkHidden();
      const checkPreview=async(width,language,labels)=>{
        const result=await f.eval(`(()=>{
          const dialog=document.querySelector("#preview");
          const stamp=dialog.querySelector(".image-preview-head small");
          const footer=dialog.querySelector(".image-preview-foot");
          const size=footer.querySelector("small");
          const original=size.textContent;
          const language=window.wincmuxI18n.language;
          try {
            window.wincmuxI18n.setLanguage("${language}",false);
            dialog.style.width="${width}px";
            size.textContent="12345 × 12345 px · 19.9 MB";
            return [!!dialog.querySelector(".image-crop span").offsetWidth,
              stamp.scrollWidth<=stamp.clientWidth+1,footer.scrollWidth<=footer.clientWidth+1,
              !!footer.querySelector("button span").offsetWidth, size.scrollWidth<=size.clientWidth+1];
          } finally {
            size.textContent=original;
            dialog.style.removeProperty("width");
            window.wincmuxI18n.setLanguage(language,false);
          }
        })()`);
        assert.deepEqual(result,[labels,true,true,true,true],language+" preview "+width+"px "+result);
      };
      await checkPreview(420,"ko",false);
      await checkPreview(480,"ko",true);
      try {
        await f.request("Emulation.setDeviceMetricsOverride",{width:832,height:520,deviceScaleFactor:1,mobile:false});
        await until(()=>f.eval('innerWidth===832 && document.querySelector(".image-crop span").offsetWidth>0'),"wide edit labels");
        await checkPreview(420,"ko",false);
        await checkPreview(480,"ko",true);
        await checkPreview(480,"en",false);
        await checkPreview(560,"en",true);
        fs.writeFileSync(path.join(root,"floating-wide-preview.png"),Buffer.from((await f.request("Page.captureScreenshot",{format:"png"})).data,"base64"));
        await f.request("Emulation.setDeviceMetricsOverride",{width:320,height:180,deviceScaleFactor:1,mobile:false});
        await until(()=>f.eval("innerWidth===320 && innerHeight===180"),"small viewport");
        assert.deepEqual(await f.eval(tileLabels("#images")),labels);
        await checkPreview(307,"ko",false);
        await checkPreview(307,"en",false);
        for(const [name,button,target] of [["preview",null,"#previewImage"],["crop",".image-crop",".size-stage"],["compress",".image-compress",".size-stage"],["draw",".markup-open",".image-markup canvas"]]){
          if(button)await f.eval(`document.querySelector("#preview ${button}").click()`);
          await until(()=>f.eval(`document.querySelector("${target}")?.clientHeight>0 && !document.querySelector(".size-apply:disabled")`),name);
          const shot=await f.request("Page.captureScreenshot",{format:"png",fromSurface:true});
          fs.writeFileSync(path.join(root,"floating-small-"+name+".png"),Buffer.from(shot.data,"base64"));
          const metrics=await f.eval(`(()=>{
            const dialog=document.querySelector("${target}").closest("dialog");
            return [document.querySelector("${target}").clientHeight,dialog.scrollWidth-dialog.clientWidth,dialog.scrollHeight-dialog.clientHeight];
          })()`);
          console.log(name,metrics);
          assert.ok(metrics[0]>=(button?55:90) && metrics[1]<=1 && metrics[2]<=1,name+" fit");
          if(button){
            const opener=name==="draw"?".markup-adjust":".size-toggle";
            await f.eval(`document.querySelector("${opener}").click()`);
            await until(()=>f.eval('!!document.querySelector("dialog[open] :popover-open")'),name+" settings");
            await esc();
            await until(()=>f.eval('!document.querySelector(":popover-open") && document.querySelectorAll("dialog[open]").length===2'),"return from settings");
            await esc();
            await until(()=>f.eval('document.querySelectorAll("dialog[open]").length===1 && document.querySelector("#preview").open'),"back to preview");
          }
        }
      }finally{
        await f.request("Emulation.clearDeviceMetricsOverride");
        await checkHidden();
      }
      await esc();
      await until(()=>f.eval('document.activeElement===document.querySelector("#images .attachment-preview")'),"return focus to thumbnail");
      await f.eval('document.activeElement.click()');
      await until(()=>f.eval('document.querySelector("#preview").open'),"reopen preview");
      await require("./image-markup-ui.cjs")(f,"floating");
      await require("./image-size-ui.cjs")(f,"floating");
      await f.eval(paste("#draft"));
      await until(()=>f.eval('document.querySelectorAll("#images img").length===4'),"floating paste",4500);
      assert.equal(await f.eval('document.getElementById("file").multiple'),true);
      await until(()=>f.eval('!document.querySelector("#draft").readOnly'),"upload done");
      await f.eval('document.querySelector("#images img").click()');
      await until(()=>f.eval('previewEl("img")?.naturalWidth===240'),"floating preview");
      await f.eval('previewEl(".image-preview-foot button").click()');
      await until(()=>f.eval('!!document.querySelector(".asset-confirm[open]")'),"confirm deletion");
      await f.eval('document.querySelector(".asset-confirm button:not(.confirm-delete)").click()');
      await until(()=>f.eval('!document.querySelector(".asset-confirm") && !!previewEl("img")'),"cancel deletion");
      await f.eval('previewEl(".image-preview-close").click()');
      await until(()=>f.eval('document.activeElement===document.querySelector("#images .attachment-preview")'),"focus after cancel");
      await f.eval('document.querySelectorAll("#images .attachment-remove")[3].focus();document.activeElement.click()');
      await until(()=>f.eval('document.querySelectorAll("#images img").length===3 && !document.querySelector("#draft").readOnly'),"remove");
      await until(()=>f.eval('document.activeElement===document.querySelectorAll("#images .attachment-preview")[2]'),"adjacent thumbnail focus");
      await f.eval('previewItem(2)');
      await until(()=>f.eval('previewEl("img")?.naturalWidth===480'),"preview original");
      await f.eval('previewEl(".image-preview-foot button").click()');
      await until(()=>f.eval('!!document.querySelector(".asset-confirm[open]")'),"second confirmation");
      await f.eval('document.querySelector(".confirm-delete").click()');
      await until(()=>f.eval('document.querySelectorAll("#images img").length===2 && !document.querySelector("dialog[open]")'),"delete saved file");
      await f.eval('const select=document.getElementById("placementChoice");select.value="modal";select.dispatchEvent(new Event("change"))');
      await until(()=>ev('document.querySelector("#terminalPrompt").open && document.querySelectorAll("#terminalImages .attachment-preview").length===2'),"return to modal");
      await ev('document.querySelector("#terminalPromptText").value="images-check";document.querySelector("#terminalPromptSend").click()');
      await until(()=>ev("rpc('session.tail',{session_id:"+JSON.stringify(sid)+"}).then(r=>r.output.includes('images-check') && r.output.split('.webp').length===3 && !r.output.includes('.png'))"),"only the two edited files reached terminal");
      console.log("Modal upload, preview, floating multi-paste, preview, removal, modal return and delivery passed");
      return;
    }
    await ev('document.querySelector("#terminalPromptText").value="첫 번째 초안";document.querySelector("#terminalPromptText").dispatchEvent(new Event("input"));document.querySelector("#terminalPromptForm .detach-input").click()');
    f=await connect(port,app,p=>p.url.includes("floating-input.html"));
    const fl=s=>f.eval(s);
    const waitText=value=>until(()=>fl('document.querySelector("#draft")?.readOnly===false && document.querySelector("#draft").value==='+JSON.stringify(value)),"draft "+value,6000);
    const write=value=>fl('document.querySelector("#draft").value='+JSON.stringify(value)+';document.querySelector("#draft").dispatchEvent(new Event("input"))');
    await waitText("첫 번째 초안");
    await until(()=>fl("document.title.startsWith('플로팅 입력창 · ') && document.title.includes('테스트 프로젝트')"),"floating taskbar title");
    const firstTitle=await fl("document.title");
    assert.equal(await fl(`(()=>{
      const d=document.querySelector("#details");
      const summary=d.querySelector("summary");
      summary.click();
      const visible=d.open && d.clientWidth>0 && d.scrollWidth<=d.clientWidth+1;
      summary.click();
      if(!visible || d.open)return false;
      summary.click();
      document.querySelector("#draft").focus();
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
      return !d.open && document.activeElement===summary;
    })()`),true,"floating target details open and close");
    assert.ok(!firstTitle.includes("초안"));
    console.log("floating native title",firstTitle);
    assert.equal(await fl('document.querySelector("#workspace").textContent'),"테스트 프로젝트");
    await fl('document.querySelector("#pin").click()');
    await until(()=>fl('document.querySelector("#pin").ariaPressed==="true"'),"pin");
    await until(()=>fl("document.title.includes('(고정)')"),"pin in title");
    await pick(split.second);
    await write("고정한 초안");
    await until(()=>ev("state.paneViews.get("+JSON.stringify(pane)+").promptDraft==='고정한 초안'"),"pinned edit",2200);
    assert.equal((await fl("document.title")).replace(" (고정)",""),firstTitle);
    await fl('document.querySelector("#pin").click()');
    await waitText("");
    await until(async()=>{const title=await fl("document.title");return !title.includes("(고정)")&&title!==firstTitle&&title.includes("테스트 프로젝트");},"unpin follows selected terminal");
    console.log("switched native title",await fl("document.title"));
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
      await until(async()=> (await tail(id)).includes("burst-"+prefix+"-3"),prefix+" final PTY echo");
      const output=await tail(id);
      assert.deepEqual(output.match(/burst-[AB]-[0-9]+/g),[0,1,2,3].map(i=>"burst-"+prefix+"-"+i));
      assert.ok(!output.includes("discard-"));
    }
    await write("one\ntwo\tthree");
    await until(()=>ev('document.querySelector("#terminalPromptText").value==="one\\ntwo\\tthree"'),"multiline draft");
    await fl('document.querySelector("#options").click();document.querySelector("#singleLine").click()');
    await waitText("");
    await until(async()=>(await tail(other)).includes("one two three"),"flattened insert");
    assert.ok(!(await tail(other)).includes("one two three[ENTER]"));
    assert.ok(await fl('document.querySelector("#send").disabled && !document.querySelector("#submitTerminal").hidden'));
    await fl('document.querySelector("#options").click();document.querySelector("#submitTerminal").click()');
    await until(async()=>(await tail(other)).includes("one two three[ENTER]"),"explicit terminal submit");
    await waitText("");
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
    await ev('window.wincmuxInput.change("off")');
    assert.equal(await ev('(()=>{const b=document.querySelector(".floating-opener");return b.getBoundingClientRect().width>0 && b.title===window.wincmuxI18n.t("Open floating input window")})()'),true);
    await ev('document.querySelector(".floating-opener").click()');
    await until(()=>ev('window.wincmuxInput.mode==="float"'),"floating restored from hidden mode");
    await waitText("두 번째 초안");
    await fl('document.querySelector("#back").click()');
    await until(()=>ev('document.querySelector(".floating-opener").getBoundingClientRect().width>0'),"reopen button after close");
    await ev('document.querySelector(".floating-opener").click()');
    await waitText("두 번째 초안");
    await ev('window.wincmuxInput.change("dock")');
    const agents=await Promise.all(["codex","claude"].map(async(name,i)=>{
      const cmd=path.join(temp,name+".exe");
      fs.copyFileSync(process.execPath,cmd);
      const file=path.join(temp,name+".receipts");
      fs.writeFileSync(file,"");
      const args=[path.join(__dirname,"terminal-followup-fixture.cjs"),"--slow-paste","--receipt-file",file,
        ...(i?["--startup-claude","--defer-startup"]:["--osc-codex"])];
      const session_id=await ev("startSessionForPane("+JSON.stringify(i?split.second:pane)+","+JSON.stringify({
        force:true,hookPromptChecked:true,cmd,cwd:temp,args,focusTerm:false
      })+")");
      const call=(method,params={})=>ev("rpc("+JSON.stringify(method)+","+JSON.stringify({session_id,...params})+")");
      await until(async()=>(await tail(session_id)).includes(i?"Claude fixture loading":"Ask Codex"),name+" loaded");
      return {call,session_id,name,file};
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
    // Count submissions at stdin, independently of ConPTY repainting previous lines.
    const received=a=>fs.readFileSync(a.file,"utf8").split("\n").slice(0,-1).map(row=>Buffer.from(row,"base64").toString());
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
    for(const a of agents){
      assert.deepEqual(received(a),a.expected);
      const display=await tail(a.session_id);
      for(const prompt of a.expected)assert.ok(display.includes("RECEIVED:"+Buffer.from(prompt).toString("base64")));
    }
    console.log("8 alternating submissions with repeated clicks, 6 concurrent Codex / Claude queue entries verified in FIFO order.");
    console.log("Floating input, IME, compact, per-pane drafts, pin, delivery, re-dock and modal passed");
  }catch(e){
    console.error(e.message);
    if(f && process.argv.includes("--images"))console.error(await f.eval("window.imageFocusLog").catch(String));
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
