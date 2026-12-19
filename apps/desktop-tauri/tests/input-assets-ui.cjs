const assert = require("node:assert/strict");
const { until } = require("./benchmark.cjs");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async (page, mode, legacy) => {
  const ev = script => page.eval(script);
  await ev(`window.assetEl=s=>document.querySelector(s);
    window.assetAction=a=>assetEl('[data-input-action="'+a+'"]');
    window.assetRows=()=>JSON.parse(assetEl('#wsInputAssets').dataset.assets||'[]');
    window.assetRow=id=>assetEl('[data-input-asset-id="'+id+'"]');
    assetEl('#inputAssetsBtn').click()`);
  await until(async()=>{
    const state=await ev(`[assetRows().some(a=>a.type==='image') && !!assetAction('view'),
      assetEl('#wsInputAssets').textContent.slice(0,200),assetEl('#noticeText')?.textContent,
      assetEl('#inputAssetsDialog')?.open]`);
    if(!state[0] && (state[1].includes("unavailable") || state[3]===false || state[1].includes("No input") || state[1].includes("여기에 표시"))) throw Error(JSON.stringify(state));
    return state[0];
  },mode+" image list");
  await require("./image-language-ui.cjs")(page,"#wsInputAssets",
    ["Select an input asset","Review long text","New Text","Import Image","Asset list density","Images"]);
  if(legacy) assert.ok(await ev('assetRows().some(a=>a.id==='+JSON.stringify(legacy)+')'),mode+' legacy file');
  await ev(`assetEl('[data-input-action="asset-mode"][data-mode="detail"]').click();
    window.assetTestId=assetRows().find(a=>a.title==='${mode==="local"?"another.png":"second.png"}').id;
    assetRow(assetTestId).querySelector('[data-input-action=view]').click()`);
  await until(()=>ev('assetEl("#inputAssetViewer img")?.naturalWidth>0'),mode+" image viewer");
  await ev('assetEl("#inputAssetViewer img").click()');
  assert.equal(await ev('Boolean(assetEl(".asset-zoom[open]"))'),true);
  async function capture(name){
    if(!process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) return;
    const shot=await page.request("Page.captureScreenshot",{format:"png",fromSurface:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,mode+"-"+name+".png"),Buffer.from(shot.data,"base64"));
  }
  await until(()=>ev('assetEl(".asset-zoom img")?.naturalWidth>0'),mode+" zoom loaded");
  assert.ok(await ev(`(()=>{
    const zoom=assetEl(".asset-zoom img"), preview=assetEl("#inputAssetViewer img");
    const scale=Math.min(zoom.clientWidth/zoom.naturalWidth,zoom.clientHeight/zoom.naturalHeight);
    const layout=assetEl(".input-assets-layout");
    return scale*zoom.naturalWidth>preview.clientWidth && layout.scrollWidth<=layout.clientWidth+1;
  })()`), mode+" enlarged image and unclipped manager");
  await capture("zoom");
  await ev('assetEl(".asset-zoom img").click()');
  await until(()=>ev('!assetEl(".asset-zoom[open]")'),mode+" zoom closed");
  await capture("assets");
  const title = mode+" 자료 제목";
  await ev('assetEl(".input-asset-title-edit").value='+JSON.stringify(title)+';assetAction("save-viewer-title").click()');
  await until(()=>ev('assetRows().some(a=>a.id===assetTestId&&a.title==='+JSON.stringify(title)+')'),mode+" renamed asset");
  await ev('assetRow(assetTestId).querySelector("[data-input-action=view]").click()');
  await until(()=>ev('assetEl("#inputAssetViewer img")?.naturalWidth===480'),mode+" re-open original");
  await ev('assetEl("#inputAssetViewer img").click()');
  const copy = await require("./image-markup-ui.cjs")(page,mode+"-library");
  await until(()=>ev('assetEl("#inputAssetViewer img")?.naturalWidth===480 && assetEl("#inputAssetViewer").dataset.assetId!==assetTestId'),mode+" library copy");
  assert.ok(await ev('assetEl("#inputAssetViewer img").src.split(",")[1]')===copy);
  assert.ok(await ev('!!assetRow(assetTestId)'),mode+" kept library original");
  await ev(`assetAction('new-text').click();
    assetEl('#inputAssetPromptTitleInput').value='테스트 메모';
    assetEl('#inputAssetPromptPreview').value='한글  두 칸\\n다음 줄';
    assetEl('#inputAssetSaveOnlyBtn').click()`);
  await until(()=>ev("assetRows().some(a=>a.title==='테스트 메모') && !!assetAction('view')"),mode+" text saved");
  await ev(`window.textTestId=assetRows().find(a=>a.title==='테스트 메모').id;
    assetRow(textTestId).querySelector('[data-input-action=view]').click()`);
  await until(()=>ev("assetEl('.input-asset-editor')?.value==='한글  두 칸\\n다음 줄'"),mode+" text read");
  await ev(`assetRow(textTestId).querySelector('[data-input-action=delete]').click();assetEl('.asset-confirm[open] .confirm-delete').click()`);
  await until(()=>ev("!assetRows().some(a=>a.id===textTestId) && !!assetAction('view')"),mode+" text deleted");
  await ev(`assetRow(assetTestId).querySelector('[data-input-action=insert-path]').click()`);
  if(mode!=="local"){
    await until(()=>ev('!assetEl("#inputAssetsDialog").open'),mode+" path inserted");
  } else await ev('assetEl("#wsInfoCloseBtn").click()');
  console.log(mode+' input assets list, view, enlarge, rename, text roundtrip, deletion and insert passed');
};
