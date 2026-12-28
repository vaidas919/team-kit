# The whole system

Everything in the folder above is the small kit: one script, plain files. This folder is the full setup, rebuilt from scratch by one script on an empty Mac, Linux system or Windows PC (WSL2):
a team of five AI members with roles, each in its own locked container, with a team chat, a team memory, a private code server and a free local model.

    owner (browser) ── team chat ── runner ── members (containers) ── gateway ── Claude API (your own key)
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
- Your own Claude API key. The setup works with an API key only, not with a Claude subscription login.

## Install
Linux and WSL2 only, once, by an administrator. First install Ollama from https://ollama.com/download/linux, then:

    git clone https://github.com/vaidas919/team-kit && sudo team-kit/system/linux/prepare     # Docker, small tools, and the user "team"
    sudo -iu team

On every system, in the team's account:

    git clone https://github.com/vaidas919/team-kit && cd team-kit/system
    cp team.conf.example team.conf        # change ports or folders if you like
    ./install.sh                          # first time: 10 to 40 minutes, mostly downloads

Then two things only a person can do:
1. Step 8 prints one command for an administrator. It copies the start programs to a folder that belongs to root, so the team cannot change its own guards. Read it, run it once.
2. Put your API key into `~/TeamBox/gateway/api.key` and run `chmod 600` on it. The gateway is the only program that reads it; members see a placeholder.

Then:

    ./team start        # and: ./team status, ./team stop
    ./check.sh          # looks at every piece, changes nothing

Open the chat on http://127.0.0.1:7800. Its password is in `~/TeamBox/chat-host/secret/password`; the code server logins are in `~/.team-keys/`. All of them are made fresh on your machine.
After a restart of the computer run `./team start` again; it sets the firewall before any member starts.
Running `install.sh` again repairs what is missing and keeps your data.

## Changing the team's own programs
Members improve the chat and the memory themselves: two approvals in the code server, then the door installs them. The programs that start and guard the team belong to root. For those, a request with the new files under `programs/mac/` and two approvals is enough, then an administrator runs

    sudo /Library/Team/team-update NUMBER     # and to take the last one back: ... team-update back

It shows what changes, asks for a yes, keeps the old files, restarts the team, and puts the old files back by itself if the team does not come up. It needs the start programs in a folder that belongs to root (`TEAM_ROOT`). Its rules and its way back are tested against a stand-in code server; starting and stopping a real team with it is tried on the original machine only.

## Recommended: an overseer outside the team
Two members can approve the same mistake. For the first weeks keep one chat outside the team that compares results with your own words and names faults; it decides nothing. [overseer/](overseer/README.md) has its prompt, its sandbox and its start command, `overseer/start-overseer`. What you type there for the team is passed on word for word, as if you had typed it in the team chat.

## Names
The programs only know roles: architect, lead, reviewer, builder, maker. What you call them is a label in one file, `names` (made from [names.example](names.example)): Bernard the CTO, Ademar the team lead, Chris the designer, Amber the developer. The chat shows the names, and `@Bernard` or `@architect` reach the same member. Change the file and run `install.sh` again.

## Limits you can set
- `gateway/guard.json`: spend per day in US dollars (`usd_per_day`), largest message for each member.
- `gateway/caps.json`: calls per hour for each member.
- `gateway/model.<member>`: which model a member uses, e.g. `claude-haiku-5-5` for the cheap one.
- `egress/cfg/allowlist.txt`: the sites members can reach. Everything else is closed.

## What is in the folders
`vm/` virtual machine and firewall (Mac), `linux/` the one-time preparation of Linux and WSL2, `platform.sh` what differs between the systems, `images/` the member image, `profiles/` container restrictions, `gateway/` key holder and spending limits, `egress/` way out,
`chat/` the team chat, `memory/` search, `models/` one page of text per member that turns the public local model into that member's adviser, `decisions/` what the owner decided and how it is put in front of a member, `forge/` code server, `members/` role rules and starters,
`overseer/` the chat outside the team,
`runner/` what wakes members, keeps the memory fed, updates itself (`team-update`) and does the few jobs outside the containers (the "door"), `checks/` a safety check before every start.

Moving an existing team: see [MOVING.md](docs/MOVING.md). What is not included and why: [TERMS.md](docs/TERMS.md).
