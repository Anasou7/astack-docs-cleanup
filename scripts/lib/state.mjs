// Run state: scan results, overrides, batches, set status. Stored as JSON in the state folder.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BATCH_MAX_BYTES, BATCH_MAX_SETS, LOCK_STALE_MS } from './constants.mjs';
import { sha256File, toAbs } from './repo.mjs';
import { analyze } from './evidence.mjs';

export const emptyState = (root) => ({ version: 1, root, scan: null, overrides: {}, batches: [], setStatus: {}, sealedSets: {} });

export function loadState(dir) {
  const f = path.join(dir, 'state.json');
  if (!existsSync(f)) return emptyState(null);
  return { ...emptyState(null), ...JSON.parse(readFileSync(f, 'utf8')) };
}

export function saveState(dir, state) {
  mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'state.json');
  writeFileSync(`${f}.tmp`, JSON.stringify(state, null, 1));
  renameSync(`${f}.tmp`, f);
}

export function withLock(dir, fn) {
  const lock = path.join(dir, 'lock');
  let fd;
  try {
    fd = openSync(lock, 'wx');
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
      unlinkSync(lock);
      fd = openSync(lock, 'wx');
    } else {
      throw new Error(`docs-cleanup is locked by another run (${lock}). If no other run is going, wait an hour or delete that file.`);
    }
  }
  try {
    return fn();
  } finally {
    closeSync(fd);
    try { unlinkSync(lock); } catch { /* already gone */ }
  }
}

const compactCommit = (c) => ({ short: c.short, date: c.date, subject: c.subject, files: c.files });

export function runScan(root, state, now = new Date()) {
  const sealed = new Set(Object.keys(state.setStatus).filter((id) => state.setStatus[id] === 'sealed'));
  const r = analyze(root, { now, overrides: state.overrides, sealed });
  const meta = new Map(r.candidates.map((c) => [c.path, { sha256: c.sha256, bytes: c.bytes, tracked: c.tracked }]));
  const sealedBySlug = new Map(Object.entries(state.sealedSets ?? {}).map(([id, s]) => [s.slug, id]));
  const verdicts = new Map();
  const evidence = new Map();
  const taken = new Set([...r.sets.map((s) => s.id), ...sealed]);
  const sets = r.sets.map((s) => {
    const v = r.verdicts.get(s.id);
    const ev = r.evidence.get(s.id);
    const out = { ...s, verdict: v.verdict, reason: v.reason, source: v.source, updates: null };
    const old = sealedBySlug.get(s.slug);
    if (old) {
      out.updates = old;
      if (sealed.has(s.id)) {
        let k = 1;
        while (taken.has(`${old}-u${k}`)) k++;
        out.id = `${old}-u${k}`;
        taken.add(out.id);
        const o = state.overrides[out.id];
        if (o) Object.assign(out, { verdict: o.verdict, reason: o.reason, source: 'override' });
      }
    }
    out.fileMeta = Object.fromEntries(s.files.map((f) => [f, meta.get(f)]));
    out.evidence = {
      subject: ev.subjectMatches.map(compactCommit), merge: ev.mergeMatches.map(compactCommit), file: ev.fileCommits.map(compactCommit),
      handoff: ev.handoff, active: ev.active,
      tasks: { matched: ev.taskMatches.map((t) => ({ n: t.n, short: t.commit.short })), missing: ev.taskNumbers.filter((n) => !ev.taskMatches.some((t) => t.n === n)) }, weakFile: ev.weakFile, named: ev.named, linkedFrom: ev.linkedFrom.map((l) => l.from),
    };
    verdicts.set(out.id, { verdict: out.verdict, reason: out.reason, source: out.source });
    evidence.set(out.id, ev);
    return out;
  });
  state.root = root;
  state.scan = { at: now.toISOString(), sets };
  return { sets, verdicts, evidence };
}

export function makeBatch(state) {
  const queued = (state.scan?.sets ?? [])
    .filter((s) => s.verdict === 'done' && state.setStatus[s.id] !== 'sealed')
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const b of state.batches) if (!b.sealedAt) b.superseded = true;
  if (!queued.length) return null;
  const picked = [queued[0]];
  let bytes = queued[0].bytes;
  for (const s of queued.slice(1)) {
    if (picked.length >= BATCH_MAX_SETS || bytes + s.bytes > BATCH_MAX_BYTES) break;
    picked.push(s);
    bytes += s.bytes;
  }
  const n = state.batches.length + 1;
  const batch = { id: `b${n}`, n, sets: picked.map((s) => s.id), bytes, createdAt: new Date().toISOString(), approvedAt: null, approvedHashes: null, superseded: false, sealedAt: null, pack: null };
  state.batches.push(batch);
  return batch;
}

export function openBatch(state) {
  const b = state.batches[state.batches.length - 1];
  return b && !b.superseded && !b.sealedAt ? b : null;
}

export function approveBatch(state, id, root) {
  const batch = state.batches.find((b) => b.id === id);
  if (!batch) throw new Error(`No batch ${id}. Run next first.`);
  if (batch.sealedAt) throw new Error(`Batch ${id} is already sealed.`);
  if (batch !== state.batches[state.batches.length - 1] || batch.superseded) throw new Error(`Batch ${id} is not the latest batch (superseded). Run next again and ask the owner again.`);
  const hashes = {};
  for (const sid of batch.sets) {
    const s = state.scan.sets.find((x) => x.id === sid);
    for (const f of s.files) {
      const abs = toAbs(root, f);
      if (!existsSync(abs)) throw new Error(`${f} is missing since next. Run next again.`);
      const h = sha256File(abs);
      if (h !== s.fileMeta[f].sha256) throw new Error(`${f} changed since next. Run next again and ask the owner again.`);
      hashes[f] = h;
    }
  }
  batch.approvedHashes = hashes;
  batch.approvedAt = new Date().toISOString();
  return batch;
}
