"use strict";

// Both the preview and the file tree clip their own overflow. Keep menus
// in the WebView top layer and prefer the owning column when it has room.
(() => {
  const margin = 8;
  const gap = 4;
  const hint = document.createElement("div");
  hint.className = "viewer-keyboard-hint";
  hint.hidden = true;
  hint.setAttribute("aria-hidden", "true");
  document.body.append(hint);
  const dismissHint = () => { hint.hidden = true; };
  document.addEventListener("focusin", event => {
    dismissHint();
    const button = event.target.closest(".viewer-folder-commands button, #searchForm .search-primary button, #viewerSearchForm .workspace-viewer-search-line button");
    if (!button?.matches(":focus-visible") || !button.title) return;
    const rect = button.getBoundingClientRect();
    hint.textContent = button.title;
    hint.hidden = false;
    hint.style.left = Math.max(margin, Math.min(rect.left, innerWidth - hint.offsetWidth - margin)) + "px";
    hint.style.top = (rect.top > hint.offsetHeight + margin ? rect.top - hint.offsetHeight - gap : rect.bottom + gap) + "px";
  });
  document.addEventListener("focusout", dismissHint);
  document.addEventListener("pointerdown", dismissHint, true);
  document.addEventListener("keydown", dismissHint);
  document.addEventListener("scroll", dismissHint, true);
  window.addEventListener("resize", dismissHint);
  function track(button, menu, column) {
    let frame;
    function place() {
      if (!menu.matches(":popover-open")) return;
      const anchor = button.getBoundingClientRect();
      if (!anchor.width || !anchor.height || anchor.bottom <= 0 || anchor.top >= innerHeight
          || anchor.right <= 0 || anchor.left >= innerWidth) {
        menu.hidePopover();
        return;
      }
      const bounds = column.getBoundingClientRect();
      const viewer = button.closest(".workspace-viewer, .viewer").getBoundingClientRect();
      const width = menu.offsetWidth;
      let left = Math.max(margin, bounds.left + gap);
      let right = Math.min(innerWidth - margin, bounds.right - gap);
      if (right - left < width) {
        left = Math.max(margin, viewer.left + gap);
        right = Math.min(innerWidth - margin, viewer.right - gap);
        if (right - left < width) {
          left = margin;
          right = innerWidth - margin;
        }
      }
      const below = innerHeight - anchor.bottom - margin - gap;
      const above = anchor.top - margin - gap;
      const up = below < menu.scrollHeight + 2 && above > below;
      menu.style.maxHeight = Math.max(0, up ? above : below) + "px";
      menu.style.left = Math.max(left, Math.min(anchor.right - width, right - width)) + "px";
      menu.style.top = (up ? anchor.top - gap - menu.offsetHeight : anchor.bottom + gap) + "px";
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    }
    const observer = new ResizeObserver(schedule);
    menu.addEventListener("toggle", () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      if (!menu.matches(":popover-open")) return;
      place();
      for (const node of [button, menu, column, button.parentElement]) observer.observe(node);
      window.addEventListener("resize", schedule);
      document.addEventListener("scroll", schedule, true);
    });
    return place;
  }

  const settings = document.querySelector(".preview-settings");
  const size = document.getElementById("previewSizeMenu");
  const positionSize = track(settings, size, settings.closest(".workspace-viewer-preview, .viewer-detail"));
  settings.addEventListener("click", () => queueMicrotask(positionSize));
  const limit = size.querySelector("select");
  const key = "wincmux.viewer.previewLimitMb";
  const saved = localStorage.getItem(key);
  limit.value = [...limit.options].some(option => option.value === saved) ? saved : "8";
  limit.addEventListener("change", () => {
    localStorage.setItem(key, limit.value);
    size.hidePopover();
  });
  window.wincmuxPreviewSize = {
    limit,
    maxPreviewBytes: () => Number(limit.value) * 1024 * 1024,
    explain(container, open = true) {
      container.textContent = `미리보기 크기 제한(${limit.value}MB)을 넘었습니다. 위에서 한도를 높이거나 다운로드하세요.`;
      if (!open || !settings.getClientRects().length || document.querySelector("dialog:modal")) return;
      if (!size.matches(":popover-open")) size.showPopover({ source: settings });
      positionSize();
    }
  };

  window.wincmuxBindViewerFilters = button => {
    const menu = document.getElementById(button.getAttribute("aria-controls"));
    const form = button.form;
    menu.popover = "manual";
    const place = track(button, menu, form);
    menu.addEventListener("beforetoggle", event => {
      const open = event.newState === "open";
      button.setAttribute("aria-expanded", String(open));
      menu.hidden = !open;
    });
    button.addEventListener("click", () => {
      if (menu.matches(":popover-open")) return menu.hidePopover();
      size.hidePopover();
      menu.hidden = false;
      menu.showPopover({ source: button });
      place();
    });
    document.addEventListener("click", event => {
      if (menu.hidden || form.contains(event.target) || event.target.closest?.(".viewer-extension-dialog")) return;
      menu.hidePopover();
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || menu.hidden || document.querySelector("dialog:modal")) return;
      menu.hidePopover();
      button.focus({preventScroll:true});
    });
  };
})();
