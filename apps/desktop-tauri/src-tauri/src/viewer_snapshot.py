import os
import pathlib
import sqlite3
import sys
import tempfile
import time

path = pathlib.Path(sys.argv[1])
limit = int(sys.argv[2])
deadline = time.monotonic() + 8

def progress(status, remaining, total):
    if time.monotonic() > deadline or total * page_size > limit:
        raise TimeoutError()

try:
    if path.stat().st_size > limit:
        sys.stdout.buffer.write(b"SNAPSHOT_TOO_LARGE")
        sys.exit()
    if any(os.path.islink(str(path) + suffix) for suffix in ("-wal", "-shm", "-journal")):
        raise ValueError()
    source = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)
    source.execute("PRAGMA trusted_schema=OFF")
    page_size = source.execute("PRAGMA page_size").fetchone()[0]
    with tempfile.TemporaryDirectory(dir="/tmp") as folder:
        target = pathlib.Path(folder) / "snapshot"
        dest = sqlite3.connect(str(target))
        source.backup(dest, pages=128, progress=progress)
        dest.close()
        source.close()
        with target.open("rb") as f:
            sys.stdout.buffer.write(f.read(limit+1))
except Exception:
    sys.stdout.buffer.write(b"NO_SNAPSHOT")
