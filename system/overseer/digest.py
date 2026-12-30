"""A short digest of the team for the overseer: what was said, what looks like a stall, a refusal, an excuse or waste,
and what the runner spent. Reads only.
  digest.py               since the last digest (mark in @WORK@/notes/.digested), else the last hour
  digest.py 2027-01-01T08:00:00   since that UTC time"""
import collections, json, os, re, sys, time
D = "@DROP_DIR@/team-chat-mirror"; MARK = "@WORK@/notes/.digested"
# words that often mean a stall, a claimed block, a request for a second OK, or work nobody asked for
FLAG = re.compile(r"(?i)\b(cannot|can't|unable|not able|no (?:access|permission|key|token|route)|permission|refus\w*|blocked|"
                  r"waiting for|waits for|for owner:|approval|propos\w*|plan\b|review round|re-?review|second review|audit|replay|hold)\b")
RUN = (("runs", r": turn ended"), ("run errors", r"turn ended, exit [1-9]"), ("usage limit", r"usage limit"),
       ("self-wakes", r"announced a next step, woken"), ("self-wakes refused", r"changed no file of its own"),
       ("daily limit", r"daily limit"), ("quiet nudges", r"corrects the course"), ("slowed loops", r"slowed down"),
       ("local model no answer", r"local model gave no answer"))
now = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime())
if sys.argv[1:]: since = sys.argv[1]
else:
    try: since = open(MARK).read().strip()
    except OSError: since = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(time.time() - 3600))
team, flagged = [], collections.Counter()
for l in open(D + "/messages.jsonl", errors="replace"):
    try: m = json.loads(l)
    except ValueError: continue
    if not isinstance(m, dict) or str(m.get("ts", "")) < since: continue
    t = " ".join(str(m.get("text", "")).split())
    if t.startswith("runner:"): continue
    f = sorted({x.group(0).lower() for x in FLAG.finditer(t)})
    for w in f: flagged[w] += 1
    team.append(f"- {str(m['ts'])[11:16]} {m.get('as') or m.get('from')}{' [' + ', '.join(f) + ']' if f else ''}: {t[:260]}")
c, per, last = collections.Counter(), collections.Counter(), ""
s2 = since[:10] + " " + since[11:19]
for l in open(D + "/runner.log", errors="replace"):
    if l[:19] < s2: continue
    last = l.strip()
    for k, p in RUN:
        if re.search(p, l): c[k] += 1
    w = re.search(r"\d\d:\d\d:\d\d (\w+): turn ended", l)
    if w: per[w.group(1)] += 1
print(f"since {since}Z: {len(team)} team messages")
print("\n".join(team[-40:]))
print("runner:", ", ".join(f"{k} {v}" for k, v in sorted(c.items())) or "nothing", "| runs by member:", dict(per))
if flagged: print("flag words:", dict(flagged.most_common(8)))
if c["runs"] and not team: print("WASTE? runs but no team message")
try:
    if time.time() - os.path.getmtime(D + "/runner.log") > 900: print("STALL? the runner has logged nothing for 15 minutes")
except OSError as e: print(f"cannot read the runner log: {e}")
print("last runner line:", last[:120])
try: os.makedirs(os.path.dirname(MARK), exist_ok=True); open(MARK, "w").write(now)
except OSError: pass
