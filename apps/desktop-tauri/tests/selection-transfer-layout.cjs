"use strict";
// Dialog geometry, filtering and keyboard checks with many targets, in an isolated hidden window.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {randomUUID} = require("node:crypto");
const {spawn} = require("node:child_process");
const {setTimeout: sleep} = require("node:timers/promises");
const {until, portNumber, connect} = require("./benchmark.cjs");
const {executable: exe, injectSource, isolatedAccounts, injectSourceAssets} = require("./selection-transfer-assets.cjs");

async function main() {
  const port = await portNumber();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-transfer-"));
  const artifacts = path.resolve(__dirname, "../../../artifacts/selection-transfer");
  fs.mkdirSync(artifacts, {recursive:true});
  const accounts = isolatedAccounts(temp);
  const child = spawn(exe, ["--benchmark-hidden"], {windowsHide:true, stdio:"ignore", env:{
    ...accounts.env, WINCMUX_TEST_CORE_EXE:path.join(path.dirname(exe),"wincmux-core.exe"),
    WINCMUX_TAURI_DATA_DIR:path.join(temp,"data"), WINCMUX_TAURI_PIPE:"\\\\.\\pipe\\transfer-"+randomUUID(),
    WEBVIEW2_USER_DATA_FOLDER:path.join(temp,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-address=127.0.0.1 --remote-debugging-port="+port+" --disable-background-timer-throttling --disable-renderer-backgrounding"
  }});
  let page, assets;
  const ev = s => page.eval(s);
  const shot = async name => fs.writeFileSync(path.join(artifacts,name+".png"),
    Buffer.from((await page.request("Page.captureScreenshot",{format:"png"})).data,"base64"));
  const key = async (key,code,extra={}) => {
    for (const type of ["keyDown","keyUp"]) await page.request("Input.dispatchKeyEvent",
      {type,key,code:key,windowsVirtualKeyCode:code,...(key==="Enter"&&type==="keyDown"?{text:"\r"}:{}),...extra});
  };
  const type = text => page.request("Input.insertText",{text});
  const size = (width,height) => page.request("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
  const hidden = async () => assert.equal(await ev("window.__TAURI__.window.getCurrentWindow().isVisible()"),false);
  // Every fourth agent shares a group; names, tools and one very long label mimic a busy workspace.
  const open = (count,wait=0) => ev(`(()=>{
    document.querySelector(".selection-transfer[open]")?.close();
    const groups=["Backend","프런트엔드","Release checks","문서"], tools=[["claude","Claude Code"],["codex","Codex"],["cursor-agent","Cursor"]];
    window.qaPicked=[]; window.qaCopied=null;
    const rows=Array.from({length:${count}},(_,i)=>({id:"p"+i,version:"s"+i,group:groups[i%4],
      name:i===5?"결제 서비스 회귀 테스트와 아주 긴 이름을 가진 터미널 ".repeat(4).trim():"Terminal "+(i+1),provider:tools[i%3][0],tool:tools[i%3][1]}));
    window.wincmuxTerminalCopy.chooseTarget({fields:[],targets:async()=>{await new Promise(r=>setTimeout(r,${wait}));return rows},
      select:async row=>{window.qaPicked.push(row.version)}},"RAW",text=>{window.qaCopied=text});
  })()`);
  const state = () => ev(`(()=>{
    const d=document.querySelector(".selection-transfer[open]"); if(!d) return null;
    const box=e=>{const r=e.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}};
    const list=d.querySelector(".transfer-targets"), search=d.querySelector(".transfer-search");
    const rows=[...list.children].filter(b=>!b.hidden), a=document.activeElement;
    return {vw:innerWidth,vh:innerHeight,dialog:box(d),list:box(list),search:box(search),searchHidden:search.hidden,
      scrollX:d.scrollWidth-d.clientWidth,scrollY:d.scrollHeight-d.clientHeight,listX:list.scrollWidth-list.clientWidth,
      actions:[...d.querySelectorAll(":scope > button")].map(box),
      rows:rows.map(b=>({...box(b),number:b.querySelector(".transfer-number").textContent,label:b.getAttribute("aria-label")})),
      tabStops:rows.filter(b=>b.tabIndex===0).length,status:d.querySelector("[role=status]").textContent,
      empty:getComputedStyle(d.querySelector(".transfer-empty")).display!=="none",
      focus:a===search?"search":rows.includes(a)?a.querySelector(".transfer-number").textContent:a.textContent,query:search.value};
  })()`);
  async function ready(count) {
    await open(count);
    await until(async()=>(await state())?.rows.length===count,"targets "+count,4000);
  }
  function layout(s,label) {
    const d=s.dialog;
    assert.ok(Math.abs(d.left-(s.vw-d.right))<=1.5 && Math.abs(d.top-(s.vh-d.bottom))<=1.5, label+" centered "+JSON.stringify(d));
    assert.ok(d.left>=8 && d.top>=8, label+" inside the window");
    assert.ok(s.scrollX<=0 && s.listX<=0, label+" no sideways scrolling");
    assert.ok(s.actions.every(a=>a.left>=d.left && a.right<=d.right && a.height>=32), label+" actions fit");
    assert.ok(s.actions[0].right<=s.actions[1].left && s.actions[0].top===s.actions[1].top, label+" actions do not overlap");
    if (s.rows.length) {
      assert.ok(s.list.bottom<=s.actions[0].top && s.list.height>=44, label+" list above actions");
      assert.ok(s.rows.every((r,i,a)=>r.height>=32 && (!i || r.top>=a[i-1].bottom)), label+" rows do not overlap");
    }
    if (!s.searchHidden) assert.ok(s.search.bottom<=s.list.top && s.search.height===32, label+" search above list");
  }
  try {
    const startup = setTimeout(()=>child.kill(),30000);
    try { page = await connect(port,child); } finally { clearTimeout(startup); }
    await until(()=>ev('typeof state!=="undefined" && state.bootstrapReady').catch(()=>false),"first load");
    console.log((injectSource ? "NOT A RELEASE CHECK: injected source into " : "Embedded UI: ")+exe);
    if (injectSource) {
      assets = await injectSourceAssets(port);
      await until(()=>page.eval('!window.qaStalePage && typeof state!=="undefined" && state.bootstrapReady && !!window.wincmuxTerminalCopy').catch(()=>false),"reload");
      assets.check();
    }
    await until(accounts.checked,"isolated Cursor sign-in check",20000);
    await hidden();
    for (const surface of ["local","remote"]) {
      if (surface==="remote") {
        await ev('void setTimeout(()=>{location.href="/ssh-workspace.html"},0)');
        await until(()=>ev('location.pathname==="/ssh-workspace.html" && document.readyState==="complete" && !!window.wincmuxTerminalCopy').catch(()=>false),"remote page");
      }
      for (const language of ["ko","en"]) {
        await ev('window.wincmuxI18n.setLanguage?.("'+language+'")');
        for (const [width,height] of [[1440,860],[900,640],[420,720],[320,480],[640,320]]) {
          await size(width,height);
          assert.deepEqual(await ev("[innerWidth,innerHeight]"),[width,height]);
          for (const count of [0,1,2,24]) {
            await open(count);
            await until(async()=>{const s=await state();return s?.rows.length===count && !/Checking|확인 중/.test(s.status)},"targets",4000);
            const s=await state();
            layout(s,[surface,language,width+"x"+height,count].join(" "));
            assert.equal(s.searchHidden,count<2);
            if (count===24 && width!==900) await shot(["picker",surface,language,width].join("-"));
          }
        }
      }
      console.log("PASS "+surface+" layout");
      await size(900,640);
      await ev('window.wincmuxI18n.setLanguage?.("ko")');
      // Typing right after opening must reach the search field, without a click or Tab.
      await ready(2);
      await type("codex");
      const typed=await state();
      assert.deepEqual([typed.focus,typed.query,typed.rows.map(r=>r.number)],["search","codex",["2"]]);
      // Holding the Enter that opened the dialog must not choose the only target.
      await ready(1);
      assert.equal((await state()).focus,"1");
      const held={type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13,text:"\r",autoRepeat:true};
      for (let i=0;i<3;i++) await page.request("Input.dispatchKeyEvent",held);
      assert.deepEqual(await ev("qaPicked"),[],"held Enter on a row must not choose");
      await key("Enter",13);
      await until(()=>ev("qaPicked.length===1"),"single target",3000);
      // A user who already moved to Cancel keeps that focus when the list arrives.
      for (const count of [1,24]) {
        await open(count,400);
        assert.match((await state()).focus,/복사/);
        await key("Tab",9);
        assert.match((await state()).focus,/취소/);
        await until(async()=>(await state()).rows.length===count,"late targets",4000);
        assert.match((await state()).focus,/취소/,"focus must not be stolen");
      }
      // Keys pressed while Hangul is being composed belong to the IME.
      await ready(24);
      await page.request("Input.imeSetComposition",{text:"문서",selectionStart:2,selectionEnd:2});
      for (const name of ["Enter","ArrowDown","Escape"]) await page.request("Input.dispatchKeyEvent",
        {type:"rawKeyDown",key:name,code:name,windowsVirtualKeyCode:229});
      const composing=await state();
      assert.deepEqual([composing?.focus,composing?.query,composing?.rows.length],["search","문서",6]);
      assert.deepEqual(await ev("qaPicked"),[],"composition must not choose");
      await type("문서");
      assert.equal((await state()).query,"문서");
      await ready(24);
      const full=await state();
      assert.equal(full.focus,"search");
      assert.equal(full.tabStops,1);
      const query = async text => {
        await ev('(()=>{const s=document.querySelector(".transfer-search");s.focus();s.select()})()');
        if (text) await type(text); else await key("Delete",46);
        return state();
      };
      const numbers = s => s.rows.map(r=>Number(r.number));
      const every = (n,r) => Array.from({length:24},(_,i)=>i+1).filter(i=>(i-1)%n===r);
      assert.deepEqual(numbers(await query("CODEX")),every(3,1),"agent");
      assert.deepEqual(numbers(await query("backend")),every(4,0),"group");
      assert.deepEqual(numbers(await query("프런트엔드")),every(4,1),"Korean group");
      assert.deepEqual(numbers(await query("backend claude")),every(12,0),"group and agent");
      assert.deepEqual(numbers(await query("터미널 12")),[12],"localized name");
      assert.deepEqual(numbers(await query("terminal 12")),[12],"original name");
      assert.deepEqual(numbers(await query("결제")),[6],"custom name");
      const one=await query("7");
      assert.deepEqual(numbers(one),[7],"exact number");
      assert.match(one.status,/24.*1/);
      const none=await query("없는 이름");
      assert.equal(none.rows.length,0);
      assert.equal(none.empty,true);
      for (const s of [one,none]) assert.deepEqual([s.dialog,s.search],[full.dialog,full.search],"filtering must not move the dialog");
      if (surface==="local") await shot("picker-empty");
      await key("Enter",13);
      await key("ArrowDown",40);
      assert.equal((await state()).focus,"search");
      await key("Escape",27);
      const cleared=await state();
      assert.deepEqual([cleared.query,cleared.rows.length,cleared.empty,cleared.focus],["",24,false,"search"]);
      await key("Enter",13);
      assert.equal((await state()).focus,"1","Enter without a search must not choose");
      assert.deepEqual(await ev("qaPicked"),[]);
      await key("ArrowDown",40);
      assert.equal((await state()).focus,"2");
      await key("End",35);
      const last=await state();
      assert.equal(last.focus,"24");
      assert.ok(last.rows[23].bottom<=last.list.bottom+1,"focused row is visible");
      await key("ArrowDown",40);
      assert.equal((await state()).focus,"24");
      await key("Home",36);
      await key("ArrowUp",38);
      assert.equal((await state()).focus,"search");
      await key("Tab",9);
      assert.equal((await state()).focus,"1");
      await key("Tab",9);
      assert.match((await state()).focus,/복사|Copy/,"list is one Tab stop");
      await query("backend");
      await key("Enter",13);
      assert.deepEqual(await ev("qaPicked"),[],"ambiguous Enter must not choose");
      await query("7");
      await page.request("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13,text:"\r",autoRepeat:true});
      assert.deepEqual(await ev("qaPicked"),[],"held Enter must not choose");
      await query("7");
      await key("Enter",13);
      await until(()=>ev("qaPicked.length===1"),"choice",3000);
      assert.deepEqual(await ev("qaPicked"),["s6"]);
      // This source rejects the target, so the dialog stays open with focus and text intact.
      const failed=await until(async()=>{const s=await state();return /복사할 수/.test(s.status)&&s},"unavailable target",3000);
      assert.deepEqual([failed.focus,failed.query],["search","7"]);
      await ev('document.querySelector(".selection-transfer > button").click()');
      assert.equal(await ev("qaCopied"),"RAW");
      await key("Escape",27);
      await key("Escape",27);
      assert.equal(await state(),null);
      console.log("PASS "+surface+" filter, keyboard, empty result, rejected target");
    }
    await page.request("Emulation.clearDeviceMetricsOverride",{});
  } catch(error) {
    console.error(error);
    if (page) { console.error(JSON.stringify(await state().catch(()=>null))?.slice(0,900)); await shot("layout-failure").catch(()=>{}); }
    throw error;
  } finally {
    if (page) {
      await page.request("Emulation.clearDeviceMetricsOverride",{},1500).catch(()=>{});
      if (await ev('location.pathname==="/ssh-workspace.html"').catch(()=>false)) {
        await ev('void setTimeout(()=>{location.href="/index.html"},0)').catch(()=>{});
        await until(()=>ev('typeof state!=="undefined" && state.bootstrapReady').catch(()=>false),"cleanup page",8000).catch(()=>{});
      }
      await page.eval("rpc('runtime.shutdown_all',{confirmed:true})",3000).catch(e=>console.error("shutdown",e.message));
      await page.eval("window.__TAURI__.window.getCurrentWindow().close()",1500).catch(()=>{});
      page.close();
    }
    assets?.close();
    await sleep(1000);
    if (child.exitCode===null) child.kill();
    if (path.dirname(temp)===os.tmpdir() && path.basename(temp).startsWith("wincmux-transfer-"))
      fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
