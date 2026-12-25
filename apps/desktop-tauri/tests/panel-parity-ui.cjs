const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { until } = require("./benchmark.cjs");

module.exports = async (page, mode) => {
  const local = mode === "local";
  const send = key => page.eval('document.dispatchEvent(new KeyboardEvent("keydown",{key:"'+key+'",code:"Key'+key+'",ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true}))');
  const panel = 'document.querySelector("#notificationPanel,#workspaceAlertDialog")';
  const visible = () => page.eval(panel+'.getBoundingClientRect().width>0');
  const capture = async name => {
    const dir = process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
    if (!dir) return;
    fs.mkdirSync(dir,{recursive:true});
    const {data} = await page.request("Page.captureScreenshot",{format:"png"});
    fs.writeFileSync(path.join(dir,mode+"-"+name+".png"),Buffer.from(data,"base64"));
  };
  await page.eval('window.wincmuxI18n.setLanguage("ko",false)');
  if (!await visible()) await send("N");
  await until(visible,"open right panel");
  const check = () => {
    const panel = document.querySelector("#notificationPanel,#workspaceAlertDialog");
    const box = panel.getBoundingClientRect();
    const out = [...panel.querySelectorAll("button,select,input")].filter(el=>{
      const r=el.getBoundingClientRect();
      return el.checkVisibility() && r.width && (r.left<box.left-1 || r.right>box.right+1);
    }).map(el=>el.id||el.title||el.textContent);
    return {width:box.width,edge:innerWidth-box.right,modal:panel.matches(":modal"),out,
      overflow:panel.scrollWidth-panel.clientWidth, tabs:panel.querySelectorAll("#activityPicker button").length};
  };
  const inspect = async () => {
    const result = await page.eval('('+check+')()');
    assert.ok(Math.abs(result.edge)<=12 && !result.modal && !result.out.length && result.overflow<=1 && result.tabs===4, JSON.stringify(result));
    return result.width;
  };
  await capture("panel");
  await inspect();
  if (!local) {
    assert.equal(await page.eval('pathTestTerminal.focus(); !!document.activeElement.closest(".pane") && document.querySelector("main").getBoundingClientRect().right<=document.querySelector("#workspaceAlertDialog").getBoundingClientRect().left'),true);
    assert.equal(await page.eval('pathTestTerminal.unicode.activeVersion'),"11");
    assert.equal(await page.eval('pathTestTerminal.options.fontFamily.includes("D2Coding")'),true);
  }
  for (const key of ["Home","ArrowLeft","End","ArrowRight"]) {
    await page.eval('document.querySelector("#rightResizeHandle").dispatchEvent(new KeyboardEvent("keydown",{key:"'+key+'"}))');
    const width = await inspect();
    assert.ok(Math.abs(width-({Home:240,ArrowLeft:250,End:520,ArrowRight:510})[key])<2,"width "+width);
  }
  await page.eval('document.querySelector("#rightResizeHandle").dispatchEvent(new KeyboardEvent("keydown",{key:"Home"}))');
  for (const selector of ["#activityPicker button:nth-child(1)","#activityPicker button:nth-child(2)","#activityPicker button:nth-child(3)","#activityPicker button:last-child","#noticeTimeline","#noticeHidden","#noticeErrors","#noticeGrouped"]) {
    await page.eval('document.querySelector("'+selector+'").click()');
    await new Promise(resolve=>setTimeout(resolve,120));
    if (selector.endsWith("(1)")) await page.eval('document.querySelector(".activity-filters").open=true');
    await capture("tab"+selector.slice(-2).replace(/[^a-z0-9]/gi,""));
    await inspect();
  }
  await send("N");
  assert.equal(await visible(),false);
  if (!local) {
    await page.eval('pathTestTerminal.element.dispatchEvent(new KeyboardEvent("keydown",{code:"KeyW",ctrlKey:true,altKey:true,bubbles:true}))');
  }
  await send("H");
  assert.equal(await page.eval('!!document.querySelector(".hidden-panes-popover.open") && !document.querySelector("dialog:modal")'),true);
  if (local) await send("H");
  if (!local) {
    assert.equal(await page.eval('document.querySelectorAll(".hidden-pane-actions button svg").length'),3);
    await capture("hidden");
    await page.eval('document.querySelector(".hidden-pane-actions button:nth-child(2)").click()');
    await until(() => page.eval('!document.querySelector(".hidden-panes-popover.open") && pathTestTerminal.element.getClientRects().length>0'),"restore terminal");
    await page.request("Emulation.setDeviceMetricsOverride",{width:480,height:720,deviceScaleFactor:1,mobile:false});
    await send("N");
    await until(visible,"compact panel");
    assert.equal(await inspect(),320);
    await capture("compact");
    await send("N");
  }
  console.log(mode,"panel, tabs, shortcuts, resizing and hidden terminal picker passed");
};
