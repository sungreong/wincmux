"use strict";

// The desktop host sends these bundled functions over stdin in every environment.
try {
  const request = JSON.parse(Buffer.from(process.argv[2], "base64").toString());
  const path = require("node:path");
  const root = require("node:fs").realpathSync(process.cwd());
  if (request.expectedRoot && request.expectedRoot !== root) {
    throw Error("Workspace folder changed. Recheck status.");
  }
  const data = process.env.WINCMUX_TAURI_DATA_DIR || path.join(require("node:os").homedir(), ".wincmux");
  const runtime = searchRuntime(root, path.join(data, "codegraph"));
  const store = workspaceStore(runtime.home, root, request.workspace_id);
  const result = executeSearch(request, store, codeGraphAdapter(runtime));
  console.log(JSON.stringify(result));
} catch (error) {
  console.log(JSON.stringify({ error: error.message.slice(0, 500) }));
}
