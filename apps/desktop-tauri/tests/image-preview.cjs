const assert = require("node:assert/strict");
const { until } = require("./benchmark.cjs");

async function writeImages(page,write) {
  for (const ext of ["png","jpg"]) {
    const uri = await page.eval(`(() => {
      const canvas=document.createElement("canvas");
      canvas.width=1200;canvas.height=800;
      const ctx=canvas.getContext("2d");
      ctx.fillStyle="#4084ba";ctx.fillRect(80,80,1040,640);
      ctx.fillStyle="white";ctx.font="bold 88px sans-serif";ctx.fillText("1200 × 800",160,360);
      return canvas.toDataURL("${ext==="png"?"image/png":"image/jpeg"}");
    })()`);
    write("preview."+ext,Buffer.from(uri.split(",")[1],"base64"));
  }
  write("broken.png",Buffer.from("not an image"));
}
async function verify(page,tree,shot) {
  const ev = text => page.eval(text);
  async function open(name) {
    await ev(`[...document.querySelectorAll('${tree} .file-tree-entry')].find(n=>n.textContent===${JSON.stringify(name)}).click()`);
  }
  for (const ext of ["png","jpg"]) {
    const name="preview."+ext;
    await open(name);
    await until(()=>ev(`document.querySelector('.image-fit img')?.alt.endsWith('${name}') && document.querySelector('.image-inspector small').textContent.includes('1200 × 800')`),name+" decoded");
    assert.ok(await ev("document.querySelector('.image-fit img').clientWidth <= document.querySelector('.image-viewport').clientWidth"));
    const toggleWide = "document.querySelector('.image-controls button:last-child').click()";
    await ev(toggleWide);
    assert.equal(await ev("document.querySelector("+JSON.stringify(tree)+").getClientRects().length"),0,"wide preview hides file tree");
    await ev(toggleWide);
    assert.ok(await ev("document.querySelector("+JSON.stringify(tree)+").getClientRects().length"),"file tree restored");
    if(ext==="png" && shot) await shot("image-preview");
    await ev("document.querySelector('.image-controls button:nth-child(2)').click()");
    assert.equal(await ev("document.querySelector('.image-viewport img').clientWidth"),1200);
    await ev("document.querySelector('.image-controls button:nth-child(4)').click()");
    assert.equal(await ev("document.querySelector('.image-viewport img').clientWidth"),1800);
    await ev("document.querySelector('.image-controls button:nth-child(3)').click()");
    assert.equal(await ev("document.querySelector('.image-viewport img').clientWidth"),1200);
    for(const color of ["light","dark","grid"]) {
      await ev(`var select=document.querySelector('.image-controls select');select.value='${color}';select.dispatchEvent(new Event('change'))`);
      assert.equal(await ev("document.querySelector('.image-viewport').dataset.background"),color);
    }
    await ev("document.querySelector('.image-controls button').click()");
    assert.ok(await ev("!!document.querySelector('.image-fit')"));
  }
  await open("broken.png");
  await until(()=>ev("document.querySelector('.image-controls')?.hidden && !!document.querySelector('.image-inspector small').textContent"),"decode failure");
}
module.exports = {writeImages,verify};
