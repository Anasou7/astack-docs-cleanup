import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, readdirSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo, writeFiles, commitAll } from './helpers/fixture.mjs';
import { stateDir, toAbs } from '../scripts/lib/repo.mjs';
import { emptyState, loadState, saveState, runScan, makeBatch, approveBatch } from '../scripts/lib/state.mjs';
import { stage, seal } from '../scripts/lib/seal.mjs';
import { readHistoryBlocks, decodeBlock } from '../scripts/lib/render.mjs';
import { parseLog } from '../scripts/lib/wikifmt.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'docs-cleanup.mjs');
const NOW = new Date('2026-06-01T12:00:00Z');
const CART = 'docs/superpowers/plans/2026-03-01-shopping-cart.md';
const LAND = 'docs/superpowers/plans/2026-03-05-landing-refresh.md';
const REVIEW = 'docs/superpowers/handoffs/2026-03-05-landing-refresh-review.md';
const OLD = '2026-03-08T12:00:00Z';

function fixture() {
  const root = makeRepo({
    commits: [
      { date: '2026-03-01', message: 'chore: start', files: { 'src/cart.js': '1', 'src/landing.js': '1' } },
      { date: '2026-03-03', message: 'feat: shopping cart totals', files: { 'src/cart.js': '2' } },
      { date: '2026-03-06', message: 'feat: landing refresh picture', files: { 'src/landing.js': '2' } },
    ],
    untracked: {
      [CART]: '# Shopping cart\nModify: `src/cart.js`\n',
      [LAND]: '# Landing refresh\nModify: `src/landing.js`\n',
      [REVIEW]: '# Review\nVerdict: PASS\n',
      'docs/wiki/index.md': '# Project wiki\n\n## Areas (search these names)\ncheckout: cart, basket\nlanding page: front page, homepage\n',
    },
    mtimes: { [CART]: OLD, [LAND]: OLD, [REVIEW]: OLD },
  });
  return root;
}

const cartMd = `## 2026-03-01-shopping-cart · done · Shopping cart
Source: plan
Result: the cart shows totals.
- 2026-03-01-shopping-cart · checkout · cart totals added (sum, total price) · commit ?
- 2026-03-01-shopping-cart · open#1 · checkout · tax is not shown yet
- 2026-03-01-shopping-cart · files · src/cart.js
`;
const landMd = `## 2026-03-05-landing-refresh · done · Landing refresh
Source: plan, 1 review
Result: new hero picture.
- 2026-03-05-landing-refresh · landing page · hero picture (image, photo) changed · commit ?
`;
const human = (id, date, title, extra = {}) => ({ id, date, title, status: 'done', did: ['The agent changed the page.'], why: ['The owner asked for it.'], result: ['The page shows the change.'], decisions: [], replaces: [], ...extra });

function writeStaging(root, id, md, h) {
  const dir = path.join(stateDir(root), 'staging');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${id}.md`), md);
  writeFileSync(path.join(dir, `${id}.human.json`), JSON.stringify(h));
}

function prepare(root, { approve = true } = {}) {
  const dir = stateDir(root);
  const st = loadState(dir).scan ? loadState(dir) : emptyState(root);
  st.root = root;
  runScan(root, st, NOW);
  const batch = makeBatch(st);
  if (approve) approveBatch(st, batch.id, root);
  saveState(dir, st);
  return batch;
}

function stageBoth(root) {
  writeStaging(root, '2026-03-01-shopping-cart', cartMd, human('2026-03-01-shopping-cart', '2026-03-01', 'Shopping cart totals'));
  writeStaging(root, '2026-03-05-landing-refresh', landMd, human('2026-03-05-landing-refresh', '2026-03-05', 'New landing page picture'));
  for (const id of ['2026-03-01-shopping-cart', '2026-03-05-landing-refresh']) assert.deepEqual(stage(root, id).errors, []);
}

test('seal refuses an unapproved batch', () => {
  const root = fixture();
  const b = prepare(root, { approve: false });
  stageBoth(root);
  assert.throws(() => seal(root, b.id), /not approved/);
});

test('seal refuses when a set is not staged', () => {
  const root = fixture();
  const b = prepare(root);
  writeStaging(root, '2026-03-01-shopping-cart', cartMd, human('2026-03-01-shopping-cart', '2026-03-01', 'Cart'));
  stage(root, '2026-03-01-shopping-cart');
  assert.throws(() => seal(root, b.id), /2026-03-05-landing-refresh is not staged/);
});

test('stage reports STE and lint errors and does not mark staged', () => {
  const root = fixture();
  prepare(root);
  writeStaging(root, '2026-03-01-shopping-cart', cartMd.replace('· checkout · cart totals', '· billing · cart totals'),
    human('2026-03-01-shopping-cart', '2026-03-01', 'Cart', { did: ['The agent will utilize src/cart.js.'] }));
  const r = stage(root, '2026-03-01-shopping-cart');
  assert.ok(r.errors.some((e) => /area "billing"/.test(e)), r.errors.join('\n'));
  assert.ok(r.errors.some((e) => /utilize/.test(e)), r.errors.join('\n'));
  assert.ok(r.errors.some((e) => /code/.test(e)), r.errors.join('\n'));
  assert.equal(loadState(stateDir(root)).setStatus['2026-03-01-shopping-cart'], undefined);
});

test('stage rejects a human object whose id or date differs from the set', () => {
  const root = fixture();
  prepare(root);
  writeStaging(root, '2026-03-01-shopping-cart', cartMd, human('2026-03-01-other', '2026-03-02', 'Cart'));
  const r = stage(root, '2026-03-01-shopping-cart');
  assert.ok(r.errors.some((e) => /human\.json: id/.test(e)), r.errors.join('\n'));
  assert.ok(r.errors.some((e) => /human\.json: date/.test(e)), r.errors.join('\n'));
});

test('seal packs, writes the log and page, deletes the originals, removes the emptied folders', () => {
  const root = fixture();
  const b = prepare(root);
  stageBoth(root);
  const rep = seal(root, b.id);
  assert.match(rep.pack, /^docs\/wiki\/originals\/\d{4}-\d{2}-\d{2}-b1\.json\.gz$/);
  assert.ok(existsSync(toAbs(root, rep.pack)));
  assert.deepEqual(rep.deleted.sort(), [REVIEW, CART, LAND].sort());
  assert.deepEqual(rep.kept, []);
  for (const f of [CART, LAND, REVIEW]) assert.equal(existsSync(toAbs(root, f)), false, f);
  assert.equal(existsSync(toAbs(root, 'docs/superpowers')), false);
  assert.equal(readFileSync(toAbs(root, 'src/cart.js'), 'utf8'), '2');
  const log = readFileSync(toAbs(root, 'docs/wiki/log/2026-03.md'), 'utf8');
  assert.deepEqual(parseLog(log).map((e) => e.id), ['2026-03-01-shopping-cart', '2026-03-05-landing-refresh']);
  assert.match(log, /^Source: plan \(packed in originals\/\d{4}-\d{2}-\d{2}-b1\.json\.gz\)$/m);
  const objs = readHistoryBlocks(readFileSync(toAbs(root, 'docs/wiki/history.html'), 'utf8')).map(decodeBlock);
  assert.deepEqual(objs.filter((o) => !o.meta).map((o) => o.id), ['2026-03-01-shopping-cart', '2026-03-05-landing-refresh']);
  const index = readFileSync(toAbs(root, 'docs/wiki/index.md'), 'utf8');
  assert.match(index, /^- 2026-03-05-landing-refresh · Landing refresh · new hero picture\.$/m);
  assert.match(index, /^checkout: cart, basket$/m);
  const st = loadState(stateDir(root));
  assert.equal(st.setStatus['2026-03-01-shopping-cart'], 'sealed');
  assert.ok(st.batches[0].sealedAt);
  const lint = spawnSync(process.execPath, [CLI, 'lint', '--root', root], { encoding: 'utf8' });
  assert.equal(lint.status, 0, lint.stdout);
});

test('seal keeps a file changed after approval and reports it', () => {
  const root = fixture();
  const b = prepare(root);
  stageBoth(root);
  writeFileSync(toAbs(root, REVIEW), '# Review\nVerdict: PASS\nOne more note.\n');
  const rep = seal(root, b.id);
  assert.deepEqual(rep.kept, [{ path: REVIEW, why: 'changed after approval' }]);
  assert.equal(existsSync(toAbs(root, REVIEW)), true);
  assert.equal(existsSync(toAbs(root, CART)), false);
});

test('seal keeps a file deleted before seal and reports missing', () => {
  const root = fixture();
  const b = prepare(root);
  stageBoth(root);
  unlinkSync(toAbs(root, REVIEW));
  const rep = seal(root, b.id);
  assert.deepEqual(rep.kept, [{ path: REVIEW, why: 'missing' }]);
});

test('seal run twice adds no duplicate heading or page block', () => {
  const root = fixture();
  const b = prepare(root);
  stageBoth(root);
  seal(root, b.id);
  const logBefore = readFileSync(toAbs(root, 'docs/wiki/log/2026-03.md'), 'utf8');
  assert.throws(() => seal(root, b.id), /already sealed/);
  // Simulate a crash after the deletes and before the state was marked sealed.
  const dir = stateDir(root);
  const st = loadState(dir);
  st.batches[0].sealedAt = null;
  for (const id of st.batches[0].sets) st.setStatus[id] = 'staged';
  saveState(dir, st);
  const rep = seal(root, b.id);
  assert.equal(readFileSync(toAbs(root, 'docs/wiki/log/2026-03.md'), 'utf8'), logBefore);
  const objs = readHistoryBlocks(readFileSync(toAbs(root, 'docs/wiki/history.html'), 'utf8')).map(decodeBlock).filter((o) => !o.meta);
  assert.equal(objs.length, 2);
  assert.deepEqual(rep.deleted, []);
});

test('second batch: Replaces back-patches batch 1, history.html diff only adds lines', () => {
  const root = fixture();
  const b1 = prepare(root);
  stageBoth(root);
  seal(root, b1.id);
  commitAll(root, '2026-03-09', 'wiki after batch 1');
  const SPRING = 'docs/superpowers/plans/2026-04-01-landing-spring.md';
  writeFiles(root, { [SPRING]: '# Landing spring\nModify: `src/landing.js`\n', 'src/landing.js': '3' });
  commitAll(root, '2026-04-02', 'feat: landing spring picture');
  utimesSync(toAbs(root, SPRING), new Date('2026-04-01T12:00:00Z'), new Date('2026-04-01T12:00:00Z'));
  const b2 = prepare(root);
  assert.equal(b2.id, 'b2');
  assert.deepEqual(b2.sets, ['2026-04-01-landing-spring']);
  writeStaging(root, '2026-04-01-landing-spring', `## 2026-04-01-landing-spring · done · Landing spring
Source: plan
Result: spring hero picture.
- 2026-04-01-landing-spring · landing page · hero picture (image) changed to spring · commit ?
Replaces: 2026-03-05-landing-refresh
Resolves: 2026-03-01-shopping-cart#1
`, human('2026-04-01-landing-spring', '2026-04-01', 'Spring picture', { replaces: ['2026-03-05-landing-refresh'] }));
  assert.deepEqual(stage(root, '2026-04-01-landing-spring').errors, []);
  seal(root, b2.id);
  const march = readFileSync(toAbs(root, 'docs/wiki/log/2026-03.md'), 'utf8');
  assert.match(march, /^## 2026-03-05-landing-refresh · done · Landing refresh · replaced by 2026-04-01-landing-spring$/m);
  assert.match(march, /^- 2026-03-01-shopping-cart · open#1 · resolved 2026-04-01 by 2026-04-01-landing-spring · checkout · tax is not shown yet$/m);
  const index = readFileSync(toAbs(root, 'docs/wiki/index.md'), 'utf8');
  assert.match(index, /^- 2026-03-05-landing-refresh · Landing refresh · new hero picture\. · replaced by 2026-04-01-landing-spring$/m);
  const ns = spawnSync('git', ['diff', '--numstat', '--', 'docs/wiki/history.html'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  const [added, deleted] = ns.split('\t');
  assert.ok(Number(added) > 0, ns);
  assert.equal(deleted, '0', ns);
  assert.ok(readdirSync(toAbs(root, 'docs/wiki/originals')).length === 2);
});

test('cli flow: next, approve, stage, seal', () => {
  const root = fixture();
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a, '--root', root], { encoding: 'utf8' });
  const n = run('next');
  assert.equal(n.status, 0, n.stderr);
  assert.match(n.stdout, /This batch: 2026-03-01-shopping-cart, 2026-03-05-landing-refresh/);
  assert.match(n.stdout, /approve --batch b1/);
  assert.equal(run('seal', '--batch', 'b1').status, 1);
  assert.equal(run('approve', '--batch', 'b1').status, 0);
  writeStaging(root, '2026-03-01-shopping-cart', cartMd, human('2026-03-01-shopping-cart', '2026-03-01', 'Shopping cart totals'));
  writeStaging(root, '2026-03-05-landing-refresh', landMd, human('2026-03-05-landing-refresh', '2026-03-05', 'New picture', { did: ['The agent will utilize a new picture.'] }));
  assert.equal(run('stage', '2026-03-01-shopping-cart').status, 0);
  const bad = run('stage', '2026-03-05-landing-refresh');
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /utilize → use/);
  writeStaging(root, '2026-03-05-landing-refresh', landMd, human('2026-03-05-landing-refresh', '2026-03-05', 'New picture'));
  assert.equal(run('stage', '2026-03-05-landing-refresh').status, 0);
  const s = run('seal', '--batch', 'b1');
  assert.equal(s.status, 0, s.stderr);
  assert.match(s.stdout, /Deleted 3 file\(s\)/);
  assert.match(s.stdout, /restore --set <id>/);
  assert.match(s.stdout, /Nothing was committed\./);
  assert.equal(run('rebuild').status, 0);
});
