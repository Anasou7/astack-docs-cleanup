// Group candidate files into task sets. Rules: spec §8.1 with amendment A5.
import { BATCH_MAX_BYTES } from './constants.mjs';

const DATE = /^(\d{4}-\d{2}-\d{2})/;
const KIND_SUFFIX = /-(design|spec|plan|implementation|review|handoff|smoke|validation)$/;
const INDEX_NAMES = /^(readme|progress|index)$/i;
const JOINERS = new Set(['handoff', 'review', 'validation', 'record', 'progress']);

export const cleanSlug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const stripSuffix = (s) => { let out = s; while (KIND_SUFFIX.test(out)) out = out.replace(KIND_SUFFIX, ''); return out; };
const nameSlug = (name) => stripSuffix(cleanSlug(name.replace(DATE, '')));

export function slugOf(relPath) {
  const parts = relPath.split('/');
  const base = parts[parts.length - 1].replace(/\.md$/i, '');
  const bm = base.match(DATE);
  if (bm) {
    const s = nameSlug(base);
    return { date: bm[1], slug: s, folder: null, fileSlug: s };
  }
  for (let i = parts.length - 2; i >= 0; i--) {
    const fm = parts[i].match(DATE);
    if (!fm) continue;
    let folderSlug = nameSlug(parts[i]);
    if (folderSlug.split('-').filter(Boolean).length < 2 && i > 0) folderSlug = `${cleanSlug(parts[i - 1])}-${folderSlug}`;
    return { date: fm[1], slug: folderSlug, folder: parts.slice(0, i + 1).join('/'), fileSlug: nameSlug(base) };
  }
  return { date: null, slug: nameSlug(base), folder: null, fileSlug: nameSlug(base) };
}

const headingOf = (text) => {
  const m = (text ?? '').match(/^#[ \t]+(.+?)[ \t]*\r?$/m);
  return m ? m[1].trim() : null;
};

export function groupSets(cands, texts, commits) {
  // 1. Units: dated folders (whole, or split when over the batch limit), then single files.
  const units = [];
  const byFolder = new Map();
  const info = new Map(cands.map((c) => [c.path, slugOf(c.path)]));
  for (const c of cands) {
    const s = info.get(c.path);
    if (s.folder) {
      if (!byFolder.has(s.folder)) byFolder.set(s.folder, []);
      byFolder.get(s.folder).push(c);
    } else {
      units.push({ slug: s.slug, date: s.date, files: [c] });
    }
  }
  for (const files of byFolder.values()) {
    const s = info.get(files[0].path);
    const total = files.reduce((n, f) => n + f.bytes, 0);
    if (total <= BATCH_MAX_BYTES) { units.push({ slug: s.slug, date: s.date, files }); continue; }
    const idx = files.filter((f) => INDEX_NAMES.test(f.path.split('/').pop().replace(/\.md$/i, '')));
    if (idx.length) units.push({ slug: s.slug, date: s.date, files: idx });
    // Split units never re-join by the prefix rule, or they would fold back into the folder set.
    for (const f of files.filter((x) => !idx.includes(x))) units.push({ slug: `${s.slug}-${info.get(f.path).fileSlug}`, date: s.date, files: [f], split: true });
  }

  // 2. Union-find over units.
  const parent = units.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
  const unitOfPath = new Map();
  units.forEach((u, i) => u.files.forEach((f) => unitOfPath.set(f.path, i)));
  const hasKind = (u, k) => u.files.some((f) => f.kind === k);

  // Same slug (dated only) and same-date prefix slugs.
  for (let a = 0; a < units.length; a++) {
    for (let b = a + 1; b < units.length; b++) {
      const ua = units[a], ub = units[b];
      if (!ua.date || !ub.date) continue;
      if (ua.slug === ub.slug) union(a, b);
      else if (!ua.split && !ub.split && ua.date === ub.date && (ub.slug.startsWith(`${ua.slug}-`) || ua.slug.startsWith(`${ub.slug}-`))) union(a, b);
    }
  }

  // Named paths. A path counts when its full repo path appears in the text.
  const named = (i) => {
    const out = [];
    for (const f of units[i].files) {
      const t = texts.get(f.path) ?? '';
      for (const c of cands) {
        if (unitOfPath.get(c.path) === i) continue;
        const pos = t.indexOf(c.path);
        if (pos >= 0) out.push({ path: c.path, kind: c.kind, pos });
      }
    }
    return out.sort((x, y) => x.pos - y.pos);
  };
  const specNamedBy = new Map(); // spec unit index -> plan unit indexes
  units.forEach((u, i) => {
    const isPlan = hasKind(u, 'plan');
    const isSpec = hasKind(u, 'spec');
    const refs = named(i);
    if (!isPlan && !isSpec && u.files.every((f) => JOINERS.has(f.kind))) {
      const target = refs.find((r) => r.kind === 'plan') ?? refs.find((r) => r.kind === 'spec');
      if (target) union(i, unitOfPath.get(target.path));
    }
    if (isPlan) {
      for (const r of refs.filter((x) => x.kind === 'spec')) {
        const s = unitOfPath.get(r.path);
        if (!specNamedBy.has(s)) specNamedBy.set(s, new Set());
        specNamedBy.get(s).add(i);
      }
    }
  });
  const sharedSpec = new Map(); // spec unit -> plan units naming it (2 or more)
  for (const [s, plans] of specNamedBy) {
    const others = [...plans].filter((p) => find(p) !== find(s));
    if (plans.size === 1 && others.length === 1) union(s, others[0]);
    else if (others.length >= 2) sharedSpec.set(s, others);
  }

  // 3. Build sets from components.
  const comps = new Map();
  units.forEach((u, i) => { const r = find(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); });
  const firstCommitDate = (paths) => {
    let d = null;
    for (const c of commits) if (c.files.some((f) => paths.includes(f))) d = c.date; // newest first, so the last hit is the oldest
    return d;
  };
  const sets = [];
  const setOfUnit = new Map();
  for (const [, members] of comps) {
    const us = members.map((i) => units[i]);
    const files = us.flatMap((u) => u.files);
    const paths = files.map((f) => f.path).sort();
    const dated = us.map((u) => u.date).filter(Boolean).sort();
    const date = dated[0] ?? firstCommitDate(paths) ?? files.map((f) => f.mtime).sort()[0].slice(0, 10);
    const main = us.find((u) => hasKind(u, 'plan')) ?? us.find((u) => hasKind(u, 'spec')) ?? [...us].sort((a, b) => (a.date ?? '9').localeCompare(b.date ?? '9'))[0];
    const titleFile = files.find((f) => f.kind === 'plan' && headingOf(texts.get(f.path)))
      ?? files.find((f) => f.kind === 'spec' && headingOf(texts.get(f.path)))
      ?? files.find((f) => headingOf(texts.get(f.path)));
    const set = {
      id: null, date, slug: main.slug,
      title: titleFile ? headingOf(texts.get(titleFile.path)) : main.slug.replace(/-/g, ' '),
      files: paths,
      kinds: [...new Set(files.map((f) => f.kind))].sort(),
      bytes: files.reduce((n, f) => n + f.bytes, 0),
      outsideDocs: files.some((f) => f.outsideDocs),
      sharedSpecOf: [],
    };
    sets.push(set);
    members.forEach((i) => setOfUnit.set(i, set));
  }
  sets.sort((a, b) => a.date.localeCompare(b.date) || a.slug.localeCompare(b.slug) || a.files[0].localeCompare(b.files[0]));
  const used = new Map();
  for (const s of sets) {
    const base = `${s.date}-${s.slug}`;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    s.id = n === 1 ? base : `${base}-${n}`;
  }
  for (const [s, plans] of sharedSpec) {
    setOfUnit.get(s).sharedSpecOf = [...new Set(plans.map((p) => setOfUnit.get(p).id))].sort();
  }
  sets.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  return sets;
}
