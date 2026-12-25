"""Drive only the private PTY. Send selected usage rows to the shared Rust parser."""
import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import tempfile
import termios
import time

ANSI = re.compile(rb"\x1b\][^\x07]*?(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]")


def read_usage(fd):
    # Finish and reap the child before the SSH transport closes at 12 seconds.
    deadline = time.monotonic() + 9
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
        text = ANSI.sub(b"", data).decode("utf-8", "ignore")
        if phase == 0 and "→ Plan, search, build anything" in text:
            os.write(fd, b"/usage")
            phase, data = 1, b""
        elif phase == 1 and "/usage" in text and "Show plan and on-demand usage" in text:
            os.write(fd, b"\r")
            phase, data = 2, b""
        elif phase == 2 and "Esc to close" in text:
            rows = re.findall(r"(?:Usage [•·]|Included |Auto |API |On-Demand )[^\r\n]{0,200}", text)
            return "\n".join(rows[-6:])
    return ""


def probe():
    with tempfile.TemporaryDirectory(prefix="wincmux-usage-") as directory:
        pid, fd = pty.fork()
        if pid == 0:
            try:
                os.chdir(directory)
                fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 128, 0, 0))
                os.environ.update(TERM="xterm-256color", NO_OPEN_BROWSER="1")
                os.execlp("cursor-agent", "cursor-agent", "--trust")
            finally:
                os._exit(1)
        try:
            return read_usage(fd)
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
    print(json.dumps({"screen": probe()}))
except OSError:
    print('{"state":"unavailable"}')
