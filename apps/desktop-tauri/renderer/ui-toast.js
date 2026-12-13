"use strict";
(() => {
  let toast, text, closeButton, announcement, timer;

  function dismiss() {
    clearTimeout(timer);
    toast.hidePopover?.();
    toast.hidden = true;
    announcement.textContent = "";
  }

  function mount() {
    toast = document.createElement("div");
    toast.className = "ui-toast";
    if (toast.showPopover) toast.popover = "manual";
    text = document.createElement("span");
    closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.textContent = "×";
    closeButton.addEventListener("click", dismiss);
    toast.append(text, closeButton);
    announcement = document.createElement("span");
    announcement.className = "ui-toast-announcement";
    announcement.setAttribute("role", "status");
  }

  window.wincmuxToast = {
    linkError(error) {
      const message = String(error?.message ?? error);
      this.show("Could not open the link. " + message, error?.code === "hidden" ? "warning" : "error");
    },
    clear(host) {
      if (toast?.parentElement === host) dismiss();
    },
    show(message, severity = "info", host = document.body) {
      if (!toast) mount();
      clearTimeout(timer);
      if (toast.parentElement !== host) {
        if (toast.hidePopover && toast.matches(":popover-open")) toast.hidePopover();
        host.append(toast, announcement);
      }
      const t = window.wincmuxI18n.t;
      const label = { info: "", warning: "Warning", error: "Error" }[severity];
      const body = t(String(message?.message ?? message));
      text.textContent = label ? t(label) + " · " + body : body;
      closeButton.setAttribute("aria-label", t("Close notification"));
      toast.dataset.severity = severity;
      toast.hidden = false;
      if (toast.showPopover && !toast.matches(":popover-open")) toast.showPopover();
      announcement.textContent = text.textContent;
      timer = setTimeout(dismiss, severity === "info" ? 5000 : 10000);
    }
  };
})();
