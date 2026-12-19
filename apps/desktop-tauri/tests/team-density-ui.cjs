const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const hidden = require("./check-hidden-window.cjs");

module.exports = async (page, child, mode) => {
  const ev = code => page.eval(code);
  const dir = process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
  const language = await ev("wincmuxI18n.language");
  const count = await ev("document.querySelectorAll('.team-member-grid .team-row').length");
  assert.ok(count);
  const original = await hidden(page,child);
  const pick = id => ev(`document.querySelector('[data-team-key="density-${id}"]').click()`);
  const heights = [];
  try {
    await ev("wincmuxI18n.setLanguage('ko',false)");
    for (const id of ["simple","summary","detail"]) {
      await pick(id);
      assert.equal(await ev("localStorage.getItem('wincmux.team.density')"),id);
      const state = await ev(`(()=>{
        const view=document.querySelector('#teamView');
        const buttons=[...view.querySelectorAll('.team-density button')];
        const rows=[...view.querySelectorAll('.team-member-grid article')];
        return {
          titles:buttons.map(b=>b.title),
          pressed:buttons.filter(b=>b.ariaPressed==="true").map(b=>b.dataset.teamKey),
          valid:buttons.every(b=>b.title===b.ariaLabel && b.querySelector("svg") && b.offsetWidth===32 && b.offsetHeight===32),
          count:rows.length, height:rows[0].offsetHeight,
          reports:rows.filter(r=>r.querySelector(".team-short-report")).length,
          text:rows.map(r=>r.innerText).join(" ")
        }
      })()`);
      assert.deepEqual(state.titles,["간략 보기","요약 보기","상세 보기"]);
      assert.deepEqual(state.pressed,["density-"+id]);
      assert.ok(state.valid);
      assert.equal(state.count,count);
      assert.equal(state.reports,id==="summary"?count:0);
      if(id==="summary") assert.match(state.text,mode==="local"?/Result 1/:/report ready/);
      heights.push(state.height);
      if(dir){
        const shot=await page.request("Page.captureScreenshot",{format:"png"});
        fs.writeFileSync(path.join(dir,mode+"-"+id+".png"),Buffer.from(shot.data,"base64"));
      }
      if(id==="detail")continue;
      await ev("document.querySelector('#teamView').style.cssText='width:320px;flex:none'");
      assert.ok(await ev(`(()=>{
        const view=document.querySelector('#teamView');
        return view.scrollWidth<=view.clientWidth+1 && [...view.querySelectorAll('.team-short-row')].every(r=>r.scrollWidth<=r.clientWidth+1)
      })()`),mode+" narrow "+id);
      await ev("document.querySelector('#teamView').removeAttribute('style')");
    }
    assert.ok(heights[0]<heights[1] && heights[1]<heights[2],JSON.stringify(heights));
    await pick("summary");
    await ev("wincmuxI18n.setLanguage('en',false)");
    assert.deepEqual(await ev("[...document.querySelectorAll('.team-density button')].map(b=>b.title)"),["Brief view","Summary view","Detailed view"]);
    await ev("document.querySelector('[data-team-key=feed]').click()");
    assert.equal(await ev("document.querySelectorAll('#teamView > .team-short-row .team-short-report').length"),count);
    await ev("document.querySelector('[data-team-key=cards]').click()");
    assert.equal(await ev("document.querySelectorAll('.team-member-grid .team-short-row').length"),count);
    console.log(mode,"team view densities passed",heights);
  } finally {
    await ev(`document.querySelector('#teamView').removeAttribute('style');wincmuxI18n.setLanguage('${language}',false)`);
    await pick("detail");
    assert.deepEqual(await hidden(page,child),original);
  }
};
