"use strict";

window.imageMarkup = (() => {
  const t = key => window.wincmuxI18n.t(key);
  const tools = {
    pen: "Pen", marker: "Highlighter", box: "Rectangle", oval: "Ellipse",
    arrow: "Arrow", check: "Check mark", number: "Number", symbol: "Symbol / text"
  };
  const stamps = new Set(["check", "number", "symbol"]);
  const paths = {
    pen:"M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1zM14 6l4 4",
    marker:"m5 14 10-11 6 6-11 10zM7 16l-4 4h6l1-1M14 21h7",
    box:"M4 5h16v14H4z",
    oval:"M21 12a9 7 0 1 1-18 0 9 7 0 1 1 18 0",
    arrow:"M5 19 19 5M7 5h12v12",
    check:"m4 12 5 5L20 6",
    number:"M10 3 6 21M18 3l-4 18M4 9h17M3 15h17",
    symbol:"M4 7V4h16v3M12 4v16M8 20h8",
    close:"m6 6 12 12M6 18 18 6",
    crop:"M9 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M9 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0M8.5 8.6 21 20M8.5 15.4 21 4",
    compress:"M3 3l6 6M4 9h5V4M21 21l-6-6M20 15h-5v5M21 3l-6 6M20 9h-5V4M3 21l6-6M4 15h5v5",
    trash:"M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7",
    back:"M4 11h10a6 6 0 0 1 0 12M9 6l-5 5 5 5",
    forward:"M20 11H10a6 6 0 0 0 0 12M15 6l5 5-5 5",
    save:"M5 3h12l4 4v14H3V3zM8 3v6h8V3M8 21v-8h8v8"
  };
  function decorate(el, key, name, compact=false) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    const path = document.createElementNS(svg.namespaceURI,"path");
    path.setAttribute("d",paths[key]);
    svg.setAttribute("viewBox","0 0 24 24");
    svg.setAttribute("aria-hidden","true");
    svg.append(path);
    el.title=t(name);
    el.setAttribute("aria-label",el.title);
    el.replaceChildren(svg);
    if (!compact) {
      const caption=document.createElement("span");
      caption.textContent=el.title;
      el.append(caption);
    }
  }
  function header(dialog, title, draw, close) {
    const row=document.createElement("header");
    row.className="image-preview-head";
    const info=document.createElement("section");
    const date=document.createElement("small");
    title.dataset.i18nIgnore="";
    info.append(title,date);
    close.classList.add("image-preview-close");
    decorate(close,"close","Close",true);
    close.onclick=()=>dialog.close();
    row.append(info);
    for (const [action,caption] of [["crop","Crop"],["compress","Compress"]]) {
      const control=button(caption,()=>draw.onresizeImage?.(action));
      control.className="image-"+action;
      decorate(control,action,caption);
      row.append(control);
    }
    row.append(draw,close);
    dialog.prepend(row);
    return (name,stamp)=>{
      title.textContent=name;
      title.title=stamp ? name+" · "+stamp : name;
      date.title=stamp || "";
      const prefix=document.createElement("span");
      prefix.textContent=t("Uploaded");
      date.replaceChildren(...(stamp ? [prefix," "+stamp] : []));
      date.hidden=!stamp;
    };
  }
  function paint(ctx, mark) {
    const { tool, points, size, color, text } = mark;
    const [x, y] = points[0];
    const [u, v] = points.at(-1);
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = size;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.beginPath();
    if (tool === "box") {
      ctx.strokeRect(x, y, u - x, v - y);
    } else if (tool === "oval") {
      ctx.ellipse((x+u)/2, (y+v)/2, Math.abs(u-x)/2, Math.abs(v-y)/2, 0, 0, Math.PI*2);
      ctx.stroke();
    } else if (tool === "arrow") {
      const angle = Math.atan2(v-y, u-x);
      const length = Math.min(size*5, Math.hypot(v-y, u-x)*0.5);
      ctx.moveTo(x,y);
      ctx.lineTo(u,v);
      for (const a of [angle-0.55, angle+0.55]) {
        ctx.moveTo(u,v);
        ctx.lineTo(u-length*Math.cos(a), v-length*Math.sin(a));
      }
      ctx.stroke();
    } else if (tool === "check") {
      ctx.moveTo(u-size*3,v);
      ctx.lineTo(u-size,v+size*2);
      ctx.lineTo(u+size*3,v-size*3);
      ctx.stroke();
    } else if (tool === "number" || tool === "symbol") {
      const badge = tool === "number";
      if (badge) {
        ctx.arc(u,v,4*size,0,Math.PI*2);
        ctx.fill();
        const [r,g,b] = color.match(/\w\w/g).map(n => parseInt(n,16));
        ctx.fillStyle = r*0.299+g*0.587+b*0.114 > 150 ? "#12151a" : "#ffffff";
      }
      ctx.font = "bold "+size*(badge?5:7)+"px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text,u,v,badge ? 6.5*size : ctx.canvas.width);
    } else {
      if (tool === "marker") {
        ctx.globalAlpha = 0.38;
        ctx.lineWidth *= 5;
      }
      ctx.moveTo(x,y);
      for (const p of points) ctx.lineTo(...p);
      ctx.stroke();
    }
    ctx.restore();
  }

  function button(label, click) {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = t(label);
    el.onclick = click;
    return el;
  }

  function open(url, title, commit, pending = false) {
    const dialog = document.createElement("dialog");
    dialog.className = "image-markup";
    dialog.setAttribute("aria-label", t("Draw on image"));
    const bar = document.createElement("section");
    const stage = document.createElement("section");
    const foot = document.createElement("section");
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const source = new Image();
    const marks = [], redo = [];
    let tool, active, pointer, busy = false, ready = false;
    const color = document.createElement("input");
    color.type = "color";
    color.value = "#ef293f";
    color.setAttribute("aria-label",t("Ink color"));
    color.title=t("Ink color");
    const width = document.createElement("input");
    width.type = "range";
    width.min = 1;
    width.max = 12;
    width.value = 4;
    width.title = t("Line width");
    width.setAttribute("aria-label",width.title);
    const label = document.createElement("input");
    label.type = "text";
    label.maxLength = 40;
    label.value = "★";
    label.setAttribute("aria-label", t("Symbol / text"));
    const status = document.createElement("span");
    status.className="markup-status";
    status.setAttribute("role","status");
    function select(name) {
      tool = name;
      for (const el of bar.querySelectorAll("[data-tool]")) {
        el.setAttribute("aria-pressed", String(el.dataset.tool === tool));
      }
      label.hidden = tool !== "symbol";
      if (!label.hidden) {
        if(properties.popover)properties.showPopover({source:adjust});
        label.focus();
        label.select();
      }
      status.textContent = t(stamps.has(tool) ? "Click to place" : "Drag to draw");
      status.setAttribute("role","status");
    }
    for (const [name,key] of Object.entries(tools)) {
      const el = button(key, () => select(name));
      el.dataset.tool = name;
      decorate(el,name,key);
      bar.append(el);
    }
    const back = button("Undo",()=>move(marks,redo));
    const forward = button("Redo",()=>move(redo,marks));
    const cancel = button("Cancel",()=>dialog.close());
    const save = button(pending?"Apply":"Save copy",finish);
    save.className = "markup-save";
    decorate(back,"back","Undo",true);
    decorate(forward,"forward","Redo",true);
    decorate(save,"save",pending?"Apply":"Save copy");
    const properties=document.createElement("div");
    properties.className="markup-properties";
    const value=document.createElement("output");
    width.oninput=()=>{value.textContent=width.value+" px";};
    width.oninput();
    properties.append(color,width,value,label);
    const adjust=button("Settings");
    adjust.className="markup-adjust";
    const adjustLabel=t("Ink color")+" · "+t("Line width")+" · "+t("Symbol / text");
    adjust.title=adjustLabel;
    adjust.setAttribute("aria-label",adjustLabel);
    adjust.replaceChildren(document.createElement("i"));
    const swatch=()=>{adjust.firstChild.style.background=color.value;};
    swatch();
    color.addEventListener("input",swatch);
    bar.append(properties);
    const compact=matchMedia("(max-height: 265px)");
    function arrange(){
      if(compact.matches){
        properties.before(adjust);
        properties.popover="auto";
        adjust.popoverTargetElement=properties;
      }else{
        properties.removeAttribute("popover");
        adjust.popoverTargetElement=null;
        adjust.remove();
      }
    }
    arrange();
    compact.addEventListener("change",arrange);
    dialog.addEventListener("close",()=>compact.removeEventListener("change",arrange),{once:true});
    stage.append(canvas);
    foot.append(back,forward,status,cancel,save);
    dialog.append(bar,stage,foot);
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.showModal();
    select("pen");
    function move(from,to) {
      if (busy || active || !from.length) return;
      to.push(from.pop());
      refresh();
    }
    dialog.onkeydown = event => {
      if (event.target === label || !(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (!["z","y"].includes(key)) return;
      event.preventDefault();
      if (key === "y" || event.shiftKey) forward.click();
      else back.click();
    };
    function render(context) {
      context.clearRect(0,0,context.canvas.width,context.canvas.height);
      context.drawImage(source,0,0,context.canvas.width,context.canvas.height);
      context.save();
      context.scale(context.canvas.width/canvas.width,context.canvas.height/canvas.height);
      for (const mark of marks) paint(context,mark);
      if (active) paint(context,active);
      context.restore();
    }
    function refresh() {
      back.disabled = !marks.length || busy;
      forward.disabled = !redo.length || busy;
      save.disabled = !marks.length || busy;
      cancel.disabled = busy;
      bar.inert = busy;
      if (ready) render(ctx);
    }
    refresh();
    source.onload = () => {
      const ratio = Math.min(1,2048/Math.max(source.naturalWidth,source.naturalHeight));
      canvas.width = Math.max(1,Math.round(source.naturalWidth*ratio));
      canvas.height = Math.max(1,Math.round(source.naturalHeight*ratio));
      const fit = () => {
        canvas.style.width = Math.min(stage.clientWidth, stage.clientHeight*canvas.width/canvas.height)+"px";
      };
      const observer = new ResizeObserver(fit);
      observer.observe(stage);
      dialog.addEventListener("close",()=>observer.disconnect(),{once:true});
      fit();
      ready = true;
      refresh();
    };
    source.onerror = () => { status.setAttribute("role","alert"); status.textContent = t("Could not read the image."); };
    source.src = url;

    function point(event) {
      const rect = canvas.getBoundingClientRect();
      return [[event.clientX-rect.left,rect.width,canvas.width],
              [event.clientY-rect.top,rect.height,canvas.height]]
        .map(([value,span,max])=>Math.min(max,Math.max(0,value*max/span)));
    }
    canvas.onpointerdown = event => {
      if (!ready || busy || active || event.button !== 0) return;
      if (tool === "symbol" && !label.value.trim()) return label.focus();
      pointer = event.pointerId;
      canvas.setPointerCapture(pointer);
      const size = Number(width.value)*canvas.width/canvas.getBoundingClientRect().width;
      const text = tool === "number" ? String(1+marks.filter(m=>m.tool==="number").length) : label.value;
      active = { tool, color: color.value, size, text, points:[point(event)] };
      render(ctx);
    };
    function extend(event) {
      if (active.tool === "pen" || active.tool === "marker") active.points.push(point(event));
      else active.points[1] = point(event);
    }
    canvas.onpointermove = event => {
      if (!active || pointer !== event.pointerId) return;
      extend(event);
      render(ctx);
    };
    canvas.onpointerup = event => {
      if (!active || pointer !== event.pointerId) return;
      extend(event);
      marks.push(active);
      redo.length = 0;
      active = null;
      refresh();
    };
    canvas.onlostpointercapture = event => {
      if (active && pointer === event.pointerId) { active = null; refresh(); }
    };
    async function finish() {
      if (active || busy || !marks.length) return;
      busy = true;
      status.textContent = t("Saving images…");
      refresh();
      try {
        const output = document.createElement("canvas");
        output.width = source.naturalWidth;
        output.height = source.naturalHeight;
        if (output.width*output.height > 33554432) throw Error(t("Image too large to edit."));
        render(output.getContext("2d"));
        const blob = await new Promise(resolve => output.toBlob(resolve,"image/png"));
        if (!blob) throw Error(t("Could not read the image."));
        const name = title.replace(/\.(png|jpg|jpeg|webp|gif)$/i,"")+"-marked.png";
        const file = new File([blob],name,{type:blob.type});
        const image = await workspaceImages.readFile(file);
        await commit({...image,width:output.width,height:output.height});
        dialog.close();
      } catch (err) {
        status.setAttribute("role","alert");
        status.textContent = err.message;
        busy = false;
        refresh();
      }
    }
  }
  return { open, header, decorate, button: click => {
    const el = button("Draw on image",click);
    el.className = "markup-open";
    decorate(el,"pen","Draw on image");
    return el;
  }};
})();
