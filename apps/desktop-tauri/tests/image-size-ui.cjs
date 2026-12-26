const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {until}=require("./benchmark.cjs");

module.exports=async(page,mode)=>{
  const ev=s=>page.eval(s);
  const local=mode==="local";
  const tiles=mode==="floating"?"#images img":".attachment-preview";
  await ev(`window.sizeEl=s=>document.querySelector(".image-size-dialog[open] "+s);
    window.previewEl=s=>document.querySelector('dialog[open]:has(> .image-preview-head) '+s);
    window.previewItem=n=>document.querySelectorAll('${tiles}')[n].click()`);
  const shot=async name=>{
    const dir=process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
    if(dir){
      const img=await page.request("Page.captureScreenshot",{format:"png",fromSurface:true});
      fs.writeFileSync(path.join(dir,mode+"-"+name+".png"),Buffer.from(img.data,"base64"));
    }
  };
  async function preview(n,w,h){
    await ev("previewItem("+n+")");
    await until(()=>ev(`previewEl("img")?.naturalWidth===${w} && previewEl("img")?.naturalHeight===${h}`),mode+" preview "+w);
    assert.ok(await ev(`previewEl(".image-preview-foot small").textContent.includes("${w} × ${h}")`));
  }
  const ready=()=>until(()=>ev('sizeEl(".size-apply")?.disabled===false'),mode+" resize preview");
  async function open(action){
    await ev(`previewEl(".image-${action}").click()`);
    await ready();
    await until(()=>ev("sizeEl('.crop-wrap img').clientWidth>0"),mode+" size image");
    assert.equal(await ev('document.querySelector(".image-size-dialog[open]").dataset.mode'),action);
    assert.equal(await ev('!!sizeEl(".crop-coordinates")'),action==="crop");
    assert.equal(await ev('!!sizeEl("input[type=checkbox]")'),action==="compress");
  }
  async function scale(n){
    await ev(`sizeEl("select").value="${n}";sizeEl("select").dispatchEvent(new Event("change"))`);
    await ready();
  }
  async function save(){
    await ev('sizeEl(".size-apply").click()');
    await until(()=>ev('!document.querySelector(".image-size-dialog[open]")'),mode+" save compressed",30000);
  }
  await preview(1,480,300);
  await open("crop");
  assert.equal(await ev('sizeEl("select:last-of-type").value'),"1");
  assert.equal(await ev('sizeEl("label:nth-child(2) select").value'),"png");
  await scale(2);
  const rect=await ev("sizeEl('.crop-wrap img').getBoundingClientRect().toJSON()");
  for(const [type,x,y] of [["mousePressed",40,20],["mouseMoved",440,280],["mouseReleased",440,280]]){
    await page.request("Input.dispatchMouseEvent",{type,x:rect.left+x*rect.width/480,y:rect.top+y*rect.height/300,
      button:"left",buttons:type==="mouseReleased"?0:1,clickCount:1});
  }
  await ready();
  assert.ok(await ev('sizeEl(".size-stats strong").textContent.startsWith("200 × 130 px")'));
  await shot("crop");
  const bilingual=require("./image-language-ui.cjs");
  await bilingual(page,".image-size-dialog[open]",["Selection","Crop","200 × 130"],()=>shot("crop-en"));
  await ev('sizeEl(".crop-reset").click();sizeEl("summary").click()');
  await ev(`[40,20,400,260].forEach((v,i)=>{
    const input=document.querySelectorAll(".crop-coordinates input")[i];
    input.value=v;
    input.dispatchEvent(new Event("change"));
  })`);
  await ready();
  assert.ok(await ev('sizeEl(".size-stats strong").textContent.startsWith("200 × 130 px")'));
  await save();
  await preview(1,200,130);
  await open("compress");
  assert.equal(await ev('sizeEl("label:nth-child(2) select").value'),"90");
  for(const n of [1,2,3,4,8]){
    await scale(n);
    assert.ok(await ev(`sizeEl(".size-stats strong").textContent.startsWith("${Math.round(200/n)} × ${Math.round(130/n)} px")`));
  }
  await scale(2);
  await ev('sizeEl("input[type=checkbox]").click()');
  await ready();
  assert.ok(await ev('sizeEl("input[type=checkbox]").checked'));
  await shot("batch");
  await bilingual(page,".image-size-dialog[open]",["Compress","All attachments (2)"],()=>shot("batch-en"));
  await save();
  const files=[];
  for(const [n,w,h] of [[0,240,150],[1,100,65]]){
    await preview(n,w,h);
    files.push(await ev('previewEl("img").src.split(",")[1]'));
    await ev('previewEl(".image-preview-close").click()');
    await until(()=>ev('!document.querySelector("dialog[open] > .image-preview-head")'),mode+" closed");
  }
  console.log(mode+" crop, numeric bounds, 5 scales, batch compression and dimensions passed");
  return files;
};
