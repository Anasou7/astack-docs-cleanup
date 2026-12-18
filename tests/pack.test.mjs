import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, unlinkSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { makeRepo, gitIn, commitAll } from './helpers/fixture.mjs';
import { writePack, readPack, verifyPack, listPacked, restore } from '../scripts/lib/pack.mjs';
import { toAbs, sha256File } from '../scripts/lib/repo.mjs';

const CRLF = 'docs/superpowers/plans/2026-01-02-é plan/Phase one.md';
const BOM = 'docs/progress/task-1.md';

function repo() {
  return makeRepo({ untracked: { [CRLF]: '# Phase one\r\nline two\r\n', [BOM]: '\uFEFF# Task 1\nΕλληνικά\n' } });
}

test('pack round-trip keeps bytes exactly', () => {
  const root = repo();
  const before = { [CRLF]: readFileSync(toAbs(root, CRLF)), [BOM]: readFileSync(toAbs(root, BOM)) };
  const r = writePack(root, 'docs/wiki/originals/2026-12-18-b1.json.gz', [{ path: CRLF, set: 's1', tracked: false }, { path: BOM, set: 's2', tracked: false }], { batch: 'b1' });
  assert.equal(r.count, 2);
  assert.equal(existsSync(toAbs(root, 'docs/wiki/originals/2026-12-18-b1.json.gz.tmp')), false);
  const p = readPack(toAbs(root, r.path));
  assert.equal(p.format, 'docs-cleanup-pack/1');
  assert.equal(p.batch, 'b1');
  for (const f of p.files) assert.ok(Buffer.from(f.content_b64, 'base64').equals(before[f.path]), f.path);
  unlinkSync(toAbs(root, CRLF));
  unlinkSync(toAbs(root, BOM));
  const out = restore(root, { set: 's1' });
  assert.deepEqual(out.written, [CRLF]);
  assert.ok(readFileSync(toAbs(root, CRLF)).equals(before[CRLF]));
});

test('verify reports a changed file', () => {
  const root = repo();
  const r = writePack(root, 'docs/wiki/originals/x.json.gz', [{ path: CRLF, set: 's1', tracked: false }], { batch: 'b1' });
  const good = new Map([[CRLF, sha256File(toAbs(root, CRLF))]]);
  assert.deepEqual(verifyPack(toAbs(root, r.path), good), []);
  const bad = new Map([[CRLF, '0'.repeat(64)], ['missing.md', '1'.repeat(64)]]);
  const errs = verifyPack(toAbs(root, r.path), bad);
  assert.equal(errs.length, 2);
  assert.match(errs.join('\n'), /does not match/);
  assert.match(errs.join('\n'), /missing\.md is not in the pack/);
});

test('restore --set writes back, skips an existing file', () => {
  const root = repo();
  writePack(root, 'docs/wiki/originals/a.json.gz', [{ path: CRLF, set: 's1', tracked: false }, { path: BOM, set: 's1', tracked: false }], { batch: 'b1' });
  unlinkSync(toAbs(root, CRLF));
  writeFileSync(toAbs(root, BOM), 'someone else wrote this');
  const out = restore(root, { set: 's1' });
  assert.deepEqual(out.written, [CRLF]);
  assert.deepEqual(out.skipped, [{ path: BOM, why: 'a file exists there; not overwritten' }]);
  assert.equal(readFileSync(toAbs(root, BOM), 'utf8'), 'someone else wrote this');
});

test('restore picks newest pack and --file restores one file', () => {
  const root = repo();
  writePack(root, 'docs/wiki/originals/2026-01-01-b1.json.gz', [{ path: BOM, set: 's1', tracked: false }], { batch: 'b1' });
  writeFileSync(toAbs(root, BOM), 'newer content');
  writePack(root, 'docs/wiki/originals/2026-01-01-b10.json.gz', [{ path: BOM, set: 's1', tracked: false }], { batch: 'b10' });
  unlinkSync(toAbs(root, BOM));
  assert.equal(listPacked(root)[0].pack, 'docs/wiki/originals/2026-01-01-b10.json.gz');
  assert.deepEqual(restore(root, { file: BOM }).written, [BOM]);
  assert.equal(readFileSync(toAbs(root, BOM), 'utf8'), 'newer content');
});

test('git grep finds no words from packed files', () => {
  const root = makeRepo({ commits: [{ date: '2026-01-01', message: 'init', files: { 'a.txt': 'a' } }], untracked: { 'docs/progress/task-9.md': '# Task 9\nThe zebrafinch picture moved.\n'.repeat(3) } });
  writePack(root, 'docs/wiki/originals/2026-12-18-b1.json.gz', [{ path: 'docs/progress/task-9.md', set: 's', tracked: false }], { batch: 'b1' });
  rmSync(toAbs(root, 'docs/progress'), { recursive: true });
  commitAll(root, '2026-01-02', 'wiki');
  const r = spawnSync('git', ['grep', '-n', 'zebrafinch', '--', 'docs/wiki/originals'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.stdout, '');
  void gitIn;
});

test('cli restore --list, --set and nothing-matched', async () => {
  const path = (await import('node:path')).default;
  const { fileURLToPath } = await import('node:url');
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'docs-cleanup.mjs');
  const root = repo();
  writePack(root, 'docs/wiki/originals/2026-12-18-b1.json.gz', [{ path: BOM, set: 's1', tracked: false }], { batch: 'b1' });
  unlinkSync(toAbs(root, BOM));
  const run = (...a) => spawnSync(process.execPath, [cli, 'restore', ...a, '--root', root], { encoding: 'utf8' });
  const list = run('--list');
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /s1 +docs\/progress\/task-1\.md/);
  const r = run('--set', 's1');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /restored docs\/progress\/task-1\.md/);
  assert.equal(existsSync(toAbs(root, BOM)), true);
  assert.equal(run('--set', 'nope').status, 1);
});

test('restore refuses a packed path that points outside the repo', async () => {
  const { gzipSync } = await import('node:zlib');
  const { mkdirSync } = await import('node:fs');
  const path = (await import('node:path')).default;
  const root = repo();
  const evil = { format: 'docs-cleanup-pack/1', created: new Date().toISOString(), batch: 'b9', files: [
    { path: '../outside-zipslip.md', set: 's', sha256: 'x', bytes: 1, tracked: false, content_b64: Buffer.from('x').toString('base64') },
    { path: 'docs/../../outside-2.md', set: 's', sha256: 'x', bytes: 1, tracked: false, content_b64: Buffer.from('x').toString('base64') },
  ] };
  mkdirSync(toAbs(root, 'docs/wiki/originals'), { recursive: true });
  writeFileSync(toAbs(root, 'docs/wiki/originals/2026-01-01-b9.json.gz'), gzipSync(Buffer.from(JSON.stringify(evil))));
  const r = restore(root, { set: 's' });
  assert.deepEqual(r.written, []);
  assert.deepEqual(r.skipped.map((s) => s.why), ['path is outside the repo; not written', 'path is outside the repo; not written']);
  assert.equal(existsSync(path.join(root, '..', 'outside-zipslip.md')), false);
  assert.equal(existsSync(path.join(root, '..', 'outside-2.md')), false);
});

test('restore refuses .git hooks, non-.md paths, bad hashes and symlinked folders', async () => {
  const { gzipSync } = await import('node:zlib');
  const { mkdirSync, symlinkSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = (await import('node:path')).default;
  const { tmpDir } = await import('./helpers/fixture.mjs');
  const root = repo();
  const outside = tmpDir('dc outside-');
  let linked = false;
  try { symlinkSync(outside, path.join(root, 'docs', 'linked'), 'junction'); linked = true; } catch { /* no symlink support */ }
  const entry = (p, body = '# x', sha) => ({ path: p, set: 's', sha256: sha ?? createHash('sha256').update(body).digest('hex'), bytes: body.length, tracked: false, content_b64: Buffer.from(body).toString('base64') });
  const pack = { format: 'docs-cleanup-pack/1', created: new Date().toISOString(), batch: 'b8', files: [
    entry('.git/hooks/pre-commit.md'), entry('.git/hooks/pre-commit'), entry('docs/run.sh'),
    entry('docs/bad-hash.md', '# real', '0'.repeat(64)), entry('docs/linked/evil.md'), entry('docs/progress/ok.md'),
  ] };
  mkdirSync(toAbs(root, 'docs/wiki/originals'), { recursive: true });
  writeFileSync(toAbs(root, 'docs/wiki/originals/2026-01-01-b8.json.gz'), gzipSync(Buffer.from(JSON.stringify(pack))));
  const r = restore(root, { set: 's' });
  assert.deepEqual(r.written, ['docs/progress/ok.md']);
  assert.equal(existsSync(toAbs(root, '.git/hooks/pre-commit')), false);
  assert.equal(existsSync(toAbs(root, 'docs/run.sh')), false);
  assert.equal(existsSync(toAbs(root, 'docs/bad-hash.md')), false);
  if (linked) assert.equal(existsSync(path.join(outside, 'evil.md')), false);
});

test('restore refuses case and Windows-name tricks, protected files and deep links', async () => {
  const { gzipSync } = await import('node:zlib');
  const { mkdirSync, symlinkSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = (await import('node:path')).default;
  const { tmpDir } = await import('./helpers/fixture.mjs');
  const root = repo();
  const outside = tmpDir('dc outside2-');
  let linked = false;
  try { symlinkSync(outside, path.join(root, 'docs', 'deep'), 'junction'); linked = true; } catch { /* no symlink support */ }
  const e = (p, body = '# x') => ({ path: p, set: 's', sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length, tracked: false, content_b64: Buffer.from(body).toString('base64') });
  const pack = { format: 'docs-cleanup-pack/1', created: new Date().toISOString(), batch: 'b7', files: [
    e('.GIT/hooks/a.md'), e('.git./b.md'), e('docs/c.md:stream.md'), e('docs/./d.md'), e('docs /plan.md'),
    e('README.md'), e('docs/deep/sub/evil.md'), e('docs/progress/task-9.md'),
  ] };
  mkdirSync(toAbs(root, 'docs/wiki/originals'), { recursive: true });
  writeFileSync(toAbs(root, 'docs/wiki/originals/2026-01-01-b7.json.gz'), gzipSync(Buffer.from(JSON.stringify(pack))));
  const r = restore(root, { set: 's' });
  assert.deepEqual(r.written, ['docs/progress/task-9.md']);
  assert.equal(existsSync(toAbs(root, 'README.md')), false);
  if (linked) assert.equal(existsSync(path.join(outside, 'sub')), false);
});
