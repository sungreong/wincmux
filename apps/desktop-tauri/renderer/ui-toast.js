"use strict";
(() => {
  const RANK = { info: 0, warning: 1, error: 2 };
  const MAX_BODY = 4000;
  let toast, text, closeButton, announcement, timer, errorDeadline;
  let current = null; // { key, rank, host } of the toast that is visible now
  let pending = null; // latest suppressed message that should appear once current ends
  let hoverOrFocus = false;
  let focusReturn = null;

  // A host is usable only while attached and not inside a closed <dialog>.
  function alive(host) {
    if (!host?.isConnected) return false;
    for (let n = host; n; n = n.parentElement) {
      if (String(n.localName ?? n.tagName).toLowerCase() === "dialog" && !n.open) return false;
    }
    return true;
  }

  // Queued notice that may still appear: its own host must be open. A notice meant
  // for a closed dialog is dropped, never moved to the main window.
  function takePending() {
    const next = pending;
    pending = null;
    return next && alive(next.host) ? next : null;
  }

  function visible() {
    if (current && !alive(toast?.parentElement)) {
      // Host closed or removed: the toast ended with it; a notice queued for another open host goes next.
      const next = takePending();
      hide();
      if (next) window.wincmuxToast.show(next.message, next.severity, next.host);
    }
    return Boolean(current);
  }

  function duration(severity, length) {
    return (severity === "info" ? 5000 : 10000) + Math.min(length * 30, 20000);
  }

  function arm(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (hoverOrFocus) return; // resumed by pointer/focus leave
      dismiss(false);
    }, ms);
    current.ms = ms; // used when pointer/focus leaves and the timer resumes
  }

  function hide() {
    clearTimeout(timer);
    clearTimeout(errorDeadline);
    current?.release?.();
    const returnTo = toast.contains(document.activeElement) ? focusReturn : null;
    if (toast.hidePopover && toast.matches(":popover-open")) toast.hidePopover();
    toast.hidden = true;
    announcement.textContent = "";
    current = null;
    hoverOrFocus = false;
    focusReturn = null;
    if (alive(returnTo)) returnTo.focus?.({ preventScroll: true });
  }

  // manual=true: the user closed it, so queued messages are dropped.
  function dismiss(manual) {
    if (!toast) return;
    const next = takePending();
    hide();
    if (next && !manual) window.wincmuxToast.show(next.message, next.severity, next.host);
  }

  function mount() {
    toast = document.createElement("div");
    toast.className = "ui-toast";
    if (toast.showPopover) toast.popover = "manual";
    text = document.createElement("span");
    closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.innerHTML = typeof paneIcon === "undefined" ? "×" : paneIcon.close;
    closeButton.addEventListener("click", () => dismiss(true));
    toast.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.stopPropagation(); dismiss(true); }
    });
    const hold = () => { hoverOrFocus = true; clearTimeout(timer); };
    const release = () => {
      hoverOrFocus = toast.matches(":hover") || toast.contains(document.activeElement);
      if (!hoverOrFocus && current) arm(current.ms);
    };
    toast.addEventListener("mouseenter", hold);
    toast.addEventListener("mouseleave", release);
    toast.addEventListener("focusin", (event) => {
      if (event.relatedTarget && !toast.contains(event.relatedTarget)) focusReturn = event.relatedTarget;
      hold();
    });
    toast.addEventListener("focusout", () => setTimeout(release, 0));
    toast.append(text, closeButton);
    announcement = document.createElement("span");
    announcement.className = "ui-toast-announcement";
    announcement.setAttribute("role", "status");
    announcement.setAttribute("aria-atomic", "true");
  }

  window.wincmuxToast = {
    linkError(error) {
      const message = String(error?.message ?? error);
      this.show("Could not open the link. " + message, error?.code === "hidden" ? "warning" : "error");
    },
    // A host owner closes its own notices; a notice queued for another open host survives.
    clear(host) {
      if (pending && host?.contains?.(pending.host)) pending = null;
      if (toast?.parentElement === host) dismiss(false);
    },
    show(message, severity = "info", host = document.body) {
      if (!(severity in RANK)) severity = "info";
      if (!alive(host)) return; // a closed dialog's notice must not leak into the main window
      if (!toast) mount();
      const rank = RANK[severity];
      const raw = String(message?.message ?? message ?? "");
      const key = severity + "\u0000" + raw;
      if (visible()) {
        // Same notice again (same host): keep it on screen without re-announcing.
        if (current.key === key && toast.parentElement === host) {
          // Repeats may extend the display only up to twice its normal time.
          const left = current.start + current.base * 2 - Date.now();
          if (!hoverOrFocus && left > 0) arm(Math.min(current.base, left));
          return current.close;
        }
        // A less important notice must not cover an important one; show it afterwards.
        if (rank < current.rank) {
          if (!pending || !alive(pending.host) || rank >= RANK[pending.severity]) pending = { message: raw, severity, host };
          return;
        }
      }
      // This notice supersedes one queued for the same host; one for another open host still waits.
      if (pending && (pending.host === host || !alive(pending.host))) pending = null;
      if (toast.parentElement !== host) {
        if (toast.hidePopover && toast.matches(":popover-open")) toast.hidePopover();
        host.append(toast, announcement);
      }
      const t = window.wincmuxI18n.t;
      const label = { info: "", warning: "Warning", error: "Error" }[severity];
      const full = t(raw);
      const body = full.length > MAX_BODY ? full.slice(0, MAX_BODY) + "…" : full;
      text.textContent = label ? t(label) + " · " + body : body;
      closeButton.setAttribute("aria-label", t("Close notification"));
      closeButton.title = t("Close notification");
      toast.dataset.severity = severity;
      toast.hidden = false;
      if (toast.showPopover && !toast.matches(":popover-open")) toast.showPopover();
      // Long messages scroll inside the toast, so they must be reachable by keyboard.
      if (text.scrollHeight > text.clientHeight + 1) {
        text.tabIndex = 0;
        text.setAttribute("role", "group");
        text.setAttribute("aria-label", t(label || "Notification"));
      } else {
        text.removeAttribute("tabindex");
        text.removeAttribute("role");
        text.removeAttribute("aria-label");
      }
      announcement.setAttribute("aria-live", severity === "error" ? "assertive" : "polite");
      announcement.textContent = "";
      announcement.textContent = text.textContent;
      const base = duration(severity, body.length);
      clearTimeout(errorDeadline);
      current?.release?.();
      const notice = { key, rank, host, base, start: Date.now() };
      // A retry can dismiss its own error without clearing a newer notification.
      notice.close = () => { if (current === notice) dismiss(false); };
      current = notice;
      if (severity === "error") {
        errorDeadline = setTimeout(notice.close, 60000);
        notice.release = window.wincmuxErrors?.record(body, notice.close);
      }
      hoverOrFocus = toast.matches(":hover") || toast.contains(document.activeElement);
      arm(base);
      if (hoverOrFocus) clearTimeout(timer);
      return notice.close;
    }
  };
})();
