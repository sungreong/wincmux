"use strict";
(function () {
  const KINDS = ['assistant_prompt', 'agent_error', 'task_done'];
  const isUnread = (row) => !row.read && !row.readAt && !row.read_at;

  function groupNotices(rows, resolve = (r) => r, isLive = () => true) {
    const out = { all: [], waiting: [], error: [], done: [], other: [] };
    const seen = new Set();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row) continue;
      const unread = isUnread(row);
      if (unread) {
        out.all.push(row);
        if (row.kind === 'agent_error') out.error.push(row);
        else if (row.kind === 'task_done') out.done.push(row);
        else if (row.kind !== 'assistant_prompt') out.other.push(row);
      }
      if (!KINDS.includes(row.kind)) continue;
      // rows는 최신순이므로 세션별 첫 관련 행이 최신 상태이다.
      const target = resolve(row) || {};
      const id = target.sessionId ? 's:' + target.sessionId : target.paneId ? 'p:' + target.paneId : null;
      if (!id) continue;
      const key = String(row.workspace_id ?? row.workspaceId ?? '') + '\u0000' + id;
      if (seen.has(key)) continue;
      seen.add(key);
      if (row.kind === 'assistant_prompt' && unread && !row.superseded && isLive(row)) out.waiting.push(row);
    }
    return out;
  }

  if (typeof window !== 'undefined') window.wincmuxNoticeModel = groupNotices;
  if (typeof module !== 'undefined' && module.exports) module.exports = groupNotices;
})();
