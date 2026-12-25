"use strict";

function searchRuntime(root, home) {
  const path = require("node:path");
  const { spawnSync } = require("node:child_process");
  const deadline = Date.now() + 50000;
  function inside(dir) {
    const relative = path.relative(root, dir);
    return !relative || (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..");
  }
  if (inside(home)) throw Error("Select a project folder, not a drive or home directory.");
  const dirs = (process.env.PATH || "").split(path.delimiter)
    .filter(dir => path.isAbsolute(dir) && !inside(dir));
  const env = { ...process.env, PATH: dirs.join(path.delimiter), NO_COLOR: "1", CI: "1" };
  // The parent Git repository may ignore the entire selected workspace.
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
  env.GIT_CEILING_DIRECTORIES = path.dirname(root);

  function run(argv, args, cwd = root, extraEnv = {}) {
    const timeout = deadline - Date.now();
    if (timeout < 1) throw Error("Search command timed out.");
    const result = spawnSync(argv[0], [...argv.slice(1), ...args], {
      cwd, windowsHide: true, timeout, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024,
      encoding: "utf8", env: { ...env, ...extraEnv }
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const detail = args[0] === "install" ?
        result.stderr.match(/(?:code|error) [A-Z_0-9]+/i)?.[0] || "Check package manager and network" :
        (result.stderr || result.stdout).slice(-320);
      throw Error(args[0] + " failed (" + result.status + "). " + detail);
    }
    return result.stdout.trim();
  }
  return { root, home, dirs, inside, run };
}
