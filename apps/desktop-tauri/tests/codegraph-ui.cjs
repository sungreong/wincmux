const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {until}=require("./benchmark.cjs");
const {spawn}=require("node:child_process");
const readline=require("node:readline");

module.exports=async(cdp,folder,app)=>{
  const ev=code=>cdp.eval(code);
  const root=path.resolve(__dirname,"../../..");
  fs.writeFileSync(path.join(folder,"first.js"),"function main(){return 1;}\n");
  const {workspace}=await ev("rpc('workspace.create',"+JSON.stringify({name:"CodeGraph",path:folder,backend:"custom"})+")");
  await ev("loadWorkspaces().then(()=>switchWorkspace("+JSON.stringify(workspace.id)+"))");
  await ev("rpc('mcp.settings.save',{enabled:true})");
  await ev('document.getElementById("ws-actions-'+workspace.id+'").querySelector("button[title=CodeGraph]").click()');
  const wait=async label=>{
    try {await until(()=>ev('document.querySelector("#codegraphDialog").getAttribute("aria-busy")!=="true" && !!document.querySelector("#codegraphDialog footer button")'),label,30000);}
    catch(e){throw Error(e+" "+await ev('document.querySelector("#codegraphDialog").innerText'));}
  };
  const click=async key=>ev('(()=>{const buttons=[...document.querySelectorAll("#codegraphDialog button")]; const b=buttons.find(b=>b.textContent===wincmuxI18n.t('+JSON.stringify(key)+')); if(!b)throw Error(document.querySelector("#codegraphDialog").innerText); b.click()})()');
  await wait("status");
  await click("Turn on"); await click("Create and enable"); await wait("enable");
  fs.writeFileSync(path.join(folder,"added.js"),"function addedSymbol(){return 2;}\n");
  await click("Recheck status"); await wait("pending");
  assert.ok(await ev('!!document.querySelector("#codegraphDialog .cg-pending")'),await ev('document.querySelector("#codegraphDialog").innerText'));
  await click("Refresh now"); await wait("manual sync");
  assert.ok(await ev('!!document.querySelector("#codegraphDialog .cg-ready")'),await ev('document.querySelector("#codegraphDialog").innerText'));
  const clip=await ev('(()=>{const {x,y,width,height}=document.querySelector("#codegraphDialog").getBoundingClientRect();return {x,y,width,height,scale:1}})()');
  const dir=path.join(root,"artifacts","codegraph");
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,"status.png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
  const server=spawn(process.execPath,[path.join(root,"bridge/mcp/server.cjs")],{windowsHide:true,env:{...process.env,WINCMUX_TAURI_PIPE:app}});
  try {
    const lines=readline.createInterface({input:server.stdout})[Symbol.asyncIterator]();
    let id=0;
    server.stdin.write(JSON.stringify({jsonrpc:"2.0",id:0,method:"initialize",params:{
      protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"cursor-test",version:"1"}
    }})+"\n");
    assert.equal(JSON.parse((await lines.next()).value).result.serverInfo.name,"wincmux");
    const call=async args=>{
      server.stdin.write(JSON.stringify({jsonrpc:"2.0",id:++id,method:"tools/call",params:{name:"wincmux_mode",arguments:args}})+"\n");
      // Permission changes also produce unsolicited MCP notifications.
      let reply;
      do {
        const line=await lines.next();
        if(line.done)throw Error("MCP server exited before replying");
        reply=JSON.parse(line.value);
      } while(reply.id===undefined && reply.method?.startsWith("notifications/"));
      assert.equal(reply.id,id);
      if(reply.error||reply.result.isError) throw Error(JSON.stringify(reply));
      return reply.result.structuredContent;
    };
    const group="code_search", tool="codegraph_sync";
    assert.ok((await call({mode:"groups"})).groups.some(g=>g.group===group));
    await call({mode:"tools",group});
    await call({mode:"describe",group,tool});
    fs.writeFileSync(path.join(folder,"third.js"),"function thirdSymbol(){}\nfunction runThird(){thirdSymbol();}\n");
    const request={mode:"run",group,tool,arguments:{workspace_id:workspace.id}};
    if(process.env.WINCMUX_CODEGRAPH_AGENT_TEST==="claude"){
      await require("./codegraph-agent.cjs")(ev,folder,app,workspace.id);
    }
    const lookup={mode:"run",group,tool:"codegraph_lookup",arguments:{target:folder,symbol:"thirdSymbol"}};
    await call({mode:"describe",group,tool:lookup.tool});
    const fast=await call(lookup);
    assert.equal(fast.available,true);
    assert.equal(fast.results[0].node.name,"thirdSymbol");
    assert.ok(fast.elapsed_ms>=0);
    console.log("Lookup elapsed ms",fast.elapsed_ms);
    assert.equal((await call({...lookup,arguments:{...lookup.arguments,target:path.join(folder,"unknown")}})).available,false);
    assert.equal((await call(request)).stats.fileCount,3);
    await call({mode:"describe",group,tool:"codegraph_status"});
    assert.equal((await call({...request,tool:"codegraph_status"})).stats.pendingChanges.added,0);
    await click("Recheck status");await wait("usage");
    assert.match(await ev('document.querySelector("#codegraphDialog").innerText'),/Cursor · query · \d+ ms/);
    await ev('document.querySelector("#codegraphDialog details").open=true');
    if(process.env.WINCMUX_CODEGRAPH_AGENT_TEST==="claude"){
      assert.match(await ev('document.querySelector("#codegraphDialog details").innerText'),/Claude · query/);
    }
    const usageClip=await ev('(()=>{const {x,y,width,height}=document.querySelector("#codegraphDialog").getBoundingClientRect();return {x,y,width,height,scale:1}})()');
    fs.writeFileSync(path.join(dir,"usage.png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip:usageClip})).data,"base64"));
    for(const name of ["codegraph_query","codegraph_callers","codegraph_impact"]){
      await call({mode:"describe",group,tool:name});
      const answer=await call({...request,tool:name,arguments:{workspace_id:workspace.id,symbol:"thirdSymbol"}});
      assert.ok(answer.results);
      if(name==="codegraph_query")assert.equal(answer.results[0].node.name,"thirdSymbol");
    }
    await click("Turn off");await wait("disable");
    await call({mode:"refresh"});
    await call({mode:"groups"});
    await call({mode:"tools",group});
    await call({mode:"describe",group,tool});
    await assert.rejects(call(request),/off/);
    await call({mode:"describe",group,tool:lookup.tool});
    assert.equal((await call(lookup)).reason,"workspace_disabled");
    // Combined lookup must honor both its own permission and the underlying operation.
    const toggle = async (target,active) => {
      await ev("rpc('mcp.settings.save',"+JSON.stringify({target,active})+")");
      await call({mode:"refresh"});
      await call({mode:"groups"});
      await call({mode:"tools",group});
      await call({mode:"describe",group,tool:lookup.tool});
    };
    for(const target of ["wincmux_codegraph_query","wincmux_codegraph_lookup","code_search"]){
      try {
        await toggle(target,false);
        await assert.rejects(call(lookup),/turned off|disabled/);
      } finally {await toggle(target,true);}
    }
    console.log("MCP group, lookup and underlying query restrictions passed");
    if(process.env.WINCMUX_TEST_REPO_INDEX==="1"){
      assert.ok(fs.existsSync(path.join(root,".codegraph","codegraph.db")));
      const {workspace:repo}=await ev("rpc('workspace.create',"+JSON.stringify({name:"WinCmux",path:root,backend:"custom"})+")");
      const action=op=>ev('window.__TAURI__.core.invoke("codegraph_action",{params:'+JSON.stringify({workspace_id:repo.id,op})+'})');
      await action("enable");
      try {
        await call({mode:"refresh"});
        await call({mode:"groups"});
        await call({mode:"tools",group});
        await call({mode:"describe",group,tool:lookup.tool});
        for(let i=0;i<3;i++){
          const answer=await call({...lookup,arguments:{target:root,symbol:"codegraph_action"}});
          assert.equal(answer.workspace_id,repo.id);
          assert.ok(answer.results.some(hit=>hit.node.filePath.endsWith("src/codegraph.rs")));
          console.log("WinCmux project lookup",answer.stats.fileCount,"files",answer.elapsed_ms,"ms");
        }
        assert.equal((await action("status")).lastSearch.operation,"query");
      } finally {await action("disable");}
    }
    console.log("CodeGraph UI and MCP sync passed");
  } finally {server.kill();}
};
