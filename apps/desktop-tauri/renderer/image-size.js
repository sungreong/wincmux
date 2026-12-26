"use strict";

window.imageSize = (() => {
  const t = key => window.wincmuxI18n.t(key);
  const units = n => n < 1024 ? n+" B" : n < 1048576 ? (n/1024).toFixed(1)+" KB" : (n/1048576).toFixed(2)+" MB";
  const describe = (w,h,n) => w+" × "+h+" px · "+units(n);
  function node(tag,text,cls) {
    const el=document.createElement(tag);
    if (text) el.textContent=text;
    if (cls) el.className=cls;
    if (tag==="button") el.type="button";
    return el;
  }
  function modal(name,cls) {
    const dialog=node("dialog",null,cls);
    dialog.setAttribute("aria-label",t(name));
    dialog.append(node("h2",t(name)));
    document.body.append(dialog);
    dialog.addEventListener("close",()=>dialog.remove(),{once:true});
    return dialog;
  }
  function confirmDelete(title,message,label="Delete") {
    const dialog=modal("Confirm deletion","asset-confirm");
    const name=node("strong",title);
    name.dataset.i18nIgnore="";
    const cancel=node("button",t("Cancel"));
    const ok=node("button",t(label),"confirm-delete");
    const actions=node("section");
    cancel.autofocus=true;
    dialog.addEventListener("pointerdown", event => event.stopPropagation());
    dialog.addEventListener("keydown", event => event.stopPropagation());
    cancel.onclick=()=>dialog.close();
    ok.onclick=()=>dialog.close("delete");
    actions.append(cancel,ok);
    dialog.append(name,node("p",t(message)),actions);
    return new Promise(resolve=>{
      dialog.onclose=()=>resolve(dialog.returnValue==="delete");
      dialog.showModal();
    });
  }
  async function decode(url) {
    const img=new Image();
    img.src=url;
    await img.decode();
    return img;
  }
  function encode(img,box,divisor,quality) {
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(box.w/divisor));
    canvas.height=Math.max(1,Math.round(box.h/divisor));
    if(canvas.width*canvas.height>33554432)throw Error(t("Image too large to edit."));
    const ctx=canvas.getContext("2d");
    ctx.imageSmoothingQuality="high";
    ctx.drawImage(img,box.x,box.y,box.w,box.h,0,0,canvas.width,canvas.height);
    const type=quality==="png"?"image/png":"image/webp";
    return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
      if (!blob) return reject(Error(t("Could not read the image.")));
      resolve({blob,width:canvas.width,height:canvas.height});
      canvas.width=0;
    },type,Number(quality)/100));
  }
  function open(action,url,title,commit,pending=false,batch=null) {
    const cropping=action==="crop";
    const dialog=modal(cropping?"Crop":"Compress","image-size-dialog");
    dialog.dataset.mode=action;
    const bar=node("section",null,"size-tools");
    const stage=node("section",null,"size-stage");
    const wrap=node("div",null,"crop-wrap");
    const img=new Image();
    img.alt=title;
    img.draggable=false;
    const box=node("div",null,"crop-box");
    const reset=node("button",t("Reset crop"),"crop-reset");
    const scale=node("select");
    scale.setAttribute("aria-label",t("Scale"));
    for(const n of [1,2,3,4,8]) scale.add(new Option(n===1?"100%":"1/"+n+" · "+(100/n).toFixed(n===3||n===8?1:0)+"%",n));
    const quality=node("select");
    quality.setAttribute("aria-label",t("Format / quality"));
    for (const q of [90,80,65]) quality.add(new Option("WebP · "+q+"%",q));
    quality.add(new Option("PNG","png"));
    if(cropping)quality.value="png";
    const all=node("input");
    all.type="checkbox";
    const scope=node("label");
    scope.append(all,t("All attachments")," ("+(batch?.length||1)+")");
    scope.hidden=!batch?.length || batch.length<2;
    const hint=node("p",t(cropping ? "Drag on the image to crop. Copies are saved as still images." : "Choose a scale and quality. Copies are saved as still images."));
    const coordinates=node("details",null,"crop-coordinates");
    coordinates.append(node("summary",t("Crop coordinates")));
    const fields={};
    for(const [key,caption] of Object.entries({x:"X",y:"Y",w:"Width",h:"Height"})){
      const input=node("input");
      fields[key]=input;
      input.type="number";
      input.min=key==="x"||key==="y"?0:1;
      input.onchange=()=>{
        if(!img.naturalWidth||all.checked)return;
        const value=(k,max)=>Math.max(+fields[k].min,Math.min(max,Math.round(Number(fields[k].value))));
        const x=value("x",img.naturalWidth-1),y=value("y",img.naturalHeight-1);
        crop={x,y,w:value("w",img.naturalWidth-x),h:value("h",img.naturalHeight-y)};
        paint();
        update();
      };
      coordinates.append(field(caption,input));
    }
    const stats=node("section",null,"size-stats");
    const before=node("span"),after=node("strong");
    const status=node("p");
    status.setAttribute("role","status");
    const cancel=node("button",t("Cancel"));
    const save=node("button",t(pending?"Apply":"Save copy"),"size-apply");
    const foot=node("section",null,"size-actions");
    const sourceBytes=Math.floor((url.length-url.indexOf(",")-1)*3/4)-(url.endsWith("==")?2:url.endsWith("=")?1:0);
    let crop, start, pointer, generation=0, busy=false, result;
    const bounds=()=>({x:0,y:0,w:img.naturalWidth,h:img.naturalHeight});
    function paint() {
      for(const [key,input] of Object.entries(fields))input.value=(crop||bounds())[key];
      box.hidden=!crop;
      reset.disabled=!crop;
      all.disabled=!!crop;
      if(!crop)return;
      box.style.left=(100*crop.x/img.naturalWidth)+"%";
      box.style.top=(100*crop.y/img.naturalHeight)+"%";
      box.style.width=(100*crop.w/img.naturalWidth)+"%";
      box.style.height=(100*crop.h/img.naturalHeight)+"%";
      status.replaceChildren(t("Selection")," "+crop.w+" × "+crop.h+" px");
    }
    async function update(){
      const id=++generation;
      save.disabled=true;
      result=null;
      if(!img.naturalWidth)return;
      const selected=crop||bounds();
      after.textContent="…";
      status.setAttribute("role","status");
      status.textContent="";
      try {
        const next=await encode(img,selected,Number(scale.value),quality.value);
        if(id!==generation || !dialog.open)return;
        result=next;
        after.textContent=describe(next.width,next.height,next.blob.size);
        const pct=Math.round(100*(1-next.blob.size/sourceBytes));
        status.replaceChildren();
        if(crop)status.append(t("Selection")," "+crop.w+" × "+crop.h+" px · ");
        status.append(t(pct<0 ? "Larger file" : "Size reduction"),(pct<0 ? " +" : " ")+Math.abs(pct)+"%");
        if(all.checked)status.textContent=t("Preview shows this image. Scale and quality apply to all.");
        if(next.blob.size>20*1024*1024)throw Error(t("The image exceeds 20 MiB."));
        save.disabled=false;
      }catch(e){ if(id===generation){status.setAttribute("role","alert");status.textContent=e.message;} }
    }
    function pos(e) {
      const r=img.getBoundingClientRect();
      const coord=(n,d,total)=>Math.max(0,Math.min(total,Math.round(total*n/d)));
      return {x:coord(e.clientX-r.left,r.width,img.naturalWidth),y:coord(e.clientY-r.top,r.height,img.naturalHeight)};
    }
    wrap.onpointerdown=e=>{
      if(!cropping||busy||start||!img.naturalWidth||e.button!==0)return;
      pointer=e.pointerId;
      wrap.setPointerCapture(pointer);
      start=pos(e);
      ++generation;
      save.disabled=true;
    };
    function select(e) {
      const end=pos(e);
      crop={x:Math.min(start.x,end.x),y:Math.min(start.y,end.y),w:Math.abs(end.x-start.x),h:Math.abs(end.y-start.y)};
      if(!crop.w||!crop.h)crop=null;
      paint();
    }
    wrap.onpointermove=e=>{if(start&&pointer===e.pointerId)select(e);};
    wrap.onpointerup=e=>{
      if(!start||pointer!==e.pointerId)return;
      select(e);
      start=null;
      update();
    };
    wrap.onlostpointercapture=()=>{if(start){start=null;crop=null;paint();update();}};
    reset.onclick=()=>{crop=null;paint();update();};
    scale.onchange=quality.onchange=()=>update();
    all.onchange=update;
    cancel.onclick=()=>dialog.close();
    dialog.oncancel=e=>{if(busy)e.preventDefault();};
    save.onclick=async()=>{
      if(!result||busy||start)return;
      busy=coordinates.inert=bar.inert=cancel.disabled=save.disabled=true;
      status.textContent=t("Saving images…");
      try {
        const items=all.checked ? batch : [{title}];
        const files=[];
        for(const item of items){
          let data=result;
          if(item.read){
            const other=await decode(await item.read());
            data=await encode(other,{x:0,y:0,w:other.naturalWidth,h:other.naturalHeight},Number(scale.value),quality.value);
          }
          const {blob,width,height}=data;
          if(blob.size>20*1024*1024)throw Error(t("The image exceeds 20 MiB."));
          const name=item.title.replace(/\.(png|jpe?g|webp|gif)$/i,"")+"-"+width+"x"+height+"."+blob.type.split("/")[1];
          files.push({file:new File([blob],name,{type:blob.type}),width,height});
        }
        const read=async ({file,width,height})=>({...await workspaceImages.readFile(file),width,height});
        if(all.checked)await commit(null,files.map(entry=>()=>read(entry)));
        else await commit(await read(files[0]));
        dialog.close();
      } catch(e) {
        status.setAttribute("role","alert");
        status.textContent=e.message;
        busy=coordinates.inert=bar.inert=cancel.disabled=save.disabled=false;
      }
    };
    function field(name,input) {
      const label=node("label",t(name));
      label.append(input);
      return label;
    }
    bar.append(field("Scale",scale),field("Format / quality",quality),cropping?reset:scope);
    wrap.append(img,box);
    stage.append(wrap);
    stats.append(before,node("span","→"),after);
    foot.append(status,cancel,save);
    const options=node("div");
    options.append(hint);
    if(cropping)options.append(coordinates);
    dialog.append(bar,options,stage,stats,foot);
    const compact=matchMedia("(max-height: 265px), (max-height: 420px) and (max-width: 500px)");
    const settings=node("div",null,"size-settings");
    const toggle=node("button",t("Settings"),"size-toggle");
    const close=node("button",t("Close"));
    close.onclick=()=>settings.hidePopover();
    settings.popover="auto";
    toggle.popoverTargetElement=settings;
    function arrange(){
      if(compact.matches){
        dialog.querySelector("h2").after(toggle,settings);
        settings.append(bar,options,close);
        options.prepend(before);
      }else{
        stage.before(bar,options);
        stats.prepend(before);
        toggle.remove();
        settings.remove();
      }
    }
    arrange();
    compact.addEventListener("change",arrange);
    dialog.addEventListener("close",()=>compact.removeEventListener("change",arrange),{once:true});
    save.disabled=true;
    paint();
    dialog.showModal();
    img.onload=()=>{
      before.textContent=describe(img.naturalWidth,img.naturalHeight,sourceBytes);
      const fit=()=>{wrap.style.width=Math.min(stage.clientWidth,stage.clientHeight*img.naturalWidth/img.naturalHeight)+"px";};
      const observer=new ResizeObserver(fit);
      observer.observe(stage);
      dialog.addEventListener("close",()=>observer.disconnect(),{once:true});
      fit();
      paint();
      update();
    };
    img.onerror=()=>{status.textContent=t("Could not read the image.");};
    img.src=url;
  }
  return { open, describe, confirmDelete };
})();
