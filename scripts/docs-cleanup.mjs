#!/usr/bin/env node
// docs-cleanup CLI. See ../SKILL.md for the run steps.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoRoot, stateDir } from './lib/repo.mjs';
import { approveBatch, emptyState, loadState, makeBatch, openBatch, runScan, saveState } from './lib/state.mjs';
import { renderTable } from './lib/evidence.mjs';
import { readFileSync } from 'node:fs';
import { knownFromLogs, lintEntry, parseAreas, parseLog } from './lib/wikifmt.mjs';
import { humanSections, steCheck } from './lib/ste.mjs';
import { listPacked, restore as restoreFiles } from './lib/pack.mjs';
import { readIndex, readLogs, rebuild, seal, stage } from './lib/seal.mjs';

const SCRIPT = fileURLToPath(import.meta.url);
const printIssues = (out, r) => {
  for (const e of r.errors) out(`error ${e.rule} [${e.section}${e.index >= 0 ? ` ${e.index + 1}` : ''}]: ${e.detail}`);
  for (const w of r.warnings) out(`warning ${w.rule} [${w.section} ${w.index + 1}]: ${w.detail}`);
};

const HELP = `docs-cleanup <command> [--root <dir>] [--json]

Commands:
  scan                          list candidates, group them, collect evidence, print the table
  set-verdict <id> <done|active|unsure> --reason "<text>"
  next                          make a new batch and print it with the table
  approve --batch <id>          record the owner's yes for that batch (only after a yes in chat)
  show <id>                     files, evidence commits and staging paths of one set
  stage <id>                    lint and STE-check the staged entry of one set
  seal --batch <id>             pack, write the wiki, verify, delete the approved originals
  rebuild                       regenerate index.md, archive-index.md and history.html
  lint                          check every log entry in docs/wiki/log
  ste-check <file.human.json>   check owner text against the STE rules
  restore --list | --set <id> | --file <path>
  status                        state folder, counts, open batch
`;

export function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args.flags[key] = true;
      else { args.flags[key] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

const VERDICTS = ['done', 'active', 'unsure'];

function load(root) {
  const dir = stateDir(root);
  const state = loadState(dir);
  if (!state.root) Object.assign(state, emptyState(root), state, { root });
  return { dir, state };
}

const commands = {
  scan(root, args, out) {
    const { dir, state } = load(root);
    const r = runScan(root, state);
    saveState(dir, state);
    out(renderTable(r.sets, r.verdicts, r.evidence));
    return 0;
  },

  'set-verdict'(root, args, out, err) {
    const [id, verdict] = args._;
    if (!id || !VERDICTS.includes(verdict) || typeof args.flags.reason !== 'string' || !args.flags.reason.trim()) {
      err('Usage: set-verdict <id> <done|active|unsure> --reason "<text>"');
      return 2;
    }
    const { dir, state } = load(root);
    if (!state.scan?.sets.some((s) => s.id === id)) { err(`No set ${id} in the last scan. Run scan first.`); return 1; }
    state.overrides[id] = { verdict, reason: args.flags.reason.trim() };
    const s = state.scan.sets.find((x) => x.id === id);
    Object.assign(s, { verdict, reason: args.flags.reason.trim(), source: 'override' });
    saveState(dir, state);
    out(`${id}: ${verdict} (override: ${args.flags.reason.trim()}). Run next to see the table and the batch.`);
    return 0;
  },

  next(root, args, out) {
    const { dir, state } = load(root);
    const r = runScan(root, state);
    const batch = makeBatch(state);
    saveState(dir, state);
    out(renderTable(r.sets, r.verdicts, r.evidence, batch));
    if (!batch) { out('No set is done. Nothing to compact.'); return 0; }
    out(`\nAsk the owner. Only after a yes in this conversation, run: approve --batch ${batch.id}`);
    return 0;
  },

  approve(root, args, out, err) {
    if (typeof args.flags.batch !== 'string') { err('Usage: approve --batch <id>'); return 2; }
    const { dir, state } = load(root);
    try {
      const b = approveBatch(state, args.flags.batch, root);
      saveState(dir, state);
      out(`Batch ${b.id} approved: ${b.sets.join(', ')}. Next: write the staging files, run stage <id> for each set, then seal --batch ${b.id}.`);
      return 0;
    } catch (e) { err(e.message); return 1; }
  },

  show(root, args, out, err) {
    const [id] = args._;
    if (!id) { err('Usage: show <id>'); return 2; }
    const { dir, state } = load(root);
    const s = state.scan?.sets.find((x) => x.id === id);
    if (!s) { err(`No set ${id} in the last scan. Run scan first.`); return 1; }
    out(`${s.id} · ${s.title}`);
    out(`Verdict: ${s.verdict} (${s.source}): ${s.reason}`);
    if (s.updates) out(`Updates: ${s.updates}  (write "Updates: ${s.updates}" in the log entry and "update": true in the page object)`);
    out('Files:');
    for (const f of s.files) out(`  ${f}  ${s.fileMeta[f]?.bytes ?? '?'} B  ${s.fileMeta[f]?.tracked ? 'tracked' : 'untracked'}`);
    const seen = new Set();
    const commits = [...s.evidence.subject, ...s.evidence.merge, ...s.evidence.file].filter((c) => !seen.has(c.short) && seen.add(c.short));
    out(`Commits (${commits.length}):`);
    for (const c of commits) out(`  ${c.short} ${c.date} ${c.subject}  [${c.files.slice(0, 8).join(', ')}${c.files.length > 8 ? `, +${c.files.length - 8}` : ''}]`);
    const tk = s.evidence.tasks;
    if (tk && (tk.matched.length || tk.missing.length)) out(`Tasks: ${tk.matched.length} of ${tk.matched.length + tk.missing.length} have matching commits: ${tk.matched.map((t) => `${t.n} ${t.short}`).join(", ") || "none"}${tk.missing.length ? `; no match: ${tk.missing.join(", ")}` : ""}`);
    if (s.evidence.named.length) out(`Named files: ${s.evidence.named.map((n) => n.path + (n.exists ? '' : ' (missing)')).join(', ')}`);
    if (s.evidence.linkedFrom.length) out(`Linked from: ${s.evidence.linkedFrom.join(', ')}`);
    out('Staging:');
    out(`  ${path.join(dir, 'staging', `${s.id}.md`)}`);
    out(`  ${path.join(dir, 'staging', `${s.id}.human.json`)}`);
    return 0;
  },

  lint(root, args, out) {
    const logs = readLogs(root);
    const areas = parseAreas(readIndex(root));
    const known = knownFromLogs(logs.values());
    let n = 0;
    for (const [file, text] of logs) {
      const lines = text.replace(/\r\n/g, '\n').split('\n');
      for (const e of parseLog(text)) {
        const end = lines.findIndex((l, i) => i >= e.headingLine && l.startsWith('## '));
        const body = lines.slice(e.headingLine - 1, end < 0 ? undefined : end).join('\n');
        for (const msg of lintEntry(body, { areas, ...known })) {
          n++;
          out(`${file}: ${msg.replace(/^line (\d+)/, (_, k) => `line ${Number(k) + e.headingLine - 1}`)}`);
        }
      }
    }
    out(n ? `${n} problem(s).` : `Wiki log is clean (${logs.size} file(s)).`);
    return n ? 1 : 0;
  },

  'ste-check'(root, args, out, err) {
    const [file] = args._;
    if (!file) { err('Usage: ste-check <file.human.json>'); return 2; }
    const h = JSON.parse(readFileSync(path.resolve(file), 'utf8'));
    const r = steCheck(humanSections(h));
    printIssues(out, r);
    out(r.errors.length ? `${r.errors.length} error(s). Fix them before stage.` : `Clean (${r.warnings.length} warning(s)).`);
    return r.errors.length ? 1 : 0;
  },

  stage(root, args, out, err) {
    const [id] = args._;
    if (!id) { err('Usage: stage <id>'); return 2; }
    const r = stage(root, id);
    for (const e of r.errors) out(`error: ${e}`);
    for (const w of r.warnings) out(`warning: ${w}`);
    out(r.errors.length ? `${r.errors.length} error(s). Fix the staging files and run stage ${id} again.` : `Staged ${id}${r.warnings.length ? ` (${r.warnings.length} warning(s); fix them if the sentence reads badly)` : ''}.`);
    return r.errors.length ? 1 : 0;
  },

  seal(root, args, out, err) {
    if (typeof args.flags.batch !== 'string') { err('Usage: seal --batch <id>'); return 2; }
    let rep;
    try { rep = seal(root, args.flags.batch); } catch (e) { err(e.message); return 1; }
    out(`Pack: ${rep.pack ?? 'none (no file was unchanged)'}`);
    out(`Wrote: ${rep.written.join(', ')}`);
    out(`Deleted ${rep.deleted.length} file(s):`);
    for (const f of rep.deleted) out(`  ${f}`);
    if (rep.kept.length) { out(`Kept ${rep.kept.length} file(s):`); for (const k of rep.kept) out(`  ${k.path} (${k.why})`); }
    if (rep.removedDirs.length) out(`Removed empty folders: ${rep.removedDirs.join(', ')}`);
    out(`Restore any set: node "${SCRIPT}" restore --set <id>`);
    out('Nothing was committed. Review the changes with git status and git diff.');
    if (rep.queued) out(`${rep.queued} done set(s) are still queued. Stop here: start a fresh conversation and run /docs-cleanup to continue.`);
    return 0;
  },

  rebuild(root, args, out) {
    const { state } = load(root);
    out(`Wrote: ${rebuild(root, state).join(', ')}`);
    return 0;
  },

  restore(root, args, out, err) {
    const { list, set, file } = args.flags;
    if (list) {
      const rows = listPacked(root);
      if (!rows.length) { out('No packs in docs/wiki/originals/.'); return 0; }
      for (const r of rows) out(`${r.pack}  ${r.set}  ${r.path}  ${r.bytes} B`);
      return 0;
    }
    if (typeof set !== 'string' && typeof file !== 'string') { err('Usage: restore --list | --set <id> | --file <path>'); return 2; }
    const r = restoreFiles(root, { set: typeof set === 'string' ? set : undefined, file: typeof file === 'string' ? file : undefined });
    for (const p of r.written) out(`restored ${p}`);
    for (const s of r.skipped) out(`skipped ${s.path}: ${s.why}`);
    if (!r.written.length && !r.skipped.length) { err('Nothing in the packs matches. Run restore --list.'); return 1; }
    return 0;
  },

  status(root, args, out) {
    const { dir, state } = load(root);
    out(`State folder: ${dir}`);
    if (!state.scan) { out('No scan yet.'); return 0; }
    const count = (v) => state.scan.sets.filter((s) => s.verdict === v && state.setStatus[s.id] !== 'sealed').length;
    const st = Object.values(state.setStatus);
    out(`Last scan: ${state.scan.at}`);
    out(`Sets: done: ${count('done')}, active: ${count('active')}, unsure: ${count('unsure')}`);
    out(`Staged: ${st.filter((x) => x === 'staged').length}, sealed: ${st.filter((x) => x === 'sealed').length}`);
    const b = openBatch(state);
    out(b ? `Open batch: ${b.id} (${b.sets.length} sets, ${b.approvedAt ? `approved ${b.approvedAt}` : 'not approved'})` : 'Open batch: none');
    return 0;
  },
};

export async function main(argv, out = (s) => process.stdout.write(s + '\n'), err = (s) => process.stderr.write(s + '\n')) {
  const args = parseArgs(argv);
  const cmd = args._.shift();
  if (!cmd || args.flags.help || cmd === 'help') { out(HELP); return cmd || args.flags.help ? 0 : 2; }
  const known = ['scan', 'set-verdict', 'next', 'approve', 'show', 'stage', 'seal', 'rebuild', 'lint', 'ste-check', 'restore', 'status'];
  if (!known.includes(cmd)) { err(`Unknown command: ${cmd}\n\n${HELP}`); return 2; }
  if (!commands[cmd]) { err(`${cmd}: not built yet`); return 2; }
  const root = repoRoot(typeof args.flags.root === 'string' ? args.flags.root : process.cwd());
  return commands[cmd](root, args, out, err);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`${e.stack ?? e}\n`); process.exitCode = 1; });
}
