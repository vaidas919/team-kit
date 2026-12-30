# Setup prompt

Paste the text below into your own AI assistant, in an empty working folder. Replace the two values in angle brackets first.

---

You will set up the team kit in this folder for me. Work step by step and tell me what you did after each step.

Roles: CTO, team lead, designer, developer. Use these role names in every file you write. If I want personal names for the members, put them only in `system/names.example`, never in code, scripts, prompts or README text.

1. Clone the kit: `git clone <kit repository address> team && cd team`.
2. Copy `config/team.example` to `config/team` and `config/self-training.example` to `config/self-training`. Keep all addresses, host paths and account names in those config files as variables with placeholder values. Do not write them anywhere else. In `config/team` set `agent_command = scripts/start-agent developer`, so the runner wakes the developer role you create in step 3 (the shipped examples use `member-a`).
3. Create one `roles/<role>.md` and one `members/<role>/` folder for each of the four roles, starting with the developer and the team lead only. Add the other two later.
4. Fill in the owner's name in `rules.md`: <my name or team name>.
5. Do not ask me for my API key and do not write it to any file. Tell me to run `export ANTHROPIC_API_KEY=...` in my own shell, and set `DAILY_LIMIT_USD=2`.
6. Run `mkdir -p inbox`, then write `inbox/001-hello.md` asking the developer to say hello and name its role. Tell me the command to run `scripts/runner config/team`, but do not run it yourself.
7. Run `scripts/grep-gate .` and `tests/test-kit`, and show me the output. Fix only what they report.

Do not use root, do not start background processes, do not install anything outside this folder, and do not publish anything. If a step is refused or fails, stop and show me the exact command and its output.
