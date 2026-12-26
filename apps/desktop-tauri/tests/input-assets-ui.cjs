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
    ["Select an input asset","Select a title to preview","Delete all","New Text","Import Image","Asset list density","Images","Clear search to enable Delete all.","Search by name or path"]);
  const beforeCancel = await ev("assetRows().length");
  await ev("assetAction('delete-all').click()");
  assert.ok(await ev("!!assetEl('.asset-confirm[open]')"));
  await ev("assetEl('.asset-confirm[open] button:not(.confirm-delete)').click()");
  await until(()=>ev("!assetAction('delete-all').disabled"),mode+" cancel delete all");
  assert.equal(await ev("assetRows().length"),beforeCancel);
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
  assert.ok(await ev(`[...document.querySelectorAll('[data-input-action="asset-mode"]')].every(b=>b.offsetHeight>=32)`));
  await ev(`assetAction('new-text').focus();assetAction('new-text').click()`);
  assert.ok(await ev(`assetEl('#inputAssetPromptOverlay').matches(':modal')
    && assetEl('#inputAssetPasteDirectBtn').hidden && assetEl('#inputAssetPromptCloseBtn svg')!==null`));
  for (const type of ["keyDown","keyUp"]) {
    await page.request("Input.dispatchKeyEvent",{type,key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
  }
  await until(()=>ev(`assetEl('#inputAssetPromptOverlay').hidden && document.activeElement===assetAction('new-text')`),mode+" cancel and restore focus");
  await ev(`assetAction('new-text').click();
    assetEl('#inputAssetPromptTitleInput').value='테스트 메모';
    assetEl('#inputAssetPromptPreview').value='한글  두 칸\\n다음 줄';
    assetEl('#inputAssetSaveOnlyBtn').click()`);
  await until(()=>ev("assetRows().some(a=>a.title==='테스트 메모') && !!assetAction('view')"),mode+" text saved");
  await ev(`window.textTestId=assetRows().find(a=>a.title==='테스트 메모').id;
    assetRow(textTestId).querySelector('[data-input-action=view]').click()`);
  await until(()=>ev("assetEl('.input-asset-editor')?.value==='한글  두 칸\\n다음 줄'"),mode+" text read");
  await ev(`window.searchWidth=assetEl("#inputAssetSearch").offsetWidth;
  window.filterAssets=value=>{
    const field=assetEl("#inputAssetSearch");
    field.focus();
    field.value=value;
    field.dispatchEvent(new Event("input",{bubbles:true}));
  };
  window.visibleAssets=()=>[...document.querySelectorAll("#inputAssetBrowser [data-input-asset-id]")].filter(r=>r.offsetHeight);
  assetEl(".input-asset-title-edit").value="작성 중인 제목";
  filterAssets("검색되지않는항목999")`);
  assert.equal(await ev("visibleAssets().length"),0);
  assert.ok(await ev("assetAction('delete-all').disabled && document.activeElement===assetEl('#inputAssetSearch')"));
  assert.ok(await ev('assetEl("#inputAssetDeleteHint").offsetHeight && assetEl("#inputAssetSearchStatus span:last-child").offsetHeight'));
  await ev('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",isComposing:true,bubbles:true}))');
  assert.equal(await ev('assetEl("#inputAssetSearch").value'),"검색되지않는항목999");
  await capture("assets-empty");
  assert.ok(await ev('assetEl("#inputAssetSearch").offsetWidth===searchWidth'));
  await ev('assetEl("#wsInputAssets").style.maxWidth="320px"');
  try {
    assert.ok(await ev(`(()=>{
      const box=assetEl(".input-asset-search"), input=assetEl("#inputAssetSearch").getBoundingClientRect();
      const clear=assetAction("clear-search").getBoundingClientRect();
      return box.scrollWidth<=box.clientWidth+1 && clear.right<=input.right+1 && clear.width>=24 &&
        assetEl("#inputAssetSearchStatus").getBoundingClientRect().top>=input.bottom-1;
    })()`),mode+" narrow search layout");
  } finally {
    await ev('assetEl("#wsInputAssets").style.removeProperty("max-width")');
  }
  await ev('filterAssets(assetRows().find(a=>a.id===textTestId).relative_path.toUpperCase())');
  assert.equal(await ev("visibleAssets()[0]?.dataset.inputAssetId===textTestId"),true);
  await ev('assetAction("clear-search").click()');
  assert.ok(await ev('document.activeElement===assetEl("#inputAssetSearch") && !assetAction("delete-all").disabled'));
  await ev('filterAssets("메모")');
  assert.deepEqual(await ev("visibleAssets().map(r=>r.dataset.inputAssetId)"),[await ev("textTestId")]);
  assert.equal(await ev('assetEl(".input-asset-title-edit").value'),"작성 중인 제목");
  await ev('assetAction("refresh").click()');
  await until(()=>ev('assetEl("#inputAssetSearch")?.value==="메모" && assetEl(".input-asset-title-edit")?.value==="작성 중인 제목"'),mode+" refresh preserves query and title");
  await ev('assetEl("#inputAssetSearch").focus()');
  await capture("assets-filter");
  for(const type of ["keyDown","keyUp"]) {
    await page.request("Input.dispatchKeyEvent",{type,key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
  }
  assert.ok(await ev("assetEl('#inputAssetSearch').value==='' && document.activeElement===assetEl('#inputAssetSearch') && visibleAssets().length===assetRows().length && !assetAction('delete-all').disabled"),mode+" Escape clears only the filter");
  await ev(`window.neighbourId=(()=>{
    const rows=visibleAssets(), index=rows.indexOf(assetRow(textTestId));
    return (rows[index+1]||rows[index-1]).dataset.inputAssetId;
  })()`);
  await ev(`assetRow(textTestId).querySelector('[data-input-action=more]').click();
    assetRow(textTestId).querySelector('[data-input-action=delete]').click();assetEl('.asset-confirm[open] .confirm-delete').click()`);
  await until(()=>ev("!assetRows().some(a=>a.id===textTestId) && !!assetAction('view')"),mode+" text deleted");
  await until(()=>ev("document.activeElement===assetRow(neighbourId).querySelector('[data-input-action=view]')"),mode+" deletion restores adjacent focus");
  await ev(`assetRow(assetTestId).querySelector('[data-input-action=more]').click();
    assetRow(assetTestId).querySelector('[data-input-action=insert-path]').click()`);
  if(mode!=="local"){
    await until(()=>ev('!assetEl("#inputAssetsDialog").open'),mode+" path inserted");
  } else await ev('assetEl("#wsInfoCloseBtn").click()');
  console.log(mode+' input assets list, view, enlarge, rename, text roundtrip, deletion and insert passed');
};
