/**
 * Model of the grammar search builder (V040-ACCORDANCE #1): word slots (lemma/Strong number and
 * morphology values), links between them, and a short text form for power users:
 *
 *   [article] +0 agree [G2316 dative]        article directly followed by θεός in the dative, agreeing
 *   [H1254 qal perfect] ~3 [H430]            qal perfect of ברא within 3 words of אלהים
 *   [lemma=λόγος] & [verb aorist participle] both anywhere in the verse
 *
 * Slot terms: `G123`/`H123` (Strong), `lemma=…` or a word in Greek/Hebrew letters, `dim=value`
 * (several values with `|`), or a bare value/abbreviation (`dative`, `dat`, `aor`, `3p`, `qal`) that
 * names exactly one dimension in the searched testament. Links: `+n` followed within n words
 * (`+` = directly), `~n` within n words either order, `&` anywhere in the verse; `agree` after a
 * link asks for the same case, number and gender. Pure functions, no I/O.
 */
import type { GrammarDim, GrammarLink, GrammarQueryDto, GrammarSlotDto, GrammarTestament } from '../../../ipc/grammar';

export const DIMS: readonly GrammarDim[] = ['pos', 'stem', 'form', 'tense', 'voice', 'mood', 'case', 'number', 'gender', 'person', 'state'];
export const MAX_SLOTS = 6;
export const MAX_DISTANCE = 50;

export interface Slot {
  /** Strong numbers (any of them); `lemmaLabel` is the lexicon lemma for display. */
  strongs: number[];
  lemmaLabel?: string;
  /** Lemma typed in Greek/Hebrew letters (resolved by the backend). */
  lemma?: string;
  morph: Partial<Record<GrammarDim, string[]>>;
}

export interface GrammarState {
  testament: GrammarTestament;
  slots: Slot[];
  links: GrammarLink[];
}

export const emptySlot = (): Slot => ({ strongs: [], morph: {} });
export const defaultLink = (): GrammarLink => ({ kind: 'followed', distance: 0, agree: false });

export function slotIsEmpty(s: Slot): boolean {
  return s.strongs.length === 0 && !s.lemma?.trim() && !Object.values(s.morph).some((v) => v && v.length > 0);
}

/** The query for the backend; empty slots are left out (with their links). */
export function toDto(state: GrammarState, basis: GrammarQueryDto['basis'], ranges: [number, number][]): GrammarQueryDto | null {
  const slots: GrammarSlotDto[] = [];
  const links: GrammarLink[] = [];
  state.slots.forEach((s, i) => {
    if (slotIsEmpty(s)) return;
    if (slots.length > 0) links.push(state.links[i - 1] ?? defaultLink());
    const morph: GrammarSlotDto['morph'] = {};
    for (const d of DIMS) {
      const v = s.morph[d]?.filter(Boolean);
      if (v && v.length > 0) morph[d] = v;
    }
    slots.push({ strongs: s.strongs, ...(s.lemma?.trim() ? { lemma: s.lemma.trim() } : {}), morph });
  });
  if (slots.length === 0) return null;
  return { testament: state.testament, basis: state.testament === 'NT' ? basis : 'all', slots, links, ranges };
}

/** Abbreviations of the text form → full value. */
export const ABBREVIATIONS: Readonly<Record<string, string>> = {
  nom: 'nominative', gen: 'genitive', dat: 'dative', acc: 'accusative', voc: 'vocative',
  sg: 'singular', pl: 'plural', du: 'dual',
  masc: 'masculine', fem: 'feminine', neut: 'neuter', m: 'masculine', f: 'feminine', n: 'neuter',
  pres: 'present', impf: 'imperfect', fut: 'future', aor: 'aorist', perf: 'perfect', plpf: 'pluperfect',
  act: 'active', mid: 'middle', pass: 'passive',
  ind: 'indicative', subj: 'subjunctive', opt: 'optative', impv: 'imperative', inf: 'infinitive', ptc: 'participle', part: 'participle',
  art: 'article', adj: 'adjective', adv: 'adverb', conj: 'conjunction', prep: 'preposition', prt: 'particle',
  abs: 'absolute', cstr: 'construct',
  '1p': '1', '2p': '2', '3p': '3',
};

/** Values each dimension can take in a testament (from the backend's facets). */
export type Vocabulary = Partial<Record<GrammarDim, readonly string[]>>;

/** Dimensions a bare value belongs to. */
function dimsOf(value: string, vocab: Vocabulary): GrammarDim[] {
  return DIMS.filter((d) => vocab[d]?.includes(value));
}

const STRONG = /^([GH])(\d{1,5})$/i;
/** Greek or Hebrew letters (with accents/points): a lemma. */
const ORIGINAL = /^[\p{Script=Greek}\p{Script=Hebrew}\p{M}]+$/u;
const LINK = /^([+~])(\d{0,2})$/;

export interface ParseResult {
  state: GrammarState | null;
  /** i18n key `grammar.text.<key>` and the offending token. */
  error: { key: string; token: string } | null;
}

function fail(key: string, token: string): ParseResult {
  return { state: null, error: { key, token } };
}

/**
 * Parses the text form. `vocab(testament)` lists the values per dimension (bare values must name
 * exactly one dimension there); `fallback` is the testament when no Strong number names one.
 */
export function parseGrammarText(text: string, vocab: (t: GrammarTestament) => Vocabulary, fallback: GrammarTestament): ParseResult {
  // Split into slot bodies and the link tokens between them.
  const parts: { slot?: string; link?: string[] }[] = [];
  let i = 0;
  let between: string[] = [];
  const src = text.trim();
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/u.test(ch)) {
      i++;
      continue;
    }
    if (ch === '[') {
      const end = src.indexOf(']', i);
      if (end < 0) return fail('unclosed', src.slice(i));
      if (parts.length > 0) parts.push({ link: between });
      else if (between.length > 0) return fail('linkFirst', between.join(' '));
      between = [];
      parts.push({ slot: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    let j = i;
    while (j < src.length && !/\s/u.test(src[j]!) && src[j] !== '[') j++;
    between.push(src.slice(i, j));
    i = j;
  }
  if (between.length > 0) return fail('linkLast', between.join(' '));
  const slotTexts = parts.filter((p) => p.slot != null).map((p) => p.slot!);
  if (slotTexts.length === 0) return fail('noSlot', src);
  if (slotTexts.length > MAX_SLOTS) return fail('tooMany', String(slotTexts.length));

  // Testament: from the Strong numbers, else the fallback.
  const prefixes = new Set([...src.matchAll(/(?:^|[\s[])([GH])\d{1,5}(?=[\s\]])/giu)].map((m) => m[1]!.toUpperCase()));
  if (prefixes.size > 1) return fail('mixed', [...prefixes].join('/'));
  const testament: GrammarTestament = prefixes.has('H') ? 'OT' : prefixes.has('G') ? 'NT' : fallback;
  const v = vocab(testament);

  const slots: Slot[] = [];
  for (const body of slotTexts) {
    const slot = emptySlot();
    for (const token of body.split(/\s+/u).filter(Boolean)) {
      const strong = STRONG.exec(token);
      if (strong) {
        slot.strongs.push(Number(strong[2]));
        continue;
      }
      const eq = token.indexOf('=');
      if (eq > 0) {
        const key = token.slice(0, eq).toLowerCase();
        const raw = token.slice(eq + 1);
        if (key === 'lemma') {
          slot.lemma = raw;
          continue;
        }
        if (!(DIMS as readonly string[]).includes(key)) return fail('dim', token);
        const dim = key as GrammarDim;
        const values = raw.split('|').map((x) => ABBREVIATIONS[x.toLowerCase()] ?? x.toLowerCase());
        if (values.some((x) => !v[dim]?.includes(x))) return fail('value', token);
        slot.morph[dim] = [...(slot.morph[dim] ?? []), ...values];
        continue;
      }
      if (ORIGINAL.test(token)) {
        slot.lemma = token;
        continue;
      }
      const value = ABBREVIATIONS[token.toLowerCase()] ?? token.toLowerCase();
      const dims = dimsOf(value, v);
      if (dims.length === 0) return fail('value', token);
      // Several dimensions (rare): part of speech wins, else the first in DIMS order.
      const dim = dims.includes('pos') ? 'pos' : dims[0]!;
      slot.morph[dim] = [...(slot.morph[dim] ?? []), value];
    }
    if (slotIsEmpty(slot)) return fail('emptySlot', `[${body}]`);
    slots.push(slot);
  }

  const links: GrammarLink[] = [];
  for (const p of parts) {
    if (!p.link) continue;
    const link = defaultLink();
    let kindSet = false;
    for (const tok of p.link) {
      const m = LINK.exec(tok);
      if (m && !kindSet) {
        link.kind = m[1] === '+' ? 'followed' : 'within';
        link.distance = Math.min(MAX_DISTANCE, m[2] ? Number(m[2]) : 0);
        kindSet = true;
      } else if (tok === '&' && !kindSet) {
        link.kind = 'any';
        kindSet = true;
      } else if (tok.toLowerCase() === 'agree') {
        link.agree = true;
      } else {
        return fail('link', tok);
      }
    }
    links.push(link);
  }
  return { state: { testament, slots, links }, error: null };
}

/** Text form of a builder state (inverse of `parseGrammarText` for the same vocabulary). */
export function grammarText(state: GrammarState, vocab: Vocabulary): string {
  const prefix = state.testament === 'OT' ? 'H' : 'G';
  const out: string[] = [];
  state.slots.forEach((s, i) => {
    if (slotIsEmpty(s)) return;
    if (out.length > 0) {
      const l = state.links[i - 1] ?? defaultLink();
      const op = l.kind === 'any' ? '&' : `${l.kind === 'followed' ? '+' : '~'}${l.distance}`;
      out.push(l.agree ? `${op} agree` : op);
    }
    const terms: string[] = s.strongs.map((n) => `${prefix}${n}`);
    if (s.lemma?.trim()) terms.push(ORIGINAL.test(s.lemma.trim()) ? s.lemma.trim() : `lemma=${s.lemma.trim()}`);
    for (const d of DIMS) {
      const vals = s.morph[d]?.filter(Boolean) ?? [];
      if (vals.length === 0) continue;
      const bare = vals.length === 1 && dimsOf(vals[0]!, vocab).length === 1 && !/^\d$/.test(vals[0]!);
      if (bare) terms.push(vals[0]!);
      else if (d === 'person' && vals.length === 1) terms.push(`${vals[0]}p`);
      else terms.push(`${d}=${vals.join('|')}`);
    }
    out.push(`[${terms.join(' ')}]`);
  });
  return out.join(' ');
}

/** Builder state for "Find this lemma (with the same form)" from a word of the reader. */
export function stateForWord(
  w: { testament: GrammarTestament; strong: number; lemma?: string | null },
  form: Partial<Record<GrammarDim, string>> | null,
): GrammarState {
  const slot: Slot = { strongs: [w.strong], ...(w.lemma ? { lemmaLabel: w.lemma } : {}), morph: {} };
  if (form) {
    for (const d of DIMS) {
      const v = form[d];
      if (v) slot.morph[d] = [v];
    }
  }
  return { testament: w.testament, slots: [slot], links: [] };
}
