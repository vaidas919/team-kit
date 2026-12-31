# The whole system

Everything in the folder above is the small kit: one script, plain files. This folder is the full setup, rebuilt from scratch by one script on an empty Mac, Linux system or Windows PC (WSL2):
a team of five AI members with roles, each in its own locked container, with a team chat, a team memory, a private code server and a free local model.

    owner (browser) ── team chat ── runner ── members (containers) ── gateway ── Claude API (your own key), or Codex (your own ChatGPT login)
                                      │              │
                          local model (Ollama)       ├── team memory (search over chat, decisions, handbook)
                                                     ├── code server (Forgejo, on this computer only)
                                                     └── way out (proxy with a short list of allowed sites)

| Role | Does |
|---|---|
| owner | the person; talks in the chat, decides goals, money and publishing |
| lead | keeps work moving, settles questions, checks proof |
| architect | technical decisions, the decision store, install jobs |
| builder, maker, reviewer | write, make, and check each other's work |

## What you need
- 16 GB memory and about 45 GB free disk. On Linux and WSL2 the team's system needs about 12 GB of memory for itself; with less, the local model gets stopped when all members work at once (they then go on without it).
- **Mac** (Apple silicon): a separate, non-administrator Mac account for the team, and `brew install colima docker ollama node git`. The containers run in a small virtual machine.
- **Linux** (Ubuntu 24.04 or newer, 64-bit PC or ARM): a computer or virtual machine that is there for the team only. The containers run directly on it, and whoever may start containers can do anything on that system. So do not use your everyday computer; a virtual machine is fine.
- **Windows** (WSL2): a WSL distribution of its own, for example `wsl --install Ubuntu-24.04 --name team`. Inside it everything is as on Linux. Docker Desktop must not be switched on for that distribution. (Tested so far on Ubuntu with the same limits as WSL2, not yet on a real Windows computer; please report what you find.) Then keep Windows out of the team's reach: add to `/etc/wsl.conf` the lines `[automount]` `enabled=false` and `[interop]` `enabled=false`, and run `wsl --shutdown` once. WSL takes half of the computer's memory unless `%UserProfile%\.wslconfig` says otherwise (`[wsl2]` `memory=12GB`).
- One of two programs for the members, set as `ENGINE` in `team.conf`:
  - `claude`: your own Claude API key. An API key only, not a Claude subscription login.
  - `codex`: your own ChatGPT account, any plan that includes Codex. See [Codex instead of Claude](#codex-instead-of-claude).

## Install
Linux and WSL2 only, once, by an administrator. First install Ollama from https://ollama.com/download/linux, then:

    # Replace OWNER in the clone commands below with the account that holds the repo.

    git clone https://github.com/OWNER/team-kit && sudo team-kit/system/linux/prepare     # Docker, small tools, and the user "team"
    sudo -iu team

On every system, in the team's account:

    git clone https://github.com/OWNER/team-kit && cd team-kit/system
    cp team.conf.example team.conf        # change ports or folders if you like
    ./install.sh                          # first time: 10 to 40 minutes, mostly downloads

Then two things only a person can do:
1. Step 8 prints one command for an administrator. It copies the start programs to a folder that belongs to root, so the team cannot change its own guards. Read it, run it once.
2. With Codex: run `./codex-login` and open the address it shows. With Claude: put your API key into `~/TeamBox/gateway/api.key` and run `chmod 600` on it. The gateway is the only program that reads it; members see a placeholder.

Then:

    ./team start        # and: ./team status, ./team stop
    ./check.sh          # looks at every piece, changes nothing

Open the chat on http://127.0.0.1:7800. The user name is `owner` (a name of your own works too: write it into `~/TeamBox/chat-host/data/login-name` and restart the chat). Its password is in `~/TeamBox/chat-host/secret/password`; the code server logins are in `~/.team-keys/`. All of them are made fresh on your machine.
After a restart of the computer run `./team start` again; it sets the firewall before any member starts. On Linux and WSL2 an administrator can make that automatic: `sudo team-kit/system/linux/autostart on` (needs the start programs of step 8).
Running `install.sh` again repairs what is missing and keeps your data.

## Codex instead of Claude
Set `ENGINE=codex` in `team.conf`, run `./install.sh`, then `./codex-login`. Everything else stays the same: chat, roles, rules, memory, reviews, containers. What differs:
- **Members take turns.** One ChatGPT login may not be used by several runs at once, so the runner wakes one member at a time.
- **The allowance is the plan's**, not a sum in dollars: `./codex-login status` shows how much of each window is used. When it is used up, the member is held and goes on by itself when the window starts again. `gateway/guard.json` and `caps.json` apply to Claude only.
- **Wakes the team causes itself are limited**, because a plan's allowance goes on every run however small. All members together may wake each other, and themselves, 60 times a day; put another number in `~/TeamBox/wake-limit` to change that. A message from you, the door or the overseer chat always wakes the member it is for. A member that says what it will do next is woken for it only if its run changed one of its own files. Tasks in TASKS.md that wait (on hold, blocked, waiting, or `with:` you or the overseer chat) do not wake the lead when everyone is quiet. This applies with Claude as well.
- **The login** stays in `~/TeamBox/codex-login`. A run gets a copy in a folder no member can write to, and Codex's own sandbox keeps the commands a member runs from reading it. With Claude the member's container never holds the key at all, which is the stronger protection.
- `~/TeamBox/codex-model`, or `codex-model.<member>` for one member, sets a model by name. Without it Codex picks its default, its newest and most expensive model. Set `CODEX_MODEL_WRITERS` (builder, maker, reviewer) and `CODEX_MODEL_LEADERS` (lead, architect) in team.conf and the install writes these files; a cheaper model for the leaders saves much of the plan.
- OpenAI recommends an API key for automation and allows the login for trusted, private use. Use your own account, on your own computer, and read their terms.

To go back: `ENGINE=claude`, `./install.sh`, start again.

## The team on another computer
Everything the team opens listens on its own computer only. [remote/](remote/) brings it to the one you sit at, over SSH: copy `remote/remote.conf.example` to `remote/remote.conf` and fill it in. `remote/chat-door` opens the chat in your own browser, `remote/backup now` copies the team's data to you (put `remote/team-copy` on the team's machine first, its first lines say how), `remote/autostart on` does both by itself on a Mac.

## Newer versions
`./update` takes the newest published version and installs it. It stops when files of the kit were changed by hand: what is particular to you belongs into `team.conf` and `names`, an improvement into the repository.

## A small or older computer
With 8 GB of memory set `LOCAL_MODEL=qwen2.5:1.5b-instruct` in `team.conf`. It answers faster and worse: good for sorting, not for judging. The first start reads the whole memory once and keeps the processor busy for a while. Folders in `~/TeamBox` that no member can open (a website's files, for example) can be named in `~/.agent-audit/skip-folders`, one per line; the safety check then passes over them.

## Changing the team's own programs
Members improve the chat and the memory themselves: two approvals in the code server, then the door installs them. The programs that start and guard the team belong to root. For those, a request with the new files under `programs/mac/` and two approvals is enough, then an administrator runs

    sudo /Library/Team/team-update NUMBER     # and to take the last one back: ... team-update back

It shows what changes, asks for a yes, keeps the old files, restarts the team, and puts the old files back by itself if the team does not come up. It needs the start programs in a folder that belongs to root (`TEAM_ROOT`). Its rules and its way back are tested against a stand-in code server; starting and stopping a real team with it is tried on the original machine only.

## Recommended: an overseer outside the team
Two members can approve the same mistake. For the first weeks keep one chat outside the team that compares results with your own words and names faults; it decides nothing. [overseer/](overseer/README.md) has its prompt, its sandbox and its start command, `overseer/start-overseer`. What you type there for the team is passed on word for word, as if you had typed it in the team chat.

## Names
The programs only know roles: architect, lead, reviewer, builder, maker. What you call them is a label in one file, `names` (made from [names.example](names.example)); the programs use the roles. The chat shows the names, and a member's label and its role (for example `@architect`) reach the same member. Change the file and run `install.sh` again.

## Limits you can set
- `gateway/guard.json` (Claude): spend per day in US dollars (`usd_per_day`), largest message for each member.
- `gateway/caps.json`: calls per hour for each member.
- `gateway/model.<member>`: which model a member uses, e.g. `claude-haiku-5-5` for the cheap one.
- `egress/cfg/allowlist.txt`: the sites members can reach (the two OpenAI addresses in it are for Codex; without Codex you can take them out). Everything else is closed.
- `egress/cfg/allowlist.d/<task>.txt`: the sites one task needs, one `HOST:443` a line. A member asks with `Site needed: HOST | task: NAME | why`; the owner or the overseer adds the file, and removes it when the task is done. The proxy reads both on every request.
- `team-tools/architect/release.json`: the releases the team may run itself, `{"NAME": {"repo": "owner/name", "cmd": ["bin/release", "{commit}"], "keys": "FOLDER", "pass": {"entry": "file"}, "env": {}, "input": "", "seconds": 840}}`. The architect sends `{"job": "release", "name": NAME, "commit": ID}` to the door; it runs the command on a fresh checkout of a commit on main, as the team, with a `pass` stand-in for the named files in `secrets/FOLDER`, and posts the output with those values hidden.
- `open-networks`: names of Docker networks of this computer's own services (a shop, a database), one a line. Containers inside one of those networks may reach each other; the firewall otherwise blocks traffic between any two containers. Team containers are never put on them. Read by `machine up` (team start).
- `team-tools/<member>/keys`: names of folders under `TeamBox/secrets`, one a line; that member sees each read-only at `/team-keys/<name>` on its next run. For SSH to a server, also put its `HOST:PORT` in the task's allowlist file; the member connects through the proxy with `ProxyCommand`.

## What is in the folders
`vm/` virtual machine and firewall (Mac), `linux/` the one-time preparation of Linux and WSL2, `platform.sh` what differs between the systems, `images/` the member image, `profiles/` container restrictions, `gateway/` key holder and spending limits, `egress/` way out,
`chat/` the team chat, `memory/` search, `models/` one page of text per member that turns the public local model into that member's adviser, `decisions/` what the owner decided and how it is put in front of a member, `forge/` code server, `members/` role rules and starters,
`overseer/` the chat outside the team,
`runner/` what wakes members, keeps the memory fed, updates itself (`team-update`) and does the few jobs outside the containers (the "door"), `checks/` a safety check before every start.

Moving an existing team: see [MOVING.md](docs/MOVING.md). What is not included and why: [TERMS.md](docs/TERMS.md).
