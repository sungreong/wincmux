// Lightweight change watcher for the file viewer, shared by local, SSH and Docker screens.
// One recursive setTimeout, never two probes at once, idle backoff, paused while the
// document is hidden. Only changed folders/file are passed to update().
(() => {
  const MAX_PATHS = 64;
  const MAX_BATCH_BYTES = 16 * 1024;
  const MAX_PATH_BYTES = 4096;
  const TIMING = {
    local: { min: 1500, max: 5000, errorMax: 15000 },
    remote: { min: 3000, max: 10000, errorMax: 30000 }
  };

  window.wincmuxViewerLive = function createViewerLive({ remote = false, snapshot, probe, update } = {}) {
    const timing = remote ? TIMING.remote : TIMING.local;
    const doc = typeof document === "undefined" ? null : document;
    let running = false;
    let inFlight = false;
    let timer = null;
    let epoch = 0;
    let delay = timing.min;
    let key = null;
    let cursor = 0;
    const dirStamps = new Map();
    let fileStamp = null; // { path, stamp } once the selected file has been reported

    const hidden = () => Boolean(doc?.hidden);

    function clearTimer() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    }

    function schedule(ms) {
      clearTimer();
      if (!running || hidden()) return;
      timer = setTimeout(() => { timer = null; tick(); }, ms);
    }

    function read() {
      const current = snapshot?.();
      if (!current) return null;
      const dirs = [...new Set((current.dirs || []).map(String))];
      const file = current.file == null ? null : String(current.file);
      return { key: String(current.key ?? ""), dirs, file };
    }

    // Remote probe limits (Rust probe_paths): 16 KiB of UTF-8 per batch, 4096 bytes per path.
    // Paths over the per-path limit or with control characters are skipped instead of failing
    // the whole probe; folders that do not fit the byte budget wait for the next round.
    function utf8Length(text) {
      let bytes = 0;
      for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) { bytes += 4; index += 1; }
        else bytes += 3;
      }
      return bytes;
    }
    const probeable = (path) => !remote || (!/[\u0000-\u001f\u007f]/.test(path) && utf8Length(path) <= MAX_PATH_BYTES);

    // File first, then folders in rotation when they exceed MAX_PATHS (or, remote, the byte budget).
    function batchFor(state) {
      const file = state.file !== null && probeable(state.file) ? state.file : null;
      const all = remote ? state.dirs.filter(probeable) : state.dirs;
      const room = MAX_PATHS - (file === null ? 0 : 1);
      let budget = remote ? MAX_BATCH_BYTES - (file === null ? 0 : utf8Length(file)) : Infinity;
      if (!all.length) { cursor = 0; return { dirs: [], file }; }
      const start = cursor % all.length;
      const dirs = [];
      let taken = 0;
      for (; taken < all.length && dirs.length < room; taken += 1) {
        const dir = all[(start + taken) % all.length];
        const size = remote ? utf8Length(dir) : 0;
        if (size > budget) break;
        budget -= size;
        dirs.push(dir);
      }
      cursor = taken >= all.length ? 0 : (start + taken) % all.length;
      return { dirs, file };
    }

    function forget() {
      key = null;
      dirStamps.clear();
      fileStamp = null;
      cursor = 0;
    }

    async function tick() {
      if (!running || inFlight || hidden()) return;
      const myEpoch = epoch;
      let next = delay;
      inFlight = true;
      try {
        // snapshot() may throw; it is inside try so the timer is always rescheduled.
        const state = read();
        if (!state) { next = timing.max; return; }
        if (state.key !== key) { forget(); key = state.key; }
        // Forget folders that are no longer shown, so the stamp map stays bounded.
        const shown = new Set(state.dirs);
        for (const dir of dirStamps.keys()) if (!shown.has(dir)) dirStamps.delete(dir);
        if (fileStamp && fileStamp.path !== state.file) fileStamp = null;

        const batch = batchFor(state);
        const paths = batch.file === null ? batch.dirs : [batch.file, ...batch.dirs];
        if (!paths.length) { delay = Math.min(timing.max, Math.round(delay * 1.5)); next = delay; return; }

        const changedDirs = [];
        let changedFile = null;
        const valid = () => {
          if (!running || epoch !== myEpoch || hidden()) return false;
          let now;
          try { now = read(); } catch { return false; }
          if (!now || now.key !== state.key) return false;
          if (changedFile !== null && now.file !== changedFile) return false;
          const nowDirs = new Set(now.dirs);
          return changedDirs.every((dir) => nowDirs.has(dir));
        };

        const result = await probe(paths);
        // The remote side is busy (e.g. a user lookup): keep stamps, no warning, retry next cycle.
        if (result?.busy === true) return;
        const stamps = result?.stamps;
        if (!Array.isArray(stamps) || stamps.length !== paths.length) throw new Error("viewer-probe returned an invalid stamp list");
        if (epoch !== myEpoch) return;
        const offset = batch.file === null ? 0 : 1;
        const nextFile = batch.file === null ? null : { path: batch.file, stamp: stamps[0] ?? null };
        if (nextFile && (!fileStamp || fileStamp.stamp !== nextFile.stamp)) changedFile = nextFile.path;
        const nextDirs = [];
        batch.dirs.forEach((dir, index) => {
          const stamp = stamps[index + offset] ?? null;
          if (!dirStamps.has(dir) || dirStamps.get(dir) !== stamp) { changedDirs.push(dir); nextDirs.push([dir, stamp]); }
        });
        if (changedFile === null && !changedDirs.length) {
          delay = Math.min(timing.max, Math.round(delay * 1.5));
          next = delay;
          return;
        }
        // Snapshot moved on (or page hidden): do not report, probe again soon.
        if (!valid()) { delay = timing.min; next = delay; return; }
        // Paths that no longer exist in this batch (stamp null), so update() can skip reading them.
        const missing = new Set(paths.filter((_, index) => (stamps[index] ?? null) === null));
        try {
          await update({ dirs: changedDirs, file: changedFile, valid, missing });
        } catch (error) {
          // A deleted file must not block folder refreshes: record its missing state so the
          // retry carries only the folders.
          if (epoch === myEpoch && changedFile !== null && missing.has(changedFile)) fileStamp = nextFile;
          throw error;
        }
        // update may have returned early because valid() turned false (hidden, new selection, stop).
        // Record stamps only when the update was applied to a still-current snapshot, so nothing is missed.
        delay = timing.min;
        next = delay;
        if (!valid()) return;
        for (const [dir, stamp] of nextDirs) dirStamps.set(dir, stamp);
        if (nextFile && changedFile !== null) fileStamp = nextFile;
      } catch (error) {
        if (epoch === myEpoch) delay = Math.min(timing.errorMax, Math.max(timing.min, delay) * 2);
        next = delay;
        console.warn?.("viewer live refresh failed", error);
      } finally {
        inFlight = false;
        if (running) schedule(epoch === myEpoch ? next : delay);
      }
    }

    function onVisibility() {
      if (!running) return;
      if (hidden()) { clearTimer(); return; }
      delay = timing.min;
      if (!inFlight) schedule(0);
    }

    function start() {
      if (running) return;
      running = true;
      epoch += 1;
      delay = timing.min;
      forget(); // a restart reports every shown path once again
      doc?.addEventListener?.("visibilitychange", onVisibility);
      if (!inFlight) schedule(0); // a probe from before stop() reschedules when it ends
    }

    function stop() {
      if (!running) return;
      running = false;
      epoch += 1;
      clearTimer();
      doc?.removeEventListener?.("visibilitychange", onVisibility);
    }

    return { start, stop, get running() { return running; } };
  };
})();
