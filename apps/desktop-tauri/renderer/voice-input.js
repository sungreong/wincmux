(() => {
  "use strict";
  const prefix = "wincmux.voice.";
  const pref = key => localStorage.getItem(prefix + key);
  const put = (key, value) => localStorage.setItem(prefix + key, String(value));
  const enabled = () => pref("enabled") === "true";
  const minutes = () => [0,1,3,5,15].find(n => String(n) === pref("minutes")) ?? 1;
  const lang = (ko,en) => document.documentElement.lang === "en" ? en : ko;
  const invoke = op => window.__TAURI__.core.invoke("voice_model",{op});
  const announce = () => window.dispatchEvent(new Event("voicechange"));
  const channel = new BroadcastChannel(prefix+"state");
  const lockName = prefix+"capture";
  let active, worker, idle, busy = false, installed, error = "", remoteLoaded = false;
  function unload() {
    clearTimeout(idle);
    if (worker) channel.postMessage("released");
    worker?.terminate();
    worker = null;
    announce();
  }
  function schedule() {
    clearTimeout(idle);
    if (active || !worker) return;
    if (!minutes()) unload();
    else idle = setTimeout(unload, minutes()*60000);
  }
  function release(s) {
    s.stream?.getTracks().forEach(track => track.stop());
    if (s.node) s.node.onaudioprocess = null;
    s.context?.close().catch(()=>{});
    s.context = s.stream = s.node = null;
  }
  function end(s, reason, keep = false) {
    if (s !== active) return;
    active = null;
    clearInterval(s.monitor);
    clearTimeout(s.timeout);
    release(s);
    s.unlock?.();
    if (!keep) unload();
    else schedule();
    s.done(reason);
    announce();
    channel.postMessage("changed");
  }
  function fail(s, message) {
    if (s !== active) return;
    error = message || lang("인식에 실패했습니다. 모델과 장치를 확인하세요.","Recognition failed. Check the model and device.");
    end(s,error);
  }
  let checking;
  async function status() {
    if (installed === undefined) {
      checking ??= invoke("status").finally(() => { checking = null; });
      const result = await checking;
      installed ??= result.installed;
    }
    const locks = await navigator.locks.query();
    return {installed,enabled:enabled() && installed,loaded:!!worker || remoteLoaded,busy,
      recording:!!active || locks.held.some(l=>l.name===lockName),minutes:minutes(),deviceId:pref("device")||"",error};
  }
  async function action(op,value) {
    if (busy) return;
    error = "";
    if (op==="enable") {
      if (value && !(await status()).installed) throw Error(lang("먼저 모델을 설치하세요.","Install the model first."));
      put("enabled",!!value);
      if (!value) { if (active) end(active); unload(); }
    } else if (op==="device") put("device",value);
    else if (op==="minutes") { put("minutes",value); schedule(); }
    else if (op==="unload") {
      if (!active) unload();
      channel.postMessage("unload");
    } else if (op==="install" || op==="delete") {
      busy = true;
      announce();
      try {
        await navigator.locks.request(lockName,{ifAvailable:true},async lock => {
          if (!lock) throw Error(lang("다른 창의 음성 작업을 먼저 마치세요.","Finish the voice operation in the other window first."));
          if (op==="delete") { put("enabled",false); unload(); }
          installed = (await invoke(op)).installed;
          put("enabled",installed && op==="install");
        });
      } catch (e) {
        installed = undefined;
        error = String(e?.message || e);
        throw e;
      } finally {
        busy = false;
        channel.postMessage("model");
        announce();
      }
      return;
    }
    announce();
  }
  channel.onmessage = ({data}) => {
    if (data==="inspect" && worker) channel.postMessage("loaded");
    if (data==="loaded") remoteLoaded = true;
    if (data==="released") remoteLoaded = false;
    if (data==="model") installed = undefined;
    if ((data==="unload" || data==="model") && !active) unload();
    else announce();
  };
  channel.postMessage("inspect");
  window.addEventListener("storage", e => {
    if (!e.key?.startsWith(prefix)) return;
    if (!enabled()) { if (active) end(active); unload(); }
    else { schedule(); announce(); }
  });
  window.addEventListener("pagehide",()=>{ if(active) end(active); unload(); });
  function finish(s) {
    if (s !== active || s.stopping) return;
    if (!s.started) return end(s);
    s.stopping = true;
    release(s);
    if (!s.preview) s.display(lang("인식 마무리 중…","Finishing…"));
    s.timeout = setTimeout(()=>fail(s),30000);
    worker.postMessage({type:"finish"});
  }
  async function capture(s) {
    const id = pref("device");
    const stream = await navigator.mediaDevices.getUserMedia({audio:{
      ...(id ? {deviceId:{exact:id}} : {}),channelCount:1,autoGainControl:false
    }});
    if (s !== active) { stream.getTracks().forEach(t=>t.stop()); return; }
    s.stream = stream;
    stream.getAudioTracks()[0].onended = ()=>fail(s,lang("마이크 연결이 끊겼습니다.","Microphone disconnected."));
    const ctx = s.context = new AudioContext({sampleRate:16000});
    await ctx.resume();
    if (s !== active || !s.valid()) return end(s);
    const node = s.node = ctx.createScriptProcessor(1024,1,1);
    node.onaudioprocess = e => {
      if (active !== s || s.stopping) return;
      if (++s.pending > 80) return fail(s,lang("처리가 지연되어 중지했습니다.","Stopped due to processing delay."));
      const pcm = e.inputBuffer.getChannelData(0).slice();
      worker.postMessage({type:"pcm",pcm},[pcm.buffer]);
    };
    ctx.createMediaStreamSource(stream).connect(node);
    node.connect(ctx.destination);
    s.started = true;
    clearTimeout(s.timeout);
    s.display(lang("듣는 중…","Listening…"));
  }
  async function start(s) {
    clearTimeout(idle);
    s.timeout = setTimeout(()=>fail(s,lang("준비 시간이 초과되었습니다.","Start timed out.")),45000);
    s.monitor = setInterval(()=>{ if (!s.valid()) end(s); },150);
    channel.postMessage("unload");
    const cold = !worker;
    if (cold) {
      const [wasm,model,vad] = await Promise.all([invoke("wasm"),invoke("model"),invoke("vad")]);
      if (s !== active) return;
      worker = new Worker("./voice-worker.js");
      worker.postMessage({type:"load",wasm,model,vad,gzip:true},[wasm,model,vad]);
    }
    worker.onerror = () => fail(s);
    worker.onmessage = ({data}) => {
      if (active !== s) return;
      if (!s.valid()) return end(s);
      if (data.type==="failed") return fail(s);
      if (data.type==="loaded") {
        channel.postMessage("loaded");
        worker.postMessage({type:"start"});
      }
      if (data.type==="ready") capture(s).catch(()=>fail(s,lang("마이크 권한과 입력 장치를 확인하세요.","Check microphone permission and input device.")));
      if (data.type==="consumed") s.pending--;
      if (data.type==="partial") {
        s.pending--;
        if (!s.stopping) {
          s.preview = data.text;
          s.display(data.text || lang("듣는 중…","Listening…"));
        }
      }
      if (data.type==="final") {
        const text = data.text;
        end(s,text ? "" : lang("음성이 감지되지 않았습니다.","No speech detected."),true);
        if (text && s.valid()) s.insert(text);
      }
    };
    if (!cold) worker.postMessage({type:"start"});
  }
  function bind({editor,bar,entry,key,available,options}) {
    const mic = document.createElement("button");
    mic.type = "button";
    mic.className = "composer-icon-button voice-mic";
    mic.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8"/></svg>';
    const stop = document.createElementNS("http://www.w3.org/2000/svg","svg");
    stop.setAttribute("viewBox","0 0 20 20");
    stop.setAttribute("aria-hidden","true");
    stop.innerHTML = '<rect x="4" y="4" width="12" height="12" rx="2"/>';
    mic.append(stop);
    bar.prepend(mic);
    const live = document.createElement("div");
    live.className = "voice-live";
    live.hidden = true;
    live.setAttribute("data-i18n-ignore","");
    const transcript = document.createElement("span");
    const prefix = document.createTextNode("");
    const suffix = document.createTextNode("");
    const result = document.createElement("strong");
    transcript.append(prefix,result,suffix);
    result.setAttribute("role","status");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.innerHTML = paneIcon.close;
    live.append(transcript,cancel);
    // Both elements occupy the same grid cell. The textarea keeps its exact
    // dimensions and original value until the recognizer commits the text.
    let wrapper;
    if (entry === editor) {
      wrapper = document.createElement("div");
      wrapper.className = "voice-draft";
      editor.before(wrapper);
      wrapper.append(editor);
    }
    editor.after(live);
    const submit = entry.querySelector(".composer-submit");
    const current = () => active?.editor === editor;
    let composing = false;
    editor.addEventListener("compositionstart",()=>{
      composing = true;
      if (current()) end(active);
    });
    editor.addEventListener("compositionend",()=>{ composing = false; });
    const display = text => {
      const cursor = current() ? active.cursor : editor.selectionEnd;
      const left = text ? editor.value.slice(0,cursor) : "";
      const right = text ? editor.value.slice(cursor) : "";
      prefix.data = left + (/\S$/.test(left) ? " " : "");
      suffix.data = (/^\S/.test(right) ? " " : "") + right;
      result.textContent = text;
      live.hidden = !text;
      if (text) {
        const line = result.getClientRects();
        const end = line[line.length-1];
        if (end) transcript.scrollTop += end.bottom - transcript.getBoundingClientRect().bottom;
      }
    };
    const refresh = () => {
      const own = current();
      if (own) submit?.setAttribute("aria-disabled","true");
      else submit?.removeAttribute("aria-disabled");
      mic.hidden = !enabled() || (!own && !available());
      mic.disabled = !own && (!!active || busy || editor.disabled || editor.readOnly);
      mic.title = own ? lang("받아쓰기 중지","Stop dictation") : lang("받아쓰기 시작","Start dictation");
      mic.setAttribute("aria-label",mic.title);
      mic.setAttribute("aria-pressed",String(own));
      cancel.title = own ? lang("받아쓰기 취소","Cancel dictation") : lang("닫기","Close");
      cancel.setAttribute("aria-label",cancel.title);
      if (!own && !live.hidden && !available()) display("");
    };
    if (options) {
      const settings = document.createElement("button");
      settings.type = "button";
      settings.textContent = "Voice input";
      settings.onclick = () => {
        options.hidePopover();
        const dialog = document.getElementById("terminalRendererDialog");
        document.getElementById("terminalRendererSettingsBtn").click();
        document.getElementById("settings-tab-voice")?.click();
        dialog.addEventListener("close",()=>editor.focus(),{once:true});
      };
      options.append(settings);
    }
    cancel.onclick = () => { if (current()) end(active); else display(""); editor.focus(); };
    const changed = () => {
      if (current() && !active.valid()) end(active);
      else if (!current() && !live.hidden) display("");
      refresh();
    };
    window.addEventListener("voicechange",refresh);
    window.addEventListener("wincmux:languagechange",refresh);
    editor.addEventListener("input",changed);
    mic.onclick = () => {
      if (current()) return finish(active);
      if (active || composing || !enabled() || !available() || !key()) return;
      const owner = key(), original = editor.value, cursor = editor.selectionEnd;
      const s = active = {editor,cursor,pending:0,display,
        valid:()=>enabled() && available() && key()===owner && editor.value===original &&
          !editor.disabled && !editor.readOnly && !!editor.getClientRects().length && !!mic.isConnected,
        done:reason=>{display(reason || "");refresh();},
        insert:text=>{
          const before = cursor && /\S$/.test(original.slice(0,cursor)) ? " " : "";
          const after = /^\S/.test(original.slice(cursor)) ? " " : "";
          // Keep a long transcription from resizing and recentering the dialog.
          if (editor.closest("dialog[open]") && getComputedStyle(editor).fieldSizing === "content") {
            editor.style.height = getComputedStyle(editor).height;
          }
          editor.setRangeText(before + text + after,cursor,cursor,"end");
          editor.dispatchEvent(new Event("input",{bubbles:true}));
          editor.focus();
          if (cursor === original.length) editor.scrollTop = editor.scrollHeight;
        }};
      error = "";
      display(lang("마이크 준비 중… ‘듣는 중’이 표시되면 말씀하세요.","Preparing microphone… Wait for Listening before speaking."));
      announce();
      if (!navigator.locks || !navigator.mediaDevices?.getUserMedia) {
        return fail(s,lang("이 창에서 마이크를 사용할 수 없습니다.","Microphone unavailable in this window."));
      }
      navigator.locks.request(lockName,{ifAvailable:true},lock=>{
        if (active !== s) return;
        if (!lock) return fail(s,lang("다른 창에서 음성 입력을 사용 중입니다.","Voice input is in use in another window."));
        return new Promise(resolve=>{
          s.unlock = resolve;
          start(s).catch(()=>fail(s));
        });
      }).catch(()=>fail(s));
    };
    refresh();
    return {refresh:changed,dispose(){
      if (current()) end(active);
      window.removeEventListener("voicechange",refresh);
      window.removeEventListener("wincmux:languagechange",refresh);
      editor.removeEventListener("input",changed);
      submit?.removeAttribute("aria-disabled");
      mic.remove();
      live.remove();
      if (wrapper) wrapper.replaceWith(editor);
    }};
  }
  window.addEventListener("keydown",event=>{
    if (!active || event.isComposing || event.key!=="Escape" || document.querySelector(":popover-open")) return;
    const dialog = event.target.closest?.("dialog[open]");
    if (dialog && !dialog.contains(active.editor)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    end(active);
  },true);
  window.wincmuxVoice = {status,action,bind,resources:()=>({loaded:!!worker || remoteLoaded,recording:!!active,minutes:minutes()}),blocked:editor=>active?.editor===editor};
})();
