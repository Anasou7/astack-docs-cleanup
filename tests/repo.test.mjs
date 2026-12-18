import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo, gitIn, tmpDir } from './helpers/fixture.mjs';
import { stateDir, listMarkdown, allCommits, currentBranch, status, isGitRepo } from '../scripts/lib/repo.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'docs-cleanup.mjs');

test('stateDir in a normal repo ends with .git/docs-cleanup', () => {
  const root = makeRepo({ commits: [{ date: '2026-01-01', message: 'init', files: { 'a.txt': 'a' } }] });
  assert.ok(stateDir(root).endsWith(path.join('.git', 'docs-cleanup')), stateDir(root));
});

test('stateDir in a worktree points inside .git/worktrees/<name>/docs-cleanup', () => {
  const root = makeRepo({ commits: [{ date: '2026-01-01', message: 'init', files: { 'a.txt': 'a' } }] });
  const wt = path.join(tmpDir(), 'wt one');
  gitIn(root, ['worktree', 'add', '-q', '-b', 'wt-one', wt]);
  const dir = stateDir(wt).replace(/\\/g, '/');
  assert.match(dir, /\.git\/worktrees\/wt[^/]*\/docs-cleanup$/);
});

test('stateDir without git is DOCS_CLEANUP_HOME/<40-hex>', () => {
  const home = tmpDir('dc home-');
  process.env.DOCS_CLEANUP_HOME = home;
  try {
    const root = makeRepo({ git: false, files: { 'a.md': '# a' } });
    assert.equal(isGitRepo(root), false);
    const first = stateDir(root);
    assert.equal(path.dirname(first), home);
    assert.match(path.basename(first), /^[0-9a-f]{40}$/);
    assert.equal(stateDir(root), first);
  } finally {
    delete process.env.DOCS_CLEANUP_HOME;
  }
});

test('listMarkdown returns tracked and untracked .md, skips ignored', () => {
  const root = makeRepo({
    commits: [{ date: '2026-01-01', message: 'init', files: { '.gitignore': 'ignored/\n', 'docs/tracked.md': 't' } }],
    untracked: { 'docs/a b/ü.md': 'u', 'ignored/x.md': 'i', 'notes.txt': 'n' },
  });
  assert.deepEqual(listMarkdown(root).sort(), ['docs/a b/ü.md', 'docs/tracked.md']);
});

test('allCommits on a repo with no commits returns []', () => {
  const root = makeRepo({ files: { 'a.md': 'x' } });
  assert.deepEqual(allCommits(root), []);
});

test('allCommits parses dates, subjects and files', () => {
  const root = makeRepo({ commits: [
    { date: '2026-01-02', message: 'feat: first thing', files: { 'src/a.js': '1' } },
    { date: '2026-02-03', message: 'fix(x): second\tthing', files: { 'src/b c.js': '2', 'src/a.js': '3' } },
  ] });
  const c = allCommits(root);
  assert.equal(c.length, 2);
  assert.equal(c[0].date, '2026-02-03');
  assert.equal(c[0].subject, 'fix(x): second\tthing');
  assert.deepEqual(c[0].files.sort(), ['src/a.js', 'src/b c.js']);
  assert.equal(c[1].date, '2026-01-02');
  assert.equal(c[1].subject, 'feat: first thing');
  assert.equal(c[1].short.length >= 7, true);
  assert.equal(c[1].merge, false);
});

test('currentBranch is empty on detached HEAD', () => {
  const root = makeRepo({ commits: [{ date: '2026-01-01', message: 'init', files: { 'a.txt': 'a' } }] });
  assert.equal(currentBranch(root), 'main');
  gitIn(root, ['checkout', '-q', '--detach']);
  assert.equal(currentBranch(root), '');
});

test('status separates modified and untracked', () => {
  const root = makeRepo({
    commits: [{ date: '2026-01-01', message: 'init', files: { 'src/a.js': '1' } }],
    uncommitted: { 'src/a.js': '2' },
    untracked: { 'src/new file.js': 'n' },
  });
  const s = status(root);
  assert.deepEqual([...s.modified], ['src/a.js']);
  assert.deepEqual([...s.untracked], ['src/new file.js']);
});

test('cli --help lists every command', () => {
  const r = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  for (const cmd of ['scan', 'set-verdict', 'next', 'approve', 'show', 'stage', 'seal', 'rebuild', 'lint', 'ste-check', 'restore', 'status']) {
    assert.match(r.stdout, new RegExp(`\\b${cmd}\\b`), cmd);
  }
});

test('a git.exe planted in the repo folder is never run', async () => {
  const { gitBinary } = await import('../scripts/lib/repo.mjs');
  const root = makeRepo({ commits: [{ date: '2026-01-01', message: 'init', files: { 'a.txt': 'a' } }], untracked: { 'git.exe': 'not a program', 'git': 'not a program' } });
  assert.ok(path.isAbsolute(gitBinary()), gitBinary());
  assert.ok(!path.resolve(gitBinary()).toLowerCase().startsWith(path.resolve(root).toLowerCase()));
  assert.equal(isGitRepo(root), true);
  assert.equal(currentBranch(root), 'main');
});
