import { readFile, cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { builtinSkills } from "./builtin-skills.mjs";
import { build } from "esbuild";

const project = new URL("../", import.meta.url);
const renderer = new URL("renderer/", project);
const output = new URL("ui-dist/", project);
const dependencies = new URL("../../node_modules/", project);

await cp(renderer, output, { recursive: true });
await writeFile(new URL("builtin-skills.js", output),
  "window.wincmuxBuiltinSkills = " + JSON.stringify(await builtinSkills()) + ";\n");
const catalog = JSON.parse(await readFile(new URL("src-tauri/runtime/src/providers/catalog.json", project), "utf8"));
await writeFile(new URL("provider-catalog.js", output), `window.wincmuxProviders = ${JSON.stringify(catalog)};\n`);
await mkdir(new URL("vendor/", output), { recursive: true });
// The focus window loads this local bundle on the first edit only.
const editor = await build({
  absWorkingDir: fileURLToPath(new URL("../../", project)),
  entryPoints: [fileURLToPath(new URL("./focus-editor-entry.mjs", import.meta.url))],
  outfile: fileURLToPath(new URL("vendor/focus-editor.js", output)),
  bundle: true, format: "iife", minify: true, metafile: true, target: "es2022"
});
const bundled = new Set();
for (const input of Object.keys(editor.metafile.inputs)) {
  const pkg = input.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (pkg) bundled.add(pkg[1]);
}
const notices = [];
for (const name of [...bundled].sort()) {
  const license = await readFile(new URL(name + "/LICENSE", dependencies), "utf8");
  notices.push(name + "\n" + license);
}
await writeFile(new URL("vendor/focus-editor-LICENSE.txt", output), notices.join("\n\n"));
const highlightAssets = new URL("@highlightjs/cdn-assets/", dependencies);
await mkdir(new URL("vendor/highlight/", output), { recursive: true });
await cp(new URL("highlight.min.js", highlightAssets), new URL("vendor/highlight/highlight.min.js", output));
await cp(new URL("languages/", highlightAssets), new URL("vendor/highlight/languages/", output), { recursive: true });
const languages = (await readdir(new URL("languages/", highlightAssets)))
  .filter((name) => name.endsWith(".min.js"))
  .map((name) => name.slice(0, -7))
  .sort();
await writeFile(new URL("vendor/highlight/languages-list.js", output), `window.wincmuxHighlightLanguages=${JSON.stringify(languages)};\n`);
await cp(new URL("styles/github-dark.min.css", highlightAssets), new URL("vendor/highlight/github-dark.min.css", output));
await cp(new URL("LICENSE", highlightAssets), new URL("vendor/highlight/LICENSE", output));
for (const [from, to] of [
  ["@xterm/addon-serialize/lib/addon-serialize.js", "addon-serialize.js"],
  ["@xterm/xterm/lib/xterm.js", "xterm.js"],
  ["@xterm/xterm/css/xterm.css", "xterm.css"],
  ["@xterm/addon-fit/lib/addon-fit.js", "addon-fit.js"],
  ["@xterm/addon-search/lib/addon-search.js", "addon-search.js"],
  ["@xterm/addon-webgl/lib/addon-webgl.js", "addon-webgl.js"],
  ["@xterm/addon-web-links/lib/addon-web-links.js", "addon-web-links.js"],
  ["@xterm/addon-unicode11/lib/addon-unicode11.js", "addon-unicode11.js"]
]) {
  await cp(new URL(from, dependencies), new URL(`vendor/${to}`, output));
}
console.log(`Prepared ${fileURLToPath(output)}`);
