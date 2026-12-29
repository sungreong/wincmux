const {execFileSync}=require("node:child_process");
const path=require("node:path");
const assert=require("node:assert/strict");
const {until}=require("./benchmark.cjs");

exports.create=folder=>execFileSync("python",[path.join(__dirname,"data-viewer-fixture.py"),folder],{windowsHide:true});
exports.verify=async(page,mode,open)=>{
  const ev=s=>page.eval(s);
  const dv='document.querySelector(".dv")';
  async function check(expression,title){
    await until(()=>ev(dv+' && ('+expression+')'),mode+' '+title,30000).catch(async err=>{
      throw new Error(err.message+' '+await ev('document.querySelector("#preview,#viewerPreview").textContent.slice(0,250)'));
    });
  }
  async function view(ext,needle){
    await open("grid."+ext);
    await check(dv+'.textContent.includes('+JSON.stringify(needle)+')',ext);
    assert.equal(await ev(`(()=>{
      const box=document.querySelector(".dv");
      const bar=box.querySelector(".dv-header");
      box.style.width="240px";
      try {
        const ok= bar.offsetHeight<=32 && bar.scrollWidth<=bar.clientWidth+1 &&
          [...box.querySelectorAll(".dv-tools button")].every(b=>
            b.title && b.title===b.getAttribute("aria-label") && !b.textContent.trim() &&
            b.querySelector("svg[aria-hidden=true]")) &&
          bar.querySelectorAll('[aria-pressed="true"]').length===1;
        return ok || JSON.stringify([bar.offsetHeight,bar.scrollWidth,bar.clientWidth,...[...box.querySelectorAll(".dv-tools button")].map(b=>[b.title,b.getAttribute("aria-label"),b.textContent,b.offsetWidth])]);
      } finally {box.style.width="";}
    })()`),true,mode+" icon toolbar "+ext);
  }
  await view("csv","한글,샘플");
  const height=await ev('document.querySelector(".dv-scroll").clientHeight');
  assert.equal(await ev('document.querySelector(".dv-search").hidden'),true);
  await ev('document.querySelectorAll(".dv thead button")[1].click();document.querySelectorAll(".dv thead button")[1].click()');
  assert.equal(await ev('document.querySelector(".dv tbody td").textContent'),"Beta");
  await ev('document.querySelector(".dv tbody td").dispatchEvent(new MouseEvent("mousedown",{bubbles:true}))');
  assert.equal(await ev('document.querySelectorAll(".dv-selected").length'),1);
  assert.equal(await ev('document.querySelectorAll(".dv-foot button:not([hidden])").length'),4);
  assert.equal(await ev('document.querySelector(".dv-scroll").clientHeight'),height);
  await ev('document.querySelector(".dv-search-toggle").click()');
  assert.equal(await ev('document.activeElement===document.querySelector(".dv input")'),true);
  assert.ok(await ev('document.querySelector(".dv-scroll").clientHeight')>=height);
  await ev('document.querySelector(".dv input").value="한글";document.querySelector(".dv input").dispatchEvent(new Event("input"))');
  assert.equal(await ev('document.querySelectorAll(".dv tbody tr").length'),1);
  await ev('document.querySelector(".dv input").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  assert.equal(await ev('document.querySelectorAll(".dv tbody tr").length'),2);
  assert.equal(await ev('document.activeElement===document.querySelector(".dv-search-toggle")'),true);
  await view("tsv","row49");
  const dir=process.env.WINCMUX_VIEWER_SCREENSHOT_DIR;
  if(dir){
    const fs=require("node:fs");
    fs.mkdirSync(dir,{recursive:true});
    const clip=await ev('(()=>{const {x,y,width,height}=document.querySelector(".dv").getBoundingClientRect();return {x,y,width,height,scale:1}})()');
    const shot=await page.request("Page.captureScreenshot",{format:"png",clip});
    fs.writeFileSync(path.join(dir,mode+"-table.png"),Buffer.from(shot.data,"base64"));
  }
  await ev('for(let i=0;i<10;i++)document.querySelectorAll(".dv-foot button")[1].click()');
  await check(dv+'.textContent.includes("row501")',"next block");
  await ev('document.querySelector(".dv-foot button").click()');
  await check(dv+'.textContent.includes("row499")',"previous block");
  await view("xlsx","First");
  await ev('document.querySelector(".dv select").selectedIndex=1;document.querySelector(".dv select").dispatchEvent(new Event("change"))');
  await check(dv+'.textContent.includes("Second")',"sheet selection");
  await view("xlsm","First");
  await view("xls","Legacy Excel");
  await view("json","[1]");
  await ev('document.querySelectorAll(".dv button[aria-pressed]")[2].click()');
  await check('!!document.querySelector(".dv-raw")',"raw mode");
  await ev('document.querySelectorAll(".dv button[aria-pressed]")[1].click()');
  await check(dv+'.textContent.includes("9007199254740993")',"large integer");
  assert.equal(await ev('document.querySelector(".dv tbody td:last-child").textContent'),"<b>text</b>");
  await view("jsonl","456");
  await view("ndjson","789");
  await view("parquet","Columnar");
  await view("db","SQLite sample");
  for(const ext of ["sqlite","sqlite3"]){
    await open("grid."+ext);
    await check(dv+'.querySelector("strong").textContent==='+JSON.stringify(ext.toUpperCase())+' && '+dv+'.textContent.includes("SQLite sample")',ext);
  }
  assert.equal(await ev('(()=>{const el=document.querySelector(".dv");el.style.width="240px";try{return el.scrollWidth<=242}finally{el.style.width=""}})()'),true);
  console.log(mode+" data viewer passed");
};
