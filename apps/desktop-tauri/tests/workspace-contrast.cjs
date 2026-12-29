const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Run in the isolated sidebar fixture. Composite computed solid backgrounds in WebView2.
function inspect(selector) {
  const row = document.querySelector(selector);
  const ctx = document.createElement("canvas").getContext("2d", {willReadFrequently:true});
  function luminance() {
    const channels = Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).map(v=>{
      const n=v/255;
      return n<=.04045 ? n/12.92 : ((n+.055)/1.055)**2.4;
    });
    return channels.reduce((total,n,i)=>total+n*[.2126,.7152,.0722][i],0);
  }
  function paint(color) {
    ctx.fillStyle=color;
    ctx.fillRect(0,0,1,1);
  }
  function contrast(el) {
    const chain=[];
    for (let node=el;node;node=node.parentElement) chain.unshift(getComputedStyle(node));
    paint("white");
    for (const style of chain) paint(style.backgroundColor);
    const bg=luminance();
    ctx.globalAlpha=chain.reduce((a,s)=>a*Number(s.opacity),1);
    paint(getComputedStyle(el).color);
    ctx.globalAlpha=1;
    const fg=luminance();
    return +((Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)).toFixed(2);
  }
  const title=row.querySelector(".wa-text,.wa-name");
  const main=row.querySelector(".ws-title") || row.firstElementChild;
  return {look:row.dataset.look, title:contrast(title),
    outline:getComputedStyle(main).outlineStyle,
    path:contrast(row.querySelector(".ws-path,.environment-location")),
    controls:[...row.querySelectorAll(".focus-shortcut,.icon-control,.ws-actions-toggle,.ws-favorite-btn,.folder-marks svg")].filter(el=>el.getClientRects().length).map(contrast),
    button:getComputedStyle(row.firstElementChild).backgroundColor};
}

module.exports=async (page,mode)=>{
  const local=mode==="local";
  const row=local?"#workspaceList li.active":"#environmentTabs .wa-row:has(>button:first-child[aria-pressed=true])";
  const main=row+(local?" .ws-title":" > button:first-child");
  const dir=path.resolve(__dirname,"../../../artifacts/workspace-contrast");
  fs.mkdirSync(dir,{recursive:true});
  await page.eval(`if(document.querySelector('#workspaceSidebar')?.hidden) document.querySelector('#workspaceSidebarToggle').click();
    document.head.appendChild(document.createElement('style')).textContent='*{transition:none!important}'`);
  await page.request("DOM.enable",{});
  await page.request("CSS.enable",{});
  const {root}=await page.request("DOM.getDocument",{});
  async function force(selector,forcedPseudoClasses) {
    const {nodeId}=await page.request("DOM.querySelector",{nodeId:root.nodeId,selector});
    assert.ok(nodeId,selector);
    await page.request("CSS.forcePseudoState",{nodeId,forcedPseudoClasses});
  }
  const results={};
  const read=()=>page.eval(`(${inspect})(${JSON.stringify(row)})`);
  async function capture(name) {
    const clip=await page.eval(`(()=>{const {x,y,width,height}=document.querySelector("${local?".panel-left":"#workspaceSidebar"}").getBoundingClientRect();return {x,y,width,height:Math.min(height,340),scale:1}})()`);
    const shot=await page.request("Page.captureScreenshot",{format:"png",clip});
    fs.writeFileSync(path.join(dir,name+".png"),Buffer.from(shot.data,"base64"));
  }
  if (!local) {
    const group="#paneGroupTabs .pane-group-tab > button:first-child[aria-pressed=true]";
    await force(group,["hover"]);
    assert.equal(await page.eval(`getComputedStyle(document.querySelector('${group}')).backgroundColor`),"rgba(0, 0, 0, 0)");
    await force(group,[]);
  }
  for(const [style,color] of Object.entries({classic:"#9ab9df",A:"#9ab9df",B:"#75cfff",C:"#76e1c1",D:"#76e1c1",E:"#bbabff",F:"#ffbd78",G:"#75cfff",H:"#ff9baf",I:"#e4e9f1"})){
    const prefs={style,color,strength:15,radius:7,weight:600,folder:"auto"};
    await page.eval(`(()=>{const key="wincmux.workspaceAppearance.v1.global";localStorage.setItem(key,JSON.stringify(${JSON.stringify(prefs)}));window.dispatchEvent(new StorageEvent("storage",{key}))})()`);
    for(const state of ["idle","focus-visible","hover"]){
      await force(main,state==="idle"?[]:[state]);
      const report=await read();
      assert.equal(report.look,style);
      results[style+"-"+state]=report;
    }
    if (style==="D") await capture(mode+"-gradient");
  }
  await capture(mode);
  await force(main,[]);
  for (const control of local?[".focus-shortcut",".ws-actions-toggle",".ws-favorite-btn"]:[".focus-shortcut",".icon-control",".environment-close"]) {
    await force(row+" "+control,["hover"]);
    results["I-"+control]=await read();
    await force(row+" "+control,[]);
  }
  fs.writeFileSync(path.join(dir,mode+".json"),JSON.stringify(results,null,2));
  console.log(mode,results["I-hover"]);
  for(const [key,r] of Object.entries(results)){
    if (!local) assert.equal(r.button,"rgba(0, 0, 0, 0)",key);
    if (key.endsWith("focus-visible")) assert.notEqual(r.outline,"none",key);
    if (r.look==="D") continue; // Gradient requires visual inspection.
    assert.ok(r.title>=4.5 && r.path>=4.5 && r.controls.length && r.controls.every(n=>n>=3),key+JSON.stringify(r));
  }
};
