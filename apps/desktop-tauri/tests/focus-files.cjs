"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {execFileSync}=require("node:child_process");
const {until}=require("./benchmark.cjs");
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const filename="작업 메모.js";
const initial="const greeting = '안녕';\r\nfunction greet(name) {\r\n  return greeting + ', ' + name;\r\n}\r\n";
const updated=initial+"// 파일 저장 확인\r\n";
function pdf(){
  const stream="BT /F1 16 Tf 25 300 Td (WinCMux PDF Preview) Tj ET";
  const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 340] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>","<< /Length "+stream.length+" >>\nstream\n"+stream+"\nendstream","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let s="%PDF-1.4\n",table="xref\n0 6\n0000000000 65535 f \n";
  objects.forEach((o,i)=>{table+=String(s.length).padStart(10,"0")+" 00000 n \n";s+=(i+1)+" 0 obj\n"+o+"\nendobj\n";});
  return s+table+"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+s.length+"\n%%EOF\n";
}
function fixture(temp,kind,id){
  const local=kind==="local";
  const root=local?temp:path.join(temp,kind);
  const dir=path.join(root,"sample-project");
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,filename),initial);
  fs.writeFileSync(path.join(dir,"README.md"),"# WinCMux 프로젝트\n\n**개발 메모**\n\n- 파일 편집\n- 터미널 작업\n\n~~~js\nconst version = 1;\n~~~");
  fs.writeFileSync(path.join(dir,"example.pdf"),pdf());
  fs.copyFileSync(path.resolve(__dirname,"../assets/icon-terminal.png"),path.join(dir,"logo.png"));
  if(local){
    const git=(...args)=>execFileSync("git",args,{cwd:temp,windowsHide:true});
    git("init","-q");git("add","--","sample-project");
    git("-c","user.email=test@example.invalid","-c","user.name=Test","-c","commit.gpgsign=false","commit","-q","-m","test");
  }else{
    const cwd=kind==="docker"?"/tmp":"/root";
    execFileSync("docker",["cp",dir,id+":"+cwd+"/"]);
    if(process.env.WINCMUX_FOCUS_FILES_GIT==="1"){
      execFileSync("docker",["exec","-w",cwd,id,"sh","-ec","git init -q; git add -- sample-project; git -c user.name=Test -c user.email=test@example.invalid commit -q -m test"]);
    }
  }
}
async function check({f,host,kind,temp,id,shot,list,attach}){
  const local=kind==="local", remote=(kind==="docker"?"/tmp/":"/root/")+"sample-project/"+filename;
  const val=s=>f.eval(s);
  const click=sel=>val("document.querySelector("+JSON.stringify(sel)+").click()");
  const wait=(s,name)=>until(()=>val(s),kind+" "+name);
  const item=async name=>{
    const el="[...document.querySelectorAll('#listing .fx-open')].find(b=>b.textContent.includes("+JSON.stringify(name)+"))";
    await wait("!!"+el,name);
    await val(el+".click()");
  };
  const read=()=>local?fs.readFileSync(path.join(temp,"sample-project",filename),"utf8"):execFileSync("docker",["exec",id,"cat",remote],{encoding:"utf8"});
  const orig=await host.eval(list);
  await click("#files");await item("sample-project");
  await wait("!!document.querySelector('.fx-attach')","directory");
  assert(await val("document.querySelector('#explorer').getBoundingClientRect().left>=document.querySelector('#panels').getBoundingClientRect().right"));
  await click(".fx-head>button");
  assert(await val("document.querySelector('#explorer').getBoundingClientRect().right<=document.querySelector('#panels').getBoundingClientRect().left"));
  await val("document.querySelector('.fx-handle').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true}))");
  await delay(350);
  const width=await val("document.querySelector('#explorer').clientWidth");
  assert(width>320);
  await shot(f,kind+"-dock");
  const dimensions=await val("[innerWidth,innerHeight]");
  try{
    await f.request("Emulation.setDeviceMetricsOverride",{width:400,height:520,mobile:false,deviceScaleFactor:1});
    await wait("innerWidth===400&&innerHeight===520&&!!document.querySelector('#explorer.fx-overlay')","narrow");
    assert(await val("document.querySelector('#explorer').getBoundingClientRect().right<=innerWidth&&document.querySelector('#explorer').getBoundingClientRect().bottom<=document.querySelector('footer').getBoundingClientRect().top+1"));
    await shot(f,kind+"-narrow");
  }finally{await f.request("Emulation.clearDeviceMetricsOverride");}
  await wait("innerWidth==="+dimensions[0]+"&&innerHeight==="+dimensions[1]+"&&!document.querySelector('#explorer.fx-overlay')","restore viewport");
  assert.equal(await val("document.getElementById('explorer').clientWidth"),width);
  await val("(()=>{const r=document.querySelector('[data-path$=\".js\"]'),d=new DataTransfer();r.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:d}));document.querySelector('#message').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:d,cancelable:true}));})()");
  assert((await val("document.querySelector('#message').value")).includes(filename));
  await item(filename);
  await wait("!!document.querySelector('.fp-code .hljs-keyword')","highlight");
  await shot(f,kind+"-highlight");
  assert.equal(await val("typeof window.wincmuxCreateEditor"),"undefined");
  const firstEdit=await val(`new Promise(resolve=>{
    const start=performance.now();
    const observer=new MutationObserver(()=>{
      if(!document.querySelector('.cm-content'))return;
      observer.disconnect();
      resolve(performance.now()-start);
    });
    observer.observe(document.querySelector('.fp-body'),{childList:true,subtree:true});
    document.querySelector('.fp-bar button:nth-of-type(2)').click();
  })`);
  console.log(kind,"first click to editor DOM (ms)",firstEdit.toFixed(1));
  await wait("!!document.querySelector('.fp-editor-host .cm-content')","CodeMirror loaded");
  const key=(key,code,extra={})=>val("document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown',"+
    JSON.stringify({key,code,ctrlKey:true,bubbles:true,cancelable:true,...extra})+"))");
  const change=async text=>{
    await val("document.querySelector('.cm-content').focus()");
    await key("a","KeyA");
    await val("(()=>{const data=new DataTransfer();data.setData('text/plain',"+JSON.stringify(text)+");document.querySelector('.cm-content').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))})()");
    await wait("!document.querySelector('.fp-primary').disabled","editor dirty");
  };
  await key("f","KeyF");
  await wait("!!document.querySelector('.cm-search')","editor search");
  await val("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}))");
  await wait("!document.querySelector('.cm-search') && !!document.querySelector('.cm-content')","close search only");
  await change(updated);
  await shot(f,kind+"-editing");
  await click("#explorerFilesTab");
  assert(await val("!!document.querySelector('.cm-content')"));
  await click("#dismiss");
  assert(await val("!!document.querySelector('.cm-content')&&!document.querySelector('#explorer').hidden"));
  await val("windowsButton.click();document.querySelectorAll('#windowList button')[1].click()");
  await delay(120);assert(!(await val("document.querySelector('#closing').open")));
  await host.eval("document.querySelector('#workspaceFocusButton').click();[...document.querySelectorAll('#workspaceFocusMenu button')].find(x=>x.textContent.startsWith(wincmuxI18n.t('Close all workspace windows'))).click()");
  const board=await attach(t=>t.url.includes("focus-board.html"));
  await until(()=>board.eval("document.querySelector('#review')?.open"),"batch");
  await board.eval("document.getElementById('apply').click()");
  await until(()=>board.eval("!document.getElementById('review').open&&document.getElementById('notice').textContent.includes('0 / 1')"),"skip dirty window");
  assert.equal(await val("Array.from(document.querySelectorAll('.cm-content .cm-line'),line=>line.textContent).join('\\n')"),updated.replaceAll("\r\n","\n"));
  console.log(kind,"narrow overlay, reset, batch close protection OK");
  await key("s","KeyS",{isComposing:true});
  assert.equal(read(),initial);
  await key("s","KeyS");
  await wait("document.querySelector('.fp-primary').disabled&&document.querySelector('.cm-content').isContentEditable","saved");
  assert.equal(read(),updated);
  await change("temporary");
  await key("z","KeyZ");
  await wait("document.querySelector('.fp-primary').disabled","undo to saved version");
  console.log(kind,"split layout, drag, highlighting, unsaved close guard, UTF-8 CRLF save OK");
  await change("draft\n");
  if(local)fs.writeFileSync(path.join(temp,"sample-project",filename),"external");
  else execFileSync("docker",["exec",id,"sh","-c",'printf external > "$1"',"sh",remote]);
  await click(".fp-primary");
  await wait("!!document.querySelector('.fp-status.fp-error')","conflict");
  await wait("document.querySelector('.fp-conflict button')?.getClientRects().length","latest text available");
  assert(await val("document.querySelector('.fp-primary').disabled"));
  await click(".fp-conflict button:first-of-type");
  await wait("document.querySelector('.fp-review-area')?.textContent.includes('external')","compare latest");
  assert(await val("document.querySelector('.fp-review-area').textContent.includes('draft')"));
  await shot(f,kind+"-focus-conflict");
  assert.equal(read(),"external");
  await click(".fp-bar button:last-child");await click("#up");
  await item("README.md");await wait("!!document.querySelector('.fp-document h1')","markdown");await shot(f,kind+"-markdown");
  await click("#up");await item("logo.png");await wait("document.querySelector('#preview img')?.naturalWidth>0","image");await shot(f,kind+"-image");
  await click("#up");await item("example.pdf");await wait("document.querySelector('#preview iframe')?.src.startsWith('blob:')","PDF");await delay(1000);await shot(f,kind+"-pdf");
  if(local||process.env.WINCMUX_FOCUS_FILES_GIT==="1"){
    await click("#explorerGitTab");await item(filename);
    await wait("document.querySelector('.fx-diff')?.textContent.includes('+external')","Git diff");await shot(f,kind+"-diff");
  }
  await click("#dismiss");
  if(local && process.env.WINCMUX_EDITOR_PROFILE==="1")await profileEditor(f);
  assert.equal((await host.eval(list))[0].panes[0].session,orig[0].panes[0].session);
  console.log(kind,"external change preserved, Markdown, image, PDF frame, session OK",local||process.env.WINCMUX_FOCUS_FILES_GIT==="1"?"Git diff OK":"");
}
async function profileEditor(f){
  const heap=async()=>{
    await delay(250);
    await f.request("HeapProfiler.collectGarbage",{});
    return (await f.request("Runtime.getHeapUsage",{})).usedSize;
  };
  const mount=()=>f.eval(`(()=>{
    const host=document.createElement('div');
    host.style.cssText="position:fixed;inset:0;width:383px;height:500px";
    document.body.append(host);
    const sample="const greeting = '안녕';\\n".repeat(5000);
    const start=performance.now();
    const editor=wincmuxCreateEditor({parent:host,value:sample,path:"sample.js",onChange(){}});
    editor.focus();
    const height=host.querySelector('.cm-content').offsetHeight;
    const elapsed=performance.now()-start;
    window.disposeSample=()=>{editor.destroy();host.remove();delete window.disposeSample};
    return {elapsed,height};
  })()`);
  const close=()=>f.eval("window.disposeSample()");
  const baseline=await heap();
  const first=await mount();
  assert(first.height>0);
  const active=await heap();
  await close();
  const closed=await heap();
  const mountTimes=[];
  for(let i=0;i<30;i++){
    mountTimes.push((await mount()).elapsed);
    await close();
  }
  const after=await heap();
  assert.equal(await f.eval("document.querySelectorAll('.cm-editor').length"),0);
  mountTimes.sort((a,b)=>a-b);
  console.log("WebView2 5k JS mount + layout, 30 cycles",JSON.stringify({
    medianMs:(mountTimes[14]+mountTimes[15])/2,activeHeapBytes:active-baseline,
    closedHeapBytes:closed-baseline,additionalHeapBytes:after-closed
  }));
  if(process.env.WINCMUX_EDITOR_SOAK!=="1")return;
  // Each CDP call stays far below the 20 s request limit: one short cycle or one sample per call.
  const minutes=Math.max(1,Number(process.env.WINCMUX_EDITOR_SOAK_MINUTES)||10);
  const counters=async()=>{
    try{const c=await f.request("Memory.getDOMCounters",{});return {nodes:c.nodes,listeners:c.jsEventListeners,documents:c.documents};}
    catch{return {nodes:await f.eval("document.getElementsByTagName('*').length"),listeners:null,documents:null};}
  };
  const sample=async(minute,cycles)=>{
    const heapBytes=await heap();
    const row={minute,cycles,heapBytes,...await counters()};
    console.log("editor soak sample",JSON.stringify(row));
    return row;
  };
  await f.eval("window.__soakText=\"const greeting = '안녕';\\n\".repeat(5000),true");
  const cycle=()=>f.eval(`(()=>{
    const host=document.createElement('div');
    host.style.cssText="position:fixed;inset:0;width:383px;height:500px";
    document.body.append(host);
    const start=performance.now();
    const editor=wincmuxCreateEditor({parent:host,value:window.__soakText,path:"soak.js",onChange(){}});
    editor.focus();
    const content=host.querySelector('.cm-content');
    content.dispatchEvent(new KeyboardEvent('keydown',{key:'f',code:'KeyF',ctrlKey:true,bubbles:true,cancelable:true}));
    const field=host.querySelector('.cm-search input[name=search]');
    const opened=!!field;
    field?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}));
    const closed=!host.querySelector('.cm-search');
    editor.destroy();
    host.remove();
    return {opened,closed,ms:performance.now()-start};
  })()`);
  const samples=[await sample(0,0)];
  const failures=[],times=[];
  const started=Date.now(),end=started+minutes*60_000;
  let cycles=0,nextSample=started+60_000;
  while(Date.now()<end){
    const tick=Date.now();
    const result=await cycle();
    cycles++;
    times.push(result.ms);
    if(!result.opened||!result.closed)failures.push({cycle:cycles,...result});
    if(Date.now()>=nextSample){
      samples.push(await sample(Math.round((Date.now()-started)/60_000),cycles));
      nextSample+=60_000;
    }
    await delay(Math.max(0,1000-(Date.now()-tick)));
  }
  await f.eval("delete window.__soakText,true");
  samples.push(await sample(Math.round((Date.now()-started)/60_000),cycles));
  assert.equal(await f.eval("document.querySelectorAll('.cm-editor,.cm-search').length"),0,"editors left after soak");
  // Trend from the first post-warmup sample: least-squares slope per minute plus net growth.
  const steady=samples.slice(1);
  const slope=key=>{
    const points=steady.filter(s=>s[key]!=null);
    if(points.length<2)return 0;
    const mx=points.reduce((a,s)=>a+s.minute,0)/points.length,my=points.reduce((a,s)=>a+s[key],0)/points.length;
    const den=points.reduce((a,s)=>a+(s.minute-mx)**2,0);
    return den?points.reduce((a,s)=>a+(s.minute-mx)*(s[key]-my),0)/den:0;
  };
  const growth=key=>steady.length>1&&steady[0][key]!=null?steady.at(-1)[key]-steady[0][key]:0;
  times.sort((a,b)=>a-b);
  const trend={
    minutes,cycles,failures:failures.length,
    medianCycleMs:times[Math.floor(times.length/2)]??0,p95CycleMs:times[Math.floor(times.length*0.95)]??0,
    heapBytesPerMinute:Math.round(slope("heapBytes")),heapGrowthBytes:growth("heapBytes"),
    nodesPerMinute:+slope("nodes").toFixed(1),nodeGrowth:growth("nodes"),
    listenersPerMinute:+slope("listeners").toFixed(1),listenerGrowth:growth("listeners")
  };
  const suspects=[];
  if(trend.heapBytesPerMinute>256*1024&&trend.heapGrowthBytes>2*1024*1024)suspects.push("JS heap keeps growing");
  if(trend.nodesPerMinute>50&&trend.nodeGrowth>300)suspects.push("DOM nodes keep growing");
  if(trend.listenersPerMinute>10&&trend.listenerGrowth>60)suspects.push("event listeners keep growing");
  console.log("editor soak trend",JSON.stringify(trend));
  if(failures.length)console.log("editor soak search failures",JSON.stringify(failures.slice(0,5)));
  console.log(suspects.length?"editor soak LEAK SUSPECTED: "+suspects.join("; "):"editor soak: no leak trend detected");
  assert.equal(failures.length,0,"search panel did not open or close on every cycle");
}
module.exports={fixture,check};
