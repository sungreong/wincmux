"use strict";
const { until } = require("./benchmark.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

module.exports = async ({host,kind,temp,shot,id}) => {
  const local = kind === "local";
  const target = local ? path.join(temp,"wcm-focus.txt") : (kind === "docker" ? "/tmp/" : "/root/")+"wcm-focus.txt";
  const read = () => local ? fs.readFileSync(target,"utf8") :
    execFileSync("docker",["exec",id,"cat",target],{encoding:"utf8"});
  const external = text => local ? fs.writeFileSync(target,text) :
    execFileSync("docker",["exec","-i",id,"sh","-c",'cat > "$1"',"sh",target],{input:text});
  const ev = expression => host.eval(expression);
  const wait = (condition,label) => until(()=>ev(condition),kind+" "+label);
  const get = selector => "document.querySelector("+JSON.stringify(selector)+")";
  const click = selector => ev(get(selector)+".click()");
  const visible = selector => wait("!!"+get(selector)+"?.getClientRects().length",selector);
  const editor = ".viewer-editor-dialog .cm-content";
  const save = ".viewer-editor-dialog .fp-primary";
  const row = local ? '#viewerTree button[title="wcm-focus.txt"]' : '#entries button[data-relative="wcm-focus.txt"]';
  const key = (key,code) => ev(get(editor)+".dispatchEvent(new KeyboardEvent('keydown',"+
    JSON.stringify({key,code,ctrlKey:true,bubbles:true,cancelable:true})+"))");
  async function change(text){
    await ev(get(editor)+".focus()");
    await key("a","KeyA");
    await ev("(()=>{const d=new DataTransfer();d.setData('text/plain',"+JSON.stringify(text)+");"+
      get(editor)+".dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))})()");
    await wait("!"+get(save)+".disabled","dirty");
  }
  try {
    if(local) await ev("window.wincmuxWorkspaceViewer.open('files')");
    else await ev("if(document.getElementById('remoteViewer').hidden) document.getElementById('toggleRemoteViewer').click()");
    await visible(row);
    await click(row);
    await visible("#viewerEditFile");
    assert(await ev("typeof wincmuxCreateEditor==='undefined'"));
    await click("#viewerEditFile");
    await visible(editor);
    await change("한글 첫 저장");
    await key("s","KeyS");
    await wait(get(save)+".disabled&&"+get(editor)+".isContentEditable","save");
    assert.equal(read(),"한글 첫 저장");
    await change("보존할 초안");
    external("external one");
    await click(save);
    const compare=".fp-conflict button:first-of-type";
    await visible(compare);
    assert(await ev(get(save)+".disabled"));
    await key("s","KeyS");
    assert.equal(read(),"external one");
    await click(compare);
    await visible(".fp-review-area");
    const excerpt = await ev(get(".fp-review-area")+".textContent");
    assert(excerpt.includes("external one") && excerpt.includes("보존할 초안"));
    assert.equal(read(),"external one");
    await shot(host,kind+"-viewer-conflict");
    await click(".fp-conflict button:last-child");
    assert.equal(read(),"external one");
    external("external two");
    await click(save);
    await visible(compare);
    assert.equal(read(),"external two");
    await click(compare);
    assert((await ev(get(".fp-review-area")+".textContent")).includes("external two"));
    await click(".fp-conflict button:last-child");
    await click(save);
    await wait(get(save)+".disabled&&"+get(editor)+".isContentEditable","rechecked save");
    assert.equal(read(),"보존할 초안");
    await click(".viewer-editor-dialog .fp-bar button:last-child");
    await wait("!document.querySelector('.viewer-editor-dialog')","closed");
    await wait(get(local?"#viewerPreview":"#preview")+".textContent.includes('보존할 초안')","updated preview");
    await click(local?"#viewerClose":"#closeRemoteViewer");
    console.log(kind,"regular viewer save, double conflict, rebase and preview OK");
  } catch (error) {
    await shot(host,kind+"-viewer-error");
    console.error(await ev("document.querySelector('.viewer-editor-dialog')?.innerText?.slice(0,350)"));
    throw error;
  }
};
