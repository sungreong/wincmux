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
    const buttons = [...menu.querySelectorAll("button")].filter(b=>b.getClientRects().length && !b.closest(".pane-menu-heading"));
    const dismiss = menu.querySelector(".pane-menu-heading button[aria-label]");
    if (!dismiss?.getClientRects().length || !dismiss.querySelector("svg")) errors.push("missing menu dismiss");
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
      const label = id === "closePane" && b?.disabled && menu.matches(".pane-overflow-menu")
        ? "Last terminal must stay open" : action.label;
      if (!b || b.querySelector(".pane-btn-label")?.textContent !== window.wincmuxI18n.t(label) ||
          b.querySelector(".pane-btn-shortcut")?.textContent !== action.shortcut ||
          !b.querySelector(".pane-btn-icon-svg svg")?.isEqualNode(expected.content.firstElementChild)) errors.push(id);
    }
    return {errors,clip:{x:rect.left,y:rect.top,width:rect.width,height:rect.height,scale:1}};
  };
  try {
    await page.eval("window.wincmuxPaneHeader.save([])");
    await until(()=>page.eval(`!!${visible(trigger)}`),mode+" pane actions");
    await page.eval(`(()=>{
      const button=${visible(trigger)}, card=button.closest(".terminal-pane-frame");
      const original=card.style.maxWidth;
      window.menuFixture={button,card,original};
      if(${local}){
        const base=notificationCountsForWorkspacePanes;
        menuFixture.setUnread=n=>{
          notificationCountsForWorkspacePanes=()=>({pane:new Map([[leafPanes()[0].pane_id,n]]),session:new Map()});
          refreshPaneBindings();
        };
        menuFixture.restore=()=>{notificationCountsForWorkspacePanes=base;refreshPaneBindings()};
        menuFixture.setUnread(103);
      } else {
        const target=card.querySelector(".pane-execution-target"), name=target.textContent;
        menuFixture.longName=()=>{target.textContent="개발-테스트-"+"long-target-".repeat(6)};
        menuFixture.restore=()=>{target.textContent=name};
      }
    })()`);
    for (const lang of ["ko","en"]) {
      await page.eval(`window.wincmuxI18n.setLanguage("${lang}",false)`);
      await page.eval('menuFixture.card.style.maxWidth="250px"');
      await until(()=>page.eval(`menuFixture.card.clientWidth<=255 && !menuFixture.card.querySelector("${local?".pane-unread-badge":".pane-execution-target"}").getClientRects().length`),mode+" compact header");
      if (!local && lang === "en") {
        await page.eval("menuFixture.longName()");
        await page.eval(`${visible(trigger)}.dispatchEvent(new KeyboardEvent("keydown",
          {key:"m",code:"KeyM",ctrlKey:true,altKey:true,bubbles:true,cancelable:true}))`);
      } else await page.eval(`${visible(trigger)}.click()`);
      await until(()=>page.eval(`!!document.querySelector("${selector}")`),mode+" open");
      const {errors,clip} = await page.eval(`(${inspect})("${selector}")`);
      const summary=await page.eval(`(()=>{
        const menu=document.querySelector("${selector}"), {button,card}=menuFixture;
        const context=menu.querySelector(".pane-menu-context");
        const expected=${local?'103':'card.querySelector(".pane-execution-target").textContent'};
        const description=button.getAttribute("aria-description")||document.getElementById(button.getAttribute("aria-describedby"))?.textContent||"";
        return {width:card.clientWidth,shown:!!context?.offsetHeight && context.innerText.includes(expected),
          described:description.includes(expected),open:button.getAttribute("aria-expanded")};
      })()`);
      console.log(mode,lang,"compact menu",summary);
      assert.ok(summary.shown && summary.described && summary.open==="true",mode+" menu context");
      const folder = process.env.WINCMUX_MENU_SCREENSHOTS;
      if (folder) {
        fs.mkdirSync(folder,{recursive:true});
        const shot = await page.request("Page.captureScreenshot",{format:"png",clip});
        fs.writeFileSync(path.join(folder,mode+"-"+lang+".png"),Buffer.from(shot.data,"base64"));
      }
      assert.deepEqual(errors,[],mode+" "+lang+" "+errors.join(", "));
      if(local){
        assert.ok(await page.eval(`(()=>{
          const menu=document.querySelector("${selector}"), close=menu.querySelector(".pane-menu-heading button");
          close.focus();
          menuFixture.setUnread(0);
          const cleared=document.activeElement===close && !menu.querySelector(".pane-menu-context") && !menuFixture.button.hasAttribute("aria-description");
          menuFixture.setUnread(103);
          return cleared && document.activeElement===close && menu.querySelector(".pane-menu-context")?.textContent===wincmuxI18n.t("103 unread notifications");
        })()`),"unread changes preserve focus and translation");
      }else{
        assert.ok(await page.eval(`(()=>{
          const context=document.querySelector("${selector} .pane-menu-context");
          return context.innerText.includes("${mode==='docker'?'Docker':'SSH'}") &&
            context.scrollWidth<=context.clientWidth+1 && context.getBoundingClientRect().top>=context.parentElement.querySelector("button").getBoundingClientRect().bottom-1;
        })()`),"remote context fits under close button");
      }
      for(const type of ["rawKeyDown","keyUp"])await page.request("Input.dispatchKeyEvent",{type,key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      await until(()=>page.eval(`menuFixture.button.getAttribute("aria-expanded")==="false" && document.activeElement===menuFixture.button`),mode+" Escape restores menu trigger");
    }
    await page.eval('menuFixture.card.style.maxWidth=menuFixture.original');
    await page.eval('window.wincmuxPaneHeader.save(["closePane","closeSession"])');
    const pinnedClose = local ? ".pane-actions-primary [data-shortcut='Ctrl+Alt+Q']" : ".remote-pane-actions [data-action=closePane]";
    await until(()=>page.eval("!!"+visible(pinnedClose)),"pinned close action");
    await page.eval(`${visible(trigger)}.click()`);
    await until(()=>page.eval(`!!document.querySelector("${selector}")`),"pinned menu");
    assert.equal(await page.eval(`document.querySelectorAll("${selector} [data-shortcut='Ctrl+Alt+Q']").length`),1);
    if (local) assert.equal(await page.eval(`document.querySelectorAll("${selector} [data-shortcut='Ctrl+Alt+R']").length`),1);
    await page.eval(`document.querySelector("${selector} .pane-menu-heading button").click()`);
    await until(()=>page.eval(`!document.querySelector("${selector}")`),"dismissed menu");
    console.log(mode,"pane menu icons, labels and shortcuts passed");
  } finally {
    await page.eval('if(window.menuFixture){menuFixture.card.style.maxWidth=menuFixture.original;menuFixture.restore?.();delete window.menuFixture}');
    await page.eval(`window.wincmuxPaneHeader.save(${JSON.stringify(pinned)});window.wincmuxI18n.setLanguage("${language}",false)`);
  }
};
