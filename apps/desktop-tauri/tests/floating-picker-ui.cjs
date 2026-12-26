const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {until}=require("./benchmark.cjs");

module.exports=async(main,page)=>{
  const ev=script=>page.eval(script);
  const hidden=async()=>{
    const size=await main.eval(`(async()=>{
      const Window=window.__TAURI__.window.getCurrentWindow().constructor;
      const target=new Window('floating-input',{skip:true});
      return !await target.isVisible() && await target.innerSize();
    })()`);
    assert.ok(size && await ev(`Math.abs(innerWidth*devicePixelRatio-${size.width})<=1 && Math.abs(innerHeight*devicePixelRatio-${size.height})<=1`));
  };
  const key=async(name,code)=>{
    for(const type of ["rawKeyDown","keyUp"])await page.request("Input.dispatchKeyEvent",{type,key:name,code:name,windowsVirtualKeyCode:code});
  };
  const capture=async name=>{
    const root=path.resolve(__dirname,"../../../artifacts/terminal-input");
    fs.mkdirSync(root,{recursive:true});
    const png=await page.request("Page.captureScreenshot",{format:"png",fromSurface:true});
    fs.writeFileSync(path.join(root,"floating-"+name+".png"),Buffer.from(png.data,"base64"));
  };
  await ev(`window.pickerEl=s=>document.querySelector(".agent-command-picker[open] "+s);
    window.pickerSearch=pickerEl("input");
    window.filterCommands=value=>{pickerSearch.value=value;pickerSearch.dispatchEvent(new Event("input"))}`);
  await until(()=>ev('pickerEl(".agent-picker-results button") && !pickerEl(".agent-picker-status").textContent.includes("확인 중")'),"loaded commands");
  await hidden();
  await capture("commands");
  try {
    await page.request("Emulation.setDeviceMetricsOverride",{width:320,height:180,deviceScaleFactor:1,mobile:false});
    await until(()=>ev("innerWidth===320 && innerHeight===180"),"compact search");
    for(const lang of ["ko","en"]){
      await ev(`wincmuxI18n.setLanguage("${lang}",false)`);
      await capture("commands-small-"+lang);
      const metrics=await ev(`(()=>{
        const dialog=pickerSearch.closest("dialog"), list=pickerEl(".agent-picker-results");
        const visible=[...list.querySelectorAll("button")].filter(b=>b.getBoundingClientRect().bottom<=list.getBoundingClientRect().bottom+1);
        return [dialog.scrollWidth-dialog.clientWidth,dialog.scrollHeight-dialog.clientHeight,list.clientHeight,visible.length];
      })()`);
      console.log(lang,"command picker",metrics);
      assert.ok(metrics[0]<=1 && metrics[1]<=1 && metrics[2]>=72 && metrics[3]>=2);
    }
    await ev('filterCommands("no-such-command-xyz")');
    assert.ok(await ev('!pickerEl(".agent-picker-results button") && !!pickerEl(".agent-picker-results [role=status]")'));
    await ev('filterCommands("");pickerSearch.focus();pickerSearch.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true}))');
    assert.ok(await ev("pickerSearch.closest('dialog').open"));
    await key("ArrowDown",40);
    assert.ok(await ev('document.activeElement===pickerEl(".agent-picker-results button")'));
    const active=await ev('document.activeElement.querySelector("strong").textContent');
    await ev('window.dispatchEvent(new Event("wincmux:agentcommandschange"))');
    assert.equal(await ev('document.activeElement.querySelector("strong")?.textContent'),active);
    await key("ArrowUp",38);
    assert.ok(await ev("document.activeElement===pickerSearch"));
    await key("Escape",27);
    await until(()=>ev('document.activeElement===document.querySelector("#commandTools .agent-picker-trigger")'),"search trigger focus");
    await ev(`window.originalSkillLoader=wincmuxAgentCommandInput.workspaceLoader;
      wincmuxAgentCommandInput.setWorkspaceLoader(async()=>{throw Error("Folder unavailable")});
      document.activeElement.click()`);
    await until(()=>ev('pickerEl("[role=alert]")?.textContent.includes("Folder unavailable")'),"load error");
    assert.ok(await ev('pickerEl("[role=alert]").scrollHeight<=pickerEl("[role=alert]").clientHeight+1'),"two-line error fits");
    await capture("commands-retry");
    await ev(`wincmuxAgentCommandInput.setWorkspaceLoader(originalSkillLoader);
      pickerEl(".agent-picker-feedback button").click()`);
    await until(()=>ev('pickerEl(".agent-picker-status[role=status]")?.textContent.includes("0 workspace skills")'),"reload skills");
    await ev('filterCommands("1")');
    assert.equal(await ev('pickerEl(".agent-picker-results strong").textContent'),active);
    await page.request("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
    await page.request("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13,autoRepeat:true});
    await page.request("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
    await until(()=>ev('document.activeElement===document.getElementById("draft")'),"command inserted into draft");
    assert.equal(await ev('document.getElementById("draft").value'),active);
    await ev('document.activeElement.value="";document.activeElement.dispatchEvent(new Event("input",{bubbles:true}))');
  }finally{
    await ev('if(window.originalSkillLoader)wincmuxAgentCommandInput.setWorkspaceLoader(originalSkillLoader)');
    await ev('wincmuxI18n.setLanguage("ko",false)');
    await page.request("Emulation.clearDeviceMetricsOverride");
    await hidden();
  }
};
