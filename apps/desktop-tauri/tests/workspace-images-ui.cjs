const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { until, portNumber, connect } = require("./benchmark.cjs");

async function run() {
  const root = path.resolve(__dirname, "../../..");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-local-shell-"));
  const port = await portNumber();
  const pipe = "\\\\.\\pipe\\wincmux-local-shell-" + randomUUID();
  const child = spawn(
    process.env.WINCMUX_VIEWER_TEST_EXE || path.join(
      root,
      "apps/desktop-tauri/src-tauri/target/release/wincmux-tauri.exe",
    ),
    ["--benchmark-hidden"],
    {
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...process.env,
        WINCMUX_TAURI_DATA_DIR: path.join(temp, "data"),
        WINCMUX_TAURI_PIPE: pipe,
        WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-renderer-backgrounding --disable-background-timer-throttling`,
      },
    },
  );
  let cdp;
  try {
    cdp = await connect(port, child);
    await until(
      () =>
        cdp.eval('typeof state!=="undefined" && state.bootstrapReady===true'),
      "app bootstrap",
    );
    const ws = await cdp.eval(
      `rpc('workspace.create',${JSON.stringify({ name: "Korean shell test", path: temp, backend: "custom" })})`,
    );
    await cdp.eval(
      `loadWorkspaces().then(()=>switchWorkspace(${JSON.stringify(ws.workspace.id)}))`,
    );
    const pane = await cdp.eval("state.selectedPaneId");
    const sid = await cdp.eval(
      `startSessionForPane(${JSON.stringify(pane)},${JSON.stringify({ cmd: "powershell.exe", args: ["-NoProfile"], cwd: temp, focusTerm: false })})`,
    );
    await until(
      () =>
        cdp.eval(
          '!!document.querySelector(".pane-shell-composer input")?.offsetParent',
        ),
      "session ready",
    );
    const ctrlV = async () => {
      for (const type of ["rawKeyDown", "keyUp"])
        await cdp.request("Input.dispatchKeyEvent", {
          type, key: "v", code: "KeyV", modifiers: 2, windowsVirtualKeyCode: 86,
        });
    };
    if (process.env.WINCMUX_TEST_LOCAL_CLIPBOARD === "1") {
      await cdp.eval(`(()=>{
        window.originalImageWrite=paneApi.writeToPane;
        paneApi.writeToPane=(id,text)=>{window.clipboardImageInserted=text.includes(".png")};
        state.paneViews.get(state.selectedPaneId).term.focus();
      })()`);
      await ctrlV();
      await until(() => cdp.eval("window.clipboardImageInserted===true"), "native terminal Ctrl+V");
      await cdp.eval(`(async()=>{
        paneApi.writeToPane=window.originalImageWrite;
        const root=selectedWorkspace().path;
        const {assets}=await window.wincmux.inputAssetsList(root);
        if(assets.length!==1||assets[0].type!=="image")throw Error("Unexpected test assets");
        await window.wincmux.inputAssetDelete(root,assets[0].id);
      })()`);
      console.log("Native terminal Ctrl+V passed");
    }
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const terminal = await cdp.eval(`(async()=>{
      const dataUrl='data:image/png;base64,${png}';
      const pane=state.selectedPaneId;
      const original=paneApi.writeToPane;
      const {clipboardRead,clipboardReadImage}=window.wincmux;
      const writes=[];
      paneApi.writeToPane=(id,text)=>writes.push({id,text});
      window.wincmux.clipboardRead=async()=>'';
      window.wincmux.clipboardReadImage=async()=>({hasImage:true,dataUrl,width:1,height:1,size:68});
      try {
        await handlePaneClipboardPaste(pane);
        await handlePaneClipboardPaste(pane,true);
        if ($('inputAssetPromptOverlay').hidden) throw Error('Preview missing');
        $('inputAssetImagePreviewImg').click();
        const zoom = document.querySelector('.asset-zoom[open]');
        if (!zoom) throw Error('Image zoom missing');
        zoom.close();
        closeInputAssetPrompt();
        const target=workspaceImages.capture(pane);
        const adapter={save:async()=>{state.selectedPaneId=null;return {cliPath:'bad'};}};
        try {
          await workspaceImages.save(adapter,target,{dataUrl});
          throw Error('Stale target accepted');
        } catch(e) {
          if (e.message==='Stale target accepted') throw e;
        } finally {state.selectedPaneId=pane;}
        return writes;
      } finally {
        paneApi.writeToPane=original;
        Object.assign(window.wincmux,{clipboardRead,clipboardReadImage});
      }
    })()`);
    assert.equal(terminal.length, 1);
    assert.equal(terminal[0].id, pane);
    assert.doesNotMatch(terminal[0].text, /[\r\n]/);
    await cdp.eval(`(()=>{
      const id=${JSON.stringify(sid)};
      state.agentStates.set(id,{session_id:id,source:'hook',hook:{active:true,provider:'codex'}});
      syncLocalShellComposers();
      const editor=$('terminalPromptText');
      const picker=$('terminalImageFiles');
      if(!picker.multiple) throw Error('Expected multiple file selection');
      picker.click=()=>{
        const items=new DataTransfer();
        const c=document.createElement('canvas');
        c.width=3600;c.height=1800;
        c.getContext('2d').fillRect(0,0,c.width,c.height);
        const bytes=Uint8Array.from(atob(c.toDataURL().split(',')[1]),ch=>ch.charCodeAt(0));
        items.items.add(new File([bytes],'large.png',{type:'image/png'}));
        for(const name of ['first.png','second.png']){
          items.items.add(new File([Uint8Array.from(atob('${png}'),c=>c.charCodeAt(0))],name,{type:'image/png'}));
        }
        picker.files=items.files;
        picker.dispatchEvent(new Event('change'));
      };
      $('terminalImageAdd').click();
    })()`);
    await until(
      () => cdp.eval('$("terminalImages").children.length===3'),
      "three image previews",
    );
    await cdp.eval(
      '$("terminalImages").querySelector(".attachment-preview").click()',
    );
    await until(
      () =>
        cdp.eval(
          '$("attachmentPreview").open && $("attachmentPreview").querySelector("img").naturalWidth===1600',
        ),
      "compressed preview",
    );
    assert.equal(
      await cdp.eval(
        '$("attachmentPreview").querySelector("img").src.startsWith("data:image/webp")',
      ),
      true,
    );
    const large = await cdp.eval(
      'window.wincmux.inputAssetsList(selectedWorkspace().path).then(r=>r.assets.find(a=>a.title==="large.png").relative_path)',
    );
    const original = fs.readFileSync(path.join(temp, large));
    assert.match(path.basename(large), /^\d{4}-\d{2}-\d{2}_\d{6}_[\da-f-]{36}\.png$/);
    assert.equal(await cdp.eval('$("attachmentTitle").textContent'),"large.png");
    assert.match(await cdp.eval('$("attachmentPreview").querySelector(".image-preview-head small").textContent'), /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
    assert.equal(original.readUInt32BE(16), 3600);
    await cdp.eval('$("attachmentDelete").click()');
    await require("./image-language-ui.cjs")(cdp,".asset-confirm[open]",["Confirm deletion","Cancel","Delete"]);
    await cdp.eval('document.querySelector(".asset-confirm[open] button").click()');
    assert.ok(fs.existsSync(path.join(temp, large)));
    await cdp.eval('$("attachmentDelete").click();document.querySelector(".asset-confirm[open] .confirm-delete").click()');
    await until(
      () =>
        cdp.eval(
          '!$("attachmentPreview").open && $("terminalImages").children.length===2',
        ),
      "image deletion",
    );
    assert.ok(!fs.existsSync(path.join(temp, large)));
    if (process.env.WINCMUX_TEST_LOCAL_CLIPBOARD === "1") {
      await cdp.eval(`(()=>{
        const id=${JSON.stringify(sid)};
        state.agentStates.set(id,{session_id:id,source:'hook',hook:{active:true,provider:'codex'}});
        syncLocalShellComposers();
        $('terminalPromptText').focus();
        if(document.activeElement!==$('terminalPromptText'))throw Error("Editor has no focus");
      })()`);
      await ctrlV();
      await until(
        () => cdp.eval('$("terminalImages").children.length===3'),
        "Windows clipboard Ctrl+V",
      );
      await cdp.eval(
        '$("terminalImages").lastElementChild.querySelector(".attachment-preview").click()',
      );
      await until(
        () => cdp.eval('$("attachmentPreview").open'),
        "clipboard preview",
      );
      await cdp.eval('$("attachmentDelete").click();document.querySelector(".asset-confirm[open] .confirm-delete").click()');
      await until(
        () =>
          cdp.eval(
            '!$("attachmentPreview").open && $("terminalImages").children.length===2',
          ),
        "clipboard image cleanup",
      );
      console.log("Windows clipboard Ctrl+V and deletion passed");
    }
    await cdp.eval(`(()=>{
      const editor=$('terminalPromptText');
      const dt=new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob('${png}'),c=>c.charCodeAt(0))],'capture.png',{type:'image/png'}));
      editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,cancelable:true,bubbles:true}));
    })()`);
    await until(
      () => cdp.eval('$("terminalImages").children.length===3'),
      "clipboard preview",
    );
    await cdp.eval(`(()=>{
      $('terminalImages').querySelector('.attachment-remove').click();
      const editor=$('terminalPromptText');
      if(editor.value) throw Error('Expected an empty question');
      editor.value='두 이미지를 비교해줘';
      editor.dispatchEvent(new Event('input',{bubbles:true}));
      $('terminalPromptExpand').click();
      if($('terminalImages').children.length!==2) throw Error('Lost attachments in expanded editor');
    })()`);
    if (process.env.WINCMUX_COMPOSER_SCREENSHOT) {
      const shot = await cdp.request("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
      });
      fs.writeFileSync(
        process.env.WINCMUX_COMPOSER_SCREENSHOT,
        Buffer.from(shot.data, "base64"),
      );
    }
    await cdp.eval(`(()=>{
      const original=rpc;
      rpc=async(method,params)=>{
        if(method==='agent.list')return {items:[{session_id:${JSON.stringify(sid)},source:'hook',terminal_ready:false}]};
        if(method==='followup.list')return {items:[]};
        if(method==='followup.schedule'){window.imageQuestion=params.prompt;return {};}
        return original(method,params);
      };
      $('terminalPromptSend').click();
    })()`);
    await until(
      () =>
        cdp.eval(
          '!!window.imageQuestion && !$("terminalImages").children.length',
        ),
      "queued image question",
    );
    const draft = await cdp.eval("window.imageQuestion");
    assert.match(draft, /두 이미지를 비교해줘$/);
    const folder = path.join(temp, ".wincmux", "input-assets", "images");
    const files = fs.readdirSync(folder);
    assert.equal(files.length, 4);
    const { assets } = JSON.parse(
      fs.readFileSync(path.join(folder, "..", "index.json"), "utf8"),
    );
    for (const asset of assets) {
      const date = new Date(asset.created_at);
      const pad = n => String(n).padStart(2, "0");
      const day = [date.getFullYear(), pad(date.getMonth()+1), pad(date.getDate())].join("-");
      const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join("");
      assert.equal(path.basename(asset.relative_path), day + "_" + time + "_" + asset.id + ".png");
      const expected = ["second.png", "capture.png"].includes(asset.title);
      assert.equal(
        draft.includes(path.join(temp, asset.relative_path)),
        expected,
        asset.title,
      );
    }
    for (const file of files) {
      const full = path.join(folder, file);
      assert.equal(fs.readFileSync(full, "base64"), png);
    }
    assert.ok(
      files.some((file) => terminal[0].text.includes(path.join(folder, file))),
    );
    // Exercise the ready branch as well as queueing, without sending a path to PowerShell.
    await cdp.eval(`(()=>{
      const previous=rpc;
      window.directWrites=[];
      rpc=async(method,params)=>{
        if(method==='agent.list')return {items:[{
          session_id:${JSON.stringify(sid)},source:'hook',terminal_ready:true,
          terminal_prompt_visible:true,terminal_prompt_empty:true,agent_process_provider:'codex'
        }]};
        if(method==='session.write'){
          directWrites.push({data:params.data,at:performance.now()});
          return {ok:true};
        }
        return previous(method,params);
      };
      const editor=$('terminalPromptText');
      const dt=new DataTransfer();
      const chart=document.createElement('canvas');
      chart.width=480;chart.height=300;
      const ctx=chart.getContext('2d');
      ctx.fillStyle='#e5faf5';ctx.fillRect(0,0,480,300);
      ctx.fillStyle='#008976';ctx.font='bold 42px Arial';ctx.fillText('Week 2',24,55);
      [57,90,140,105,145,170].forEach((h,k)=>ctx.fillRect(k*74+28,275-h,52,h));
      const bytes=Uint8Array.from(atob(chart.toDataURL().split(',')[1]),c=>c.charCodeAt(0));
      dt.items.add(new File([bytes],'chart.png',{type:'image/png'}));
      dt.items.add(new File([bytes],'another.png',{type:'image/png'}));
      editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,cancelable:true,bubbles:true}));
    })()`);
    await until(() => cdp.eval('$("terminalImages").children.length===2'), "new attachment");
    await cdp.eval('document.querySelectorAll(".attachment-preview")[1].click()');
    await until(()=>cdp.eval('$("attachmentPreview").open && $("attachmentPreview").querySelector("img").naturalWidth===480'),"edit preview");
    const edited = await require("./image-markup-ui.cjs")(cdp,"local");
    assert.ok(fs.readdirSync(folder).some(file=>fs.readFileSync(path.join(folder,file),"base64")===edited));
    const resized=await require("./image-size-ui.cjs")(cdp,"local");
    await cdp.eval(`(()=>{
      const editor=$('terminalPromptText');
      editor.value='Check ABC 이 이미지 설명해줘';
      editor.dispatchEvent(new Event('input',{bubbles:true}));
      editor.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,cancelable:true}));
    })()`);
    await until(() => cdp.eval('directWrites.length===2 && !$("terminalImages").children.length'), "direct submit");
    const [paste, submit] = await cdp.eval("directWrites");
    assert.equal(submit.data, "\r");
    assert.equal((paste.data.match(/\.webp/g) || []).length, 2);
    assert.ok(paste.data.includes("Check ABC 이 이미지 설명해줘"));
    assert.equal(fs.readFileSync(paste.data.split('"')[1]).toString("ascii",8,12),"WEBP");
    for(const [i,file] of [paste.data.split('"')[1],paste.data.split('"')[3]].entries())assert.ok(fs.readFileSync(file,'base64')===resized[i]);
    assert.ok(submit.at > paste.at);
    const beforePreview = fs.readdirSync(folder);
    await cdp.eval(`(async()=>{
      const {clipboardRead,clipboardReadImage}=window.wincmux;
      const canvas=document.createElement('canvas');
      canvas.width=480;canvas.height=300;
      const dataUrl=canvas.toDataURL();
      window.wincmux.clipboardRead=async()=>'';
      window.wincmux.clipboardReadImage=async()=>({hasImage:true,dataUrl,width:480,height:300,size:1024});
      try {
        await handlePaneClipboardPaste(state.selectedPaneId,true);
        $('inputAssetImagePreviewImg').click();
      } finally {Object.assign(window.wincmux,{clipboardRead,clipboardReadImage});}
    })()`);
    const pending = await require("./image-markup-ui.cjs")(cdp,"local-paste");
    const delta = await cdp.eval(`(async()=>{
      const image=$("inputAssetImagePreviewImg");
      const expected=new Image();
      expected.src="data:image/png;base64,${pending}";
      await Promise.all([image.decode(),expected.decode()]);
      const pixels=source=>{
        const c=document.createElement("canvas");
        c.width=480;c.height=300;
        c.getContext("2d").drawImage(source,0,0);
        return c.getContext("2d").getImageData(0,0,480,300).data;
      };
      const a=pixels(image),b=pixels(expected);
      // PNG decode can round unpremultiplied RGB at translucent edges.
      let alpha=0,visible=0;
      for(let i=0;i<a.length;i+=4){
        alpha=Math.max(alpha,Math.abs(a[i+3]-b[i+3]));
        for(let j=i;j<i+3;j++){
          visible=Math.max(visible,Math.abs(a[j]*a[i+3]-b[j]*b[i+3])/255);
        }
      }
      return {alpha,visible};
    })()`);
    assert.equal(delta.alpha,0,"clipboard opacity");
    assert.ok(delta.visible<=1,"clipboard color difference "+delta.visible);
    await cdp.eval('closeInputAssetPrompt()');
    assert.deepEqual(fs.readdirSync(folder),beforePreview);
    await require("./input-assets-ui.cjs")(cdp, "local");
    await require("./mcp-images-ui.cjs")(pipe,"local",temp,png);
    console.log("Workspace image terminal and composer paste passed");
  } finally {
    if (cdp) {
      await cdp
        .eval("rpc('runtime.shutdown_all',{confirmed:true})")
        .catch(() => {});
      cdp.close();
    }
    if (child.exitCode === null) child.kill();
  }
}

run().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
