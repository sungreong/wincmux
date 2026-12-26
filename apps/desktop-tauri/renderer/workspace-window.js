// 전용 워크스페이스 창(desk-*) 초기화. index.html에서 가장 먼저 로드해야 한다.
(() => {
  const id = new URLSearchParams(window.location.search).get("workspaceWindow");
  let label = "";
  try {
    label = window.__TAURI__.webviewWindow.getCurrentWebviewWindow().label;
  } catch {
    return;
  }
  if (!id || !label.startsWith("desk-")) return;

  window.workspaceWindowId = id;
  document.body.classList.add("workspace-child");

  // 창별 상태(선택·배치)만 분리한다. 환경설정과 계정 키는 계속 localStorage를 공유한다.
  const scoped = new Set([
    "wincmux.selectedWorkspaceId",
    "wincmux.workspaceSelectedGroups",
    "wincmux.workspacePaneGroupHints",
    "wincmux.splitRatios",
    "wincmux.leftWidth",
    "wincmux.rightWidth",
    "wincmux.leftCollapsed",
    "wincmux.rightCollapsed",
    "wincmux.workspaceNotesOpen",
  ]);
  const isScoped = key => scoped.has(String(key)) || String(key).endsWith("alerts-open");

  const shared = window.localStorage;
  const own = window.sessionStorage;
  const { getItem, setItem, removeItem } = Storage.prototype;

  // 최초 한 번만 현재 배치를 복사한다. 새로고침 때는 이 창의 값(삭제 포함)을 유지한다.
  const seeded = "wincmux.workspaceWindow.seeded";
  if (getItem.call(own, seeded) !== id) {
    const keys = new Set(scoped);
    for (let index = 0; index < shared.length; index += 1) {
      const key = shared.key(index);
      if (isScoped(key)) keys.add(key);
    }
    for (const key of keys) {
      const value = getItem.call(shared, key);
      if (value === null) removeItem.call(own, key);
      else setItem.call(own, key, value);
    }
    setItem.call(own,"wincmux.selectedWorkspaceId",id);
    setItem.call(own, seeded, id);
  }

  const target = (storage, key) => (storage === shared && isScoped(key) ? own : storage);
  Storage.prototype.getItem = function (key) {
    return getItem.call(target(this, key), key);
  };
  Storage.prototype.setItem = function (key, value) {
    setItem.call(target(this, key), key, value);
  };
  Storage.prototype.removeItem = function (key) {
    removeItem.call(target(this, key), key);
  };
})();
