#!/usr/bin/python3 -I
"""Fills the fresh code server once: the owner's login, one login and token per member, and the repo team-handbook with the team's own programs
on a protected main branch. Run again it changes nothing that is there. Passwords and tokens go into files with mode 600, never on the screen."""
import base64, json, os, re, subprocess, sys, time, urllib.error, urllib.request
HOME, PORT, SRC, MEMBERS = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:]
B = HOME + "/TeamBox"; URL = f"http://127.0.0.1:{PORT}"; KEYS = HOME + "/.team-keys"; os.makedirs(KEYS, mode=0o700, exist_ok=True)
OPEN = urllib.request.build_opener(urllib.request.ProxyHandler({}))
FG = os.environ["AGENTS_NET"] + ".12"   # where the members reach the code server (set in team.conf)
def cli(*a):
    p = subprocess.run(["docker", "--host", (os.environ["SOCK"]), "exec", "-u", "git", "forgejo", "forgejo", *a], capture_output=True, text=True)
    return p.returncode, p.stdout.strip(), p.stderr.strip()
def api(method, path, body=None, ok=(200, 201, 204), auth=None):
    r = urllib.request.Request(URL + "/api/v1" + path, json.dumps(body).encode() if body is not None else None, {"Content-Type": "application/json", "Authorization": auth or AUTH}, method=method)
    try:
        with OPEN.open(r, timeout=30) as h: b = h.read(); return json.loads(b) if b.strip() else {}
    except urllib.error.HTTPError as e:
        if e.code in ok: return None
        raise SystemExit(f"STOP: Forgejo answered {e.code} to {method} {path}: {e.read(200).decode('utf-8', 'replace')}")
def keep(path, text):
    g = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(g, "w") as f: f.write(text)
def basic(u, p): return "Basic " + base64.b64encode(f"{u}:{p}".encode()).decode()
for _ in range(60):
    try: OPEN.open(URL + "/api/healthz", timeout=3); break
    except OSError: time.sleep(1)
else: raise SystemExit("STOP: Forgejo does not answer")
PW = {}
for u in ["Owner", *MEMBERS]:
    f = f"{KEYS}/forge-{u.lower()}.password"
    if not os.path.exists(f):
        c, o, e = cli("admin", "user", "create", "--username", u, "--email", f"{u.lower()}@team.invalid", "--random-password", "--random-password-length", "32", "--must-change-password=false", *(["--admin"] if u == "Owner" else []))
        if c: raise SystemExit(f"STOP: login {u} was not made: {(e or o)[-200:]}")
        g = re.search(r"generated random password is '(.+)'", o)
        if not g: raise SystemExit(f"STOP: Forgejo made login {u} but showed no password")
        keep(f, g[1])
    PW[u] = open(f).read().strip()
AUTH = basic("Owner", PW["Owner"])
if api("GET", "/repos/Owner/team-handbook", ok=(404,)) is None:
    api("POST", "/user/repos", {"name": "team-handbook", "private": True, "auto_init": True, "default_branch": "main", "description": "The team's own programs and rules"})
if api("GET", "/repos/Owner/team-handbook/contents/programs/memory/memory.py", ok=(404,)) is None:
    files = {f"programs/chat/{f}": f"{B}/chat-host/app/{f}" for f in ("local-first.js", "server.js", "public/app.js", "public/index.html", "public/style.css")}
    files["programs/memory/memory.py"] = B + "/memory/prog/memory.py"
    api("POST", "/repos/Owner/team-handbook/contents", {"branch": "main", "message": "The programs as installed", "files": [{"operation": "create", "path": k, "content": base64.b64encode(open(v, "rb").read()).decode()} for k, v in files.items()]})
if not api("GET", "/repos/Owner/team-handbook/branch_protections"):
    api("POST", "/repos/Owner/team-handbook/branch_protections", {"rule_name": "main", "enable_push": False, "required_approvals": 1, "dismiss_stale_approvals": True, "block_on_rejected_reviews": True, "enable_merge_whitelist": False})
if not os.path.exists(KEYS + "/forgejo"):  # what the door reads requests and approvals with
    keep(KEYS + "/forgejo", api("POST", "/users/Owner/tokens", {"name": "door", "scopes": ["read:repository"]})["sha1"])
for m in MEMBERS:
    api("PUT", f"/repos/Owner/team-handbook/collaborators/{m}", {"permission": "write"}); h = f"{B}/{m}-home"
    if not os.path.exists(h + "/.forgejo-token"):
        t = api("POST", f"/users/{m}/tokens", {"name": "team", "scopes": ["write:repository"]}, auth=basic(m, PW[m]))
        keep(h + "/.forgejo-token", t["sha1"]); keep(h + "/.git-credentials", f"http://{m}:{t['sha1']}@{FG}:3000\n")
        keep(h + "/.gitconfig", f'[credential "http://{FG}:3000"]\n\thelper = store\n\tusername = {m}\n[http "http://{FG}:3000"]\n\tproxy =\n[user]\n\tname = {m}\n\temail = {m}@team.invalid\n')
print(f"   Forgejo: Owner and {len(MEMBERS)} members, team-handbook with protected main")
