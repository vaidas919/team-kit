import fcntl, hashlib, http.client, json, os, re, secrets, select, shutil, signal, stat, subprocess, sys, time, urllib.request
HOME = os.environ.get("DOOR_HOME", "@TEAM_HOME@"); BOX = HOME + "/TeamBox"; SHARED = BOX + "/shared"
STATE = HOME + "/.team-runner/door"; LOG = BOX + "/chat-host/data/messages.jsonl"; KEYF = HOME + "/.team-keys/forgejo"
TRIES = int(os.environ.get("DOOR_TRIES", "45")); DOCKER = os.environ.get("DOOR_DOCKER", "@DOCKER@"); FORGE = os.environ.get("DOOR_FORGE", "http://127.0.0.1:@FORGE_PORT@")
ENV = {"PATH": "@BIN@:/usr/bin:/bin", "HOME": HOME, "DOCKER_HOST": "@SOCK@"}
MEMBERS = {"builder", "maker", "reviewer", "lead"}
PROGREPO = "team-handbook"
MODELNET = "try-model-net"; MODELSUBNET = "@TRY_SUBNET@"; MODELIP = "@TRY_NET@.3"
SEEN = {"chat", "memory", "memory-embed", "fwd-forge", "forgejo", "api-gateway", "egress-proxy", "gw-builder", "gw-maker", "gw-reviewer", "gw-lead", "gw-architect"}
RESTART = {"memory", "memory-embed", "forgejo"}
PROGS = {"memory": ({"memory.py": BOX + "/memory/prog/memory.py"}, "memory", False),
         "chat": ({n: BOX + "/chat-host/app/" + n for n in ("server.js", "local-first.js", "public/app.js", "public/style.css", "public/index.html")}, "chat", False)}
class No(Exception): pass
class Stopped(BaseException): pass
def quiet(): signal.signal(signal.SIGTERM, signal.SIG_IGN); signal.signal(signal.SIGINT, signal.SIG_IGN)
def onstop(*_): quiet(); raise Stopped()
def sha(b): return hashlib.sha256(b).hexdigest()
def dock(*a, inp=None, t=60, keep=200000, most=20 << 20):
    """Runs docker, keeps only the last part of what it prints, ends it when it prints more than `most` or takes longer than t."""
    p = subprocess.Popen([DOCKER, *a], stdin=subprocess.PIPE if inp is not None else subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=ENV)
    end = time.time() + t; out = b""; n = 0; left = memoryview(inp or b"")
    try:
        if inp is not None: os.set_blocking(p.stdin.fileno(), False)
        while True:
            if time.time() >= end: raise subprocess.TimeoutExpired("docker", t)
            rd, wr, _ = select.select([p.stdout], [p.stdin] if inp is not None and not p.stdin.closed else [], [], min(1, max(.01, end - time.time())))
            if wr:
                try: left = left[os.write(p.stdin.fileno(), left[:65536]):] if left else left
                except BlockingIOError: pass
                except OSError: left = left[:0]
                if not left:
                    try: p.stdin.close()
                    except OSError: pass
            if rd:
                x = os.read(p.stdout.fileno(), 65536)
                if not x: break
                n += len(x); out = (out + x)[-keep:]
                if n > most: raise No(f"stopped: it printed more than {most >> 20} MB. The end of it:\n" + out[-2000:].decode("utf-8", "replace"))
        return p.wait(timeout=max(1, end - time.time())), out.decode("utf-8", "replace")
    finally:
        if p.poll() is None: p.kill(); p.wait()
        p.stdout.close()
def inshared(p, cap=4 << 20):
    """Bytes of a plain file under /shared. Opened part by part, never through a link; read once, so what is checked is what is used."""
    parts = str(p).removeprefix("/shared/").split("/") if sys.version_info >= (3, 9) else []
    if not str(p).startswith("/shared/") or any(x in ("", ".", "..") for x in parts): raise No(f"{p}: give a path under /shared")
    fd = os.open(SHARED, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for x in parts[:-1]: n = os.open(x, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd); os.close(fd); fd = n
        f = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    except OSError as e: raise No(f"{p}: {e.strerror}")
    finally: os.close(fd)
    with os.fdopen(f, "rb") as h:
        st = os.fstat(h.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_size > cap: raise No(f"{p}: not a plain file, or larger than {cap >> 20} MB")
        return h.read(cap + 1)
def msgs():
    for l in open(LOG, "rb"):
        try: m = json.loads(l)
        except ValueError: continue
        if isinstance(m, dict): yield m
DAY = 86400
BACK = re.compile(r"\b(no|nope|not|never|don.?t|stop|wait|cancel|hold|undo|leave|forget|later|wrong|mistake|instead|pause|revert|withdraw|cancelled|canceled|abort|reject|tomorrow|didn.?t|first|think|(changed|change) my mind)\b")
def consent(phrase, words, facts):
    """Owner's yes for exactly this job. Their answer names the job itself, so a forged or misleading question cannot turn it into a yes for
    something else. First call: make the number and ask. Later call with the same facts: look for their answer, use it once. A question lasts one day."""
    os.makedirs(STATE, 0o700, exist_ok=True)
    for f in os.listdir(STATE):
        if f.startswith("ask-") and time.time() - os.lstat(f"{STATE}/{f}").st_mtime > DAY: os.unlink(f"{STATE}/{f}")
    p = f"{STATE}/ask-{sha(json.dumps([phrase, facts], sort_keys=True).encode())[:32]}.json"
    try: a = json.load(open(p))
    except (OSError, ValueError): a = None
    if a:
        want = f"yes {phrase} {a['no']}"; yes = wordy = off = False
        for m in msgs():
            t = re.sub(r"^@architect\s+", "", " ".join(str(m.get("text", "")).lower().split())).rstrip(".!")
            if m.get("from") != "owner": continue
            if t == want: yes = True; off = False
            elif yes and (a["no"] in t or phrase in t or BACK.search(t)): off = True
            elif want in t: wordy = True
        if off: os.unlink(p); raise No("Owner wrote something after their yes that may take it back, so it was not used. Ask them what they want; only if they still want it, send the request again: they get a new question.")
        if yes: os.unlink(p); return
        if wordy: raise No(f"Owner's answer has more in it than the one line, so it does not count. Ask them to send only this, as a new message: {want}")
        raise No(f"waiting for Owner: they have not answered \"{want}\" yet. Do not ask again; send this request again after their answer.")
    old = " ".join(str(m.get("text", "")) for m in msgs() if m.get("from") == "owner"); no = str(secrets.randbelow(9000) + 1000)
    for _ in range(200):
        if no not in old: break
        no = str(secrets.randbelow(900000) + 100000)
    a = {"no": no}
    with open(p, "w") as f: json.dump(a, f)
    raise Ask(f"Your yes is needed: {words} To allow exactly this, send only this line, as a new message:\n\nyes {phrase} {a['no']}")
class Ask(Exception): pass
def answers(name):
    path = "/status" if name == "memory" else "/"; port = {"memory": 8090, "chat": 7800}[name]
    code = f"import urllib.request as u\ntry: print(u.urlopen('http://127.0.0.1:{port}{path}',timeout=4).status)\nexcept u.HTTPError as e: print(e.code)" if name == "memory" else \
           f"fetch('http://127.0.0.1:{port}{path}',{{signal:AbortSignal.timeout(4000)}}).then(r=>console.log(r.status)).catch(()=>console.log(0))"
    for _ in range(TRIES):
        c, o = dock("exec", name, *(("python3", "-I", "-c", code) if name == "memory" else ("node", "-e", code)), t=20)
        if c == 0 and o.strip() == ("200" if name == "memory" else "401"): return True
        time.sleep(2)
    return False
TRIAL = r"""const {spawn}=require('child_process'),fs=require('fs');fs.mkdirSync('/tmp/d');fs.mkdirSync('/tmp/i');
const pw=require('crypto').randomBytes(12).toString('hex');fs.writeFileSync('/tmp/pw',pw+'\n');
const env={PATH:process.env.PATH,PORT:'18777',HOST:'127.0.0.1',DATA_DIR:'/tmp/d',INBOX_DIR:'/tmp/d',IN_DIR:'/tmp/i',PASSWORD_FILE:'/tmp/pw',VIEWER_PASSWORD_FILE:'/tmp/none',AGENTS:'builder,maker',LOCAL_ANSWERS:'off'};
let log='';const p=spawn(process.execPath,['/app/server.js'],{env});p.stdout.on('data',d=>log+=d);p.stderr.on('data',d=>log+=d);
const g=async(u,k,body)=>{const r=await fetch('http://127.0.0.1:18777'+u,{method:body?'POST':'GET',headers:{Authorization:'Basic '+Buffer.from('owner:'+k).toString('base64'),...(body?{'Content-Type':'application/json'}:{})},body:body&&JSON.stringify(body),signal:AbortSignal.timeout(8000)});return[r.status,await r.text()]};
(async()=>{let bad='does not start';for(let i=0;i<60;i++){try{await g('/',pw);bad='';break}catch{await new Promise(r=>setTimeout(r,250))}}
if(!bad){const a=await g('/',pw),b=await g('/app.js',pw),w=await g('/','wrong'),s=await g('/api/send',pw,{to:'builder',text:'door trial'}),c=await g('/api/messages',pw);
if(a[0]!==200||!a[1].includes('app.js'))bad='page';else if(b[0]!==200||b[1].length<1000)bad='page program';else if(w[0]!==401)bad='lets a wrong password in';else if(s[0]!==200)bad='sending';else if(c[0]!==200||!c[1].includes('door trial'))bad='messages'}
console.log(bad?'TRIAL FAILED: '+bad+'\n'+log.slice(-1500):'TRIAL OK');p.kill('SIGKILL');process.exit(0)})().catch(e=>{console.log('TRIAL FAILED: '+e.message);process.exit(0)});"""
def trial(new):
    """The new chat app must first work in a throwaway copy: no network, no data, a made-up password. Their real password is never used."""
    d = f"{BOX}/door-trial"; shutil.rmtree(d, ignore_errors=True); live = BOX + "/chat-host/app"; name = "door-try-" + secrets.token_hex(4)
    try:
        for sub in ("", "/public"):
            os.makedirs(d + sub, 0o755)
            for n in os.listdir(live + sub):
                p = f"{live}{sub}/{n}"
                if os.path.isfile(p) and not os.path.islink(p) and not n.startswith("recall-"): shutil.copyfile(p, f"{d}{sub}/{n}")
        for n, b in new.items():
            with open(f"{d}/{n}", "wb") as f: f.write(b)
        for top, ds, fs in os.walk(d):
            for x in ds: os.chmod(f"{top}/{x}", 0o755)
            for x in fs: os.chmod(f"{top}/{x}", 0o644)
        c, img = dock("inspect", "-f", "{{.Image}}", "chat")
        if c: raise No("the chat's image is not there")
        try: c, o = dock("run", "--rm", "-i", "--init", "--log-driver", "none", "--name", name, "--network", "none", "--user", "1000:1000", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
                         "--tmpfs", "/tmp:size=64m", "--memory", "512m", "--memory-swap", "512m", "--pids-limit", "128", "-v", f"{d}:/app:ro", "--entrypoint", "timeout", img.strip(), "-s", "KILL", "60", "node", "-", inp=TRIAL.encode(), t=75)
        except subprocess.TimeoutExpired: o = "TRIAL FAILED: too slow"
        finally: dock("rm", "-f", name)
        if o.strip() != "TRIAL OK": raise No("the new chat app did not pass its trial, nothing was changed: " + o[-1800:])
    finally: shutil.rmtree(d, ignore_errors=True)
def dmode(d): return 0o555 if d.startswith(BOX + "/chat-host/app") else 0o700
def swap(dst, b):
    d = os.path.dirname(dst); dm = dmode(d); fm = stat.S_IMODE(os.stat(dst).st_mode) if os.path.exists(dst) else 0o444; t = dst + ".door-new"
    os.chmod(d, dm | 0o200)
    try:
        if os.path.lexists(t): os.unlink(t)
        fd = os.open(t, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "wb") as f: f.write(b); f.flush(); os.fsync(f.fileno())
        os.chmod(t, fm); os.replace(t, dst)
    finally: os.chmod(d, dm)
def look(r):
    n = r.get("name")
    if not n: return dock("ps", "-a", "--format", "{{.Names}}  {{.Status}}")[1] + "\n" + dock("stats", "--no-stream", "--format", "{{.Name}}  cpu {{.CPUPerc}}  memory {{.MemUsage}}")[1]
    if n not in SEEN: raise No("name: one of " + ", ".join(sorted(SEEN)))
    if n == "api-gateway": raise No("the key container's log is not shown")
    return re.sub(r"(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])", "[hidden]", dock("logs", "--tail", str(min(2000, max(1, int(r.get("lines", 100))))), n)[1])
def restart(r):
    if r.get("name") not in RESTART: raise No("name: one of " + ", ".join(sorted(RESTART)))
    c, o = dock("restart", r["name"], t=90); return "restarted" if c == 0 else "not restarted: " + o
def tryit(r):
    """A script from /shared in a throwaway container: no rights, read-only, no network. With "net": true it stands on Architect's own network
    place and reaches what they reach themselves (local model, memory, Forgejo, their model gateway): they run only scripts they have read."""
    b = inshared(r.get("script")); w = r.get("with")
    if r.get("sha256") != sha(b): raise No(f"sha256: give the checksum of the script you have read; the file is now {sha(b)}")
    src = {"python": "memory", "node": "chat"}.get(w) if isinstance(w, str) else None
    if not src: raise No("with: python or node")
    c, img = dock("inspect", "-f", "{{.Image}}", src)
    if c: raise No("the image is not there")
    name = "door-try-" + secrets.token_hex(4); secs = min(600, max(5, int(r.get("seconds", 60))))
    run = ("python3", "-I", "-") if src == "memory" else ("node", "-")
    try: c, o = dock("run", "--rm", "-i", "--init", "--log-driver", "none", "--name", name, "--network", "container:gw-architect" if r.get("net") is True else "none", "--user", "1000:1000", "--cap-drop", "ALL",
                     "--security-opt", "no-new-privileges", "--read-only", "--tmpfs", "/tmp:size=64m", "--memory", "512m", "--memory-swap", "512m", "--cpus", "1", "--pids-limit", "128",
                     "--entrypoint", "timeout", img.strip(), "-s", "KILL", str(secs), *run, inp=b, t=secs + 15)
    except subprocess.TimeoutExpired: c, o = 137, ""
    finally: dock("rm", "-f", name)
    return f"stopped after {secs} seconds\n{o}" if c == 137 else f"exit {c}\n{o}"
def install(r):
    if not isinstance(r.get("what"), str) or r["what"] not in PROGS: raise No("what: memory or chat")
    places, box, yes = PROGS[r["what"]]; p, head, ok, new = approved(r.get("number"), r["what"]); who = ", ".join(ok); shas = {n: sha(b) for n, b in sorted(new.items())}
    if r["what"] == "chat":
        trial(new); h2, ok, n2 = approved(r["number"], r["what"])[1:]; who = ", ".join(ok)
        if h2 != head or n2 != new: raise No("the request changed meanwhile; look again")
        if yes: consent(f"install chat {head[:6]}", f"install a new version of the team chat itself ({', '.join(shas)}; version {head[:6]}, request {r['number']}), approved by {who}. The old version is kept and comes back by itself if the new one does not answer.", shas)
    old = {n: (open(places[n], "rb").read() if os.path.exists(places[n]) else None) for n in new}
    os.makedirs(BOX + "/door-backup", 0o700, exist_ok=True); bk = f"{BOX}/door-backup/{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}-{r['what']}"
    for n, b in old.items():
        if b is not None: 
            os.makedirs(os.path.dirname(f"{bk}/{n}"), 0o700, exist_ok=True)
            with open(f"{bk}/{n}", "wb") as f: f.write(b); f.flush(); os.fsync(f.fileno())
    for x in sorted(d for d in os.listdir(BOX + "/door-backup") if re.fullmatch(r"\d{8}T\d{6}Z-" + r["what"], d))[:-3]: shutil.rmtree(f"{BOX}/door-backup/{x}")
    j = {"what": r["what"], "backup": bk, "had": {n: sha(b) if b is not None else "" for n, b in old.items()}}; os.makedirs(STATE, 0o700, exist_ok=True)
    with open(JOURNAL + ".new", "w") as f: json.dump(j, f); f.flush(); os.fsync(f.fileno())
    os.replace(JOURNAL + ".new", JOURNAL)
    for n, b in new.items(): swap(places[n], b)
    c, o = dock("restart", box, t=90)
    if c == 0 and answers(box): quiet(); os.unlink(JOURNAL); return f"installed and answering: {', '.join(shas)} from request {r['number']}, version {head[:10]}, approved by {who}. The old version is in {bk.replace(HOME, '~')}."
    lg = dock("logs", "--tail", "30", box)[1]
    return "NOT installed: the new version did not answer. " + undo() + "\n" + lg
JOURNAL = STATE + "/installing.json"
def undo():
    """Puts the old version back after an install that did not finish. Nothing to do when there is no journal."""
    try: j = json.load(open(JOURNAL))
    except FileNotFoundError: return ""
    places, box, _ = PROGS[j["what"]]; old = {n: open(f"{j['backup']}/{n}", "rb").read() for n, h in j["had"].items() if h}
    if any(sha(b) != j["had"][n] for n, b in old.items()): raise ValueError("the kept copy is damaged")
    for n in j["had"]:
        if n in old: swap(places[n], old[n])
        elif os.path.exists(places[n]):
            d = os.path.dirname(places[n]); m = dmode(d); os.chmod(d, m | 0o200)
            try: os.unlink(places[n])
            finally: os.chmod(d, m)
    try: dock("restart", box, t=90); ok = answers(box)
    except (subprocess.TimeoutExpired, OSError, No): ok = False
    os.unlink(JOURNAL); return f"The old {j['what']} version is back and " + ("answers." if ok else "DOES NOT ANSWER: tell Owner.")
def key():
    try: k = open(KEYF).read().strip()
    except OSError: raise No("the Forgejo key is not there")
    if not re.fullmatch(r"[0-9a-f]{40}", k): raise No("the Forgejo key does not look like one")
    return k
class Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a): return None
def api(path, plain=False):
    q = urllib.request.Request(FORGE + "/api/v1" + path, headers={"Authorization": "token " + key()})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({}), Stay).open(q, timeout=30) as h: b = h.read((8 << 20) + 1)
    except urllib.error.HTTPError as e:
        if plain and e.code == 404: return None
        raise No(f"Forgejo answered {e.code} to {path}")
    except (OSError, http.client.HTTPException): raise No("Forgejo does not answer")
    if len(b) > 8 << 20: raise No("the answer is too big")
    if plain: return b
    return json.loads(b) if b else {}
def pages(path):
    out = []; seen = set()
    for k in range(1, 200):
        new = [x for x in api(f"{path}?limit=50&page={k}") or [] if x.get("id", x.get("filename")) not in seen]
        if not new: return out
        out += new; seen |= {x.get("id", x.get("filename")) for x in new}
    raise No("too much to read")
def raw(path, ref): return api(f"/repos/Owner/{PROGREPO}/raw/{path}?ref={ref}", plain=True)
def approved(n, what):
    """The new files of a request on Forgejo and the two members who formally approved exactly them. What a page shows a reviewer depends on branches,
    history and settings that one member can bend, so nothing is built on it: each approval names, by checksum, the two files the reviewer compared
    themselves, the one that runs now and the new one. Who wrote or pushed what cannot be known for certain either: TWO different members, not its
    opener, must approve, always, so one member alone never gets anything through. One open objection refuses."""
    if type(n) is not int or n < 1: raise No("number: a whole number")
    base = f"/repos/Owner/{PROGREPO}/pulls/{n}"; p = api(base); head = p["head"]["sha"]; last = {}; places = PROGS[what][0]
    if not re.fullmatch(r"[0-9a-f]{40}", head): raise No("odd version")
    if p.get("state") != "open" and not p.get("merged"): raise No("that request was closed without merging")
    new = {}; lines = []
    for f, place in sorted(places.items()):
        b = raw(f"programs/{what}/{f}", head); now = open(place, "rb").read() if os.path.exists(place) else None
        if b is not None and b != now: new[f] = b; lines.append(f"install {f} from {sha(now) if now is not None else 'none'} to {sha(b)}")
    if not new: raise No(f"nothing to install: programs/{what}/ in request {n} is what already runs, or is not there")
    for v in sorted(pages(base + "/reviews"), key=lambda v: v["id"]):
        if v.get("state") in ("APPROVED", "REQUEST_CHANGES"): last[v["user"]["login"]] = v
    no = sorted(u for u, v in last.items() if v["state"] == "REQUEST_CHANGES" and not v.get("dismissed"))
    if no: raise No("changes are still asked for by " + ", ".join(no))
    good = {u: [l.strip(" \r") for l in str(v.get("body", "")).split("\n")] for u, v in last.items() if u in MEMBERS and u != p["user"]["login"] and v["state"] == "APPROVED" and v.get("commit_id") == head and not v.get("dismissed") and not v.get("stale")}
    ok = sorted(u for u, w in good.items() if all(l in w for l in lines))
    if len(ok) < 2:
        raise No(f"needs formal approvals on Forgejo of its newest state ({head[:10]}) by two different members other than its opener. It has {len(ok)}" + (f" ({len(good) - len(ok)} more without the right lines)" if len(good) > len(ok) else "")
                 + f". Each approval has in its text, for each of these files ({', '.join(new)}), a line of its own: install FILE from SHA256 to SHA256, the first of the file that runs now, the second of the new one (or the word none if nothing runs yet). The reviewer compares these two files themselves, all of it, and works out both checksums from the files they compared; never from a message or a page. A forgotten line needs a new approval, editing does not count")
    return p, head, ok, new
PUBKEY = os.environ.get("DOOR_PUBKEY", HOME + "/.team-keys/backup-public.pem")
BACKUP_OUT = os.environ.get("DOOR_BACKUP_OUT", "@DROP_DIR@"); OPTIONAL = os.environ.get("DOOR_OPTIONAL_FILE", HOME + "/.team-keys/backup-optional.txt")
INDEX = os.environ.get("DOOR_INDEX", BOX + "/memory/record")
BASH = os.environ.get("DOOR_BASH", "/bin/bash")
def pinned(path, want, cap, what):
    """Bytes of a file under /shared whose sha256 the asker names. The bytes checked are the bytes used: nobody reads the file a second time."""
    b = inshared(path, cap)
    if not isinstance(want, str) or want != sha(b): raise No(f"{what} sha256: give the checksum of the file you have read; the file is now {sha(b)}")
    return b
def reviewed(r, what, cap=1 << 20):
    """A script that runs on the Mac or next to Architect's gateway needs two members who did not open the request. It is read from request r["pr"] in
    team-handbook at scripts/<what>/<file> (head commit); the checksum in the request must equal it, and two different members other than the opener must have
    approved that head commit with the line: run KIND FILE sha256 SHA256 (KIND = backup or try-model) (SHA256 of the file they compared). One open objection refuses."""
    n = r.get("pr"); f = r.get("file"); want = r.get("sha256")
    if type(n) is not int or n < 1: raise No("pr: the number of the team-handbook request that holds the script")
    if not isinstance(f, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", f) or (what == "backup" and not (f.startswith("backup-") and f.endswith(".sh"))): raise No("file: a plain file name" + (" backup-*.sh" if what == "backup" else ""))
    base = f"/repos/Owner/{PROGREPO}/pulls/{n}"; p = api(base); head = p["head"]["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", head): raise No("odd version")
    if p.get("state") != "open" and not p.get("merged"): raise No("that request was closed without merging")
    b = raw(f"scripts/{what}/{f}", head)
    if b is None or len(b) > cap: raise No(f"scripts/{what}/{f} is not in request {n} (or too big)")
    if not isinstance(want, str) or want != sha(b): raise No(f"sha256: give the checksum of the script you have read; the file in request {n} is {sha(b)}")
    last = {}
    for v in sorted(pages(base + "/reviews"), key=lambda v: v["id"]):
        if v.get("state") in ("APPROVED", "REQUEST_CHANGES"): last[v["user"]["login"]] = v
    no = sorted(u for u, v in last.items() if v["state"] == "REQUEST_CHANGES" and not v.get("dismissed"))
    if no: raise No("changes are still asked for by " + ", ".join(no))
    line = f"run {what} {f} sha256 {want}"
    ok = sorted(u for u, v in last.items() if u in MEMBERS and u != p["user"]["login"] and v["state"] == "APPROVED" and v.get("commit_id") == head and not v.get("dismissed") and not v.get("stale")
                and line in [l.strip(" \r") for l in str(v.get("body", "")).split("\n")])
    if len(ok) < 2: raise No(f"needs formal approvals on Forgejo of the newest state ({head[:10]}) by two different members other than its opener, each with the line: {line} (the kind comes first). It has {len(ok)}")
    return b
def backup(r):
    """Runs one pinned backup script once, in the @TEAM_USER@ account. It makes the encrypted set in BACKUP_OUT and uploads nothing
    (copying a set anywhere else is not this job). Fixed: the script's place, the interpreter, the environment,
    the folders, the public key. From the request only the PR number, file name and checksum, all checked against the two approvals, none handed to a shell."""
    b = reviewed(r, "backup")
    if not os.path.isfile(PUBKEY) or os.path.islink(PUBKEY): raise No("the public key file is not there: nothing was run")
    if not os.path.isdir(BACKUP_OUT): raise No("the output folder is not there")
    d = f"{STATE}/backup-{secrets.token_hex(4)}"; os.makedirs(d, 0o700); f = d + "/run.sh"
    env = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin:@BIN@", "HOME": HOME, "PUBKEY": PUBKEY, "OUT": BACKUP_OUT, "LC_ALL": "C"}
    if os.path.isfile(OPTIONAL) and not os.path.islink(OPTIONAL):
        if time.time() - os.stat(OPTIONAL).st_mtime > DAY: raise No("the optional-files list is older than a day: nothing was run (make it fresh, so an old file is not packed again unseen)")
        env["OPTIONAL_FILE"] = OPTIONAL
    try:
        with open(f, "wb") as h: h.write(b)
        p = subprocess.Popen([BASH, f], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, cwd=d, start_new_session=True)
        out = b""; end = time.time() + 800
        try:
            while True:
                if time.time() >= end: raise subprocess.TimeoutExpired("backup", 800)
                rd, _, _ = select.select([p.stdout], [], [], 1)
                if rd:
                    x = os.read(p.stdout.fileno(), 65536)
                    if not x: break
                    out = (out + x)[-400000:]
            code = p.wait(timeout=30)
        except BaseException:
            try: os.killpg(p.pid, signal.SIGKILL)
            except OSError: pass
            p.wait(); raise
        finally: p.stdout.close()
    except subprocess.TimeoutExpired: raise No("the backup took longer than 800 seconds (the runner stops a job at 900) and was stopped; no set is complete")
    finally: shutil.rmtree(d, ignore_errors=True)
    t = out.decode("utf-8", "replace"); lines = [l for l in t.splitlines() if l.strip()]
    keep = [l for l in lines if l.startswith(("NOTE", "ERROR"))]; found = [l for l in lines if l.startswith("files found in sources:")]
    ok = code == 0 and len(found) == 1 and re.fullmatch(r"files found in sources: (\d+); files in archive: (\d+)", found[0].strip()) and len(set(re.findall(r"\d+", found[0]))) == 1
    rep = f"exit code {code}\n" + "\n".join(found + keep[:50] + lines[-1:])
    if not ok: raise No("FAILED (anything but exit 0 and found = archived is a failure). " + rep)
    return "backup finished, nothing uploaded.\n" + rep
IDXC = "memory"; IDXTMP = "/idx/tmp"
IDXCODE = ("import sqlite3,os\n" "os.makedirs('/idx/tmp',exist_ok=True)\n" "t='/idx/tmp/mem-copy.db'\n"
           "[os.unlink(t+x) for x in ('','-wal','-shm','-journal') if os.path.exists(t+x)]\n"
           "a=sqlite3.connect('file:/idx/mem.db?mode=ro',uri=True,timeout=30);b=sqlite3.connect(t);a.backup(b);b.execute('PRAGMA journal_mode=DELETE');b.close();a.close()\n"
           "print('copied',os.path.getsize(t))\n")
def copyindex(dst):
    """Copies the live search index with SQLite's own backup, run inside the memory container into /idx/tmp (journal_mode=DELETE: it opens read-only
    in a read-only folder), takes the file out with docker cp, and removes the one in the container, also when it fails."""
    try:
        c, o = dock("exec", IDXC, "python3", "-I", "-c", IDXCODE, t=120)
        if c or "copied" not in o: raise No(f"the index could not be copied inside {IDXC} ({o[-100:].strip()}): nothing was run")
        c, o = dock("cp", f"{IDXC}:{IDXTMP}/mem-copy.db", dst, t=120)
        if c: raise No(f"the index copy could not be taken out ({o[-100:].strip()}): nothing was run")
    finally: dock("exec", IDXC, "rm", "-f", IDXTMP + "/mem-copy.db", IDXTMP + "/mem-copy.db-wal", IDXTMP + "/mem-copy.db-shm", IDXTMP + "/mem-copy.db-journal", t=30)
def trymodel(r):
    """A script from /shared that asks the local model, in a throwaway container: no rights, read-only, no Mac folders. It stands on its own internal network (no route out; it reaches only the local model's window, fwd-forge:11434) and has the record read-only at /mem and a COPY of the index (mem.db) read-only at /idx. The script comes from a two-approval request (reviewed); the questions file is pinned by sha256 (a checksum, not a review: a changed questions file only needs its new checksum in the request). The questions are data in a file mounted read-only at /q/questions.jsonl; they are never an argument, a path or a shell word. No index = no run."""
    b = reviewed(r, "try-model"); q = pinned(r.get("questions"), r.get("qsha256"), 1 << 20, "questions"); w = r.get("with")
    src = {"python": "memory", "node": "chat"}.get(w) if isinstance(w, str) else None
    if not src: raise No("with: python or node")
    if not os.path.isdir(INDEX) or os.path.islink(INDEX) or not os.listdir(INDEX): raise No("the search index is not there or is empty: nothing was run (it fails closed, no question is asked)")
    c, img = dock("inspect", "-f", "{{.Image}}", src)
    if c: raise No("the image is not there")
    c, n = dock("network", "inspect", "-f", "{{.Internal}} {{range .IPAM.Config}}{{.Subnet}} {{end}}{{index .Options \"com.docker.network.bridge.gateway_mode_ipv4\"}}", MODELNET)
    if c or n.split() != ["true", MODELSUBNET, "isolated"]: raise No(f"the docker network {MODELNET} is not there, not internal, not {MODELSUBNET}, or not made with gateway_mode_ipv4=isolated: nothing was run (forge-reach makes it)")
    t0 = time.time(); want = max(5, int(r.get("seconds", 300)))
    d = f"{BOX}/door-q-{secrets.token_hex(4)}"; os.makedirs(d, 0o755); name = "door-try-" + secrets.token_hex(4)
    run = ("python3", "-I", "-") if src == "memory" else ("node", "-")
    try:
        with open(d + "/questions.jsonl", "wb") as h: h.write(q)
        os.chmod(d + "/questions.jsonl", 0o444); os.makedirs(d + "/idx"); copyindex(d + "/idx/mem.db")
        secs = min(want, int(780 - (time.time() - t0)))
        if secs < 5: raise No("the index copy used up the time limit: nothing was run")
        os.chmod(d + "/idx/mem.db", 0o444); os.chmod(d + "/idx", 0o555); os.chmod(d, 0o555)
        try: c, o = dock("run", "--rm", "-i", "--init", "--log-driver", "none", "--name", name, "--network", MODELNET, "--ip", MODELIP, "--user", "1000:1000", "--cap-drop", "ALL",
                         "--security-opt", "no-new-privileges", "--read-only", "--tmpfs", "/tmp:size=64m", "--memory", "512m", "--memory-swap", "512m", "--cpus", "1", "--pids-limit", "128",
                         "-v", f"{INDEX}:/mem:ro", "-v", f"{d}/questions.jsonl:/q/questions.jsonl:ro", "-v", f"{d}/idx:/idx:ro", "--entrypoint", "timeout", img.strip(), "-s", "KILL", str(secs), *run, inp=b, t=secs + 15)
        except subprocess.TimeoutExpired: c, o = 137, ""
        finally: dock("rm", "-f", name)
    finally:
        os.chmod(d, 0o755)
        if os.path.isdir(d + "/idx"): os.chmod(d + "/idx", 0o755)
        shutil.rmtree(d, ignore_errors=True)
    return f"stopped after {secs} seconds\n{o}" if c == 137 else f"exit {c}\n{o}"
def sizes(r):
    """Read-only. Fixed folders and fixed commands; nothing from the request (r) is read."""
    AREAS = {"vms": "@VM_DATA@", "team": BOX, "models": HOME + "/.ollama", "backups": BOX + "/backups"}
    def du_kb(p):
        try:
            c = subprocess.run(["/usr/bin/du", "-sk", p], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120, env=ENV)
        except subprocess.TimeoutExpired:
            return None, "TIMEOUT"
        t = c.stdout.split()
        if not t or not t[0].isdigit(): return None, "ERR"
        return int(t[0]), ("ERR partial" if c.returncode else "")
    o = []; tot = 0; bad = False
    for k, p in AREAS.items():
        kb, flag = du_kb(p)
        if k == "backups" and p.startswith(BOX + "/"):
            o.append(f"backups {kb if kb is not None else '?'} (inside team, not added) {flag}".rstrip()); continue
        if kb is None: o.append(f"{k} ? {flag}"); bad = True; continue
        o.append(f"{k} {kb} {flag}".rstrip()); tot += kb; bad = bad or bool(flag)
    try: c, t = dock("system", "df", t=60)
    except (OSError, subprocess.TimeoutExpired): c, t = 1, ""
    o.append("docker system df (team-vm):\n" + t[-3000:] if c == 0 else "docker system df: failed")
    return ("\n".join(o) + f"\nTOTAL {tot}" + (" (INCOMPLETE: see ?/ERR/TIMEOUT)" if bad else ""))[:12000]
def release(r):
    """The owner names releases in TeamBox/team-tools/architect/release.json: {"NAME": {"repo": "owner/name", "cmd": ["bin/release", "{commit}"], "remote": "origin",
    "keys": "FOLDER under TeamBox/secrets", "pass": {"entry": "file in that folder"}, "env": {"VAR": "value"}, "input": "y\n", "seconds": 840}}.
    The job takes {"name": NAME, "commit": 40 hex}: a commit on that repo's main, checked out fresh, the command run there as the team; a pass
    stand-in serves the named entries from the folder. Their contents never come back in the answer."""
    try: cfg = json.load(open(BOX + "/team-tools/architect/release.json"))
    except (OSError, ValueError): raise No("no releases are set up (TeamBox/team-tools/architect/release.json)")
    n = r.get("name"); c = cfg.get(n) if isinstance(n, str) else None
    if not isinstance(c, dict): raise No("name: one of " + ", ".join(sorted(cfg)))
    commit = r.get("commit")
    if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{40}", commit): raise No("commit: the full 40-character id of a commit on main")
    repo = c["repo"]; rem = c.get("remote", "origin"); kd = BOX + "/secrets/" + c.get("keys", "")
    if not re.fullmatch(r"[A-Za-z0-9._-]+/[A-Za-z0-9._-]+", repo) or not re.fullmatch(r"[A-Za-z0-9._-]+", rem): raise No("release.json: bad repo or remote")
    tok = open(KEYF).read().split()[0]; work = os.path.join(STATE, "release-" + secrets.token_hex(4)); os.makedirs(work, 0o700)
    hide = [tok]
    try:
        url = FORGE.replace("://", "://x:" + tok + "@") + "/" + repo + ".git"; git = lambda *a, t=300: subprocess.run(["git", *a], cwd=work, env=ENV, capture_output=True, text=True, timeout=t)
        g = git("clone", "-q", "-o", rem, url, "src")
        if g.returncode: raise No("clone failed: " + g.stderr.replace(tok, "[hidden]")[-300:])
        src = work + "/src"; run = lambda *a: subprocess.run(["git", "-C", src, *a], env=ENV, capture_output=True, text=True)
        if run("merge-base", "--is-ancestor", commit, rem + "/main").returncode: raise No(commit[:7] + " is not on main")
        run("checkout", "-q", commit); run("remote", "set-url", rem, FORGE + "/" + repo + ".git")
        os.makedirs(work + "/bin", 0o700); os.makedirs(work + "/tmp", 0o700); m = c.get("pass", {})
        for f in m.values():
            if not re.fullmatch(r"[A-Za-z0-9._-]+", f): raise No("release.json: bad pass file name")
            hide += [x for x in open(os.path.join(kd, f), errors="replace").read().split() if len(x) >= 8]
        with open(work + "/bin/pass", "w") as f:
            f.write("#!/bin/bash\n[ \"$1\" = show ] || exit 1\ncase \"$2\" in\n" + "".join(f"  {json.dumps(e)}) exec cat {json.dumps(os.path.join(kd, v))};;\n" for e, v in m.items()) + "  *) exit 1;;\nesac\n")
        os.chmod(work + "/bin/pass", 0o700)
        env = dict(ENV, PATH=work + "/bin:" + ENV["PATH"] + ":/usr/local/bin:/snap/bin", TMPDIR=work + "/tmp")
        env.update({k: str(v).replace("{tmp}", work + "/tmp") for k, v in c.get("env", {}).items()})
        cmd = [x.replace("{commit}", commit) for x in c["cmd"]]; secs = min(DOORLIMIT, int(c.get("seconds", 840)))
        try: p = subprocess.run(cmd, cwd=src, env=env, input=c.get("input", ""), capture_output=True, text=True, errors="replace", timeout=secs, start_new_session=True); code, o = p.returncode, p.stdout + p.stderr
        except subprocess.TimeoutExpired as e: code, o = "stopped after %d s" % secs, (e.stdout or b"").decode(errors="replace") if isinstance(e.stdout, bytes) else (e.stdout or "")
        for x in sorted(set(hide), key=len, reverse=True): o = o.replace(x, "[hidden]")
        return f"exit {code}, {' '.join(cmd)}\n" + o[-20000:]
    finally: shutil.rmtree(work, ignore_errors=True)
DOORLIMIT = 870
JOBS = {"look": look, "restart": restart, "try": tryit, "install": install, "recover": lambda r: "checked", "backup": backup, "try-model": trymodel, "sizes": sizes, "release": release}
def main(req, res):
    signal.signal(signal.SIGTERM, onstop); signal.signal(signal.SIGINT, onstop); ask = pre = ""; put = True; stuck = False
    def back():
        try: return undo()
        except Exception as e: return f"The old version could NOT be put back ({e.__class__.__name__}: {str(e)[:100]}): tell Owner."
    try:
        os.makedirs(STATE, 0o700, exist_ok=True); lock = open(STATE + "/lock", "w"); end = time.time() + 300
        while True:
            try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB); break
            except BlockingIOError:
                if time.time() > end: put = False; raise No("an earlier job is still running")
                time.sleep(1)
        pre = back()
        if pre: pre = "An earlier install was cut off. " + pre + "\n"
        stuck = os.path.exists(JOURNAL)
        r = json.loads(open(req, "rb").read(65536))
        if not isinstance(r, dict) or not isinstance(r.get("job"), str) or r["job"] not in JOBS: raise No("job: one of " + ", ".join(JOBS))
        if stuck and r["job"] == "install": raise No("no new install until that is put right")
        out = JOBS[r["job"]](r); out = ("" if out.startswith("NOT") else "DONE " + r["job"] + "\n") + out
    except Ask as e: ask = str(e); out = "ASKED Owner for their yes; the question is in the chat. After their answer send the same request again."
    except No as e: out = "NOT DONE: " + str(e)
    except Stopped: out = "NOT FINISHED: the team was stopped during this job. Look at the state before you try again."
    except Exception as e: out = f"NOT DONE: {e.__class__.__name__}: {str(e)[:300]}"
    quiet()
    if put and not stuck: u = back(); out += (" " + u) if u else ""
    out = pre + out
    try: k = open(KEYF).read().split()
    except OSError: k = []
    for x in k: out = out.replace(x, "[hidden]")
    with open(res + ".new", "w", encoding="utf-8", errors="replace") as f: json.dump({"out": out, "ask": ask}, f)
    os.replace(res + ".new", res)
if __name__ == "__main__": main(*sys.argv[1:3])
