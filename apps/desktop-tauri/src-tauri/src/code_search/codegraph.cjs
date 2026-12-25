"use strict";

function codeGraphAdapter(runtime) {
  const fs = require("node:fs");
  const path = require("node:path");
  const { root, home, dirs, inside } = runtime;
  const run = (bin, args, cwd) => runtime.run(bin, args, cwd, { CODEGRAPH_NO_DOWNLOAD: "1" });
  const indexPath = path.join(root, ".codegraph");
  const db = path.join(indexPath, "codegraph.db");
  const pkg = "@colbymchenry/codegraph";
  const version = "0.9.9";
  const target = path.join(home, "cli-" + version);
  const entry = dir => path.join(dir, "node_modules", pkg, "npm-shim.js");
  const win = process.platform === "win32";
  let bin;

  // Match the pinned Windows npm launcher without starting an extra Node process
  // for each status, sync and query. Other versions/layouts keep their own shim.
  function launcher(command) {
    if (!win || command?.length !== 2) return command;
    const dir = path.dirname(command[1]);
    const platform = pkg + "-win32-" + process.arch;
    const matches = (folder, name) => {
      const meta = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
      return meta.name === name && meta.version === version;
    };
    try {
      if (!matches(dir, pkg)) return command;
      const bundle = [path.join(dir, "node_modules", platform), dir + "-win32-" + process.arch]
        .find(folder => fs.existsSync(folder));
      if (!bundle || !matches(bundle, platform)) return command;
      const node = path.join(bundle, "node.exe");
      const app = path.join(bundle, "lib/dist/bin/codegraph.js");
      if (![node, app].some(file => inside(fs.realpathSync(file)))) return [node, "--liftoff-only", app];
    } catch { /* Nonstandard package or missing optional dependency. */ }
    return command;
  }

  function locate() {
    if (fs.existsSync(entry(target))) return [process.execPath, entry(target)];
    for (const dir of dirs) {
      if (win && fs.existsSync(entry(dir)) && !inside(fs.realpathSync(entry(dir)))) {
        return [process.execPath, entry(dir)];
      }
      const file = path.join(dir, win ? "codegraph.exe" : "codegraph");
      if (fs.existsSync(file) && !inside(fs.realpathSync(file))) return [file];
    }
  }

  function installer() {
    if (!win) {
      const dir = dirs.find(d => fs.existsSync(path.join(d, "npm")));
      if (dir) return [path.join(dir, "npm")];
    }
    for (const dir of [path.dirname(process.execPath), ...dirs]) {
      const file = path.join(dir, "node_modules/npm/bin/npm-cli.js");
      if (fs.existsSync(file)) return [process.execPath, file];
    }
  }

  function check(command) {
    const value = run(command, ["--version"], home);
    if (!/^\d+\.\d+\.\d+/.test(value) || !run(command, ["status", "--help"], home).includes("--json")) {
      throw Error("Incompatible CodeGraph CLI");
    }
    return value;
  }

  function checkIndex() {
    for (const file of [indexPath, db]) {
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw Error("Linked index paths are unsupported.");
      }
    }
    return fs.existsSync(db);
  }

  const npm = installer();
  const supported = ["x64", "arm64"].includes(process.arch) &&
    ["darwin", "linux", "win32"].includes(process.platform);
  function probe({ searchOnly = false } = {}) {
    const command = locate();
    bin = launcher(command);
    // The mandatory status --json call below validates the project before sync.
    // Search never displays a version or installation plan.
    if (searchOnly) return { available: !!bin, indexed: checkIndex() };
    const file = command?.at(-1);
    const managed = file === entry(target);
    const info = {
      root, file, managed, indexPath, indexed: checkIndex(),
      platform: process.platform + " " + process.arch, node: process.version,
      npm: !!npm, package: pkg + "@" + version, target,
      runtime: "Node " + process.version + " · npm " + (npm ? "✓" : "—"),
      installPrompt: "Install for this user via npm?",
      prerequisite: !npm ? "Install Node.js and npm in this environment and check again." : null,
      canInstall: !!npm && supported && !managed
    };
    if (bin) {
      try { info.version = check(bin); }
      catch (error) { info.problem = error.message; }
    }
    if (!info.version && !supported) info.problem = "Unsupported CodeGraph platform.";
    return info;
  }

  function install() {
    if (fs.existsSync(entry(target))) return;
    if (!npm || !supported) throw Error("Check npm and platform compatibility.");
    const tmp = fs.mkdtempSync(path.join(home, "install-"));
    try {
      run(npm, ["install", "--prefix", tmp, "--ignore-scripts", "--no-audit", "--no-fund",
        "--include=optional", "--fetch-retries=1", pkg + "@" + version], tmp);
      if (check([process.execPath, entry(tmp)]) !== version) throw Error("Version mismatch");
      fs.writeFileSync(path.join(tmp, "owner.json"), JSON.stringify({ package: pkg, version }), { flag: "wx" });
      fs.renameSync(tmp, target);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  function remove() {
    if (!fs.lstatSync(target).isDirectory()) throw Error("Invalid installation directory.");
    const owner = JSON.parse(fs.readFileSync(path.join(target, "owner.json"), "utf8"));
    if (owner.package !== pkg || owner.version !== version) throw Error("Not a managed installation.");
    fs.rmSync(target, { recursive: true });
  }

  function status() {
    if (!checkIndex()) return null;
    const s = JSON.parse(run(bin, ["status", "--json"]));
    if (!s.initialized || s.worktreeMismatch || fs.realpathSync(s.projectPath) !== root) {
      throw Error("Index belongs to a different project or worktree.");
    }
    const { fileCount, nodeCount, edgeCount, dbSizeBytes, pendingChanges } = s;
    const counts = ["added", "modified", "removed"];
    const known = counts.every(key => Number.isSafeInteger(pendingChanges?.[key]) && pendingChanges[key] >= 0);
    return {
      fileCount, nodeCount, edgeCount, dbSizeBytes, identity: fs.statSync(db).birthtimeMs,
      pendingChanges: known ? Object.fromEntries(counts.map(key => [key, pendingChanges[key]])) : null
    };
  }

  function search(op, symbol, limit) {
    const flags = op === "impact" ? ["--depth", "1"] : ["--limit", String(limit)];
    const result = JSON.parse(run(bin, [op, symbol, "--json", ...flags]));
    return Array.isArray(result) ? result.slice(0, limit) : result;
  }
  return {
    probe, install, remove, status, search,
    preview(results) {
      const hit = results[0]?.node;
      return hit ? { name: hit.name, path: hit.filePath, line: hit.startLine } : null;
    },
    init: () => run(bin, ["init", "."]),
    sync: () => run(bin, ["sync", "--quiet"])
  };
}
