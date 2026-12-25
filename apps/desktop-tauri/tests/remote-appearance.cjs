const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const {until}=require("./benchmark.cjs");

module.exports=async(main,page,target)=>{
  const folder=path.resolve(__dirname,"../../../artifacts/workspace-appearance");
  fs.mkdirSync(folder,{recursive:true});
  const run=script=>page.eval(`(()=>{
    const q=s=>document.querySelector(s), click=s=>q(s).click(), submit=()=>q(".wa-form").requestSubmit();
    const row=q("#environmentTabs .wa-row:has(>button:first-child[aria-pressed=true])");
    const current=()=>{q("#waScope").value="current";q("#waScope").dispatchEvent(new Event("change"))};
    ${script}})()`);
  await until(()=>run("return !!row"),"remote appearance target");
  await run('click("#terminalRendererSettingsBtn");click("#settings-tab-appearance")');
  assert.equal(await run('return q("#waScope").options[1].disabled'),false);
  assert.equal(await run('return document.querySelectorAll(".wa-option").length'),10);
  await run('click(".wa-option[value=G]");submit()');
  await until(()=>main.eval('JSON.parse(localStorage.getItem("wincmux.workspaceAppearance.v1.global"))?.style==="G"'),"global shared with desktop");
  await run('current();click(".wa-override input");click(".wa-option[value=D]");submit()');
  await page.eval("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  const clip=await run('const r=q("#terminalRendererDialog").getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height,scale:1}');
  fs.writeFileSync(path.join(folder,target+".png"),Buffer.from((await page.request("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
  assert.deepEqual(await run('return [row.dataset.look,getComputedStyle(row).backgroundImage.includes("linear-gradient"),q(".wa-form").scrollWidth<=q(".wa-form").clientWidth+1]'),["D",true,true]);
  await main.eval('localStorage.removeItem("wincmux.workspaceAppearance.v1.global")');
  await until(()=>run('return !localStorage.getItem("wincmux.workspaceAppearance.v1.global")'),"remote global change");
  assert.equal(await run('return row.dataset.look'),"D");
  await run('click(".wa-override input");submit();click("#terminalRendererClose")');
  assert.equal(await run('return row.dataset.look'),"classic");
  await require("./group-status.cjs")(page,target);
  console.log(target+" settings, ten styles, cross-window storage, override and inheritance passed");
};
