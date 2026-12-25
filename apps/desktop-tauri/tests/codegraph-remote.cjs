const assert=require("node:assert/strict");const {execFileSync}=require("node:child_process");
module.exports=async (ev,id,kind)=>{
  const target=await ev('(async()=> (await window.__TAURI__.core.invoke("codegraph_action",{params:{op:"targets"}})).items.find(w=>w.id.startsWith("remote:'+kind+':")))()');
  if(kind==="docker")assert.ok(target?.name.includes(id.slice(0,12)));
  const call=(op,symbol)=>ev('window.__TAURI__.core.invoke("codegraph_action",{params:'+JSON.stringify({workspace_id:target.id,op,symbol})+'})');
  const before=await call("status");
  assert.equal(before.platform.split(" ")[0],"linux");
  assert.equal(before.enabled,false);
  assert.equal(before.file,undefined);
  const script=[
    "#!/bin/sh",
    'case "$1" in',
    ' --version) echo 0.9.9;;',
    ' status) if [ "$2" = --help ]; then echo --json; else echo \'{"initialized":true,"projectPath":"/tmp","fileCount":1,"nodeCount":2,"edgeCount":0,"dbSizeBytes":1024,"pendingChanges":{"added":0,"modified":0,"removed":0}}\'; fi;;',
    ' init) mkdir -p .codegraph && touch .codegraph/codegraph.db;;',
    ' sync) touch /tmp/did-sync;;',
    ' query) test "$2" = "remoteSymbol" || exit 1; echo \'[{"node":{"name":"remoteSymbol","filePath":"demo.js","startLine":3}}]\';;',
    ' *) exit 1;;',
    'esac'
  ].join("\n");
  execFileSync("docker",["exec","-i",id,"sh","-c","cat > /usr/local/bin/codegraph && chmod 755 /usr/local/bin/codegraph"],{input:script,windowsHide:true});
  assert.equal((await call("enable")).enabled,true);
  assert.ok((await call("sync")).stats.lastSync);
  const result=await call("query","remoteSymbol");
  assert.deepEqual(result.preview,{name:"remoteSymbol",path:"demo.js",line:3});
  assert.equal(result.lastSearch,undefined);
  execFileSync("docker",["exec",id,"test","-f","/tmp/did-sync"],{windowsHide:true});
  await call("disable");
  assert.equal((await call("status")).enabled,false);
  console.log(kind+" CodeGraph discovery, enable, sync, search preview and disable passed (fixture CLI)");
};
