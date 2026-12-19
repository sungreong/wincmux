"use strict";

// Locate a saved input inside the retained normal buffer and reveal it without
// sending keys. Matches whole prompt bodies after Claude/Codex/Cursor markers
// only — never an arbitrary mid-line substring.

(function () {
  const MARKERS = "❯›→>";
  const MARKER_RE = new RegExp(`^([\\s│┃║]*)([${MARKERS}])(?:\\u00a0| )?(.*)$`, "u");
  const SHELL_PROMPT = /^(?:PS [^>]+>|[A-Za-z]:[\\/][^>]*>|[\w.-]+@[^ \t]+[: ][^$#]*[$#]|\[[^\]]+\][#$]|(?:\/|~)[^\r\n]{0,260}?[ \t]+[#$%]|[$#]) ?(.*)$/u;
  const ANCHOR_WINDOW = 12;
  const HIGHLIGHT_MS = 2500;
  const REFIT_WINDOW_MS = 750;
  const highlights = new WeakMap();
  const topAlignments = new WeakMap();
  const terminalGestures = ["wheel", "pointerdown", "touchstart", "keydown", "paste"];

  function promptLines(prompt) {
    if (typeof prompt !== "string") return null;
    const text = prompt.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!text.trim()) return null;
    return text.split("\n").map(line => line.trimEnd());
  }

  function lineText(line) {
    return line?.translateToString(true) ?? "";
  }

  function unwrapEdgeSpace(buffer, y, text) {
    const line = buffer.getLine(y);
    if (!line || !text || text.endsWith(" ") || !buffer.getLine(y + 1)?.isWrapped) return text;
    let column = line.length - 1;
    while (column >= 0 && !line.getCell(column)?.getChars()) column -= 1;
    if (column >= 0 && line.getCell(column).getChars() === " ") return text + " ";
    return text;
  }

  function cellIndexForChar(line, charOffset) {
    if (!line || charOffset < 0) return -1;
    let seen = 0;
    for (let column = 0; column < line.length; column += 1) {
      const cell = line.getCell(column);
      const width = cell?.getWidth?.() ?? 0;
      if (!width) continue;
      if (seen === charOffset) return column;
      const chars = cell.getChars?.() || "";
      seen += chars.length || 1;
      if (seen > charOffset) return column;
    }
    return seen === charOffset ? Math.max(0, line.length - 1) : -1;
  }

  function cellWidthForChars(buffer, startLine, startColumn, charCount, { followHardBreaks = false } = {}) {
    let remaining = charCount;
    let width = 0;
    let y = startLine;
    let column = startColumn;
    while (remaining > 0 && y < buffer.length) {
      const line = buffer.getLine(y);
      if (!line) break;
      while (remaining > 0 && column < line.length) {
        const cell = line.getCell(column);
        const cellWidth = cell?.getWidth?.() ?? 0;
        if (!cellWidth) {
          column += 1;
          continue;
        }
        const chars = cell.getChars?.() || "";
        remaining -= chars.length || 1;
        width += cellWidth;
        column += 1;
      }
      if (remaining <= 0) break;
      const next = buffer.getLine(y + 1);
      if (!next) break;
      if (next.isWrapped) {
        y += 1;
        column = 0;
        continue;
      }
      if (!followHardBreaks) break;
      y += 1;
      column = 0;
    }
    return Math.max(1, width);
  }

  function stripMarker(text) {
    const match = MARKER_RE.exec(text) ?? SHELL_PROMPT.exec(text);
    if (!match) return { content: text, prefixChars: 0, marked: false };
    const content = match.at(-1);
    return {
      content,
      prefixChars: text.length - content.length,
      marked: true
    };
  }

  function stripContinuation(text) {
    const marked = stripMarker(text);
    if (marked.marked) return marked;
    if (text.startsWith("  ")) {
      return { content: text.slice(2), prefixChars: 2, marked: false };
    }
    return { content: text, prefixChars: 0, marked: false };
  }

  function logicalRows(buffer, cols, paintedRows) {
    const rows = [];
    let current = null;
    for (let y = 0; y < buffer.length; y += 1) {
      const line = buffer.getLine(y);
      if (!line) continue;
      // After a split xterm can retain cells to the right of a narrower
      // alternate grid (e.g. Codex startup art). They aren't visible output.
      const text = paintedRows || (buffer.type === "alternate" && line.length > cols)
        ? line.translateToString(true, 0, cols)
        : unwrapEdgeSpace(buffer, y, lineText(line));
      // Codex repaints a full grid with spaces. Even blank rows and the
      // following answer can carry isWrapped after a full-width repaint.
      if (!paintedRows && line.isWrapped && current) {
        current.text += text;
        current.endLine = y;
        continue;
      }
      current = { startLine: y, endLine: y, text };
      rows.push(current);
    }
    return rows;
  }

  function matchesLine(content, prompt, framed) {
    const normalize = text => text.normalize("NFC").replace(/[\u00a0\u202f]/g, " ");
    const text = normalize(content).trimEnd();
    const expected = normalize(prompt);
    return text === expected || (framed && text.startsWith(expected) && /^[\s│┃║─━═╮╯┐┘]+$/u.test(text.slice(expected.length)));
  }

  function matchPrompt(buffer, rows, parts, startIndex, { framedPrompt, markedOnly, adapter }) {
    const first = rows[startIndex];
    if (!first) return null;
    const head = adapter ? adapter.read(buffer, first) : stripMarker(first.text);
    if (!head) return null;
    if (markedOnly && !head.marked) return null;
    const framed = framedPrompt && head.marked;
    // A painted grid can wrap one submitted line into several indented
    // physical rows without a reliable isWrapped flag. Require the full text.
    let consumed = 0;
    let content = head.content.trimEnd();
    if (!matchesLine(content, parts[0], framed) && adapter?.paintedRows?.(buffer)) {
      while (content && parts[0].startsWith(content) && content.length < parts[0].length) {
        const next = rows[startIndex + consumed + 1]?.text;
        if (!next?.startsWith("  ") || !next.trim()) break;
        const rest = next.slice(2).trimEnd();
        const joined = content + rest;
        content = parts[0].startsWith(joined) ? joined : content + " " + rest;
        consumed++;
      }
    }
    if (!matchesLine(content, parts[0], framed)) return null;
    let endLine = rows[startIndex + consumed].endLine;
    let length = 0;
    const startLine = first.startLine;
    const physical = buffer.getLine(startLine);
    const column = cellIndexForChar(physical, head.prefixChars);
    if (column < 0) return null;
    length += cellWidthForChars(buffer, startLine, column, parts[0].length);
    for (let offset = 1; offset < parts.length; offset += 1) {
      const row = rows[startIndex + consumed + offset];
      if (!row) return null;
      const body = stripContinuation(row.text);
      if (!matchesLine(row.text, parts[offset], framed) && !matchesLine(body.content, parts[offset], framed)) return null;
      endLine = row.endLine;
      const partLine = buffer.getLine(row.startLine);
      const partColumn = cellIndexForChar(partLine, matchesLine(row.text, parts[offset], framed) ? 0 : body.prefixChars);
      if (partColumn < 0) return null;
      length += cellWidthForChars(buffer, row.startLine, partColumn, parts[offset].length);
    }
    const caret = buffer.baseY + buffer.cursorY;
    if (adapter && caret >= startLine && caret <= endLine &&
        (caret !== startLine || buffer.cursorX >= column)) return null;
    return { line: startLine, column, length, endLine };
  }

  window.wincmuxFindInputLine = function (term, prompt, options = {}) {
    const parts = promptLines(prompt);
    const buffer = term?.buffer?.active;
    if (!parts || !buffer || (buffer.type !== "normal" && !(buffer.type === "alternate" && options.visibleScreen))) return null;
    const { anchorLine, previousAnchorLine, nextAnchorLine, markedOnly } = options;
    const anchored = Number.isInteger(anchorLine) && anchorLine >= 0 && anchorLine < buffer.length;
    if (anchorLine != null && !anchored) return null;
    const rows = logicalRows(buffer, term.cols, options.adapter?.paintedRows?.(buffer));
    let best = null;
    let nearest = Infinity;
    let tied = false;
    let occurrences = 0;
    for (let index = 0; index < rows.length; index += 1) {
      const match = matchPrompt(buffer, rows, parts, index, { framedPrompt: anchored || markedOnly, markedOnly, adapter: options.adapter });
      if (!match) continue;
      occurrences += 1;
      if (options.occurrence != null && occurrences !== options.occurrence) continue;
      if (options.exactAnchor && (anchorLine < match.line || anchorLine > match.endLine)) continue;
      if (options.anchorAfterInput && (anchorLine <= match.endLine || anchorLine > match.endLine + 2)) continue;
      if (anchored && (match.line <= previousAnchorLine || match.endLine >= nextAnchorLine)) continue;
      if (options.firstMatch) return match;
      const distance = anchored ? Math.max(match.line - anchorLine, anchorLine - match.endLine, 0) : 0;
      if (distance > ANCHOR_WINDOW || distance > nearest) continue;
      if (distance === nearest) {
        tied = true;
        continue;
      }
      nearest = distance;
      best = match;
      tied = false;
    }
    return tied || (options.occurrenceCount != null && occurrences !== options.occurrenceCount) ? null : best;
  };

  function readMarked(buffer, row, marker) {
    const match = MARKER_RE.exec(row.text);
    if (!match || !marker.includes(match[2])) return null;
    return stripMarker(row.text);
  }

  function readCursor(buffer, row) {
    if (!row.text.startsWith("  ") || !row.text.trim() || row.text.trimStart().startsWith("→")) return null;
    // Submitted Cursor messages lose the arrow. Only accept the padded
    // message band, never plain indented assistant output or quoted text.
    const line = buffer.getLine(row.startLine);
    const first = line?.getCell(2);
    if (!first?.getBgColorMode?.()) return null;
    let edge = line.length - 1;
    while (edge > 2 && !line.getCell(edge)?.getChars()?.trim()) edge--;
    const last = line.getCell(edge);
    if (first.getBgColorMode() !== last?.getBgColorMode?.()
      || first.getBgColor() !== last.getBgColor()) return null;
    // Reject continuation rows of the live editor and colored code blocks.
    if (row.startLine > 0 && lineText(buffer.getLine(row.startLine - 1)).trim()) return null;
    return { content: row.text.slice(2), prefixChars: 2, marked: true };
  }

  const cursor = { read: readCursor, paintedRows: () => true, pinned: false, wheelSteps: () => 1 };
  const adapters = new Map([
    ["claude", { read: (buffer, row) => readMarked(buffer, row, "❯›"), pinned: true,
      wheelSteps: rows => Math.min(4, Math.max(1, Math.floor((rows - 9) / 7))) }],
    ["codex", { read: (buffer, row) => readMarked(buffer, row, "›❯"), pinned: true,
      paintedRows: buffer => buffer.type === "alternate",
      wheelSteps: rows => Math.min(12, Math.max(1, Math.floor((rows - 7) / 2))) }],
    ["cursor-agent", cursor], ["cursor", cursor]
  ]);

  window.wincmuxInputNavigator = (term, provider, prompt) => {
    const adapter = adapters.get(provider);
    const find = options => window.wincmuxFindInputLine(term, prompt, { ...options, adapter });
    const needsSeek = match => Boolean(adapter && term.buffer.active.type === "alternate"
      && (!match || (adapter.pinned && match.line === 0))
      && ["any", "drag", "vt200"].includes(term.modes?.mouseTrackingMode));
    return {
      find, needsSeek,
      seek: (resolve, current, newer) => seekByWheel(term, resolve, current, newer, adapter)
    };
  };

  // Let xterm encode wheel actions for the current protocol. Never type keys.
  async function seekByWheel(term, find, current, newer, adapter) {
    if (!adapter) return;
    const element = term.element;
    const screen = element?.querySelector(".xterm-screen");
    const available = () => current() && screen?.isConnected &&
      term.buffer.active.type === "alternate" &&
      ["any", "drag", "vt200"].includes(term.modes?.mouseTrackingMode);
    if (!available()) return;
    topAlignments.get(term)?.();
    let cancelled = false;
    let ownWheel;
    const interrupt = event => { if (event !== ownWheel) cancelled = true; };
    const frame = () => Array.from({ length: term.rows }, (_, i) =>
      lineText(term.buffer.active.getLine(i))).join("\n");
    const deadline = Date.now() + 4600;
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    for (const gesture of terminalGestures) element.addEventListener(gesture, interrupt, true);
    const resized = term.onResize?.(() => { cancelled = true; });
    const switched = term.buffer.onBufferChange?.(() => { cancelled = true; });
    try {
      const directions = newer ? [1, -1] : [-1, 1];
      for (let direction of directions) {
        let unchanged = 0;
        while (available() && !cancelled && Date.now() < deadline) {
          const match = find();
          const confirmed = candidate => candidate && (!adapter.pinned || candidate.line > 0);
          if (confirmed(match)) {
            // Multiple wheel reports can produce separate asynchronous paints.
            await pause(155);
            if (cancelled || !current()) return "superseded";
            if (confirmed(find())) return;
            continue;
          }
          if (match && direction > 0) {
            direction = -1;
            unchanged = 0;
          }
          if (unchanged >= 2) break;
          const before = frame();
          const rect = screen.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const steps = match ? 1 : adapter.wheelSteps(term.rows);
          for (let i = 0; i < steps && available() && !cancelled; i++) {
            ownWheel = new WheelEvent("wheel", {
              bubbles: true, cancelable: true, deltaY: direction * 100,
              clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
            });
            screen.dispatchEvent(ownWheel);
          }
          await pause(65);
          if (before === frame()) await pause(115);
          unchanged = before === frame() ? unchanged + 1 : 0;
        }
      }
    } finally {
      resized?.dispose();
      switched?.dispose();
      for (const gesture of terminalGestures) element.removeEventListener(gesture, interrupt, true);
    }
    return cancelled || !current() ? "superseded" : "position_unavailable";
  }

  function alignInputAtTop(term, line, resolveMatch) {
    topAlignments.get(term)?.();
    const active = term.buffer.active;
    const alternate = active.type === "alternate";
    if (!alternate) term.scrollToLine(line);
    if (!alternate && line <= active.viewportY) return;
    const element = term.element;
    const screen = element?.querySelector(".xterm-screen");
    if (!screen) return;
    const marker = alternate ? null : term.registerMarker(line - active.baseY - active.cursorY);
    if (!alternate && !marker) return;

    // At the live end, xterm cannot scroll past the last full screen of rows.
    let updating = false;
    let refit;
    let currentLine = line;
    const update = () => {
      if (updating || marker?.isDisposed) return;
      updating = true;
      const row = marker?.line ?? currentLine;
      if (!alternate && term.buffer.active.viewportY > row) term.scrollToLine(row);
      const offset = (term.buffer.active.viewportY - row) * screen.getBoundingClientRect().height / term.rows;
      element.style.setProperty("--input-history-shift", `${Math.min(0, offset)}px`);
      element.classList.add("input-history-top-aligned");
      updating = false;
    };
    const clear = () => {
      topAlignments.delete(term);
      clearTimeout(refit);
      element.classList.remove("input-history-top-aligned");
      element.style.removeProperty("--input-history-shift");
      for (const gesture of terminalGestures) element.removeEventListener(gesture, clear, true);
      scroll?.dispose();
      buffer?.dispose();
      resize?.dispose();
      removed?.dispose();
      output?.dispose();
      marker?.dispose();
    };
    const scroll = term.onScroll?.(update);
    const buffer = term.buffer.onBufferChange?.(clear);
    const repaint = () => {
      const match = resolveMatch?.();
      if (!match) return clear();
      currentLine = match.line;
      update();
    };
    const resize = term.onResize?.(() => {
      clearTimeout(refit);
      refit = setTimeout(alternate ? repaint : update, 0);
    });
    const removed = marker?.onDispose?.(clear);
    const output = alternate ? term.onWriteParsed?.(() => {
      // A full redraw can blank the grid between two writes.
      clearTimeout(refit);
      refit = setTimeout(repaint, 80);
    }) : null;
    topAlignments.set(term, clear);
    for (const gesture of terminalGestures) element.addEventListener(gesture, clear, { capture: true, passive: true });
    update();
  }

  function clearHighlight(term) {
    const previous = highlights.get(term);
    if (!previous) return;
    highlights.delete(term);
    clearTimeout(previous.timer);
    clearTimeout(previous.refitTimer);
    previous.resize?.dispose();
    previous.output?.dispose();
    previous.gestures?.abort();
    previous.decoration?.dispose();
    previous.marker?.dispose();
  }

  window.wincmuxRevealInput = function (term, match, isCurrent = () => true, resolveMatch, deadline = Date.now() + REFIT_WINDOW_MS) {
    const buffer = term?.buffer?.active;
    if (!buffer || !match || !Number.isInteger(match.line)) return;
    clearHighlight(term);
    alignInputAtTop(term, match.line, resolveMatch);
    if (buffer.type !== "normal") return;
    const marker = term.registerMarker(match.line - buffer.baseY - buffer.cursorY);
    const decoration = marker && term.registerDecoration({
      marker, x: 0, width: term.cols, height: match.endLine - match.line + 1,
      backgroundColor: "#765a22", foregroundColor: "#ffe29a", layer: "top",
      overviewRulerOptions: { color: "#c79537", position: "center" }
    });
    decoration?.onRender(element => { element.style.pointerEvents = "none"; });
    const mark = { marker, decoration, timer: setTimeout(() => clearHighlight(term), HIGHLIGHT_MS) };
    if (resolveMatch && term.onWriteParsed && term.element) {
      mark.output = term.onWriteParsed(() => {
        if (Date.now() > deadline || !isCurrent()) {
          mark.output.dispose();
          return;
        }
        const updated = resolveMatch();
        if (updated && marker && updated.line !== marker.line) {
          window.wincmuxRevealInput(term, updated, isCurrent, resolveMatch, deadline);
        }
      });
      mark.gestures = new AbortController();
      for (const gesture of terminalGestures) {
        term.element.addEventListener(gesture, () => mark.output.dispose(), {
          capture: true, passive: true, signal: mark.gestures.signal
        });
      }
    }
    mark.resize = term.onResize?.(() => {
      if (Date.now() > deadline) return;
      clearTimeout(mark.refitTimer);
      mark.refitTimer = setTimeout(() => {
        if (isCurrent() && marker && !marker.isDisposed && term.buffer.active.type === "normal") alignInputAtTop(term, marker.line);
      }, 0);
    });
    highlights.set(term, mark);
  };
})();
