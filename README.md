# aStack-docs-cleanup

<img width="2688" height="1512" alt="Docs" src="https://github.com/user-attachments/assets/ba72ce7c-830e-4f42-915d-03512738bf07" />

A Claude Code skill that compacts finished work-record `.md` files into two things:

- **`docs/wiki/`**, an agent wiki that is built to be searched. Every log line is a complete answer (date, area, what changed, commit), so "when did we change X?" costs a few hundred tokens, not a read of 100 files.
- **`docs/wiki/history.html`**, a plain-English history page for people, written in the style of ASD-STE100 Simplified Technical English.

These records are often specs, plans, handoffs, progress reports and audits, for example the ones left by [superpowers](https://github.com/obra/superpowers).

The originals are packed into gzip files that search tools skip, and then deleted. Nothing is deleted without the owner's yes in the current conversation, and active work, reference docs and protected files are never touched.

## Install

```
git clone https://github.com/Anasou7/aStack-docs-cleanup ~/.claude/skills/docs-cleanup
```

You need Node 18 or later and git. The script uses no npm packages.

## Use

In Claude Code, type `/docs-cleanup` or ask Claude to "clean up the docs folder". The skill:

1. scans the repo;
2. shows a table of the sets that are done, active and unsure, with the evidence for each;
3. runs one batch after you say yes;
4. never commits.

To bring files back: `node scripts/docs-cleanup.mjs restore --set <id>`.

The rules are in `SKILL.md` and `reference/`.

## Tests

```
node --test "tests/*.test.mjs"
```
