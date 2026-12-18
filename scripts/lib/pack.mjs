// Packs of original files: gzip of JSON with base64 content. Search tools skip them (binary).
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { classify } from './discover.mjs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { PACK_FORMAT, WIKI_ORIGINALS } from './constants.mjs';
import { sha256Buf, sha256File, toAbs } from './repo.mjs';

export class PackError extends Error {}

export function readPack(abs) {
  return JSON.parse(gunzipSync(readFileSync(abs)).toString('utf8'));
}

export function verifyPack(abs, expected) {
  const errs = [];
  let pack;
  try { pack = readPack(abs); } catch (e) { return [`cannot read pack ${abs}: ${e.message}`]; }
  if (pack.format !== PACK_FORMAT) errs.push(`pack format is ${pack.format}, expected ${PACK_FORMAT}`);
  const byPath = new Map(pack.files.map((f) => [f.path, f]));
  for (const [p, sha] of expected) {
    const f = byPath.get(p);
    if (!f) { errs.push(`${p} is not in the pack`); continue; }
    const got = sha256Buf(Buffer.from(f.content_b64, 'base64'));
    if (got !== sha || f.sha256 !== sha) errs.push(`${p}: packed copy does not match (expected ${sha.slice(0, 12)}, packed ${got.slice(0, 12)})`);
  }
  return errs;
}

export function writePack(root, packRel, files, meta) {
  const abs = toAbs(root, packRel);
  const tmp = `${abs}.tmp`;
  mkdirSync(path.dirname(abs), { recursive: true });
  const entries = files.map((f) => {
    const buf = readFileSync(toAbs(root, f.path));
    return { path: f.path, set: f.set, sha256: sha256Buf(buf), bytes: buf.length, tracked: Boolean(f.tracked), content_b64: buf.toString('base64') };
  });
  const json = { format: PACK_FORMAT, created: new Date().toISOString(), batch: meta.batch, files: entries };
  writeFileSync(tmp, gzipSync(Buffer.from(JSON.stringify(json), 'utf8'), { level: 9 }));
  const current = new Map(files.map((f) => [f.path, sha256File(toAbs(root, f.path))]));
  const errs = verifyPack(tmp, current);
  if (errs.length) {
    try { unlinkSync(tmp); } catch { /* gone */ }
    throw new PackError(`Pack check failed; nothing was deleted:\n${errs.join('\n')}`);
  }
  renameSync(tmp, abs);
  return { path: packRel, count: entries.length, bytes: entries.reduce((n, e) => n + e.bytes, 0) };
}

function packsNewestFirst(root) {
  const dir = toAbs(root, WIKI_ORIGINALS);
  if (!existsSync(dir)) return [];
  const batchNo = (f) => Number((f.match(/-b(\d+)\.json\.gz$/) ?? [0, 0])[1]);
  return readdirSync(dir).filter((f) => f.endsWith('.json.gz'))
    .map((f) => ({ rel: `${WIKI_ORIGINALS}/${f}`, pack: readPack(path.join(dir, f)), n: batchNo(f) }))
    .sort((a, b) => b.pack.created.localeCompare(a.pack.created) || b.n - a.n);
}

export function listPacked(root) {
  return packsNewestFirst(root).flatMap(({ rel, pack }) => pack.files.map((f) => ({ pack: rel, path: f.path, set: f.set, bytes: f.bytes })));
}

// Strict name rules first: Windows ignores case, trailing dots and spaces, and treats ':' as a stream.
function restoreRefusal(p, body) {
  if (typeof p !== 'string' || path.isAbsolute(p) || /^[a-zA-Z]:/.test(p)) return 'path is outside the repo';
  const segs = p.replace(/\\/g, '/').split('/');
  if (segs.some((s) => s === '..')) return 'path is outside the repo';
  if (segs.some((s) => !s || s === '.' || s.includes(':') || /[. ]$/.test(s))) return 'not a plain path';
  const lower = segs.join('/').toLowerCase();
  if (!lower.endsWith('.md') || classify(lower, body.toString('utf8')).status !== 'candidate') return 'not a work-record .md path';
  return null;
}

// Walk from the repo root down: refuse links, create each missing folder one level at a time.
function safeTarget(root, p) {
  const segs = p.replace(/\\/g, '/').split('/');
  let cur = realpathSync(root);
  for (const seg of segs.slice(0, -1)) {
    const next = path.join(cur, seg);
    let st = null;
    try { st = lstatSync(next); } catch { /* missing */ }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return { ok: false, why: 'a folder on the path is a link or a file' };
    if (!st) mkdirSync(next);
    cur = next;
  }
  const abs = path.join(cur, segs[segs.length - 1]);
  try { lstatSync(abs); return { ok: false, why: 'a file exists there' }; } catch { /* free */ }
  return { ok: true, abs };
}

export function restore(root, { set, file } = {}) {
  const seen = new Set();
  const written = [];
  const skipped = [];
  for (const { pack } of packsNewestFirst(root)) {
    for (const f of pack.files) {
      if (seen.has(f.path)) continue;
      if ((set && f.set !== set) || (file && f.path !== file)) continue;
      seen.add(f.path);
      // A pack can come from someone else's repo. Restore only what docs-cleanup could have packed:
      // a .md work-record candidate inside this repo, through no link, over no existing entry.
      const body = Buffer.from(f.content_b64 ?? '', 'base64');
      const why = restoreRefusal(f.path, body);
      if (why) { skipped.push({ path: f.path, why: `${why}; not written` }); continue; }
      if (sha256Buf(body) !== f.sha256) { skipped.push({ path: f.path, why: 'content does not match its recorded hash; not written' }); continue; }
      const target = safeTarget(root, f.path);
      if (!target.ok) { skipped.push({ path: f.path, why: target.why === 'a file exists there' ? 'a file exists there; not overwritten' : `${target.why}; not written` }); continue; }
      writeFileSync(target.abs, body, { flag: 'wx' });
      written.push(f.path);
    }
  }
  return { written, skipped };
}
