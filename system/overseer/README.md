# The overseer: a chat outside the team

**Recommendation: keep one for the first weeks.** The team reviews its own work, and two members can still approve the same mistake. In the team this kit comes from, a change passed two reviews and was merged although it left out something the owner had asked for in plain words, and made a firewall rule weaker. It was found only by somebody outside who held the result next to the owner's own sentence. That is the whole job of this chat. It decides nothing: the architect decides, the lead leads. Stop using it once it finds nothing the team missed.

## Start it
In the **owner's** account on the same computer, not the team's. The two accounts need a shared folder: set `OWNER_USER` and a `DROP_DIR` both can reach (for example `/srv/team` on Linux, or a shared folder under the computer's common home folder on a Mac) in `team.conf` before `install.sh`, and use the same `team.conf` here.

    system/overseer/start-overseer

It needs Claude Code (`claude`) with your own login or key, and costs what a chat costs. Then type, for example: *"Watch the team and tell me when a result differs from what I asked for."*

## What it can and cannot do
| | |
|---|---|
| Read | the copy of the team chat, the code server on this computer, and nothing else in your home folder with its commands; its file reader asks you before it opens anything outside its folder |
| Write | its own folder `~/TeamOverseer` and temporary files; anything else asks you first or is refused |
| Network | its commands reach only the code server on this computer |
| Send to the team | a small program does it, not the chat: notes are always marked "not the owner" |
| Pass on your words | only a message that Claude Code recorded as typed by you in this chat, always whole and only once; an older one carries the time you typed it. Text you paste in may count as typed, so do not paste other people's text without a word of your own. The architect treats it like your message in the team chat |
| Leave the sandbox | no; if the sandbox cannot start, the chat does not start either |

The limits are in `settings.json`, what the chat is told in [prompt.md](prompt.md), the delivery in `deliver.py`. They are copied to `~/.team-overseer`, which the chat cannot change.

Good to know: the limits stop mistakes; they are not a wall against somebody who wants to break out. The chat runs in your own account, and what it reads goes to the model's supplier like in any chat; it can also send it to the team as a note. For a harder wall give it its own account and set `OWNER_USER` to that one; then your account and its files are out of reach. Private code in the code server stays closed to it; show it a file by saving it in its folder.

`digest.py` gives the chat a short digest every half hour: messages since the last one, words that hint at a stall, a claimed block, a second OK or side work, and what the runner spent (runs, errors, usage limits, empty wakes). The chat reads the marked messages and steps in only where the work stalls or drifts.
