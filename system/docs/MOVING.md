# Moving an existing team to another machine

This repository rebuilds the structure. It never contains your team's memory, chat, code, logins or keys. Those move separately and privately.

1. On the new machine: `install.sh` until `check.sh` says everything stands. Do not start the team yet.
2. On the old machine: `./team stop`, so nothing changes while you copy.
3. Copy over an encrypted path you control (a cable, an encrypted disk, or `rsync` over SSH), never through a public place. Inside `~/TeamBox`:
   - `chat-host/data/` (chat history), `memory/record/` (what the memory searches; its index is rebuilt),
   - `architect-work/decisions/decisions.json` (the owner's decisions), `shared/`, and each `<member>-work/`.
   - your own version of `system/models/page.txt`, if you wrote personal things into it. The models themselves need no copying: the big file is a public download and `models/make-models` adds the page again in seconds.
4. Code: `git clone --mirror` each repository from the old code server, create it on the new one, `git push --mirror`.
5. Do not copy: `gateway/api.key`, `codex-login/` (sign in again with `codex-login`), `~/.team-keys/`, `.forgejo-token`, chat passwords. The new machine has made its own; put the API key in by hand and revoke what you no longer use.
6. New machine: `./install.sh` again, `./check.sh`, `./team start`, and ask in the chat for something only the old team could know. Chat messages from before the move count as history: nobody is woken for the ones older than a week.
7. Keep the old machine switched off, not deleted, until that works.
