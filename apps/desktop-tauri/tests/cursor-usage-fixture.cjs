const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

const isolated = id => String.raw`
def isolated():
    assert os.environ["GROK_HOME"] == os.environ["CURSOR_CONFIG_DIR"] + "/grok"
    assert "XAI_API_KEY" not in os.environ
    assert os.path.basename(os.environ["CURSOR_CONFIG_DIR"]) == "${id}"
    assert os.environ["XDG_CONFIG_HOME"] == os.environ["CURSOR_CONFIG_DIR"] + "/xdg"
`;

// Run only inside a disposable SSH / Docker test container.
module.exports = async function verifyCursorUsage(install, rpc) {
  const id = randomUUID();
  const request = () => rpc("account-status", {tool:"cursor-agent",usage:true,account_profiles:{"cursor-agent":id}});

  // CLI without `usage --json`: the interactive /usage screen loads late and pads with cursor-forward sequences.
  await install(String.raw`#!/usr/bin/env python3
import os, sys, time, tty
${isolated(id)}
if sys.argv[1:] == ["status"]:
    print("Logged in as qa@example.org")
    sys.exit()
if sys.argv[1:] == ["--version"]:
    print("2.0.24")
    sys.exit()
if sys.argv[1:2] == ["usage"]:
    print("error: unknown command 'usage'", file=sys.stderr)
    sys.exit(1)
assert sys.argv[1:] == ["--trust"]
isolated()
assert os.path.basename(os.getcwd()).startswith("wincmux-usage-")
tty.setraw(0)
print("→ Plan, search, build anything",flush=True)
assert sys.stdin.read(6)=="/usage"
print("/usage Show plan and on-demand usage", flush=True)
assert sys.stdin.read(1)=="\r"
print("\033[2J\033[H Loading usage data...\r\n Esc to close",flush=True)
time.sleep(1.5)
print("\033[2J\033[H Usage • Pro\033[4CResets 12월 28일\r\n Included\033[2C7%\033[1Cused\r\n\033[2CAuto\033[1C8% used\r\n API\033[1C0%\033[1Cused\r\n On-Demand\033[1CDisabled\r\n Esc to close",flush=True)
sys.stdin.read(1)
`);
  assert.deepEqual(await request(),{state:"ok",plan:"Pro",reset_label:"12월 28일",note:"On-Demand · Disabled",
    windows:[{name:"Included",percent:7},{name:"Auto",percent:8},{name:"API",percent:0}]});
  console.log("Remote Cursor /usage delayed screen, cursor-forward spacing and isolated profile verified");

  // CLI 2.0.25 with `usage --json`: the interactive screen must not be needed.
  await install(String.raw`#!/usr/bin/env python3
import json, os, sys
${isolated(id)}
if sys.argv[1:] == ["status"]:
    print("Logged in as qa@example.org")
    sys.exit()
if sys.argv[1:] == ["--version"]:
    print("2.0.25")
    sys.exit()
assert sys.argv[1:] == ["usage", "--json"], sys.argv
isolated()
print(json.dumps({"status":"ok","plan":"Pro","period":"weekly","usedPercent":42.5,"resetsAt":"2026-06-08T00:00:00Z"}))
`);
  const result = await request();
  assert.equal(result.state, "ok");
  assert.equal(result.plan, "Pro");
  assert.equal(result.windows[0].percent, 42.5);
  assert.equal(result.windows[0].name, "seven_day");
  assert.equal(result.windows[0].reset, "2026-06-08T00:00:00Z");
  console.log("Remote Cursor usage --json (2.0.25), isolated profile and normalized result verified");
};
