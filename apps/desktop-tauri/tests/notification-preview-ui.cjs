const assert = require("node:assert/strict");
const {until} = require("./benchmark.cjs");

module.exports = async (page,mode) => {
  const ev = script => page.eval(script);
  const key = async (name,code,vk) => {
    for (const type of ["rawKeyDown","keyUp"]) {
      await page.request("Input.dispatchKeyEvent",{type,key:name,code,windowsVirtualKeyCode:vk});
    }
  };
  await ev(`window.previewProbe=document.querySelector("#noticeErrorList history-preview");
    window.probeLine=previewProbe.firstElementChild;
    window.savedLine=probeLine.textContent;
    probeLine.textContent="재시도하려면 연결 상태를 확인하고 다시 전송하세요. Check connection.";
    previewProbe.style.maxWidth="84px";`);
  const narrow = () => until(()=>ev('previewProbe.getAttribute("aria-expanded")==="false" && previewProbe.tabIndex===0'), mode+" clamped");
  const wide = async () => {
    await ev('previewProbe.style.maxWidth="100%"');
    await until(()=>ev('!previewProbe.hasAttribute("role") && !previewProbe.hasAttribute("aria-expanded")'),mode+" all lines fit");
    assert.ok(await ev('document.activeElement===previewProbe && previewProbe.getAttribute("tabindex")==="-1" && !previewProbe.hasAttribute("title")'),mode+" reading position retained");
    assert.ok(await ev('previewProbe.dispatchEvent(new KeyboardEvent("keydown",{key:" ",cancelable:true,bubbles:false}))'),mode+" plain text allows scrolling");
  };
  try {
    await narrow();
    await ev('previewProbe.focus()');
    await wide();
    await ev('previewProbe.style.maxWidth="84px"');
    await narrow();
    assert.ok(await ev('document.activeElement===previewProbe && previewProbe.getAttribute("role")==="button"'));
    await ev('previewProbe.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true}))');
    assert.equal(await ev('previewProbe.getAttribute("aria-expanded")'),"false");
    await key("Enter","Enter",13);
    assert.equal(await ev('previewProbe.getAttribute("aria-expanded")'),"true");
    await ev('previewProbe.style.maxWidth="100%";previewProbe.updatePreview()');
    await key(" ","Space",32);
    await wide();
    await ev('previewProbe.closest("article").querySelector("button").focus()');
    assert.ok(await ev('!previewProbe.hasAttribute("tabindex") && !previewProbe.hasAttribute("title")'));
    console.log(mode,"resize, expand, collapse, IME and blur passed");
  } finally {
    await ev('probeLine.textContent=savedLine;previewProbe.style.removeProperty("max-width");previewProbe.updatePreview()');
  }
};
