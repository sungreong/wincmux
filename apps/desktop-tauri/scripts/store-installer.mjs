import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid installer version");
const target = process.env.CARGO_TARGET_DIR
  ? resolve(root, "apps/desktop-tauri", process.env.CARGO_TARGET_DIR)
  : join(root, "apps/desktop-tauri/src-tauri/target");
const source = join(target, "release/bundle/nsis", `WinCMux_${version}_x64-setup.exe`);
const folder = join(root, "artifacts/installers");
const installer = `WinCMux-${version}-x64-setup.exe`;
const file = readFileSync(source);
if (file.toString("ascii",0,2)!=="MZ") throw Error("Invalid installer");
const digest = data => createHash("sha256").update(data).digest("hex");
const sha256 = digest(file);
mkdirSync(folder,{recursive:true});
function publish(name, content) {
  const dest = join(folder,name);
  const tmp = dest+"."+randomUUID()+".tmp";
  try {
    writeFileSync(tmp,content,{flag:"wx"});
    if (digest(readFileSync(tmp))!==digest(content)) throw Error("Verification failed: "+name);
    renameSync(tmp,dest);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
publish(installer,file);
publish(installer+".sha256",sha256+"  "+installer+"\n");
const metadata = {version,installer,sha256,bytes:file.length,platform:"windows",architecture:"x64"};
const latest = join(folder,"latest.json");
const current = existsSync(latest) ? JSON.parse(readFileSync(latest,"utf8")).version : "0.0.0";
if (version.localeCompare(current,"en",{numeric:true})>=0) publish("latest.json",JSON.stringify(metadata,null,2)+"\n");
console.log(join(folder,installer));
