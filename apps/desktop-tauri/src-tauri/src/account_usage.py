import json
import os
import sys
import time
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(tool):
    headers = {}
    if tool == "codex":
        home = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex")
        auth = json.loads((home / "auth.json").read_bytes()).get("tokens") or {}
        token = auth.get("access_token")
        if auth.get("account_id"):
            headers["ChatGPT-Account-Id"] = auth["account_id"]
        endpoint = "https://chatgpt.com/backend-api/wham/usage"
    else:
        home = Path(os.getenv("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
        token = os.getenv("CLAUDE_CODE_OAUTH_TOKEN")
        if not token:
            auth = json.loads((home / ".credentials.json").read_bytes())
            token = auth.get("claudeAiOauth", {}).get("accessToken")
        headers["anthropic-beta"] = "oauth-2025-04-20"
        endpoint = "https://api.anthropic.com/api/oauth/usage"
    if not token:
        return []
    headers["Authorization"] = "Bearer " + token
    with build_opener(NoRedirect()).open(Request(endpoint, headers=headers), timeout=8) as response:
        data = json.loads(response.read(131072))
    if tool == "codex":
        limits = data.get("rate_limit") or {}
        entries = [(w.get("limit_window_seconds"), w.get("used_percent"), w.get("reset_at"))
                   for key in ("primary_window", "secondary_window") if isinstance(w := limits.get(key), dict)]
    else:
        entries = [(key, w.get("utilization"), w.get("resets_at")) for key, w in data.items() if isinstance(w, dict)]
    return [dict(name=name, percent=pct, reset=reset) for name, pct, reset in entries
            if type(pct) in (int, float) and 0 <= pct <= 100]


if __name__ == "__main__":
    result = {"state": "unavailable", "windows": []}
    try:
        result["windows"] = fetch(sys.argv[1])
        if result["windows"]:
            result["state"] = "ok"
    except HTTPError as exc:
        result["state"] = {401: "expired", 403: "forbidden", 429: "limited"}.get(exc.code, "unavailable")
        delay = exc.headers.get("Retry-After")
        if exc.code == 429 and delay:
            try:
                result["retry_after"] = int(delay) if delay.isdigit() else parsedate_to_datetime(delay).timestamp() - time.time()
            except (ValueError, TypeError, OverflowError):
                pass
    except (ValueError, OSError, TypeError, AttributeError):
        pass
    print(json.dumps(result))
