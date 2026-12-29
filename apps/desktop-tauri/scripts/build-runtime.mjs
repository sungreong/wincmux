import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
await import("./build-ui.mjs");
const root = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const debug = process.argv.includes("--debug");
const targetDir = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : resolve(root, "target");
execFileSync("cargo", ["build", "--locked", "--manifest-path", `${root}/Cargo.toml`, "-p", "wincmux-runtime", "--bins", ...(debug ? [] : ["--release"])], { stdio: "inherit", windowsHide: true });
const target = execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8", windowsHide: true }).trim();
mkdirSync(`${root}/binaries`, { recursive: true });
const voiceSource = readFileSync(resolve(root, "src/voice_model.rs"), "utf8").split("#[cfg(test)]")[0];
const assets = Array.from(voiceSource.matchAll(/file: "([\w.]+)",\s+url: "[^"]+",\s+sha256: "([0-9a-f]{64})",\s+size: ([0-9_]+)/g),
  ([,file,sha256,size]) => ({file,sha256,size:Number(size.replaceAll("_",""))}));
if (assets.length !== 3) throw Error("Unexpected voice model manifest");
const {identifier} = JSON.parse(readFileSync(resolve(root,"tauri.conf.json"),"utf8"));
writeFileSync(resolve(root,"binaries/voice-assets.json"), JSON.stringify({identifier,assets}));
copyFileSync(resolve(targetDir, debug ? "debug" : "release", "wincmux-core.exe"), `${root}/binaries/wincmux-core-${target}.exe`);
copyFileSync(resolve(targetDir, debug ? "debug" : "release", "wincmux-capture.exe"), `${root}/binaries/wincmux-capture-${target}.exe`);
