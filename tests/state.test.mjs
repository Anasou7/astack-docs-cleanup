import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync, utimesSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo, writeFiles } from './helpers/fixture.mjs';
import { makeBatch, approveBatch, withLock, loadState, saveState, emptyState } from '../scripts/lib/state.mjs';
import { stateDir, sha256File, toAbs } from '../scripts/lib/repo.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'docs-cleanup.mjs');
const run = (root, ...args) => spawnSync(process.execPath, [CLI, ...args, '--root', root], { encoding: 'utf8' });

const synth = (n, bytes = () => 100) => {
  const st = emptyState('/x');
  st.scan = { at: 't', sets: Array.from({ length: n }, (_, i) => ({ id: `2026-01-${String(i + 10)}-s${i}`, date: `2026-01-${String(i + 10)}`, bytes: bytes(i), verdict: 'done', files: [], fileMeta: {} })) };
  return st;
};

test('batch stops at 6 sets', () => {
  const st = synth(8);
  const b = makeBatch(st);
  assert.equal(b.sets.length, 6);
  assert.equal(b.id, 'b1');
  assert.deepEqual(b.sets, st.scan.sets.slice(0, 6).map((s) => s.id));
});

test('batch stops at 150 KB but always takes the first set', () => {
  const st = synth(3, (i) => (i === 0 ? 200 * 1024 : 10));
  assert.deepEqual(makeBatch(st).sets, [st.scan.sets[0].id]);
  const st2 = synth(3, () => 70 * 1024);
  assert.equal(makeBatch(st2).sets.length, 2);
});

test('batch skips sealed and non-done sets', () => {
  const st = synth(3);
  st.scan.sets[1].verdict = 'unsure';
  st.setStatus[st.scan.sets[0].id] = 'sealed';
  assert.deepEqual(makeBatch(st).sets, [st.scan.sets[2].id]);
  st.scan.sets[2].verdict = 'active';
  assert.equal(makeBatch(st), null);
});

test('next twice: first batch superseded, approve on it fails', () => {
  const st = synth(2);
  const b1 = makeBatch(st);
  const b2 = makeBatch(st);
  assert.equal(b2.id, 'b2');
  assert.equal(st.batches[0].superseded, true);
  assert.throws(() => approveBatch(st, b1.id, '/x'), /not the latest|superseded/);
});

function cartRepo() {
  const plan = 'docs/superpowers/plans/2026-03-01-shopping-cart.md';
  const root = makeRepo({
    commits: [{ date: '2026-03-01', message: 'chore: start', files: { 'src/cart.js': '1' } }, { date: '2026-03-03', message: 'feat: shopping cart totals', files: { 'src/cart.js': '2' } }],
    untracked: { [plan]: '# Cart\nModify: `src/cart.js`' },
    mtimes: { [plan]: '2026-03-01T12:00:00Z' },
  });
  return { root, plan };
}

test('approve stores hashes of current files', () => {
  const { root, plan } = cartRepo();
  assert.equal(run(root, 'next').status, 0);
  const r = run(root, 'approve', '--batch', 'b1');
  assert.equal(r.status, 0, r.stderr);
  const st = loadState(stateDir(root));
  assert.deepEqual(st.batches[0].approvedHashes, { [plan]: sha256File(toAbs(root, plan)) });
  assert.ok(st.batches[0].approvedAt);
});

test('approve refuses when a file changed after next', () => {
  const { root, plan } = cartRepo();
  run(root, 'next');
  writeFileSync(toAbs(root, plan), '# Cart\nchanged');
  utimesSync(toAbs(root, plan), new Date('2026-03-01T12:00:00Z'), new Date('2026-03-01T12:00:00Z'));
  const r = run(root, 'approve', '--batch', 'b1');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /changed since/);
});

test('set-verdict without --reason exits 2', () => {
  const { root } = cartRepo();
  run(root, 'scan');
  const r = run(root, 'set-verdict', '2026-03-01-shopping-cart', 'unsure');
  assert.equal(r.status, 2);
  assert.equal(run(root, 'set-verdict', '2026-03-01-shopping-cart', 'unsure', '--reason', 'keep it').status, 0);
  assert.equal(loadState(stateDir(root)).overrides['2026-03-01-shopping-cart'].verdict, 'unsure');
});

test('scan keeps overrides and sealed status', () => {
  const { root } = cartRepo();
  run(root, 'scan');
  const dir = stateDir(root);
  const st = loadState(dir);
  st.overrides['2026-03-01-shopping-cart'] = { verdict: 'unsure', reason: 'keep' };
  st.setStatus['2026-01-01-old'] = 'sealed';
  saveState(dir, st);
  const r = run(root, 'scan');
  assert.equal(r.status, 0, r.stderr);
  const after = loadState(dir);
  assert.equal(after.overrides['2026-03-01-shopping-cart'].reason, 'keep');
  assert.equal(after.setStatus['2026-01-01-old'], 'sealed');
  assert.equal(after.scan.sets[0].verdict, 'unsure');
  assert.match(r.stdout, /UNSURE/);
});

test('new file with the slug of a sealed set gets updates: <old id>', () => {
  const { root } = cartRepo();
  run(root, 'scan');
  const dir = stateDir(root);
  const st = loadState(dir);
  st.setStatus['2026-03-01-shopping-cart'] = 'sealed';
  st.sealedSets = { '2026-03-01-shopping-cart': { slug: 'shopping-cart', date: '2026-03-01', title: 'Cart' } };
  saveState(dir, st);
  writeFiles(root, { 'docs/superpowers/handoffs/2026-03-01-shopping-cart-review.md': '# Late review\nPASS' });
  run(root, 'scan');
  const sets = loadState(dir).scan.sets;
  const late = sets.find((s) => s.files.some((f) => f.includes('shopping-cart-review')));
  assert.equal(late.updates, '2026-03-01-shopping-cart');
  assert.notEqual(late.id, '2026-03-01-shopping-cart');
  assert.match(run(root, 'show', late.id).stdout, /Updates: 2026-03-01-shopping-cart/);
});

test('show prints files, commits and staging paths', () => {
  const { root, plan } = cartRepo();
  run(root, 'scan');
  const out = run(root, 'show', '2026-03-01-shopping-cart').stdout;
  assert.match(out, new RegExp(plan.replace(/[.]/g, '\\.')));
  assert.match(out, /feat: shopping cart totals/);
  assert.match(out, /staging[\\/]2026-03-01-shopping-cart\.md/);
  assert.match(out, /staging[\\/]2026-03-01-shopping-cart\.human\.json/);
});

test('status reports counts and the open batch', () => {
  const { root } = cartRepo();
  assert.match(run(root, 'status').stdout, /No scan yet/);
  run(root, 'next');
  const out = run(root, 'status').stdout;
  assert.match(out, /done: 1/);
  assert.match(out, /Open batch: b1 \(1 sets, not approved\)/);
});

test('lock: second withLock while held throws; stale lock is taken', () => {
  const { root } = cartRepo();
  const dir = stateDir(root);
  withLock(dir, () => {
    assert.throws(() => withLock(dir, () => {}), /locked/);
  });
  assert.equal(existsSync(path.join(dir, 'lock')), false);
  writeFileSync(path.join(dir, 'lock'), 'old');
  const t = new Date(Date.now() - 2 * 3600000);
  utimesSync(path.join(dir, 'lock'), t, t);
  assert.equal(withLock(dir, () => 7), 7);
});

test('show prints task coverage', () => {
  const plan = 'docs/superpowers/plans/2026-03-01-retail-build.md';
  const root = makeRepo({
    commits: [{ date: '2026-02-01', message: 'init', files: { 'a.js': '0' } }, { date: '2026-03-02', message: 'task 1.1: project scaffold and checks', files: { 'a.js': '1' } }],
    untracked: { [plan]: '# Build\n### Task 1.1: Project scaffold and checks\n### Task 1.2: Database and login\n' },
    mtimes: { [plan]: '2026-03-01T12:00:00Z' },
  });
  run(root, 'scan');
  const out = run(root, 'show', '2026-03-01-retail-build').stdout;
  assert.match(out, /Tasks: 1 of 2 have matching commits: 1\.1 [0-9a-f]{7,}; no match: 1\.2/);
});
