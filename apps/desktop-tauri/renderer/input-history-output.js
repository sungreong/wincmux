"use strict";

// PTY byte offsets stay stable while xterm markers track buffer reflow.
window.wincmuxHistoryOutput = (() => {
  const terminals = new WeakMap();
  const encoder = new TextEncoder();
  const limit = 1024;
  const stateFor = term => {
    let state = terminals.get(term);
    if (!state) {
      state = { markers: new Map(), pending: new Set(), restored: new Set() };
      terminals.set(term, state);
    }
    return state;
  };

  function remember(term, state, offset, row, restored = false) {
    if (terminals.get(term) !== state || state.markers.has(offset)) return;
    const buffer = term.buffer.active;
    const line = row ?? buffer.baseY + buffer.cursorY;
    const marker = buffer.type === "normal" ? term.registerMarker(line - buffer.baseY - buffer.cursorY) : undefined;
    state.markers.set(offset, marker);
    if (restored && marker) state.restored.add(offset);
    if (state.markers.size > limit) {
      const [oldest, expired] = state.markers.entries().next().value;
      expired?.dispose();
      state.markers.delete(oldest);
      state.restored.delete(oldest);
      state.prunedThrough = oldest;
    }
  }

  function write(term, data, start, anchors = [], done) {
    if (!Number.isSafeInteger(start)) {
      term.write(data, done);
      return;
    }
    const state = stateFor(term);
    if (!anchors.length && !state.pending.size) {
      term.write(data, done);
      return;
    }
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    const end = start + bytes.length;
    const boundaries = new Set(anchors);
    for (const offset of state.pending) {
      if (offset <= end) {
        state.pending.delete(offset);
        if (offset >= start) boundaries.add(offset);
      }
    }
    let cursor = 0;
    for (const offset of [...boundaries].sort((a, b) => a - b)) {
      if (!Number.isSafeInteger(offset) || offset < start || offset > end || state.markers.has(offset)) continue;
      const boundary = offset - start;
      if (boundary > cursor) term.write(bytes.subarray(cursor, boundary));
      term.write("", () => remember(term, state, offset));
      cursor = boundary;
    }
    term.write(bytes.subarray(cursor), done);
  }

  return {
    write,
    restore(term, snapshot, done) {
      const state = stateFor(term);
      const history = encoder.encode(snapshot.history ?? "");
      let start = 0;
      for (const [offset, boundary] of snapshot.history_anchors ?? []) {
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(boundary)
          || boundary < start || boundary >= history.length) continue;
        if (boundary > start) term.write(history.subarray(start, boundary));
        term.write("", () => remember(term, state, offset, undefined, true));
        start = boundary;
      }
      if (start < history.length) term.write(history.subarray(start));
      term.write(snapshot.screen, () => {
        const buffer = term.buffer.active;
        if (buffer.type === "normal" && term.rows === snapshot.rows && term.cols === snapshot.cols) {
          for (const [offset, row] of snapshot.screen_anchors ?? []) {
            if (Number.isSafeInteger(offset) && Number.isInteger(row) && row >= 0 && row < term.rows) {
              remember(term, state, offset, buffer.baseY + row, true);
            }
          }
        }
        done();
      });
    },
    clear(term) {
      const state = terminals.get(term);
      terminals.delete(term);
      for (const marker of state?.markers.values() ?? []) marker?.dispose();
    },
    note(term, offset, received) {
      if (!Number.isSafeInteger(offset) || offset < received) return;
      const state = stateFor(term);
      if (offset === received) {
        term.write("", () => remember(term, state, offset));
      } else {
        state.pending.add(offset);
      }
    },
    locate(term, offset) {
      const state = terminals.get(term);
      if (!state || !Number.isSafeInteger(offset)) return {};
      if (!state.markers.has(offset)) return { expired: offset <= state.prunedThrough };
      const marker = state.markers.get(offset);
      if (!marker || marker.isDisposed) return { expired: true };
      let nextLine;
      let nextOffset = Infinity;
      let previousLine;
      let previousOffset = -1;
      for (const [key, candidate] of state.markers) {
        if (key < offset && key > previousOffset && candidate && !candidate.isDisposed && candidate.line < marker.line) {
          previousOffset = key;
          previousLine = candidate.line;
        }
        if (key > offset && key < nextOffset && candidate && !candidate.isDisposed && candidate.line > marker.line) {
          nextOffset = key;
          nextLine = candidate.line;
        }
      }
      const location = { anchorLine: marker.line, previousAnchorLine: previousLine, nextAnchorLine: nextLine };
      if (state.restored.has(offset)) location.restored = true;
      return location;
    }
  };
})();
