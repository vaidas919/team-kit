#!/usr/bin/env python3
import os, socket, sys, threading, time, select, fnmatch
from collections import defaultdict, deque

CFG = sys.argv[1]
LOGDIR = os.environ.get("EGRESS_LOG_DIR", CFG)
PORT = int(os.environ.get("EGRESS_PORT", "3128"))
BIND = [a.strip() for a in os.environ.get("EGRESS_BIND", "127.0.0.1").split(",") if a.strip()]
IDLE = int(os.environ.get("EGRESS_IDLE", "600"))
RATE = int(os.environ.get("EGRESS_RATE_PER_MIN", "30"))
BYTECAP = int(os.environ.get("EGRESS_BYTE_CAP", str(50 * 2**20)))
DENY_N, DENY_WIN = int(os.environ.get("EGRESS_DENY_N", "20")), 600
LOCK = threading.Lock()
hits, denies = defaultdict(deque), defaultdict(deque)

def read_lines(name):
    try:
        with open(os.path.join(CFG, name)) as f:
            return [l.split("#")[0].strip() for l in f if l.split("#")[0].strip()]
    except OSError:
        return []

def log(path, line):
    with LOCK, open(os.path.join(LOGDIR, path), "a") as f:
        f.write(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()) + " | " + line + "\n")

def agent_of(ip):
    for l in read_lines("sources.txt"):
        p = l.split()
        if len(p) == 2 and p[0] == ip:
            return p[1]
    return ip

def task_sites():
    # allowlist.d/<task>.txt: the sites one task needs, opened by the owner or the overseer and removed when the task is done
    try: names = sorted(n for n in os.listdir(os.path.join(CFG, "allowlist.d")) if n.endswith(".txt") and not n.startswith("."))
    except OSError: return []
    return [l for n in names for l in read_lines(os.path.join("allowlist.d", n))]

def allowed(host, port, method="GET"):
    host = host.lower().rstrip(".")
    for l in read_lines("allowlist.txt") + task_sites():
        l, *tags = l.split()
        if method == "POST" and "post" not in tags: continue
        h, _, p = l.partition(":")
        if (p or "443") == str(port) or (not p and port == 80):
            if fnmatch.fnmatch(host, h.lower()):
                return True
    return False

def decide(src, host, port, method="GET"):
    now = time.time()
    with LOCK:
        q = hits[src]
        while q and now - q[0] > 60: q.popleft()
        over = len(q) >= RATE
        if not over: q.append(now)
    if over: return "RATE", "over %d/min" % RATE
    if open(os.path.join(CFG, "MODE")).read().strip() == "LOG":
        return "ALLOW", "log-only"
    if allowed(host, port, method): return "ALLOW", "allowlist"
    return "DENY", "not on allowlist"

def record(src, host, port, verdict, why, nbytes=0):
    name = agent_of(src)
    log("egress.log", "%s | %s:%s | %s | %s | %d" % (name, host, port, verdict, why, nbytes))
    if verdict in ("DENY", "RATE"):
        now = time.time()
        with LOCK:
            q = denies[name]
            while q and now - q[0] > DENY_WIN: q.popleft()
            q.append(now)
            fire = len(q) == DENY_N
        if fire:
            log("egress-alert.log", "ALERT | %s | %d refusals in 10 min, last %s:%s" % (name, DENY_N, host, port))

def pipe(a, b):
    total = 0
    socks = [a, b]
    try:
        while True:
            r, _, _ = select.select(socks, [], [], IDLE)
            if not r: break
            for s in r:
                d = s.recv(65536)
                if not d: return total
                (b if s is a else a).sendall(d)
                total += len(d)
                if total > BYTECAP: return total
    except OSError:
        pass
    return total

def refuse(c, code, msg):
    c.sendall(("HTTP/1.1 %d %s\r\nContent-Length: 0\r\nX-Egress-Reason: %s\r\nConnection: close\r\n\r\n" % (code, msg, msg)).encode())

def handle(c, addr):
    src = addr[0]
    try:
        c.settimeout(30)
        buf = b""
        while b"\r\n\r\n" not in buf and len(buf) < 16384:
            d = c.recv(4096)
            if not d: return
            buf += d
        head, _, rest = buf.partition(b"\r\n\r\n")
        line = head.split(b"\r\n")[0].decode("latin-1").split()
        if len(line) != 3: return refuse(c, 400, "bad request")
        method, target = line[0], line[1]
        if method == "CONNECT":
            host, _, p = target.rpartition(":"); port = int(p)
        elif method in ("GET", "POST") and target.startswith("http://"):
            hp = target[7:].split("/", 1)[0]
            host, _, p = hp.partition(":"); port = int(p or 80)
        else:
            record(src, target[:80], 0, "DENY", "method " + method); return refuse(c, 403, "method not allowed")
        verdict, why = decide(src, host, port, method)
        if verdict != "ALLOW":
            record(src, host, port, verdict, why); return refuse(c, 429 if verdict == "RATE" else 403, why)
        up = socket.create_connection((host, port), timeout=15)
        c.settimeout(None)
        if method == "CONNECT":
            c.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
        else:
            path = "/" + target[7:].split("/", 1)[1] if "/" in target[7:] else "/"
            hdrs = [h for h in head.split(b"\r\n")[1:] if not h.lower().startswith((b"proxy-", b"connection:"))]
            up.sendall(("%s %s HTTP/1.1\r\n" % (method, path)).encode() + b"\r\n".join(hdrs) + b"\r\nConnection: close\r\n\r\n" + rest)
        n = pipe(c, up)
        record(src, host, port, "ALLOW", why + " done", n)
        up.close()
    except Exception as e:
        try: log("egress.log", "%s | error | %r" % (src, e))
        except Exception: pass
    finally:
        c.close()

def main():
    if not BIND or "0.0.0.0" in BIND: sys.exit("EGRESS_BIND must list bridge address(es), not 0.0.0.0")
    for addr in BIND:
        threading.Thread(target=serve, args=(addr,), daemon=True).start()
    while True: time.sleep(3600)

def serve(addr):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((addr, PORT)); s.listen(128)
    while True:
        c, a = s.accept()
        threading.Thread(target=handle, args=(c, a), daemon=True).start()

main()
