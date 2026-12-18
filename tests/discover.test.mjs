import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers/fixture.mjs';
import { classify, discover, discoverAll } from '../scripts/lib/discover.mjs';

const twelveBoxes = Array.from({ length: 12 }, (_, i) => `- [ ] item ${i}`).join('\n');

const rows = [
  ['docs/superpowers/plans/2026-11-29-x/README.md', '', 'candidate', 'plan'],
  ['docs/superpowers/plans/2026-11-29-x/PROGRESS.md', '', 'candidate', 'plan'],
  ['docs/superpowers/specs/2026-11-29-x-design.md', '', 'candidate', 'spec'],
  ['docs/superpowers/handoffs/2026-09-17-x-review.md', '', 'candidate', 'handoff'],
  ['README.md', '', 'protected', null],
  ['public/landing/README.md', '', 'protected', null],
  ['DESIGN.md', twelveBoxes, 'protected', null],
  ['CLAUDE.md', '', 'protected', null],
  ['.agents/skills/shadcn/SKILL.md', '', 'excluded', null],
  ['docs/wiki/log/2026-01.md', '', 'excluded', null],
  ['node_modules/pkg/notes.md', '', 'excluded', null],
  ['docs/progress/task-1.1.md', '', 'candidate', 'progress'],
  ['docs/progress/loop/next-task.md', '', 'candidate', 'progress'],
  ['audit-reports/2026-12-14-full/02-code-findings.md', '', 'candidate', 'review'],
  ['audit-reports/2026-12-14-full/00-summary.md', '', 'candidate', 'review'],
  ['docs/feedback/2026-12-15-first-retailer-visit.md', '', 'candidate', 'record'],
  ['PLAN.md', '', 'candidate', 'plan'],
  ['docs/research/04-naming.md', '', 'reference', null],
  ['docs/research/research_notes/Xost Greek market launch/naming.md', '', 'reference', null],
  ['docs/deploy.md', '', 'reference', null],
  ['docs/design-notes.md', '', 'reference', null],
  ['notes/ideas.md', twelveBoxes, 'candidate', 'record'],
  ['docs/x.md', '> **For agentic workers:** REQUIRED SUB-SKILL', 'candidate', 'record'],
];

test('classify table', () => {
  for (const [p, text, status, kind] of rows) {
    const c = classify(p, text);
    assert.equal(c.status, status, `${p} status`);
    if (kind) assert.equal(c.kind, kind, `${p} kind`);
    assert.equal(typeof c.reason, 'string');
  }
});

test('discover keeps exact path with spaces and non-ASCII', () => {
  const root = makeRepo({ untracked: { 'docs/superpowers/plans/2026-01-02-é plan/Phase one.md': '# Phase one' } });
  const c = discover(root);
  assert.deepEqual(c.map((x) => x.path), ['docs/superpowers/plans/2026-01-02-é plan/Phase one.md']);
  assert.match(c[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(c[0].bytes, Buffer.byteLength('# Phase one'));
});

test('discover marks outsideDocs and tracked', () => {
  const root = makeRepo({
    commits: [{ date: '2026-01-01', message: 'init', files: { 'PLAN.md': '# Plan', 'README.md': '# Readme' } }],
    untracked: { 'docs/progress/task-1.md': '# Task 1', 'docs/deploy.md': '# Deploy' },
  });
  const byPath = Object.fromEntries(discover(root).map((c) => [c.path, c]));
  assert.deepEqual(Object.keys(byPath).sort(), ['PLAN.md', 'docs/progress/task-1.md']);
  assert.equal(byPath['PLAN.md'].outsideDocs, true);
  assert.equal(byPath['PLAN.md'].tracked, true);
  assert.equal(byPath['docs/progress/task-1.md'].outsideDocs, false);
  assert.equal(byPath['docs/progress/task-1.md'].tracked, false);
  const all = discoverAll(root);
  assert.deepEqual(all.kept.map((k) => [k.path, k.status]).sort(), [['README.md', 'protected'], ['docs/deploy.md', 'reference']]);
});
