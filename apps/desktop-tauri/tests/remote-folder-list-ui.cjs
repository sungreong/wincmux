const assert = require("node:assert/strict");
const {until} = require("./benchmark.cjs");

async function mark(ev, name, icon) {
  await ev(`[...document.querySelectorAll("#environmentTabs .environment-label")]
    .find(node=>node.textContent===${JSON.stringify(name)}).closest(".environment-tab")
    .querySelector('[data-action="more"]').click()`);
  const selector = JSON.stringify('.terminal-context-menu:popover-open [data-action="'+icon+'"]');
  await until(()=>ev("!!document.querySelector("+selector+")"),"folder action "+icon);
  await ev("document.querySelector("+selector+").click()");
}

async function check(ev, name) {
  const visible = '[...document.querySelectorAll("#environmentTabs .environment-tab:not([hidden]) .environment-label")].map(n=>n.textContent)';
  const click = id => ev("document.getElementById("+JSON.stringify(id)+").click()");
  const current = () => ev("document.getElementById('directory').value");
  assert.equal((await ev(visible))[0],name);
  assert.equal(await ev('document.querySelector("#environmentTabs .folder-marks").dataset.pinned'), "true");
  await click("folderFavorites");
  assert.deepEqual(await ev(visible), ["tmp"]);
  await click("folderFavorites");
  for (const folder of ["/etc","/usr","/bin","/dev"]) {
    await ev(`document.getElementById("directory").value=${JSON.stringify(folder)};document.getElementById("targetForm").requestSubmit()`);
    await until(()=>ev("!document.getElementById('connect').disabled"),"open "+folder);
  }
  assert.equal(await ev("document.getElementById('folderPageStatus').textContent"),"2 / 2");
  assert.deepEqual(await ev(visible),["dev"]);
  await click("folderPrevious");
  assert.equal((await ev(visible))[0], name);
  assert.equal(await current(),"/dev");
  await click("folderCurrent");
  assert.deepEqual(await ev(visible),["dev"]);
  await click("folderPrevious");
  await mark(ev,"etc","pin");
  assert.equal((await ev(visible))[1],"etc");
  await mark(ev,"etc","pin");
  await ev('const sizeControl=document.getElementById("folderPageSize");sizeControl.value="15";sizeControl.dispatchEvent(new Event("change"))');
  assert.equal((await ev(visible)).length,6);
  await ev('document.getElementById("folderPageSize").value="5";document.getElementById("folderPageSize").dispatchEvent(new Event("change"))');
  await click("folderPrevious");
  console.log("Pin, favorites, paging, current-folder jump and page size passed");
}
module.exports = {mark,check};
