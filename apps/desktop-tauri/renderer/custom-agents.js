"use strict";

window.wincmuxCustomAgents = function({ctx,body,box,error,element,button,refresh}) {
  const storage = "wincmux.customAgents.v1."+JSON.stringify(ctx.scope);
  const profiles = () => JSON.parse(localStorage.getItem(storage) || "[]");
  function save(rows) { localStorage.setItem(storage,JSON.stringify(rows)); }
  function argv(value,optional=false) {
    if (!value.trim() && optional) return [];
    const args = JSON.parse(value);
    if (!Array.isArray(args) || !args.length || args.length>64 || !args[0]?.trim?.() ||
        args.some(arg=>typeof arg!=="string" || arg.length>4096 || /[\r\n\0]/.test(arg))) throw Error("명령을 JSON 문자열 배열로 입력하세요.");
    return args;
  }
  function edit(row) {
    body.replaceChildren();
    error.textContent="";
    const form=element("form");
    function field(label,value,placeholder,required) {
      const wrap=element("label",label);
      const input=element("input");
      input.value=value || "";
      input.placeholder=placeholder;
      input.required=required;
      wrap.append(input); form.append(wrap);
      return input;
    }
    const provider=field("에이전트 이름",row?.provider,"예: Aider",true);
    const account=field("계정 이름",row?.account,"예: 업무용",true);
    const run=field("실행 명령 (JSON 배열)",row && JSON.stringify(row.run),'["aider"]',true);
    const usage=field("사용량 조회 명령 (선택)",row?.usage.length && JSON.stringify(row.usage),'["my-usage","--json"]',false);
    const format=element("details");
    format.append(element("summary","사용량 명령 형식"),element("p","현재 환경에서 실행할 명령을 입력하세요. 계정은 해당 CLI의 프로필 인수로 지정합니다. 사용량 명령은 다음 형식의 JSON을 출력해야 합니다."));
    format.append(element("code",'{"windows":[{"name":"주간","percent":24,"reset":"2026-12-08T00:00:00Z"}]}'));
    form.append(format,element("button","저장"),button("취소",refresh));
    form.onsubmit=event=>{
      event.preventDefault();
      try {
        const entry={id:row?.id || crypto.randomUUID(),provider:provider.value.trim(),account:account.value.trim(),run:argv(run.value),usage:argv(usage.value,true)};
        if (!entry.provider || !entry.account) throw Error("에이전트와 계정 이름을 입력하세요.");
        const rows=profiles();
        if (rows.some(other=>other.id!==entry.id && other.provider===entry.provider && other.account===entry.account)) throw Error("이미 등록한 에이전트 계정입니다.");
        const index=rows.findIndex(other=>other.id===entry.id);
        if(index<0) rows.push(entry); else rows[index]=entry;
        save(rows); refresh();
      } catch(cause) { error.textContent=cause.message; }
    };
    body.append(form);provider.focus();
  }
  const panel=element("section");
  panel.className="quota-provider custom-agents";
  const header=element("div");header.className="account-usage-heading";
  header.append(element("strong","사용자 지정 에이전트"),button("+ 에이전트 등록",()=>edit()));
  panel.append(header);
  for(const row of profiles()) {
    const item=element("article");item.className="account-usage-row";
    const identity=element("strong",row.provider);identity.append(element("small",row.account));
    const detail=element("div");detail.setAttribute("role","status");
    const actions=element("div");
    const start=button("실행",async()=>{
      start.disabled=true;
      try {await ctx.customLaunch(row.run);box.close();} catch(cause){detail.textContent=String(cause.message||cause);} finally{start.disabled=false;}
    });
    actions.append(start);
    if(row.usage.length) {
      const usage=button("사용량 조회",async()=>{
        usage.disabled=true; detail.textContent="조회 중…";
        try {
          const result=await ctx.customUsage(row.usage);
          if(!Array.isArray(result?.windows) || !result.windows.length) throw Error("사용량 구간을 찾을 수 없습니다.");
          const lines=result.windows.map(w=>{
            if(typeof w.name!=="string" || !Number.isFinite(w.percent) || w.percent<0 || w.percent>100) throw Error("사용량 구간 또는 백분율을 확인하세요.");
            const line=element("p");line.className="quota-window";
            const meter=element("progress");meter.max=100;meter.value=w.percent;meter.setAttribute("aria-label",w.name);
            const reset=w.reset==null?null:new Date(typeof w.reset==="number"?w.reset*1000:w.reset);
            line.append(element("span",w.name),element("b",w.percent+"%"),meter,element("small",reset && Number.isFinite(reset.getTime())?"초기화 · "+reset.toLocaleString():"초기화 시각 미제공"));
            return line;
          });
          detail.replaceChildren(...lines,element("small","마지막 조회 · "+new Date().toLocaleTimeString()));
        } catch(cause){detail.textContent=String(cause.message||cause);} finally{usage.disabled=false;}
      });
      actions.append(usage);
    }
    actions.append(button("편집",()=>edit(row)),button("등록 해제",()=>{
      detail.replaceChildren(element("span",row.provider+" · "+row.account),button("등록 해제 확인",()=>{save(profiles().filter(other=>other.id!==row.id));refresh();}),button("취소",()=>detail.replaceChildren()));
    }));
    item.append(identity,actions,detail);panel.append(item);
  }
  body.append(panel);
};
