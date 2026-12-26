"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../renderer/workspace-tools.js"), "utf8");

test("workspace, launcher, clone and SSH guards recover after tool installation",async()=>{
  const control = tool=>({
    title:"Action", dataset:{tool}, disabled:false, hidden:false,
    setAttribute(key,value){this[key]=value;}, removeAttribute(key){delete this[key];}
  });
  const vscode=control("vscode"), git=control("git"), diff=control("git"), files=control();
  const card=control(), clone=control(), retry=control(), status={};
  const ids={
    wsToolNotice:{querySelector:key=>key==="span"?status:retry},
    workspaceCloneForm:{querySelector:()=>clone}, workspaceAddMode:control(), cloneToolHint:{},
    openCode:control(),sshCodeHint:{},viewerGitTab:control()
  };
  const document={getElementById:id=>ids[id],querySelectorAll:key=>key.startsWith("#wsQuickActions")?[vscode,git,diff]:[card]};
  let result={git:false,vscode:false};
  const window={addEventListener(){},wincmuxI18n:{t:s=>s},__TAURI__:{core:{async invoke(_,params){
    assert.equal(params.action,"workspace-tools");
    if(!result)throw Error("offline");
    return result;
  }}}};
  vm.runInNewContext(source,{window,document});
  const tools=window.wincmuxWorkspaceTools;
  tools.ssh("server");
  await tools.refresh();
  for(const button of [vscode,git,diff,card,clone,ids.viewerGitTab,ids.openCode]){
    assert.ok(button.disabled && button["aria-description"]);
  }
  assert.equal(files.disabled,false);
  assert.match(status.textContent,/Install VS Code.*Install Git/);
  result={git:true,vscode:false};
  retry.onclick();
  await tools.refresh();
  assert.ok(vscode.disabled && !git.disabled && !clone.disabled && !card.disabled);
  result=null;
  await tools.refresh();
  assert.match(status.textContent,/Could not check/);
  result={git:true,vscode:true};
  tools.ssh("");
  await tools.refresh();
  assert.ok(ids.wsToolNotice.hidden && !vscode.disabled && !diff.disabled);
  assert.ok(ids.openCode.disabled && ids.sshCodeHint.textContent.includes("alias"));
  tools.ssh("server");
  await tools.refresh();
  assert.equal(ids.openCode.disabled,false);
});
