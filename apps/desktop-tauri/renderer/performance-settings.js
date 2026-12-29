(() => {
  "use strict";
  const prefs = window.wincmuxPerformance;
  const t = (ko,en) => document.documentElement.lang === "en" ? en : ko;
  let page, timer, previous, generation = 0;
  const controls = {};
  const outputs = {};
  const labels = [];
  function node(parent,tag,ko,en) {
    const el = document.createElement(tag);
    if (ko) labels.push(() => { el.textContent = t(ko,en); });
    parent.append(el);
    return el;
  }
  function control(root,key,ko,en,options) {
    const row = node(root,"label");
    node(row,"span",ko,en);
    const input = controls[key] = node(row,options ? "select" : "input");
    if (options) {
      for (const [value,k,e] of options) node(input,"option",k,e).value = value;
    } else input.type = "checkbox";
    input.onchange = () => {
      if (key === "minutes") {
        void window.wincmuxVoice.action(key,Number(input.value)).finally(draw);
      } else prefs.set(key,options ? input.value : input.checked);
    };
  }
  function build(container) {
    page = container;
    const root = node(page,"div");
    root.className = "resource-settings";
    root.setAttribute("data-i18n-ignore","");
    const stats = node(root,"dl");
    for (const [key,ko,en] of [["cpu","CPU","CPU"],["ram","전용 RAM","Private RAM"],["voice","음성 모델","Voice model"]]) {
      const item = node(stats,"div");
      node(item,"dt",ko,en);
      outputs[key] = node(item,"dd");
      outputs[key].textContent = "—";
    }
    node(root,"p","이 PC의 WinCMux 코어와 화면(WebView2 포함)을 2초마다 측정합니다. 터미널에서 실행 중인 도구는 제외합니다.",
      "Samples WinCMux and WebView2 on this PC every 2 seconds. Tools running in terminals are excluded.");
    control(root,"mode","성능 모드","Performance mode",[
      ["eco","절약","Efficiency"],["balanced","균형","Balanced"],["fast","빠른 응답","Responsive"]
    ]);
    const hint = node(root,"p");
    labels.push(() => {
      const active = prefs.pollMs(false)/1000, hidden = prefs.pollMs(true)/1000;
      hint.textContent = t(`에이전트 상태 확인 간격은 화면을 볼 때 ${active}초, 숨겼을 때 ${hidden}초입니다. 직접 바꾼 옵션은 유지됩니다.`,
        `Checks agent status every ${active}s while visible and ${hidden}s while hidden. Manual overrides are kept.`);
    });
    control(root,"hidden","숨긴 터미널 그리기 중지","Pause hidden terminal drawing");
    control(root,"cleanup","그래픽 메모리 자동 정리","Release idle graphics memory");
    node(root,"p","숨긴 화면의 WebGL 리소스를 해제합니다. 작업과 출력 수집은 계속됩니다.",
      "Releases hidden WebGL resources. Jobs and output capture continue.");
    control(root,"lines","새 터미널 출력 보관량","New terminal scrollback",[2000,5000,10000,20000].map(n => {
      const s = n.toLocaleString("en-US");
      return [n,s+"줄",s+" lines"];
    }));
    control(root,"minutes","음성 모델 자동 해제","Unload idle voice model",
      [0,1,3,5,15].map(n => [n,n ? n+"분" : "즉시",n ? n+" min" : "Immediately"]));
    draw();
  }
  function draw() {
    for (const label of labels) label();
    controls.mode.value = prefs.mode();
    controls.hidden.checked = prefs.saveHidden();
    controls.cleanup.checked = prefs.cleanup();
    controls.lines.value = prefs.scrollback();
    const voice = window.wincmuxVoice.resources();
    controls.minutes.value = voice.minutes;
    outputs.voice.textContent = voice.recording ? t("인식 중","Recording") :
      voice.loaded ? t("로드됨","Loaded") : t("미로드","Unloaded");
  }
  async function sample(id) {
    try {
      const {rows,cores} = await window.__TAURI__.core.invoke("resource_usage");
      if (id !== generation || !rows.length) throw Error();
      const time = performance.now();
      const ticks = new Map(rows.map(([pid,ms])=>[pid,ms]));
      if (previous && time > previous.time) {
        const elapsed = rows.reduce((sum,[pid,ms])=>sum+Math.max(0,ms-(previous.ticks.get(pid) ?? ms)),0);
        outputs.cpu.textContent = Math.min(100,100*elapsed/(time-previous.time)/cores).toFixed(1)+"%";
      }
      outputs.ram.textContent = Math.round(rows.reduce((sum,row)=>sum+row[2],0)/1048576)+" MiB";
      previous = {time,ticks};
    } catch {
      if (id !== generation) return;
      previous = null;
      outputs.cpu.textContent = outputs.ram.textContent = "—";
    }
    timer = setTimeout(()=>sample(id),2000);
  }
  function sync() {
    generation++;
    clearTimeout(timer);
    previous = null;
    outputs.cpu.textContent = outputs.ram.textContent = "—";
    if (!page.hidden && !document.hidden && page.closest("dialog")?.open) void sample(generation);
  }
  window.wincmuxSettings.register({id:"performance",label:"Performance and resources",icon:"settings",build,open:sync,leave:sync});
  new MutationObserver(sync).observe(page,{attributes:true,attributeFilter:["hidden"]});
  document.addEventListener("visibilitychange",sync);
  for (const event of ["voicechange","wincmux:performancechange","wincmux:languagechange"]) window.addEventListener(event,draw);
})();
