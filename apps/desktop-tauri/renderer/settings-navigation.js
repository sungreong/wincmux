(() => {
  "use strict";
  const dialog = document.getElementById("terminalRendererDialog");
  const title = dialog.querySelector("h2");
  const close = document.getElementById("terminalRendererClose");
  const commands = document.getElementById("agentCommandManagerBtn");
  const node = (tag, className) => Object.assign(document.createElement(tag), {className});
  const header = node("header","settings-header");
  const sidebar = node("div","settings-sidebar");
  const pages = node("div","settings-pages");
  const list = node("div","settings-tabs");
  list.setAttribute("role","tablist");
  list.setAttribute("aria-label","Settings categories");
  const actions = node("div","settings-tools");
  const group = node("strong","settings-group");
  group.textContent = "Management tools";
  close.title = close.textContent;
  close.setAttribute("aria-label",close.textContent);
  close.innerHTML = paneIcon.close;
  header.append(title,close);
  commands.insertAdjacentHTML("afterbegin",paneIcon.code);
  actions.append(group,commands);
  sidebar.append(list,actions);
  dialog.querySelector("footer").remove();
  dialog.prepend(header,sidebar,pages);
  dialog.classList.add("settings-hub");
  const tabs = new Map();
  const narrow = matchMedia("(max-width: 680px)");
  const orient = () => list.setAttribute("aria-orientation",narrow.matches ? "horizontal" : "vertical");
  narrow.addEventListener("change",orient);
  orient();
  new ResizeObserver(() => {
    if (!dialog.open) return;
    const current = sidebar.contains(document.activeElement) ? document.activeElement : list.querySelector('[aria-selected=true]');
    current?.scrollIntoView({block:"nearest",inline:"nearest"});
  }).observe(sidebar);
  function select(id,focus = false) {
    if (!tabs.has(id)) return;
    for (const [key,{tab,page}] of tabs) {
      const active = key === id;
      tab.tabIndex = active ? 0 : -1;
      tab.setAttribute("aria-selected",String(active));
      page.hidden = !active;
    }
    pages.scrollTop = 0;
    if (focus) tabs.get(id).tab.focus();
  }
  list.addEventListener("keydown",event=>{
    const keys = [...tabs.keys()];
    const index = keys.indexOf(event.target.dataset.page);
    if (index < 0) return;
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const arrows = narrow.matches ? {ArrowLeft:index-1,ArrowRight:index+1} : {ArrowUp:index-1,ArrowDown:index+1};
    const next = {Home:0,End:keys.length-1,...arrows}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(keys[(next+keys.length)%keys.length],true);
  });
  function register({id,label,icon,build,open,leave}) {
    if (tabs.has(id)) throw Error("Duplicate settings page "+id);
    const tab = node("button","settings-tab");
    tab.type = "button";
    tab.id = "settings-tab-"+id;
    tab.dataset.page = id;
    tab.setAttribute("role","tab");
    tab.innerHTML = paneIcon[icon];
    tab.append(document.createTextNode(label));
    const page = node("section","settings-page");
    page.id = "settings-page-"+id;
    page.setAttribute("role","tabpanel");
    page.setAttribute("aria-labelledby",tab.id);
    tab.setAttribute("aria-controls",page.id);
    const heading = node("h3","settings-heading");
    heading.textContent = label;
    page.append(heading);
    build(page);
    tabs.set(id,{tab,page,open,leave});
    tab.onclick = () => select(id,true);
    list.append(tab);
    pages.append(page);
    page.hidden = tabs.size !== 1;
    tab.tabIndex = page.hidden ? -1 : 0;
    tab.setAttribute("aria-selected",String(!page.hidden));
  }
  register({id:"general",label:"General settings",icon:"settings",build:page=>page.append(dialog.querySelector(".ui-language-setting"))});
  register({id:"terminal",label:"Terminal",icon:"display",build:page=>{
    page.append(dialog.querySelector(".terminal-renderer-option"));
    window.wincmuxInput.settings(page);
    page.insertAdjacentHTML("beforeend", `<div class="terminal-font-setting"><label for="fontScaleSelect"><strong>Global terminal font size</strong></label><div class="font-scale-group"><select id="fontScaleSelect" class="font-scale-select" title="Global terminal font size (Ctrl+= / Ctrl+-)" aria-label="Global terminal font size (Ctrl+= / Ctrl+-)"><option value="80">80%</option><option value="85">85%</option><option value="90">90%</option><option value="95">95%</option><option value="100" selected>100%</option><option value="110">110%</option><option value="120">120%</option></select><button id="fontScaleResetBtn" type="button" class="font-scale-reset-btn" title="Reset font size to default (Ctrl+0)" aria-label="Reset font size to default (Ctrl+0)"><svg class="toolbar-btn-icon" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8A5 5 0 1 1 9 3.1"/><polyline points="9,1 9,4 12,4"/></svg></button></div></div>`);
  }});
  document.getElementById("terminalRendererSettingsBtn").addEventListener("click",()=>{
    for (const item of tabs.values()) item.open?.();
    select(list.querySelector('[aria-selected=true]').dataset.page,true);
  });
  dialog.addEventListener("close",()=>{ for (const item of tabs.values()) item.leave?.(); });
  window.wincmuxSettings = {register};
})();
