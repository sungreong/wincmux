"use strict";
window.focusActions = ({windows, current, host, context, option, board}) => {
  const t=window.wincmuxI18n.t;
  const local=windows.filter(w=>w.host===host);
  function action(name,items,save=false){
    if(items.length)option(t(name)+" ("+items.length+")",()=>board({labels:items.map(w=>w.label),save}));
  }
  if(current)action("Close other windows",windows.filter(w=>w.label!==current.label));
  if(context) {
    action("Close windows in this workspace",local.filter(w=>current?w.compatible||w.label===current.label:w.key===context.key));
    if(context.connection)action("Close windows on this SSH connection",local.filter(w=>current?w.sameConnection:w.connection===context.connection));
    if(context.container)action("Close windows in this container",local.filter(w=>current?w.sameContainer:w.container===context.container));
  }
  action("Close all workspace windows",windows);
  if(!windows.some(w=>w.independent))action("Save layout and close all",windows,true);
  if(localStorage.getItem("wincmux.focus.batch.v1"))option(t("Restore last layout"),()=>board({restore:true}));
};
