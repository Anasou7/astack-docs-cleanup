// Test-only helpers: build throwaway git repos with fixed commit dates.
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

export function tmpDir(prefix = 'dc fixture ä-') {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function gitIn(cwd, args, env = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

export function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

export function commitAll(root, date, message) {
  gitIn(root, ['add', '-A']);
  const d = `${date}T12:00:00Z`;
  gitIn(root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '-q', '--allow-empty', '-m', message], { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d });
}

// commits: [{date:'YYYY-MM-DD', message, files:{path: content}}]
// uncommitted / untracked / files: written after the commits, not committed.
// mtimes: {path: ISO date} applied last.
export function makeRepo({ git = true, commits = [], uncommitted = {}, untracked = {}, files = {}, branch, mtimes = {} } = {}) {
  const root = tmpDir();
  if (git) {
    gitIn(root, ['init', '-q', '-b', 'main']);
    gitIn(root, ['config', 'core.autocrlf', 'false']);
  }
  for (const c of commits) {
    writeFiles(root, c.files ?? {});
    if (git) commitAll(root, c.date, c.message);
  }
  if (git && branch) gitIn(root, ['checkout', '-q', '-b', branch]);
  writeFiles(root, uncommitted);
  writeFiles(root, untracked);
  writeFiles(root, files);
  for (const [rel, iso] of Object.entries(mtimes)) {
    const t = new Date(iso);
    utimesSync(path.join(root, ...rel.split('/')), t, t);
  }
  return root;
}
