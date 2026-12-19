const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const checkHidden = require("./check-hidden-window.cjs");
const {until} = require("./benchmark.cjs");

module.exports = async function verify(page,child) {
  const run = source=>page.eval(source);
  const capture = async name=>{
    if (!process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) return;
    await checkHidden(page,child);
    await run("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    const shot = await page.request("Page.captureScreenshot",{format:"png"});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,name+".png"),Buffer.from(shot.data,"base64"));
  };
  const initial = await checkHidden(page,child);
  try {
    await checkHidden(page,child,[1440,840]);
    assert.ok(await run("document.querySelector('#compactPanes svg').checkVisibility()"));
    await run(`window.poSetup = async count=>{
      while(leafPanes().length<count) await splitPaneInternal(leafPanes().at(-1).pane_id,"horizontal",{autoStartIfMissing:false});
      const items=[...paneSurface.querySelectorAll(".pane-leaf")].map(node=>node.dataset.paneId);
      const workspace_id=state.selectedWorkspaceId;
      await rpc("layout.arrange",{workspace_id,rows:[items.slice(0,count/2),items.slice(count/2)]});
      await loadPanes(workspace_id);
      paneApi.renderPaneSurface(true);
      return items.length;
    }; window.poQuery = sel=>document.querySelector(sel);
    window.poSizes=()=>[...paneSurface.querySelectorAll('.pane-leaf')].map(item=>[item.offsetWidth,item.offsetHeight]);
    window.poSeed=async ()=>{
      for(let attempt=0;attempt<3;attempt++) for(const card of paneSurface.querySelectorAll('.pane-leaf')) {
        if(state.paneSessions[card.dataset.paneId])continue;
        await startSessionForPane(card.dataset.paneId,{force:true,cmd:${JSON.stringify(process.execPath)},args:[${JSON.stringify(path.join(__dirname,"agent-fixture.cjs"))}],cwd:${JSON.stringify(__dirname)},focusTerm:false});
      }
      await new Promise(resolve=>setTimeout(resolve,800));
      const now=Date.now();
      const names=['카드 배치 검토','권한 확인 대기','단위 테스트 통과','빌드 실패','로그 분석','문서 정리 완료','훅 검증','원격 연결 확인'];
      const data=['working','blocked','done','error','working','done','working','working'];
      const original=state.agentStates.get.bind(state.agentStates);
      const rows=new Map();
      state.agentStates.get=id=>rows.get(id)||original(id);
      [...paneSurface.querySelectorAll('.pane-leaf')].forEach((card,i)=>{
        const id=state.paneSessions[card.dataset.paneId];
        if(!id) throw Error("Missing session "+i+" / "+JSON.stringify([state.paneSessions,card.dataset.paneId,state.sessions.length]));
        const end=now-i*3000;
        const hook={provider:['codex','claude','cursor-agent'][i%3],steps:[['request',end-(i===5?1200:8500)]]};
        if(data[i]==='done') hook.steps.push(['done',end]);
        rows.set(id,{state:data[i],hook,source:'hook',changed_at_ms:end,work_request:names[i],work_reply:names[i]});
      });
      wincmuxPaneOverview.refresh();
    }; true`);
    for (const count of [4,6,8]) {
      assert.equal(await run("poSetup("+count+")"),count);
      await until(()=>run("poSizes().every(([w,h])=>w>50 && h>50)"),'pane dimensions');
      await run("poQuery('#compactPanes').click()");
      assert.equal(await run("document.querySelectorAll('.po-open').length"),count);
      await run("poQuery('.po-close').click()");
      console.log(count,'panes');
    }
    await run("window.addEventListener('error',e=>window.poErr=e.message);poSeed()");
    await until(()=>run("[...document.querySelectorAll('.po-mini')].some(el=>el.checkVisibility())"),"mini layout",5000).catch(async e=>{
      throw Error(e.message+await run("JSON.stringify([poSizes(),[...document.querySelectorAll('.pane-leaf')].map(c=>c.dataset.paneSize)])"));
    });
    const before=await run("poSizes()");
    await capture("mini-panes");
    const point = await run("(()=>{const r=[...document.querySelectorAll('.po-mini')].find(el=>el.checkVisibility()).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
    for(const type of ["mousePressed","mouseReleased"]) await page.request("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1});
    await until(()=>run("poSizes().filter(([w])=>w>0).length===1"),"expanded mini");
    await run("poQuery('#compactPanes').click()");
    assert.deepEqual(await run("poSizes()"),before);
    await run("poQuery('#compactPanes').click();poQuery('[data-view=cards].po-mode').click()");
    assert.equal(await run("poQuery('.po-open').dataset.status"),"blocked");
    await capture("pane-cards");
    await run("poQuery('.po-attention').click()");
    assert.equal(await run("document.querySelectorAll('.po-open').length"),2);
    await run("poQuery('.po-attention').click();poQuery('.po-mode[data-view=table]').click()");
    await run("window.poSort=order=>{const select=poQuery('.po-filters select');select.value=order;select.dispatchEvent(new Event('change'))};poSort('fast')");
    assert.match(await run("poQuery('.po-table tbody tr').textContent"),/문서 정리 완료/);
    assert.ok(await run("poQuery('.po-table tbody tr .po-first')?.textContent.includes('1.2')"));
    await capture("pane-table");
    await run("poSort('recent')");
    assert.match(await run("poQuery('.po-table tbody tr').textContent"),/단위 테스트 통과/);
    await run("poQuery('.po-open').click()");
    await until(()=>run("poSizes().filter(([w])=>w>0).length===1"),"zoom");
    await run("poQuery('#compactPanes').click()");
    assert.ok(await run("poQuery('.pane-overview').open && document.activeElement.matches('.po-open')"));
    await run("poQuery('.po-close').click()");
    assert.deepEqual(await run("poSizes()"),before);
    assert.equal(await run("window.poErr || null"),null);
    console.log('Pane overview, order, focus, filter and restore verified');
  } finally {await checkHidden(page,child,initial);}
};
