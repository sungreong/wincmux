const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");
const { createHash } = require("node:crypto");

const source = readFileSync(join(__dirname, "../renderer/voice-worker.js"), "utf8");
function engine() {
  const self = {}, messages = [];
  runInNewContext(source, {self, ReadableStream, DecompressionStream, performance, TextEncoder, TextDecoder, postMessage:m=>messages.push(m)});
  return {messages, send:data=>self.onmessage({data})};
}

test("a failed load does not disclose model bytes or engine output", () => {
  const {send,messages} = engine();
  send({type:"load",wasm:new Uint8Array(8)});
  assert.equal(JSON.stringify(messages), '[{"type":"failed","stage":"load"}]');
});

const lab = process.env.WINCMUX_VOICE_FIXTURES;
test("Korean CPU streaming, finalization and a fresh silent session", {skip:!lab}, async () => {
  const {send,messages} = engine();
  const manifest = readFileSync(join(__dirname,"../src-tauri/src/voice_model.rs"),"utf8");
  function asset(name) {
    const data = readFileSync(join(lab,name));
    assert.ok(manifest.includes(createHash("sha256").update(data).digest("hex")));
    return data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength);
  }
  await send({type:"load",gzip:true,wasm:asset("tinyasr.wasm"),model:asset("ko.tzf.gz"),vad:asset("vad.gz")});
  assert.equal(messages.pop().type,"loaded");
  const wav = readFileSync(join(lab,"ko.wav"));
  assert.equal(wav.readUInt32LE(24),16000);
  const offset = wav.indexOf("data")+8;
  const pcm = Float32Array.from(new Int16Array(wav.buffer,wav.byteOffset+offset,wav.readUInt32LE(offset-4)/2),n=>n/32768);
  send({type:"start"});
  for(let i=0;i<pcm.length;i+=1024) send({type:"pcm",pcm:pcm.slice(i,i+1024)});
  assert.ok(messages.some(m=>m.type==="partial" && m.text));
  send({type:"finish"});
  assert.match(messages.pop().text,/프로젝트.*오류.*수정/);
  send({type:"start"});
  send({type:"pcm",pcm:new Float32Array(16000)});
  send({type:"finish"});
  assert.equal(messages.pop().text,"");
});
