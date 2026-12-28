# Self-training (draft)

Status: draft. The scripts and test exist; nothing is measured yet.

The owner is the person who runs this clone. The designer is the role the owner holds: the last word on what the local model learns.

## What goes in
Every record carries a source tag set when it is written: `owner`, `local-model` or `supplier`. A record with no tag counts as `supplier`.

| Source | Default | Condition |
|---|---|---|
| `owner` | on | The owner's requests, corrections, approvals. Highest weight. |
| `local-model` | on | Only records with `approved: true`, set by the owner. An answer nobody corrected is not approved. |
| `supplier` | off | Text written by an API model. Switch is `false` in `config/self-training.example`. |

## Turning the supplier switch on
Quote the supplier's current clause, its URL and the date you read it, in `docs/TERMS-CHECKED.md`. Only if it allows this use, set the switch to `true`. Until then `scripts/build-dataset` drops these records and `tests/test-build-dataset` checks that it does.

## Approving a record
Set `"approved": true` on the record, or create an empty `<record>.approved` file beside it. A missing `approved` field means false. For `.jsonl` files list approved record ids, one per line, in `<file>.approved.ids`.

## The loop
1. `scripts/feed-finished-work` appends finished items with their tag.
2. `scripts/build-dataset` builds the dataset and a plain-text manifest (counts per source, and why records were dropped).
3. `scripts/grep-gate dataset/` checks the dataset: no credentials, personal paths or email addresses.
4. `scripts/train-local` updates your local model with the runtime you installed.
5. `scripts/ask-local` asks it what to do next. By default it returns advice only, not code; that is a setting you can change.

## Your control
Delete any record or source at any time. The manifest is plain text; read it before you train.

## Safeguards in the scripts
- The switch defaults to `false`; a missing or unreadable config also means `false`.
- `scripts/build-dataset` and `scripts/train-local` each check it on their own and refuse `supplier` records while it is off. Both refuse to turn it on if `docs/TERMS-CHECKED.md` has no dated entry.
- A local answer built from context that contained `supplier` text is tagged `supplier`.
- Each record has a `weight`: owner corrections 3, other owner records 2, approved local-model records 1. The manifest shows counts and total weight per source, and a warning if any records were dropped. The warning appears on every default run that has `supplier` records; that is intended.
- `.gitignore` keeps datasets, manifests and model files out of the repo. Do not publish your own training data.
- The base model you train has its own licence. Check yours.
