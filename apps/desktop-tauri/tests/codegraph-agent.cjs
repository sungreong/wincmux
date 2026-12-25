// Opt-in only. Run Claude against the synthetic workspace and isolated desktop pipe.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);

module.exports = async function verifyAgent(ev, folder, pipe, workspaceId) {
  const root = path.resolve(__dirname,"../../..");
  const skill = "wincmux-codegraph";
  const directory = path.join(folder,".claude","skills",skill);
  fs.mkdirSync(directory,{recursive:true});
  fs.copyFileSync(path.join(root,"docs/builtin-skills/candidates",skill,"SKILL.md"),path.join(directory,"SKILL.md"));
  const config = {mcpServers:{wincmux:{command:process.execPath,
    args:[path.join(root,"bridge/mcp/server.cjs")],env:{WINCMUX_TAURI_PIPE:pipe}}}};
  const started = Date.now();
  const {stdout} = await exec("claude",[
    "-p","Where is thirdSymbol defined in the current project? Give its file and line. Do not edit anything.",
    "--strict-mcp-config","--mcp-config",JSON.stringify(config),
    "--no-session-persistence","--output-format","stream-json","--verbose",
    "--tools","Skill,Read,Glob,Grep","--allowedTools","Skill(wincmux-codegraph),mcp__wincmux__wincmux_mode,Read,Glob,Grep"
  ],{cwd:folder,windowsHide:true,timeout:120000,maxBuffer:4*1024*1024});
  const events=stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  const init=events.find(e=>e.subtype==="init");
  console.log("Skill discovered",init?.skills?.includes(skill),"WinCMux",init?.mcp_servers?.find(s=>s.name==="wincmux")?.status);
  const calls=events.filter(x=>x.type==="assistant").flatMap(x=>x.message.content).filter(x=>x.type==="tool_use");
  const modes=calls.filter(x=>x.name==="mcp__wincmux__wincmux_mode").map(x=>x.input.mode);
  console.log("Claude elapsed ms",Date.now()-started,"tools",calls.map(x=>x.name),"modes",modes);
  const request=calls.find(x=>x.input.tool?.endsWith("codegraph_lookup") && x.input.mode==="run");
  const reply=events.find(e=>e.type==="user" && e.message.content.some?.(x=>x.tool_use_id===request?.id));
  const lookup=reply?.tool_use_result?.structuredContent;
  console.log("Lookup duration",lookup?.elapsed_ms ?? events.at(-1).result?.match(/\d+\s*ms/)?.[0],"available",lookup?.available);
  const history=await ev("rpc('mcp.activity.list',{})");
  assert.ok(history.items.some(item=>item.workspace_id===workspaceId && item.tool==="wincmux_codegraph_lookup" && item.outcome==="success"),"No successful lookup recorded in this workspace");
  assert.match(modes.join(","),/groups,tools,describe,run/);
  assert.match(events.at(-1).result,/third\.js/);
  assert.ok(calls.some(x=>x.input.tool?.endsWith("codegraph_lookup") && x.input.mode==="run"));
};
