"use strict";
// Only display names belong in taskbar previews. Never include prompt text or commands.
window.wincmuxCaption = (() => {
  const clean = value => String(value ?? "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g," ").replace(/\s+/g," ").trim();
  function format({role,serial,kind,name,provider,workspace,pinned},english) {
    const roles = english
      ? {float:"Floating input",desk:"Workspace window",focus:"Terminal window",board:"Window manager"}
      : {float:"플로팅 입력창",desk:"워크스페이스 창",focus:"터미널 창",board:"창 관리"};
    const env = {ssh:"SSH",docker:"Docker","ssh-docker":"SSH/Docker"}[kind];
    const agent = {claude:"Claude",codex:"Codex","cursor-agent":"Cursor",gemini:"Gemini"}[provider];
    const pane = clean(name).replace(/^(?:Terminal|터미널)\s*(\d+)$/i,english?"Terminal $1":"터미널 $1");
    const prefix = [roles[role],serial && "#"+serial,pinned && (english?"(pinned)":"(고정)")].filter(Boolean).join(" ");
    const project=clean(workspace);
    const parts = [prefix,env,pane,agent && !pane.toLowerCase().includes(agent.toLowerCase()) && agent,
      !/^wincmux$/i.test(project) && project];
    return [...new Set(parts.filter(Boolean))].join(" · ");
  }
  function bind(send) {
    let last="",pending,values;
    async function update(next) {
      values=next;
      const text=format(next,window.wincmuxI18n.language==="en");
      if(!text||text===last)return;
      last=text;
      if(pending)return;
      pending=true;
      try {
        let requested;
        do {
          requested=last;
          const title=await send("caption",{text:requested});
          if(requested===last&&title)document.title=title;
        } while(requested!==last);
      } catch(e) {last="";console.warn("Window title",e);}
      finally {pending=false;}
    }
    window.addEventListener("wincmux:languagechange",()=>{if(values)void update(values);});
    return update;
  }
  return {format,bind};
})();
