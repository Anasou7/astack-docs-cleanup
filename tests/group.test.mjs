import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugOf, groupSets } from '../scripts/lib/group.mjs';

// Build candidates without touching disk.
function cand(path, kind, bytes = 100, mtime = '2026-01-01T00:00:00.000Z') {
  return { path, kind, reason: 't', outsideDocs: !path.startsWith('docs/'), bytes, sha256: 'x', mtime, tracked: false };
}
const ids = (sets) => sets.map((s) => s.id);

test('slugOf strips date, extension and kind suffix', () => {
  assert.deepEqual(slugOf('docs/superpowers/specs/2026-09-17-p1-quota-and-phase-sticky-design.md'),
    { date: '2026-09-17', slug: 'p1-quota-and-phase-sticky', folder: null, fileSlug: 'p1-quota-and-phase-sticky' });
  assert.equal(slugOf('PLAN.md').slug, 'plan');
  assert.equal(slugOf('PLAN.md').date, null);
  const f = slugOf('docs/superpowers/plans/2026-11-29-retail-ai-studio/phase-1-foundation.md');
  assert.equal(f.date, '2026-11-29');
  assert.equal(f.slug, 'retail-ai-studio');
  assert.equal(f.fileSlug, 'phase-1-foundation');
  assert.equal(f.folder, 'docs/superpowers/plans/2026-11-29-retail-ai-studio');
});

test('spec, plan and two handoffs with one slug form one set', () => {
  const c = [
    cand('docs/superpowers/specs/2026-09-17-p1-quota-and-phase-sticky-design.md', 'spec'),
    cand('docs/superpowers/plans/2026-09-17-p1-quota-and-phase-sticky.md', 'plan'),
    cand('docs/superpowers/handoffs/2026-09-17-p1-quota-and-phase-sticky-implementation.md', 'handoff'),
    cand('docs/superpowers/handoffs/2026-09-17-p1-quota-and-phase-sticky-review.md', 'handoff'),
  ];
  const sets = groupSets(c, new Map(), []);
  assert.deepEqual(ids(sets), ['2026-09-17-p1-quota-and-phase-sticky']);
  assert.equal(sets[0].files.length, 4);
  assert.deepEqual(sets[0].kinds, ['handoff', 'plan', 'spec']);
  assert.equal(sets[0].bytes, 400);
});

test('same-date prefix slug joins', () => {
  const c = [
    cand('docs/superpowers/specs/2026-09-26-live-effort-switch-design.md', 'spec'),
    cand('docs/validation/2026-09-26-live-effort-smoke.md', 'validation'),
  ];
  assert.deepEqual(ids(groupSets(c, new Map(), [])), ['2026-09-26-live-effort-switch']);
});

test('plan folder over 150 KB splits per file; README and PROGRESS stay with the folder set', () => {
  const d = 'docs/superpowers/plans/2026-11-29-retail-ai-studio';
  const c = [
    cand(`${d}/README.md`, 'plan', 30000), cand(`${d}/PROGRESS.md`, 'plan', 4000),
    cand(`${d}/phase-1-foundation.md`, 'plan', 90000), cand(`${d}/phase-2-models.md`, 'plan', 60000),
    cand('docs/superpowers/specs/2026-11-29-retail-ai-studio-design.md', 'spec', 35000),
  ];
  const sets = groupSets(c, new Map(), []);
  assert.deepEqual(ids(sets), [
    '2026-11-29-retail-ai-studio',
    '2026-11-29-retail-ai-studio-phase-1-foundation',
    '2026-11-29-retail-ai-studio-phase-2-models',
  ]);
  assert.deepEqual(sets[0].files.sort(), [`${d}/PROGRESS.md`, `${d}/README.md`, 'docs/superpowers/specs/2026-11-29-retail-ai-studio-design.md']);
});

test('audit folder under 150 KB is one set with parent-prefixed slug', () => {
  const c = [
    cand('audit-reports/2026-12-14-full/00-summary.md', 'review', 27000),
    cand('audit-reports/2026-12-14-full/02-code-findings.md', 'review', 60000),
  ];
  const sets = groupSets(c, new Map(), []);
  assert.deepEqual(ids(sets), ['2026-12-14-audit-reports-full']);
  assert.equal(sets[0].outsideDocs, true);
});

test('spec named by two plans stays alone with sharedSpecOf', () => {
  const spec = 'docs/superpowers/specs/2026-03-01-shop-design.md';
  const c = [cand(spec, 'spec'), cand('docs/superpowers/plans/2026-03-02-cart.md', 'plan'), cand('docs/superpowers/plans/2026-03-05-checkout.md', 'plan')];
  const texts = new Map([
    ['docs/superpowers/plans/2026-03-02-cart.md', `# Cart\n**Spec:** \`${spec}\``],
    ['docs/superpowers/plans/2026-03-05-checkout.md', `# Checkout\nSee ${spec}`],
  ]);
  const sets = groupSets(c, texts, []);
  assert.deepEqual(ids(sets), ['2026-03-01-shop', '2026-03-02-cart', '2026-03-05-checkout']);
  assert.deepEqual(sets[0].sharedSpecOf, ['2026-03-02-cart', '2026-03-05-checkout']);
  assert.deepEqual(sets[1].sharedSpecOf, []);
});

test('plan naming a spec alone joins it; handoff naming the plan joins it', () => {
  const spec = 'docs/superpowers/specs/2026-03-01-shop-design.md';
  const plan = 'docs/superpowers/plans/2026-03-02-cart.md';
  const c = [cand(spec, 'spec'), cand(plan, 'plan'), cand('docs/progress/task-1.1.md', 'progress')];
  const texts = new Map([[plan, `# Cart plan\n${spec}`], ['docs/progress/task-1.1.md', `Report for ${plan}`]]);
  const sets = groupSets(c, texts, []);
  assert.equal(sets.length, 1);
  assert.equal(sets[0].id, '2026-03-01-cart');
  assert.equal(sets[0].title, 'Cart plan');
});

test('undated PLAN.md takes its first commit date', () => {
  const commits = [
    { hash: 'b', short: 'b', date: '2026-03-01', subject: 'edit', files: ['PLAN.md'], merge: false },
    { hash: 'a', short: 'a', date: '2026-02-01', subject: 'add', files: ['PLAN.md', 'x.js'], merge: false },
  ];
  assert.deepEqual(ids(groupSets([cand('PLAN.md', 'plan')], new Map(), commits)), ['2026-02-01-plan']);
});

test('undated file without commits uses its oldest mtime date', () => {
  const sets = groupSets([cand('docs/progress/task-2.md', 'progress', 10, '2025-05-06T10:00:00.000Z')], new Map(), []);
  assert.deepEqual(ids(sets), ['2025-05-06-task-2']);
});

test('undated files with the same slug stay apart', () => {
  const c = [cand('docs/progress/summary.md', 'progress', 10, '2026-01-01T00:00:00Z'), cand('audits/summary.md', 'review', 10, '2026-01-01T00:00:00Z')];
  const sets = groupSets(c, new Map(), []);
  assert.deepEqual(ids(sets), ['2026-01-01-summary', '2026-01-01-summary-2']);
});

test('CRLF heading gives the same title', () => {
  const p = 'docs/superpowers/plans/2026-01-01-x.md';
  const sets = groupSets([cand(p, 'plan')], new Map([[p, '# Title here\r\n\r\nbody\r\n']]), []);
  assert.equal(sets[0].title, 'Title here');
});
