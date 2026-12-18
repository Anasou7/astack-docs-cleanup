// ASD-STE100-style checks for the owner page. Spec §7.1.
// REPLACEMENTS is written for this skill in the STE spirit; it is not the official dictionary.
import { STE_MAX_SENTENCES, STE_MAX_WORDS } from './constants.mjs';

export const REPLACEMENTS = {
  'utilize': 'use', 'utilise': 'use', 'utilization': 'use', 'ensure': 'make sure', 'approximately': 'about',
  'in order to': 'to', 'prior to': 'before', 'commence': 'start', 'numerous': 'many', 'additional': 'more',
  'assist': 'help', 'assistance': 'help', 'subsequently': 'then', 'functionality': 'function', 'leverage': 'use',
  'facilitate': 'help', 'implement': 'make', 'endeavor': 'try', 'attempt': 'try', 'obtain': 'get',
  'require': 'need', 'sufficient': 'enough', 'terminate': 'stop', 'initiate': 'start', 'modify': 'change',
  'modification': 'change', 'indicate': 'show', 'demonstrate': 'show', 'purchase': 'buy', 'regarding': 'about',
  'with regard to': 'about', 'in the event that': 'if', 'due to the fact that': 'because', 'a number of': 'some',
  'at this point in time': 'now', 'in addition': 'also', 'however': 'but', 'therefore': 'so', 'thus': 'so',
  'perform': 'do', 'accomplish': 'do', 'acquire': 'get', 'adequate': 'enough', 'anticipate': 'expect',
  'consequently': 'so', 'currently': 'now', 'eliminate': 'remove', 'establish': 'make', 'finalize': 'finish',
  'necessitate': 'need', 'optimize': 'make better', 'permit': 'let', 'possess': 'have', 'relocate': 'move',
  'remainder': 'rest', 'retain': 'keep', 'robust': 'strong', 'seamless': 'smooth', 'streamline': 'make simpler',
  'transmit': 'send', 'whilst': 'while', 'via': 'through', 'e.g.': 'for example', 'i.e.': 'that is',
  'etc.': 'and other items', 'deep dive': 'close study', 'out of the box': 'by default',
};

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const VERBISH = /^[a-z]+$/;
const wordRes = Object.entries(REPLACEMENTS).map(([k, v]) => {
  let body = esc(k);
  if (VERBISH.test(k)) {
    const stem = k.endsWith('e') ? esc(k.slice(0, -1)) : null;
    body = `(?:${esc(k)}(?:s|es|d|ed|ing)?${stem ? `|${stem}ing` : ''})`;
  }
  return { k, v, re: new RegExp(`(?<![\\p{L}])${body}(?![\\p{L}])`, 'iu') };
});
const CODE = /`|--[a-z]|\b[\w-]+\.(tsx?|jsx?|mjs|cjs|json|md|css|html|py|ya?ml|sql|sh)\b|\b[\w.-]+\/[\w.-]+|\b[a-z]+[A-Z]\w*\b/;
const PASSIVE = /\b(is|are|was|were|be|been|being)\s+\w+(ed|en)\b/i;
const ING_NOUN = /\b(the|a|an|of|for)\s+\w+ing\b/i;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

export const sentencesOf = (item) => item.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);

export function steCheck(sections) {
  const errors = [];
  const warnings = [];
  for (const [section, items] of Object.entries(sections)) {
    let count = 0;
    (items ?? []).forEach((item, index) => {
      for (const s of sentencesOf(String(item))) {
        count++;
        const n = (s.match(WORD) ?? []).length;
        if (n > STE_MAX_WORDS) errors.push({ section, index, rule: 'long-sentence', detail: `${n} words; the limit is ${STE_MAX_WORDS}: "${s}"` });
        for (const { k, v, re } of wordRes) if (re.test(s)) errors.push({ section, index, rule: 'word', detail: `${k} → ${v}: "${s}"` });
        if (CODE.test(s)) errors.push({ section, index, rule: 'code', detail: `no file names, paths, flags or code on the owner page: "${s}"` });
        if (PASSIVE.test(s)) warnings.push({ section, index, rule: 'passive', detail: `possible passive voice: "${s}"` });
        if (ING_NOUN.test(s)) warnings.push({ section, index, rule: 'ing-noun', detail: `possible "-ing" word used as a noun: "${s}"` });
      }
    });
    if (count > STE_MAX_SENTENCES) errors.push({ section, index: -1, rule: 'paragraph', detail: `${count} sentences; the limit is ${STE_MAX_SENTENCES}` });
  }
  return { errors, warnings };
}

export const humanSections = (h) => ({ title: [h.title ?? ''], did: h.did, why: h.why, result: h.result, decisions: h.decisions });
