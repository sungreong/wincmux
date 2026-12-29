import fs from "node:fs";
import vm from "node:vm";

const rendererDir = new URL("../renderer/", import.meta.url);
const orderedFiles = [
  "focus-explorer.js",
  "focus-preview.js",
  "viewer-editor.js",
  "focus-host.js",
  "focus-local.js",
  "focus-remote.js",
  "focus-history.js",
  "focus-comparison.js",
  "focus.js",
  "focus-board.js",
  "focus-actions.js",
  "team-inventory.js",
  "team-view.js",
  "team-timeline.js",
  "pane-overview.js",
  "terminal-management.js",
  "pane-arrangement.js",
  "tauri-adapter.js",
  "terminal-links.js",
  "error-notifications.js",
  "composer-queue.js",
  "remote-agent-composer.js",
  "conversation-panes.js",
  "conversation-controls.js",
  "performance.js",
  "terminal-defaults.js",
  "notification-panel.js",
  "hidden-terminal-picker.js",
  "notification-groups.js",
  "notice-model.js",
  "notice-summary.js",
  "notification-timeline.js",
  "remote-workspace-alerts.js",
  "ui-toast.js",
  "workspace-skill-groups.js",
  "workspace-skill-picker.js",
  "workspace-skills.js",
  "agent-command-input.js",
  "agent-command-manager.js",
  "terminal-renderer.js",
  "quick-requests.js",
  "input-placement.js",
  "floating-input.js",
  "settings-navigation.js",
  "voice-input.js",
  "voice-settings.js",
  "performance-settings.js",
  "workspace-appearance.js",
  "codegraph.js",
  "group-status.js",
  "terminal-scroll-jump.js",
  "remote-terminal-clipboard.js",
  "remote-shell-composer.js",
  "input-history-output.js",
  "input-history-jump.js",
  "input-history.js",
  "remote-conversations.js",
  "workspace-folder-groups.js",
  "renderer.shared.js",
  "renderer.hook-registration.js",
  "account-profiles.js",
  "account-local.js",
  "renderer.launchers.js",
  "renderer.layout.js",
  "pane-icons.js",
  "workspace-marks.js",
  "pane-header-actions.js",
  "workspace-images.js",
  "image-markup.js",
  "image-size.js",
  "input-assets.js",
  "remote-input-assets.js",
  "renderer.panes.js",
  "viewer-media.js",
  "viewer-data.js",
  "viewer-extension-filter.js",
  "viewer-folder-picker.js",
  "viewer-hidden-folders.js",
  "viewer-markdown.js",
  "viewer-popovers.js",
  "viewer-find.js",
  "viewer-highlighter.js",
  "renderer.workspace-viewer.js",
  "tauri-output.js",
  "renderer.reminders.js",
  "renderer.followups.js",
  "renderer.conversations.js",
  "quick-presets.js",
  "remote-quick.js",
  "renderer.quickcmd.js",
  "renderer.hidden.js",
  "renderer.mcp.js",
  "renderer.js",
  "remote-directory.js",
  "remote-folders.js",
  "remote-folder-list.js",
  "ssh-workspace.js"
];
const MAX_RENDERER_LINES = 800;

function readFile(name) {
  const fullPath = new URL(name, rendererDir);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing renderer file: ${name}`);
  }
  return fs.readFileSync(fullPath, "utf8");
}

let hasFailure = false;
const sources = new Map();

for (const name of orderedFiles) {
  const source = readFile(name);
  sources.set(name, source);
  const lineCount = source.split(/\r?\n/).length;
  if (lineCount > MAX_RENDERER_LINES) {
    console.warn(`[warn] line count: ${name} -> ${lineCount} (limit=${MAX_RENDERER_LINES})`);
  } else {
    console.log(`[ok] line count: ${name} (${lineCount})`);
  }
  try {
    new vm.Script(source, { filename: name });
    console.log(`[ok] syntax: ${name}`);
  } catch (err) {
    hasFailure = true;
    console.error(`[fail] syntax: ${name}`);
    console.error(err instanceof Error ? err.message : String(err));
  }
}

try {
  const combinedSource = orderedFiles.map((name) => sources.get(name) ?? "").join("\n;\n");
  new vm.Script(combinedSource, { filename: "renderer.global-scope.check.js" });
  console.log("[ok] combined global scope parse");
} catch (err) {
  hasFailure = true;
  console.error("[fail] combined global scope parse");
  console.error(err instanceof Error ? err.message : String(err));
}

const criticalGlobalConsts = [
  "QUICK_PARAM_HINTS"
];

for (const constName of criticalGlobalConsts) {
  const hits = [];
  const pattern = new RegExp(`\\bconst\\s+${constName}\\b`, "g");
  for (const [name, source] of sources.entries()) {
    if (pattern.test(source)) {
      hits.push(name);
    }
  }
  if (hits.length > 1) {
    hasFailure = true;
    console.error(`[fail] duplicate critical const: ${constName}`);
    console.error(`  found in: ${hits.join(", ")}`);
  } else if (hits.length === 1) {
    console.log(`[ok] unique critical const: ${constName}`);
  } else {
    hasFailure = true;
    console.error(`[fail] missing critical const: ${constName}`);
  }
}

if (hasFailure) {
  process.exitCode = 1;
} else {
  console.log("Renderer syntax checks passed.");
}
