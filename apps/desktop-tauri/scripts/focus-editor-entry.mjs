// esbuild IIFE entry for vendor/focus-editor.js. Exposes window.wincmuxCreateEditor only;
// paths, saving and remote access stay with the host.
import { basicSetup } from "codemirror";
import { isolateHistory } from "@codemirror/commands";
import { EditorState, Compartment } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { search } from "@codemirror/search";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { oneDark } from "@codemirror/theme-one-dark";

const KO = {
  "Find": "찾기",
  "Replace": "바꾸기",
  "next": "다음",
  "previous": "이전",
  "all": "모두",
  "match case": "대소문자 구분",
  "regexp": "정규식",
  "by word": "단어 단위",
  "replace": "바꾸기",
  "replace all": "모두 바꾸기",
  "close": "닫기",
  "current match": "현재 일치",
  "on line": "줄",
  "replaced match on line $": "$번 줄의 일치 항목을 바꿨습니다",
  "replaced $ matches": "일치 항목 $개를 바꿨습니다",
  "Go to line": "줄로 이동",
  "go": "이동",
  "Folded lines": "접힌 줄",
  "Unfolded lines": "펼친 줄",
  "to": "~",
  "folded code": "접힌 코드",
  "unfold": "펼치기",
  "Fold line": "줄 접기",
  "Unfold line": "줄 펼치기",
  "Control character": "제어 문자",
  "Selection deleted": "선택 영역을 삭제했습니다"
};

function languageFor(path) {
  const ext = /\.([^./\\]+)$/.exec(String(path || ""))?.[1]?.toLowerCase() ?? "";
  if (["js", "mjs", "cjs", "jsx"].includes(ext)) return javascript({ jsx: ext === "jsx" });
  if (["ts", "mts", "cts", "tsx"].includes(ext)) return javascript({ typescript: true, jsx: ext === "tsx" });
  if (["json", "jsonc", "webmanifest"].includes(ext)) return json();
  if (["md", "markdown", "mdx"].includes(ext)) return markdown();
  return [];
}

function prefersDark() {
  const scheme = getComputedStyle(document.documentElement).colorScheme || "";
  const dark = /\bdark\b/.test(scheme), light = /\blight\b/.test(scheme);
  if (dark && !light) return true;
  if (light && !dark) return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
}

const frame = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--text-primary)",
    backgroundColor: "var(--surface-input, var(--surface-terminal))",
    fontSize: "13px"
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "Consolas, \"Malgun Gothic\", \"D2Coding\", monospace", lineHeight: "1.5", overflow: "auto" },
  ".cm-content": { caretColor: "var(--accent)" },
  ".cm-gutters": {
    backgroundColor: "var(--surface-panel)",
    color: "var(--text-secondary)",
    borderRight: "1px solid var(--border-default)"
  },
  ".cm-panels": { backgroundColor: "var(--surface-panel)", color: "var(--text-primary)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border-default)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border-default)" },
  ".cm-search": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px", padding: "4px 6px", fontFamily: "var(--font-ui)" },
  ".cm-search label": { display: "inline-flex", alignItems: "center", gap: "3px", whiteSpace: "nowrap" },
  ".cm-textfield": {
    minHeight: "28px", padding: "2px 6px", borderRadius: "4px", font: "inherit",
    color: "inherit", backgroundColor: "var(--surface-input, transparent)", border: "1px solid var(--border-default)"
  },
  ".cm-button": {
    minHeight: "28px", padding: "2px 8px", borderRadius: "4px", backgroundImage: "none", font: "inherit",
    color: "inherit", backgroundColor: "var(--surface-control)", border: "1px solid var(--border-default)"
  },
  ".cm-search [name=close]": { minWidth: "28px", minHeight: "28px", fontSize: "16px", color: "inherit" },
  ":is(.cm-textfield, .cm-button, .cm-search [name=close], .cm-search input[type=checkbox]):focus-visible": {
    outline: "var(--focus-ring, 2px solid var(--accent))", outlineOffset: "1px"
  }
});

window.wincmuxCreateEditor = ({ parent, value = "", path = "", onChange, language = "ko", scrollTop = 0 }) => {
  if (!parent) throw new Error("Editor parent is required.");
  const readOnly = new Compartment();
  const scheme = new Compartment();
  let checked = null, differs = false;
  let destroyed = false;

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: String(value ?? ""),
      extensions: [
        basicSetup,
        search({ top: true }),
        languageFor(path),
        frame,
        scheme.of(prefersDark() ? oneDark : []),
        readOnly.of(EditorState.readOnly.of(false)),
        EditorView.lineWrapping,
        EditorState.phrases.of(language === "ko" ? KO : {}),
        EditorView.contentAttributes.of({ "aria-label": path ? String(path) : (language === "ko" ? "파일 편집" : "Edit file"), spellcheck: "false" }),
        // Only the change flag is noted here; the document is converted to a string on demand.
        EditorView.updateListener.of(update => {
          if (update.docChanged && !destroyed) onChange?.();
        })
      ]
    })
  });
  let saved = view.state.doc;

  // Keys the editor already handled (search Esc, Alt+Arrow line moves, IME composition)
  // must not reach window shortcuts. Ctrl+S is never bound here, so it bubbles to the host.
  const guard = event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) event.stopPropagation();
  };
  view.dom.addEventListener("keydown", guard);

  let dark = prefersDark();
  const applyScheme = () => {
    const next = prefersDark();
    if (destroyed || next === dark) return;
    dark = next;
    view.dispatch({ effects: scheme.reconfigure(dark ? oneDark : []) });
  };
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  media?.addEventListener?.("change", applyScheme);
  const observer = new MutationObserver(applyScheme);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });

  const restoreScroll = () => {
    if (!destroyed && scrollTop > 0) view.scrollDOM.scrollTop = scrollTop;
  };
  restoreScroll();
  requestAnimationFrame(restoreScroll);

  return {
    get value() { return view.state.doc.toString(); },
    markSaved(baseline) {
      // Adjacent keystrokes on either side of a save must undo separately.
      view.dispatch({ annotations: isolateHistory.of("full") });
      saved = baseline === undefined ? view.state.doc : view.state.toText(baseline);
      checked = null;
    },
    set readOnly(flag) {
      if (destroyed || view.state.readOnly === flag) return;
      view.dispatch({ effects: readOnly.reconfigure([
        EditorState.readOnly.of(flag), EditorView.editable.of(!flag)
      ]) });
    },
    get readOnly() { return view.state.readOnly; },
    get scrollTop() { return destroyed ? 0 : view.scrollDOM.scrollTop; },
    get changed() {
      const doc = view.state.doc;
      if (doc !== checked) {
        checked = doc;
        differs = doc.length !== saved.length || !doc.eq(saved);
      }
      return differs;
    },
    focus() { if (!destroyed) view.focus(); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      view.dom.removeEventListener("keydown", guard);
      media?.removeEventListener?.("change", applyScheme);
      observer.disconnect();
      view.destroy();
    }
  };
};
