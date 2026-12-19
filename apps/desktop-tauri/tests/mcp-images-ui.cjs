const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { until } = require('./benchmark.cjs');

module.exports = async (pipe, mode, project, png, run) => {
  const server = process.env.WINCMUX_VIEWER_TEST_EXE
    ? path.join(path.dirname(process.env.WINCMUX_VIEWER_TEST_EXE),'mcp','server.cjs')
    : path.resolve(__dirname,'../../../bridge/mcp/server.cjs');
  function call(name,args={}){
    const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n';
    const raw=execFileSync(process.execPath,[server],{windowsHide:true,env:{...process.env,WINCMUX_TAURI_PIPE:pipe},
      input,encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024});
    const {result,error}=JSON.parse(raw);
    if(error || result.isError) throw Error(error?.message || result.content[0].text);
    return result.structuredContent;
  }
  const help=call('wincmux_help',{tool:'upload_images'});
  assert.equal(help.name,'wincmux_upload_images');
  assert.ok(help.inputSchema.required.includes('pane_id'));
  const local=mode==='local';
  const inventory=()=>call('wincmux_list_terminals',{scope:'all'}).workspaces.find(w=>local
    ? w.workspace_name==='Korean shell test' : w.workspace_id.startsWith('remote:'+mode+':')&&w.workspace_name.endsWith(project));
  if(!local) {
    console.log(mode,'roster',inventory()?.panes.map(p=>[p.provider,p.is_focused,p.status]));
    await until(async()=>{
      await new Promise(resolve=>setTimeout(resolve,300));
      const rows=inventory()?.panes||[];
      return rows.length>=3 && rows.some(p=>p.is_focused&&p.provider?.includes('claude'));
    },mode+' second agent published',35000);
  }
  const space=inventory();
  assert.ok(space,mode+' workspace');
  const pane=space.panes.find(p=>local ? p.status==='running' : p.is_focused&&p.provider?.includes('claude'));
  assert.ok(pane,JSON.stringify(space.panes.map(p=>p.provider)));
  const target={workspace_id:space.workspace_id,pane_id:pane.pane_id,session_id:pane.session_id};
  const skill='.claude/skills/demo';
  if(local){
    fs.mkdirSync(path.join(project,skill),{recursive:true});
    fs.writeFileSync(path.join(project,skill,'SKILL.md'),'---\nname: demo\ndescription: example\n---\nExample usage');
  } else run("mkdir -p "+skill+" && printf '%s\\n' '---' 'name: demo' 'description: example' '---' 'Example usage' > "+skill+"/SKILL.md");
  for(const name of ['wincmux_help','wincmux_list_skills']){
    const info=call(name,{workspace_id:target.workspace_id,skill_name:'demo'});
    assert.match(info.instructions,/Example usage/);
  }
  const file=process.env.WINCMUX_VIEWER_SCREENSHOT_DIR ? path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,mode+'-markup.png') : '';
  const images=[{data_url:'data:image/png;base64,'+png,title:'MCP 테스트'},fs.existsSync(file)?{path:file}:{data_url:'data:image/png;base64,'+png}];
  assert.throws(()=>call('wincmux_upload_images',{...target,pane_id:'wrong',images}),/Pane or session changed/);
  const question='MCP 이미지 비교 테스트';
  if(local){
    const stored=call('wincmux_upload_images',{...target,images:images.slice(0,1)});
    assert.equal(stored.delivery,'save');
    assert.equal(fs.readFileSync(stored.images[0].path,'base64'),png);
    assert.ok(Array.isArray(call('wincmux_list_skills',{inventory:'library'}).items));
  }
  const sent=call('wincmux_upload_images',{...target,images,delivery:local?'insert':'submit',question});
  assert.equal(sent.images.length,2);
  console.log(mode,'MCP receipt',sent.receipt);
  for(const [i,image] of sent.images.entries()){
    const expected=i===1 && fs.existsSync(file)?fs.readFileSync(file,'base64'):png;
    assert.equal(path.basename(image.path).slice(4,5),'-');
    if(local){
      assert.equal(path.dirname(image.path),path.join(project,'.wincmux/input-assets/images'));
      assert.equal(image.asset.source_pane_id,pane.pane_id);
      assert.ok(fs.readFileSync(image.path,'base64')===expected);
    }else{
      assert.equal(path.posix.dirname(image.path),project+'/.wincmux/input-assets/images');
      assert.ok(run('base64 '+image.asset.relative_path).replace(/\s/g,'')===expected);
    }
  }
  if(local) await until(()=>{
    const text=call('wincmux_read_terminal',{session_id:pane.session_id}).screen.lines.join('').replace(/\s/g,'');
    return text.includes('MCP이미지비교테스트') && text.includes(path.basename(sent.images[1].path));
  },'local MCP insertion visible');
  else await until(async()=>{
    const receipt=run('cat .image-receipt');
    return receipt.endsWith(question)&&sent.images.every(i=>receipt.includes(i.path));
  },mode+' MCP CLI receipt',25000);
  console.log(mode+' bundled MCP help, skill details, stale pane rejection, two images and '+sent.delivery+' passed');
};
