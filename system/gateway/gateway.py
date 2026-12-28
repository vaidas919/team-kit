#!/usr/bin/python3 -I
import calendar, http.client, http.server, json, os, re, socketserver, ssl, sys, threading, time

HOME = "@TEAM_HOME@"
DIR = os.environ.get("GATEWAY_DIR", os.path.join(HOME, "TeamBox", "gateway"))
LOG = os.path.join(DIR, "calls.jsonl")
OFF = os.environ.get("GATEWAY_OFF", os.path.join(HOME, ".agent-audit", "automation.off"))
UPSTREAM = "api.anthropic.com"
PORT = int(os.environ.get("GATEWAY_PORT", "8795"))
BIND = os.environ.get("GATEWAY_BIND", "127.0.0.1")
EGRESS_PROXY = None
if os.environ.get("EGRESS_PROXY"):
    _h, _, _p = os.environ["EGRESS_PROXY"].rpartition(":")
    EGRESS_PROXY = (_h, int(_p))
HOP = {"connection", "keep-alive", "proxy-connection", "transfer-encoding", "te", "trailer", "upgrade", "host",
       "accept-encoding", "content-length"}
LOCK = threading.Lock()
RECENT = {}
CTX = ssl.create_default_context()
GUARD_DEF = {"ctx_max_tokens": 150000, "ctx_grace_calls": 20, "pace_pause_at": 0.85, "pace_min_left_min": 60,
             "pace_exempt": ["architect", "architect-cli"]}
PACE = {"util": 0.0, "reset": 0}
BIG = {}

def guard_cfg():
    g = dict(GUARD_DEF)
    try:
        g.update(json.load(open(os.path.join(DIR, "guard.json"))))
    except (OSError, ValueError):
        pass
    return g

PACE_FILE = os.path.join(DIR, "state", "pace.json")

def guard(agent, nbytes):
    g = guard_cfg(); now = time.time()
    try:
        d = json.load(open(PACE_FILE))
        with LOCK:
            if float(d.get("at", 0)) > PACE.get("at", 0):
                PACE.update(util=float(d["util"]), reset=int(d["reset"]), at=float(d["at"]))
    except (OSError, ValueError, KeyError, TypeError):
        pass
    with LOCK:
        p = dict(PACE); b = BIG.get(agent)
        if b and nbytes < 0.8 * b["bytes"]:
            BIG.pop(agent, None); b = None
        elif b:
            b["n"] += 1; b = dict(b)
    if agent not in g["pace_exempt"] and p["util"] >= float(g["pace_pause_at"]) and p["reset"] - now > float(g["pace_min_left_min"]) * 60:
        return "pace brake: 5h usage %d%% with %d min to reset; background work paused (chat exempt)" % (
            round(p["util"] * 100), (p["reset"] - now) // 60)
    if b and b["n"] > int(g.get("ctx_grace_by_agent", {}).get(agent, g["ctx_grace_calls"])):
        return "context guard: session at ~%dk tokens per call (limit %dk); write the handover and start a fresh session" % (
            b["ctx"] // 1000, int(g.get("ctx_max_by_agent", {}).get(agent, g["ctx_max_tokens"])) // 1000)
    return None

def observe(agent, nbytes, usage, rl):
    ctx = sum(usage.get(k, 0) for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
    g = guard_cfg()
    with LOCK:
        try:
            if "anthropic-ratelimit-unified-5h-utilization" in rl:
                PACE["util"] = float(rl["anthropic-ratelimit-unified-5h-utilization"])
                PACE["reset"] = int(rl.get("anthropic-ratelimit-unified-5h-reset") or 0)
                PACE["at"] = time.time()
                try:
                    os.makedirs(os.path.dirname(PACE_FILE), exist_ok=True)
                    with open(PACE_FILE + ".tmp", "w") as f:
                        json.dump(PACE, f)
                    os.replace(PACE_FILE + ".tmp", PACE_FILE)
                except OSError:
                    pass
        except ValueError:
            pass
        if ctx > int(g.get("ctx_max_by_agent", {}).get(agent, g["ctx_max_tokens"])):
            b = BIG.setdefault(agent, {"bytes": nbytes, "n": 0, "ctx": ctx}); b["ctx"] = ctx
    return ctx

KEYFILE = os.path.join(DIR, "api.key")
PRICE = {"claude-haiku-5-5": (0.10, 0.20, 0.01, 0.50), "claude-sonnet-5": (2, 4, 0.20, 10), "claude-sonnet-5-5": (2, 4, 0.10, 10), "claude-sonnet-5-6": (2, 4, 0.10, 10),
         "claude-opus-5-5": (4, 8, 0.20, 20), "claude-opus-5-6": (4, 8, 0.20, 20)}
DEAREST = (10, 20, 1, 50)

def api_key():
    """The paid key, or None (plan login). A key file that is there but unreadable or odd stops the call: never fall back silently."""
    try:
        k = open(KEYFILE).read().strip()
    except FileNotFoundError:
        return None
    if not re.fullmatch(r"sk-ant-api[A-Za-z0-9_-]{20,200}", k):
        raise ValueError("gateway/api.key is not a Claude API key")
    t = guard_cfg().get("paid_from")
    if t and time.time() < calendar.timegm(time.strptime(t, "%Y-%m-%d %H:%M")):
        return None
    return k

def cost(model, usage):
    m = re.sub(r"-20\d{6}$", "", model or ""); p = PRICE.get(m, DEAREST)
    n = [usage.get(k, 0) for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens")]
    if m == "claude-haiku-5-5" and sum(n[:3]) > 100_000:
        p = tuple(5 * x for x in p)
    return sum(a * b for a, b in zip(n, p)) / 1e6

def spent(day):
    t = 0.0
    for f in os.listdir(os.path.join(DIR, "state")):
        if f.startswith("spend-" + day + "-") and f.endswith(".json"):
            t += float(json.load(open(os.path.join(DIR, "state", f)))["usd"])
    return t

def spend(agent, model, usage):
    f = os.path.join(DIR, "state", "spend-%s-%s.json" % (time.strftime("%Y%m%d", time.gmtime()), agent))
    with LOCK:
        try:
            d = json.load(open(f))
        except FileNotFoundError:
            d = {"usd": 0.0, "calls": 0}
        d["usd"] += cost(model, usage); d["calls"] += 1
        with open(f + ".tmp", "w") as h:
            json.dump(d, h)
        os.replace(f + ".tmp", f)

def money_gate():
    lim = float(guard_cfg().get("usd_per_day", 5)); s = spent(time.strftime("%Y%m%d", time.gmtime()))
    return "daily limit reached: $%.2f of $%.2f spent today (UTC)" % (s, lim) if s >= lim else None

def log(row):
    with LOCK, open(LOG, "a") as f:
        f.write(json.dumps(row) + "\n")

def caps():
    try:
        return json.load(open(os.path.join(DIR, "caps.json")))
    except (OSError, ValueError):
        return {}

def gate(agent):
    if os.path.exists(OFF) and not os.path.exists(os.path.join(DIR, "allow." + agent)):
        return "automation.off is set (incident pause); no allow." + agent
    cap = caps().get(agent)
    now = time.time()
    with LOCK:
        lst = [t for t in RECENT.get(agent, []) if now - t < 3600]
        if cap is not None and len(lst) >= int(cap):
            RECENT[agent] = lst
            return f"hourly cap {cap} reached"
        lst.append(now); RECENT[agent] = lst
    return None

class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _go(self):
        t0 = time.time()
        m = re.match(r"^/([A-Za-z0-9_-]{1,32})(/.*)$", self.path)
        if not m:
            return self._fail(404, "use base URL http://host:%d/<agent>" % PORT, "?", t0)
        agent, path = m.group(1), m.group(2)
        agent = os.environ.get("GATEWAY_AGENT") or agent
        n = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(n) if n else b""
        model = None
        try:
            model = json.loads(body).get("model") if body else None
        except ValueError:
            pass
        try:
            key = api_key()
            if not key: raise ValueError("no API key in gateway/api.key")
            why = guard(agent, len(body)) or gate(agent) or (money_gate() if key else None)
        except (OSError, ValueError, KeyError, TypeError) as e:
            key, why = None, "paid key or spend record not usable: " + (str(e) if isinstance(e, ValueError) else type(e).__name__)
        if why:
            return self._fail(429, "gateway refused: " + why, agent, t0, path, model)
        hdr = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        hdr["Host"] = UPSTREAM; hdr["Accept-Encoding"] = "identity"
        if key:
            for k in [k for k in hdr if k.lower() in ("authorization", "x-api-key")]:
                del hdr[k]
            for k in [k for k in hdr if k.lower() == "anthropic-beta"]:
                b = [x.strip() for x in hdr.pop(k).split(",") if x.strip() and not x.strip().startswith("oauth-")]
                if b:
                    hdr["anthropic-beta"] = ",".join(b)
            hdr["x-api-key"] = key
        if body:
            hdr["Content-Length"] = str(len(body))
        try:
            if EGRESS_PROXY:
                up = http.client.HTTPSConnection(EGRESS_PROXY[0], EGRESS_PROXY[1], context=CTX, timeout=900)
                up.set_tunnel(UPSTREAM, 443)
            else:
                up = http.client.HTTPSConnection(UPSTREAM, 443, context=CTX, timeout=900)
            up.request(self.command, path, body=body or None, headers=hdr)
            r = up.getresponse()
        except Exception as e:
            return self._fail(502, "gateway upstream error: %s" % type(e).__name__, agent, t0, path, model)
        self.send_response(r.status, r.reason)
        rl = {}
        for k, v in r.getheaders():
            if k.lower().startswith("anthropic-ratelimit") or k.lower() == "request-id":
                rl[k.lower()] = v
            if k.lower() not in HOP:
                self.send_header(k, v)
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        sse = "event-stream" in (r.getheader("content-type") or "")
        usage, buf, raw, size = {}, b"", b"", 0
        try:
            while True:
                chunk = r.read1(65536) if hasattr(r, "read1") else r.read(65536)
                if not chunk:
                    break
                size += len(chunk)
                self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk)); self.wfile.flush()
                if sse:
                    buf += chunk
                    while b"\n" in buf:
                        line, buf = buf.split(b"\n", 1)
                        if line.startswith(b"data:") and b"usage" in line:
                            try:
                                d = json.loads(line[5:])
                                u = (d.get("message") or {}).get("usage") or d.get("usage")
                                if u:
                                    usage.update({k: max(v, usage.get(k, 0)) for k, v in u.items() if isinstance(v, int)})
                            except ValueError:
                                pass
                elif size < 2_000_000:
                    raw += chunk
            self.wfile.write(b"0\r\n\r\n"); self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        if not sse and raw:
            try:
                u = json.loads(raw).get("usage")
                if isinstance(u, dict):
                    usage = {k: v for k, v in u.items() if isinstance(v, int)}
            except (ValueError, AttributeError):
                pass
        up.close()
        ctx = observe(agent, len(body), usage, rl)
        if key and usage:
            spend(agent, model, usage)
        log({"ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "agent": agent, "method": self.command, "path": path.split("?")[0],
             "status": r.status, "model": model, "stream": sse, "usage": usage, "secs": round(time.time() - t0, 2),
             "bytes": size, "ctx": ctx, "over": agent in BIG, "paid": bool(key), "ratelimit": rl})
        self.close_connection = True

    def _fail(self, code, msg, agent, t0, path=None, model=None):
        b = json.dumps({"type": "error", "error": {"type": "gateway_error", "message": msg}}).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b))); self.send_header("Connection", "close"); self.end_headers()
        self.wfile.write(b); self.close_connection = True
        log({"ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "agent": agent, "path": path, "status": code, "model": model,
             "refused": msg, "secs": round(time.time() - t0, 2)})

    do_POST = do_GET = do_PUT = do_DELETE = _go

class S(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

if __name__ == "__main__":
    os.makedirs(DIR, exist_ok=True)
    print(f"gateway on {BIND}:{PORT} -> {UPSTREAM}", flush=True)
    S((BIND, PORT), H).serve_forever()
