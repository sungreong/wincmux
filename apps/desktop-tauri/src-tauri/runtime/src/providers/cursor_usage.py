"""Read unified quota JSON or drive the legacy CLI in a private PTY."""
import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

ANSI = re.compile(rb"\x1b\][^\x07]*?(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]")


CLI = sys.argv[1]


def unified_usage(directory):
    # Use the same launcher and account environment as status. Never probe a
    # different installation that could be signed into another account.
    def run(*args, timeout):
        return subprocess.run(
            [CLI, *args], cwd=directory, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout,
            check=True, env=dict(os.environ, NO_COLOR="1", NO_OPEN_BROWSER="1")
        ).stdout

    try:
        version = run("--version", timeout=2)
    except subprocess.SubprocessError:
        return None
    if not re.search(rb"(?i)(?:^|\s)v?2\.\d+\.\d+\b", version):
        return None
    try:
        raw = json.loads(run("usage", "--json", timeout=7))
    except subprocess.CalledProcessError:
        return None
    if not isinstance(raw, dict) or raw.get("status") != "ok":
        return {"state": "unavailable"}
    plan, reset = raw.get("plan"), raw.get("resetsAt")
    pct = raw.get("usedPercent")
    if type(pct) not in (int, float) or not 0 <= pct <= 100:
        return {"state": "unavailable"}
    period = {"weekly": "seven_day", "daily": 86400}.get(str(raw.get("period")), "Included")
    row = {"name": period, "percent": pct}
    if isinstance(reset, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT[\d:.+-]+Z?", reset):
        row["reset"] = reset
    result = {"state": "ok", "windows": [row]}
    if isinstance(plan, str) and re.fullmatch(r"[\w +.-]{1,40}", plan):
        result["plan"] = plan
    return result


def read_usage(fd, deadline):
    data = b""
    phase = 0
    while time.monotonic() < deadline:
        if not select.select([fd], [], [], 0.3)[0]:
            continue
        part = os.read(fd, 8192)
        if not part:
            break
        data = (data + part)[-65536:]
        if b"\x1b[6n" in data:
            os.write(fd, b"\x1b[1;1R")
            data = data.replace(b"\x1b[6n", b"")
        spaced = re.sub(rb"\x1b\[\d*C", b" ", data)
        text = ANSI.sub(b"", spaced).decode("utf-8", "ignore")
        if phase == 0 and "→ Plan, search, build anything" in text:
            os.write(fd, b"/usage")
            phase, data = 1, b""
        elif phase == 1 and "/usage" in text and "Show plan and on-demand usage" in text:
            os.write(fd, b"\r")
            phase, data = 2, b""
        elif phase == 2 and "Esc to close" in text and re.search(r"Included\s+\d+(?:\.\d+)?% used", text):
            rows = re.findall(r"(?:Usage\s*[•·]|Included |Auto |API |On-Demand )[^\r\n]{0,200}", text)
            return "\n".join(rows[-6:])
    return ""


def probe():
    deadline = time.monotonic() + 9
    with tempfile.TemporaryDirectory(prefix="wincmux-usage-") as directory:
        usage = unified_usage(directory)
        if usage is not None:
            return usage
        if os.path.basename(CLI) != "cursor-agent" or time.monotonic() >= deadline:
            return {"state": "unavailable"}
        pid, fd = pty.fork()
        if pid == 0:
            try:
                os.chdir(directory)
                fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 128, 0, 0))
                os.environ.update(TERM="xterm-256color", NO_OPEN_BROWSER="1")
                os.execlp(CLI, CLI, "--trust")
            finally:
                os._exit(1)
        try:
            return {"screen": read_usage(fd, deadline)}
        finally:
            try:
                for key in (b"\x1b", b"\x03", b"\x03"):
                    os.write(fd, key)
                    time.sleep(0.18)
            except OSError:
                pass
            os.close(fd)
            for _ in range(10):
                if os.waitpid(pid, os.WNOHANG)[0]:
                    break
                time.sleep(0.05)
            else:
                try:
                    os.killpg(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                os.waitpid(pid, 0)


try:
    print(json.dumps(probe()))
except (OSError, ValueError, subprocess.SubprocessError):
    print('{"state":"unavailable"}')
