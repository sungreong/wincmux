const assert = require("node:assert/strict");
const {until} = require("./benchmark.cjs");

module.exports = async function customAccount(page,program,run,read,launched) {
  const ev=js=>page.eval(js);
  const click = label=>ev("[...document.querySelectorAll('.custom-agents button')].find(b=>b.textContent==="+JSON.stringify(label)+").click()");
  const open=()=>ev("document.querySelector("+JSON.stringify(program)+").click()");
  await open();
  await click("+ 에이전트 등록");
  await ev("var inputs=document.querySelectorAll('.account-dialog form input');"+JSON.stringify(["Fixture","Work",JSON.stringify(run),JSON.stringify(read)])+".forEach((value,i)=>inputs[i].value=value);inputs[0].form.requestSubmit()");
  await click("사용량 조회");
  await until(()=>ev("document.querySelector('.custom-agents progress')?.value===37"),"registered provider quota");
  assert.ok(await ev("document.querySelector('.custom-agents article').innerText.includes('초기화')"));
  await click("실행");
  await until(launched,"custom provider launched");
  await open();
  await click("등록 해제");await click("등록 해제 확인");
  assert.equal(await ev("document.querySelectorAll('.custom-agents article').length"),0);
  await ev("document.querySelector('.account-dialog').close()");
};
