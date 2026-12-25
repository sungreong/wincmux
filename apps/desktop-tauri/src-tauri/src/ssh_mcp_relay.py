import contextlib, os, selectors, signal, socket, struct, sys, tempfile, time

LIMIT, HIGH, BEAT = 16384, 262144, 5.0
SIGNALS = (signal.SIGHUP, signal.SIGINT, signal.SIGTERM)
R, W = selectors.EVENT_READ, selectors.EVENT_WRITE

def lines(buf, data):
    buf += data
    while True:
        n = buf.find(b"\n")
        if n < 0:
            break
        if n > LIMIT:
            raise ValueError("line too long")
        line = bytes(buf[:n])
        del buf[:n + 1]
        yield line
    if len(buf) > LIMIT:
        raise ValueError("line too long")

def main():
    key_path = root = path = server = conn = closing = sel = None
    ssh_in, peer_in, out, to_peer = (bytearray() for _ in range(4))

    def watch(f, events):
        if f not in [k.fileobj for k in sel.get_map().values()]:
            if events:
                sel.register(f, events)
        elif not events:
            sel.unregister(f)
        elif sel.get_key(f).events != events:
            sel.modify(f, events)

    try:
        if not sys.platform.startswith("linux"):
            return
        for sig in SIGNALS:
            signal.signal(sig, lambda *_: sys.exit(1))
        sel = selectors.DefaultSelector()
        root = tempfile.mkdtemp(prefix="wcm-",dir="/tmp")
        path = os.path.join(root, "s")
        key_path = os.path.join(root, "key")
        secret = os.urandom(32).hex().encode("ascii")
        with os.fdopen(os.open(key_path, os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o600), "wb") as f:
            f.write(secret)
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(path)
        os.chmod(path, 0o600)
        server.listen(1)
        server.setblocking(False)
        os.set_blocking(0, False)
        os.set_blocking(1, False)
        out += b"READY " + os.fsencode(path) + b" " + secret + b"\n"
        beat = time.monotonic()
        while True:
            now = time.monotonic()
            if closing is None and now - beat >= BEAT:
                return
            if closing is not None and (not out or now >= closing):
                return
            watch(0, R if closing is None else 0)
            watch(1, W if out else 0)
            if server:
                watch(server, R)
            if conn:
                events = (R if len(out) < HIGH else 0) | (W if to_peer else 0)
                watch(conn, events if closing is None else 0)
            deadline = beat + BEAT if closing is None else closing
            for key, ready in sel.select(max(0, deadline - now)):
                f = key.fileobj
                if f == 0:
                    data = os.read(0, 4096)
                    if not data:
                        return
                    for line in lines(ssh_in, data):
                        beat = time.monotonic()
                        if line in (b"", b"\r"):
                            continue
                        if conn is None:
                            raise ValueError("input before client")
                        to_peer += line + b"\n"
                        if len(to_peer) > HIGH:
                            raise ValueError("peer not reading")
                elif f == 1:
                    del out[:os.write(1, out)]
                elif f is server:
                    candidate, _ = server.accept()
                    cred = candidate.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("iII"))
                    if struct.unpack("iII", cred)[1] != os.getuid():
                        candidate.close()
                        continue
                    conn = candidate
                    conn.setblocking(False)
                    watch(server, 0)
                    server.close()
                    server = None
                    with contextlib.suppress(FileNotFoundError):
                        os.unlink(key_path)
                    key_path = None
                    os.unlink(path)
                    os.rmdir(root)
                    path = root = None
                else:
                    if ready & W:
                        del to_peer[:conn.send(to_peer)]
                    if ready & R:
                        data = conn.recv(4096)
                        if not data:
                            closing = time.monotonic() + 1  # 남은 stdout 전송 유예
                        for line in lines(peer_in, data):
                            out += line + b"\n"
    finally:
        for sig in SIGNALS:
            signal.signal(sig, signal.SIG_IGN)
        for item in (conn, server, sel):
            if item:
                item.close()
        for remove, target in ((os.unlink, key_path), (os.unlink, path), (os.rmdir, root)):
            if target:
                with contextlib.suppress(OSError):
                    remove(target)

main()
