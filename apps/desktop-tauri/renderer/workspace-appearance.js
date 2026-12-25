(() => {
  "use strict";
  const prefix = "wincmux.workspaceAppearance.v1.";
  const globalKey = prefix+"global";
  const initial = {style:"classic",color:"#9ab9df",strength:15,radius:7,weight:600,folder:"auto"};
  const styles = {classic:"Blue fill and bar",A:"Soft fill",B:"Short bar",C:"Check mark",D:"Dot and fade",E:"Thin outline",
    F:"Underline",G:"Folder highlight",H:"Name highlight",I:"Light fill"};
  const palette = ["#9ab9df","#76e1c1","#bbabff","#ffbd78","#75cfff","#ff9baf","#e4e9f1","#98adff","#facf56","#aede76"];
  const presetColor = {classic:0,A:0,B:4,C:1,D:1,E:2,F:3,G:4,H:5,I:6};
  const colorPattern = /^#[0-9a-f]{6}$/i;
  const t = key => window.wincmuxI18n.t(key);
  const node = (tag,cls,text) => {
    const item=document.createElement(tag);
    item.className=cls;
    if (text) item.textContent=text;
    return item;
  };
  function read(key) {
    try {
      const p=JSON.parse(localStorage.getItem(key));
      if (p && (Object.hasOwn(styles,p.style) || p.style==="classic") && colorPattern.test(p.color) &&
        [400,500,600,700].includes(p.weight) && ["auto",true,false].includes(p.folder) &&
        Number.isInteger(p.radius) && p.radius>=0 && p.radius<=12 &&
        Number.isInteger(p.strength) && p.strength>=4 && p.strength<=35) return p;
    } catch { /* Ignore a damaged preference. */ }
    return null;
  }
  function paint(row,p) {
    row.dataset.look=p.style;
    row.toggleAttribute("data-custom-classic",p.style==="classic" && (p.color!==initial.color || p.strength!==initial.strength || p.radius!==initial.radius));
    row.dataset.folders=p.folder;
    const style=row.style;
    style.setProperty("--wa-color",p.color);
    style.setProperty("--wa-strength",p.strength+"%");
    style.setProperty("--wa-radius",p.radius+"px");
    style.setProperty("--wa-weight",p.weight);
    const rgb=p.color.slice(1).match(/../g).map(c=>parseInt(c,16)/255);
    const luminance=rgb.reduce((sum,n,i)=>sum+[.2126,.7152,.0722][i]*Math.pow(n,2.2),0);
    style.setProperty("--wa-ink",luminance<.35?"#ffffff":p.color);
    style.setProperty("--wa-light",luminance<.35?"#c6cedb":p.color);
  }
  let localSelection;
  const rows=()=>Array.from(document.querySelectorAll("[data-appearance-key]"));
  function refresh() {
    const base=read(globalKey) || initial;
    for (const row of rows()) paint(row,read(row.dataset.appearanceKey) || base);
  }
  function bind(row,identity,line,name) {
    row.dataset.appearanceKey=prefix+JSON.stringify(identity);
    row.classList.add("wa-row");
    name.classList.add("wa-name");
    if (identity[0]==="local") {
      const folder=node("span","wa-folder");
      folder.innerHTML=paneIcon.folder;
      line.append(folder);
    } else {
      line.querySelector("svg")?.classList.add("wa-folder");
    }
    paint(row,read(row.dataset.appearanceKey) || read(globalKey) || initial);
  }
  window.wincmuxAppearance={bind,localSelection:value=>{localSelection=value;}};
  window.addEventListener("storage",e=>{if (!e.key || e.key.startsWith(prefix)) refresh();});
  const buttons=new Map();
  let page,scope,preview,form,workspace,override,reset,feedback,controls,fields,hex,swatches;
  let draft;
  function draw() {
    const folders=draft.folder==="auto" ? !!document.getElementById("environmentTabs") : draft.folder;
    paint(preview,{...draft,folder:folders});
    for (const [id,b] of buttons) {
      b.setAttribute("aria-pressed",String(draft.style===id));
      const chosen = draft.style===id;
      paint(b.querySelector(".wa-row"),{...draft,style:id,
        color:chosen ? draft.color : palette[presetColor[id]],
        folder:chosen ? folders : id==="G"});
    }
    for (const b of swatches.children) b.setAttribute("aria-pressed",String(b.value===draft.color));
    controls.color.value=draft.color;
    hex.value=draft.color.toUpperCase();
    for (const prop of ["radius","strength","weight"]) controls[prop].value=draft[prop];
    controls.folder.checked=folders;
    page.querySelector(".wa-strength").value=draft.strength+"%";
    page.querySelector(".wa-radius").value=draft.radius+"px";
    feedback.textContent="";
  }
  function load() {
    const personal=scope.value==="current";
    const saved=workspace && read(workspace.key);
    draft={...((personal && saved) || read(globalKey) || initial)};
    delete form.dataset.custom;
    delete form.dataset.customFolder;
    override.hidden=!personal;
    override.querySelector("input").checked=!!saved;
    fields.disabled=personal && !saved;
    reset.hidden=personal;
    draw();
    if (saved && !personal) feedback.textContent=t("Custom appearance is active for this workspace.");
  }
  function open() {
    const active=rows().find(row=>row.matches(".active,.environment-tab:has(>button:first-child[aria-pressed=true])"));
    const local=localSelection?.();
    workspace=local ? {key:prefix+JSON.stringify(["local",local.id]),name:local.name} :
      active && {key:active.dataset.appearanceKey,name:active.querySelector(".wa-name").textContent};
    scope.options[1].disabled=!workspace;
    scope.value="global";
    preview.querySelector(".wa-text").textContent=workspace?.name || "WinCMux";
    load();
  }
  function build(container) {
    page=container;
    form=node("form","wa-form");
    form.innerHTML=`
      <div class="wa-scope"><label for="waScope">Appearance scope</label>
      <select id="waScope"><option value="global">All workspaces</option><option value="current">Current workspace only</option></select></div>
      <label class="wa-override"><input type="checkbox">Customize this workspace</label>
      <div class="wa-preview" aria-label="Workspace preview"></div>
      <fieldset><legend>Selection style</legend><div class="wa-options"></div>
      <div class="wa-colors"><label for="waColor">Accent color</label><div class="wa-swatches"></div>
      <input id="waColor" name="color" type="color" aria-label="Custom color">
      <input name="hex" aria-label="Color code" type="text" spellcheck="false" maxlength="7" size="7" required pattern="#?[A-Fa-f0-9]{6}"></div>
      <div class="wa-fields">
      <label>Highlight strength<input name="strength" type="range" min="4" max="35"><output class="wa-strength"></output></label>
      <label>Corner radius<input name="radius" type="range" min="0" max="12"><output class="wa-radius"></output></label>
      <label>Selected font weight<select name="weight"><option value="400">Regular weight</option><option value="500">Medium weight</option><option value="600">Semibold</option><option value="700">Bold weight</option></select></label>
      <label><input type="checkbox" name="folder">Show folder icons</label>
      </div></fieldset>
      <div class="wa-feedback" role="status"></div>
      <div class="wa-actions"><button type="button" class="wa-reset">Restore appearance</button><button type="submit">Save appearance</button></div>`;
    page.append(form);
    scope=form.querySelector("#waScope");
    override=form.querySelector(".wa-override");
    reset=form.querySelector(".wa-reset");
    feedback=form.querySelector(".wa-feedback");
    controls=form.elements;
    fields=form.querySelector("fieldset");
    hex=form.elements.namedItem("hex");
    swatches=form.querySelector(".wa-swatches");
    function sample() {
      const row=node("div","wa-row wa-sample active");
      row.innerHTML='<span class="wa-folder">'+paneIcon.folder+'</span><span class="wa-name"><span class="wa-text" data-i18n-ignore>WinCMux</span></span>';
      return row;
    }
    preview=sample();
    preview.insertAdjacentHTML("beforeend",paneIcon.more);
    form.querySelector(".wa-preview").append(preview);
    for (const [id,name] of Object.entries(styles)) {
      const b=node("button","wa-option");
      b.type="button"; b.value=id; b.title=name;
      b.append(node("b","",id==="classic"?"Default":id),node("span","wa-style-name",name),sample());
      b.onclick=()=>{
        if (id==="classic") {
          draft={...initial};
          delete form.dataset.custom;
          delete form.dataset.customFolder;
        } else {
          if (!form.dataset.customFolder) draft.folder=id==="G";
          draft.style=id;
          if (!form.dataset.custom) draft.color=palette[presetColor[id]];
        }
        draw();
      };
      buttons.set(id,b);
      form.querySelector(".wa-options").append(b);
    }
    function pick(value) {draft.color=value.toLowerCase();form.dataset.custom="true";draw();}
    for (const color of palette) {
      const b=node("button","wa-swatch");
      b.type="button";b.title=b.value=color;b.setAttribute("aria-label",color);
      b.style.setProperty("--swatch",color);
      b.onclick=()=>pick(color);
      swatches.append(b);
    }
    scope.onchange=load;
    override.onchange=()=>{
      fields.disabled=!override.querySelector("input").checked;
      if (fields.disabled) draft={...(read(globalKey)||initial)};
      draw();
    };
    controls.color.oninput=()=>pick(controls.color.value);
    hex.oninput=()=>{
      const value=hex.value.startsWith("#")?hex.value:"#"+hex.value;
      if (colorPattern.test(value)) pick(value);
      else feedback.textContent=t("Enter a six-digit HEX color.");
    };
    for (const prop of ["radius","strength","weight"]) controls[prop].oninput=()=>{draft[prop]=Number(controls[prop].value);draw();};
    controls.folder.onchange=()=>{form.dataset.customFolder="true";draft.folder=controls.folder.checked;draw();};
    reset.onclick=()=>buttons.get("classic").click();
    form.onsubmit=event=>{
      event.preventDefault();
      const key=scope.value==="current"?workspace.key:globalKey;
      try {
        if (fields.disabled || JSON.stringify(draft)===JSON.stringify(initial) && key===globalKey) localStorage.removeItem(key);
        else localStorage.setItem(key,JSON.stringify(draft));
        refresh();
        feedback.textContent=t("Appearance saved");
        if (key===globalKey && workspace && read(workspace.key)) feedback.textContent+=" "+t("Custom appearance is active for this workspace.");
      } catch {feedback.textContent=t("Could not save appearance.");}
    };
  }
  window.wincmuxSettings.register({id:"appearance",label:"Workspace appearance",icon:"folder",build,open});
})();
