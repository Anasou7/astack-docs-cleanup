// stage, seal and rebuild. Spec §10 step 5–6. Deletion happens only in seal, last, after every check.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WIKI_ARCHIVE, WIKI_HISTORY, WIKI_INDEX, WIKI_LOG_DIR, WIKI_ORIGINALS } from './constants.mjs';
import { sha256File, stateDir, toAbs } from './repo.mjs';
import { loadState, saveState, withLock } from './state.mjs';
import { applyBackPatches, knownFromLogs, lintEntry, parseAreas, parseLog } from './wikifmt.mjs';
import { humanSections, steCheck } from './ste.mjs';
import { readPack, verifyPack, writePack } from './pack.mjs';
import { areasBlockOf, decodeBlock, encodeObject, readHistoryBlocks, renderHistory, renderIndex } from './render.mjs';

const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'history-template.html');
const today = () => new Date().toISOString().slice(0, 10);

export function readLogs(root) {
  const dir = toAbs(root, WIKI_LOG_DIR);
  if (!existsSync(dir)) return new Map();
  return new Map(readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.md$/.test(f)).sort()
    .map((f) => [`${WIKI_LOG_DIR}/${f}`, readFileSync(path.join(dir, f), 'utf8')]));
}
export const readIndex = (root) => (existsSync(toAbs(root, WIKI_INDEX)) ? readFileSync(toAbs(root, WIKI_INDEX), 'utf8') : '');

function writeAtomic(abs, text) {
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(`${abs}.tmp`, text);
  renameSync(`${abs}.tmp`, abs);
}

const stagingOf = (root, id) => {
  const dir = path.join(stateDir(root), 'staging');
  return { md: path.join(dir, `${id}.md`), hj: path.join(dir, `${id}.human.json`), dir };
};

function stagedOthers(root, exceptId) {
  const { dir } = stagingOf(root, exceptId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md') && f !== `${exceptId}.md`).map((f) => readFileSync(path.join(dir, f), 'utf8'));
}

const isStrList = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string');

export function validateStaged(root, state, id) {
  const errors = [];
  const warnings = [];
  const set = state.scan?.sets.find((s) => s.id === id);
  if (!set) return { errors: [`no set ${id} in the last scan`], warnings };
  const { md, hj } = stagingOf(root, id);
  if (!existsSync(md)) errors.push(`missing ${md}`);
  if (!existsSync(hj)) errors.push(`missing ${hj}`);
  if (errors.length) return { errors, warnings };
  const entryText = readFileSync(md, 'utf8');
  let h;
  try { h = JSON.parse(readFileSync(hj, 'utf8')); } catch (e) { return { errors: [`human.json: not valid JSON: ${e.message}`], warnings }; }

  const wantId = set.updates ?? set.id;
  if (h.id !== wantId) errors.push(`human.json: id is ${h.id}; expected ${wantId}`);
  if (set.updates && h.update !== true) errors.push(`human.json: "update": true is needed (this set updates ${set.updates})`);
  if (h.date !== set.date) errors.push(`human.json: date is ${h.date}; expected ${set.date}`);
  if (h.status !== 'done') errors.push('human.json: status must be "done"');
  if (typeof h.title !== 'string' || !h.title.trim()) errors.push('human.json: title is missing');
  for (const k of ['did', 'why', 'result', 'decisions', 'replaces']) if (!isStrList(h[k])) errors.push(`human.json: ${k} must be a list of strings`);
  if (isStrList(h.did) && !h.did.length) errors.push('human.json: did needs at least one sentence');

  const entry = parseLog(entryText)[0];
  if (entry?.id && entry.id !== set.id) errors.push(`entry: heading id is ${entry.id}; expected ${set.id}`);
  if (set.updates && entry?.updates !== set.updates) errors.push(`entry: an "Updates: ${set.updates}" line is needed`);
  const known = knownFromLogs([...readLogs(root).values(), ...stagedOthers(root, id)]);
  for (const e of lintEntry(entryText, { areas: parseAreas(readIndex(root)), ...known })) errors.push(`entry ${e}`);

  if (!errors.some((e) => e.startsWith('human.json: not'))) {
    const r = steCheck(humanSections(h));
    for (const e of r.errors) errors.push(`STE ${e.rule} [${e.section}${e.index >= 0 ? ` ${e.index + 1}` : ''}]: ${e.detail}`);
    for (const w of r.warnings) warnings.push(`STE ${w.rule} [${w.section} ${w.index + 1}]: ${w.detail}`);
  }
  return { errors, warnings, entryText, human: h, set };
}

export function ensureIndex(root) {
  if (existsSync(toAbs(root, WIKI_INDEX))) return;
  const { index } = renderIndex({ project: path.basename(root), areasBlock: '', inProgress: [], entries: [], coverage: { count: 0, first: null, last: null, lastRun: today() } });
  writeAtomic(toAbs(root, WIKI_INDEX), index);
}

export function stage(root, id) {
  ensureIndex(root);
  const dir = stateDir(root);
  const state = loadState(dir);
  const r = validateStaged(root, state, id);
  if (!r.errors.length && state.setStatus[id] !== 'sealed') {
    state.setStatus[id] = 'staged';
    saveState(dir, state);
  }
  return { errors: r.errors, warnings: r.warnings };
}

const humanKey = (o) => `${o.id}|${o.update ? 1 : 0}|${o.date}`;

export function rebuild(root, state, { newHumans = [], sealing = [] } = {}) {
  const written = [];
  const entries = [...readLogs(root).values()].flatMap(parseLog).filter((e) => e.id);
  const ids = entries.map((e) => e.id).sort();
  const sealingSet = new Set(sealing);
  const notSealed = (state?.scan?.sets ?? []).filter((s) => state.setStatus[s.id] !== 'sealed' && !sealingSet.has(s.id));
  const { index, archive } = renderIndex({
    project: path.basename(root),
    areasBlock: areasBlockOf(readIndex(root)),
    inProgress: notSealed.map((s) => ({ id: s.id, files: s.files })),
    entries,
    coverage: { count: entries.length, first: ids[0]?.slice(0, 10) ?? null, last: ids[ids.length - 1]?.slice(0, 10) ?? null, lastRun: today() },
  });
  writeAtomic(toAbs(root, WIKI_INDEX), index);
  written.push(WIKI_INDEX);
  if (archive.split('\n').some((l) => l.startsWith('- '))) { writeAtomic(toAbs(root, WIKI_ARCHIVE), archive); written.push(WIKI_ARCHIVE); }

  const htmlAbs = toAbs(root, WIKI_HISTORY);
  const blocks = existsSync(htmlAbs) ? readHistoryBlocks(readFileSync(htmlAbs, 'utf8')) : [];
  const decoded = blocks.map(decodeBlock);
  const have = new Set(decoded.filter((o) => !o.meta).map(humanKey));
  for (const h of newHumans) if (!have.has(humanKey(h))) { blocks.push(encodeObject(h)); have.add(humanKey(h)); }
  const meta = decoded.filter((o) => o.meta).pop();
  if (!meta || meta.inProgress !== notSealed.length) blocks.push(encodeObject({ meta: true, inProgress: notSealed.length, at: today() }));
  writeAtomic(htmlAbs, renderHistory(readFileSync(TEMPLATE, 'utf8'), { project: path.basename(root), blocks }));
  written.push(WIKI_HISTORY);
  return written;
}

function splitEntries(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const first = lines.findIndex((l) => l.startsWith('## '));
  const preamble = (first < 0 ? lines : lines.slice(0, first)).join('\n').trim();
  const blocks = [];
  if (first >= 0) {
    let cur = null;
    for (const l of lines.slice(first)) {
      if (l.startsWith('## ')) { cur = { id: parseLog(l)[0]?.id ?? l, lines: [l] }; blocks.push(cur); } else cur.lines.push(l);
    }
  }
  return { preamble, blocks: blocks.map((b) => ({ id: b.id, text: b.lines.join('\n').trim() })) };
}

export function seal(root, batchId) {
  const dir = stateDir(root);
  return withLock(dir, () => {
    const state = loadState(dir);
    const batch = state.batches.find((b) => b.id === batchId);
    if (!batch) throw new Error(`No batch ${batchId}.`);
    if (batch.sealedAt) throw new Error(`Batch ${batchId} is already sealed.`);
    if (batch.superseded) throw new Error(`Batch ${batchId} is superseded. Run next and ask the owner again.`);
    if (!batch.approvedAt) throw new Error(`Batch ${batchId} is not approved. Ask the owner, then run approve --batch ${batchId}.`);
    const staged = [];
    for (const id of [...batch.sets].sort()) {
      if (state.setStatus[id] !== 'staged') throw new Error(`${id} is not staged. Write its staging files and run stage ${id}.`);
      const v = validateStaged(root, state, id);
      if (v.errors.length) throw new Error(`${id} has errors; run stage ${id}:\n${v.errors.join('\n')}`);
      staged.push(v);
    }

    // 1. Pack the originals that still match the approved hashes.
    let packRel = batch.pack;
    if (packRel && existsSync(toAbs(root, packRel))) {
      const pack = readPack(toAbs(root, packRel));
      const errs = verifyPack(toAbs(root, packRel), new Map(pack.files.map((f) => [f.path, batch.approvedHashes[f.path]])));
      if (errs.length) throw new Error(`Existing pack failed its check; nothing was deleted:\n${errs.join('\n')}`);
    } else {
      const files = staged.flatMap((v) => v.set.files.map((f) => ({ path: f, set: v.set.id, tracked: v.set.fileMeta[f]?.tracked })))
        .filter((f) => existsSync(toAbs(root, f.path)) && sha256File(toAbs(root, f.path)) === batch.approvedHashes[f.path]);
      packRel = null;
      if (files.length) {
        packRel = `${WIKI_ORIGINALS}/${today()}-b${batch.n}.json.gz`;
        writePack(root, packRel, files, { batch: batch.id });
        batch.pack = packRel;
        saveState(dir, state);
      }
    }
    const packed = new Set(packRel ? readPack(toAbs(root, packRel)).files.map((f) => f.path) : []);

    // 2. Write the log entries, back-patch older entries, add the page objects, rebuild.
    const logs = readLogs(root);
    const byMonth = new Map();
    for (const v of staged) {
      const month = v.set.id.slice(0, 7);
      const text = v.entryText.replace(/^(Source: .*?)[ \t]*\r?$/m, (line, s) => (/\(packed in /.test(s) || !packRel ? s : `${s} (packed in originals/${path.basename(packRel)})`));
      if (!byMonth.has(month)) byMonth.set(month, []);
      byMonth.get(month).push({ id: v.set.id, text });
    }
    for (const [month, adds] of byMonth) {
      const file = `${WIKI_LOG_DIR}/${month}.md`;
      const { preamble, blocks } = splitEntries(logs.get(file) ?? `# Wiki log ${month}\n`);
      for (const a of adds) if (!blocks.some((b) => b.id === a.id)) blocks.push({ id: a.id, text: a.text.trim() });
      blocks.sort((x, y) => x.id.localeCompare(y.id));
      logs.set(file, `${preamble}\n\n${blocks.map((b) => b.text).join('\n\n')}\n`);
    }
    const patched = applyBackPatches(logs, staged.map((v) => parseLog(v.entryText)[0]));
    const written = [];
    for (const [file, text] of patched) {
      const abs = toAbs(root, file);
      if (!existsSync(abs) || readFileSync(abs, 'utf8') !== text) { writeAtomic(abs, text); written.push(file); }
    }
    written.push(...rebuild(root, state, { newHumans: staged.map((v) => v.human), sealing: batch.sets }));

    // 3. Verify the wiki before any delete.
    const ids = new Set([...readLogs(root).values()].flatMap(parseLog).map((e) => e.id));
    const keys = new Set(readHistoryBlocks(readFileSync(toAbs(root, WIKI_HISTORY), 'utf8')).map(decodeBlock).filter((o) => !o.meta).map(humanKey));
    for (const v of staged) {
      if (!ids.has(v.set.id)) throw new Error(`Check failed: ${v.set.id} is not in the log. Nothing was deleted.`);
      if (!keys.has(humanKey(v.human))) throw new Error(`Check failed: ${v.set.id} is not on the page. Nothing was deleted.`);
    }

    // 4. Delete only what was approved, unchanged and packed.
    const deleted = [];
    const kept = [];
    const removedDirs = [];
    for (const v of staged) {
      for (const f of v.set.files) {
        const abs = toAbs(root, f);
        if (!existsSync(abs)) { kept.push({ path: f, why: 'missing' }); continue; }
        if (sha256File(abs) !== batch.approvedHashes[f]) { kept.push({ path: f, why: 'changed after approval' }); continue; }
        if (!packed.has(f)) { kept.push({ path: f, why: 'not in the pack' }); continue; }
        unlinkSync(abs);
        deleted.push(f);
      }
    }
    for (const f of deleted) {
      let d = path.dirname(toAbs(root, f));
      while (path.resolve(d) !== path.resolve(root) && existsSync(d) && readdirSync(d).length === 0) {
        rmdirSync(d);
        removedDirs.push(path.relative(root, d).split(path.sep).join('/'));
        d = path.dirname(d);
      }
    }

    // 5. Mark sealed.
    batch.sealedAt = new Date().toISOString();
    for (const v of staged) {
      state.setStatus[v.set.id] = 'sealed';
      state.sealedSets[v.set.id] = { slug: v.set.slug, date: v.set.date, title: v.set.title };
    }
    saveState(dir, state);
    const queued = (state.scan?.sets ?? []).filter((s) => s.verdict === 'done' && state.setStatus[s.id] !== 'sealed').length;
    return { pack: packRel, written, deleted, kept, removedDirs, queued };
  });
}
