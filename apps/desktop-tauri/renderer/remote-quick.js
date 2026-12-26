"use strict";
window.wincmuxRemoteQuick = (() => {
  const model = { quickPresets: loadQuickPresets(), quickHistory: [], paneMeta: new Map() };
  const status = (message, error) => window.wincmuxToast.show(window.wincmuxI18n.t(message), error ? "error" : "success");
  function bind(record, quickBtn, more, send) {
    const id = record.managementId;
    const quickPanel = document.createElement("div");
    quickPanel.className = "quickcmd-popover remote-quick";
    quickBtn.classList.add("quickcmd-toggle");
    model.paneMeta.set(id, { quickPanel, quickBtn, actionsOverflowBtn: more, send });
    bindQuickCommandPanel(id, quickPanel, quickBtn);
    return () => {
      if (model.quickCommandOpenPaneId === id) model.quickCommandOpenPaneId = null;
      model.paneMeta.delete(id);
      quickPanel.remove();
    };
  }
  async function insertQuickCommand(id, text, run) {
    const entry = model.paneMeta.get(id);
    if (!entry) throw Error(window.wincmuxI18n.t("Terminal is no longer available."));
    await entry.send(text, run);
    status(run ? "Quick command sent" : "Quick command inserted");
  }
  const icon = id => paneIcon[id === "cursor-agent" ? "cursorAgent" : id] || paneIcon.quick;
  return { model, bind, insertQuickCommand, status, icon };
})();
