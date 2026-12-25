const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {until,connect} = require("./benchmark.cjs");

module.exports = async function verifyComposer(main, remote, mode, port, app) {
  const artifacts = path.resolve(__dirname, "../../../artifacts/terminal-input");
  fs.mkdirSync(artifacts, {recursive:true});
  const ev = script => remote.eval(script);
  await ev(`(() => {
    const select = document.getElementById("fontScaleSelect");
    document.querySelector(".pane .remote-shell-composer input").value = "draft";
    window.wincmuxInput.change("modal",false);
    select.value = "120";
    select.dispatchEvent(new Event("change"));
  })()`);
  await until(() => ev('document.querySelector(".pane .open-terminal-input").offsetWidth >= 28 && !document.querySelector(".pane .remote-shell-composer").offsetHeight'), "compact header");
  await until(() => main.eval('document.getElementById("inputPlacement").value==="modal"'),"shared input setting");
  await ev('document.querySelector(".pane .open-terminal-input").click()');
  assert.equal(await ev('document.activeElement.matches(".remote-input-dialog[open] input") && document.activeElement.value === "draft"'),true);
  fs.writeFileSync(path.join(artifacts,mode + "-composer.png"), Buffer.from((await remote.request("Page.captureScreenshot",{format:"png"})).data,"base64"));
  await ev('document.querySelector(".remote-input-dialog[open] .icon-control").click()');
  await until(() => ev('document.querySelector(".pane > .remote-shell-composer") && document.activeElement.classList.contains("xterm-helper-textarea")'),"return to terminal");
  await ev('window.wincmuxInput.change("dock")');
  assert.equal(await ev('document.querySelector(".pane > .remote-shell-composer input").value'),"draft");
  const size = () => ev('document.querySelector(".pane .xterm-screen").offsetHeight / document.querySelector(".pane .xterm-rows").childElementCount');
  const large = await size();
  await ev('document.getElementById("fontScaleResetBtn").click()');
  await until(async () => (await size()) < large, "remote font reset");
  await ev('document.querySelector(".remote-shell-composer .detach-input").click()');
  const f=await connect(port,app,p=>p.url.includes("floating-input.html"));
  try {
    await until(()=>f.eval('document.querySelector("#draft")?.value==="draft"'),"remote draft");
    assert.equal(await f.eval('document.querySelector("#kind").textContent'),mode==="docker"?"Docker":"SSH");
    fs.writeFileSync(path.join(artifacts,"floating-"+mode+".png"), Buffer.from((await f.request("Page.captureScreenshot",{format:"png"})).data,"base64"));
    await main.eval("window.wincmuxInput.activate()");
    await until(()=>f.eval('document.querySelector("#draft").disabled'),"inactive local target");
    await ev('window.wincmuxInput.activate()');
    await until(()=>f.eval('document.querySelector("#draft").value==="draft"'),"remote selected again");
    await f.eval('document.querySelector("#draft").value="echo FLOATING-QA-OK";document.querySelector("#draft").dispatchEvent(new Event("input"));document.querySelector("#send").click()');
    await until(()=>f.eval('!document.querySelector("#draft").value && !document.querySelector("#draft").disabled'),"shell sent");
    await until(()=>ev('document.querySelector(".xterm-rows").textContent.split("FLOATING-QA-OK").length>=3'),"shell received");
    await f.eval('document.querySelector("#dock").click()');
    await until(()=>ev('document.querySelector(".remote-shell-composer input").offsetHeight>0'),"remote re-dock");
  }finally { f.close(); }
  console.log(mode + " floating input, transfer, shell send, re-dock, modal and font passed");
};
