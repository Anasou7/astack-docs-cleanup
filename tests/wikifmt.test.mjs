import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLog, parseAreas, lintEntry, applyBackPatches, BackPatchError } from '../scripts/lib/wikifmt.mjs';

const EXAMPLE = `## 2026-03-02-landing-refresh · done · New landing page picture
Source: plan, spec, 1 handoff (packed in originals/2026-12-18-b1.json.gz)
Result: new hero picture on the landing page, alt text added, images now WebP.
- 2026-03-02-landing-refresh · landing page · hero picture (image, photo) hero.jpg → team-photo.webp · f00ba12
- 2026-03-02-landing-refresh · landing page · alt text added to the hero picture · f00ba12
- 2026-03-02-landing-refresh · decision · landing page · WebP for hero images: about half the size of JPG
- 2026-03-02-landing-refresh · open#1 · landing page · mobile crop not tested on iOS
- 2026-03-02-landing-refresh · files · src/pages/Landing.tsx, public/hero.webp
- 2026-03-02-landing-refresh · keywords · picture, photo, hero, alt text, WebP
Replaces: 2025-01-09-landing-winter
Resolves: 2025-11-03-mobile-fixes#2
`;
const CTX = {
  areas: new Map([['landing page', ['front page']]]),
  knownIds: new Set(['2025-01-09-landing-winter', '2025-11-03-mobile-fixes']),
  knownOpen: new Set(['2025-11-03-mobile-fixes#2']),
};

test('parseLog reads the §6.1 example', () => {
  const [e] = parseLog(EXAMPLE);
  assert.equal(e.id, '2026-03-02-landing-refresh');
  assert.equal(e.title, 'New landing page picture');
  assert.equal(e.replacedBy, null);
  assert.equal(e.lines.length, 6);
  assert.deepEqual(e.lines.map((l) => l.kind), ['change', 'change', 'decision', 'open', 'files', 'keywords']);
  assert.equal(e.lines[0].area, 'landing page');
  assert.equal(e.lines[0].commit, 'f00ba12');
  assert.equal(e.lines[0].text, 'hero picture (image, photo) hero.jpg → team-photo.webp');
  assert.equal(e.lines[3].n, 1);
  assert.deepEqual(e.replaces, ['2025-01-09-landing-winter']);
  assert.deepEqual(e.resolves, ['2025-11-03-mobile-fixes#2']);
  assert.match(e.result, /^new hero picture/);
});

test('lint passes the §6.1 example', () => {
  assert.deepEqual(lintEntry(EXAMPLE, CTX), []);
});

test('lint: unknown area', () => {
  const errs = lintEntry(EXAMPLE.replace('· landing page · alt text', '· homepage · alt text'), CTX);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /^line 5: area "homepage" is not in the Areas list/);
});

test('lint: change line without commit', () => {
  const errs = lintEntry(EXAMPLE.replace(' · f00ba12\n- 2026-03-02-landing-refresh · decision', '\n- 2026-03-02-landing-refresh · decision'), CTX);
  assert.ok(errs.some((e) => /line 5: change line needs a commit/.test(e)), errs.join('\n'));
});

test('lint: line over 300 chars', () => {
  const long = `- 2026-03-02-landing-refresh · landing page · ${'x'.repeat(300)} · f00ba12`;
  const errs = lintEntry(EXAMPLE.replace(/^- 2026-03-02-landing-refresh · landing page · alt text.*$/m, long), CTX);
  assert.ok(errs.some((e) => /line 5: line is \d+ characters; the limit is 300/.test(e)), errs.join('\n'));
});

test('lint: Replaces unknown id', () => {
  const errs = lintEntry(EXAMPLE.replace('Replaces: 2025-01-09-landing-winter', 'Replaces: 2025-01-09-nope'), CTX);
  assert.ok(errs.some((e) => /Replaces: unknown id 2025-01-09-nope/.test(e)), errs.join('\n'));
});

test('lint: Resolves unknown open', () => {
  const errs = lintEntry(EXAMPLE.replace('mobile-fixes#2', 'mobile-fixes#9'), CTX);
  assert.ok(errs.some((e) => /Resolves: unknown open item 2025-11-03-mobile-fixes#9/.test(e)), errs.join('\n'));
});

test('lint: bullet id differs', () => {
  const errs = lintEntry(EXAMPLE.replace('- 2026-03-02-landing-refresh · files', '- 2026-03-02-other · files'), CTX);
  assert.ok(errs.some((e) => /line 8: line id 2026-03-02-other differs from the heading id/.test(e)), errs.join('\n'));
});

test('lint: missing Source and no change line', () => {
  const t = '## 2026-03-02-x · done · X\nResult: r\n- 2026-03-02-x · keywords · a\n';
  const errs = lintEntry(t, CTX);
  assert.ok(errs.some((e) => /Source: line is missing/.test(e)));
  assert.ok(errs.some((e) => /at least one change line/.test(e)));
});

test('lint: duplicate open number and unexpected line', () => {
  const t = EXAMPLE.replace('Replaces:', '- 2026-03-02-landing-refresh · open#1 · landing page · again\nstray text\nReplaces:');
  const errs = lintEntry(t, CTX);
  assert.ok(errs.some((e) => /open#1 is used twice/.test(e)), errs.join('\n'));
  assert.ok(errs.some((e) => /unexpected line/.test(e)), errs.join('\n'));
});

test('CRLF log parses the same', () => {
  assert.deepEqual(parseLog(EXAMPLE.replace(/\n/g, '\r\n')).map((e) => e.lines.map((l) => l.text)), parseLog(EXAMPLE).map((e) => e.lines.map((l) => l.text)));
  assert.deepEqual(lintEntry(EXAMPLE.replace(/\n/g, '\r\n'), CTX), []);
});

test('parseAreas reads name: aliases lines under ## Areas', () => {
  const idx = '# Wiki\n\n## Areas (search these names)\n<!-- edit this section by hand; the script keeps it -->\nlanding page: front page, homepage\ncheckout: cart\n\n## In progress\n- x: y\n';
  const a = parseAreas(idx);
  assert.deepEqual([...a.keys()], ['landing page', 'checkout']);
  assert.deepEqual(a.get('landing page'), ['front page', 'homepage']);
});

const OLD = `## 2025-01-09-landing-winter · done · Winter picture
Source: plan
Result: winter picture.
- 2025-01-09-landing-winter · landing page · hero picture → hero-winter.webp · a1b2c3d
`;
const MOBILE = `## 2025-11-03-mobile-fixes · done · Mobile fixes
Source: plan
Result: fixes.
- 2025-11-03-mobile-fixes · landing page · tap targets larger · b2c3d4e
- 2025-11-03-mobile-fixes · open#2 · landing page · crop on small phones
`;

test('back-patch replaced by on heading and resolves open#2', () => {
  const logs = new Map([['docs/wiki/log/2025-01.md', OLD], ['docs/wiki/log/2025-11.md', MOBILE]]);
  const out = applyBackPatches(logs, parseLog(EXAMPLE));
  assert.match(out.get('docs/wiki/log/2025-01.md'), /^## 2025-01-09-landing-winter · done · Winter picture · replaced by 2026-03-02-landing-refresh$/m);
  assert.match(out.get('docs/wiki/log/2025-11.md'), /^- 2025-11-03-mobile-fixes · open#2 · resolved 2026-03-02 by 2026-03-02-landing-refresh · landing page · crop on small phones$/m);
  const [old] = parseLog(out.get('docs/wiki/log/2025-01.md'));
  assert.equal(old.replacedBy, '2026-03-02-landing-refresh');
  const [mob] = parseLog(out.get('docs/wiki/log/2025-11.md'));
  assert.deepEqual(mob.lines[1].resolved, { date: '2026-03-02', by: '2026-03-02-landing-refresh' });
  assert.equal(mob.lines[1].area, 'landing page');
});

test('back-patch twice is unchanged', () => {
  const logs = new Map([['a.md', OLD], ['b.md', MOBILE]]);
  const once = applyBackPatches(logs, parseLog(EXAMPLE));
  const twice = applyBackPatches(once, parseLog(EXAMPLE));
  assert.deepEqual([...twice], [...once]);
});

test('back-patch unknown id throws and changes nothing', () => {
  const logs = new Map([['a.md', OLD]]);
  assert.throws(() => applyBackPatches(logs, parseLog(EXAMPLE)), BackPatchError);
  assert.equal(logs.get('a.md'), OLD);
});
