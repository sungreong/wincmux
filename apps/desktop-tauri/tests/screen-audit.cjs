"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const {createHash} = require("node:crypto");
const root = path.resolve(__dirname,"../../..");
const exe = path.join(__dirname,"../src-tauri/target/release/wincmux-tauri.exe");
const version = require("../../../package.json").version;
const suites = [
  ["screen-flows","버튼 클릭·복귀·겹침·접근성 이름"],
  ["i18n-ui","언어 전환·툴바·명령 및 스킬 관리"],
  ["team-view-ui","종료 세션 복귀","--empty-return","--dormant"],
  ["team-view-ui","빈 목록 복귀","--empty-return"],
  ["team-view-ui","실시간 팀 보기·지시·기록·이동","--live-scope"],
  ["team-view-ui","분할·확대·필터·카드·표","--pane-overview"],
  ["workspace-skill-import-ui","그룹 출처와 공용 보관함","--group-source-filter"],
  ["workspace-sidebar","워크스페이스 사이드바"],
  ["local-shell-composer-ui","워크스페이스 전환 중 목록 갱신·한글 셸 입력"],
  ["composer-width-ui","입력창 폭"],
  ["terminal-renderer-ui","터미널 렌더러"],
  ["launchers","실행 도구"],
  ["terminal-links-ui","터미널 링크"],
  ["conversations","테스트 계정의 대화 이력"],
  ["remote-pane-layout-ui","원격 pane 이동·분할 배치"],
  ["viewer-live-ui","파일 변경 감지"],
  ["viewer-popovers-ui","파일 뷰어 팝오버"],
  ["remote-directory-ui","원격 폴더 UI 모의 데이터"],
  ["error-notifications-ui","오류 알림"],
  ["notification-restore-ui","알림 복원과 재시작"],
  ["reminders","예약 알림"],
  ["layout-audit-ui","로컬·SSH·Docker 대화상자 배치"],
  ["screen-remote","격리된 Docker와 SSH 연결·팀 보기·대기열"]
].map(([script,title,...args])=>({id:[script,...args.map(v=>v.slice(2))].join("-"),script,title,args}));
const argv = process.argv.slice(2);
if(argv.includes("--list")){console.table(suites.map(({id,title})=>({id,title})));process.exit(0);}
const selection = argv.filter(arg=>arg!=="--remote");
if(selection.some(id=>!suites.some(item=>item.id===id)))throw Error("Unknown case. Use --list.");
if(!fs.existsSync(exe))throw Error("Release EXE required. Run npm run build first.");
const sha = createHash("sha256").update(fs.readFileSync(exe)).digest("hex");
const out = path.join(root,"artifacts","screen-audit",new Date().toISOString().replace(/[:.]/g,"-"));
fs.mkdirSync(out,{recursive:true});
console.log(out);
const records = [];
function save(){
  const counts=["PASS","FAIL","SKIP","PENDING"].map(status=>status+" "+records.filter(row=>row.status===status).length).join(" · ");
  const lines=["# WinCMux 화면 검사","","패키지 "+version+" · "+counts,"","검사 실행 파일 SHA-256 `"+sha+"`","",
    "각 항목은 별도 앱 데이터로 실행한다. 레이아웃 검사에는 모의 데이터가 포함된다. 실제 계정의 모델 응답, OS 권한 창, 설치 마법사는 범위 밖이다.","",
    "| 검사 | 결과 | 초 | 로그 및 캡처 |","|---|---|---:|---|"];
  for(const row of records){
    const links=row.files.map(f=>"["+f+"]("+row.id+"/"+encodeURIComponent(f)+")").join(" ");
    lines.push("| "+row.title+" | "+row.status+" | "+row.seconds+" | "+(links||row.reason||"")+" |");
  }
  fs.writeFileSync(path.join(out,"report.md"),lines.join("\n")+"\n");
  fs.writeFileSync(path.join(out,"results.json"),JSON.stringify({version,sha,records},null,2));
}
for(const s of suites){
  if(selection.length&&!selection.includes(s.id))continue;
  records.push({...s,status:"PENDING",seconds:0,files:[]});
}
save();
for(const row of records) {
  const remote=row.script==="screen-remote";
  if(remote&&!argv.includes("--remote")) {
    row.status="SKIP";row.reason="--remote 옵션 필요";save();continue;
  }
  const folder=path.join(out,row.id);
  fs.mkdirSync(folder);
  const env={...process.env,WINCMUX_VIEWER_SCREENSHOT_DIR:folder};
  for(const key of Object.keys(env)){
    if(/^WINCMUX_.*(_TEST_EXE|_SCREENSHOT)$|^WINCMUX_(CAPTURE_|TEAM_|ACTIVITY_)/.test(key))delete env[key];
  }
  const command=remote?"pwsh":process.execPath;
  const args=remote?["-NoProfile","-File",path.join(__dirname,"screen-remote.ps1")]:
    ["--experimental-websocket",path.join(__dirname,row.script+".cjs"),...row.args];
  const start=Date.now();
  const result=spawnSync(command,args,{cwd:root,windowsHide:true,env,encoding:"utf8",timeout:240000,maxBuffer:8*1024*1024});
  row.seconds=Math.round((Date.now()-start)/100)/10;
  row.status=result.status===0&&!result.error?"PASS":"FAIL";
  const output=[result.stdout,result.stderr,result.error?.message].filter(Boolean).join("\n");
  fs.writeFileSync(path.join(folder,"run.log"),output);
  if(row.script==="screen-flows") {
    const checks=output.split(/\r?\n/).filter(s=>s.startsWith('{"name":')).map(s=>JSON.parse(s));
    const summary=["# 화면별 열기와 복귀","","| 창 너비 · 언어 · 버튼 | 결과 | 오류 |","|---|---|---|",
      ...checks.map(c=>"| "+c.name+" | "+(c.ok?"PASS":"FAIL")+" | "+(c.error||"").replace(/\s+/g," ").replaceAll("|","/")+" |")];
    fs.writeFileSync(path.join(folder,"checks.md"),summary.join("\n")+"\n");
    if(!checks.length || checks.some(c=>!c.ok)) row.status="FAIL";
  }
  row.files=fs.readdirSync(folder).filter(file=>/\.(png|log|md)$/i.test(file));
  console.log(row.status,row.id,row.seconds+"s");
  save();
}
if(records.some(r=>r.status==="FAIL"))process.exitCode=1;
