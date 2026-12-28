"""Takes what the overseer chat put into its out/ folder and hands it to the team. Claude Code runs this itself after every step of the chat, outside the
chat's sandbox; the chat cannot write to the team or change this file. Two things go out:
  out/<role>.md   a note from the overseer. It always arrives marked as "not the owner".
  out/relay.txt   one line for each message of the owner to pass on: a piece of it, 8 letters or more. The whole message goes to the architect, unchanged, as the
                  owner's own words, once, and only if Claude Code's record of this very chat says that a person typed it. One typed more than 10 minutes ago
                  starts with the time it was typed; such a message never ends a pause."""
import calendar, fcntl, json, os, stat, sys, time
OUT, DROP, SENT, ROLES, CAP = "@WORK@/out", "@DROP_DIR@/to-team", "@TOOLS@/passed-on", ("architect", "lead", "builder", "maker", "reviewer"), 20000
def take(d, n):
    fd = os.open(n, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=d)
    with os.fdopen(fd, "rb") as f:
        s = os.fstat(f.fileno())
        if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_size > CAP: raise ValueError("not a plain file of its own, or larger than 20 KB")
        return f.read(CAP + 1).decode("utf-8", "replace").strip()
def send(kind, role, text):
    p = f"{DROP}/{kind}-{time.strftime('%Y%m%dT%H%M%S', time.gmtime())}-{time.time_ns() % 10**9:09d}-{role}.md"
    fd = os.open(p + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, "w", encoding="utf-8") as f: f.write(f"to: {role}\n{text}\n")
    os.replace(p + ".tmp", p)
def typed(record):
    """(id, time, text) of what a person typed in this chat, oldest first. Whatever has no clear mark is left out: tasks, other chats, accepted suggestions."""
    for l in open(record, encoding="utf-8", errors="replace"):
        try: d = json.loads(l)
        except ValueError: continue
        if not isinstance(d, dict) or d.get("isSidechain") or d.get("isMeta"): continue
        a = d.get("attachment") if d.get("type") == "attachment" and isinstance(d.get("attachment"), dict) else None
        if a and a.get("type") == "queued_command": o, how, c = a.get("origin"), "queued", a.get("prompt")       # typed while the chat was busy
        elif d.get("type") == "user" and isinstance(d.get("message"), dict): o, how, c = d.get("origin"), d.get("promptSource"), d["message"].get("content")
        else: continue
        human = isinstance(o, dict) and o.get("kind") == "human"
        if not (human and how in ("typed", "queued", "sdk") or o is None and how == "typed"): continue           # sdk with origin human: the desktop app
        if isinstance(c, list): c = "\n".join(x.get("text", "") for x in c if isinstance(x, dict) and x.get("type") == "text")
        if isinstance(c, str) and c.strip() and "<pasted_content" not in c and not c.lstrip().startswith("<"): yield str(d.get("uuid") or ""), str(d.get("timestamp") or ""), c.strip()
def dated(ts, text):
    try: old = time.time() - calendar.timegm(time.strptime(ts[:19], "%Y-%m-%dT%H:%M:%S")) > 600
    except ValueError: old = True
    return f"(Typed earlier, {ts[:16] or 'time unknown'} UTC, passed on now.)\n{text}" if old else text
def main():
    try: call = json.load(sys.stdin)
    except ValueError: call = {}
    lock = open(SENT, "a+", encoding="utf-8"); fcntl.flock(lock, fcntl.LOCK_EX); lock.seek(0); done = set(lock.read().split())
    d = os.open(OUT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    if os.fstat(d).st_uid != os.getuid(): raise OSError("out/ belongs to somebody else")
    said = []
    for n in sorted(os.listdir(d)):
        role = n[:-3] if n.endswith(".md") else ""
        if n != "relay.txt" and role not in ROLES: said.append(f"{n}: not sent; use out/ROLE.md with {', '.join(ROLES)}, or out/relay.txt"); continue
        try:
            t = take(d, n); os.unlink(n, dir_fd=d)
            if not t: continue
            if role: send("cto", role, "From the overseer chat (not the owner).\n" + t); said.append(f"note sent to {role}"); continue
            M = list(typed(str(call.get("transcript_path") or ""))); go = []
            for x in filter(None, map(str.strip, t.splitlines())):
                h = [i for i, m in enumerate(M) if m[0] and x in m[2]] if len(x) >= 8 else []
                if not h: said.append(f"not passed on, the owner typed no such message here (or fewer than 8 letters given): {x[:80]}")
                elif M[h[-1]][0] in done: said.append(f"already passed on: {x[:80]}")
                elif h[-1] not in go: go.append(h[-1])
            for i in sorted(go): lock.write(M[i][0] + "\n"); lock.flush(); send("door", "architect", dated(*M[i][1:]))
            if go: said.append(f"{len(go)} message(s) of the owner passed on to the architect, word for word")
        except (OSError, ValueError) as e: said.append(f"{n}: not sent ({type(e).__name__}: {e})")
    if said: print(json.dumps({"hookSpecificOutput": {"hookEventName": str(call.get("hook_event_name") or "PostToolUse"), "additionalContext": "Delivery: " + "; ".join(said)}}))
try: main()
except OSError as e: print(json.dumps({"systemMessage": f"Overseer: nothing delivered ({type(e).__name__}); is its out/ folder a plain folder?"}))
