"use strict";
// Deterministic terminal rendering only. The WinCMux composer, queue and PTY are real.
const fs = require("node:fs");
const [, , provider, file] = process.argv;
function render(draft) {
  const clear = "\x1b[?2004h\x1b[2J\x1b[1;1H";
  const views = {
    "cursor-agent":"Cursor Agent\x1b[6;1H  → "+(draft?"첫 문단\x1b[8;1H  다음 문단":"Add a follow-up")+"\x1b[11;1H  Ask (shift+tab to cycle)\x1b[12;1H  Auto · 9.1%\x1b[13;1H  C:\\app\\WinCmux · main",
    codex:"OpenAI Codex\x1b[6;1H› "+(draft?"첫 문단\x1b[8;1H  다음 문단":"Ask Codex to do anything")+"\x1b[10;1H  GPT-6.3-Astra medium · project\x1b[11;20H⚠ weekly limit: 5% left"+(draft?"\x1b[8;12H":"\x1b[6;3H"),
    claude:"Claude Code\x1b[5;1H───────────────────\x1b[6;1H❯ "+(draft?"첫 문단\x1b[8;1H  다음 문단":"")+"\x1b[9;1H───────────────────"+(draft?"\x1b[8;12H":"\x1b[6;3H")
  };
  process.stdout.write(clear+views[provider]);
}
process.stdin.setRawMode(true);
let timer;
process.stdin.on("data", data=>{
  fs.appendFileSync(file,data);
  clearTimeout(timer);
  if (process.argv[4] === "blocked") {
    process.stdout.write("\x1b[2J\x1b[1;1HWaiting for approval");
  } else {
    timer = setTimeout(()=>render(true),40);
  }
});
render(false);
