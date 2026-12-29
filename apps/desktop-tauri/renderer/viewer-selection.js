"use strict";

window.wincmuxViewerSelection = (area, context, bar = document.getElementById("viewerFindBar")) => {
  area.dataContext = context;
  const events = new AbortController();
  const t = key => window.wincmuxI18n.t(key);
  const controls = document.createElement("div");
  controls.className = "viewer-selection-actions";
  controls.hidden = true;
  bar.append(controls);
  let selection;

  // Highlight tokens and search marks can split a line into many text nodes.
  // Measure only the code cell, excluding the line number and empty-line padding.
  function point(lines, node, offset) {
    const index = lines.findIndex(entry => entry.code.contains(node));
    if (index < 0) return;
    const {code, text, line} = lines[index];
    const prefix = document.createRange();
    prefix.selectNodeContents(code);
    prefix.setEnd(node, offset);
    const column = Math.min(prefix.toString().length, text.length);
    // A remote plain text preview can be one pre element for the entire file.
    const number = line + (text.slice(0, column).match(/\n/g)?.length || 0);
    return {index, column, number};
  }

  function read() {
    const selected = window.getSelection();
    if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return;
    const range = selected.getRangeAt(0);
    if (!area.contains(range.commonAncestorContainer)) return;
    const file = context();
    if (!file) return;
    const doc = area.querySelector(".workspace-viewer-markdown");
    if (doc?.contains(range.commonAncestorContainer)) {
      const raw = selected.toString();
      if (raw) return {file, raw, current:()=>file.current() && area.contains(doc)};
    }
    if (bar.hidden) return;
    const {lines} = file;
    const start = point(lines, range.startContainer, range.startOffset);
    const end = point(lines, range.endContainer, range.endOffset);
    if (!start || !end) return;
    const raw = lines.slice(start.index, end.index + 1).map(({text}, i) =>
      text.slice(i === 0 ? start.column : 0, start.index + i === end.index ? end.column : undefined)
    ).join("\n");
    if (!raw) return;
    const last = Math.max(start.number, end.number - Number(raw.endsWith("\n")));
    const location = last === start.number ? String(last) : start.number + "–" + last;
    const current = () => file.current() && area.contains(lines[start.index]?.code) &&
      area.contains(lines[end.index]?.code);
    return {file, raw, location, current};
  }

  function action(name, hint, run) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = t(name);
    button.title = t(hint);
    button.setAttribute("aria-label", button.title);
    button.addEventListener("mousedown", event => event.preventDefault());
    button.onclick = () => {
      if (selection?.current()) run(selection);
      else clear();
    };
    controls.append(button);
    return button;
  }
  const copy = action("Copy", "Copy selected code", ({file, raw}) => file.copy(raw));
  action("Transfer", "Add selected code to an agent draft", ({file, raw, location, current}) => {
    const source = file.source();
    if (!source) return;
    window.wincmuxTerminalCopy.chooseTarget({
      fields: [...source.fields, ["File", file.path], ["Source lines", location]],
      targets: source.targets,
      async select(row, pending) {
        if (!current()) return;
        const input = await source.select(row, () => pending() && current());
        if (current()) return input;
      }
    }, raw, file.copy);
  });

  function clear() {
    selection = null;
    controls.hidden = true;
  }
  document.addEventListener("selectionchange", () => {
    if (controls.contains(document.activeElement) && window.getSelection()?.isCollapsed) return;
    selection = read();
    const parent = bar.hidden ? document.getElementById("markdownToggle")?.parentElement : bar;
    if (selection && parent && controls.parentElement !== parent) parent.append(controls);
    controls.hidden = !selection;
  }, {signal:events.signal});
  document.addEventListener("keydown", event => {
    if (event.key !== "Tab" || event.shiftKey || !selection || !selection.current() ||
        !(area.contains(event.target) || event.target === document.body)) return;
    event.preventDefault();
    copy.focus();
  }, {signal:events.signal});
  controls.addEventListener("focusout", event => {
    if (!controls.contains(event.relatedTarget) && window.getSelection()?.isCollapsed) clear();
  });
  return () => { events.abort(); controls.remove(); };
};
