const assert = require("node:assert/strict");
const { until } = require("./benchmark.cjs");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async function annotate(page, mode) {
  const ev = script => page.eval(script);
  async function capture(label){
    const dir=process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
    if(!dir)return;
    const shot=await page.request("Page.captureScreenshot",{format:"png",fromSurface:true});
    fs.writeFileSync(path.join(dir,mode+"-"+label+".png"),Buffer.from(shot.data,"base64"));
  }
  async function checkLayout(selector,label){
    const issues=await ev(`(()=>{
      const dialog=document.querySelector('${selector}');
      const controls=[...dialog.querySelectorAll("button,input:not([hidden])")];
      const rects=controls.map(el=>el.getBoundingClientRect());
      const errors=[];
      if(dialog.scrollWidth>dialog.clientWidth+1)errors.push("overflow");
      rects.forEach((r,i)=>{
        if(r.width<24||r.height<24||r.left<0||r.top<0||r.right>innerWidth+1||r.bottom>innerHeight+1)errors.push("bounds "+i+" "+controls[i].outerHTML.slice(0,90)+" "+r.width+"x"+r.height);
        if(rects.slice(i+1).some(b=>r.left<b.right && b.left<r.right && r.top<b.bottom && b.top<r.bottom))errors.push("overlap "+i);
      });
      if(dialog.querySelector(".image-preview-head")){
        const edits=[...dialog.querySelectorAll(".image-preview-head button")];
        if(edits.length!==4 || !edits[0].matches(".image-crop") || !edits[1].matches(".image-compress"))errors.push("crop and compress order");
        if(edits.some(b=>!b.title || !b.getAttribute("aria-label") || !b.querySelector("svg")))errors.push("missing label or icon");
        if(edits[0].querySelector("path").getAttribute("d")===edits[1].querySelector("path").getAttribute("d"))errors.push("duplicate icons");
        const draw=dialog.querySelector(".markup-open").getBoundingClientRect();
        const close=dialog.querySelector(".image-preview-close").getBoundingClientRect();
        if(close.left<draw.right||Math.abs(close.top-draw.top)>1)errors.push("header");
      }
      return errors;
    })()`);
    await capture(label);
    assert.deepEqual(issues,[],label+JSON.stringify(issues));
  }
  async function narrow(selector,label) {
    if(mode!=="local")return;
    const hidden=async()=>assert.ok(await ev(`(async()=>{
      const win=window.__TAURI__.window.getCurrentWindow();
      const size=await win.innerSize();
      return !await win.isVisible() && Math.abs(innerWidth*devicePixelRatio-size.width)<=1 && Math.abs(innerHeight*devicePixelRatio-size.height)<=1;
    })()`));
    await hidden();
    try {
      await page.request("Emulation.setDeviceMetricsOverride",{width:320,height:640,deviceScaleFactor:1,mobile:false});
      await until(()=>ev('innerWidth===320 && innerHeight===640'),label+' viewport');
      await checkLayout(selector,label+"-320");
    } finally {
      await page.request("Emulation.clearDeviceMetricsOverride");
      await hidden();
    }
  }
  const preview="dialog[open]:has(> .image-preview-head)";
  await checkLayout(preview,"preview");
  const bilingual=require("./image-language-ui.cjs");
  await bilingual(page,preview,["Crop","Compress","Draw on image","Close"],async()=>{
    await checkLayout(preview,"preview-en");
    await narrow(preview,"preview-en");
  });
  await narrow(preview,"preview");
  if(mode.endsWith("-library") || mode.endsWith("-paste")){
    for(const action of ["crop","compress"]){
      await ev(`document.querySelector(".asset-zoom[open] .image-${action}").click()`);
      await until(()=>ev(`document.querySelector(".image-size-dialog[open]")?.dataset.mode==="${action}" && !document.querySelector(".image-size-dialog[open] .size-apply").disabled`),mode+" "+action);
      await ev('document.querySelector(".image-size-dialog[open] .size-actions button").click()');
      await until(()=>ev('!document.querySelector(".image-size-dialog")'),mode+" cancel "+action);
      await ev(`document.querySelector("${mode.endsWith("-library")?"#inputAssetViewer img":"#inputAssetImagePreviewImg"}").click()`);
    }
  }
  await ev(`document.querySelector('dialog[open] .markup-open').click();
    window.ink=s=>document.querySelector('.image-markup '+s);
    window.pixels=()=>ink('canvas').toDataURL().split(',')[1]`);
  await until(()=>ev("ink('canvas')?.width===480"),mode+" editor");
  await narrow(".image-markup","editor");
  await until(()=>ev('Math.abs(ink("canvas").getBoundingClientRect().width-Math.min(ink("canvas").parentElement.clientWidth,ink("canvas").parentElement.clientHeight*1.6))<2'),mode+" fit");
  const original = await ev("pixels()");
  const draw = async (name,x,y,u=x,v=y) => {
    const rect = await ev(`(async()=>{
      ink('[data-tool=${name}]').click();
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      return ink('canvas').getBoundingClientRect().toJSON()
    })()`);
    const mouse = (type,px,py)=>page.request("Input.dispatchMouseEvent", {
      type,x:rect.left+px*rect.width/480,y:rect.top+py*rect.height/300,
      button:"left",buttons:type==="mouseReleased"?0:1,clickCount:1
    });
    const prev = await ev("pixels()");
    await mouse("mousePressed",x,y);
    await mouse("mouseMoved",u,v);
    await mouse("mouseReleased",u,v);
    assert.ok(prev!==await ev("pixels()"),name+" changed the canvas");
  };
  await draw("box",94,131,158,279);
  await draw("oval",310,113,392,289);
  await draw("pen",24,69,155,69);
  await draw("marker",34,42,148,42);
  await draw("arrow",270,57,160,123);
  await draw("check",349,95);
  await draw("number",105,113);
  await draw("number",393,106);
  await draw("symbol",428,57);
  await ev(`ink('input[type=text]').focus();ink('input[type=text]').select();ink('input[type=color]').value='#2445ab';ink('input[type=range]').value='7'`);
  await page.request("Input.imeSetComposition",{text:"여기",selectionStart:2,selectionEnd:2});
  await page.request("Input.insertText",{text:"여기"});
  await page.request("Input.insertText",{text:" Check"});
  await bilingual(page,".image-markup",["Pen","Rectangle","Symbol / text"]);
  assert.equal(await ev("ink('input[type=text]').value"),"여기 Check");
  await draw("symbol",235,130);
  const edited = await ev("pixels()");
  assert.ok(edited!==original);
  await ev("ink('section:last-child button').click()");
  assert.ok(edited!==await ev("pixels()"));
  await ev("ink('section:last-child button:nth-child(2)').click()");
  assert.ok(edited===await ev("pixels()"));
  await checkLayout(".image-markup","markup");
  await ev("ink('.markup-save').click()");
  await until(async()=>{
    const message=await ev("ink('.markup-status')?.textContent");
    if(message && !/저장|Saving/.test(message)) throw Error(message);
    return !await ev("!!document.querySelector('.image-markup[open]')");
  },mode+" save edited image");
  console.log(mode+" eight markup tools, undo/redo, save passed");
  return edited;
};
