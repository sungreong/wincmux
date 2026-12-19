"use strict";
(() => {
  const remote = document.getElementById("workspaceAlertDialog");
  const scope = !remote ? "local" : new URLSearchParams(location.search).get("mode") === "docker" ? "docker" : "ssh";
  const key = "wincmux.pending-errors.v1." + scope;
  const t = key => window.wincmuxI18n.t(key);
  const listeners = new Set();
  const closers = new Map();
  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "[]");
      return saved.filter(row => row && typeof row.text === "string" && Number.isFinite(row.time));
    } catch { return []; }
  }
  let rows = load();
  const list = document.createElement("section");
  list.id = "noticeErrorList";
  list.hidden = true;
  const tab = document.createElement("button");
  tab.type = "button";
  tab.id = "noticeErrors";
  tab.setAttribute("aria-pressed", "false");
  tab.setAttribute("aria-controls", list.id);
  document.getElementById("noticeTimeline").after(tab);
  document.getElementById("noticeViews").append(list);

  function update() {
    tab.textContent = t("Errors ({count})").replace("{count}", String(rows.length));
    tab.title = tab.textContent;
    tab.dataset.pending = String(rows.length > 0);
    if (!list.hidden) render();
    for (const listener of listeners) listener();
  }
  function save() {
    try {
      if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
      else localStorage.removeItem(key);
    } catch { /* Still allow review in this window if storage is unavailable. */ }
    update();
  }
  function acknowledge(id) {
    const removed = rows.filter(row => !id || row.id === id);
    rows = id ? rows.filter(row => row.id !== id) : [];
    for (const row of removed) {
      closers.get(row.id)?.();
      closers.delete(row.id);
    }
    save();
  }
  function button(label, action) {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = t(label);
    control.onclick = action;
    return control;
  }
  function render() {
    const content = document.createDocumentFragment();
    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = t(rows.length ? "Pending errors" : "No pending errors.");
    header.append(title);
    if (rows.length) header.append(button("Acknowledge all", () => {
      acknowledge();
      tab.focus();
    }));
    content.append(header);
    for (const [index, row] of rows.entries()) {
      const item = document.createElement("article");
      const time = document.createElement("time");
      time.textContent = new Date(row.time).toLocaleString(window.wincmuxI18n.language);
      const message = window.wincmuxNotificationPanel.preview(row.text);
      message.setAttribute("data-i18n-ignore", "");
      const done = button("Acknowledge", () => {
        acknowledge(row.id);
        const buttons = list.querySelectorAll("article button");
        (buttons[index] || buttons[index-1] || tab).focus();
      });
      item.append(time, done, message);
      content.append(item);
    }
    list.replaceChildren(content);
  }
  window.wincmuxErrors = {
    get count() { return rows.length; },
    record(message, close) {
      const text = message.trim().slice(0,4000);
      if (!text) return;
      const id = crypto.randomUUID();
      rows.unshift({id, time:Date.now(), text});
      if (close) closers.set(id, close);
      save();
      return () => closers.delete(id);
    },
    subscribe(listener) { listeners.add(listener); },
    open() {
      for (const close of [...closers.values()]) close();
      document.getElementById("activityPicker").lastElementChild.click();
      tab.click();
    },
    render
  };
  window.addEventListener("storage", event => {
    if (event.key !== key && event.key !== null) return;
    rows = load();
    for (const [id, close] of closers) {
      if (!rows.some(row => row.id === id)) { close(); closers.delete(id); }
    }
    update();
  });
  window.addEventListener("wincmux:languagechange", update);
  update();
})();
