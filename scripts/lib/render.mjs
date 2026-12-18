// Render index.md, archive-index.md and history.html. Spec §6.3 and §7.
import { B64_LINE, INDEX_MAX_SETS } from './constants.mjs';

const AREAS_COMMENT = '<!-- edit this section by hand; the script keeps it -->';
const SCRIPT = '~/.claude/skills/docs-cleanup/scripts/docs-cleanup.mjs';

export function areasBlockOf(indexText) {
  const lines = (indexText ?? '').replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => /^## Areas\b/.test(l));
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return rest.slice(0, end < 0 ? undefined : end).filter((l) => l.trim() !== AREAS_COMMENT).join('\n').trim();
}

const setLine = (e) => `- ${e.id} · ${e.title} · ${e.result ?? ''}${e.replacedBy ? ` · replaced by ${e.replacedBy}` : ''}`;

export function renderIndex({ project, areasBlock, inProgress, entries, coverage }) {
  const sorted = [...entries].filter((e) => e.id).sort((a, b) => b.id.localeCompare(a.id));
  const latest = sorted.slice(0, INDEX_MAX_SETS);
  const older = sorted.slice(INDEX_MAX_SETS);
  const index = [
    `# Project wiki: ${project}`,
    'Lookup: search docs/wiki/log/ for the term or its area. Each line is a full answer.',
    "More: read the set's entry (## <id>) in log/YYYY-MM.md. Exact change: git show <commit>.",
    `Originals: packed, not searchable. List: docs-cleanup restore --list. Restore: docs-cleanup restore --set <id> (script: ${SCRIPT})`,
    `Covers ${coverage.count} task sets, ${coverage.first ?? '-'} to ${coverage.last ?? '-'}. Last run: ${coverage.lastRun}.${older.length ? ' Older sets: archive-index.md' : ''}`,
    '',
    '## Areas (search these names)',
    AREAS_COMMENT,
    ...(areasBlock ? [areasBlock] : []),
    '',
    '## In progress (not compacted)',
    ...(inProgress.length ? inProgress.map((p) => `- ${p.id} · ${p.files.join(', ')}`) : ['- none']),
    '',
    `## Task sets (latest ${INDEX_MAX_SETS})`,
    ...(latest.length ? latest.map(setLine) : ['- none yet']),
    '',
  ].join('\n');
  const archive = [
    `# Older task sets: ${project}`,
    `These sets are older than the latest ${INDEX_MAX_SETS} in index.md. The lookup rules in index.md apply.`,
    '',
    ...older.map(setLine),
    '',
  ].join('\n');
  return { index, archive };
}

export function encodeObject(obj) {
  const b64 = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
  const out = [];
  for (let i = 0; i < b64.length; i += B64_LINE) out.push(b64.slice(i, i + B64_LINE));
  return out;
}

export const decodeBlock = (chunks) => JSON.parse(Buffer.from(chunks.join(''), 'base64').toString('utf8'));

export function readHistoryBlocks(html) {
  const s = html.indexOf('/*DATA-START*/');
  const e = html.indexOf('/*DATA-END*/');
  if (s < 0 || e < 0) return [];
  const blocks = [];
  let cur = null;
  for (const raw of html.slice(s, e).replace(/\r\n/g, '\n').split('\n')) {
    const l = raw.trim();
    if (l === '[') cur = [];
    else if (l === '],' && cur) { blocks.push(cur); cur = null; }
    else if (cur && /^"[A-Za-z0-9+/=]*",$/.test(l)) cur.push(l.slice(1, -2));
  }
  return blocks;
}

const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderHistory(template, { project, blocks }) {
  const data = blocks.map((chunks) => ['[', ...chunks.map((c) => `"${c}",`), '],'].join('\n')).join('\n');
  return template
    .replace(/\{\{PROJECT\}\}/g, escHtml(project))
    .replace(/\/\*DATA-START\*\/[\s\S]*?\/\*DATA-END\*\//, `/*DATA-START*/\n${data}${data ? '\n' : ''}/*DATA-END*/`);
}
