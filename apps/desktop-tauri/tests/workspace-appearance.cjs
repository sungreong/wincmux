const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {until} = require("./benchmark.cjs");

module.exports = async (cdp,first,second) => {
  const ev = code=>cdp.eval(code);
  const dir=path.resolve(__dirname,"../../../artifacts/workspace-appearance");
  fs.mkdirSync(dir,{recursive:true});
  const shot=async name=>{
    await ev('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const clip=await ev('(()=>{const r=document.querySelector("#terminalRendererDialog").getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height,scale:1}})()');
    fs.writeFileSync(path.join(dir,name+".png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
  };
  const ids=[];
  for (const [name,folder] of [["chatbot_controller",first],["GymLog",second]]) {
    ids.push((await ev("rpc('workspace.create',"+JSON.stringify({name,path:folder,backend:"custom"})+")")).workspace.id);
  }
  await ev("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(ids[0])+"))");
  if (process.env.WINCMUX_QA_CONTRAST==="1") return require("./workspace-contrast.cjs")(cdp,"local");
  const open=async()=>{
    await ev('document.querySelector("#terminalRendererSettingsBtn").click()');
    await until(()=>ev('!!document.querySelector("#settings-tab-appearance")'),"settings tabs");
    await ev('document.querySelector("#settings-tab-appearance").click()');
  };
  const run=code=>ev(`(()=>{const q=s=>document.querySelector(s),click=s=>q(s).click();
    const form=q(".wa-form"),submit=()=>form.requestSubmit(),row=q("#workspaceList li.active");
    const set=(s,v)=>{q(s).value=v;q(s).dispatchEvent(new Event("input",{bubbles:true}))};
    const current=()=>{q("#waScope").value="current";q("#waScope").dispatchEvent(new Event("change"))};
    ${code}})()`);
  await open();
  await shot("presets");
  await run('click(".wa-option[value=D]");set(".wa-form [name=hex]","#76E1C1");set("[name=radius]","10");set("[name=strength]","22");');
  await shot("appearance");
  assert.equal(await run('return q(".wa-preview .wa-row").dataset.look'),"D");
  assert.equal(await run('return row.dataset.look'),"classic");
  try {
    for (const [width,height] of [[860,660],[680,600],[360,640],[320,480]]) {
      await cdp.request("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
      await until(()=>ev("innerWidth==="+width+" && innerHeight==="+height),"hidden viewport");
      await shot("appearance-"+width);
      const overflow=await run('return [...document.querySelectorAll("#terminalRendererDialog,.settings-pages,.wa-form,.wa-fields,.wa-actions,.wa-preview")].filter(el=>el.scrollWidth>el.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth])');
      assert.deepEqual(overflow,[],String(width));
    }
  } finally {await cdp.request("Emulation.clearDeviceMetricsOverride");}
  await run('submit()');
  assert.deepEqual(await run('return [row.dataset.look,row.style.getPropertyValue("--wa-color"),getComputedStyle(row).borderRadius]'),["D","#76e1c1","10px"]);
  await run('current();click(".wa-override input");click(".wa-option[value=G]");submit()');
  assert.deepEqual(await run('return [row.dataset.look,row.querySelector(".wa-folder").offsetWidth>0,q("#workspaceList li:not(.active).wa-row").dataset.look]'),["G",true,"D"]);
  await shot("override");
  for(const mode of ["simple","compact","detail"]) {
    assert.ok(await ev(`(()=>{setWorkspaceListMode("${mode}");const r=document.querySelector("#workspaceList li.active");
      return r.dataset.look==="G" && r.querySelector(".wa-folder").offsetWidth>0 && r.querySelector(".ws-title").getBoundingClientRect().right<=r.querySelector(".ws-favorite-btn").getBoundingClientRect().left+1})()`),mode);
  }
  await run('click("#terminalRendererClose");renderWorkspaces()');
  await open();
  assert.equal(await run('current();return q(".wa-override input").checked'),true);
  for (const style of "ABCDEFGHI") {
    const actual=await run('click(".wa-option[value='+style+']");submit();return [row.dataset.look,getComputedStyle(row).backgroundColor]');
    assert.equal(actual[0],style);
  }
  await run('click(".wa-override input");submit()');
  assert.equal(await run('return row.dataset.look'),"D");
  await run('q("#settings-tab-appearance").dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true}))');
  assert.equal(await run('return document.activeElement.id'),"settings-tab-general");
  await shot("general");
  await run('click("#settings-tab-terminal")');
  await shot("terminal");
  await run('click("#terminalRendererClose")');
  await ev('location.reload()').catch(()=>{});
  await until(()=>ev('typeof state!=="undefined" && state.bootstrapReady && document.querySelector("#workspaceList .wa-row")?.dataset.look==="D"').catch(()=>false),"appearance persists after reload",30000);
  await open();
  await run('click(".wa-reset");submit()');
  assert.equal(await run('return row.dataset.look'),"classic");
  console.log("Nine styles, preview, override, inheritance, reload, reset, keyboard and responsive settings passed");
};
