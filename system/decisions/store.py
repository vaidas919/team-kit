import collections, glob, hashlib, json, math, os, re, sys, urllib.request
HERE = os.path.dirname(os.path.abspath(__file__)); URL = os.environ.get("OLLAMA_URL") or ("http://127.0.0.1:@MODEL_PORT@" if HERE.startswith("@TEAM_HOME@/") else "http://@AGENTS_NET@.12:11434"); MODEL = "@LOCAL_MODEL@"
def post(p, b, t=60):
    r = urllib.request.Request(URL + p, json.dumps(b).encode(), {"Content-Type": "application/json"})
    return json.loads(urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r, timeout=t).read())
def emb(x, k): return post("/api/embed", {"model": "nomic-embed-text", "input": [f"search_{k}: {t}" for t in x]})["embeddings"]
def cos(a, b): return sum(x*y for x, y in zip(a, b)) / math.sqrt(sum(x*x for x in a) * sum(y*y for y in b))
def load(): return [c for c in json.load(open(HERE + "/decisions.json")) if c["state"] == "in force"]
def parts(t):
    t = re.sub(r"[*`#>|]", " ", t); t = re.sub(r"^\s*(?:@\w+[ ,]*)+:?", " ", t); t = re.sub(r"(?<=[.!?\n])\s*(?:@(?!cto)\w+[ ,]*)+:", " ", t); t = re.sub(r"@cto\b", "the overseer chat", t); t = re.sub(r"@lead\b", "Lead", t); t = re.sub(r"\b[0-9a-f]{7,}\b|\S*/\S*/\S*", " ", t)
    s = [x.strip() for x in re.split(r"(?<=[.!?:;])\s+|\n+|,\s+(?=(?:and|but|also|so|then)\b)", t) if len(x.strip()) > 14]; return s[:24] or [t[:300]]
_D = {}
def stems(t): return [w[:6] for w in re.findall(r"[a-z]{3,}", t.lower())]
def index(C):
    """Each decision is found by any one of its situations. Owner's own phrasings are used for their messages only."""
    k = tuple(c["id"] for c in C)
    if k not in _D:
        T = [(i, h, t) for i, c in enumerate(C) for h, L in ((0, [c["when"], c["holds"]] + c.get("examples", [])), (1, c.get("his", []) + ([c["quote"]] if c["quote"] else []))) for t in L]; V = []
        f = HERE + "/decisions.vec"; h = hashlib.sha256(json.dumps(T).encode()).hexdigest()
        try: c = json.load(open(f)); V = c["v"] if c["h"] == h else []
        except (OSError, ValueError, KeyError): pass
        if len(V) != len(T):
            V = []
            for a in range(0, len(T), 64): V += [[round(x, 5) for x in v] for v in emb([t for _, _, t in T[a:a+64]], "document")]
            try:
                n = f"{f}.{os.getpid()}"; g = os.open(n, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(g, "w") as o: json.dump({"h": h, "v": V}, o)
                os.replace(n, f)
            except OSError: pass
        B = [collections.Counter(w for j, _, t in T if j == i for w in stems(t)) for i in range(len(C))]
        _D[k] = [(i, h, v) for (i, h, _), v in zip(T, V)], B, collections.Counter(w for b in B for w in b), sum(sum(b.values()) for b in B) / len(B)
    return _D[k]
def words(t, B, df, L):
    q = set(stems(t)); r = [sum(math.log(1 + (len(B) - df[w] + .5) / (df[w] + .5)) * b[w] * 2.2 / (b[w] + 1.2 * (.25 + .75 * sum(b.values()) / L)) for w in q if w in b) for b in B]; m = max(r) or 1; return [x / m for x in r]
def rank(text, C, his=False):
    D, B, df, L = index(C); P = parts(text); S = [[] for _ in C]; Q = emb(P, "query")
    for i, h, d in D:
        if his or not h: S[i].append(max((cos(v, d), n) for n, v in enumerate(Q)))
    w = words(" ".join(P), B, df, L); r = []
    for i, s in enumerate(S): s.sort(reverse=True); r.append((s[0][0] * .7 + sum(x for x, _ in s[:3]) / len(s[:3]) * .3 + .05 * w[i], i, P[s[0][1]]))
    return sorted(r, reverse=True)
def spread(text, C, his=False, n=6):
    """The n best, but a message with several points gets the best one for each point first."""
    R = rank(text, C, his); o = []; seen = set()
    for x, i, p in R[:12]:
        if p not in seen and len(seen) < 3: seen.add(p); o.append((x, i, p))
    o = (o + [r for r in R if r not in o])[:n]; return o + [r for r in R if C[r[1]].get("always") and r not in o]
def ask(system, shots, user, schema, n=40):
    m = [{"role": "system", "content": system}]
    for q, a in shots: m += [{"role": "user", "content": q}, {"role": "assistant", "content": json.dumps(a)}]
    o = post("/api/chat", {"model": MODEL, "stream": False, "keep_alive": "@LOCAL_KEEP@", "options": {"temperature": 0, "num_ctx": @LOCAL_CTX@, "num_predict": n}, "format": schema, "messages": m + [{"role": "user", "content": user}]})
    return json.loads(o["message"]["content"])

def find(text, C=None, n=6, his=False):
    """Search only; the model does not choose among the results."""
    C = C or load(); return [C[i] for _, i, _ in rank(text, C, his)[:n]]
def near(text, C=None, n=6):
    """For a new decision: the ones it may contradict. The person who records the decision judges."""
    return find(text, C, n)
def said(q, box=None):
    """Did Owner write this? Looked up in their own messages in Architect's inbox, which only the runner writes."""
    n = lambda t: " ".join(re.findall(r"[a-z0-9]+", t.lower())); q = n(q)
    if len(q.split()) < 3: return False
    for p in glob.glob((box or HERE + "/../inbox") + "/**/*.md", recursive=True):
        t = open(p, encoding="utf-8", errors="replace").read()
        if t.startswith("<!-- runner note") and "For the task list only" in t[:400] and "Owner wrote:" in t[:400]:
            if q in n(re.sub(r"<!--.*?-->", " ", t.split("Owner wrote:", 1)[1], flags=re.S)): return True
        if ("Owner, in the team chat" in t[:200] or "Owner, passed on by their remote chat" in t[:200]) and q in n(re.sub(r"<!--.*?-->", " ", t, flags=re.S)): return True
    return False
def add(new, replaces, path=None, box=None):
    """new = {id, who, when, holds, quote, date, examples}. The replaced ones stay in the file, marked, and are never found again."""
    path = path or HERE + "/decisions.json"; A = json.load(open(path)); live = {c["id"]: c for c in A if c["state"] == "in force"}
    for k in ("id", "when", "holds", "date"):
        if not str(new.get(k, "")).strip(): raise ValueError("missing: " + k)
    if not said(str(new.get("quote", "")), box): raise ValueError("the quote is not in any message Owner wrote in the browser chat: only their own words, at least three, make a decision")
    gone = [r for r in replaces if r not in live]
    if gone: raise ValueError("not in force: " + ", ".join(gone))
    if new["id"] in {c["id"] for c in A}: raise ValueError("this id was used before")
    for r in replaces: live[r]["state"] = "replaced by " + new["id"]
    A.append({"who": "all", "quote": "", "examples": [], "his": [], **new, "replaces": list(replaces), "state": "in force"})
    with open(path + ".new", "w") as f: json.dump(A, f, indent=1, ensure_ascii=False)
    os.chmod(path + ".new", os.stat(path).st_mode & 0o777); os.replace(path + ".new", path)
    if path == HERE + "/decisions.json":
        try: index(load())
        except OSError: print("(the model is away: the search data are made at the next look-up)")
def line(c): return "- " + c["holds"] + (f' (Owner, {c["date"]}: "{c["quote"]}")' if c["quote"] and c["date"] else "")
if __name__ == "__main__":
    a = sys.argv[1:]; t = sys.stdin.read().strip() if a and a[0] in ("find", "owner", "near") else ""
    if a == ["find"] or a == ["owner"]: print("\n".join(line(c) for c in find(t, his=a == ["owner"])))
    elif a == ["near"]: print("Does the new decision contradict one of these? Then name it when you add it.\n" + "\n".join(f"{c['id']}: {c['holds']}" for c in near(t)))
    elif a[:1] == ["add"] and len(a) >= 2: 
        try: add(json.load(open(a[1])), a[2:])
        except ValueError as e: sys.exit(f"NOT recorded: {e}")
        print("recorded" + (", replaces " + ", ".join(a[2:]) if a[2:] else ""))
    else: sys.exit(__doc__)
