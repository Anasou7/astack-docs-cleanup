import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers/fixture.mjs';
import { namedFiles, analyze, renderTable } from '../scripts/lib/evidence.mjs';

const NOW = new Date('2026-06-01T12:00:00Z');
const OLD = '2026-03-01T12:00:00Z';
const PLAN = 'docs/superpowers/plans/2026-03-01-shopping-cart.md';
const PLAN_TEXT = '# Shopping cart\n\n### Task 1\n**Files:**\n- Modify: `src/cart.js:10-20`\n';
const old = (...paths) => Object.fromEntries(paths.map((p) => [p, OLD]));

function cartRepo(extra = {}) {
  return makeRepo({
    commits: [
      { date: '2026-03-01', message: 'chore: start', files: { 'src/cart.js': 'v1' } },
      { date: '2026-03-03', message: 'feat: shopping cart totals', files: { 'src/cart.js': 'v2' } },
      ...(extra.commits ?? []),
    ],
    untracked: { [PLAN]: PLAN_TEXT, ...(extra.untracked ?? {}) },
    uncommitted: extra.uncommitted ?? {},
    branch: extra.branch,
    mtimes: { ...old(PLAN, ...Object.keys(extra.untracked ?? {})), ...(extra.mtimes ?? {}) },
  });
}
const verdictOf = (r, id) => r.verdicts.get(id);

test('namedFiles reads backticked paths and Create/Modify targets', () => {
  const t = 'Create: `src/a.ts`\nModify: src/b c.ts\n`docs/x/` and `npm run check` and `https://x.io/a.js` and `src/*.ts` and `./lib/z.mjs:3-9`';
  assert.deepEqual(namedFiles(t).sort(), ['docs/x/', 'lib/z.mjs', 'src/a.ts', 'src/b']);
});

test('done: subject match after plan date', () => {
  const r = analyze(cartRepo(), { now: NOW });
  const v = verdictOf(r, '2026-03-01-shopping-cart');
  assert.equal(v.verdict, 'done', v.reason);
  const table = renderTable(r.sets, r.verdicts, r.evidence);
  assert.match(table, /^DONE/m);
  assert.match(table, /[0-9a-f]{7,} feat: shopping cart totals/);
});

test('active: named file has uncommitted change', () => {
  const r = analyze(cartRepo({ uncommitted: { 'src/cart.js': 'dirty' } }), { now: NOW });
  const v = verdictOf(r, '2026-03-01-shopping-cart');
  assert.equal(v.verdict, 'active');
  assert.match(v.reason, /src\/cart\.js/);
});

test('active: branch name matches topic', () => {
  const r = analyze(cartRepo({ branch: 'feat/shopping-cart' }), { now: NOW });
  assert.equal(verdictOf(r, '2026-03-01-shopping-cart').verdict, 'active');
});

test('active: plan edited 2 days before now with no later commit', () => {
  const r = analyze(cartRepo({ mtimes: { [PLAN]: '2026-05-30T12:00:00Z' } }), { now: NOW });
  const v = verdictOf(r, '2026-03-01-shopping-cart');
  assert.equal(v.verdict, 'active');
  assert.match(v.reason, /edited 2026-05-30/);
});

test('not active: own spec untracked and 30 days old', () => {
  const spec = 'docs/superpowers/specs/2026-03-01-shopping-cart-design.md';
  const r = analyze(cartRepo({ untracked: { [spec]: '# Cart design' }, mtimes: { [spec]: '2026-05-02T12:00:00Z' } }), { now: NOW });
  assert.equal(verdictOf(r, '2026-03-01-shopping-cart').verdict, 'done');
});

test('unsure: spec only, no subject match', () => {
  const spec = 'docs/superpowers/specs/2026-03-05-wishlist-design.md';
  const r = analyze(makeRepo({ commits: [{ date: '2026-03-06', message: 'chore: deps', files: { 'a.js': '1' } }], untracked: { [spec]: '# Wishlist' }, mtimes: old(spec) }), { now: NOW });
  const v = verdictOf(r, '2026-03-05-wishlist');
  assert.equal(v.verdict, 'unsure');
  assert.match(v.reason, /no matching commit/);
});

test('unsure: weak, only commits on shared App.tsx', () => {
  const p = (slug) => `docs/superpowers/plans/2026-03-01-${slug}.md`;
  const untracked = {
    [p('alpha-thing')]: '# A\nModify: `src/App.tsx`', [p('bravo-thing')]: '# B\nModify: `src/App.tsx`', [p('charlie-thing')]: '# C\nModify: `src/App.tsx`',
  };
  const root = makeRepo({
    commits: [{ date: '2026-02-01', message: 'init', files: { 'src/App.tsx': '0' } }, { date: '2026-03-04', message: 'chore: tidy layout', files: { 'src/App.tsx': '1' } }],
    untracked, mtimes: old(...Object.keys(untracked)),
  });
  const r = analyze(root, { now: NOW });
  const v = verdictOf(r, '2026-03-01-alpha-thing');
  assert.equal(v.verdict, 'unsure');
  assert.equal(v.reason, 'weak: shared file only (src/App.tsx)');
  assert.match(renderTable(r.sets, r.verdicts, r.evidence), /weak: shared file only \(src\/App\.tsx\)/);
});

test('unsure: linked from CLAUDE.md by exact path', () => {
  const r = analyze(cartRepo({ untracked: { 'CLAUDE.md': `Read \`${PLAN}\` first.` } }), { now: NOW });
  const v = verdictOf(r, '2026-03-01-shopping-cart');
  assert.equal(v.verdict, 'unsure');
  assert.equal(v.reason, 'linked from CLAUDE.md');
});

test('unsure: linked from CLAUDE.md by folder mention docs/progress/', () => {
  const rep = 'docs/progress/task-1.1.md';
  const root = makeRepo({ untracked: { [rep]: '# Task 1.1\nStatus: complete', 'CLAUDE.md': 'Per-task reports: `docs/progress/`' }, mtimes: old(rep) });
  const r = analyze(root, { now: NOW });
  const set = r.sets.find((s) => s.files.includes(rep));
  assert.equal(r.verdicts.get(set.id).verdict, 'unsure');
  assert.equal(r.verdicts.get(set.id).reason, 'linked from CLAUDE.md');
});

test('link to docs/superpowers/specs/ does not count', () => {
  const r = analyze(cartRepo({ untracked: { 'CLAUDE.md': 'Save specs in docs/superpowers/specs/ and plans in `docs/superpowers/plans/`.' } }), { now: NOW });
  assert.equal(verdictOf(r, '2026-03-01-shopping-cart').verdict, 'done');
});

test('link from an active set makes the linked set unsure', () => {
  const active = 'docs/superpowers/plans/2026-03-10-next-steps-work.md';
  const r = analyze(cartRepo({
    untracked: { [active]: `# Next\nSee ${PLAN}\nModify: \`src/cart.js\`` },
    mtimes: { [active]: '2026-05-31T12:00:00Z' },
  }), { now: NOW });
  assert.equal(r.verdicts.get('2026-03-10-next-steps-work').verdict, 'active');
  const v = verdictOf(r, '2026-03-01-shopping-cart');
  assert.equal(v.verdict, 'unsure');
  assert.equal(v.reason, `linked from ${active}`);
});

test('awaiting review is not done', () => {
  const rep = 'docs/progress/task-2.md';
  const r = analyze(makeRepo({ untracked: { [rep]: '# Task 2\nStatus: done, awaiting review\n' }, mtimes: old(rep) }), { now: NOW });
  const set = r.sets.find((s) => s.files.includes(rep));
  assert.notEqual(r.verdicts.get(set.id).verdict, 'done');
});

test('no git: complete handoff gives done, else unsure', () => {
  const a = 'docs/superpowers/handoffs/2026-03-01-alpha-handoff.md';
  const b = 'docs/superpowers/plans/2026-03-02-bravo.md';
  const root = makeRepo({ git: false, files: { [a]: '# Alpha\nImplementation complete.', [b]: '# Bravo' }, mtimes: old(a, b) });
  const r = analyze(root, { now: NOW });
  assert.equal(r.verdicts.get('2026-03-01-alpha').verdict, 'done');
  assert.equal(r.verdicts.get('2026-03-02-bravo').verdict, 'unsure');
});

test('repo with no commits: analyze does not throw, verdict unsure', () => {
  const r = analyze(makeRepo({ untracked: { [PLAN]: PLAN_TEXT }, mtimes: old(PLAN) }), { now: NOW });
  assert.equal(verdictOf(r, '2026-03-01-shopping-cart').verdict, 'unsure');
});

test('CRLF handoff words parse', () => {
  const ho = 'docs/superpowers/handoffs/2026-03-01-shopping-cart-implementation.md';
  const root = makeRepo({ git: false, files: { [PLAN]: PLAN_TEXT, [ho]: '# Handoff\r\nNext steps: none.\r\nStatus: complete\r\n' }, mtimes: old(PLAN, ho) });
  assert.equal(analyze(root, { now: NOW }).verdicts.get('2026-03-01-shopping-cart').verdict, 'done');
});

test('shared spec stays unsure until both plans are done', () => {
  const spec = 'docs/superpowers/specs/2026-03-01-shop-design.md';
  const cart = 'docs/superpowers/plans/2026-03-02-cart-totals.md';
  const pay = 'docs/superpowers/plans/2026-03-05-payment-page.md';
  const files = { [spec]: '# Shop', [cart]: `# Cart\n${spec}`, [pay]: `# Pay\n${spec}` };
  const base = [{ date: '2026-03-01', message: 'init', files: { 'a.js': '0' } }, { date: '2026-03-03', message: 'feat: cart totals', files: { 'a.js': '1' } }];
  let r = analyze(makeRepo({ commits: base, untracked: files, mtimes: old(...Object.keys(files)) }), { now: NOW });
  assert.equal(r.verdicts.get('2026-03-02-cart-totals').verdict, 'done');
  assert.equal(r.verdicts.get('2026-03-01-shop').verdict, 'unsure');
  assert.match(r.verdicts.get('2026-03-01-shop').reason, /^shared spec: 2026-03-05-payment-page not done/);
  r = analyze(makeRepo({ commits: [...base, { date: '2026-03-06', message: 'feat: payment page', files: { 'a.js': '2' } }], untracked: files, mtimes: old(...Object.keys(files)) }), { now: NOW });
  assert.equal(r.verdicts.get('2026-03-01-shop').verdict, 'done');
});

test('override wins and is marked', () => {
  const r = analyze(cartRepo(), { now: NOW, overrides: { '2026-03-01-shopping-cart': { verdict: 'unsure', reason: 'owner wants to keep it' } } });
  const v = verdictOf(r, '2026-03-01-shopping-cart');
  assert.deepEqual([v.verdict, v.reason, v.source], ['unsure', 'owner wants to keep it', 'override']);
});

test('named folders like docs/ and src/ are not evidence', () => {
  const plan = 'docs/superpowers/plans/2026-03-01-shopping-cart.md';
  const root = makeRepo({
    commits: [{ date: '2026-02-01', message: 'init', files: { 'src/other.js': '0' } }, { date: '2026-03-02', message: 'chore: unrelated', files: { 'src/other.js': '1' } }],
    untracked: { [plan]: '# Cart\nWork in `docs/` and `src/` and `/`.\n', 'docs/feedback/note.md': 'x' },
    uncommitted: { 'src/other.js': 'dirty' },
    mtimes: { [plan]: OLD, 'docs/feedback/note.md': OLD },
  });
  const r = analyze(root, { now: NOW });
  const v = verdictOf(r, '2026-03-01-shopping-cart');
  assert.equal(v.verdict, 'unsure', v.reason);
  assert.equal(r.evidence.get('2026-03-01-shopping-cart').fileCommits.length, 0);
});

test('a rare word shared by several sets is not a subject match', () => {
  const p = (s) => `docs/superpowers/plans/2026-03-01-studio-${s}.md`;
  const untracked = { [p('alpha')]: '# A', [p('bravo')]: '# B', [p('charlie')]: '# C' };
  const root = makeRepo({
    commits: [{ date: '2026-02-01', message: 'init', files: { 'a.js': '0' } }, { date: '2026-03-04', message: 'Add edit as the cheapest studio-shot model', files: { 'a.js': '1' } }],
    untracked, mtimes: old(...Object.keys(untracked)),
  });
  const r = analyze(root, { now: NOW });
  for (const s of ['alpha', 'bravo', 'charlie']) assert.equal(r.verdicts.get(`2026-03-01-studio-${s}`).verdict, 'unsure', s);
});

test('a mention in an ignore file is not a link', () => {
  const r = analyze(cartRepo({ untracked: { '.dockerignore': `${PLAN}\nnode_modules\n` } }), { now: NOW });
  assert.equal(verdictOf(r, '2026-03-01-shopping-cart').verdict, 'done');
});

test('a link to one file of a dated folder protects the sets split from that folder', () => {
  const d = 'docs/superpowers/plans/2026-03-01-shop';
  const big = 'x'.repeat(90 * 1024);
  const untracked = {
    [`${d}/README.md`]: '# Shop plan\n', [`${d}/phase-1-cart.md`]: `# Cart\nModify: \`src/cart.js\`\n${big}`, [`${d}/phase-2-wishlist.md`]: `# Wishlist\n${big}`,
    'CLAUDE.md': `Plan: \`${d}/README.md\` plus one file per phase.`,
  };
  const root = makeRepo({
    commits: [{ date: '2026-02-01', message: 'init', files: { 'src/cart.js': '0' } }, { date: '2026-03-03', message: 'feat: cart totals for the shop', files: { 'src/cart.js': '1' } }],
    untracked, mtimes: old(`${d}/README.md`, `${d}/phase-1-cart.md`, `${d}/phase-2-wishlist.md`),
  });
  const r = analyze(root, { now: NOW });
  const v = r.verdicts.get('2026-03-01-plans-shop-phase-1-cart');
  assert.equal(v.verdict, 'unsure', v.reason);
  assert.equal(v.reason, 'linked from CLAUDE.md');
});

// --- Task-numbered commits ("task 1.4: ...", "(Task 5)") ---
function taskRepo(planText, commitSubjects, planPath = 'docs/superpowers/plans/2026-03-01-retail-build.md') {
  return makeRepo({
    commits: [{ date: '2026-02-01', message: 'init', files: { 'a.js': '0' } },
      ...commitSubjects.map((m, i) => ({ date: '2026-03-02', message: m, files: { 'a.js': String(i + 1) } }))],
    untracked: { [planPath]: planText }, mtimes: old(planPath),
  });
}

test('every task heading matched by a "task N: title" commit gives done', () => {
  const plan = '# Build\n### Task 1.1: Project scaffold and checks\n### Task 1.2: Two languages and design tokens\n';
  const r = analyze(taskRepo(plan, ['task 1.1: Project scaffold and checks (GLM, unreviewed checkpoint)', 'task 1.2: two languages, design tokens']), { now: NOW });
  const v = verdictOf(r, '2026-03-01-retail-build');
  assert.equal(v.verdict, 'done', v.reason);
  assert.equal(v.reason, 'all 2 tasks have matching commits');
  assert.match(renderTable(r.sets, r.verdicts, r.evidence), /[0-9a-f]{7,} task 1\.1: Project scaffold/);
});

test('some tasks matched gives unsure with the count', () => {
  const plan = '# Build\n### Task 1.1: Project scaffold and checks\n### Task 1.2: Two languages and design tokens\n';
  const v = verdictOf(analyze(taskRepo(plan, ['task 1.1: Project scaffold and checks']), { now: NOW }), '2026-03-01-retail-build');
  assert.deepEqual([v.verdict, v.reason], ['unsure', '1 of 2 tasks have matching commits']);
});

test('a task number with an unrelated title does not match', () => {
  const plan = '# Product\n### Task 3: Real RevenueCat paywall + entitlements wiring\n';
  const v = verdictOf(analyze(taskRepo(plan, ['feat(payments): real trial/subscription contract, entitlement gates, paywall (Task 3)']), { now: NOW }), '2026-03-01-retail-build');
  assert.deepEqual([v.verdict, v.reason], ['unsure', 'no matching commit']);
});

test('a short commit title inside the task title matches', () => {
  const plan = '# Ops\n### Task 6.1: Library browse and delete\n';
  assert.equal(verdictOf(analyze(taskRepo(plan, ['task 6.1: library']), { now: NOW }), '2026-03-01-retail-build').verdict, 'done');
});

test('a progress report h1 with an em dash matches its task commit', () => {
  const rep = 'docs/progress/task-3.4.md';
  const r = analyze(taskRepo('# Task 3.4 — Studio shot and the Product shot mode\nStatus: written\n', ['task 3.4: studio shot and product shot mode'], rep), { now: NOW });
  const set = r.sets.find((s) => s.files.includes(rep));
  assert.equal(r.verdicts.get(set.id).verdict, 'done', r.verdicts.get(set.id).reason);
});

test('task 1.4 does not match a commit for task 1.41', () => {
  const plan = '# Build\n### Task 1.4: Key vault and user settings\n';
  const v = verdictOf(analyze(taskRepo(plan, ['task 1.41: key vault and user settings']), { now: NOW }), '2026-03-01-retail-build');
  assert.equal(v.verdict, 'unsure');
});
