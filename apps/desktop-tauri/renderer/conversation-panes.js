// Only match live agent bindings in the environment and account that supplied the list.
window.wincmuxConversationPanes = ({ dialog, controls, render, itemKey, terminals, profiles, jump, report }) => {
  let timer, previous, moving = false;
  const conversationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const canonicalId = value => {
    const text = String(value ?? "").trim();
    return conversationPattern.test(text) ? text.toLowerCase() : "";
  };
  const profileId = (map, provider) => {
    const value = map?.[provider];
    return value == null || value === "" ? null : String(value);
  };
  // Prefer the detector conversation_id. Hook agent IDs can be missing or differently cased,
  // and a launched CLI can be live before the first hook arrives.
  function liveBinding(row) {
    const activity = row?.activity, session = row?.session_id;
    if (!activity || !session) return null;
    const hook = activity.hook;
    const hookLive = Boolean(hook?.active && hook.last_event !== "SessionEnd");
    if (activity.conversation_live === false) return null;
    if (activity.conversation_live !== true && !hookLive) return null;
    const provider = activity.work_provider || (hookLive ? hook.provider : null) || row.provider;
    if (!provider) return null;
    if (row.provider && row.provider !== provider) return null;
    if (hookLive && hook.provider && hook.provider !== provider) return null;
    const id = canonicalId(activity.conversation_id)
      || (hookLive ? canonicalId(hook.agent_id) : "")
      || canonicalId(row.conversation_id);
    if (!id) return null;
    if (profileId(profiles(), provider) !== profileId(row.profiles, provider)) return null;
    return { provider, id, session, activity, row };
  }
  function snapshot() {
    const matches = new Map();
    for (const row of terminals()) {
      const live = liveBinding(row);
      if (!live) continue;
      const key = itemKey({ provider: live.provider, id: live.id });
      if (matches.has(key) && !live.row.current) continue;
      const location = [live.row.group_name, live.row.pane_name,
        live.row.detached && window.wincmuxI18n.t("Terminal window"),
        live.row.pane?.hidden && window.wincmuxI18n.t("Hidden terminal")].filter(Boolean).join(" · ");
      matches.set(key, { session: live.session, current: live.row.current, working: live.activity.state === "working",
        location, jump: () => jump(live.row) });
    }
    return matches;
  }
  function read() {
    const entries = snapshot();
    previous = JSON.stringify([...entries]);
    return entries;
  }
  function stop() {
    if (timer != null) window.clearInterval(timer);
    timer = null;
  }
  function watch() {
    stop();
    if (!window.setInterval) return;
    timer = window.setInterval(() => {
      if (!dialog.open) return stop();
      if (moving || previous === JSON.stringify([...snapshot()])) return;
      const focus = controls.captureFocus();
      render();
      controls.restoreFocus(focus);
    }, 1000);
  }
  // Never turn a stale jump button into a new session, or resume a newly opened conversation.
  async function select(item, shown, resume) {
    if (moving || !dialog.open) return;
    const live = snapshot().get(itemKey({ provider: item.provider, id: canonicalId(item.id) || item.id }));
    if (shown && (shown.session !== live?.session || shown.current !== live?.current)) return render();
    if (!shown && live) render();
    if (!live) return resume();
    if (live.current) return;
    moving = true;
    try {
      const focus = await live.jump();
      if (!focus) return render();
      dialog.close();
      if (typeof focus === "function") focus();
    } catch (error) { report(error); }
    finally { moving = false; }
  }
  dialog.addEventListener("close", stop);
  return { read, watch, stop, select };
};
