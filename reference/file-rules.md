# Which files, which sets, which verdict

The script applies these rules. Read them before you change a verdict with `set-verdict`.

## 1. Which `.md` files are looked at

The script reads every `.md` file that git tracks or that is untracked but not ignored. Without git, it walks the folder and skips `node_modules`, `.git`, `dist`, `build`, `vendor` and `.venv`.

These are checked in order:

1. **Excluded, so never listed:** anything under `.git/`, `.claude/`, `.github/`, `.gitlab/`, `.agents/`, `.codex/`, `.cursor/`, `node_modules/` or `docs/wiki/`.
2. **Candidate:** every `.md` file under `docs/superpowers/`, including `README.md` and `PROGRESS.md` inside a plan folder.
3. **Protected, so never touched:**
   - names starting with `README`, `CHANGELOG`, `LICENSE`/`LICENCE`, `CONTRIBUTING`, `CODE_OF_CONDUCT` or `SECURITY`;
   - `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `GEMINI.md`, `MISTAKES.md`, `SKILL.md`, `DESIGN.md` and `ARCHITECTURE.md`.
4. **Candidate** if any of these holds:
   - the name starts with `YYYY-MM-DD`, or a parent folder does;
   - a parent folder is named `progress`, `plan(s)`, `handoff(s)`, `review(s)`, `task(s)`, `audit(s)` or `audit-reports`;
   - the name has a token `plan`, `plans`, `todo`, `tasks`, `handoff`, `progress` or `checklist`;
   - the file has the superpowers plan header "For agentic workers";
   - the file has 10 or more checkbox lines.
5. **Everything else is a reference doc.** It is kept and not listed.

## 2. How files group into task sets

1. **Slug:** the name without the date, without `.md`, and without a kind suffix (`-design`, `-spec`, `-plan`, `-implementation`, `-review`, `-handoff`, `-smoke`, `-validation`).
2. **A dated folder** makes one set. If the folder holds more than 150 KB, each file becomes a set of its own, and `README`, `PROGRESS` and `index` files stay in the folder's set. A folder slug with one word gets its parent folder's name in front, as in `audit-reports-full`.
3. **Dated files with the same slug** join one set, whatever their dates. On the same date, a slug that is a prefix of another one also joins. Undated files are never joined by name.
4. **A handoff, review, validation, progress or notes file** that names another candidate's full path joins the set of the plan it names. If it names no plan, it joins the spec's set.
5. **A plan that names a spec** joins the spec's set, but only if it is the only plan that names it. A spec named by several plans stays apart (shown as "shared spec").
6. **Date:** the earliest date in a name. Otherwise the first commit that touched the file. Otherwise the file's modified time.
7. **Id:** `<date>-<slug>`.
8. **A new file whose slug matches a set that is already sealed** makes a set with `Updates: <old id>`. `show` prints this.

## 3. Evidence

- **Named files.** These are the paths in backticks and the `Create:`/`Modify:`/`Test:`/`Delete:` targets in the set's files. Other `.md` paths do not count. Folders (`docs/`, `src/`) do not count either, because they match everything inside them.
- **File commits.** These are commits on or after the set date that touch a named file.
- **Subject matches.** These are commits on or after the set date whose subject shares 2 or more topic words with the slug. One word is enough only if it has 5 or more letters, is in 2 or fewer commit subjects, and is in no other set's slug. Short words and the words `plan`, `design`, `spec`, `phase`, `task`, `fix` and `add` do not count.
- **Merge matches.** These are merge commits whose subject matches the same way.
- **Task matches.** A task is a heading in a set file, `# Task 1.4: Title` (levels 1 to 4; the separator can be `:`, `—` or `-`). A commit matches a task when both of these hold:
  - its subject names the same number (`task 1.4:` or `(Task 5)`; 1.4 never matches 1.41);
  - 60% or more of the title's words are in the subject, or 80% or more of the subject's words are in the title.

  A `feat(x):` prefix and text in brackets are ignored. Words of fewer than 3 letters and the words `and`, `the`, `for`, `with`, `from`, `into`, `via` and `task` are ignored too. Plurals are not merged.
- **Report words.** In handoff, review, progress and notes files, the last match in the newest file wins.
  - Complete: complete, completed, PASS, merged, shipped, accepted.
  - Not done: BLOCK, blocked, next steps, TODO, in progress, not done, awaiting review.
- **Active signals:**
  - a named file has uncommitted changes;
  - the current branch shares 2 or more topic words with the slug;
  - a file of the set was edited in the last 7 days, with no matching commit since;
  - a tracked file of the set has uncommitted changes.

  An untracked spec or plan is not, by itself, an active signal.
- **Weak.** A named file that 3 or more sets name is shared. If the only evidence is commits on shared files, the set is weak.
- **Links.** A link is a mention of a set file's exact path, or of a folder holding it (`docs/progress/`). For a set split out of a dated folder, a mention of any file in that same folder also counts ("the plan's `README.md` plus one file per phase"). Mentions of `docs/`, `docs/superpowers/` and `docs/superpowers/<x>/` do not count. Links from inside `docs/wiki/` do not count. Links from ignore files (`.gitignore`, `.dockerignore` and the like) do not count either.

## 4. Verdict

1. **active** if there is any active signal, or the latest report says not done.
2. **No git:** done only if a report says complete. Otherwise unsure.
3. **done** if the set has task headings and every task has a matching commit ("all N tasks have matching commits").
   **unsure** if only some do ("k of N tasks have matching commits"). This outranks steps 4 to 6, because a task with no commit means the plan may be only part done.
   `show <id>` lists which tasks matched.
3a. **unsure, weak** if the evidence is weak.
4. **done** if there is a subject match, a merge match or a "complete" report.
5. **unsure** otherwise ("no matching commit", or "spec only").

Then these rules apply:

- **A done set** becomes unsure ("linked from <file>") when one of these links to it: a protected file, a reference doc, a code file, or a file in a set that is not done.
- **A shared spec** is unsure until every set that names it is done. Then it is done.
- **An override** from `set-verdict` wins, and the table marks it "(override)".
