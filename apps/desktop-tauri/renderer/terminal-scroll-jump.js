"use strict";

// Top/bottom button pair shared by the terminal and the file viewer lists.
// onJump(edge) runs on click; mousedown never moves focus away from what the user was using.
window.wincmuxScrollJumpControls = (groupLabel, labels, onJump) => {
  const controls = document.createElement("div");
  controls.className = "terminal-scroll-jump";
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", groupLabel);
  controls.hidden = true;
  for (const [edge, label, icon] of [
    ["top", labels.top, paneIcon.scrollTop],
    ["bottom", labels.bottom, paneIcon.scrollBottom]
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.scrollEdge = edge;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = icon;
    button.addEventListener("click", event => {
      event.stopPropagation();
      onJump(edge);
    });
    controls.append(button);
  }
  controls.addEventListener("pointerdown", event => event.stopPropagation());
  controls.addEventListener("mousedown", event => {
    event.preventDefault();
    event.stopPropagation();
  });
  return controls;
};

window.wincmuxTerminalScrollJump = (term, host, getAgent) => {
  function scrollMode() {
    const buffer = term.buffer.active;
    if (buffer.type === "normal") return buffer.baseY > 0 ? "scrollback" : "";
    const agent = getAgent();
    return agent === "codex" || agent === "claude" ? "fullscreen" : "";
  }

  const jumps = { top: [() => term.scrollToTop(), "\x1b[1;5H"], bottom: [() => term.scrollToBottom(), "\x1b[1;5F"] };
  const controls = window.wincmuxScrollJumpControls("Terminal scrollback", {
    top: "Scroll to top of terminal", bottom: "Scroll to bottom of terminal"
  }, edge => {
    const [jump, key] = jumps[edge];
    const mode = scrollMode();
    if (mode === "scrollback") jump();
    if (mode === "fullscreen") term.input(key, true);
  });

  function sync() {
    const hidden = !scrollMode();
    if (controls.hidden !== hidden) controls.hidden = hidden;
  }

  const subscriptions = [
    term.onScroll(sync),
    term.onResize(sync),
    term.onWriteParsed(sync),
    term.buffer.onBufferChange(sync)
  ];
  term.loadAddon({
    activate() {
      host.append(controls);
      sync();
    },
    dispose() {
      for (const subscription of subscriptions) subscription.dispose();
      controls.remove();
    }
  });
  return { controls, refresh: sync };
};

window.wincmuxViewerScrollJump = (surface, preview = false) => {
  const host = surface.parentElement;
  const controls = window.wincmuxScrollJumpControls(preview ? "File preview scroll" : "List scroll", preview ? {
    top: "Scroll to top of file preview", bottom: "Scroll to bottom of file preview"
  } : {
    top: "Scroll to top of list", bottom: "Scroll to bottom of list"
  }, edge => { surface.scrollTop = edge === "top" ? 0 : surface.scrollHeight; });
  controls.classList.add(preview ? "viewer-preview-scroll-jump" : "viewer-list-scroll-jump");
  controls.querySelectorAll("button").forEach(button => button.setAttribute("aria-controls", surface.id));
  // Jump controls sit as absolute siblings above the surface, so wheel hit-tests them instead of the
  // scroller. Forward deltas to that surface and stop chaining into an unrelated ancestor.
  controls.addEventListener("wheel", event => {
    if (controls.hidden || event.ctrlKey) return;
    const mode = event.deltaMode;
    const line = mode === 1 ? parseFloat(getComputedStyle(surface).lineHeight) || 16 : 1;
    surface.scrollTop += event.deltaY * (mode === 2 ? surface.clientHeight : line);
    surface.scrollLeft += event.deltaX * (mode === 2 ? surface.clientWidth : line);
    event.preventDefault();
    event.stopPropagation();
  }, { passive: false });
  let frame = 0;
  function sync() {
    frame = 0;
    const hidden = surface.hidden || !surface.clientHeight || surface.scrollHeight <= surface.clientHeight + 1;
    if (controls.hidden !== hidden) controls.hidden = hidden;
    if (hidden) return;
    const top = surface.offsetTop;
    controls.style.insetBlock = `${top}px ${Math.max(0, host.clientHeight - top - surface.offsetHeight)}px`;
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };
  new ResizeObserver(schedule).observe(surface);
  new ResizeObserver(schedule).observe(host);
  new MutationObserver(schedule).observe(surface, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  host.append(controls);
  schedule();
  return { controls, refresh: schedule };
};
