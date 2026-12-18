import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo, commitAll } from './helpers/fixture.mjs';
import { renderIndex, areasBlockOf, encodeObject, decodeBlock, readHistoryBlocks, renderHistory } from '../scripts/lib/render.mjs';
import { parseLog } from '../scripts/lib/wikifmt.mjs';

const TEMPLATE = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'history-template.html'), 'utf8');
const entry = (i, extra = '') => parseLog(`## 2026-01-${String(i + 1).padStart(2, '0')}-set-${i} · done · Set ${i}${extra}\nSource: plan\nResult: result ${i}.\n- 2026-01-${String(i + 1).padStart(2, '0')}-set-${i} · core · thing ${i} · abc1234\n`)[0];
const AREAS = 'landing page: front page, homepage\ncheckout: cart';
const base = (entries) => ({ project: 'shop', areasBlock: AREAS, inProgress: [{ id: '2026-02-01-dark-mode', files: ['docs/superpowers/plans/2026-02-01-dark-mode.md'] }], entries, coverage: { count: entries.length, first: '2026-01-01', last: '2026-01-30', lastRun: '2026-12-18' } });

test('index keeps latest 30, archive gets the rest', () => {
  const list = Array.from({ length: 35 }, (_, i) => parseLog(`## 2025-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}-s${i} · done · S${i}\nSource: plan\nResult: r${i}.\n`)[0]);
  const { index, archive } = renderIndex(base(list));
  const idxLines = index.split('\n').filter((l) => /^- 2025-/.test(l));
  const arcLines = archive.split('\n').filter((l) => /^- 2025-/.test(l));
  assert.equal(idxLines.length, 30);
  assert.equal(arcLines.length, 5);
  assert.match(idxLines[0], /^- 2025-02-07-s34 · S34 · r34\.$/);
  assert.match(index, /^## Task sets \(latest 30\)$/m);
  assert.match(index, /Older sets: archive-index\.md/);
  assert.match(archive, /^# Older task sets: shop$/m);
});

test('index header, areas block verbatim, in progress', () => {
  const { index } = renderIndex(base([entry(0)]));
  assert.ok(index.startsWith('# Project wiki: shop\nLookup: search docs/wiki/log/ for the term or its area. Each line is a full answer.\n'));
  assert.match(index, /## Areas \(search these names\)\n<!-- edit this section by hand; the script keeps it -->\nlanding page: front page, homepage\ncheckout: cart\n/);
  assert.match(index, /^- 2026-02-01-dark-mode · docs\/superpowers\/plans\/2026-02-01-dark-mode\.md$/m);
  assert.doesNotMatch(index, /Older sets/);
  assert.equal(areasBlockOf(index), AREAS);
});

test('replaced by shows on index line', () => {
  const { index } = renderIndex(base([entry(0, ' · replaced by 2026-02-02-new')]));
  assert.match(index, /^- 2026-01-01-set-0 · Set 0 · result 0\. · replaced by 2026-02-02-new$/m);
});

test('encode/decode round-trip with Greek text', () => {
  const o = { id: 'x', title: 'Ελληνικά — “quotes”', did: ['Ένα.'] };
  assert.deepEqual(decodeBlock(encodeObject(o)), o);
});

test('every data line is at most 76 chars plus quotes and comma', () => {
  const big = { id: 'y', did: Array.from({ length: 40 }, (_, i) => `Sentence number ${i} about the picture.`) };
  const html = renderHistory(TEMPLATE, { project: 'shop', blocks: [encodeObject(big)] });
  const data = html.slice(html.indexOf('/*DATA-START*/'), html.indexOf('/*DATA-END*/')).split('\n').filter((l) => l.startsWith('"'));
  assert.ok(data.length > 5);
  for (const l of data) assert.ok(l.length <= 79, l);
  assert.deepEqual(readHistoryBlocks(html).map(decodeBlock), [big]);
});

test('adding a block keeps old lines byte-identical', () => {
  const b = (i) => encodeObject({ id: `s${i}`, date: '2026-01-01', title: `T${i}`, did: ['x'] });
  const one = renderHistory(TEMPLATE, { project: 'shop', blocks: [b(1), b(2)] }).split('\n');
  const two = renderHistory(TEMPLATE, { project: 'shop', blocks: [b(1), b(2), b(3)] }).split('\n');
  const end = one.findIndex((l) => l.includes('/*DATA-END*/'));
  assert.deepEqual(two.slice(0, end), one.slice(0, end));
  assert.deepEqual(two.slice(-(one.length - end)), one.slice(end));
});

test('project name is HTML-escaped', () => {
  const html = renderHistory(TEMPLATE, { project: '<b>shop</b>', blocks: [] });
  assert.match(html, /&lt;b&gt;shop&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>shop<\/b>/);
});

test('git grep finds no page words in history.html', () => {
  const root = makeRepo({ commits: [{ date: '2026-01-01', message: 'init', files: { 'a.txt': 'a' } }] });
  const html = renderHistory(TEMPLATE, { project: 'shop', blocks: [encodeObject({ id: 's', date: '2026-01-01', title: 'Bird', did: ['The agent changed the zebrafinch picture.'] })] });
  mkdirSync(path.join(root, 'docs', 'wiki'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'wiki', 'history.html'), html);
  commitAll(root, '2026-01-02', 'page');
  const r = spawnSync('git', ['grep', '-n', 'zebrafinch', '--', 'docs/wiki/history.html'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout);
});
