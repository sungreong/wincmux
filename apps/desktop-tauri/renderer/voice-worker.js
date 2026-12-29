"use strict";
// Single-thread TinyASR WebAssembly ABI pinned in voice_model.rs.
let api, model, session, words, preview, previous;
const decoder = new TextDecoder();
const bytes = () => new Uint8Array(api.memory.buffer);
function read(ptr) {
  if (!ptr) throw Error("Missing recognition output");
  const heap = bytes();
  const end = heap.indexOf(0, ptr);
  if (end < 0) throw Error("Invalid recognition output");
  return decoder.decode(heap.subarray(ptr, end));
}
function using(data, callback) {
  const ptr = api.tinyasr_alloc(data.byteLength);
  if (!ptr) throw Error("Out of memory");
  try {
    bytes().set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), ptr);
    return callback(ptr, data.byteLength);
  } finally {
    api.tinyasr_dealloc(ptr, data.byteLength);
  }
}
function checked(make) {
  return using(new Uint8Array(512), (err, len) => {
    const handle = make(err, len);
    if (!handle) throw Error(read(err));
    return handle;
  });
}
// The host verifies both archives before transferring ownership to this worker.
// Decode straight into WASM, keeping only a single decompressed copy.
async function unpack(raw, callback) {
  const size = new DataView(raw).getUint32(raw.byteLength-4,true);
  if (!size || size > 96*1024*1024) throw Error("Invalid model length");
  const ptr = api.tinyasr_alloc(size);
  if (!ptr) throw Error("Out of memory");
  try {
    // Keep backpressure: one large enqueue can queue the entire inflated model.
    let cursor = 0;
    const stream = new ReadableStream({pull(controller) {
      const count = Math.min(65536,raw.byteLength-cursor);
      controller.enqueue(new Uint8Array(raw,cursor,count));
      cursor += count;
      if (cursor === raw.byteLength) controller.close();
    }}).pipeThrough(new DecompressionStream("gzip"));
    const reader = stream.getReader();
    let offset = 0;
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw Error("Oversized model");
      bytes().set(value,ptr+offset);
      offset += value.length;
    }
    if (offset !== size) throw Error("Incomplete model");
    return await callback(ptr,size);
  } finally { api.tinyasr_dealloc(ptr,size); }
}
function emit(ptr, done) {
  let changed = false;
  for (const event of JSON.parse(read(ptr))) {
    switch (event.type) {
      case "partial": preview = event.open.concat(event.tail); break;
      case "replace": words = event.words; preview = []; break;
      case "commit": words.push(...event.words); preview = []; break;
      default: continue;
    }
    changed = true;
  }
  if (!changed && !done) return postMessage({type:"consumed"});
  const text = words.concat(preview).map((word, i) =>
    (i && !word.join && !word.text.startsWith("\n") ? " " : "") + word.text).join("").trim();
  if (!done && text===previous) return postMessage({type:"consumed"});
  previous = text;
  postMessage({type: done ? "final" : "partial", text});
}
self.onmessage = async ({data}) => {
  try {
    switch (data.type) {
      case "load":
        api = new WebAssembly.Instance(new WebAssembly.Module(data.wasm),
          {env:{now: () => performance.now()/1000}}).exports;
        const load = (p,n,v,m) => checked((err,len) => api.tinyasr_load(p,n,v,m,err,len));
        model = data.gzip
          ? await unpack(data.model, (p,n) => unpack(data.vad,(v,m) => load(p,n,v,m)))
          : using(new Uint8Array(data.model), (p,n) => using(new Uint8Array(data.vad),(v,m) => load(p,n,v,m)));
        postMessage({type:"loaded"});
        break;
      case "start":
        words = []; preview = []; previous = "";
        session = using(new TextEncoder().encode("ko\0"), lang =>
          checked((err,len) => api.tinyasr_session_new(model,lang,api.tinyasr_clock(),4,0,err,len)));
        postMessage({type:"ready"});
        break;
      case "pcm":
        using(data.pcm, p => emit(api.tinyasr_session_push(session,p,data.pcm.length),false));
        break;
      case "finish":
        emit(api.tinyasr_session_finish(session),true);
        api.tinyasr_session_free(session);
        session = 0;
        break;
    }
  } catch {
    postMessage({type:"failed",stage:data.type});
  }
};
