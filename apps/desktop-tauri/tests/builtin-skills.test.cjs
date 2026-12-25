"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("packaged requests use the installed skill body without metadata or CLI prefixes", async () => {
  const {builtinSkills} = await import("../scripts/builtin-skills.mjs");
  const items = await builtinSkills();
  assert.deepEqual(items.map(x=>x.name), ["summary","review","handoff","impact","verify","codegraph"].map(id=>"wincmux-"+id));
  for(const {name,title,titleEn,prompt,promptEn} of items){
    const dir = path.join(__dirname,"../../../docs/builtin-skills/candidates",name);
    const read = file=>fs.readFileSync(path.join(dir,file),"utf8").replaceAll("\r\n","\n");
    assert.ok(read("SKILL.md").trim().endsWith("# "+title+"\n\n"+prompt));
    assert.ok(read("agents/openai.yaml").includes("allow_implicit_invocation: "+(name==="wincmux-codegraph")));
    assert.ok(titleEn && title);
    for(const request of [prompt,promptEn]){
      assert.doesNotMatch(request,/^\s*(?:---|[$/!#])/);
      assert.ok(request.length>60);
      if(name==="wincmux-codegraph")for(const term of ["groups","tools","describe","run","code_search","codegraph_lookup","available","elapsed_ms"])assert.ok(request.includes(term),term);
    }
  }
});
