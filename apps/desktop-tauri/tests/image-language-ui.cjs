const assert=require("node:assert/strict");

module.exports=async(page,selector,expected,capture)=>{
  const language=await page.eval("window.wincmuxI18n.language");
  const read=()=>page.eval(`(()=>{
    const root=document.querySelector('${selector}');
    const copy=root.cloneNode(true);
    copy.querySelectorAll("[data-i18n-ignore]").forEach(el=>el.remove());
    return [copy.textContent,...Array.from(copy.querySelectorAll("[aria-label],[title],[placeholder]"),
      el=>[el.title,el.getAttribute("aria-label"),el.getAttribute("placeholder")].join(" "))].join(" ");
  })()`);
  const before=await read();
  try {
    await page.eval("window.wincmuxI18n.setLanguage('en',false)");
    const en=await read();
    if(capture)await capture();
    assert.doesNotMatch(en,/[가-힣]/);
    for(const key of expected)assert.ok(en.includes(key),key+" missing in "+en);
  } finally {
    await page.eval(`window.wincmuxI18n.setLanguage("${language}",false)`);
  }
  assert.equal(await read(),before);
};
