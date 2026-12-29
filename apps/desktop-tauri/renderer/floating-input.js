"use strict";
(async () => {
  const $ = id=>document.getElementById(id);
  const t = text=>window.wincmuxI18n.t(text);
  const {bridge,select,pref,key} = window.wincmuxInput;
  const updateCaption=window.wincmuxCaption.bind(bridge);
  const editor=$("draft");
  const pending=new Map(), cursors=new Map(), unfinished=new Map(), scheduled=new Map();
  const uploading=new Set();
  let compact=false, serial=0, revision=0;
  async function fold(value){
    compact=await bridge("compact",{value,narrow:innerWidth<=450});
    document.body.classList.toggle("compact",compact);
    $("compact").innerHTML=compact?paneIcon.add:paneIcon.subtract;
    $("compact").setAttribute("aria-expanded",String(!compact));
    hint($("compact"),t(compact?"Expand window":"Collapse window"));
    if(!compact)editor.focus();
  }
  $("compact").onclick=()=>fold(!compact).catch(displayError);
  let state={}, generation=-1, composing=false, delayed, focus=true, pinned=false;
  let dictation;
  let error="", dirty="", lastQueue="", lastImages="", fileKey;
  const hint=(node,text)=>{node.title=text;node.setAttribute("aria-label",text);};
  const caption=(id,text)=>{ $(id).textContent=text; $(id).title=text; };
  function displayError(reason){
    error=t(String(reason?.message||reason));
    controls();
  }
  function controls(){
    const valid=!!state.key;
    const sending=hasPendingWrite();
    const disabled=!valid || sending || state.busy || uploading.has(state.key);
    editor.readOnly=!!disabled;
    editor.disabled=!valid && !composing;
    dictation?.refresh();
    const blocked=disabled || composing || delayed || (!editor.value.trim() && !state.images?.length);
    $("send").disabled=!!blocked;
    $("insert").disabled=!!blocked;
    const multiline=/[\n\t]/.test(editor.value);
    const localActions=state.terminalActions && !state.command && $("time").hidden;
    $("singleLine").hidden=!localActions || !multiline;
    $("singleLine").disabled=!!blocked;
    $("submitTerminal").hidden=!localActions || !!editor.value || !!state.images?.length;
    $("submitTerminal").disabled=!!(disabled || composing || delayed);
    hint($("insert"),t(multiline?"Insert with line breaks and indentation. Do not submit.":"Insert input without submitting."));
    $("attach").disabled=$("mode").disabled=$("pin").disabled=!!disabled;
    for(const button of $("images").querySelectorAll("button"))button.disabled=!!disabled;
    if(removed && removed.key!==state.key)removed=null;
    if(removed && !disabled && !state.images?.some(item=>item.id===removed.id)){
      workspaceImages.focusThumbnail($("images"),removed.index,editor);
      removed=null;
    }
    $("send").querySelector("strong").textContent=t(!$("time").hidden?"예약 전송":state.shell?"Run command":state.command?"CLI 명령 실행":
      state.info?.status==="working" || /queue input|add to queue|대기열에 추가/i.test(state.label)?"Queue input":"Send");
    const note=error || state.error;
    $("state").classList.toggle("error",!!note);
    caption("state", delayed?t("Switch after composition"):note || t(!valid?"Select a running terminal":
      uploading.has(state.key)?"Saving images…":sending?"Waiting for input confirmation":state.busy?"Saving images…":state.info?.status==="working"?"Working":"Ready for input"));
    caption("tracking",t(pinned?"Input target pinned":"Follow selected terminal"));
  }
  function finish(id,reason,result){
    const task=pending.get(id);
    if(!task)return;
    clearTimeout(task.timer);
    pending.delete(id);
    if(reason && task.action==="remove" && removed?.key===task.key)removed=null;
    if(task.receipt){
      task.receipt(reason,result);
      controls();
      return;
    }
    task.resolve?.(!reason);
    if(task.key===state.key && task.generation===generation){
      if(reason)displayError(reason);
      else {
        if(task.action==="send" && !state.text) {
          scheduled.delete(state.key);
          $("time").hidden=true;
        }
        controls();
      }
    }
  }
  const hasPendingWrite=()=>[...pending.values()].some(x=>x.key===state.key && !["edit","skills"].includes(x.action));
  const blocked=()=>!state.key || composing || !!delayed || hasPendingWrite();
  function action(action,params={},receipt) {
    if(window.wincmuxVoice?.blocked(editor) && ["send","insert","singleLine","submitTerminal"].includes(action))return;
    if(blocked() && action!=="skills")return;
    error="";
    const data={id:crypto.randomUUID(),serial:++serial,key:state.key,generation,action,...params};
    if(action==="edit")dirty=data.id;
    if(["send","insert","singleLine","submitTerminal"].includes(action))dirty="";
    let resolve;
    const completed=action==="attach" ? new Promise(done=>{resolve=done;}) : undefined;
    pending.set(data.id,{key:data.key,generation,action,resolve,receipt,timer:setTimeout(()=>finish(data.id,"No receipt. Check the terminal before retrying."),/^(attach|preview|image-)/.test(action)?90000:15000)});
    controls();
    void bridge("action",data).catch(reason=>finish(data.id,reason));
    return completed;
  }
  function request(owner,name,params){
    return new Promise((resolve,reject)=>{
      if(owner!==state.key)throw Error(t("Input target changed"));
      if(blocked() && name!=="skills")throw Error(t("Terminal input is in progress. Try again."));
      action(name,params,(reason,result)=>reason?reject(Error(t(String(reason?.message||reason)))):resolve(result));
    });
  }
  const commandTools=$("commandTools");
  const commands=window.wincmuxAgentCommandInput.create(editor,"codex",true,true,document.body);
  window.wincmuxAgentCommandInput.setWorkspaceLoader(provider=>request(state.key,"skills",{provider}));
  commandTools.append(commands.panel);
  const choices=commands.panel.querySelector(".agent-command-saved");
  choices.id="choices";
  commandTools.addEventListener("workspace-skills",async()=>{
    try{
      await request(state.key,"workspace-skills",{});
      document.querySelector(".agent-command-manager")?.close();
      await hide();
    }catch(reason){displayError(reason);}
  });
  const previewIds={attachmentPreview:"preview",attachmentTitle:"previewName",attachmentClose:"previewClose",attachmentDelete:"previewDelete"};
  const showPreview=window.workspaceImages.bindPreview(name=>$(previewIds[name]));
  const imageEditors=".image-markup,.image-size-dialog,.asset-confirm";
  let previewOwner, previewTrigger;
  // Keep unfinished edits while another terminal is selected. Saving still requires the original target.
  function leavePreview(){
    if(previewOwner!==state.key && ![...document.querySelectorAll(imageEditors)].some(d=>d.open))$("preview").close();
  }
  document.addEventListener("close",e=>{
    if(!e.target.matches("#preview,"+imageEditors))return;
    leavePreview();
    if(previewTrigger && !document.querySelector("dialog[open]")){
      const restore=previewOwner===state.key && previewTrigger?.isConnected && !previewTrigger.disabled;
      (restore ? previewTrigger : editor).focus();
      previewTrigger=null;
    }
  },true);
  async function openPreview(image,trigger){
    if(blocked() || state.busy)return;
    const owner=state.key;
    const read=id=>request(owner,"image-read",{image:id});
    try{
      const result=await request(owner,"preview",{image});
      await showPreview({
        ...result,
        showError:displayError,
        ready:()=>{
          if(owner!==state.key || !state.images?.some(entry=>entry.id===image))return false;
          previewOwner=owner;
          previewTrigger=trigger;
          return true;
        },
        store:{
          read,
          async replace(pairs){
            const copies=[];
            for(const [id,load] of pairs)copies.push([id,await request(owner,"image-save",{image:id,copy:await load()})]);
            await request(owner,"image-replace",{pairs:copies});
          },
          remove:id=>request(owner,"image-delete",{image:id})
        }
      });
    }catch(reason){if(owner===state.key)displayError(reason);}
  }
  // The host window owns the terminal; this window only shows the shared dialog and waits for its receipt.
  const quickTarget=()=>state.key ? {
    key:state.key,info:state.info,shell:state.shell,editor,
    commands:{mode:()=>state.command?"command":"message"},
    busy:!!(state.busy || blocked() || uploading.has(state.key)),
    standalone:state.standalone && {
      ready:()=>state.standalone?.ready===true,
      unresolved:Array.isArray(state.standalone?.unresolved) ? ()=>state.standalone?.unresolved : undefined,
      async request(text,{queue,confirm,intent}){
        if(blocked())throw Error("Terminal input is in progress. Try again.");
        confirm();
        return new Promise((resolve,reject)=>action("request",{text,queue,intent,provider:state.info?.provider,conversation_id:state.info?.conversation_id,epoch:state.info?.request_epoch},
          (reason,result)=>reason?reject(reason):resolve(result)));
      }
    }
  } : null;
  window.wincmuxQuickRequests?.install($("menu"),quickTarget);
  function renderQueue(rows){
    const hash=JSON.stringify([state.key,rows]);
    if(lastQueue===hash)return;
    lastQueue=hash;
    const root=$("queue");
    const same=root.dataset.key===state.key;
    const expanded=root.querySelector("details")?.open && same;
    const scroll=same ? root.querySelector(".rows")?.scrollTop || 0 : 0;
    const active=root.contains(document.activeElement) ? document.activeElement : null;
    const held=active && {same,summary:active.matches("summary"),role:active.dataset.role,...active.closest(".row")?.dataset};
    root.replaceChildren();
    root.dataset.key=state.key;
    if(!rows.length){
      if(held)editor.focus();
      return;
    }
    const list=document.createElement("div");
    list.className="rows";
    if(rows.length>1) {
      const details=document.createElement("details"), summary=document.createElement("summary");
      details.open=!!expanded;
      const count=document.createElement("b"), preview=document.createElement("span");
      const cancelled=rows.filter(item=>item.kind==="cancelled").length;
      count.textContent=t("Waiting input ("+(rows.length-cancelled)+")"+(cancelled ? " · Cancelled ("+cancelled+")" : ""));
      preview.className="cut"; preview.textContent=preview.title=rows[0].text;
      preview.dataset.i18nIgnore="";
      summary.append(count,preview);details.append(summary,list);root.append(details);
    }else root.append(list);
    rows.forEach((item,index)=>{
      const row=document.createElement("div");
      row.className="row";
      row.dataset.id=item.id || item.body;
      row.dataset.index=index;
      row.dataset.kind=item.kind;
      const body=document.createElement("span"), meta=document.createElement("small"), actions=document.createElement("div");
      body.className="queue-body cut"; meta.className="queue-meta cut"; actions.className="queue-actions";
      body.dataset.i18nIgnore=meta.dataset.i18nIgnore="";
      body.title=body.textContent=item.body;
      const status=document.createElement("strong");
      status.textContent=item.status;
      meta.append(status);
      if(item.detail)meta.append(" · "+item.detail);
      meta.title=meta.textContent;
      row.append(body,meta,actions);
      item.buttons.forEach((info,button)=>{
        const b=document.createElement("button");
        hint(b,info.title);
        if(info.hint!==info.title){
          b.title=info.hint;
          b.setAttribute("aria-description",info.hint);
        }
        b.dataset.role=info.icon==="start" ? "pause" : info.icon || button;
        if(info.icon && paneIcon[info.icon])b.innerHTML=paneIcon[info.icon];
        else b.textContent=info.title.split(":")[0];
        // Native disabling would drop focus while the host updates this entry.
        b.setAttribute("aria-disabled",String(!!info.disabled));
        b.onkeydown=e=>{if(e.key==="Enter" && e.repeat)e.preventDefault();};
        b.onclick=()=>{
          if(info.disabled)return;
          const owner=state.key, start=generation;
          action("queue",{index,button,expected:item},reason=>{
            if(owner!==state.key || start!==generation)return;
            if(reason){
              displayError(reason);
              $("state").scrollIntoView({block:"nearest"});
            }else if(info.icon==="insert" && (document.activeElement===document.body || root.contains(document.activeElement)))editor.focus();
          });
        };
        actions.append(b);
      });
      list.append(row);
    });
    list.scrollTop=scroll;
    if(held)focusQueue(root,held);
  }
  // Keep the same entry focused after an update; if it is gone, use its neighbour but never its send button.
  function focusQueue(root,held){
    const summary=root.querySelector("summary"), nodes=[...root.querySelectorAll(".row")];
    if(!held.same)return editor.focus();
    if(summary && (held.summary || !summary.parentElement.open))return summary.focus({preventScroll:true});
    const kept=nodes.find(node=>node.dataset.id===held.id);
    const row=kept || nodes[Math.min(Number(held.index)||0,nodes.length-1)];
    const buttons=[...row.querySelectorAll("button")];
    const target=kept && buttons.find(b=>b.dataset.role===held.role) || buttons.find(b=>b.dataset.role!=="send");
    (target || summary || editor).focus({preventScroll:!!kept});
  }
  let removed;
  function renderImages(images){
    const hash=JSON.stringify([state.key,images.map(i=>i.id)]);
    if(hash===lastImages)return;
    lastImages=hash;
    $("images").hidden=!images.length;
    $("images").replaceChildren(...images.map((item,index)=>{
      const {tile,button,remove}=workspaceImages.thumbnail(item,index,images.length,editor.readOnly);
      button.onclick=()=>void openPreview(item.id,button);
      remove.onclick=()=>{
        if(blocked())return;
        removed={key:state.key,index,id:item.id};
        action("remove",{image:item.id});
      };
      return tile;
    }));
  }
  function render(msg){
    const latest=delayed?.generation ?? generation;
    if(msg.generation<latest)return;
    if(msg.generation===latest && (msg.data?.revision||0)<(delayed?.data?.revision ?? revision))return;
    if(composing){
      delayed=msg;
      controls();
      return;
    }
    const next=msg.data || {};
    const changed=next.key!==state.key;
    if(changed){
      if(state.key && dirty)unfinished.set(state.key,editor.value);
      if(state.key)cursors.set(state.key,[editor.selectionStart,editor.selectionEnd]);
      dirty="";error="";
      $("menu").hidePopover();
    }
    state=next;
    if(changed)leavePreview();
    generation=msg.generation;
    revision=next.revision||0;
    pinned=!!msg.pinned;
    const info=state.info||{};
    void updateCaption({role:"float",serial:state.windowSerial,pinned,kind:info.kind,name:info.title,provider:info.provider,workspace:info.workspace});
    const env={local:t("Local"),ssh:"SSH",docker:"Docker","ssh-docker":"SSH · Docker"}[info.kind];
    document.documentElement.style.setProperty("--tone",info.kind==="ssh"?"#7cdac2":info.kind?.includes("docker")?"#c2affb":"#9ab9df");
    const agent={codex:"Codex",claude:"Claude","cursor-agent":"Cursor",shell:t("Shell")}[info.provider]||info.provider;
    const pane=info.title?.toLowerCase().startsWith(agent?.toLowerCase()) ? info.title : [agent,info.title].filter(Boolean).join(" · ");
    caption("kind",env||"WinCMux");
    caption("workspace",info.workspace||"");
    caption("title",pane);
    $("details").hidden=!state.key;
    caption("context",[info.host,info.group,info.path].filter(Boolean).join("   ·   "));
    $("identity").replaceChildren();
    for(const [label,value] of [["Workspace",info.workspace],["Connection",info.host],["Folder",info.path],["Group",info.group],["Terminal",pane]]){
      if(!value)continue;
      const dt=document.createElement("dt"),dd=document.createElement("dd");
      dt.textContent=t(label);dd.textContent=value;$("identity").append(dt,dd);
    }
    $("pin").setAttribute("aria-pressed",String(pinned));
    hint($("pin"),t(pinned?"Unpin input target":"Pin input target"));
    $("pin").innerHTML=paneSvg('<rect x="4" y="9" width="12" height="9" rx="2"/><path d="M10 13v2M6 9V6a4 4 0 0 1 8 0'+(pinned?'v3':'')+'"/>');
    editor.placeholder=t(state.shell?"Enter a shell command…":"Type a message…");
    if(!dirty || dirty===state.editId) {
      dirty="";
      if(editor.value!==(state.text||""))editor.value=state.text||"";
      if(changed && cursors.has(state.key))editor.setSelectionRange(...cursors.get(state.key));
    }
    if(changed && state.key && unfinished.has(state.key)){
      const saved=unfinished.get(state.key);
      unfinished.delete(state.key);
      if(saved!==editor.value){
        editor.value=saved;
        edit();
      }
    }
    $("schedule").hidden=!state.schedule || !!state.command;
    $("time").hidden=$("schedule").hidden || !scheduled.has(state.key);
    if(changed)$("due").value=scheduled.get(state.key)||"";
    $("mode").hidden=!state.quick;
    $("mode").textContent=t(state.command?"Message":"Command / skill");
    $("attach").hidden=!state.key || !!state.shell || !!state.command;
    $("insert").hidden=$("attach").hidden || !$("time").hidden;
    if(changed || commandTools.dataset.provider!==(state.commandProvider||"") || commandTools.hidden===!!state.command){
      commands.resetTarget();
      document.querySelector(".agent-command-manager[open]")?.close();
      commandTools.dataset.provider=state.commandProvider||"";
      commands.setProvider(state.commandProvider);
      commands.setActive(!!state.quick);
      choices.hidden=commandTools.hidden=!state.command;
      if(state.command)void commands.reloadSkills();
    }
    renderQueue(state.rows||[]);
    renderImages(state.images||[]);
    controls();
    if(focus && state.key){focus=false;editor.focus();}
  }
  function edit(){if(!composing)action("edit",{text:editor.value});}
  editor.addEventListener("compositionstart",()=>{composing=true;controls();});
  editor.addEventListener("compositionend",()=>{
    composing=false;
    if(delayed){
      const msg=delayed;delayed=null;
      if(msg.data?.key!==state.key && state.key){
        unfinished.set(state.key,editor.value);
        render(msg);
      }else{
        edit();
        render(msg);
      }
    }else edit();
  });
  editor.oninput=edit;
  dictation=window.wincmuxVoice?.bind({editor,bar:$("send").parentElement,entry:editor,
    key:()=>state.key,available:()=>!!state.key&&!state.shell&&!state.command&&!composing&&!delayed&&!state.busy});
  editor.onkeydown=e=>{
    if(e.key!=="Enter" || composing || e.isComposing || e.keyCode===229)return;
    if(e.ctrlKey || state.shell)e.preventDefault();
    if(e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat)$("send").click();
  };
  $("mode").onclick=()=>action("mode",{command:!state.command});
  $("schedule").onclick=()=>{
    $("menu").hidePopover();
    $("time").hidden=false;
    $("insert").hidden=true;
    const d=new Date(Date.now()+600000);
    $("due").value=scheduled.get(state.key)||new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
    scheduled.set(state.key,$("due").value);
    $("due").focus();controls();
  };
  $("due").oninput=()=>scheduled.set(state.key,$("due").value);
  $("cancelTime").onclick=()=>{
    scheduled.delete(state.key);
    $("time").hidden=true;$("insert").hidden=$("attach").hidden;
    editor.focus();controls();
  };
  for(const id of ["singleLine","submitTerminal"])$(id).onclick=()=>{
    if($(id).hidden || blocked())return;
    $("menu").hidePopover();
    action(id,{text:editor.value,command:false});
  };
  for(const id of ["insert","send"])$(id).onclick=()=>{
    const due=$("time").hidden ? null : new Date($("due").value).getTime();
    if(due!==null && (!Number.isFinite(due)||due<=Date.now()))return displayError("현재 이후의 예약 시각을 선택하세요.");
    action(id,{text:editor.value,command:!!state.command,due});
  };
  $("pin").onclick=()=>bridge("pin",{generation,value:!pinned}).catch(displayError);
  async function attach(files,original){
    if(!files.length || state.command || state.shell || !state.key)return;
    if(original!==state.key)return displayError("Input target changed");
    if(editor.readOnly || composing || delayed)return displayError("Wait for the images to finish saving.");
    const start=generation;
    uploading.add(original);
    controls();
    try{
      for(const file of files){
        if(file.size>20*1024*1024)return displayError("The image exceeds 20 MiB.");
        const url=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result);
          reader.onerror=()=>reject(Error("Could not read the image."));
          reader.readAsDataURL(file);
        });
        if(original!==state.key || start!==generation)return;
        if(!await action("attach",{name:file.name,mime:file.type,bytes:url.split(",")[1]}))return;
      }
    }catch(reason){if(original===state.key)displayError(reason);}
    finally{
      uploading.delete(original);
      controls();
      if(original===state.key && document.hasFocus())editor.focus();
    }
  }
  $("attach").onclick=()=>{fileKey=state.key;$("file").click();};
  $("file").onchange=e=>{void attach([...e.target.files],fileKey);e.target.value="";};
  editor.onpaste=e=>{
    const images=[...e.clipboardData.files].filter(f=>f.type.startsWith("image/"));
    if(images.length && !state.command && !state.shell){e.preventDefault();void attach(images,state.key);}
  };
  function hide(mode){
    $("menu").hidePopover();
    if(mode)localStorage.setItem(key,mode);
    return bridge("hide",{mode}).catch(displayError);
  }
  const picker=select(mode=>{if(mode!=="float")void hide(mode);});
  picker.id="placementChoice";
  $("placement").htmlFor=picker.id;
  $("placement").after(picker);
  $("top").checked=pref("top");
  $("top").onchange=()=>{
    const value=$("top").checked;
    localStorage.setItem(key+".top",value?"on":"off");
    void bridge("top",{value}).catch(displayError);
  };
  $("dock").onclick=()=>hide("dock");
  $("back").onclick=()=>hide();
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape" && !document.querySelector("dialog[open]") && !$("menu").matches(":popover-open") && !composing && !e.isComposing){
      e.preventDefault();
      if(e.repeat)return;
      if(!$("time").hidden){$("cancelTime").click();return;}
      const expanded=e.target.closest?.("details[open]") || document.querySelector("#details[open]:not([hidden])");
      if(expanded){
        expanded.open=false;
        expanded.querySelector("summary")?.focus();
        return;
      }
      void hide();
    }
  });
  window.addEventListener("storage",()=>{$("top").checked=pref("top");});
  async function bounds(){
    if(!pref("remember"))return;
    const value=await bridge("bounds");
    if(value && pref("remember"))localStorage.setItem(key+".bounds",JSON.stringify(value));
  }
  let previous="";
  setInterval(()=>{
    const next=[screenX,screenY,innerWidth,innerHeight].join();
    if(next!==previous){previous=next;void bounds();}
  },900);
  await window.__TAURI__.webviewWindow.getCurrentWebviewWindow().listen("wincmux-input-floating-input",({payload:msg})=>{
    if(msg.type==="state" || msg.type==="reset")render(msg);
    if(msg.type==="receipt")finish(msg.data.id,msg.data.error,msg.data.result);
    if(msg.type==="hidden")void hide();
    if(msg.type==="show"){
      if(compact)void fold(false).catch(displayError);
      picker.value="float";
      focus=msg.focus!==false;
      if(focus && state.key){focus=false;editor.focus();}
    }
  });
  await bridge("ready");
})();
