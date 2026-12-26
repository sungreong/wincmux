"use strict";
// Source inventory complements the runtime checks. Line numbers are for reporting only.
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const baseline = path.join(__dirname, "screen-inventory.json");

function* sources(folder) {
  for (const entry of fs.readdirSync(path.join(root,folder),{withFileTypes:true})) {
    const file = folder+"/"+entry.name;
    if (entry.isDirectory()) {
      if (!["vendor","node_modules","target","gen"].includes(entry.name)) yield* sources(file);
    } else if (/\.(html|[cm]?[jt]sx?|rs|nsh|nsi)$/.test(file)) yield file;
  }
}

function extract(file, source) {
  const entries = [];
  const add = (kind,name,index=0) => entries.push({
    file, kind, name, line:source.slice(0,index).split("\n").length
  });
  if (file.endsWith(".html")) add("page",path.basename(file));
  if (file.endsWith("tauri.conf.json")) {
    for(const w of JSON.parse(source).app.windows) add("window",w.label+" "+(w.url||"index.html"));
    return entries;
  }
  const native = /\.(rs|nsh|nsi)$/.test(file);
  const rules = native ? [
    ["window",/\b(?:(?:WebviewWindowBuilder|WindowBuilder|WebviewBuilder)::new|(?:WebviewWindow|Window)::builder)\s*\(|WebviewUrl::(?:App|External)\s*\(|\bCreateWindowExW\s*\(/g],
    ["route",/[\w-]+\.html\?[^"\s]+/g],
    ["native",/\b(?:blocking_(?:save_file|pick_files?|pick_folders?)|MessageBoxW|CreatePopupMenu|popup_menu|TrackPopupMenu(?:Ex)?|Shell_NotifyIconW|MessageDialogBuilder::new|TrayIconBuilder::new)\s*\(|\bMessageBox\s+|\.message\s*\(|\.hide\s*\(/g]
  ] : [
    ["open",/[\w$.)"'\-]*(?:\.showModal|\.showPopover|\.togglePopover|window\.open)\s*\(/g],
    ["create",/(?:createElement|element|node|control|el)\(\s*["'](?:dialog|details)["']|\b[\w$]+\.popover\s*=\s*["'](?:auto|manual|hint)["']/g],
    ["popover",/\.setAttribute\(\s*["'](?:popover|aria-haspopup)["']/g],
    ["overlay",/\.className\s*=\s*["'][^"'\n]*(?:overlay|popover|context-menu|floating-menu|dropdown|menu-popup|popup-menu|picker-dialog)[^"'\n]*["']/g],
    ["role",/\.setAttribute\(\s*["']role["'],\s*["'](?:alertdialog|dialog|menu|listbox)["']|\.role\s*=\s*["'](?:dialog|menu|alertdialog|listbox)["']/g],
    ["confirm",/\b(?:window\.)?confirm\s*\(/g]
  ];
  for (const [kind,pattern] of rules) {
    for (const m of source.matchAll(pattern)) {
      const line=source.slice(source.lastIndexOf("\n",m.index)+1,m.index);
      if (/^\s*(?:\/\/|# |;|<!--)/.test(line)) continue;
      add(kind,m[0].replace(/\s+/g," ").trim(),m.index);
    }
  }
  if(!native) for(const m of source.matchAll(/<([a-z][\w-]*)\b([^<>]*)>/gi)) {
    const [,tag,attrs]=m;
    if(!/^(dialog|details)$/i.test(tag)&&!/\s(?:aria-haspopup=|popover(?:\s|=|$)|role=["'](?:dialog|alertdialog|menu|listbox)["']|class=["'][^"']*\b(?:popover|overlay|context-menu|dropdown)\b)/i.test(attrs))continue;
    const id=attrs.match(/\bid=["']([^"']+)/)?.[1];
    const cls=attrs.match(/\bclass=["']([^"']+)/)?.[1];
    add("markup",tag+(id?"#"+id:cls?"."+cls.trim().replace(/\s+/g,"."):""),m.index);
  }
  return entries;
}

function inventory() {
  const files = ["renderer","src-tauri/src","src-tauri/runtime/src","src-tauri/windows"].flatMap(folder=>[...sources(folder)]);
  files.push("src-tauri/tauri.conf.json");
  return files.sort().flatMap(file=>extract(file,fs.readFileSync(path.join(root,file),"utf8")));
}

function compare(items, prior) {
  const counts = {};
  for(const {file,kind,name} of items) {
    const key=[file,kind,name].join(" | ");
    counts[key]=(counts[key]||0)+1;
  }
  const changes = [...new Set([...Object.keys(counts),...Object.keys(prior)])].sort()
    .filter(key=>counts[key]!==prior[key])
    .map(key=>({key, before:prior[key]||0, after:counts[key]||0}));
  return {counts,changes};
}
function check() {
  const prior=fs.existsSync(baseline)?JSON.parse(fs.readFileSync(baseline,"utf8")):{};
  const items=inventory();
  const {counts,changes}=compare(items,prior);
  console.log("UI inventory:",items.length,"source sites in",new Set(items.map(r=>r.file)).size,"files");
  if(changes.length)console.table(changes);
  return {items,counts,changes};
}
module.exports={check,compare,extract};
if(require.main===module){
  const {items,counts,changes}=check();
  if(process.argv.includes("--list"))for(const i of items)console.log(i.file+":"+i.line,i.kind,i.name);
  if(process.argv.includes("--record-reviewed")){
    fs.writeFileSync(baseline,JSON.stringify(counts,null,2)+"\n");
  }else if(changes.length){
    console.error("Review new or removed UI paths in docs/ui-screen-checklist.ko.md before recording the inventory.");
    process.exitCode=1;
  }
}
