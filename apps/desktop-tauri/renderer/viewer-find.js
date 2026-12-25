"use strict";
window.wincmuxViewerFind = (viewer, revealSource) => {
  const $v = id => document.getElementById(id);
  $v("viewerFindBar").innerHTML = `<input id="viewerFindInput" aria-label="현재 파일에서 찾기" placeholder="현재 파일에서 찾기" spellcheck="false" /><span id="viewerFindCount">0/0</span><button id="viewerFindPrevious" type="button" title="이전 일치" aria-label="이전 일치">↑</button><button id="viewerFindNext" type="button" title="다음 일치" aria-label="다음 일치">↓</button>`;
  const paintCode = (code, text, tokens, active) => window.wincmuxViewerHighlighter.paint(code, text, tokens, active);

  // A match keeps its line entry, so tokens that arrive later are used without remapping every match.
  // Painting the next match rewrites its whole line, so the old mark only needs clearing on another line.
  const clearFindMark = (match, next) => {
    if (match && match.entry !== next?.entry) paintCode(match.entry.code, match.entry.text, match.entry.tokens);
  };

  function showFindMatch(scroll = true) {
    const { findMatches, findIndex } = viewer;
    $v("viewerFindCount").textContent = findMatches.length ? `${findIndex + 1}/${findMatches.length}` : "0/0";
    const match = findMatches[findIndex];
    if (!match) return;
    const { entry, start, length } = match;
    paintCode(entry.code, entry.text, entry.tokens, { start, length });
    if (scroll) (entry.code.querySelector("mark") || entry.row).scrollIntoView({ block: "center", inline: "nearest" });
  }

  // options.start keeps the same match on a live refresh; options.scroll=false leaves the view where it is.
  function findInPreview(preferredLine, options = {}) {
    const previous = viewer.findMatches[viewer.findIndex];
    viewer.findMatches = [];
    viewer.findIndex = -1;
    const needle = $v("viewerFindInput").value.toLocaleLowerCase();
    if (!needle) {
      clearFindMark(previous);
      $v("viewerFindCount").textContent = "0/0";
      return;
    }
    const matches = viewer.findMatches;
    for (const entry of viewer.codeLines) {
      const lower = entry.lower ??= entry.text.toLocaleLowerCase();
      let from = 0;
      while (from < lower.length) {
        const start = lower.indexOf(needle, from);
        if (start < 0) break;
        matches.push({ entry, line: entry.line, start, length: needle.length });
        from = start + Math.max(needle.length, 1);
        if (matches.length >= 10000) break;
      }
      if (matches.length >= 10000) break;
    }
    if (matches.length) {
      const same = options.start == null ? -1 : matches.findIndex((match) => match.line === preferredLine && match.start === options.start);
      viewer.findIndex = same >= 0 ? same : Math.max(0, matches.findIndex((match) => match.line >= (preferredLine || 1)));
    }
    clearFindMark(previous, matches[viewer.findIndex]);
    showFindMatch(options.scroll !== false);
  }

  function moveFind(delta) {
    // A long file may still be waiting for the typing pause; moving through the old results would jump
    // to a match of the previous text, so finish the pending search and show its first match instead.
    if (findTimer) {
      cancelPending();
      findInPreview();
      return;
    }
    const { findMatches } = viewer;
    if (!findMatches.length) return;
    const previous = findMatches[viewer.findIndex];
    viewer.findIndex = (viewer.findIndex + delta + findMatches.length) % findMatches.length;
    clearFindMark(previous, findMatches[viewer.findIndex]);
    showFindMatch();
  }

  let findTimer = null;
  function cancelPending() {
    clearTimeout(findTimer);
    findTimer = null;
  }
  $v("viewerFindInput").addEventListener("input", () => {
    cancelPending();
    if (revealSource?.()) return;
    // Long files wait for a short typing pause instead of rescanning on every key.
    if (viewer.codeLines.length > 1500) findTimer = setTimeout(() => { findTimer = null; findInPreview(); }, 90);
    else findInPreview();
  });
  $v("viewerFindInput").addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      moveFind(event.shiftKey ? -1 : 1);
    }
  });
  $v("viewerFindPrevious").addEventListener("click", () => moveFind(-1));
  $v("viewerFindNext").addEventListener("click", () => moveFind(1));
  return { paintCode, findInPreview };
};
