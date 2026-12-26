const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {until} = require("./benchmark.cjs");

// Called after the error-center checks, in a disposable hidden WebView.
module.exports = async (page, mode, child) => {
  await require("./check-hidden-window.cjs")(page,child);
  const setup = async () => {
    const panel = document.querySelector("#notificationPanel,#workspaceAlertDialog");
    const text = "추가로 시간 제한 없이 읽기 전용으로 검증해 주세요.\n" +
      "src/controller/WorkspaceShortcutController.java ".repeat(12) + "마지막 줄";
    const items = [text,"짧은 알림",text].map((body,i)=>({
      id:String(i),workspace_name:"WinCMux · /home/development/very-long-folder",
      created_at:new Date(Date.now()-2*3600000).toISOString(),title:"Claude Code · Completed · WinCMux",
      agent:"claude",request:i===1 ? "" : "요청한 파일의 단축키를 확인해 주세요.",result:body,body
    }));
    const request = async args => args.group_by
      ? {groups:[{group_key:"2026-12-18",total:items.length,unread:items.map(row=>row.id)}]}
      : {items,has_more:false};
    document.querySelector("#activityPicker button:last-child").click();
    const views = document.getElementById("noticeViews");
    const clone = views.cloneNode(true);
    views.replaceWith(clone);
    clone.querySelectorAll("#noticeHidden,.notice-age-filters,.history-hide-feedback").forEach(el=>el.remove());
    window.wincmuxNotificationPanel.workspaceLabel(panel.querySelector("#markLatestReadBtn"),"WinCMux-긴-워크스페이스-이름-테스트");
    notificationTimeline(clone.querySelector("ul"),request,()=>items,()=>{},()=>{},()=> "Resume conversation");
    document.querySelector("#noticeTimeline").click();
    const picker=document.createElement("div");
    picker.append(document.createElement("button"));
    const task=window.wincmuxTaskHistory({picker,panel:document.getElementById("activityList"),
      load:request,workspace:()=>"test",selectHistory:()=>{},request});
    window.showTasksForTest=()=>{
      document.querySelector("#activityPicker button:nth-child(2)").click();
      clone.hidden=true;
      panel.querySelectorAll(".task-history").forEach(el=>el.hidden=true);
      task.show(true);
    };
  };
  const problem = await page.eval("("+setup+")().catch(e=>String(e)+e.stack)");
  if (problem) throw Error(problem);
  async function capture(name) {
    const dir = process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
    if (!dir) return;
    const clip = await page.eval('(()=>{const b=document.querySelector("#notificationPanel,#workspaceAlertDialog").getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:Math.min(720,b.height),scale:1}})()');
    const {data}=await page.request("Page.captureScreenshot",{format:"png",clip});
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,mode+"-"+name+".png"),Buffer.from(data,"base64"));
  }
  const check = (selector, tasks) => {
    const list = document.querySelector(selector);
    const panel = list.closest("#notificationPanel,#workspaceAlertDialog");
    const issues=[];
    const aligned = sel=>{
      const elements=[...panel.querySelector(sel).children].filter(n=>n.clientWidth && !n.matches("input[type=search]"));
      if(sel===".notice-age-filters"){
        const field=panel.querySelector(sel+" input[type=search]");
        if(!field?.clientWidth || field.getBoundingClientRect().bottom>panel.getBoundingClientRect().bottom+1) issues.push("search clipped");
      }
      const y=elements.map(n=>n.getBoundingClientRect()).map(r=>r.top+r.height/2);
      if (y.length<3 || Math.max(...y)-Math.min(...y)>2) issues.push(sel+" wraps");
    };
    if (!tasks) {
      for (const sel of [".notif-actions","#noticeViews nav",".notice-age-filters","#noticeTimelineList header"]) aligned(sel);
      if (!panel.querySelector(".period-read svg")) issues.push("missing period icon");
    }
    const panelRect = panel.getBoundingClientRect();
    for (const button of panel.querySelectorAll("button,select")) {
      const bounds = button.getBoundingClientRect();
      if (bounds.width && (bounds.left < panelRect.left || bounds.right > panelRect.right+1)) issues.push(button.id+" clipped");
    }
    const [long,short]=list.querySelectorAll("history-preview");
    if (!long || !short) return ["missing history"];
    if (long.getAttribute("aria-expanded")!=="false" || short.hasAttribute("role")) issues.push("overflow detection");
    const lineHeight=parseFloat(getComputedStyle(long).lineHeight);
    if (long.clientHeight>lineHeight*3+2 || !long.textContent.endsWith("마지막 줄")) issues.push("line clamp or source");
    const collapsed=long.clientHeight;
    long.click();
    if (long.clientHeight<=collapsed) issues.push("expand");
    long.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    if (long.clientHeight!==collapsed) issues.push("collapse");
    long.dispatchEvent(new KeyboardEvent("keydown",{key:" ",bubbles:true}));
    if (long.clientHeight<=collapsed) issues.push("space");
    long.click();
    if (list.scrollWidth>list.clientWidth+1 || panel.scrollWidth>panel.clientWidth+1) issues.push("overflow");
    if(issues.length) issues.push([...panel.children].map(n=>[n.id||n.className,n.clientWidth,n.scrollWidth]),getComputedStyle(panel).gridTemplateColumns);
    return issues;
  };
  for (const tasks of [false,true]) {
    if (tasks) await page.eval("showTasksForTest()");
    const selector = tasks?".task-history:not([hidden])":"#noticeTimelineList";
    await until(()=>page.eval('!!document.querySelector("'+selector+' history-preview[aria-expanded]")'),"expandable preview");
    for (const width of [240,280,520]) {
      await page.eval('(()=>{const handle=document.getElementById("rightResizeHandle");const press=key=>handle.dispatchEvent(new KeyboardEvent("keydown",{key}));press("Home");for(let i=240;i<'+width+';i+=10)press("ArrowLeft")})()');
      await new Promise(resolve=>setTimeout(resolve,160));
      await capture((tasks?"completed":"history")+width);
      const problems=await page.eval("("+check+")("+JSON.stringify(selector)+","+tasks+")");
      assert.deepEqual(problems,[],mode+" "+selector+" "+width+" "+JSON.stringify(problems));
    }
  }
  await require("./check-hidden-window.cjs")(page,child);
  console.log(mode,"history and completed cards passed at 240, 280 and 520px");
};
