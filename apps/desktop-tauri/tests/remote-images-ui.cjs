const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { until, connect } = require('./benchmark.cjs');

module.exports = async (page, mode, project, exec, container, pipe, port, child) => {
  const run = text => exec(['sh', '-c', 'cd "$1" && ' + text, 'sh', project]);
  const ev = script => page.eval(script);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const folder = '.wincmux/input-assets/images';
  const legacy = require("node:crypto").randomUUID()+".png";
  run("mkdir -p "+folder+" && printf %s "+png+" | base64 -d > "+folder+"/"+legacy);
  const files = () => run('ls ' + folder + '/*.png 2>/dev/null || true').split('\n').filter(Boolean);
  const before = files();
  await ev(`(()=>{
    const dt=new DataTransfer();
    dt.setData('text/plain','원격 자료 테스트\\n'.repeat(25));
    pathTestTerminal.textarea.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,cancelable:true,bubbles:true}));
  })()`);
  await until(()=>ev('!document.querySelector("#inputAssetPromptOverlay").hidden'),mode+' long paste preview');
  await require("./image-language-ui.cjs")(page,"#inputAssetPromptOverlay",["Long paste detected","Save Asset","Save + Insert"]);
  await ev('document.querySelector("#inputAssetSaveInsertBtn").click()');
  await until(()=>ev(`(()=>{
    const t=pathTestTerminal,b=t.buffer.active;
    return Array.from({length:t.rows},(_,i)=>b.getLine(b.baseY+i)?.translateToString(true)).join('').includes('snippets/');
  })()`),mode+' saved snippet inserted');
  assert.ok(run("cat .wincmux/input-assets/snippets/*.md").includes("원격 자료 테스트"));
  if (process.env.WINCMUX_TEST_LOCAL_CLIPBOARD === "1") {
    await ev("pathTestTerminal.focus()");
    for (const type of ["rawKeyDown","keyUp"]) {
      await page.request("Input.dispatchKeyEvent",{type,key:"V",code:"KeyV",modifiers:10,windowsVirtualKeyCode:86});
    }
    await until(()=>ev('!document.querySelector("#inputAssetPromptOverlay").hidden && document.querySelector("#inputAssetImagePreviewImg").naturalWidth>0'),mode+' Ctrl+Shift+V');
    await ev('document.querySelector("#inputAssetImagePreviewImg").click()');
    assert.equal(await ev('!!document.querySelector("dialog.asset-zoom[open]")'),true);
    await ev('document.querySelector(".asset-zoom").close();document.querySelector("#inputAssetPromptCloseBtn").click()');
    assert.deepEqual(files(),before);
    console.log(mode+' preview, enlarge, cancel without uploading passed');
  }
  await ev(`(()=>{
    window.expectedImages={};
    window.sampleImage=name=>{
      const c=document.createElement('canvas');
      const large=name==='first.png';
      c.width=large?2400:480;c.height=large?1500:300;
      const g=c.getContext('2d');
      if(large){
        const pixels=g.createImageData(c.width,c.height);
        for(let i=0;i<pixels.data.length;i+=65536)crypto.getRandomValues(pixels.data.subarray(i,i+65536));
        g.putImageData(pixels,0,0);
      } else {
        const first=name==='second.png';
        g.fillStyle=first?'#ecf2ff':'#e5faf5';g.fillRect(0,0,480,300);
        g.fillStyle=first?'#4165df':'#008976';g.font='bold 42px Arial';g.fillText(first?'Week 1':'Week 2',24,55);
        (first?[80,132,110,70,120,94]:[57,90,140,105,145,170]).forEach((h,k)=>g.fillRect(k*74+28,275-h,52,h));
      }
      const bytes=Uint8Array.from(atob(c.toDataURL().split(',')[1]),ch=>ch.charCodeAt(0));
      if(large)window.originalSize=bytes.length;
      else expectedImages[name]=c.toDataURL().split(',')[1];
      return new File([bytes],name,{type:'image/png'});
    };
    window.pasteImages=(target,names)=>{
      const dt=new DataTransfer();
      for(const name of names) {
        const bytes=Uint8Array.from(atob('${png}'),ch=>ch.charCodeAt(0));
        dt.items.add(name==='shell.png'?new File([bytes],name,{type:'image/png'}):sampleImage(name));
      }
      target.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,cancelable:true,bubbles:true}));
    };
    pasteImages(pathTestTerminal.textarea,['shell.png']);
  })()`);
  await until(()=>ev(`(()=>{
    const t=pathTestTerminal,b=t.buffer.active;
    return Array.from({length:t.rows},(_,i)=>b.getLine(b.baseY+i)?.translateToString(true)).join('').includes('.png');
  })()`),mode+' image path pasted in terminal');
  assert.equal(files().length,before.length+1);
  await ev('document.querySelector("#newClaude").click()');
  await until(()=>ev('document.querySelector("#remoteHookDialog").open'),mode+' agent startup');
  await ev('document.querySelector("#remoteHookWithout").click()');
  await until(()=>ev('[...document.querySelectorAll(".remote-composer-actions button")].some(b=>b.textContent==="전송")'),mode+' agent ready',30000);
  await ev(`(()=>{
    window.wincmuxInput.change("modal");
    window.formImage=document.querySelector('.remote-composer .terminalImageAdd').closest('form');
    window.imgEl=s=>formImage.querySelector(s);
  })()`);
  await until(()=>ev('!!formImage.closest(".remote-input-dialog[open]")'),mode+" agent modal");
  const geometry=await ev(`(()=>{
    const dialog=formImage.closest("dialog");
    const {x,y,width,height}=dialog.getBoundingClientRect();
    const top=imgEl("textarea").getBoundingClientRect().top-y;
    return {clip:{x,y,width,height,scale:1},top,overflow:dialog.scrollWidth-dialog.clientWidth};
  })()`);
  const dir=path.resolve(__dirname,"../../../artifacts/terminal-input");
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,mode+"-agent-modal.png"),Buffer.from((await page.request("Page.captureScreenshot",{format:"png",clip:geometry.clip})).data,"base64"));
  assert.ok(geometry.top<70 && geometry.overflow<=1,JSON.stringify(geometry));
  assert.equal(await ev(`(()=>{
    const d=formImage.closest("dialog");
    d.style.width="320px";
    try{
      const rect=d.getBoundingClientRect();
      return d.scrollWidth<=d.clientWidth+1 && [...formImage.querySelectorAll(".composer-toolbar button")].filter(b=>b.offsetWidth).every(b=>{
        const r=b.getBoundingClientRect();
        return r.left>=rect.left && r.right<=rect.right;
      });
    }finally{d.style.removeProperty("width");}
  })()`),true,"narrow modal controls fit");
  await ev(`(()=>{
    const picker=imgEl('.terminalImageFiles');
    if(!picker.multiple)throw Error('File picker must support multiple selection');
    picker.click=()=>{
      const dt=new DataTransfer();
      for(const name of ['first.png','second.png']){
        dt.items.add(sampleImage(name));
      }
      picker.files=dt.files;
      picker.dispatchEvent(new Event('change'));
    };
    imgEl('.terminalImageAdd').click();
  })()`);
  const count = n => until(async()=>{
    const [count,error] = await ev('[imgEl(".terminalImages").children.length,imgEl(".remote-composer-message").textContent]');
    if(error && count!==n) throw Error(mode+' '+error);
    return count===n;
  },mode+' image count '+n,90000);
  await count(2);
  await ev("window.wincmuxI18n.setLanguage('en',false)");
  try {
    for(const [key,expected] of [[".terminalImageAdd","Attach images"],[".attachment-preview","Preview attachment 1"],[".attachment-remove","Remove image 1"]]){
      const labels=await ev(`[imgEl("${key}").title,imgEl("${key}").getAttribute("aria-label")]`);
      assert.ok(labels.every(label=>label.startsWith(expected)),JSON.stringify(labels));
    }
    const labels=await ev(`[".composer-entry textarea",".composer-submit"].flatMap(key=>{
      const node=imgEl(key);
      return [node.title,node.placeholder,node.getAttribute("aria-label"),node.textContent];
    }).join(" ")`);
    assert.doesNotMatch(labels,/[가-힣]/);
  } finally {
    await ev("window.wincmuxI18n.setLanguage('ko',false)");
  }
  // Change the server's selected folder while keeping the original terminal open.
  const select = path => ev('window.__TAURI__.core.invoke("ssh_workspace",'+JSON.stringify({
    action:'set-target', params:{path,container:mode==='docker'?container:null}
  })+')');
  run('mkdir -p other');
  await select(project+'/other');
  if(process.argv.includes("--floating-images")){
    await ev('imgEl(".detach-input").click()');
    const floating=await connect(port,child,p=>p.url.includes("floating-input.html"));
    try{
      await until(()=>floating.eval('document.querySelectorAll("#images img").length===2 && !document.getElementById("draft").readOnly'),mode+" modal to floating");
      const bytes=await ev('sampleImage("third.png");expectedImages["third.png"]');
      await floating.eval(`(()=>{
        const picker=document.getElementById("file"),items=new DataTransfer();
        items.items.add(new File([Uint8Array.from(atob("${bytes}"),c=>c.charCodeAt(0))],"third.png",{type:"image/png"}));
        picker.click=()=>{picker.files=items.files;picker.dispatchEvent(new Event("change"));};
        document.getElementById("attach").click();
      })()`);
      await until(()=>floating.eval('document.querySelectorAll("#images img").length===3 && !document.getElementById("draft").readOnly'),mode+" floating upload");
      await floating.eval('document.querySelector("#images .attachment-tile:last-child img").click()');
      await until(()=>floating.eval('document.getElementById("preview").open && document.getElementById("previewImage").naturalWidth===480'),mode+" floating preview");
      for(const [button,editor] of [[".image-crop",".image-size-dialog"],[".image-compress",".image-size-dialog"],[".markup-open",".image-markup"]]){
        await floating.eval(`document.querySelector("#preview ${button}").click()`);
        await until(()=>floating.eval(`!!document.querySelector("${editor}[open]")`),mode+" floating "+button);
        await floating.eval(`document.querySelector("${editor}").close()`);
        await until(()=>floating.eval(`!document.querySelector("${editor}") && document.querySelector("#preview").open`),mode+" back to preview");
      }
      await floating.eval('(()=>{document.getElementById("preview").close();const s=document.getElementById("placementChoice");s.value="modal";s.dispatchEvent(new Event("change"));})()');
      await until(()=>ev('!!formImage.closest(".remote-input-dialog[open]")'),mode+" floating to modal");
      console.log(mode+" modal to floating upload, preview and return passed");
    }finally{floating.close();}
  }else await ev('pasteImages(imgEl(".composer-entry textarea"),["third.png"])');
  await count(3);
  assert.equal(run('test ! -e other/.wincmux/input-assets && echo clean'),'clean');
  await select(project);
  const added = files().filter(file=>!before.includes(file));
  assert.equal(added.length,4);
  const sizes=added.map(file=>Number(run('wc -c < '+file)));
  assert.equal(Math.max(...sizes),await ev('originalSize'));
  assert.ok(Math.max(...sizes)>8*1024*1024);
  assert.equal(run('base64 '+added[sizes.indexOf(Math.min(...sizes))]).replace(/\s/g,''),png);
  await ev('imgEl(".attachment-preview").click()');
  await until(()=>ev('imgEl(".attachmentPreview").open && imgEl(".attachmentPreview img").naturalWidth===1600'),mode+' preview',90000);
  await ev('imgEl(".attachmentDelete").click()');
  await require("./image-language-ui.cjs")(page,".asset-confirm[open]",["Confirm deletion","Cancel","Delete"]);
  await ev('document.querySelector(".asset-confirm[open] .confirm-delete").click()');
  await count(2);
  assert.equal(files().length,before.length+3);
  await ev('document.querySelectorAll(".terminalImages .attachment-preview")[1].click()');
  await until(()=>ev('imgEl(".attachmentPreview").open && imgEl(".attachmentPreview img").naturalWidth===480'),mode+' edit preview');
  const edited = await require("./image-markup-ui.cjs")(page,mode);
  assert.equal(files().length,before.length+4);
  const preserved = await ev('expectedImages["third.png"]');
  assert.ok(added.some((file,i)=>sizes[i]<100000 && run("base64 "+file).replace(/\s/g,"")===preserved));
  assert.ok(files().filter(f=>!before.includes(f)&&!added.includes(f)).some(f=>run("base64 "+f).replace(/\s/g,"")===edited));
  const resized = await require("./image-size-ui.cjs")(page,mode);
  await ev('imgEl(".composer-entry textarea").value="Check ABC 이미지 비교 테스트"');
  if(mode==="ssh")await ev("window.wincmuxI18n.setLanguage('en',false)");
  if(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR){
    const {data}=await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,mode+'-images.png'),Buffer.from(data,'base64'));
  }
  const prior = run('cat .image-receipt 2>/dev/null || true');
  await ev('imgEl(".composer-entry textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true}))');
  await until(()=>ev('!imgEl(".composer-entry textarea").value&&!imgEl(".terminalImages").children.length'),mode+' submitted');
  await until(async()=>{
    await new Promise(resolve=>setTimeout(resolve,250));
    const received=run('cat .image-receipt 2>/dev/null || true');
    return received!==prior && received.endsWith('이미지 비교 테스트');
  },mode+' two PNGs read by CLI',30000);
  await ev('window.wincmuxInput.change("dock")');
  const receipt=run('cat .image-receipt');
  const paths=Array.from(receipt.matchAll(/"([^"]+\.webp)"/g),m=>m[1]);
  assert.equal(paths.length,2);
  for(const [index,name] of ['second.png','third.png'].entries()){
    const file=paths[index];
    assert.equal(path.posix.dirname(file),project+'/'+folder);
    assert.match(path.posix.basename(file),/^\d{4}-\d{2}-\d{2}_\d{6}_[a-f0-9-]{36}\.webp$/);
    assert.ok(exec(['base64',file]).replace(/\s/g,'')===resized[index],mode+" CLI image content");
    assert.equal(exec(['stat','-c','%a',file]),'600');
  }
  const prefix=mode==="ssh"?"Please read the image files.":"이미지 파일을 읽어 주세요.";
  assert.equal(receipt,prefix+' "'+paths.join('" "')+'" Check ABC 이미지 비교 테스트');
  if(mode==="ssh")await ev("window.wincmuxI18n.setLanguage('ko',false)");
  console.log(mode+' verified CLI receipt:',receipt);
  await require('./input-assets-ui.cjs')(page,mode,legacy);
  const outside='/tmp/outside-'+mode;
  run('mkdir '+outside+' && mv '+folder+' '+folder+'.bak && ln -s '+outside+' '+folder);
  try {
    await ev('pasteImages(imgEl(".composer-entry textarea"),["blocked.png"])');
    await until(()=>ev('!!imgEl(".remote-composer-message").textContent'),mode+' refuses linked image directory');
    assert.equal(run('ls -A '+outside),'');
    assert.equal(await ev('imgEl(".terminalImages").children.length'),0);
  } finally {
    run('unlink '+folder+' && mv '+folder+'.bak '+folder);
  }
  console.log(mode+' terminal paste, multi-select, clipboard, preview, delete, submit, CLI file reads passed');
  await ev('document.querySelector("#newClaude").click()');
  await until(()=>ev('document.querySelector("#remoteHookDialog").open || document.querySelectorAll(".remote-composer .terminalImageAdd").length>1'),mode+' second agent');
  await ev('if(document.querySelector("#remoteHookDialog").open)document.querySelector("#remoteHookWithout").click()');
  await until(()=>ev('document.querySelectorAll(".remote-composer .terminalImageAdd").length>1'),mode+' second pane');
  await require('./mcp-images-ui.cjs')(pipe,mode,project,png,run).catch(async error=>{
    console.error(await ev('Array.from(document.querySelectorAll(".pane")).map(p=>[p.querySelector(".xterm-rows")?.innerText.slice(-450),p.querySelector(".remote-composer")?.innerText])'));
    throw error;
  });
};
