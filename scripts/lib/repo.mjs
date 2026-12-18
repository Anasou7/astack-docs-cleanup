// Git and file-system helpers. Git calls never throw; callers check `ok`.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WALK_SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'vendor', '.venv']);

// Resolve git once from PATH, as an absolute path, skipping relative entries and the current
// folder. On Windows a bare 'git' would first be looked up in cwd, so a git.exe planted in a
// cloned repo could run.
let GIT = null;
export function gitBinary() {
  if (GIT) return GIT;
  const names = process.platform === 'win32' ? ['git.exe'] : ['git'];
  const cwd = path.resolve(process.cwd()).toLowerCase();
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir) || path.resolve(dir).toLowerCase() === cwd) continue;
    for (const n of names) { const p = path.join(dir, n); if (existsSync(p)) return (GIT = p); }
  }
  return (GIT = 'git-not-found');
}

export function git(root, args) {
  const r = spawnSync(gitBinary(), ['-c', 'core.quotePath=false', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true,
  });
  return { ok: r.status === 0, out: r.stdout ?? '', err: r.stderr ?? (r.error ? String(r.error) : '') };
}

export function isGitRepo(root) {
  const r = git(root, ['rev-parse', '--is-inside-work-tree']);
  return r.ok && r.out.trim() === 'true';
}

export function repoRoot(cwd) {
  const r = git(cwd, ['rev-parse', '--show-toplevel']);
  return r.ok && r.out.trim() ? path.resolve(r.out.trim()) : path.resolve(cwd);
}

export function sha1(text) {
  return createHash('sha1').update(text).digest('hex');
}

export function stateDir(root) {
  let dir;
  if (isGitRepo(root)) {
    const r = git(root, ['rev-parse', '--git-path', 'docs-cleanup']);
    dir = path.resolve(root, r.out.trim());
  } else {
    const home = process.env.DOCS_CLEANUP_HOME ?? path.join(os.homedir(), '.docs-cleanup');
    let key = path.resolve(root);
    if (process.platform === 'win32') key = key.toLowerCase();
    dir = path.join(home, sha1(key));
  }
  mkdirSync(dir, { recursive: true });
  return dir;
}

export const toPosix = (p) => p.split(path.sep).join('/');
export const toAbs = (root, rel) => path.join(root, ...rel.split('/'));

function walk(root, filter) {
  const out = [];
  const visit = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!WALK_SKIP.has(e.name)) visit(path.join(dir, e.name));
      } else if (e.isFile() && filter(e.name)) {
        out.push(toPosix(path.relative(root, path.join(dir, e.name))));
      }
    }
  };
  visit(root);
  return out;
}

function gitFiles(root, pathspec) {
  const r = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...pathspec]);
  if (!r.ok) return [];
  const seen = new Set(r.out.split('\0').filter(Boolean));
  return [...seen].filter((rel) => existsSync(toAbs(root, rel)));
}

export function listMarkdown(root) {
  if (isGitRepo(root)) return gitFiles(root, ['*.md']);
  return walk(root, (n) => n.toLowerCase().endsWith('.md'));
}

export function listTextFiles(root) {
  if (isGitRepo(root)) return gitFiles(root, []);
  return walk(root, () => true);
}

export function trackedFiles(root) {
  if (!isGitRepo(root)) return new Set();
  const r = git(root, ['ls-files', '-z', '--cached']);
  return new Set(r.ok ? r.out.split('\0').filter(Boolean) : []);
}

export function allCommits(root) {
  if (!isGitRepo(root)) return [];
  const r = git(root, ['log', '--date=short', '--name-only', '--format=%x1e%H%x09%h%x09%ad%x09%P%x09%s']);
  if (!r.ok) return [];
  const commits = [];
  for (const rec of r.out.split('\x1e').slice(1)) {
    const lines = rec.split('\n');
    const [hash, short, date, parents, ...subjectParts] = lines[0].split('\t');
    commits.push({
      hash, short, date,
      subject: subjectParts.join('\t'),
      merge: parents.trim().split(/\s+/).filter(Boolean).length >= 2,
      files: lines.slice(1).map((l) => l.trimEnd()).filter(Boolean),
    });
  }
  return commits;
}

export function status(root) {
  const modified = new Set();
  const untracked = new Set();
  if (!isGitRepo(root)) return { modified, untracked };
  const r = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (!r.ok) return { modified, untracked };
  const parts = r.out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const p = entry.slice(3);
    if (xy === '??') untracked.add(p);
    else if (xy !== '!!') modified.add(p);
    if (xy[0] === 'R' || xy[0] === 'C') i++; // skip the original path of a rename or copy
  }
  return { modified, untracked };
}

export function currentBranch(root) {
  if (!isGitRepo(root)) return '';
  const r = git(root, ['branch', '--show-current']);
  return r.ok ? r.out.trim() : '';
}

export function sha256File(abs) {
  return createHash('sha256').update(readFileSync(abs)).digest('hex');
}

export function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function fileInfo(abs) {
  const st = statSync(abs);
  return { bytes: st.size, mtime: st.mtime.toISOString() };
}
