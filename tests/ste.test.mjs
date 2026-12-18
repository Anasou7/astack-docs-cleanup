import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { steCheck, REPLACEMENTS } from '../scripts/lib/ste.mjs';

const words = (n) => Array.from({ length: n }, (_, i) => (i === 0 ? 'The' : 'word')).join(' ') + '.';
const rules = (r) => r.errors.map((e) => e.rule);

test('ste: 26-word sentence is an error, 25 is not', () => {
  assert.deepEqual(rules(steCheck({ did: [words(25)] })), []);
  const r = steCheck({ did: [words(26)] });
  assert.deepEqual(rules(r), ['long-sentence']);
  assert.equal(r.errors[0].section, 'did');
  assert.equal(r.errors[0].index, 0);
});

test('ste: "utilize" and inflections are errors with the replacement', () => {
  const r = steCheck({ did: ['The agent will utilize the new picture.', 'The agent ensured that the page loads.', 'It was done in order to save time.'] });
  assert.deepEqual(rules(r), ['word', 'word', 'word']);
  assert.match(r.errors[0].detail, /utilize → use/);
  assert.match(r.errors[2].detail, /in order to → to/);
});

test('ste: paths, file names, flags, camelCase and backticks are code errors', () => {
  for (const s of ['The agent changed src/app file.', 'The agent changed hero.tsx today.', 'Use the --force option.', 'The agent changed heroImage.', 'The agent changed `x`.']) {
    assert.deepEqual(rules(steCheck({ did: [s] })), ['code'], s);
  }
});

test('ste: 7 sentences in one section is an error', () => {
  const r = steCheck({ why: Array.from({ length: 7 }, () => 'The page was slow.') });
  assert.ok(rules(r).includes('paragraph'));
  assert.deepEqual(rules(steCheck({ why: Array.from({ length: 6 }, () => 'The page is slow.') })), []);
});

test('ste: two sentences in one item are counted apart', () => {
  const r = steCheck({ did: [`${words(20)} ${words(20)}`] });
  assert.deepEqual(rules(r), []);
});

test('ste: passive and -ing noun are warnings only', () => {
  const r = steCheck({ did: ['The picture was changed.', 'The agent did the testing.'] });
  assert.deepEqual(rules(r), []);
  assert.deepEqual(r.warnings.map((w) => w.rule), ['passive', 'ing-noun']);
});

test('ste: REPLACEMENTS has about 60 entries', () => {
  assert.ok(Object.keys(REPLACEMENTS).length >= 55, String(Object.keys(REPLACEMENTS).length));
});

const REF = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'reference', 'ste-writing.md');
test('reference/ste-writing.md lists every REPLACEMENTS key', { todo: existsSync(REF) ? false : 'Task 10' }, () => {
  const text = readFileSync(REF, 'utf8');
  for (const k of Object.keys(REPLACEMENTS)) assert.ok(text.includes(`| ${k} |`), k);
});

test('cli ste-check exits 1 on errors and 0 when clean', async () => {
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const { tmpDir } = await import('./helpers/fixture.mjs');
  const dir = tmpDir();
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'docs-cleanup.mjs');
  const bad = path.join(dir, 'bad.human.json');
  const good = path.join(dir, 'good.human.json');
  const base = { id: '2026-03-02-x', date: '2026-03-02', title: 'New picture', status: 'done', why: ['The old picture was dark.'], result: ['The page shows the new picture.'], decisions: [], replaces: [] };
  writeFileSync(bad, JSON.stringify({ ...base, did: ['The agent will utilize src/app.tsx.'] }));
  writeFileSync(good, JSON.stringify({ ...base, did: ['The agent changed the picture.'] }));
  const rb = spawnSync(process.execPath, [cli, 'ste-check', bad, '--root', dir], { encoding: 'utf8' });
  assert.equal(rb.status, 1);
  assert.match(rb.stdout, /word/);
  assert.match(rb.stdout, /code/);
  const rg = spawnSync(process.execPath, [cli, 'ste-check', good, '--root', dir], { encoding: 'utf8' });
  assert.equal(rg.status, 0, rg.stdout + rg.stderr);
});
