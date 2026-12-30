# Team kit

Run several headless AI agents as a small team in plain text files: roles, an inbox, a merge gate, a decision lookup, a notes index, and an optional local-model self-training loop.

Made for ordinary computers: no graphics card, no new machine. It runs on an old laptop, with the local model on the processor, and it is built to waste as little as possible: no empty wake-ups, one review round, small models for sorting and drafts, and paid engine time only for real work. On little memory, set `LOCAL_MODEL`, `LOCAL_CTX` and `LOCAL_KEEP` in team.conf so the model stays loaded.

You are responsible for your own supplier's terms. This kit does not say what they allow. Check yours.

Put your Claude API key in your own environment only, never in this repo.

Two ways to use it: the small kit below runs anywhere in minutes; [system/](system/README.md) rebuilds the complete setup on a Mac, on Ubuntu or on Windows through WSL2 (locked containers, team chat, memory, code server, local model) with one script. Its members run on Claude (API key) or on Codex (ChatGPT login); the small kit runs on Claude.

Recommended with either: a second pair of eyes outside the team. Members approve each other's work, and two of them can miss the same thing. [system/overseer/](system/overseer/README.md) is a ready chat for that, with a prompt and a sandbox: it compares results with what you asked for, names faults and decides nothing. Its start command is made for the full setup; for the small kit use its [prompt](system/overseer/prompt.md) as a guide.

## Recommendation
Start small. Run the kit with two members for a week before you add a third, and keep the cheapest model until an answer is not good enough.

A team that works well has four roles. Names are only labels. The full setup in `system/` calls its roles architect (the CTO), lead, builder, maker and reviewer, and gives them names in `system/names.example`.
- CTO: sets technical direction, keeps the decision record, answers the team's questions.
- Team lead: splits the owner's request into bounded tasks and hands each to one member.
- Designer: owns how things look and read; checks that the result is usable by the person who asked.
- Developer: writes and tests the change; does not merge its own work.

Rules that save the most trouble: one task per member at a time; a second member reviews before anything is merged; keep the owner's decisions in one searchable file rather than in several lists; keep your key and your data out of the repo. Do not give a member more tools than its task needs.

To have your own agent set the kit up for you, paste [docs/SETUP-PROMPT.md](docs/SETUP-PROMPT.md) into it.

## Quick start (clone to first answer)
Needs: Linux/macOS, python3, the `claude` command (Claude Code), and your own API key.

    # Replace OWNER below with the account that holds the repo.
    git clone https://github.com/OWNER/team-kit team && cd team
    export ANTHROPIC_API_KEY=...          # your own key, in your own shell only
    export DAILY_LIMIT_USD=2              # the kit stops for the day at this spend
    cp config/team.example config/team
    cp config/self-training.example config/self-training
    mkdir -p inbox
    printf 'Say hello in one sentence and name your role.\n' > inbox/001-hello.md
    scripts/runner config/team            # wakes member-a once for the new file
    cat cost.log                          # date, member, cost of each session

The first run writes the agent's answer to `outbox/<UTC time>-<member>.md` (the script writes it, the agent only needs its own folder), prints it, and appends to `cost.log`; a second `runner` run does nothing (the file is in `seen.txt`). Run another member with `scripts/start-agent member-b inbox/001-hello.md`.

How it fits together:
- One folder per member: `members/<name>/` is where that agent works. Its role text is `roles/<name>.md`. Add a member by adding a role file.
- Rules for everyone: `rules.md` (fill in the owner's name).
- Money: `DAILY_LIMIT_USD` (default 5) is checked before every session and caps the session itself (`RUN_LIMIT_USD`, default 1). Spend is read from `cost.log`.
- Model: `KIT_MODEL` (default `claude-haiku-5-5`, the cheapest; a first answer costs well under one US cent). Set a larger model, e.g. `KIT_MODEL=claude-sonnet-5-5`, only for work where the small one's answers are not good enough (code review, long documents).
- A session that gives no answer (error, refusal, limit) is not marked as seen: the runner tries that file again next time.
- Tools: a member may only read, create and edit files (Read, Edit and Write) inside its own `members/<name>/` folder. It has no shell and no network, so "Write hello.py that prints 1 to 5" leaves `hello.py` there. This is fixed in `scripts/start-agent`; widening it is an edit to that script, ideally together with `KIT_USE_DOCKER=yes`.
- Container: set `KIT_USE_DOCKER=yes` and `KIT_IMAGE=<image with claude installed>` to run each session in a container (only the kit folder is mounted). Without it the session runs directly on your machine.
- `scripts/merge-gate examples/status.json` says PASS or why not.
- `scripts/decision-find examples/decisions.json` (situation on stdin) and `scripts/history-index` look things up before you ask again.
- `scripts/grep-gate <folder>` finds keys, personal paths and email addresses. Run it before you train or publish. `tests/test-build-dataset`, `tests/test-kit`, `tests/test-codex` and `tests/test-wake-rules` check the scripts.
- Self-training (optional): `mkdir -p data && cp examples/records.jsonl data/records.jsonl`, then see `docs/SELF-TRAINING.md`. Supplier text is off by default. `feed-finished-work` writes to `data/records.jsonl`, never into `examples/`.

Your training data stays out of git (`.gitignore`). Do not publish it.

Licence: MIT, see `LICENSE`. This is an independent project, not made or endorsed by any model supplier.
