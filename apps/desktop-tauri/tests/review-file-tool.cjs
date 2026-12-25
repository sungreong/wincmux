// One disposable test file, one predeclared value. No paths or commands from the model.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const [root, value] = process.argv.slice(2);
assert.match(value,/^MG[A-F0-9]{6}-Z[A-F0-9]{6}$/);
assert.equal(path.dirname(path.dirname(root)),fs.realpathSync(os.tmpdir()));
assert.match(path.basename(path.dirname(root)),/^wincmux-live-managed-[\w-]{6}$/);
assert.equal(path.basename(root),"workspace");
assert.equal(fs.realpathSync(root),root);
const file=path.join(root,"review-fixture.txt");
const name="update_review_fixture";
let used=false;
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const {method,id,params}=JSON.parse(line);
  if(id==null)return;
  const reply={id,jsonrpc:"2.0"};
  if(method==="initialize") reply.result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"review-fixture",version:"1.0.0"}};
  else if(method==="tools/list") reply.result={tools:[{name,description:"Write the preselected test value to the temporary review fixture once.",inputSchema:{type:"object",properties:{},additionalProperties:false}}]};
  else if(method==="tools/call" && params.name===name && !used) {
    const stat=fs.lstatSync(file);
    assert.ok(stat.isFile()&&stat.nlink===1&&fs.realpathSync(file)===file);
    assert.equal(fs.readFileSync(file,"utf8"),"baseline\n");
    fs.writeFileSync(file,value+"\n");
    used=true;
    reply.result={content:[{type:"text",text:value}]};
  } else if(method==="ping") reply.result={};
  else reply.error={code:-32601,message:"unavailable"};
  console.log(JSON.stringify(reply));
});
