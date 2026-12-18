// Evidence for done / active / unsure, verdict rules, link search and the confirmation table.
// Rules: spec §9 with amendments A6–A8.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { RECENT_DAYS, SHARED_MIN_SETS, TABLE_MAX_COMMITS } from './constants.mjs';
import { allCommits, currentBranch, isGitRepo, listTextFiles, status, toAbs } from './repo.mjs';
import { discoverAll } from './discover.mjs';
import { groupSets, slugOf } from './group.mjs';

const STOP = new Set(['and', 'the', 'for', 'with', 'from', 'into', 'phase', 'plan', 'design', 'spec', 'task', 'v1', 'v2', 'p1', 'p2', 'full', 'fix', 'add']);
const COMPLETE = /\b(completed?|PASS(ED)?|merged|shipped|accepted)\b/gi;
const NOTDONE = /\b(BLOCK(ED)?|next steps|TODO|in progress|not done|awaiting review)\b/gi;
const REPORT_KINDS = new Set(['handoff', 'review', 'validation', 'progress', 'record']);
const DAY = 86400000;
const MAX_LINK_FILE = 2 * 1024 * 1024;

const words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
export const topicTokens = (slug) => [...new Set(slug.split('-').filter((t) => t.length >= 3 && !STOP.has(t)))];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function namedFiles(text) {
  const out = new Set();
  const take = (raw) => {
    let t = raw.replace(/[),.;]+$/, '').replace(/:\d+(-\d+)?$/, '').replace(/^\.\//, '');
    if (!t || /^[a-z]+:\/\//i.test(t) || t.includes('*')) return;
    if (t.includes('/') || /\.[A-Za-z0-9]{1,6}$/.test(t)) out.add(t);
  };
  for (const m of text.matchAll(/`([^`\s]+)`/g)) take(m[1]);
  for (const m of text.matchAll(/\b(?:Create|Modify|Test|Delete):[ \t]*`?([^`\s]+)`?/g)) take(m[1]);
  return [...out];
}

const touches = (commit, named) => commit.files.filter((f) => named.some((n) => (n.endsWith('/') ? f.startsWith(n) : f === n)));

function lastWord(text) {
  let best = null;
  for (const m of text.matchAll(COMPLETE)) if (!best || m.index > best.i) best = { i: m.index, v: 'complete' };
  for (const m of text.matchAll(NOTDONE)) if (!best || m.index > best.i) best = { i: m.index, v: 'notdone' };
  return best?.v ?? null;
}

// --- Task-numbered commits: "task 1.4: Key vault…" or "feat(x): … (Task 5)" ---
// A commit counts for a plan task only if it names the same number AND the titles agree:
// ≥60% of the task title's words are in the subject, or ≥80% of the subject's own words are in the title.
// Plurals are not merged on purpose: "entitlement" vs "entitlements" kept a false pair apart in a real repo.
const TASK_HEADING = /^#{1,4}[ \t]+Task[ \t]+(\d+(?:\.\d+)*)[ \t]*[:—–-]?[ \t]*(.*?)[ \t]*$/gim;
const TASK_STOP = new Set(['and', 'the', 'for', 'with', 'from', 'into', 'via', 'task', 'its', 'are', 'was', 'this', 'that']);
const contentWords = (s) => [...new Set(words(s).filter((w) => w.length >= 3 && !TASK_STOP.has(w)))];

export function taskHeadings(text) {
  const out = [];
  for (const m of (text ?? '').replace(/\r\n/g, '\n').matchAll(TASK_HEADING)) out.push({ n: m[1], title: m[2].replace(/`/g, '').trim() });
  return out;
}

export const commitTaskNumbers = (subject) => [...subject.matchAll(/\btask\s+(\d+(?:\.\d+)*)/gi)].map((m) => m[1]);

export function taskTitleMatch(title, subject) {
  const tw = contentWords(title);
  const sw = contentWords(subject.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '').replace(/\btask\s+\d+(?:\.\d+)*/gi, ' ').replace(/\([^)]*\)/g, ' '));
  if (!tw.length || !sw.length) return false;
  const shared = tw.filter((w) => sw.includes(w)).length;
  return shared / tw.length >= 0.6 || shared / sw.length >= 0.8;
}

// A single word counts only if it is rare in commit subjects AND belongs to this set's slug alone:
// "studio" in nine retail-ai-studio slugs says nothing about any one of them.
function subjectMatcher(slug, commits, slugFreq) {
  const tokens = topicTokens(slug);
  const freq = new Map();
  for (const c of commits) for (const w of new Set(words(c.subject))) freq.set(w, (freq.get(w) ?? 0) + 1);
  return (subject) => {
    const ws = new Set(words(subject));
    const hit = tokens.filter((t) => ws.has(t));
    return hit.length >= 2 || hit.some((t) => t.length >= 5 && (freq.get(t) ?? 0) <= 2 && (slugFreq.get(t) ?? 0) <= 1);
  };
}

function linkSources(root, candidatePaths) {
  const sources = [];
  for (const rel of listTextFiles(root)) {
    if (rel.startsWith('docs/wiki/') || rel.startsWith('.git/')) continue;
    if (/^\.[\w.-]*ignore$/.test(rel.split('/').pop())) continue; // ignore files exclude paths; they never direct an agent to read them
    const abs = toAbs(root, rel);
    let buf;
    try { if (statSync(abs).size > MAX_LINK_FILE) continue; buf = readFileSync(abs); } catch { continue; }
    if (buf.subarray(0, 8000).includes(0)) continue;
    sources.push({ path: rel, text: buf.toString('utf8'), candidate: candidatePaths.has(rel) });
  }
  return sources;
}

const GENERIC_DIR = (d) => d === 'docs' || d === 'docs/superpowers' || /^docs\/superpowers\/[^/]+$/.test(d);

// siblings: files of the same dated folder in other sets. A link to any of them
// ("the plan README plus one file per phase") covers the whole folder.
function findLinks(set, sources, siblings = []) {
  const own = new Set(set.files);
  const dirs = new Set();
  for (const f of set.files) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join('/');
      if (!GENERIC_DIR(d)) dirs.add(d);
    }
  }
  const dirRes = [...dirs].map((d) => ({ d, re: new RegExp(`(?<![\\w./-])${esc(d)}/?(?![\\w./-])`) }));
  const links = [];
  for (const s of sources) {
    if (own.has(s.path)) continue;
    const hit = [...set.files, ...siblings].some((f) => s.text.includes(f)) || dirRes.some(({ d, re }) => s.text.includes(d) && re.test(s.text));
    if (hit) links.push({ from: s.path, candidate: s.candidate });
  }
  return links;
}

export function collectEvidence(root, sets, ctx) {
  const { now, texts, commits, st, branch, sources } = ctx;
  const namedBy = new Map(); // named path -> count of sets naming it
  const namedOf = new Map();
  const slugFreq = new Map();
  for (const s of sets) for (const t of topicTokens(s.slug)) slugFreq.set(t, (slugFreq.get(t) ?? 0) + 1);
  for (const s of sets) {
    const own = new Set(s.files);
    // Folders (`docs/`, `src/`, `/`) match everything under them, so they are not evidence.
    const n = [...new Set(s.files.flatMap((f) => namedFiles(texts.get(f) ?? '')))]
      .filter((p) => !own.has(p) && !p.toLowerCase().endsWith('.md') && !p.endsWith('/'));
    namedOf.set(s.id, n);
    for (const p of n) namedBy.set(p, (namedBy.get(p) ?? 0) + 1);
  }
  const ev = new Map();
  for (const s of sets) {
    const named = namedOf.get(s.id);
    const after = commits.filter((c) => c.date >= s.date);
    const fileCommits = after.filter((c) => !c.merge && touches(c, named).length);
    const match = subjectMatcher(s.slug, commits, slugFreq);
    const subjectMatches = after.filter((c) => !c.merge && match(c.subject));
    const mergeMatches = after.filter((c) => c.merge && match(c.subject));
    const reports = s.files.filter((f) => REPORT_KINDS.has(ctx.kindOf.get(f)))
      .map((f) => ({ f, w: lastWord(texts.get(f) ?? ''), t: ctx.mtimeOf.get(f) }))
      .filter((x) => x.w).sort((a, b) => a.t.localeCompare(b.t));
    const handoff = reports.length ? reports[reports.length - 1].w : null;
    const tasks = [...new Map(s.files.flatMap((f) => taskHeadings(texts.get(f))).map((t) => [t.n, t])).values()];
    const taskMatches = tasks.flatMap((t) => {
      const c = after.find((x) => !x.merge && commitTaskNumbers(x.subject).includes(t.n) && taskTitleMatch(t.title, x.subject));
      return c ? [{ n: t.n, title: t.title, commit: c }] : [];
    });
    const allTasks = tasks.length > 0 && taskMatches.length === tasks.length;

    const active = [];
    for (const p of named) {
      const dirty = [...st.modified, ...st.untracked].find((m) => (p.endsWith('/') ? m.startsWith(p) : m === p));
      if (dirty) { active.push(`uncommitted change in ${dirty}`); break; }
    }
    const bt = words(branch.replace(/[/_-]/g, ' '));
    const tt = topicTokens(s.slug);
    if (tt.filter((t) => bt.includes(t)).length >= 2) active.push(`current branch ${branch} matches`);
    for (const f of s.files) {
      const m = ctx.mtimeOf.get(f);
      const mDate = m.slice(0, 10);
      const later = [...fileCommits, ...subjectMatches, ...taskMatches.map((t) => t.commit)].some((c) => c.date >= mDate);
      if (now.getTime() - Date.parse(m) < RECENT_DAYS * DAY && !later) { active.push(`edited ${mDate} with no later commit`); break; }
    }
    const ownDirty = s.files.find((f) => st.modified.has(f));
    if (ownDirty) active.push(`uncommitted edit to ${ownDirty}`);

    const shared = (p) => (namedBy.get(p) ?? 0) >= SHARED_MIN_SETS;
    const weakFile = fileCommits.length && !subjectMatches.length && !mergeMatches.length && handoff !== 'complete' && !allTasks
      && fileCommits.every((c) => touches(c, named).every(shared))
      ? touches(fileCommits[0], named).find(shared) : null;

    ev.set(s.id, {
      named: named.map((p) => ({ path: p, exists: existsSync(toAbs(root, p.replace(/\/$/, ''))) })),
      fileCommits, subjectMatches, mergeMatches, handoff, active,
      taskCount: tasks.length, taskMatches, taskNumbers: tasks.map((t) => t.n),
      weak: Boolean(weakFile), weakFile,
      linkedFrom: findLinks(s, sources, ctx.siblingsOf(s)),
    });
  }
  return ev;
}

export function proposeVerdict(ev, { isGit, set }) {
  if (ev.active.length) return { verdict: 'active', reason: ev.active[0] };
  if (ev.handoff === 'notdone') return { verdict: 'active', reason: 'latest report says not done' };
  if (!isGit) return ev.handoff === 'complete' ? { verdict: 'done', reason: 'report says complete' } : { verdict: 'unsure', reason: 'no git; no completion words' };
  const k = ev.taskMatches?.length ?? 0;
  const n = ev.taskCount ?? 0;
  if (n && k === n) return { verdict: 'done', reason: n === 1 ? 'its task has a matching commit' : `all ${n} tasks have matching commits` };
  // Some tasks have commits and some do not: the plan is likely part done. This outranks looser evidence.
  if (k) return { verdict: 'unsure', reason: `${k} of ${n} tasks have matching commits` };
  if (ev.weak) return { verdict: 'unsure', reason: `weak: shared file only (${ev.weakFile})` };
  if (ev.subjectMatches.length) return { verdict: 'done', reason: `commit ${ev.subjectMatches[0].short} matches topic` };
  if (ev.mergeMatches.length) return { verdict: 'done', reason: `merge ${ev.mergeMatches[0].short} matches topic` };
  if (ev.handoff === 'complete') return { verdict: 'done', reason: 'report says complete' };
  const specOnly = set && set.kinds.length === 1 && set.kinds[0] === 'spec';
  return { verdict: 'unsure', reason: specOnly ? 'spec only, no matching commit' : 'no matching commit' };
}

export function resolveVerdicts(sets, evidence, overrides = {}, { isGit = true, sealed = new Set() } = {}) {
  const v = new Map();
  for (const s of sets) {
    const o = overrides[s.id];
    v.set(s.id, o ? { verdict: o.verdict, reason: o.reason, source: 'override' } : { ...proposeVerdict(evidence.get(s.id), { isGit, set: s }), source: 'rule' });
  }
  const setOfPath = new Map(sets.flatMap((s) => s.files.map((f) => [f, s.id])));
  for (let round = 0; round < 5; round++) {
    let changed = false;
    for (const s of sets) {
      const cur = v.get(s.id);
      if (cur.source === 'override') continue;
      if (cur.verdict === 'done' && s.sharedSpecOf.length) {
        const open = s.sharedSpecOf.filter((id) => !sealed.has(id) && v.get(id)?.verdict !== 'done');
        if (open.length) { v.set(s.id, { verdict: 'unsure', reason: `shared spec: ${open.join(', ')} not done`, source: 'rule' }); changed = true; continue; }
      }
      if (cur.verdict === 'unsure' && s.sharedSpecOf.length && cur.reason.startsWith('spec only')) {
        const open = s.sharedSpecOf.filter((id) => !sealed.has(id) && v.get(id)?.verdict !== 'done');
        v.set(s.id, open.length
          ? { verdict: 'unsure', reason: `shared spec: ${open.join(', ')} not done`, source: 'rule' }
          : { verdict: 'done', reason: 'every set naming this spec is done', source: 'rule' });
        changed = true; continue;
      }
      if (cur.verdict !== 'done') continue;
      for (const l of evidence.get(s.id).linkedFrom) {
        const fromSet = l.candidate ? setOfPath.get(l.from) : null;
        if (!l.candidate || (fromSet && fromSet !== s.id && v.get(fromSet)?.verdict !== 'done')) {
          v.set(s.id, { verdict: 'unsure', reason: `linked from ${l.from}`, source: 'rule' });
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }
  return v;
}

export function analyze(root, { now = new Date(), overrides = {}, sealed = new Set() } = {}) {
  const git = isGitRepo(root);
  const { candidates, kept } = discoverAll(root);
  const texts = new Map(candidates.map((c) => [c.path, readFileSync(toAbs(root, c.path), 'utf8')]));
  const commits = allCommits(root);
  const sets = groupSets(candidates, texts, commits);
  const ctx = {
    now, texts, commits,
    st: status(root), branch: currentBranch(root),
    kindOf: new Map(candidates.map((c) => [c.path, c.kind])),
    mtimeOf: new Map(candidates.map((c) => [c.path, c.mtime])),
    sources: linkSources(root, new Set(candidates.map((c) => c.path))),
    siblingsOf: (s) => {
      const folders = new Set(s.files.map((f) => slugOf(f).folder).filter(Boolean));
      return folders.size ? candidates.map((c) => c.path).filter((p) => !s.files.includes(p) && folders.has(slugOf(p).folder)) : [];
    },
  };
  const evidence = collectEvidence(root, sets, ctx);
  const verdicts = resolveVerdicts(sets, evidence, overrides, { isGit: git, sealed });
  return { sets, evidence, verdicts, candidates, kept, isGit: git, commits };
}

function commitLines(ev) {
  const seen = new Set();
  const out = [];
  for (const c of [...(ev.taskMatches ?? []).map((t) => t.commit), ...ev.subjectMatches, ...ev.mergeMatches, ...ev.fileCommits]) {
    if (seen.has(c.hash)) continue;
    seen.add(c.hash);
    out.push(`         ${c.short} ${c.subject}`);
    if (out.length >= TABLE_MAX_COMMITS) break;
  }
  return out;
}

export function renderTable(sets, verdicts, evidence, batch = null) {
  const line = (s, withVerdict) => {
    const v = verdicts.get(s.id);
    const mark = v.source === 'override' ? ' (override)' : '';
    return [`  ${s.id}   ${s.kinds.join(', ')}   ${withVerdict ? `${v.verdict}: ` : ''}${v.reason}${mark}`, ...commitLines(evidence.get(s.id))];
  };
  const out = [];
  const section = (title, list, withVerdict = false) => {
    out.push(title);
    if (!list.length) out.push('  (none)');
    for (const s of list) out.push(...line(s, withVerdict));
  };
  const of = (verdict) => sets.filter((s) => !s.outsideDocs && verdicts.get(s.id).verdict === verdict);
  section('DONE: compact, pack, delete', of('done'));
  section('OUTSIDE docs/: check closely', sets.filter((s) => s.outsideDocs), true);
  section('ACTIVE: keep', of('active'));
  section('UNSURE: keep unless you say done', of('unsure'));
  if (batch) out.push(`This batch: ${batch.sets.join(', ')} (${batch.sets.length} sets, ${Math.ceil(batch.bytes / 1024)} KB)`);
  return out.join('\n');
}
