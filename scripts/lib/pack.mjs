// Packs of original files: gzip of JSON with base64 content. Search tools skip them (binary).
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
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

export function restore(root, { set, file } = {}) {
  const seen = new Set();
  const written = [];
  const skipped = [];
  for (const { pack } of packsNewestFirst(root)) {
    for (const f of pack.files) {
      if (seen.has(f.path)) continue;
      if ((set && f.set !== set) || (file && f.path !== file)) continue;
      seen.add(f.path);
      const abs = path.resolve(toAbs(root, f.path));
      const rel = path.relative(path.resolve(root), abs);
      // A pack can come from someone else's repo: never write outside this one (zip-slip).
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || path.isAbsolute(f.path)) { skipped.push({ path: f.path, why: 'path is outside the repo; not written' }); continue; }
      if (existsSync(abs)) { skipped.push({ path: f.path, why: 'a file exists there; not overwritten' }); continue; }
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, Buffer.from(f.content_b64, 'base64'));
      written.push(f.path);
    }
  }
  return { written, skipped };
}
