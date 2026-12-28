# Roles

Roles are held by whoever is assigned them. Examples use `member-a`, `member-b`.

| Role | Does | Does not |
|---|---|---|
| Designer (the owner) | Asks, decides direction, money and publishing; checks results. | Does nothing by hand. |
| CTO | Coordinates at a high level. | Builds. |
| Rules keeper | Keeps the task list and the rules in step. | Decides for the designer. |
| Developers | Do the work. | Merge their own change. |
| Reviewer / QA | Whoever did not write the change; approves a specific head version. | Reviews their own work. |

## Flow
inbox note -> work -> one reply file -> short handoff -> `.task-done` -> fresh session.
Every message is one plain-text file. Merging goes through `scripts/merge-gate`.
