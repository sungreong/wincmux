const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {until}=require('./benchmark.cjs');

module.exports=async({docker,click,wait,ev,main,page,localId,stopContainer})=>{
  if(process.env.WINCMUX_SSH_MCP_GUIDANCE==='1')
    return require('./ssh-mcp-guidance-ui.cjs')({docker,click,wait,ev,page,localId,stopContainer});
  const nested=!localId && process.env.WINCMUX_SSH_MCP_DOCKER_STUB==='1';
  if(nested){
    // Exercise SSH command routing without exposing the host Docker socket to the fixture.
    const target='a'.repeat(64);
    docker(['sh','-c','cat > /usr/local/bin/docker && chmod 700 /usr/local/bin/docker'],`#!/bin/sh
set -eu
if [ "$1" = ps ]; then echo '{"ID":"${target}","Names":"nested-mcp","Image":"test"}'; exit; fi
[ "$1" = exec ]
shift
case "$1" in -i|-it) shift;; esac
[ "$1" = "${target}" ]
shift
export TEST_NESTED=1
exec "$@"
`);
    await click('dockerAttach');
    await wait('!!document.querySelector(".docker-choice")','Docker fixture');
    await click('dockerCancel');
    await ev('(()=>{const c=document.querySelector("#container");c.value="a".repeat(64);c.dispatchEvent(new Event("change"));document.querySelector("#directory").value="/tmp";document.querySelector("#targetForm").requestSubmit()})()');
    await wait('document.querySelector("#workspaceContext").textContent.includes("nested-mcp") && !document.querySelector("#newTerminal").disabled','nested shell');
  }
  const dir=path.resolve(__dirname,'../../../artifacts/ssh-mcp');
  fs.mkdirSync(dir,{recursive:true});
  async function capture(name){
    const img=await page.request('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(dir,(localId?'docker-':nested?'nested-stub-':'')+name+'.png'),Buffer.from(img.data,'base64'));
  }
  await main.eval("rpc('mcp.settings.save',{enabled:true})");
  const control=process.env.WINCMUX_SSH_MCP_CONTROL==='1';
  const agent=process.env.WINCMUX_SSH_MCP_AGENT||'claude';
  const binary=process.env.WINCMUX_SSH_MCP_BINARY;
  assert.ok(['claude','codex'].includes(agent));
  if(binary){
    const container=localId||process.env.WINCMUX_ACTIVITY_CONTAINER;
    assert.match(container,/^[0-9a-f]{64}$/);
    require('node:child_process').execFileSync('docker',['cp',binary,container+':/tmp/agent-cli']);
    docker(['sh','-c','chmod 700 /tmp/agent-cli; mkdir -p /root/.local/bin; cat >/root/.local/bin/'+agent+'; chmod 700 /root/.local/bin/'+agent],String.raw`#!/usr/bin/env python3
import http.server, os, pathlib, sys, threading, time, subprocess, json, re
args=sys.argv[1:]
if args in [['--help'],['--version']]:
    os.execv('/tmp/agent-cli',['agent']+args)
if args==['login','status']:
    sys.exit(0)
class Endpoint(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        raw=self.rfile.read(int(self.headers.get('Content-Length',0)))
        if 'messages' in self.path or 'responses' in self.path:
            name=re.search(rb'"name"\s*:\s*"([^"]*wincmux_mode)"',raw)
            with open('/tmp/check-log','a') as log:
                print(self.path.split('?')[0],len(raw),bool(name),self.headers.get('Content-Encoding'),file=log)
            if not name:
                pathlib.Path('/tmp/check-error').touch()
                self.send_error(400)
                return
            if name:
                name=name.group(1).decode()
                data=json.loads(raw)
                requests=[
                    dict(mode='groups'),dict(mode='tools',group='terminals'),
                    dict(mode='describe',group='terminals',tool='list_terminals'),
                    dict(mode='run',group='terminals',tool='list_terminals',arguments={})]
                if ${control?'True':'False'}:
                    requests.extend([dict(mode='describe',group='terminals',tool='start_terminal'),
                        dict(mode='run',group='terminals',tool='start_terminal',arguments={}),
                        dict(mode='refresh'),dict(mode='tools',group='system'),
                        dict(mode='describe',group='system',tool='status'),
                        dict(mode='run',group='system',tool='status',arguments={})])
                history=json.dumps(data.get('messages',data.get('input',[]))).replace(chr(92),'')
                step=Endpoint.step
                expected=['','"available"','"read_only"','"inputSchema"','"connected"','"inputSchema"','"created"','"available"','"read_only"','"inputSchema"','"shell_start"'][step]
                if expected not in history:
                    pathlib.Path('/tmp/check-error').write_text('unexpected result at step '+str(step)+' '+history[-400:])
                    return
                if step==len(requests):
                    if not all(re.search('"'+key+'"\\s*:\\s*true',history) for key in ('connected','${localId?'docker':'ssh'}')):
                        pathlib.Path('/tmp/check-error').write_text('missing connected SSH terminal')
                        return
                    if ${control?'True':'False'} and not re.search(r'"shell_start"\s*:\s*"created"',history):
                        pathlib.Path('/tmp/check-error').write_text('shell was not created')
                        return
                    pathlib.Path('/tmp/declared').touch()
                    time.sleep(60)
                    return
                Endpoint.step+=1
                callid='call_'+str(step)
                value=requests[step]
                self.send_response(200)
                self.send_header('Content-Type','text/event-stream')
                self.end_headers()
                def emit(event,**body):
                    text=json.dumps(dict(type=event,**body))
                    self.wfile.write(('event: '+event+'\ndata: '+text+'\n\n').encode())
                if 'messages' in self.path:
                    emit('message_start',message=dict(id='msg_'+str(step),type='message',role='assistant',content=[],model=data['model'],usage=dict(input_tokens=1,output_tokens=1)))
                    emit('content_block_start',index=0,content_block=dict(type='tool_use',name=name,id=callid,input={}))
                    emit('content_block_delta',index=0,delta=dict(type='input_json_delta',partial_json=json.dumps(value)))
                    emit('content_block_stop',index=0)
                    emit('message_delta',delta=dict(stop_reason='tool_use',stop_sequence=None),usage=dict(output_tokens=10))
                    emit('message_stop')
                else:
                    item=dict(type='function_call',id='fc_'+str(step),call_id=callid,name=name,arguments=json.dumps(value))
                    for group in data.get('tools',[]):
                        if any(t.get('name')==name for t in group.get('tools',[])):
                            item['namespace']=group['name']
                    emit('response.created',response=dict(id='resp_'+str(step)))
                    emit('response.output_item.done',output_index=0,item=item)
                    emit('response.completed',response=dict(id='resp_'+str(step),output=[item]))
                return
        self.send_response(404)
        self.end_headers()
    def do_GET(self):
        self.send_response(404)
        self.end_headers()
Endpoint.step=0
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Endpoint)
threading.Thread(target=server.serve_forever,daemon=True).start()
base='http://127.0.0.1:'+str(server.server_port)
os.environ.update(ENABLE_TOOL_SEARCH='false',ANTHROPIC_API_KEY='test-only',ANTHROPIC_BASE_URL=base,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1',OPENAI_API_KEY='test-only',OPENAI_BASE_URL=base+'/v1')
if '--mcp-config' in args:
    servername=next(iter(json.loads(args[args.index('--mcp-config')+1])['mcpServers']))
    args+=['--allowedTools','mcp__'+servername+'__wincmux_mode','--strict-mcp-config','--no-session-persistence','-p','Check MCP availability']
else:
    assert '--no-daemon' in args
    if ${control?'True':'False'}:
        # Model the test user's approval for this one temporary server, only inside the fixture.
        key=next(x.split('.')[1] for x in args if x.startswith('mcp_servers.wincmux-session-'))
        assert re.fullmatch('wincmux-session-[0-9a-f]{12}',key)
        args+=['-c','mcp_servers.'+key+'.tools.wincmux_mode.approval_mode="approve"']
    provider='model_providers.fixture={ name="fixture", base_url="'+base+'/v1", wire_api="responses" }'
    args+=['-c','model_provider="fixture"','-c',provider,'-c','model="gpt-5.4"','exec','--ephemeral','--skip-git-repo-check','Check MCP availability']
with open('/tmp/cli-log','wb') as log:
    sys.exit(subprocess.call(['/tmp/agent-cli']+args,stdin=subprocess.DEVNULL,stdout=log,stderr=log))
`);
  }else docker(['sh','-c','mkdir -p /root/.local/bin; cat >/root/.local/bin/'+agent+'; chmod 700 /root/.local/bin/'+agent],String.raw`#!/usr/bin/env python3
import json, subprocess, sys, os, time, pathlib
if '--mcp-config' in sys.argv:
    servers=json.loads(sys.argv[sys.argv.index('--mcp-config')+1])['mcpServers']
    name,=servers
    cfg=servers[name]
elif '--no-daemon' in sys.argv and '-c' in sys.argv:
    settings=[arg.split('=',1) for arg in sys.argv if arg.startswith('mcp_servers.')]
    name=settings[0][0].split('.')[1]
    cfg={key.split('.')[2]:json.loads(value) for key,value in settings if key.startswith('mcp_servers.'+name+'.')}
else:
    sys.exit(0)
assert name.startswith('wincmux-session-')
p=subprocess.Popen([cfg['command']]+cfg['args'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,start_new_session=True)
pathlib.Path("/tmp/peer-pid").write_text(str(p.pid))
def send(method,params={}):
    print(json.dumps(dict(jsonrpc='2.0',id=1,method=method,params=params)),file=p.stdin,flush=True)
    return json.loads(p.stdout.readline())
def mode(**args):
    return send('tools/call',dict(name='wincmux_mode',arguments=args))['result']
assert send('initialize',{'protocolVersion':'2025-06-18'})['result']['protocolVersion']=='2025-06-18'
assert [t['name'] for t in send('tools/list')['result']['tools']]==['wincmux_mode']
assert set(g['group'] for g in mode(mode='groups')['structuredContent']['groups'])=={'system','terminals'}
if ${control?'True':'False'}:
    assert mode(mode='tools',group='system')['structuredContent']['tools']
    assert mode(mode='describe',group='system',tool='status')['structuredContent']['inputSchema']
    status=mode(mode='run',group='system',tool='status')['structuredContent']
    assert status['read_only'] is False and status['available_tools']==4
    tools=mode(mode='tools',group='terminals')['structuredContent']['tools']
    assert {t['name']:t['read_only'] for t in tools}=={'wincmux_list_terminals':True,'wincmux_start_terminal':False}
    assert mode(mode='describe',group='terminals',tool='start_terminal')['structuredContent']['read_only'] is False
    start=dict(mode='run',group='terminals',tool='start_terminal')
    for key in ('pane_id','session_id','workspace_id','path','text','agent'):
        assert mode(**start,arguments={key:'another'})['isError']
    first=mode(**start,arguments={})
    assert first.get('structuredContent',{}).get('created') is True,first
    assert mode(**start,arguments={})['isError']
    assert mode(mode='refresh')['structuredContent']['groups']
    assert mode(mode='run',group='system',tool='status')['structuredContent']['shell_start']=='created'
assert len(mode(mode='tools',group='terminals')['structuredContent']['tools'])==1
assert mode(mode='describe',group='terminals',tool='list_terminals')['structuredContent']['name']=='wincmux_list_terminals'
run=dict(mode='run',group='terminals',tool='list_terminals')
assert mode(**run,arguments={'scope':'all'})['isError']
assert mode(**run,arguments={'session_id':'another'})['isError']
assert 'error' in send('tools/call',{'name':'wincmux_read_terminal','arguments':{}})
row,=mode(**run)['structuredContent']['terminals']
assert set(row)=={'pane','ssh','docker','connected'} and row['connected']
assert row['ssh']==${localId?'False':'True'} and row['docker']==${localId||nested?'True':'False'}
assert (os.getenv('TEST_NESTED')=='1')==${nested?'True':'False'}
assert mode(mode='tools',group='system')['structuredContent']['tools']
assert mode(mode='describe',group='system',tool='status')['structuredContent']['inputSchema']
status=mode(mode='run',group='system',tool='status')['structuredContent']
if ${control?'True':'False'}:
    assert status.pop('shell_start')=='created'
assert status==dict(row,agent='${agent}',scope='current_pane',read_only=True,available_tools=3)
assert mode(mode='describe',group='system',tool='help')['structuredContent']['inputSchema']
help_tools=mode(mode='run',group='system',tool='help')['structuredContent']['tools']
assert {t['name'] for t in help_tools}=={'wincmux_help','wincmux_status','wincmux_list_terminals'}
for group,tools in [('terminals',['terminal_input','start_terminal','close_terminal','read_terminal']),('windows',['create_window','move_window','close_windows'])]:
    for tool in tools:
        for action in ['describe','run']:
            assert mode(mode=action,group=group,tool=tool,arguments={})['isError']
assert not os.path.exists(cfg['args'][-1])
pathlib.Path('/tmp/verified').write_text(row['pane'])
print('SSH MCP PASS',flush=True)
while not os.path.exists('/tmp/check-policy'):
    time.sleep(.05)
assert mode(**run)['isError']
assert [g['group'] for g in mode(mode='refresh')['structuredContent']['groups']]==['system']
assert mode(mode='run',group='system',tool='status')['structuredContent']['available_tools']==2
pathlib.Path('/tmp/blocked').touch()
p.wait(timeout=30)
assert p.stdout.read()==''
pathlib.Path('/tmp/revoked').touch()
print('REVOKED',flush=True)
time.sleep(15)
`);
  await wait('!document.querySelector("#sshMcpStart").hidden && !document.querySelector("#newTerminal").disabled','launcher');
  const count=await ev('document.querySelectorAll(".pane").length');
  await click('sshMcpStart');
  await wait('document.querySelector("#sshMcpDialog").open','consent');
  assert.equal(await ev('document.querySelector("#sshMcpShell").checked'),false);
  await click('sshMcpShell');
  await capture('control-consent');
  await click('sshMcpCancel');
  assert.equal(await ev('document.querySelectorAll(".ssh-mcp-stop").length'),0);
  await click('sshMcpStart');
  assert.equal(await ev('document.querySelector("#sshMcpShell").checked'),false);
  if(control)await click('sshMcpShell');
  await ev("document.getElementById('sshMcpAgent').value="+JSON.stringify(agent));
  await ev('(()=>{const allow=document.getElementById("sshMcpAllow");allow.click();allow.click();})()');
  await wait('document.querySelector("#remoteHookDialog").open','hook choice');
  await click('remoteHookWithout');
  await wait('document.querySelectorAll(".ssh-mcp-stop").length===1','one MCP session per approval');
  const exists=name=>docker(['sh','-c','test -e /tmp/'+name+' && echo yes || echo no']).trim()==='yes';
  if(binary){
    try{
      await wait('!!document.querySelector(".ssh-mcp-stop[data-state=connected]")','actual CLI tool discovery');
      await until(()=>exists('declared') || exists('check-error'),'real CLI roundtrip',16000);
      assert.ok(exists('declared'));
      console.log(agent,'groups -> tools -> describe -> run -> connected PASS');
      if(control) {
        assert.equal(await ev('document.querySelectorAll(".pane").length'),count+2);
        console.log(agent,'start_terminal -> refresh -> status confirms shell creation PASS');
      }
      await capture(agent+(control?'-cli-control':'-cli'));
      console.log(agent,'real CLI connected and fetched tools/list');
      await ev('document.querySelector(".ssh-mcp-stop").click()');
      await wait('!document.querySelector(".ssh-mcp-stop")','revoke');
      return;
    }catch(err){
      console.error(docker(['sh','-c','tail -c 900 /tmp/check-log /tmp/check-error 2>/dev/null; tail -c 500 /tmp/cli-log 2>/dev/null || true']));
      throw err;
    }
  }
  try{await until(()=>exists('verified'),'SSH MCP fixture',18000);}
  catch(err){
    await capture('failure');
    console.error(await ev('document.body.innerText.slice(-500)'));
    throw err;
  }
  await wait('!!document.querySelector(".ssh-mcp-stop[data-state=connected]")','connected');
  if(control){
    await wait('document.querySelectorAll(".pane").length==='+ (count+2),'one shell pane');
    await wait('Array.from(document.querySelectorAll(".pane")).some(p=>!p.dataset.agent && p.getBoundingClientRect().left > document.querySelector(".ssh-mcp-stop").closest(".pane").getBoundingClientRect().left && p.querySelector(".xterm-rows")?.innerText.includes("#"))','new shell prompt on right');
    assert.equal(await ev('document.querySelectorAll(".ssh-mcp-stop").length'),1);
    console.log('One shell created, visible prompt, invalid targets and duplicate start rejected.');
  }
  await capture(control?'one-shell':'connected');
  await main.eval("rpc('mcp.settings.save',{target:'terminals',active:false})");
  docker(['touch','/tmp/check-policy']);
  await until(()=>exists('blocked'),'policy refresh');
  const test=process.env.WINCMUX_SSH_MCP_END||'revoke';
  if(test==='stop' && localId){
    stopContainer();
    await wait('!document.querySelector(".ssh-mcp-stop")','grant removed after container stop');
    console.log('Docker stop PASS: grant removed after container exit.');
    return;
  }
  if(test==='disconnect'){
    const pid=docker(['cat','/tmp/peer-pid']).trim();
    assert.match(pid,/^[0-9]+$/);
    await ev("window.__TAURI__.core.invoke('ssh_workspace',{action:'disconnect',params:{}})");
    await until(()=>docker(['sh','-c','if ! grep -q python3 /proc/'+pid+'/cmdline 2>/dev/null; then echo done; fi']).trim()==='done','detached peer exit',7000);
    console.log('SSH disconnect PASS: MCP peer ended after disconnect.');
    return;
  }
  if(test==='global'){
    await main.eval("rpc('mcp.settings.save',{enabled:false})");
    await main.eval("rpc('mcp.settings.save',{enabled:true})");
  }else{
    await ev('document.querySelector(".ssh-mcp-stop").click()');
  }
  await until(()=>exists('revoked'),'client exits on revoke',5000);
  assert.equal(await ev('document.querySelectorAll(".ssh-mcp-stop").length'),0);
  assert.equal(await ev('document.querySelectorAll(".pane").length'),count+(control?2:1));
  console.log(localId?'Docker':nested?'SSH Docker stub':'SSH',test,'MCP PASS: 3 reads, 7 forbidden tools, invalid targets, policy refresh, client EOF, session survival.');
};
