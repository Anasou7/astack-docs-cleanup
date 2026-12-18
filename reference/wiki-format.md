# Agent wiki format

The wiki is built to be searched, not read. A Grep hit costs only the lines it returns, so **every line must be a complete answer on its own**: the set id, then what, where and which commit.

## Files

| File | What it holds | Who writes it |
|---|---|---|
| `docs/wiki/index.md` | Lookup rules, Areas, In progress, latest 30 task sets | The script. You edit only the Areas block. |
| `docs/wiki/archive-index.md` | Task sets older than the latest 30 | The script |
| `docs/wiki/log/YYYY-MM.md` | Log entries for sets dated in that month | `seal`, from your staged entry |
| `docs/wiki/history.html` | Owner page; the data is encoded so searches skip it | The script |
| `docs/wiki/originals/<date>-b<n>.json.gz` | Packed originals (gzip, base64) | `seal` |

## A log entry

```
## 2026-03-02-landing-refresh · done · New landing page picture
Source: plan, spec, 1 handoff
Result: new hero picture on the landing page, alt text added, images now WebP.
- 2026-03-02-landing-refresh · landing page · hero picture (image, photo) hero.jpg → team-photo.webp · f00ba12
- 2026-03-02-landing-refresh · landing page · alt text added to the hero picture · f00ba12
- 2026-03-02-landing-refresh · decision · landing page · WebP for hero images because it is about half the size of JPG
- 2026-03-02-landing-refresh · open#1 · landing page · mobile crop not tested on iOS
- 2026-03-02-landing-refresh · files · src/pages/Landing.tsx, public/hero.webp
- 2026-03-02-landing-refresh · keywords · picture, photo, hero, alt text, WebP
Replaces: 2025-01-09-landing-winter
Resolves: 2025-11-03-mobile-fixes#2
```

`seal` adds ` (packed in originals/<pack>)` to the `Source:` line. Do not write it yourself.

## Line kinds

The separator is exactly ` · `: a space, a middle dot (U+00B7) and a space.

| Kind | Shape |
|---|---|
| change | `- <id> · <area> · <text> · <commit>` (commit is 7–40 hex characters, or `commit ?`) |
| decision | `- <id> · decision · <area> · <what> because <why>` |
| open item | `- <id> · open#<n> · <area> · <what is left>` |
| files | `- <id> · files · <path>, <path>, …` |
| keywords | `- <id> · keywords · <word>, <word>, …` |

## Lint rules

`stage` and `lint` enforce these:

- There is exactly one heading: `## <id> · done · <title>`. The id is `YYYY-MM-DD-slug` and must equal the set id from `show`.
- `Source:` and `Result:` are present.
- There is at least one change line.
- Every bullet starts with the heading's id.
- Every area on a change, decision or open line is in the Areas block of `index.md`. The check ignores case.
- Every change line ends with a commit field.
- Change and decision lines are 300 characters or fewer.
- `open#n` numbers are unique in the entry.
- Each `Replaces:` and `Updates:` id exists in the logs or in another staged entry, and so does each `Resolves:` `<id>#<n>`.
- No other lines are allowed. Blank lines are fine.

## Back-patching (done by the script)

- `Replaces: X` adds ` · replaced by <new id>` to X's heading and to X's line in the index.
- `Resolves: X#n` rewrites X's open line to `- X · open#n · resolved <date> by <new id> · <area> · <text>`.
- Running it twice changes nothing. An unknown id stops `seal` before any file changes.

## index.md

```
# Project wiki: <project>
Lookup: search docs/wiki/log/ for the term or its area. Each line is a full answer.
More: read the set's entry (## <id>) in log/YYYY-MM.md. Exact change: git show <commit>.
Originals: packed, not searchable. List: docs-cleanup restore --list. Restore: docs-cleanup restore --set <id> (script: …)
Covers <N> task sets, <first> to <last>. Last run: <date>. [Older sets: archive-index.md]

## Areas (search these names)
<!-- edit this section by hand; the script keeps it -->
landing page: front page, homepage, hero, home

## In progress (not compacted)
- <id> · <path>, <path>

## Task sets (latest 30)
- <id> · <title> · <result>[ · replaced by <id>]
```

## How an agent looks things up

1. Grep `docs/wiki/log/` for the owner's word and its area name. The aliases are in `index.md` → Areas.
2. Answer from the hit line, giving the date (the id prefix), what changed and the commit.
3. For more detail, read the `## <id>` entry in `log/<YYYY-MM>.md`. For the exact change, run `git show <commit>`.
4. If there is no hit, say what was searched, then check `git log` before answering "never".
