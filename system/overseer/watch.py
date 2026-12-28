"""Prints what is new in the team chat, for the overseer. Reads only.
  watch.py          follow: every 5 minutes the lines that may matter (for a background watch)
  watch.py last 30  the last 30 messages in full, then stop"""
import json, os, re, sys, time
P, L, S = "@DROP_DIR@/team-chat-mirror/messages.jsonl", "@DROP_DIR@/team-chat-mirror/runner.log", "@WORK@/notes/.watched"
KEY = re.compile(r"(?i)blocked|stuck|refused|fault|failed|error|installed|merged|done|decid|waiting for the owner")
def read(n=600):
    for l in open(P, errors="replace").read().splitlines()[-n:]:
        try: d = json.loads(l)
        except ValueError: continue
        if isinstance(d, dict) and not str(d.get("text", "")).startswith("runner: "): yield str(d.get("ts", "")), str(d.get("as") or d.get("from")), str(d.get("text", ""))
if sys.argv[1:2] == ["last"]:
    for ts, who, t in list(read())[-int((sys.argv[2:] or ["20"])[0]):]: print(f"{ts[:16]}Z {who}: {t}\n")
    sys.exit()
try: last = open(S).read().strip()
except OSError: last = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
quiet = False
while True:
    out, new = [], last
    try:
        for ts, who, t in read():
            if ts <= last: continue
            new = max(new, ts)
            if who == "owner" or KEY.search(t): out.append(f"{ts[11:19]}Z {who}: {' '.join(t.split())[:300]}")
        old = time.time() - os.path.getmtime(L) > 900
    except OSError as e: out.append(f"cannot read the chat copy: {e}"); old = quiet
    last = new; open(S, "w").write(last)
    if old and not quiet: out.append("the runner has logged nothing for 15 minutes: the team is stopped or stuck")
    quiet = old
    if out: print("\n".join(out[-12:]), flush=True)
    time.sleep(300)
