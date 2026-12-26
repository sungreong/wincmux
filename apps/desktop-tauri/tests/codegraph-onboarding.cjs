// Opt-in: downloads the pinned package into the isolated test data directory.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {until} = require("./benchmark.cjs");

module.exports = async (cdp, first, second, temp) => {
  const ev = code => cdp.eval(code);
  const dir = path.resolve(__dirname,"../../../artifacts/codegraph");
  fs.mkdirSync(dir,{recursive:true});
  const ids = [];
  for(const folder of [first,second]){
    fs.writeFileSync(path.join(folder,"lib.js"),"function locateReceipt() { return 42; }\n");
    const result = await ev("rpc('workspace.create',"+JSON.stringify({name:"duplicate",path:folder,backend:"custom"})+")");
    ids.push(result.workspace.id);
  }
  await ev("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(ids[0])+"))");
  await ev('document.querySelector("#terminalRendererSettingsBtn").click()');
  await ev('Array.from(document.querySelectorAll(".settings-tools button")).find(b=>b.textContent==="CodeGraph").click()');
  await until(()=>ev('document.querySelectorAll("#codegraphDialog .cg-pick").length>=2'),"workspace picker");
  const inspect = expr => ev('(()=>{const d=document.querySelector("#codegraphDialog"),buttons=[...d.querySelectorAll("button")],find=k=>buttons.find(b=>b.textContent===wincmuxI18n.t(k));return '+expr+'})()');
  const click = key => inspect('find('+JSON.stringify(key)+')?.click() ?? null');
  const check = key => inspect('!!find('+JSON.stringify(key)+')');
  const shot = async name => {
    await ev("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
    const clip=await inspect('(()=>{const {x,y,width,height}=d.getBoundingClientRect();return {x,y,width,height,scale:1}})()');
    fs.writeFileSync(path.join(dir,name+".png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
    assert.equal(await inspect("d.scrollWidth<=d.clientWidth"),true,name+" horizontal overflow");
  };
  const wait = async (name,fn) => {
    const start=Date.now();
    await fn();
    await until(()=>inspect("d.getAttribute('aria-busy')!=='true' && !!d.querySelector('footer button')"),name,65000);
    console.log(name,Date.now()-start,"ms");
  };
  const select = i => wait("workspace "+i,()=>inspect(`[...d.querySelectorAll(".cg-pick")].find(b=>b.dataset.id===${JSON.stringify(ids[i])}).click()`));
  const act = async key => {
    assert.ok(await check(key),key+" missing: "+await inspect("d.innerText"));
    await wait(key,()=>click(key));
  };
  assert.ok(await inspect('!d.querySelector(".cg-pick[aria-pressed=true]")'));
  await select(0);
  assert.equal(await inspect("d.querySelector('#cg-path').textContent"),first);
  assert.ok(await inspect('d.querySelector(".cg-pick[aria-pressed=true]").title').then(title=>title.includes(first)));
  await shot("first-use");
  assert.ok(await check("Install and enable"),await inspect("d.innerText"));
  await click("Install and enable");
  await shot("install-confirmation");
  await click("Cancel");
  assert.ok(!fs.existsSync(path.join(first,".codegraph")));
  await click("Install and enable");
  await wait("Install and enable",async()=>{
    await click("Install and enable");
    await until(()=>inspect("!d.querySelector('.cg-clock').hidden && /[1-9]\\d* s/.test(d.querySelector('.cg-clock').innerText)"),"elapsed time");
    await shot("installing");
  });
  assert.ok(await inspect("d.querySelector('.cg-clock').hidden"));
  await shot("enabled");
  assert.ok(fs.existsSync(path.join(first,".codegraph/codegraph.db")),await inspect("d.innerText"));
  assert.ok(!await check("Uninstall"));
  await act("Search test");
  const feedback=()=>inspect("d.querySelector('.cg-feedback').textContent");
  assert.match(await feedback(),/main.*(검색 결과가 없습니다|No matches)/);
  await shot("no-matches");
  await inspect('(()=>{const i=d.querySelector("#cg-symbol");i.value="locateReceipt";i.dispatchEvent(new Event("input"));i.form.requestSubmit()})()');
  await wait("custom symbol",async()=>{});
  assert.match(await feedback(),/locateReceipt.*1.*\nlocateReceipt · lib\.js:1/);
  assert.ok(await inspect("document.activeElement===d.querySelector('#cg-symbol')"));
  await shot("search-test");
  try{
    await cdp.request("Emulation.setDeviceMetricsOverride",{width:360,height:740,deviceScaleFactor:1,mobile:false});
    await act("Search test");
    assert.ok(await inspect("d.querySelector('.cg-feedback').getBoundingClientRect().bottom<=d.getBoundingClientRect().bottom+1"));
    await shot("narrow");
  } finally {await cdp.request("Emulation.clearDeviceMetricsOverride");}
  await select(1);
  assert.equal(await inspect("d.querySelector('#cg-path').textContent"),second);
  assert.doesNotMatch(await inspect("d.innerText"),/locateReceipt/);
  assert.ok(await check("Turn on"));
  assert.ok(!await check("Uninstall"));
  assert.ok(!fs.existsSync(path.join(second,".codegraph")));
  await select(0);
  assert.ok(await check("Turn off"));
  await act("Turn off");
  assert.ok(fs.existsSync(path.join(first,".codegraph/codegraph.db")));
  await click("Uninstall");
  await act("Uninstall");
  assert.ok(await check("Install only"),await inspect("d.innerText"));
  assert.ok(!fs.readdirSync(path.join(temp,"data","codegraph")).some(name=>name.startsWith("cli-")));
  console.log("First use, cancel, managed installation, independent workspaces, index preservation and removal passed.");
};
