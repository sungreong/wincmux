"use strict";

window.wincmuxTeamTimeline = function ({historyLoad, sendTeamMessage}) {
  const t = key => window.wincmuxI18n.t(key);
  const steps = {request:"Request received", tool:"Tool run finished", blocked:"Input needed", done:"Completed", error:"Failed"};
  const stepName = code => t(steps[code] || "Working");
  const dialog = document.createElement("dialog");
  dialog.className = "team-timeline";
  dialog.setAttribute("aria-labelledby","teamTimelineName");
  dialog.innerHTML = `
    <header><div><h2 id="teamTimelineName"></h2><small data-location></small></div>
      <button type="button" data-close-timeline aria-label="Close" data-dismiss-icon title="Close">${paneIcon.close}</button></header>
    <div class="team-timeline-scroll">
      <h3>Latest task</h3><div data-current-task></div>
      <ol data-task-steps></ol>
      <h3>Recent task history</h3><ol data-team-history></ol>
    </div>
    <form><label for="teamMessage">Task or reply</label>
      <textarea id="teamMessage" rows="3" required></textarea>
      <footer><span role="status"></span><button type="submit">Send when ready</button></footer>
    </form>`;
  document.body.append(dialog);
  const get = selector => dialog.querySelector(selector);
  const input = get("textarea");
  const send = get("[type=submit]");
  const feedback = get("[role=status]");
  const history = get("[data-team-history]");
  const drafts = new Map();
  let target;
  let revision = 0;

  function node(tag, text) {
    const item = document.createElement(tag);
    item.textContent = text;
    return item;
  }
  function time(value) {
    const date = new Date(value);
    const item = node("time",date.toLocaleString(window.wincmuxI18n.language,{
      month:"numeric",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"
    }));
    item.dateTime = date.toISOString();
    return item;
  }
  function report(container, request, reply) {
    if (request) container.append(node("small",t("Task request")),node("p",request));
    if (reply) container.append(node("small",t("Agent reply")),node("p",reply));
  }
  async function loadHistory(row) {
    const generation = ++revision;
    try {
      const {items} = await historyLoad({workspace_id:row.historyWorkspace || row.workspaceId,session_id:row.id});
      if (generation !== revision || !dialog.open) return;
      history.replaceChildren();
      for (const item of items) {
        const entry = document.createElement("li");
        entry.append(time(item.created_at),node("strong",t(item.kind === "agent_error" ? "Failed" : "Completed")));
        report(entry,item.request,item.result);
        if (!item.result && item.body) entry.append(node("p",item.body));
        history.append(entry);
      }
      if (!items.length) history.append(node("li",t("No finished tasks yet.")));
    } catch (error) {
      if (generation === revision) history.replaceChildren(node("li",String(error?.message ?? error)));
    }
  }
  function display(row, force) {
    const previous = target.row;
    target.row = row;
    const active = row?.running && !row.ended && window.wincmuxActivity.activityTool(row) !== "other";
    input.disabled = send.disabled = !active || target.busy;
    if (!active) feedback.textContent = t("A running agent is required to send messages.");
    if (!row) {
      get("[data-current-task]").textContent = t("Session ended");
      return;
    }
    const current = get("[data-current-task]");
    current.replaceChildren(node("strong",row.ended ? t("Session ended") : window.wincmuxActivity.stateLabel(row)));
    report(current,row.request,row.reply);
    if (!row.request && !row.reply && row.message) current.append(node("p",row.message));
    const list = get("[data-task-steps]");
    list.replaceChildren();
    for (const [code, stamp] of row.steps || []) {
      const item = document.createElement("li");
      item.append(time(stamp),node("span",stepName(code)));
      list.append(item);
    }
    list.hidden = !list.childElementCount;
    if (force || previous?.state !== row.state || previous?.completedAt !== row.completedAt) void loadHistory(row);
  }
  get("[data-close-timeline]").onclick = () => dialog.close();
  dialog.onclose = () => {
    revision++;
    if (target?.trigger) document.querySelector('[data-team-key="'+CSS.escape(target.trigger)+'"]')?.focus({preventScroll:true});
  };
  input.oninput = () => {
    if (input.value) drafts.set(target.id,input.value);
    else drafts.delete(target.id);
    feedback.textContent = "";
  };
  input.onkeydown = event => {
    if (event.ctrlKey && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      get("form").requestSubmit();
    }
  };
  get("form").onsubmit = async event => {
    event.preventDefault();
    const session = target;
    const prompt = input.value.trim();
    if (!prompt || send.disabled || session.busy || !session.row) return;
    session.busy = input.disabled = send.disabled = true;
    feedback.textContent = t("Sending…");
    try {
      await sendTeamMessage(session.row,prompt);
      drafts.delete(session.id);
      input.value = "";
      feedback.textContent = t("Queued for this agent.");
    } catch (error) {
      feedback.textContent = String(error?.message ?? error);
    } finally {
      session.busy = false;
      display(session.row,false);
      if (dialog.open) input.focus();
    }
  };
  return {
    stepName,
    open(ws,row,name,toolName) {
      if (target?.busy) return;
      target = {id:row.id,workspace:ws.key,trigger:document.activeElement?.dataset.teamKey};
      get("h2").textContent = name + " · " + toolName;
      get("[data-location]").textContent = [ws.name,ws.groups.find(group=>group.id===row.groupId)?.name].filter(Boolean).join(" › ");
      history.replaceChildren(node("li",t("Loading…")));
      feedback.textContent = "";
      input.value = drafts.get(row.id) || "";
      dialog.showModal();
      get(".team-timeline-scroll").scrollTop = 0;
      display(row,true);
    },
    update(spaces,force) {
      if (!dialog.open) return;
      const workspace = spaces.find(space=>space.key===target.workspace);
      const row = workspace?.groups.flatMap(group=>group.members).find(member=>member.id===target.id);
      display(row,force);
    }
  };
};
