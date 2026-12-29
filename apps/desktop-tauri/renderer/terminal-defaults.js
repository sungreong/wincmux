"use strict";
const PANE_FONT_LIMITS = {
  default: Number(localStorage.getItem("wincmux.terminal.font_default") ?? 14),
  min: 6,
  max: 20,
  step: 1
};

function clampPaneFontSize(value) {
  return Math.max(PANE_FONT_LIMITS.min, Math.min(PANE_FONT_LIMITS.max, Number(value) || PANE_FONT_LIMITS.default));
}

const PANE_TERMINAL_FONT_FAMILY = '"D2Coding", "Sarasa Mono K", "Cascadia Mono", "Consolas", "GulimChe", "굴림체", "Noto Sans Mono CJK KR", "Malgun Gothic", monospace';

function terminalDefaults(fontSize = clampPaneFontSize(PANE_FONT_LIMITS.default)) {
  return {
    convertEol: false,
    cursorBlink: false,
    fontFamily: PANE_TERMINAL_FONT_FAMILY,
    fontSize,
    letterSpacing: 0,
    lineHeight: 1.28,
    scrollback: globalThis.wincmuxPerformance?.scrollback() ?? 5000,
    scrollOnUserInput: true,
    scrollSensitivity: 1,
    theme: {
      background: getComputedStyle(document.documentElement).getPropertyValue("--surface-terminal").trim(),
      foreground: getComputedStyle(document.documentElement).getPropertyValue("--text-primary").trim(),
      selectionBackground: getComputedStyle(document.documentElement).getPropertyValue("--surface-selected").trim()
    }
  };
}

function applyTerminalUnicodeWidth(term, mode = localStorage.getItem("wincmux.terminal.unicode_width") ?? "unicode11") {
  if (mode === "unicode11" && window.Unicode11Addon?.Unicode11Addon) {
    try {
      const unicode11Addon = new window.Unicode11Addon.Unicode11Addon();
      term.loadAddon(unicode11Addon);
      if (term.unicode?.activeVersion !== undefined) {
        term.unicode.activeVersion = "11";
      }
    } catch (err) {
      console.error("Terminal Unicode width initialization failed", err);
    }
  }
}
