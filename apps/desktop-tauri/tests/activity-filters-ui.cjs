const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wincmux-filter-"));
const html = path.join(dir,"test.html");
async function check() {
  const verify = (value, msg) => { if (!value) throw Error(msg); };
  window.wincmuxI18n = { t: value=>value, language:"en" };
  window.__TAURI__ = { core:{invoke:async()=>{}} };
  const rows = [
    {id:"a",workspaceId:"one",workspaceName:"Design",state:"done",completedAt:300,changedAt:300,conversationId:"one-chat",conversationProvider:"claude",name:"Claude Code"},
    {id:"b",workspaceId:"two",workspaceName:"Backend",state:"idle",completedAt:200,changedAt:900,conversationId:"two-chat",conversationProvider:"codex",name:"Codex"},
    {id:"c",workspaceId:"one",workspaceName:"Design",state:"blocked",changedAt:400,name:"Shell"}
  ];
  let opened;
  window.wincmuxActivity.mount({notices:[],currentTarget:()=>null,list:()=>rows,read:()=>({title:"Design",rows:[rows[0],rows[2]]}),open:async row=>{opened=row;},report:e=>{throw e;}});
  document.querySelector("#activityPicker button").click();
  document.querySelector(".activity-picker:not(#activityPicker) > button").click();
  const set=(key,value)=>{const el=document.querySelector('[data-filter="'+key+'"]');el.value=value;el.dispatchEvent(new Event("change"));};
  const ids=()=>Array.from(document.querySelectorAll("[data-activity-id]"),b=>JSON.parse(b.dataset.activityId)[2]).join(",");
  verify(document.querySelectorAll(".activity-workspace").length===2,"workspace grouping");
  set("grouping","none"); set("status","completed"); set("order","completed");
  verify(ids()==="a,b","original completion order after acknowledgement");
  set("order","recent"); verify(ids()==="b,a","recent activity order");
  set("order","oldest"); verify(ids()==="a,b","oldest activity order");
  set("status","read"); verify(ids()==="b","read filter");
  set("status","unread"); verify(ids()==="a","unread filter");
  document.querySelector("[data-app-id]").click();
  await new Promise(r=>setTimeout(r,0));
  verify(opened.openApp && opened.conversationId==="one-chat","exact app target");
  verify(ids()==="","opening the result clears unread");
  set("status","all"); set("tool","codex"); verify(ids()==="b","tool filter");
  set("tool","all");set("status","attention"); verify(ids()==="c","attention filter");
  document.body.dataset.result="passed";
}
const source=name=>fs.readFileSync(path.join(__dirname,"../renderer",name),"utf8");
fs.writeFileSync(html,'<meta charset=utf-8><div id=activityPicker><button></button><button></button></div><div id=activityList></div><script>'+source("activity-windows.js")+'\n'+source("workspace-activity.js")+'\n('+check.toString()+')().catch(e=>document.body.dataset.result=e.message)</script>');
const edge=path.join(process.env["ProgramFiles(x86)"],"Microsoft/Edge/Application/msedge.exe");
const dom=execFileSync(edge,["--headless","--disable-gpu","--no-first-run","--user-data-dir="+path.join(dir,"browser"),"--virtual-time-budget=2000","--dump-dom",pathToFileURL(html).href],{encoding:"utf8",windowsHide:true,stdio:["ignore","pipe","ignore"],timeout:45000});
assert.equal(/<body[^>]*data-result="([^"]*)"/.exec(dom)?.[1],"passed");
console.log("Workspace grouping, completion and activity order, read filters, tool filters and app button passed.");
