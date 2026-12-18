// Agent wiki format: parse, lint and back-patch log entries. Spec §6.1–6.3.
import { LINE_MAX, SEP } from './constants.mjs';

export const HEADING = /^## (\d{4}-\d{2}-\d{2}-[a-z0-9-]+) · done · (.+?)(?: · replaced by (\S+))?$/;
const BULLET = /^- (\d{4}-\d{2}-\d{2}-[a-z0-9-]+) · (.+)$/;
const COMMIT = /^([0-9a-f]{7,40}|commit \?)$/;
const RESOLVED = /^resolved (\d{4}-\d{2}-\d{2}) by (\S+)$/;
const OPEN = /^open#(\d+)$/;

export class BackPatchError extends Error {}

const splitLines = (text) => text.replace(/\r\n/g, '\n').split('\n');
const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);

function parseBullet(setId, rest, lineNo, raw) {
  const f = rest.split(SEP);
  const base = { setId, lineNo, raw, area: null, n: null, resolved: null, commit: null };
  if (f[0] === 'decision') return { ...base, kind: 'decision', area: f[1] ?? null, text: f.slice(2).join(SEP) };
  const om = f[0].match(OPEN);
  if (om) {
    const rm = (f[1] ?? '').match(RESOLVED);
    if (rm) return { ...base, kind: 'open', n: Number(om[1]), resolved: { date: rm[1], by: rm[2] }, area: f[2] ?? null, text: f.slice(3).join(SEP) };
    return { ...base, kind: 'open', n: Number(om[1]), area: f[1] ?? null, text: f.slice(2).join(SEP) };
  }
  if (f[0] === 'files' || f[0] === 'keywords') return { ...base, kind: f[0], text: f.slice(1).join(SEP) };
  const last = f[f.length - 1];
  if (f.length >= 3 && COMMIT.test(last)) return { ...base, kind: 'change', area: f[0], commit: last, text: f.slice(1, -1).join(SEP) };
  return { ...base, kind: 'change', area: f[0], text: f.slice(1).join(SEP) };
}

// Returns entries; each keeps the raw lines it was parsed from and any unexpected lines.
export function parseLog(text) {
  const entries = [];
  let cur = null;
  splitLines(text).forEach((raw, i) => {
    const lineNo = i + 1;
    const h = raw.match(HEADING);
    if (raw.startsWith('## ')) {
      cur = h
        ? { id: h[1], title: h[2], replacedBy: h[3] ?? null, source: null, result: null, lines: [], replaces: [], resolves: [], updates: null, headingLine: lineNo, unexpected: [] }
        : { id: null, title: null, replacedBy: null, source: null, result: null, lines: [], replaces: [], resolves: [], updates: null, headingLine: lineNo, unexpected: [{ lineNo, raw, why: 'heading does not match "## <id> · done · <title>"' }] };
      entries.push(cur);
      return;
    }
    if (!cur || !raw.trim()) return;
    const b = raw.match(BULLET);
    if (b) cur.lines.push(parseBullet(b[1], b[2], lineNo, raw));
    else if (raw.startsWith('Source: ')) cur.source = raw.slice(8).trim();
    else if (raw.startsWith('Result: ')) cur.result = raw.slice(8).trim();
    else if (raw.startsWith('Replaces: ')) cur.replaces.push(...list(raw.slice(10)));
    else if (raw.startsWith('Resolves: ')) cur.resolves.push(...list(raw.slice(10)));
    else if (raw.startsWith('Updates: ')) cur.updates = raw.slice(9).trim();
    else cur.unexpected.push({ lineNo, raw, why: 'unexpected line' });
  });
  return entries;
}

export function parseAreas(indexText) {
  const areas = new Map();
  let inside = false;
  for (const raw of splitLines(indexText ?? '')) {
    if (raw.startsWith('## ')) { inside = /^## Areas\b/.test(raw); continue; }
    if (!inside) continue;
    const m = raw.match(/^([^:<#\-][^:]*):\s*(.*)$/);
    if (m) areas.set(m[1].trim(), list(m[2]));
  }
  return areas;
}

export function knownFromLogs(logTexts) {
  const knownIds = new Set();
  const knownOpen = new Set();
  for (const text of logTexts) {
    for (const e of parseLog(text)) {
      if (e.id) knownIds.add(e.id);
      for (const l of e.lines) if (l.kind === 'open') knownOpen.add(`${l.setId}#${l.n}`);
    }
  }
  return { knownIds, knownOpen };
}

export function lintEntry(text, { areas, knownIds, knownOpen }) {
  const errs = [];
  const entries = parseLog(text);
  if (entries.length !== 1) return [`line 1: expected exactly one "## <id> · done · <title>" heading, found ${entries.length}`];
  const e = entries[0];
  for (const u of e.unexpected) errs.push(`line ${u.lineNo}: ${u.why}: ${u.raw.slice(0, 80)}`);
  if (!e.id) return errs;
  const areaNames = new Set([...areas.keys()].map((a) => a.toLowerCase()));
  if (!e.source) errs.push(`line ${e.headingLine}: Source: line is missing`);
  if (!e.result) errs.push(`line ${e.headingLine}: Result: line is missing`);
  if (!e.lines.some((l) => l.kind === 'change')) errs.push(`line ${e.headingLine}: an entry needs at least one change line`);
  const opens = new Set();
  for (const l of e.lines) {
    if (l.setId !== e.id) errs.push(`line ${l.lineNo}: line id ${l.setId} differs from the heading id ${e.id}`);
    if (['change', 'decision', 'open'].includes(l.kind) && !areaNames.has((l.area ?? '').toLowerCase())) {
      errs.push(`line ${l.lineNo}: area "${l.area}" is not in the Areas list of docs/wiki/index.md`);
    }
    if (l.kind === 'change' && !l.commit) errs.push(`line ${l.lineNo}: change line needs a commit hash or "commit ?" as its last field`);
    if ((l.kind === 'change' || l.kind === 'decision') && l.raw.length > LINE_MAX) errs.push(`line ${l.lineNo}: line is ${l.raw.length} characters; the limit is ${LINE_MAX}`);
    if (l.kind === 'open') {
      if (opens.has(l.n)) errs.push(`line ${l.lineNo}: open#${l.n} is used twice`);
      opens.add(l.n);
    }
    if (!l.text.trim()) errs.push(`line ${l.lineNo}: line has no text`);
  }
  for (const id of e.replaces) if (!knownIds.has(id)) errs.push(`line ${e.headingLine}: Replaces: unknown id ${id}`);
  for (const r of e.resolves) if (!knownOpen.has(r)) errs.push(`line ${e.headingLine}: Resolves: unknown open item ${r}`);
  if (e.updates && !knownIds.has(e.updates)) errs.push(`line ${e.headingLine}: Updates: unknown id ${e.updates}`);
  return errs;
}

export function applyBackPatches(logTexts, entries) {
  const out = new Map(logTexts);
  const lines = new Map([...out].map(([f, t]) => [f, splitLines(t)]));
  const eol = new Map([...out].map(([f, t]) => [f, t.includes('\r\n') ? '\r\n' : '\n']));
  const find = (pred) => {
    for (const [f, ls] of lines) { const i = ls.findIndex(pred); if (i >= 0) return { f, i }; }
    return null;
  };
  const edits = [];
  for (const e of entries) {
    const date = e.id.slice(0, 10);
    for (const old of e.replaces) {
      const at = find((l) => (l.match(HEADING) ?? [])[1] === old);
      if (!at) throw new BackPatchError(`Replaces: ${old} not found in the logs`);
      edits.push(() => {
        const l = lines.get(at.f)[at.i];
        if (!l.match(HEADING)[3]) lines.get(at.f)[at.i] = `${l} · replaced by ${e.id}`;
      });
    }
    for (const r of e.resolves) {
      const [old, n] = r.split('#');
      const prefix = `- ${old} · open#${n} · `;
      const at = find((l) => l.startsWith(prefix));
      if (!at) throw new BackPatchError(`Resolves: ${r} not found in the logs`);
      edits.push(() => {
        const l = lines.get(at.f)[at.i];
        if (!RESOLVED.test(l.slice(prefix.length).split(SEP)[0])) lines.get(at.f)[at.i] = `${prefix}resolved ${date} by ${e.id} · ${l.slice(prefix.length)}`;
      });
    }
  }
  for (const edit of edits) edit();
  for (const [f, ls] of lines) out.set(f, ls.join(eol.get(f)));
  return out;
}
