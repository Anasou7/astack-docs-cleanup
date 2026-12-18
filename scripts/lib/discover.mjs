// Which .md files are work records (candidates), protected, excluded or reference.
// Rules: spec §8 with amendments A1–A4.
import { readFileSync } from 'node:fs';
import { listMarkdown, toAbs, sha256Buf, fileInfo, trackedFiles } from './repo.mjs';

const EXCLUDED_SEGMENTS = new Set(['.git', '.claude', '.github', '.gitlab', '.agents', '.codex', '.cursor', 'node_modules']);
const PROTECTED_PREFIX = /^(readme|changelog|license|licence|contributing|code_of_conduct|security)/i;
const PROTECTED_EXACT = new Set(['claude.md', 'claude.local.md', 'agents.md', 'gemini.md', 'mistakes.md', 'skill.md', 'design.md', 'architecture.md']);
const CANDIDATE_FOLDERS = new Set(['progress', 'plan', 'plans', 'handoff', 'handoffs', 'review', 'reviews', 'task', 'tasks', 'audit', 'audits', 'audit-reports']);
const CANDIDATE_NAME_TOKENS = new Set(['plan', 'plans', 'todo', 'tasks', 'handoff', 'progress', 'checklist']);
const SUPERPOWERS_KIND = { specs: 'spec', plans: 'plan', handoffs: 'handoff', reviews: 'review' };
const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;
const CHECKBOX = /^\s*[-*] \[[ xX]\]/;

export const tokensOf = (name) => name.toLowerCase().replace(/\.md$/i, '').split(/[-_. ]+/).filter(Boolean);

function kindFromTokens(tokens) {
  const has = (...t) => t.some((x) => tokens.includes(x));
  if (has('spec', 'design')) return 'spec';
  if (has('plan', 'plans')) return 'plan';
  if (has('handoff', 'handoffs')) return 'handoff';
  if (has('review', 'reviews', 'audit', 'audits', 'findings')) return 'review';
  if (has('validation', 'smoke')) return 'validation';
  if (has('progress', 'task', 'tasks')) return 'progress';
  return null;
}

export function classify(relPath, text = '') {
  const parts = relPath.split('/');
  const base = parts[parts.length - 1];
  const folders = parts.slice(0, -1);
  if (parts.some((p) => EXCLUDED_SEGMENTS.has(p)) || relPath.startsWith('docs/wiki/')) {
    return { status: 'excluded', kind: 'record', reason: 'excluded folder' };
  }
  if (relPath.startsWith('docs/superpowers/')) {
    return { status: 'candidate', kind: SUPERPOWERS_KIND[parts[2]] ?? 'record', reason: 'under docs/superpowers/' };
  }
  if (PROTECTED_PREFIX.test(base) || PROTECTED_EXACT.has(base.toLowerCase())) {
    return { status: 'protected', kind: 'record', reason: 'never-touch name' };
  }
  const nameTokens = tokensOf(base);
  const folderTokens = folders.flatMap((f) => [f.toLowerCase(), ...tokensOf(f)]);
  const kind = kindFromTokens(nameTokens) ?? kindFromTokens(folderTokens) ?? 'record';
  const cand = (reason) => ({ status: 'candidate', kind, reason });
  if (DATE_PREFIX.test(base)) return cand('dated name');
  if (folders.some((f) => DATE_PREFIX.test(f))) return cand('dated folder');
  const folder = folders.find((f) => CANDIDATE_FOLDERS.has(f.toLowerCase()));
  if (folder) return cand(`folder ${folder}/`);
  if (nameTokens.some((t) => CANDIDATE_NAME_TOKENS.has(t))) return cand('work-record name');
  if (text.includes('For agentic workers')) return cand('superpowers plan header');
  const boxes = text.split(/\r?\n/).filter((l) => CHECKBOX.test(l)).length;
  if (boxes >= 10) return cand(`${boxes} checkboxes`);
  return { status: 'reference', kind: 'record', reason: 'reference doc' };
}

export function discoverAll(root) {
  const tracked = trackedFiles(root);
  const candidates = [];
  const kept = [];
  for (const rel of listMarkdown(root).sort()) {
    const abs = toAbs(root, rel);
    const buf = readFileSync(abs);
    const c = classify(rel, buf.toString('utf8'));
    if (c.status === 'candidate') {
      candidates.push({
        path: rel, kind: c.kind, reason: c.reason,
        outsideDocs: !rel.startsWith('docs/'),
        sha256: sha256Buf(buf), ...fileInfo(abs),
        tracked: tracked.has(rel),
      });
    } else if (c.status !== 'excluded') {
      kept.push({ path: rel, status: c.status });
    }
  }
  return { candidates, kept };
}

export function discover(root) {
  return discoverAll(root).candidates;
}
