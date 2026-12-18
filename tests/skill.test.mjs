import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL = path.join(ROOT, 'SKILL.md');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

test('frontmatter has name docs-cleanup and a "Use when" description of at most 1024 chars', () => {
  const text = readFileSync(SKILL, 'utf8').replace(/\r\n/g, '\n');
  const m = text.match(/^---\nname: (.+)\ndescription: (.+)\n---\n/);
  assert.ok(m, 'frontmatter');
  assert.equal(m[1], 'docs-cleanup');
  assert.ok(m[2].startsWith('Use when'), m[2]);
  assert.ok(m[2].length <= 1024, String(m[2].length));
  assert.doesNotMatch(m[2], /\b(I|you|your)\b/);
});

test('every command named in SKILL.md exists in --help', () => {
  const help = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'docs-cleanup.mjs'), '--help'], { encoding: 'utf8' }).stdout;
  const named = [...readFileSync(SKILL, 'utf8').matchAll(/node "\$DC" ([a-z-]+)/g)].map((x) => x[1]);
  assert.ok(named.length >= 8, String(named.length));
  for (const c of new Set(named)) assert.match(help, new RegExp(`^  ${c}\\b`, 'm'), c);
});

test('SKILL.md under 200 lines', () => {
  assert.ok(readFileSync(SKILL, 'utf8').split('\n').length < 200);
});

test('SKILL.md links each reference file, and each exists', () => {
  const text = readFileSync(SKILL, 'utf8');
  for (const f of ['reference/wiki-format.md', 'reference/ste-writing.md', 'reference/file-rules.md']) {
    assert.ok(existsSync(path.join(ROOT, f)), f);
    assert.ok(text.includes(f), `SKILL.md mentions ${f}`);
  }
});

test('the safety rules are in SKILL.md', () => {
  const text = readFileSync(SKILL, 'utf8');
  for (const s of ['in this conversation', 'Unsure means keep', 'Never commit', 'One batch per conversation', 'CLAUDE.md']) assert.ok(text.includes(s), s);
});

test('wiki-format.md example passes lint', async () => {
  const { lintEntry, parseLog } = await import('../scripts/lib/wikifmt.mjs');
  const text = read('reference/wiki-format.md');
  const block = text.match(/```\n(## \d{4}-[\s\S]*?)```/)[1];
  const e = parseLog(block)[0];
  const areas = new Map(e.lines.filter((l) => l.area).map((l) => [l.area, []]));
  const known = { knownIds: new Set(e.replaces.concat(e.updates ? [e.updates] : [])), knownOpen: new Set(e.resolves) };
  assert.deepEqual(lintEntry(block, { areas, ...known }), []);
});
