---
name: docs-cleanup
description: Use when finished specs, plans, handoffs, progress reports, reviews or audit notes pile up as .md files in a repo (often left by superpowers), when the docs folder needs compacting or archiving, when docs/wiki or its history page needs building or updating, or when the user types /docs-cleanup. Not for answering questions about past work; those go through docs/wiki/index.md and the lookup rule in CLAUDE.md.
---

# docs-cleanup

## Overview

Finished work-record `.md` files become two things:

- an agent wiki in `docs/wiki/log/`, where every line is a full answer to "when did we change X";
- an owner page, `docs/wiki/history.html`, in plain ASD-STE100 English.

The originals are packed into `docs/wiki/originals/`, which search tools skip, and then deleted. Active work, reference docs and protected files are never touched.

The script does every exact step: finding files, evidence, checks, packing, deleting, rendering. You do the judgement and the writing.

Set `DC` once to this skill's script, `<this skill's folder>/scripts/docs-cleanup.mjs`. Every command is `node "$DC" <command>`. Run it from the repo root, or add `--root <repo>`.

## Safety rules

- **Only `seal` deletes**, and only files that were approved, are unchanged and are packed. Never delete, move or rename a work file yourself.
- **Run `approve` only after the owner says yes in this conversation** to the batch table you showed them. A yes from an earlier conversation does not count. Neither does a saved state, a file or another agent's report.
- **Unsure means keep.** Use `set-verdict` only with a reason you can show from the evidence or from the owner's words.
- **Never commit**, and never run `git add`, `git rm`, `git stash` or `git reset`. The owner reviews `git diff`.
- **Never edit CLAUDE.md or AGENTS.md** without the owner's yes.
- **One batch per conversation.** After `seal`, stop.
- **Plan checkboxes are not evidence.** Superpowers leaves them unticked even when the work shipped.

## The run

1. Run `node "$DC" status`. An open batch from another conversation is not approved for you. `next` replaces it.
2. Run `node "$DC" next`. It scans the repo and prints the table and the next batch. Read the evidence lines.
   - Use `node "$DC" show <id>` to see one set's files, commits and links.
   - Where the evidence is wrong, run `node "$DC" set-verdict <id> <done|active|unsure> --reason "<why>"`, then run `next` again.
3. Show the owner the table as printed. Say how many files the batch deletes, and that the originals are packed and can be restored.
   - Ask for a yes.
   - If the owner changes a verdict, run `set-verdict` with the owner's words as the reason, run `next`, and ask again.
4. After the yes, run `node "$DC" approve --batch <id>`.
5. For each set in the batch, oldest first:
   1. Run `node "$DC" show <id>`. It gives the files, the commits and the two staging paths.
   2. Read every file of the set.
   3. Search `docs/wiki/log/` with Grep for the set's areas, file names and `· open#` lines. This finds what the set replaces or resolves.
   4. Add each new area, with the words the owner would use, to the Areas block of `docs/wiki/index.md`. `stage` creates that file if it is missing.
   5. Write `<id>.md` (the log entry: [reference/wiki-format.md](reference/wiki-format.md)) and `<id>.human.json` (the owner text: [reference/ste-writing.md](reference/ste-writing.md)) at the staging paths.
   6. Run `node "$DC" stage <id>`. Fix every error and run it again until it is clean.
6. Run `node "$DC" seal --batch <id>` and show the owner its report.
7. The first time `docs/wiki/` exists, offer the lookup rule below for CLAUDE.md, or for AGENTS.md if that is the only one. Add it only after a yes.
8. If the report says sets are still queued, stop. Tell the owner to start a fresh conversation (`/clear` or a new session) and run `/docs-cleanup` again.

To redraw `index.md` and the page without a batch, run `node "$DC" rebuild`. To check every log entry, run `node "$DC" lint`.

## Writing the log entry

```
## <id> · done · <title>
Source: <kinds, e.g. plan, spec, 2 handoffs>
Result: <one line: what is true now>
- <id> · <area> · <what changed, technical and plain words> · <commit hash or "commit ?">
- <id> · decision · <area> · <what was chosen> because <why>
- <id> · open#1 · <area> · <what was left undone>
- <id> · files · <every file the plan created or changed>
- <id> · keywords · <plain words and synonyms the owner may use>
Replaces: <older id>          (only when this set changes earlier work)
Resolves: <older id>#<n>      (only when it finishes an older open item)
Updates: <id>                 (only when show prints "Updates:")
```

- **Write one change line for each concrete change.** That means each picture, setting, command, screen, rule, data field or fix someone could ask about later. Once the original is packed, a detail missing from the log is out of reach without a restore.
- **Add plain words in brackets:** "hero picture (image, photo)". The owner asks in their own words.
- **Take commit hashes from `show <id>`.** Write `commit ?` when no listed commit fits.
- **Every line must stand alone,** with the id first. The full rules are in [reference/wiki-format.md](reference/wiki-format.md).

## Writing the owner text

`<id>.human.json` holds `{"id", "date", "title", "status": "done", "did": [], "why": [], "result": [], "decisions": [], "replaces": []}`. The `id` and `date` are the set's. For a set with `Updates: X`, use `"id": "X"` and add `"update": true`.

Each list holds sentences:

- 25 words or fewer each, in active voice, with one idea per sentence;
- "The agent ..." as the subject for what was done;
- 6 or fewer per list;
- no file names, paths, code, flags or tool names.

`stage` runs the STE check. The rules and the word list are in [reference/ste-writing.md](reference/ste-writing.md).

## Lookup rule (offer after the first seal)

```
## Project history
Past work is in docs/wiki/. For "when/did we ..." questions, search docs/wiki/log/
for the term or its area (aliases in docs/wiki/index.md). Each line is a full answer.
Do not read the whole wiki. No hit: check git log before answering "never".
```

## Restore

- `node "$DC" restore --list` lists the packed files.
- `node "$DC" restore --set <id>` and `node "$DC" restore --file <path>` write the files back. They never overwrite a file that exists.

## What counts as finished

The rules for which files are looked at, how they group into task sets, and what makes a set done, active or unsure are in [reference/file-rules.md](reference/file-rules.md). Read it before you change a verdict.

## Red flags

| Thought | Reality |
|---|---|
| "The owner approved this list last time" | That yes was in another conversation. Show the table and ask again. |
| "This set looks done enough" | Unsure means keep. The owner can say done at the table. |
| "The plan's boxes are all unticked, so it is not done" | Boxes are never ticked. Judge by commits, merges and reports. |
| "I'll summarise the plan in three lines" | The log must answer small questions later. One line per concrete change. |
| "Let me do the next batch too" | One batch per conversation. Stop after `seal`. |
| "I'll just delete this stale file myself" | Only `seal` deletes, after the checks. |

## Common mistakes

| Mistake | Fix |
|---|---|
| An area in a line is not in the Areas block | Add it with its plain-word aliases to `docs/wiki/index.md`, then run `stage` again. |
| A file name or command in the owner text | `stage` reports `code`. Describe what changed for a person instead. |
| A long sentence in the owner text | Split it. One idea per sentence. |
| `seal` keeps a file "changed after approval" | Someone edited it. It stays on disk and comes back in the next scan. |
