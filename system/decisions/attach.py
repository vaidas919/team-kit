#!/usr/bin/python3 -I
import glob, importlib.util, json, os, re, sys, time
D = os.path.dirname(os.path.abspath(__file__)); W = os.environ.get("ATTACH_W", "/workspace")
def rd(p):
    try: return open(p, encoding="utf-8", errors="replace").read()
    except OSError: return ""
def main():
    sys.dont_write_bytecode = True; t0 = time.time()
    sp = importlib.util.spec_from_file_location("store", D + "/store.py"); st = importlib.util.module_from_spec(sp); sp.loader.exec_module(st); post = st.post; st.post = lambda p, b, t=8: post(p, b, 8)
    age = lambda p: os.path.getmtime(p); last = max([age(p) for p in glob.glob(W + "/outbox/chat/*.md")] or [0]); now = time.time()
    M = []
    for p in sorted((p for p in glob.glob(W + "/inbox/*.md") if age(p) > last and now - age(p) < 86400), key=age)[-6:]:
        r = rd(p); b = re.sub(r"^> ?", "", re.sub(r"<!--.*?-->\n?", "", r, flags=re.S), flags=re.M).strip()
        if len(b) > 20 and "runner-fresh" not in p: M.append((b[:2500], "Owner, in the team chat" in r[:200]))
    if not M: return
    C = st.load(); best = {}
    for t, his in M:
        for k, (x, i, _) in enumerate(st.spread(t, C, his, 5)): best[i] = max(x + (5 - k) * .01, best.get(i, 0))
    o = sorted(best, key=lambda i: -best[i]); got = [C[i] for i in o[:8]] + [C[i] for i in o[8:] if C[i].get("always")]
    print("What Owner decided that may bear on your new messages (picked by a search; some may not apply. Where one differs from CLAUDE.md, this one is newer: follow it, and tell Lead in one line which rule it contradicts):\n" + "\n".join(st.line(c) for c in got))
    try:
        with open(W + "/.decisions.log", "a") as f: f.write(json.dumps({"ts": time.strftime("%Y-%m-%dT%H:%MZ", time.gmtime()), "s": round(time.time() - t0, 1), "msgs": [t[:120] for t, _ in M], "ids": [c["id"] for c in got]}, ensure_ascii=False) + "\n")
    except OSError: pass
import subprocess
os.environ.setdefault("OLLAMA_URL", "http://@AGENTS_NET@.12:11434"); os.environ.setdefault("BRIEF_MEM", "http://@AGENTS_NET@.30:8090")   # for the start page too
T0 = time.time(); who = re.sub(r"[^a-z]", "", os.environ.get("ANTHROPIC_BASE_URL", "").rstrip("/").rsplit("/", 1)[-1])[:20] or "member"; pg = None
try: pg = subprocess.Popen([sys.executable, "-I", D + "/brief-member.py", who], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
except Exception: pass
try: main()
except Exception as e: print(f"(Owner's decisions could not be looked up: {e.__class__.__name__}. CLAUDE.md holds.)")
sys.stdout.flush()
if pg:
    try:
        t = pg.communicate(timeout=max(1, 22 - (time.time() - T0)))[0].decode("utf-8", "replace").strip()[:6000]
        if t: print("\n" + t)
    except subprocess.TimeoutExpired: pg.kill(); print("(the local model's page took too long; carry on)")
    except Exception as e: print(f"(the local model's page failed: {e.__class__.__name__}; carry on)")
