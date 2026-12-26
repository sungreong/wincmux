const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {until}=require("./benchmark.cjs");

module.exports=async(main,page,sid)=>{
  const ev=script=>page.eval(script);
  const draft=value=>ev(`(()=>{
    const d=document.querySelector("#draft");
    d.value=${JSON.stringify(value)};
    d.dispatchEvent(new Event("input",{bubbles:true}));
  })()`);
  const waitDraft=text=>until(()=>main.eval(`document.querySelector("#terminalPromptText").value===${JSON.stringify(text)}`),"host draft");
  const shot=async name=>{
    const png=await page.request("Page.captureScreenshot",{format:"png",fromSurface:true});
    fs.writeFileSync(path.resolve(__dirname,"../../../artifacts/terminal-input/floating-queue-"+name+".png"),Buffer.from(png.data,"base64"));
  };
  const hidden=async()=>{
    const size=await main.eval(`(async()=>{
      const Window=window.__TAURI__.window.getCurrentWindow().constructor;
      const target=new Window('floating-input',{skip:true});
      return !await target.isVisible() && await target.innerSize();
    })()`);
    assert.ok(size && await ev(`Math.abs(innerWidth*devicePixelRatio-${size.width})<=1 && Math.abs(innerHeight*devicePixelRatio-${size.height})<=1`));
  };
  await until(()=>ev('!document.querySelector("#draft").readOnly'),"queue active");
  assert.match(await ev('document.querySelector("#queue .row button").title'),/건너뛰고|Skip the queue/);
  await hidden();
  try{
    await page.request("Emulation.setDeviceMetricsOverride",{width:320,height:180,deviceScaleFactor:1,mobile:false});
    await until(()=>ev("innerWidth===320 && innerHeight===180"),"queue narrow viewport");
    await shot("small");
    assert.ok(await ev(`(()=>{
      const list=document.querySelector("#queue .rows");
      const box=list.getBoundingClientRect();
      return list.scrollWidth<=list.clientWidth+1 && [...list.querySelectorAll("button")].every(button=>{
        const r=button.getBoundingClientRect();
        return r.width>=24 && r.height>=24 && r.top>=box.top-1 && r.bottom<=box.bottom+1;
      });
    })()`),"all three actions fit without scrolling");
  }finally{
    await page.request("Emulation.clearDeviceMetricsOverride");
    await hidden();
  }
  await ev('document.querySelector("#queue .row button:last-of-type").click()');
  await until(()=>ev('document.querySelector("#queue .row button")?.getAttribute("aria-label")?.includes("복원")'),"cancelled input");
  assert.equal(await ev('document.querySelectorAll("#queue .row button svg").length'),2);
  await draft("보존할 초안");
  await waitDraft("보존할 초안");
  await ev('document.querySelector("#queue .row button").focus()');
  await ev('document.activeElement.click()');
  await until(()=>ev('document.querySelector("#state").innerText.includes("작성 중인 내용")'),"restore blocked notice");
  assert.ok(await ev('document.activeElement===document.querySelector("#queue .row button")'));
  assert.equal(await ev('document.querySelector("#draft").value'),"보존할 초안");
  await shot("restore");
  await draft("");
  await waitDraft("");
  await ev('document.querySelector("#queue .row button").click()');
  await waitDraft("UI no-hook reservation");
  await until(()=>ev('document.querySelector("#draft").value==="UI no-hook reservation" && !document.querySelector("#queue .row")'),"cancelled prompt restored");
  const pending=await main.eval(`rpc("followup.list",{session_id:${JSON.stringify(sid)},queue_only:true}).then(r=>r.items.length)`);
  assert.equal(pending,0);
  await main.eval(`(async()=>{
    for(let i=0;i<5;i++)await rpc("followup.schedule",{session_id:${JSON.stringify(sid)},prompt:"Queue "+i,delivery_mode:"after_completion"});
    await window.wincmuxFollowups.refresh();
  })()`);
  await until(()=>ev('document.querySelectorAll("#queue .row").length===5'),"multiple reservations");
  const before=await ev(`(()=>{
    const list=document.querySelector("#queue .rows");
    document.querySelector("#queue summary").click();
    list.scrollTop=list.scrollHeight;
    const button=list.querySelector(".row:last-child button:nth-of-type(2)");
    button.focus({preventScroll:true});
    const id=button.closest(".row").dataset.id, top=list.scrollTop;
    button.click();
    return {id,top};
  })()`);
  assert.ok(before.top>0);
  await until(()=>ev('document.activeElement.title?.includes("재개")'),"resume focused inside expanded queue");
  assert.deepEqual(await ev(`({id:document.activeElement.closest(".row").dataset.id,top:document.querySelector("#queue .rows").scrollTop})`),before);
  console.log("Queue controls, cancel, draft protection and restore passed");
};
