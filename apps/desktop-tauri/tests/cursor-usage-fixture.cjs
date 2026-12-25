const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

// Run only inside a disposable SSH / Docker test container.
module.exports = async function verifyCursorUsage(install, rpc) {
  const id = randomUUID();
  install(String.raw`#!/usr/bin/env python3
import os, sys, tty
if sys.argv[1:] == ["status"]:
    print("Logged in as qa@example.org")
    sys.exit()
assert sys.argv[1:] == ["--trust"]
assert os.path.basename(os.environ["CURSOR_CONFIG_DIR"]) == "${id}"
assert os.environ["XDG_CONFIG_HOME"] == os.environ["CURSOR_CONFIG_DIR"] + "/xdg"
assert os.path.basename(os.getcwd()).startswith("wincmux-usage-")
tty.setraw(0)
print("→ Plan, search, build anything",flush=True)
assert sys.stdin.read(6)=="/usage"
print("/usage Show plan and on-demand usage", flush=True)
assert sys.stdin.read(1)=="\r"
print("\033[2JUsage • Pro    Resets 12월 28일\r\n Included 7% used\r\n Auto 8% used\r\n API 0% used\r\n On-Demand Disabled\r\n Esc to close",flush=True)
sys.stdin.read(1)
`);
  const result = await rpc("account-status", {tool:"cursor-agent",usage:true,account_profiles:{"cursor-agent":id}});
  assert.deepEqual(result,{state:"ok",plan:"Pro",reset_label:"12월 28일",note:"On-Demand · Disabled",
    windows:[{name:"Included",percent:7},{name:"Auto",percent:8},{name:"API",percent:0}]});
  console.log("Remote Cursor /usage dispatch, isolated profile and normalized result verified");
};

