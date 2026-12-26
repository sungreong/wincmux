const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const path=require('node:path');
module.exports=async function({pipeName,kind,ev,page,list,attach,until,shot}){
  assert.ok(pipeName.includes('wcm-focus-'));
  const server=process.env.WINCMUX_TEST_MCP||path.resolve(__dirname,'../../../bridge/mcp/server.cjs');
  const child=spawn(process.execPath,[server],{windowsHide:true,env:{...process.env,WINCMUX_TAURI_PIPE:pipeName},stdio:['pipe','pipe','inherit']});
  const lines=require('node:readline').createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id=0;
  async function request(method,params={}){
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
    let timer;
    try {
      for(;;){
        const line=await Promise.race([lines.next(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout '+method)),40000);})]);
        clearTimeout(timer);
        const msg=JSON.parse(line.value);
        if(msg.id===undefined)continue;
        assert.equal(msg.id,id);
        if(msg.error)throw Error(msg.error.message);
        if(msg.result.isError)throw Error(msg.result.content[0].text);
        return msg.result.structuredContent??msg.result;
      }
    }finally{clearTimeout(timer);}
  }
  const call=(name,args={})=>request('tools/call',{name:'wincmux_'+name,arguments:args});
  const mode=args=>call('mode',args);
  const win=(tool,args)=>mode({mode:'run',group:'windows',tool,arguments:args});
  const local=kind==='local';
  try{
    assert.equal((await request('initialize')).capabilities.tools.listChanged,true);
    assert.ok((await request('tools/list')).tools.some(t=>t.name==='wincmux_mode'));
    assert.match((await mode({mode:'guide'})).instructions,/wincmux_mode/);
    assert.equal((await mode({mode:'groups'})).groups.find(g=>g.group==='windows').count,6);
    assert.equal((await mode({mode:'tools',group:'windows'})).tools.length,6);
    assert.equal((await mode({mode:'describe',group:'windows',tool:'create_window'})).name,'wincmux_create_window');
    await assert.rejects(mode({mode:'run',group:'media',tool:'create_window'}),/belong/);
    if(local){
      await ev("document.getElementById('mcpSettingsBtn').click()");
      const expected=(await mode({mode:'groups'})).groups.map(g=>g.group).sort();
      assert.ok(expected.length>0);
      await until(()=>ev("document.querySelectorAll('#mcpSettingsTools details').length>0"),'MCP groups');
      const shown=await ev("[...document.querySelectorAll('#mcpSettingsTools details')].map(el=>el.dataset.group)");
      assert.deepEqual(shown.sort(),expected,'displayed MCP groups');
      await ev("document.querySelector('details[data-group=windows]').open=true");
      const toggle=async(target,off)=>{
        await ev("document.querySelector('[data-target="+target+"]').click()");
        await until(()=>ev("rpc('mcp.settings.get').then(r=>r.disabled.includes('"+target+"')==="+off+")"),'policy update');
        await new Promise(r=>setTimeout(r,80));
      };
      await toggle('wincmux_move_window',true);
      await toggle('windows',true);
      if(process.env.WINCMUX_TEST_MCP_TIMER==='1'){
        const event=await Promise.race([lines.next(),require('node:timers/promises').setTimeout(36000,null,{ref:false})]);
        assert.equal(JSON.parse(event.value).method,'notifications/tools/list_changed');
        console.log('Automatic catalog refresh PASS');
      }
      await assert.rejects(win('list_windows'),/turned off/);
      await assert.rejects(call('list_windows'),/turned off/);
      assert.ok(!(await request('tools/list')).tools.some(t=>t.name==='wincmux_list_windows'));
      await toggle('windows',false);
      assert.equal((await mode({mode:'refresh'})).groups.find(g=>g.group==='windows').available,5);
      await shot(page,'mcp-groups');
      await toggle('wincmux_move_window',false);
      await ev("document.getElementById('mcpSettingsClose').click()");
    }
    const spaces=async()=> (await call('list_terminals',{scope:'all'})).workspaces;
    const ws=await until(async()=>(await spaces()).find(w=>(local?!w.workspace_id.startsWith('remote:'):w.workspace_id.startsWith('remote:'+kind+':'))&&w.panes.some(p=>p.session_id)),kind+' roster');
    const {workspace_id}=ws;
    const {pane_id,session_id}=ws.panes.find(p=>p.session_id);
    const create=(mode,fields)=>win('create_window',{workspace_id,mode,...fields});
    if(process.env.WINCMUX_DESK_MCP==='1'){
      await mode({mode:'refresh'});
      await mode({mode:'groups'});
      await mode({mode:'tools',group:'windows'});
      for(const tool of ['create_window','list_windows','focus_window','close_window'])
        await mode({mode:'describe',group:'windows',tool});
      const child=await create('workspace');
      const target={window_id:child.window_id,generation:child.generation};
      const current=async()=> (await win('list_windows',{workspace_id})).windows;
      assert.ok(child.independent);
      assert.equal((await current())[0].window_id,target.window_id);
      assert.ok((await win('focus_window',target)).ok);
      assert.ok((await spaces()).some(w=>w.workspace_id===workspace_id&&w.panes.some(p=>p.session_id===session_id)));
      if(local){
        await win('close_window',target);
        assert.equal((await current()).length,0);
      }else{
        await assert.rejects(win('close_window',target),/remote terminals/);
        assert.equal((await current()).length,1);
      }
      console.log(kind,'MCP independent create, list, focus and close policy PASS');
      return;
    }
    await assert.rejects(create('pane',{pane_id,session_id:'stale'}));
    await assert.rejects(create('group',{group_name:'missing-group'}));
    const first=await create('pane',{pane_id,session_id});
    const window_id=first.window_id;
    assert.equal(first.environment,kind);
    assert.equal(first.panes[0].session_id,session_id);
    const focus=await attach(t=>t.url.includes('focus.html'));
    await until(()=>focus.eval("document.body?.dataset.ready==='true'"),'window ready');
    await shot(focus,'mcp-'+kind);
    await assert.rejects(create('pane',{pane_id,session_id}));
    const empty=await create('empty');
    const target_window_id=empty.window_id;
    assert.equal((await win('list_windows',{workspace_id})).window_count,2);
    assert.equal((await ev(list)).length,2);
    const check=async()=> (await spaces()).find(w=>w.workspace_id===workspace_id);
    const current=await check();
    assert.equal(current.summary.window_count,2);
    assert.equal(current.panes.find(p=>p.session_id===session_id).window_id,window_id);
    assert.equal((await call('focus_pane',{workspace_id,pane_id})).window_id,window_id);
    assert.ok((await win('focus_window',{window_id,pane_id})).ok);
    await assert.rejects(win('close_window',{window_id,generation:first.generation+1}));
    await assert.rejects(win('close_windows',{workspace_id,window_ids:[window_id,'bad']}));
    if(local){
      assert.equal((await call('list_workspaces')).workspaces.find(w=>w.id===workspace_id).window_count,2);
      const target={session_id,window_id:target_window_id};
      for(const [tool,fields] of [['terminal_input',{text:'WRONG'}],['press_key',{key:'enter'}],['close_terminal',{}],['read_terminal',{}]])
        await assert.rejects(call(tool,{...target,...fields}),/outside/);
      assert.equal((await call('terminal_input',{window_id,session_id,text:'MCP_MATCH'})).pane_id,pane_id);
      await until(async()=> (await call('read_terminal',{session_id,window_id})).recent_output.includes('MCP_MATCH'),'typed');
      assert.ok(!(await call('read_terminal',{session_id})).recent_output.includes('WRONG'));
    }
    await win('move_window',{window_id,target_window_id});
    await assert.rejects(win('focus_window',{window_id}));
    assert.equal((await check()).panes.find(p=>p.session_id===session_id).window_id,target_window_id);
    await win('close_window',{window_id:target_window_id});
    const group=await create('group');
    const shell=await create('new');
    assert.equal(shell.pane_count,1);
    const result=await win('close_windows',{workspace_id,window_ids:[group.window_id,shell.window_id]});
    assert.equal(result.closed_count,2,JSON.stringify(result));
    assert.equal((await win('list_windows')).window_count,0);
    assert.ok((await check()).panes.some(p=>p.session_id===session_id));
    const extra=await create('new');
    await assert.rejects(win('close_window',{window_id:extra.window_id,action:'terminate'}));
    assert.ok((await win('close_window',{window_id:extra.window_id,action:'background'})).ok);
    if(local){
      const hidden=await ev("rpc('hidden.list',{workspace_id:"+JSON.stringify(workspace_id)+"})");
      assert.ok(hidden.items.some(item=>item.session_id===extra.panes[0].session_id));
    }
    assert.equal((await win('list_windows')).window_count,0);
    console.log(kind,'MCP PASS');
  }finally{child.kill();}
};
