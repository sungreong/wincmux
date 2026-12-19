const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { until } = require("./benchmark.cjs");

module.exports = async function verifyPaneMenu(page, mode) {
  const local = mode === "local";
  const trigger = local ? ".pane-leaf .pane-overflow-btn" : ".remote-pane-actions [data-action=more]";
  const visible = selector => `[...document.querySelectorAll("${selector}")].find(b=>b.getClientRects().length)`;
  const selector = local ? ".pane-overflow-menu.open" : ".terminal-context-menu:popover-open";
  const language = await page.eval("window.wincmuxI18n.language");
  const pinned = await page.eval("window.wincmuxPaneHeader.pinnedIds()");
  const inspect = selector => {
    const menu = document.querySelector(selector);
    const rect = menu.getBoundingClientRect();
    const errors = [];
    const buttons = [...menu.querySelectorAll("button")].filter(b=>b.getClientRects().length);
    if (menu.scrollWidth > menu.clientWidth+1 || rect.left < 0 || rect.right > innerWidth || rect.bottom > innerHeight+1) errors.push("outside window");
    for (const b of buttons) {
      const icon = b.querySelector("svg")?.getBoundingClientRect();
      const label = b.querySelector(".pane-btn-label")?.getBoundingClientRect();
      const shortcut = b.querySelector(".pane-btn-shortcut")?.getBoundingClientRect();
      if (!icon || icon.width !== 18 || icon.height !== 18 || !label || label.left < icon.right || (shortcut && shortcut.left < label.right-1))
        errors.push(b.textContent + " icon or alignment");
    }
    for (const [id,action] of Object.entries(window.wincmuxPaneHeader.actions)) {
      if (!action.shortcut) continue;
      const b = buttons.find(b=>b.dataset.shortcut === action.shortcut);
      const expected = document.createElement("template");
      expected.innerHTML = paneIcon[action.icon];
      if (!b || b.querySelector(".pane-btn-label")?.textContent !== window.wincmuxI18n.t(action.label) ||
          b.querySelector(".pane-btn-shortcut")?.textContent !== action.shortcut ||
          !b.querySelector(".pane-btn-icon-svg svg")?.isEqualNode(expected.content.firstElementChild)) errors.push(id);
    }
    return {errors,clip:{x:rect.left,y:rect.top,width:rect.width,height:rect.height,scale:1}};
  };
  try {
    await page.eval("window.wincmuxPaneHeader.save([])");
    await until(()=>page.eval(`!!${visible(trigger)}`),mode+" pane actions");
    for (const lang of ["ko","en"]) {
      await page.eval(`window.wincmuxI18n.setLanguage("${lang}",false)`);
      if (!local && lang === "en") {
        await page.eval(`${visible(trigger)}.dispatchEvent(new KeyboardEvent("keydown",
          {key:"m",code:"KeyM",ctrlKey:true,altKey:true,bubbles:true,cancelable:true}))`);
      } else await page.eval(`${visible(trigger)}.click()`);
      await until(()=>page.eval(`!!document.querySelector("${selector}")`),mode+" open");
      const {errors,clip} = await page.eval(`(${inspect})("${selector}")`);
      const folder = process.env.WINCMUX_MENU_SCREENSHOTS;
      if (folder) {
        fs.mkdirSync(folder,{recursive:true});
        const shot = await page.request("Page.captureScreenshot",{format:"png",clip});
        fs.writeFileSync(path.join(folder,mode+"-"+lang+".png"),Buffer.from(shot.data,"base64"));
      }
      assert.deepEqual(errors,[],mode+" "+lang+" "+errors.join(", "));
      await page.eval(local ? "closePaneOverflowMenus(null)" : 'document.querySelector(".terminal-context-menu").hidePopover()');
      if (!local) await until(()=>page.eval(`${visible(trigger)}.getAttribute("aria-expanded")==="false"`),"closed menu");
    }
    if (!local) {
      await page.eval('window.wincmuxPaneHeader.save(["closePane"])');
      await until(()=>page.eval("!!"+visible(".remote-pane-actions [data-action=closePane] svg")),"pinned close action");
      await page.eval(`${visible(trigger)}.click()`);
      await until(()=>page.eval(`!!document.querySelector("${selector}")`),"pinned menu");
      assert.equal(await page.eval(`document.querySelector('.terminal-context-menu [data-shortcut="Ctrl+Alt+Q"]') === null`),true);
      await page.eval('document.querySelector(".terminal-context-menu").hidePopover()');
    }
    console.log(mode,"pane menu icons, labels and shortcuts passed");
  } finally {
    await page.eval(`window.wincmuxPaneHeader.save(${JSON.stringify(pinned)});window.wincmuxI18n.setLanguage("${language}",false)`);
  }
};
