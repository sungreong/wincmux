import base64
import json
import os
import subprocess
import sys
from pathlib import Path

claude = sys.argv[1] == "claude"
cmd = ["claude", "auth", "status", "--json"] if claude else ["codex", "login", "status"]
result = subprocess.run(cmd, capture_output=True, timeout=12)
connected = result.returncode == 0
email = None
quota_scope = None
signed_out = False
if claude:
    try:
        signed_out = json.loads(result.stdout).get("loggedIn") is False
    except (ValueError, AttributeError):
        pass
elif not connected:
    signed_out = b"Not logged in" in (result.stdout.strip(), result.stderr.strip())
if connected:
    try:
        if claude:
            status = json.loads(result.stdout)
            connected = status.get("loggedIn", True)
            email = status.get("email")
            quota_scope = status.get("orgId")
        else:
            directory = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex")
            auth = json.loads((directory / "auth.json").read_bytes())
            claim = auth["tokens"]["id_token"].split(".")[1]
            quota_scope = auth["tokens"].get("account_id")
            email = json.loads(base64.urlsafe_b64decode(claim + "===")).get("email")
    except (ValueError, KeyError, OSError, AttributeError, IndexError, TypeError):
        pass
snapshot = {"authenticated": connected, "email": email}
if signed_out:
    snapshot["state"] = "signed_out"
if connected and email and quota_scope:
    snapshot["quota_scope"] = quota_scope
print(json.dumps(snapshot))
