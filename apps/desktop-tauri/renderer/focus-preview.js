"use strict";
// File preview and plain-text editor for workspace focus windows.
// File contents only reach the page as text nodes, data: images or a blob: PDF, never as markup.
(() => {
  const BLOCK_LINES = 200;
  const MAX_BLOCK_TOKENS = 20_000; // minified lines stay plain instead of freezing the window
  const CONFLICT = "File changed on disk. Reopen it before saving.";
  const loads = new Map();

  function load(tag, url, ready) {
    if (ready?.()) return Promise.resolve();
    if (!loads.has(url)) {
      loads.set(url, new Promise((resolve, reject) => {
        const node = document.createElement(tag);
        node.onload = resolve;
        node.onerror = () => {
          node.remove();
          loads.delete(url); // the next file retries
          reject(new Error("Preview component unavailable"));
        };
        if (tag === "link") { node.rel = "stylesheet"; node.href = url; } else node.src = url;
        document.head.append(node);
      }));
    }
    return loads.get(url);
  }
  async function loadHighlighter() {
    await Promise.all([
      load("link", "./vendor/highlight/github-dark.min.css"),
      load("script", "./vendor/highlight/languages-list.js", () => window.wincmuxHighlightLanguages)
    ]);
    await load("script", "./viewer-highlighter.js", () => window.wincmuxViewerHighlighter);
    return window.wincmuxViewerHighlighter;
  }
  async function loadMedia() {
    await Promise.all([
      load("link", "./viewer-image.css"),
      load("script", "./viewer-media.js", () => window.wincmuxViewerMedia)
    ]);
    return window.wincmuxViewerMedia;
  }
  async function loadMarkdown() {
    await load("script", "./viewer-markdown.js", () => window.wincmuxViewerMarkdown);
    return window.wincmuxViewerMarkdown;
  }
  const hasEditor = () => typeof window.wincmuxCreateEditor === "function";
  async function loadEditor() {
    const url = "./vendor/focus-editor.js";
    await load("script", url, hasEditor);
    if (hasEditor()) return;
    loads.delete(url); // loaded without defining the factory: the next edit retries
    throw Error("Editor unavailable");
  }

  const withoutBom = text => text.startsWith("\uFEFF") ? text.slice(1) : text;
  // A textarea only holds LF, so this is also what an unedited textarea returns.
  const normalize = text => withoutBom(text).replace(/\r\n?/g, "\n");

  // Put back the BOM and line endings the textarea dropped. In files with mixed endings,
  // unchanged lines keep their own ending and edited lines use the most common one.
  function restoreFormat(original, edited) {
    const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
    const source = withoutBom(original);
    const endings = source.match(/\r\n|\r|\n/g) || [];
    const counts = new Map();
    for (const ending of endings) counts.set(ending, (counts.get(ending) || 0) + 1);
    const common = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "\n";
    if (counts.size < 2) return bom + edited.replaceAll("\n", common);
    const before = source.split(/\r\n|\r|\n/);
    const after = edited.split("\n");
    const shortest = Math.min(before.length, after.length);
    let head = 0, tail = 0;
    while (head < shortest && before[head] === after[head]) head += 1;
    while (tail < shortest - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
    const shift = before.length - after.length;
    return bom + after.map((line, index) => {
      if (index === after.length - 1) return line;
      const kept = index < head ? endings[index] : index >= after.length - tail ? endings[index + shift] : null;
      return line + (kept ?? common);
    }).join("");
  }

  function diffLines(lines) {
    let hunk = false;
    return lines.map(line => {
      if (line.startsWith("diff ")) hunk = false;
      if (line.startsWith("@@")) { hunk = true; return "fp-hunk"; }
      if (!hunk) return "fp-meta";
      return line.startsWith("+") ? "fp-add" : line.startsWith("-") ? "fp-del" : "";
    });
  }

  const formatSize = bytes => !Number.isFinite(bytes) ? "" : bytes < 1024 ? `${bytes} B`
    : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

  // `attach` is part of the shared contract, but the explorer toolbar already has that button.
  window.createFocusPreview = ({ request, t = text => text, onExit, selectionSource }) => {
    let current = null;

    function make(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }
    // The host marks this area as untranslated content, so labels follow language changes here.
    function label(view, node, key) {
      view.labels.set(node, key);
      node.textContent = key ? t(key) : "";
    }
    function button(view, key, run) {
      const node = make("button");
      node.type = "button";
      node.onclick = run;
      label(view, node, key);
      return node;
    }
    function status(view, key, error = false) {
      view.status.classList.toggle("fp-error", error);
      label(view, view.status, key);
    }
    const dirty = view => Boolean(view?.editor?.changed);
    function destroyEditor(view) {
      closeConflict(view);
      view.editorNode = null;
      const editor = view.editor;
      view.editor = null;
      view.loading = false;
      editor?.destroy();
    }

    function clearBody(view) {
      view.releaseSelection?.();
      view.releaseSelection = null;
      view.observer?.disconnect();
      view.observer = null;
      for (const node of view.labels.keys()) if (view.body.contains(node)) view.labels.delete(node);
      view.body.replaceChildren();
    }
    function message(view, key, error = false) {
      clearBody(view);
      const node = make("p", error ? "fp-message fp-error" : "fp-message");
      label(view, node, key);
      if (error) node.role = "alert";
      view.body.append(node);
    }

    // Plain text appears at once. Each block is colored when it comes near the visible area.
    function bindSelection(view, lines) {
      if (!selectionSource) return;
      view.releaseSelection = window.wincmuxViewerSelection(view.body, () => ({
        path:view.path, lines, source:selectionSource, copy:text=>copyText(view,text),
        current:()=>view===current && view.root.isConnected && !view.editor
      }), view.root.querySelector(".fp-bar"));
    }
    function showCode(view, text, isDiff = false) {
      clearBody(view);
      const lines = text.split("\n");
      const scroller = make("div", "fp-code");
      scroller.tabIndex = 0;
      scroller.role = "region";
      scroller.setAttribute("aria-label", view.path);
      const blocks = new Map();
      for (let start = 0; start < lines.length; start += BLOCK_LINES) {
        const part = lines.slice(start, start + BLOCK_LINES);
        const row = make("div", "fp-block");
        if (!isDiff) {
          const numbers = make("span", "fp-numbers", part.map((_, index) => start + index + 1).join("\n"));
          numbers.setAttribute("aria-hidden", "true");
          row.append(numbers);
        }
        const code = make("code", "", part.join("\n"));
        row.append(code);
        scroller.append(row);
        blocks.set(row, { start, count: part.length, code });
      }
      scroller.style.setProperty("--fp-digits", String(lines.length).length);
      view.body.append(scroller);
      if (!isDiff) bindSelection(view, [...blocks.values()].map(({start,code}) =>
        ({line:start+1, code, text:code.textContent})));

      const color = tokens => {
        view.observer = new IntersectionObserver(entries => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            view.observer?.unobserve(entry.target);
            const block = blocks.get(entry.target);
            const part = tokens.slice(block.start, block.start + block.count);
            if (part.reduce((total, line) => total + line.length, 0) > MAX_BLOCK_TOKENS) continue;
            const fragment = document.createDocumentFragment();
            part.forEach((line, index) => {
              if (index) fragment.append("\n");
              for (const token of line) {
                fragment.append(token.classes.length ? make("span", token.classes.join(" "), token.text) : token.text);
              }
            });
            block.code.replaceChildren(fragment);
          }
        }, { root: scroller, rootMargin: "400px" });
        for (const row of blocks.keys()) view.observer.observe(row);
      };
      if (isDiff) {
        const classes = diffLines(lines);
        color(lines.map((line, index) => [{ text: line, classes: classes[index] ? [classes[index]] : [] }]));
        return;
      }
      loadHighlighter().then(tool => tool.highlight(text, view.path)).then(result => {
        if (view === current && scroller.isConnected && result.lines?.length === lines.length) color(result.lines);
      }).catch(error => console.warn("Syntax highlighting", error)); // the plain text stays readable
    }

    async function showMarkdown(view) {
      message(view, "Loading…");
      const ticket = ++view.ticket;
      const active = () => view === current && ticket === view.ticket;
      try {
        const tool = await loadMarkdown();
        if (!active()) return;
        clearBody(view);
        const area = make("div", "fp-document");
        area.tabIndex = 0;
        tool.render(area, view.baseline);
        // A focus window must not navigate or open pages, so links copy their address.
        for (const link of area.querySelectorAll("a")) {
          const address = link.href;
          const copy = make("button", "fp-link", link.textContent);
          copy.type = "button";
          copy.title = address;
          copy.onclick = () => navigator.clipboard.writeText(address).then(
            () => status(view, "Link copied"), () => status(view, "Could not copy the link.", true));
          link.replaceWith(copy);
        }
        view.body.append(area);
        bindSelection(view, []);
      } catch (error) {
        if (!active()) return;
        console.warn("Markdown preview", error);
        view.source = true;
        showText(view);
      }
    }

    async function showMedia(view, pdf) {
      message(view, "Loading…");
      try {
        const url = view.result.dataUrl;
        if (typeof url !== "string" || !(pdf ? /^data:application\/pdf[;,]/i : /^data:image\//i).test(url)) throw Error("Invalid preview data");
        const tool = await loadMedia();
        if (view !== current) return;
        clearBody(view);
        if (pdf) {
          tool.pdf(view.body, url);
          view.body.querySelector("iframe").title = t("PDF preview");
        } else tool.image(view.body, url, view.path);
      } catch (error) {
        if (view !== current) return;
        console.warn("File preview", error);
        message(view, "This file could not be previewed.", true);
      }
    }

    function showText(view) {
      view.ticket += 1;
      const { edit, mode, save, cancel } = view;
      save.hidden = cancel.hidden = true;
      edit.hidden = !view.editable;
      mode.hidden = !view.markdown;
      label(view, mode, view.source ? "Document view" : "Source view");
      if (view.markdown && !view.source) void showMarkdown(view);
      else showCode(view, view.baseline);
    }

    function sync(view, changed = dirty(view)) {
      view.save.disabled = !changed || view.saving || !!view.conflict;
      view.cancel.disabled = view.saving;
      label(view, view.cancel, changed ? "Discard changes" : "Close editor");
      if (view.editor) view.editor.readOnly = view.saving;
    }
    function edited(view, editor) {
      if (view !== current || !editor || view.editor !== editor) return;
      const changed = dirty(view);
      if (!view.conflict) status(view, changed ? "Unsaved changes" : "");
      sync(view, changed);
    }
    function textEditor(view) {
      const area = make("textarea", "fp-editor");
      area.value = view.baseline;
      let saved = area.value;
      area.wrap = "off";
      area.spellcheck = false;
      area.autocapitalize = "off";
      area.setAttribute("autocomplete", "off");
      area.setAttribute("aria-label", view.path);
      view.body.append(area);
      area.setSelectionRange(0, 0);
      const editor = {
        get value() { return area.value; },
        get changed() { return area.value !== saved; },
        markSaved(baseline = area.value) { saved = baseline; },
        get scrollTop() { return area.scrollTop; },
        set readOnly(value) { area.readOnly = value; },
        focus: () => area.focus({ preventScroll: true }),
        destroy: () => area.remove()
      };
      area.oninput = () => edited(view, editor);
      return { editor, area };
    }
    function mount(view) {
      const top = view.body.querySelector(".fp-code")?.scrollTop || 0;
      // A slow load must not pull focus away from a terminal or the message box.
      const focus = !view.loading || document.activeElement === document.body || view.root.contains(document.activeElement);
      view.loading = false;
      clearBody(view);
      let editor, area;
      if (hasEditor()) {
        const parent = make("div", "fp-editor-host");
        view.body.append(parent);
        try {
          editor = window.wincmuxCreateEditor({
            parent, value: view.baseline, path: view.path, scrollTop: top,
            language: (window.wincmuxI18n?.language || document.documentElement.lang) === "ko" ? "ko" : "en",
            onChange: () => edited(view, editor)
          });
        } catch (error) {
          console.warn("File editor", error);
          parent.remove();
        }
      }
      if (!editor) ({ editor, area } = textEditor(view));
      view.editor = editor;
      view.editorNode = view.body.firstElementChild;
      view.save.hidden = false;
      status(view, "");
      sync(view, false);
      if (focus) editor.focus();
      if (area) area.scrollTop = top;
    }
    function startEdit(view) {
      const ticket = ++view.ticket;
      view.edit.hidden = view.mode.hidden = true;
      view.cancel.hidden = view.cancel.disabled = false;
      label(view, view.cancel, "Close editor");
      if (hasEditor()) return mount(view);
      view.loading = true;
      status(view, "Loading…");
      view.cancel.focus({ preventScroll: true });
      // The preview stays visible; mount falls back to the textarea when the bundle is missing.
      loadEditor().catch(error => console.warn("File editor", error)).then(() => {
        if (view === current && ticket === view.ticket) mount(view);
      });
    }
    function stopEdit(view) {
      if (view.saving) return;
      if (onExit) return onExit(dirty(view));
      const top = view.editor ? view.editor.scrollTop : view.body.querySelector(".fp-code")?.scrollTop || 0;
      const discarded = dirty(view);
      // Leaving a conflicted draft shows what is on disk now, when it has already arrived.
      if (view.conflict?.latest) adopt(view, view.conflict.latest);
      destroyEditor(view);
      showText(view);
      status(view, discarded ? "Changes discarded" : "");
      const code = view.body.querySelector(".fp-code");
      if (code) code.scrollTop = top;
      view.edit.focus({ preventScroll: true });
    }
    async function save(view) {
      if (view.saving || !view.editor || view.conflict) return;
      if (!dirty(view)) {
        if (view.labels.get(view.status) === "Unsaved changes") status(view, "");
        sync(view, false);
        return;
      }
      const value = view.editor.value;
      const text = restoreFormat(view.text, value);
      let conflicted = false;
      closeConflict(view);
      view.saving = true;
      status(view, "Saving…");
      sync(view);
      try {
        const reply = await request({ op: "save", path: view.path, original: view.text, text });
        if (reply?.ok !== true) throw Error(reply?.error || "Could not save the file.");
        view.text = text;
        view.baseline = value;
        view.editor.markSaved();
        view.size.textContent = formatSize(new TextEncoder().encode(text).length);
        status(view, "Saved");
      } catch (error) {
        const reason = String(error?.message ?? error);
        conflicted = reason === CONFLICT || reason === t(CONFLICT); // the host may translate errors
        status(view, conflicted ? "File changed. Compare before saving." : reason, true);
      } finally {
        view.saving = false;
        sync(view);
        if (view === current && document.activeElement === document.body) view.editor?.focus({ preventScroll: true });
      }
      // Started after saving ends, so cancelling stays available while the latest content loads.
      if (conflicted && view === current && view.editor) openConflict(view);
    }

    function adopt(view, latest) {
      view.text = latest.text;
      view.baseline = normalize(latest.text);
      view.size.textContent = formatSize(new TextEncoder().encode(latest.text).length);
    }
    function forget(view, root) {
      for (const node of view.labels.keys()) if (root.contains(node)) view.labels.delete(node);
    }
    function copyText(view, text) {
      const failed = () => status(view, "Could not copy the text.", true);
      if (!navigator.clipboard) return failed();
      navigator.clipboard.writeText(text).then(() => status(view, "Copied"), failed);
    }
    function closeReview(view) {
      const conflict = view.conflict;
      if (!conflict?.review) return;
      forget(view, conflict.review);
      conflict.review.remove();
      conflict.review = null;
      if (view.editorNode) view.editorNode.inert = false;
      label(view, conflict.compare, "Compare changes");
    }
    function closeConflict(view) {
      const conflict = view.conflict;
      if (!conflict) return;
      closeReview(view);
      forget(view, conflict.box);
      conflict.box.remove();
      view.conflict = null;
    }
    function openConflict(view) {
      closeConflict(view);
      const box = make("div", "fp-conflict");
      const conflict = view.conflict = { box, latest: null, review: null, tab: "changes", ticket: 0 };
      sync(view);
      conflict.note = make("span", "fp-conflict-note");
      conflict.note.role = "status";
      conflict.compare = button(view, "Compare changes", () => {
        if (conflict.review) {
          closeReview(view);
          view.editor?.focus({ preventScroll: true });
        } else showReview(view);
      });
      conflict.copyDraft = button(view, "Copy draft", () => copyText(view, view.editor.value));
      conflict.copyLatest = button(view, "Copy latest", () => copyText(view, conflict.latest.text));
      conflict.reload = button(view, "Reload latest", () => void loadLatest(view, conflict));
      conflict.rebase = button(view, "Continue from latest", () => rebase(view));
      box.append(conflict.note, conflict.compare, conflict.copyDraft, conflict.copyLatest, conflict.reload, conflict.rebase);
      view.root.insertBefore(box, view.body);
      void loadLatest(view, conflict);
    }
    async function loadLatest(view, conflict) {
      const ticket = ++conflict.ticket;
      const active = () => view === current && view.conflict === conflict && ticket === conflict.ticket;
      closeReview(view);
      conflict.latest = null;
      for (const node of [conflict.compare, conflict.copyLatest, conflict.rebase]) node.hidden = true;
      conflict.reload.disabled = true;
      label(view, conflict.note, "Loading the latest content…");
      let note;
      try {
        const result = await request({ op: "preview", path: view.path });
        if (!active()) return;
        if (result?.kind === "text" && typeof result.text === "string" && !result.truncated && !result.binary) {
          conflict.latest = result;
          note = "Your draft is kept. Continuing from latest lets the next save replace that content with your draft.";
        } else note = "The latest content cannot be compared. Your draft is kept.";
      } catch (error) {
        if (!active()) return;
        console.warn("Latest file content", error);
        note = "Could not load the latest content. Your draft is kept.";
      }
      conflict.reload.disabled = false;
      for (const node of [conflict.compare, conflict.copyLatest, conflict.rebase]) node.hidden = !conflict.latest;
      label(view, conflict.note, note);
    }
    // First differing line with a little context from both sides. Long lines are shortened here only.
    function showChanges(view, area, latest, draft) {
      const before = latest.split("\n"), after = draft.split("\n");
      const length = Math.max(before.length, after.length);
      let first = 0;
      while (first < length && before[first] === after[first]) first += 1;
      if (first === length) {
        const note = make("p", "fp-message");
        const sameBytes = restoreFormat(view.conflict.latest.text, draft) === view.conflict.latest.text;
        label(view, note, sameBytes ? "Your draft matches the latest content."
          : "Only line endings or the BOM differ.");
        area.append(note);
        return;
      }
      const heading = make("p", "fp-message");
      const title = make("span");
      label(view, title, "First changed line");
      heading.append(title, ` ${first + 1}`);
      area.append(heading);
      for (const [key, lines] of [["Latest content", before], ["My draft", after]]) {
        const name = make("strong");
        label(view, name, key);
        const code = make("pre", "fp-excerpt");
        for (let index = Math.max(0, first - 2); index < Math.min(lines.length, first + 6); index += 1) {
          const line = lines[index].length > 400 ? `${lines[index].slice(0, 400)}…` : lines[index];
          code.append(make("span", index === first ? "fp-changed" : "", `${index + 1}  ${line}\n`));
        }
        if (first >= lines.length) {
          const end = make("span", "fp-changed");
          label(view, end, "No line here (end of file)");
          code.append(end);
        }
        area.append(name, code);
      }
    }
    function showReview(view) {
      const conflict = view.conflict;
      if (!conflict?.latest) return;
      closeReview(view);
      const latest = normalize(conflict.latest.text), draft = view.editor.value;
      const review = conflict.review = make("div", "fp-review");
      review.role = "region";
      review.setAttribute("aria-label", view.path);
      const tabs = make("div", "fp-review-tabs");
      const area = make("div", "fp-review-area");
      const buttons = new Map();
      const select = key => {
        conflict.tab = key;
        for (const [name, node] of buttons) node.setAttribute("aria-pressed", String(name === key));
        forget(view, area);
        area.replaceChildren();
        if (key === "changes") return showChanges(view, area, latest, draft);
        const text = make("textarea", "fp-review-text");
        text.readOnly = true;
        text.wrap = "off";
        text.spellcheck = false;
        text.value = key === "latest" ? latest : draft;
        text.setAttribute("aria-label", t(key === "latest" ? "Latest content" : "My draft"));
        area.append(text);
      };
      for (const [name, key] of [["changes", "First change"],["latest", "Latest content"], ["draft", "My draft"]]) {
        const node = button(view, key, () => select(name));
        buttons.set(name, node);
        tabs.append(node);
      }
      review.append(tabs, area);
      view.editorNode.inert = true; // the draft stays mounted underneath with its history and scroll
      view.body.append(review);
      label(view, conflict.compare, "Back to draft");
      select(conflict.tab);
      buttons.get(conflict.tab).focus({ preventScroll: true });
    }
    function rebase(view) {
      const latest = view.conflict?.latest;
      if (!latest || view.saving || !view.editor) return;
      adopt(view, latest);
      view.editor.markSaved(view.baseline);
      closeConflict(view);
      status(view, "Draft kept. The next save checks against the latest content.");
      sync(view);
      view.editor.focus({ preventScroll: true });
    }

    function canClose() {
      const view = current;
      if (!view || !view.saving && !dirty(view)) return true;
      if (!view.saving) {
        status(view, "Unsaved changes. Save or discard them first.", true);
        closeReview(view);
        view.editor.focus({ preventScroll: true });
      }
      return false;
    }
    function relabel() {
      if (current) for (const [node, key] of current.labels) node.textContent = key ? t(key) : "";
    }
    function dispose() {
      const view = current;
      if (!view) return;
      current = null;
      window.removeEventListener("wincmux:languagechange", relabel);
      destroyEditor(view);
      clearBody(view); // the media viewer releases its blob URL when the frame leaves this element
      view.root.remove();
      view.labels.clear();
      view.result = null;
      view.text = view.baseline = "";
    }

    // Returns false and keeps the open file when it still has unsaved changes.
    function open(container, path, result, editImmediately = false) {
      if (!canClose()) return false;
      dispose();
      const hasText = typeof result?.text === "string";
      const view = current = {
        path: String(path ?? ""), result: result || {}, labels: new Map(), ticket: 0, saving: false, source: false,
        text: hasText ? result.text : "", baseline: hasText ? normalize(result.text) : "", editor: null, observer: null,
        loading: false, conflict: null, editorNode: null,
        // Cut-off text must never replace the whole file.
        editable: result?.kind === "text" && hasText && !result.truncated
      };
      view.markdown = result?.kind === "text" && /\.(?:md|markdown|mdx)$/i.test(view.path);
      view.root = make("section", "focus-preview");
      view.root.setAttribute("data-i18n-ignore", "");
      view.status = make("span", "fp-status");
      view.status.role = "status";
      view.size = make("span", "fp-size", formatSize(result?.size));
      view.mode = button(view, "Source view", () => { view.source = !view.source; showText(view); });
      view.edit = button(view, "Edit", () => startEdit(view));
      view.save = button(view, "Save", () => void save(view));
      view.save.classList.add("fp-primary");
      view.save.title = "Ctrl+S";
      view.cancel = button(view, "Close editor", () => stopEdit(view));
      for (const node of [view.mode, view.edit, view.save, view.cancel]) node.hidden = true;
      const bar = make("div", "fp-bar");
      bar.append(view.size, view.status, view.mode, view.edit, view.save, view.cancel);
      view.body = make("div", "fp-body");
      view.root.append(bar, view.body);
      view.root.addEventListener("keydown", event => {
        const composing = event.isComposing || event.keyCode === 229;
        // The explorer would leave the file on an IME Escape, or on the editor's own Alt+Arrow commands.
        if (view.editor && (composing || event.altKey && event.key?.startsWith("Arrow") && event.target.closest(".fp-editor-host"))) {
          event.stopPropagation();
        }
        if (view.conflict?.review && !composing && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeReview(view);
          view.editor?.focus({ preventScroll: true });
          return;
        }
        if (!(view.editor || view.loading) || !event.ctrlKey || event.altKey || event.shiftKey || event.code !== "KeyS") return;
        event.preventDefault();
        event.stopPropagation();
        if (view.editor && !composing) void save(view);
      });
      container.append(view.root);
      window.addEventListener("wincmux:languagechange", relabel);

      const kind = result?.kind;
      if (editImmediately && view.editable) {
        startEdit(view);
        return true;
      }
      if (kind === "image" || kind === "pdf") void showMedia(view, kind === "pdf");
      else if (kind === "large") message(view, "File is too large to preview.");
      else if (!hasText) message(view, "Text preview unavailable");
      else if (kind === "diff") {
        if (view.baseline.trim()) showCode(view, view.baseline, true);
        else message(view, "No changes");
      } else {
        showText(view);
        if (!view.editable) status(view, "Read only");
      }
      return true;
    }
    return { open, canClose, dispose };
  };
})();
