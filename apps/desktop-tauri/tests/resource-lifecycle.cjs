// Runs inside an isolated benchmark WebView with a temporary profile.
module.exports = async function checkResources() {
 const result = {};
 for (const width of [360, 680, 1280]) {
   const decision = window.confirm("Delete group Sample?\nAll terminals, including hidden ones, move to Default. Running sessions stay open.");
   const dialog = document.querySelector("dialog.workspace-confirm[open]");
   dialog.style.maxWidth = Math.min(innerWidth - 36, width - 36) + "px";
   const bounds = dialog.getBoundingClientRect();
   if (Math.abs(bounds.left + bounds.width/2 - innerWidth/2) > 2 ||
       Math.abs(bounds.top + bounds.height/2 - innerHeight/2) > 2) {
     throw Error("Confirmation is off center: " + JSON.stringify(bounds));
   }
   dialog.querySelector("button").click();
   if (await decision) throw Error("Cancel was not honored");
 }
 result.confirmCentered = true;
 document.getElementById("terminalRendererSettingsBtn").click();
 document.querySelector("#settings-tab-performance").click();
 const resources = async()=>await window.__TAURI__.core.invoke('resource_usage');
 const mem=async()=>Math.round((await resources()).rows.reduce((s,r)=>s+r[2],0)/1048576);
 const wait = ms=>new Promise(resolve=>setTimeout(resolve,ms));
 await wait(2400);
 const page=document.querySelector('#settings-page-performance');
 result.metrics=Array.from(page.querySelectorAll('dd'),e=>e.textContent);
 result.label=document.querySelector('#settings-tab-performance').textContent;
 result.hidden=document.hidden;
 result.processes=(await resources()).rows.length;
 const [mode,lines,idle]=page.querySelectorAll('select');
 const change=(el,value)=>{el.value=value;el.dispatchEvent(new Event('change'))};
 change(mode,'eco');change(lines,10000);change(idle,3);
 if(terminalDefaults().scrollback!==10000||window.wincmuxVoice.resources().minutes!==3||wincmuxPerformance.pollMs(true)!==30000)throw Error('settings mismatch');
 change(mode,'balanced');change(lines,5000);change(idle,1);
 document.querySelector('#terminalRendererClose').click();
 const host=document.createElement('div');
 host.style.cssText='position:fixed;inset:0';
 document.body.append(host);
 const term=new window.Terminal(terminalDefaults());
 term.open(host);
 const mgr=window.wincmuxTerminalRenderer;
 mgr.register(term,console.error);
 const measure=[];
 for(let i=0;i<1500;i++){
   host.hidden=true;
   await wait(0);
   if(term.element.style.contentVisibility!=='hidden')throw Error('drawing still active');
   await new Promise(resolve=>term.write('hidden-'+i+'\r\n',resolve));
   host.hidden=false;
   await wait(0);
   if(!document.hidden&&term.element.style.contentVisibility==='hidden')throw Error('drawing stalled');
   if(i%150===149)measure.push(await mem());
 }
 const buffer=term.buffer.active;
 for(let i=0;i<1500;i++)if(buffer.getLine(i)?.translateToString(true)!=='hidden-'+i)throw Error('output '+i);
 result.hiddenOutput=1500;result.memory=measure;
 mgr.unregister(term);term.dispose();host.remove();
 if(!document.hidden&&(!result.metrics[0].endsWith('%')||!(parseInt(result.metrics[1])>0)))throw Error(JSON.stringify(result));
 await wait(4000);
 result.settled=await mem();
 return result;
};
