import os, select, socket, sys

with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
    key = os.path.join(os.path.dirname(sys.argv[1]), "key")
    with os.fdopen(os.open(key, os.O_RDONLY|os.O_NOFOLLOW), "rb") as f:
        os.unlink(key)
        secret = f.read(65)
    if len(secret) != 64:
        sys.exit(1)
    conn.connect(sys.argv[1])
    conn.settimeout(4)
    conn.sendall(secret + b"\n")
    while True:
        ready, _, _ = select.select([0, conn], [], [])
        if conn in ready:
            data = conn.recv(4096)
            if not data:
                break
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
        if 0 in ready:
            data = os.read(0, 4096)
            if not data:
                break
            conn.sendall(data)
