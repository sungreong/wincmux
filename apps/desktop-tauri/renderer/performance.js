(() => {
  "use strict";
  const prefix = "wincmux.performance.";
  const read = key => localStorage.getItem(prefix + key);
  const mode = () => ["eco","fast"].find(m => m === read("mode")) || "balanced";
  const flag = key => read(key) === null ? mode() !== "fast" : read(key) === "true";
  const notify = () => window.dispatchEvent(new Event("wincmux:performancechange"));
  window.wincmuxPerformance = {
    mode,
    saveHidden: () => flag("hidden"),
    cleanup: () => flag("cleanup"),
    scrollback: () => [2000,5000,10000,20000].find(n => n === Number(read("lines"))) || 5000,
    pollMs: hidden => ({eco:hidden ? 30000 : 6000, balanced:hidden ? 12000 : 3000, fast:3000})[mode()],
    set(key,value) {
      localStorage.setItem(prefix+key,String(value));
      notify();
    }
  };
  window.addEventListener("storage", e => {
    if (e.key == null || e.key.startsWith(prefix)) notify();
  });
})();
