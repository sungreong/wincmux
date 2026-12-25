"use strict";
(async () => {
  const $ = id=>document.getElementById(id);
  const t = text=>window.wincmuxI18n.t(text);
  const {bridge,select,pref,key} = window.wincmuxInput;
  const editor=$("draft");
  const pending=new Map(), cursors=new Map(), unfinished=new Map(), scheduled=new Map();
  const uploading=new Set();
  let compact=false, serial=0, revision=0;
  async function fold(value){
    compact=await bridge("compact",{value,narrow:innerWidth<=450});
    document.body.classList.toggle("compact",compact);
    $("compact").textContent=compact?"+":"−";
    $("compact").setAttribute("aria-expanded",String(!compact));
    hint($("compact"),t(compact?"Expand window":"Collapse window"));
    if(!compact)editor.focus();
  }
  $("compact").onclick=()=>fold(!compact).catch(displayError);
  let state={}, generation=-1, composing=false, delayed, focus=true, pinned=false;
  let error="", dirty="", lastQueue="", lastImages="", lastChoices="", fileKey;
  const hint=(node,text)=>{node.title=text;node.setAttribute("aria-label",text);};
  const caption=(id,text)=>{ $(id).textContent=text; $(id).title=text; };
  function displayError(reason){
    error=t(String(reason?.message||reason));
    controls();
  }
  function controls(){
    const valid=!!state.key;
    const sending=[...pending.values()].some(x=>x.key===state.key && x.action!=="edit");
    const disabled=!valid || sending || state.busy || uploading.has(state.key);
    editor.readOnly=!!disabled;
    editor.disabled=!valid && !composing;
    const blocked=disabled || composing || delayed || (!editor.value.trim() && !state.images?.length);
    $("send").disabled=!!blocked;
    $("insert").disabled=!!blocked;
    $("attach").disabled=$("mode").disabled=$("pin").disabled=!!disabled;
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
    if(task.receipt){
      task.receipt(reason,result);
      controls();
      return;
    }
    task.resolve?.(!reason);
    if(task.key===state.key && task.generation===generation){
      if(reason)displayError(reason);
      else {
        if(task.action==="preview" && result?.url){
          $("previewImage").src=result.url;
          $("previewName").textContent=result.name;
          $("preview").showModal();
        }
        if(task.action==="send" && !state.text) {
          scheduled.delete(state.key);
          $("time").hidden=true;
        }
        controls();
      }
    }
  }
  const blocked=()=>!state.key || composing || !!delayed || [...pending.values()].some(x=>x.key===state.key && x.action!=="edit");
  function action(action,params={},receipt) {
    if(blocked())return;
    error="";
    const data={id:crypto.randomUUID(),serial:++serial,key:state.key,generation,action,...params};
    if(action==="edit")dirty=data.id;
    if(action==="send" || action==="insert")dirty="";
    let resolve;
    const completed=action==="attach" ? new Promise(done=>{resolve=done;}) : undefined;
    pending.set(data.id,{key:data.key,generation,action,resolve,receipt,timer:setTimeout(()=>finish(data.id,"No receipt. Check the terminal before retrying."),action==="attach"?90000:15000)});
    controls();
    void bridge("action",data).catch(reason=>finish(data.id,reason));
    return completed;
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
    const expanded=root.querySelector("details")?.open && root.dataset.key===state.key;
    root.replaceChildren();
    root.dataset.key=state.key;
    if(!rows.length)return;
    const list=document.createElement("div");
    list.className="rows";
    if(rows.length>1) {
      const details=document.createElement("details"), summary=document.createElement("summary");
      details.open=!!expanded;
      const count=document.createElement("b"), preview=document.createElement("span");
      count.textContent=t("Waiting input ("+rows.length+")");
      preview.className="cut"; preview.textContent=rows[0].text;
      preview.dataset.i18nIgnore="";
      summary.append(count,preview);details.append(summary,list);root.append(details);
    }else root.append(list);
    rows.forEach((item,index)=>{
      const row=document.createElement("div");
      row.className="row";
      const label=document.createElement("span");
      label.dataset.i18nIgnore="";
      label.title=label.textContent=item.text;
      row.append(label);
      item.buttons.forEach((info,button)=>{
        const b=document.createElement("button");
        hint(b,info.title);
        if(info.icon && paneIcon[info.icon])b.innerHTML=paneIcon[info.icon];
        else b.textContent=info.title.split(":")[0];
        b.disabled=info.disabled;
        b.onclick=()=>action("queue",{index,button,expected:item});
        row.append(b);
      });
      list.append(row);
    });
  }
  function renderImages(images){
    const hash=JSON.stringify(images.map(i=>i.id));
    if(hash===lastImages)return;
    lastImages=hash;
    $("images").hidden=!images.length;
    $("images").replaceChildren(...images.map(item=>{
      const img=new Image(),b=document.createElement("button");
      img.alt=item.title;img.src=item.thumbnail;
      hint(b,t("Remove image")+" · "+item.title);
      const tile=document.createElement("span"),view=document.createElement("button");
      hint(view,t("Preview attachment")+" · "+item.title);
      view.append(img);
      view.onclick=()=>action("preview",{image:item.id});
      tile.append(view,b);
      b.innerHTML=paneIcon.close;
      b.onclick=()=>action("remove",{image:item.id});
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
      $("preview").close();
    }
    state=next;
    generation=msg.generation;
    revision=next.revision||0;
    pinned=!!msg.pinned;
    const info=state.info||{};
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
    $("choices").hidden=!state.command;
    const hash=JSON.stringify(state.choices);
    if(hash!==lastChoices){
      lastChoices=hash;
      $("choices").replaceChildren(new Option(t("Select command or skill"),""));
      for(const c of state.choices||[])$("choices").add(new Option(c.group+" · "+c.label,c.value));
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
  editor.onkeydown=e=>{
    if(e.key!=="Enter" || composing || e.isComposing || e.keyCode===229)return;
    if(e.ctrlKey || state.shell)e.preventDefault();
    if(e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat)$("send").click();
  };
  $("choices").onchange=()=>{
    if($("choices").value){editor.value=$("choices").value;edit();editor.focus();}
    $("choices").value="";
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
    $("time").hidden=true;$("insert").hidden=false;
    editor.focus();controls();
  };
  for(const id of ["insert","send"])$(id).onclick=()=>{
    const due=$("time").hidden ? null : new Date($("due").value).getTime();
    if(due!==null && (!Number.isFinite(due)||due<=Date.now()))return displayError("현재 이후의 예약 시각을 선택하세요.");
    action(id,{text:editor.value,command:!!state.command,due});
  };
  $("pin").onclick=()=>bridge("pin",{generation,value:!pinned}).catch(displayError);
  $("preview").onclose=()=>{$("previewImage").removeAttribute("src");editor.focus();};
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
    if(e.key==="Escape" && !$("preview").open && !$("menu").matches(":popover-open") && !composing && !e.isComposing){
      e.preventDefault();void hide();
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
