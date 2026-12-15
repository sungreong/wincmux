const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {spawn,execFileSync} = require("node:child_process");
const {until,portNumber} = require("./benchmark.cjs");

module.exports = async function verifyClone(cdp,temp) {
  const source=path.join(temp,"source"),site=path.join(temp,"www"),parent=path.join(temp,"clone parent");
  for(const p of [source,site,parent]) fs.mkdirSync(p);
  const git=(...args)=>execFileSync("git",args,{cwd:source,windowsHide:true,stdio:"pipe",encoding:"utf8"}).trim();
  git("init");
  fs.writeFileSync(path.join(source,"proof.txt"),"workspace clone");
  git("add","proof.txt");
  git("-c","user.name=Fixture","-c","user.email=fixture@example.org","commit","-m","fixture");
  const origin=path.join(site,"example.git");
  git("clone","--bare",source,origin);
  git("--git-dir="+origin,"update-server-info");
  const port=await portNumber();
  const server=spawn("python",["-m","http.server",String(port),"--bind","127.0.0.1","--directory",site],{windowsHide:true,stdio:"ignore"});
  const url="http://127.0.0.1:"+port+"/example.git";
  const ev=code=>cdp.eval(code);
  try {
    await until(async()=>{try{return (await fetch(url+"/HEAD")).ok;}catch{return false;}},"fixture repository");
    await ev("window.confirm=()=>false;document.querySelector('#toggleWorkspaceCreateBtn').click()");
    assert.ok(await ev("!document.querySelector('#workspaceFolderFields').hidden"));
    const choose=()=>ev("var mode=document.querySelector('#workspaceAddMode');mode.value='clone';mode.dispatchEvent(new Event('change'))");
    await choose();
    const submit=url=>ev("document.querySelector('#cloneParent').value="+JSON.stringify(parent)+";document.querySelector('#cloneUrl').value="+JSON.stringify(url)+";document.querySelector('#workspaceCloneForm button[type=submit]').click()");
    await ev("document.querySelector('#cloneParent').value="+JSON.stringify(parent)+";document.querySelector('#cloneUrl').value="+JSON.stringify(url));
    for(const width of [210,232,280]) {
      const aligned=await ev(`(()=>{
        const form=document.getElementById("workspaceCloneForm");
        form.style.width="${width}px";
        const pairs=[...form.querySelectorAll("input")].map(input=>{
          const button=input.nextElementSibling;
          const a=input.getBoundingClientRect(),b=button.getBoundingClientRect();
          const icon=button.querySelector('svg[aria-hidden="true"]');
          return icon && b.width===32 && b.height===32 && button.title && button.title===button.getAttribute("aria-label")
            && a.width>60 && a.right<=b.left && Math.abs(a.top-b.top)<1 && a.height===b.height && button.scrollWidth<=button.clientWidth+1;
        });
        return pairs.every(Boolean) && form.scrollWidth<=form.clientWidth;
      })()`);
      assert.ok(aligned,"input and action share one row at "+width+"px");
    }
    const clipForm=await ev(`(()=>{const f=document.getElementById("workspaceCloneForm");f.style.removeProperty("width");const r=f.parentElement.getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height,scale:1};})()`);
    const shot=await cdp.request("Page.captureScreenshot",{format:"png",clip:clipForm});
    fs.writeFileSync(path.join(temp,"git-clone.png"),Buffer.from(shot.data,"base64"));
    await submit(url);
    await until(()=>ev("selectedWorkspace()?.name==='example' && !workspaceCreatePending"),"cloned workspace active",25000).catch(async error=>{
      console.error(await ev("({name:selectedWorkspace()?.name,pending:workspaceCreatePending,status:document.querySelector('#cloneStatus').textContent,dialog:document.querySelector('dialog[open]')?.id})"));throw error;
    });
    const dest=path.join(parent,"example");
    const launchGrid=await ev(`(()=>{
      const pair=[...document.querySelectorAll(".account-launch-pair")].find(el=>el.getBoundingClientRect().width>0);
      if (!pair) return null;
      for (const group of pair.parentElement.querySelectorAll(".account-launch-pair")) {
        const [launch,menu]=group.children;
        const a=getComputedStyle(launch), b=getComputedStyle(menu);
        if ([a.borderTopRightRadius,a.borderBottomRightRadius,b.borderTopLeftRadius,b.borderBottomLeftRadius].some(radius=>radius!=="0px")
            || Math.abs(launch.getBoundingClientRect().right-menu.getBoundingClientRect().left)>1) return null;
      }
      const bounds=pair.parentElement.getBoundingClientRect();
      return {x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height,scale:1};
    })()`);
    assert.ok(launchGrid,"tool launch and profile buttons meet at a straight seam");
    const launchShot=await cdp.request("Page.captureScreenshot",{format:"png",clip:launchGrid});
    fs.writeFileSync(path.join(temp,"launch-profiles.png"),Buffer.from(launchShot.data,"base64"));
    const stripResult=await ev(`(()=>{
      const api=window.wincmuxLaunchProfiles;
      const saved=api.getAll();
      try {
        const extra=Array.from({length:40-saved.items.length},(_,i)=>({id:"qa-"+i,name:"Agent "+i,command:"qa-agent",icon:"terminal"}));
        api.save({...saved,items:[...saved.items,...extra]});
        const strip=[...document.querySelectorAll(".launch-tool-strip")].find(el=>el.offsetWidth);
        const cards=[...strip.querySelectorAll("button[data-profile-id]")];
        // Greedy wrap expected from measured widths (8px gap, strip padding excluded), compared with the real rows.
        const rows=()=>{
          const style=getComputedStyle(strip),avail=strip.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
          const rects=[...strip.children].map(item=>item.getBoundingClientRect());
          let x=0,row=0;const expected=rects.map((r,i)=>{if(i&&x+8+r.width>avail+.5){row++;x=0}else if(i)x+=8;x+=r.width;return row});
          const actual=[];rects.forEach((r,i)=>actual.push(i?(r.top<=rects[i-1].top+1?actual[i-1]:actual[i-1]+1):0));
          return {ok:JSON.stringify(expected)===JSON.stringify(actual),perRow:Math.max(...expected)>=0?expected.filter(n=>n===0).length:0,rects};
        };
        const sized=cards.every(card=>{const r=card.getBoundingClientRect(),compact=card.dataset.compact==="true";
          return compact?(r.width===44&&r.height===44):(r.width===76&&r.height===76)});
        const compactCount=cards.filter(card=>card.dataset.compact==="true").length;
        const wide=rows();
        const wideOk=wide.ok&&wide.perRow>=4&&sized&&compactCount===4;
        strip.style.width="240px";
        const narrow=rows();
        cards.at(-1).focus();
        const claudeName=strip.querySelector('[data-profile-id="claude"] .launch-profile-name');
        const last=cards.at(-1).getBoundingClientRect();
        const edge=strip.getBoundingClientRect();
        const custom=cards.filter(card=>card.dataset.compact!=="true");
        const customNames=custom.every(card=>card.querySelector(".launch-profile-name").getBoundingClientRect().width>1);
        return wideOk && narrow.ok && narrow.perRow<=wide.perRow && sized && cards.length===40 && custom.length===36 && customNames
          && narrow.rects.every(r=>r.right<=edge.right+1)
          && claudeName.getBoundingClientRect().width<=1 && claudeName.textContent.includes("Claude")
          && strip.scrollWidth<=strip.clientWidth && document.activeElement===cards.at(-1) && last.right<=edge.right+1;
      } finally { api.save(saved); }
    })()`);
    assert.ok(stripResult,"4 icon-only 44px built-ins plus 76px custom launchers wrap by width, with keyboard access");
    const original=await ev("wincmuxLaunchProfiles.getAll()");
    try {
      const examples=[{id:"qa-review",name:"Review",icon:"terminal",command:"qa-review"},{id:"qa-build",name:"Build",icon:"bolt",command:"qa-build"}];
      await ev("wincmuxLaunchProfiles.save("+JSON.stringify({...original,items:original.items.concat(examples)})+")");
      const clip=await ev(`(()=>{const strip=[...document.querySelectorAll(".launch-tool-strip")].find(el=>el.offsetWidth);
        strip.scrollIntoView({block:"center"});const r=strip.getBoundingClientRect();
        return {x:r.left,y:r.top,width:r.width,height:r.height,scale:1};})()`);
      const example=await cdp.request("Page.captureScreenshot",{format:"png",clip});
      fs.writeFileSync(path.join(temp,"five-tools.png"),Buffer.from(example.data,"base64"));
    } finally { await ev("wincmuxLaunchProfiles.save("+JSON.stringify(original)+")"); }
    await ev('[...document.querySelectorAll(".launch-tool-strip .account-trigger")].find(el=>el.offsetWidth).click()');
    assert.ok(await ev('!!document.querySelector(".account-menu[open]")'),"attached account button opens profile picker");
    await ev('document.querySelector(".account-menu[open]").close()');
    assert.equal(fs.readFileSync(path.join(dest,"proof.txt"),"utf8"),"workspace clone");
    assert.equal(git("-C",dest,"rev-parse","HEAD"),git("rev-parse","HEAD"));
    assert.equal(git("-C",dest,"remote","get-url","origin"),url);
    await ev("document.querySelector('#toggleWorkspaceCreateBtn').click()");
    await choose();
    await submit(url);
    await until(()=>ev("document.querySelector('#cloneStatus').textContent.includes('이미 존재')"),"destination protected");
    await submit(url.replace("example.git","missing.git"));
    await until(()=>ev("document.querySelector('#cloneStatus').textContent.includes('Git clone 실패')"),"clone failure visible");
    assert.deepEqual(fs.readdirSync(parent),["example"]);
    await ev("renderPaneOverlayRecentSessions([...state.paneViews.values()][0],'idle')");
    const colors=await ev(`(()=>{
      const form=document.querySelector('.pane-terminal-overlay-command'),btn=form.querySelector('button'),input=form.querySelector('input');
      const sample=()=>({disabled:btn.disabled,fg:getComputedStyle(btn).color,bg:getComputedStyle(btn).backgroundColor});
      const empty=sample();input.value="pwsh";input.dispatchEvent(new Event("input",{bubbles:true}));
      return [empty,sample()];
    })()`);
    const luminance=color=>color.match(/\d+/g).slice(0,3).map(x=>Number(x)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
    for(const [i,c] of colors.entries()){
      assert.equal(c.disabled,i===0);
      const [lo,hi]=[luminance(c.fg),luminance(c.bg)].sort((a,b)=>a-b);
      assert.ok((hi+.05)/(lo+.05)>=4.5);
    }
    const clip=await ev(`(()=>{const form=document.querySelector('.pane-terminal-overlay-command');form.scrollIntoView({block:'center'});const r=form.getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height,scale:1};})()`);
    assert.ok(clip.width>0 && clip.height>0);
    fs.writeFileSync(path.join(temp,"run-button.png"),Buffer.from((await cdp.request("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
    console.log("Real HTTP clone, commit and origin, workspace activation, existing destination and failure cleanup verified. Both Run states pass 4.5:1 contrast.",temp);
  } finally {server.kill();}
};
