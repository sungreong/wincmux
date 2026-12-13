// Summarize only statements present in the agent's reply. Keep the unabridged reply for expansion.
function agentReport(text) {
  const source = String(text || "").replace(/\r/g,"").trim();
  if (!source) return "";
  const lines = source.replace(/```[\s\S]*?(?:```|$)/g," ").split(/\n+/);
  const facts = [];
  for (const line of lines) {
    const clean = line.replace(/^\s*(?:#+\s*|[-*•]\s+|\d+[.)]\s+)/,"")
      .replace(/\[([^\]]+)\]\([^)]+\)/g,"$1").replace(/\*\*|`/g,"").trim();
    if (!clean || /[:：]$/.test(clean)) continue;
    for (const part of clean.split(/(?<=[.!?。])\s+/)) {
      const result = /수정|구현|해결|추가|완료|변경|배포|고쳤|fixed|implemented|added|updated|deployed/i.test(part);
      const check = /통과|실패|차단|미해결|검증|오류|passed|failed|blocked|unresolved|tests? pass/i.test(part);
      facts.push({part, score:Number(result)*2 + Number(check)*3, check});
    }
  }
  const ranked = [...facts].sort((a,b)=>b.score-a.score);
  const chosen = ranked.slice(0,1);
  const second = ranked.find(item=>item.score && chosen.length && item.check!==chosen[0].check && item.part!==chosen[0].part);
  if (second) chosen.push(second);
  const summary = facts.filter(item=>chosen.includes(item)).map(item=>item.part).join(" ").replace(/\s+/g," ") || source.replace(/\s+/g," ");
  const chars = Array.from(summary);
  return chars.length<=150 ? summary : chars.slice(0,149).join("").trimEnd()+"…";
}
if (typeof module !== "undefined") module.exports = agentReport;
