/**
 * Lookup resolver of the quick-lookup popup (FEATURES N44): what a typed line means. Pure, no I/O.
 *
 * - Strong numbers: `G26`, `h 430`, `G0026`.
 * - References in DE/EN/PL (`Joh 3,16`, `John 3:16`, `J 3,16`, `1 Kor 13`, `Rz 8,28`), several
 *   candidates when the book is ambiguous (`ph 1 1`), lists enclosed in one range.
 * - Passages by name (`Bergpredigt`, `Prodigal son`).
 * - Anything else of letters is a word: lexicon gloss and verse hits.
 *
 * The first candidate is the one Enter acts on; the popup lets the user move to the others.
 */
import { formatReference, type DisplayLang } from '../core/bibleref';
import { foldKey, parseReferenceHits, findPericopes, type QueryHit } from '../core/bibleref/query';
import { PERICOPES } from '../core/bibleref/pericopes';
import { BREAK, styledText } from '../panels/lexicon/lexiconMarkup';
import type { UiLang } from '../app/i18n';
import type { Testament } from '../ipc/api';
import type { QuickTarget } from '../ipc/quick';

export type QuickCandidate =
  | { kind: 'passage'; from: number; to: number; label: string; pericope?: string }
  | { kind: 'strong'; testament: Testament; number: number; label: string }
  | { kind: 'word'; text: string; label: string };

/** Longest word looked up (matches the Rust side). */
export const MAX_WORD_CHARS = 80;
const MAX_CANDIDATES = 6;

/** `G26` / `H430` → Strong number; else null. */
export function parseStrongNumber(input: string): { testament: Testament; number: number } | null {
  const m = /^\s*([GHgh])\s?0*(\d{1,5})\s*$/.exec(input);
  if (!m) return null;
  const number = Number(m[2]);
  if (number < 1) return null;
  return { testament: m[1]!.toUpperCase() === 'H' ? 'OT' : 'NT', number };
}

/** Reference style of the UI language (Polish with its own short forms, "J 3,16"). */
export function refLang(lang: UiLang): DisplayLang {
  return lang;
}

/** "Joh 3,16" / "John 3:16" for a canon range. */
export function passageLabel(from: number, to: number, lang: UiLang): string {
  return formatReference(from, to, refLang(lang), 'short');
}

/** A line that can be a word lookup: letters (any script), spaces, apostrophes and hyphens. */
export function isWordQuery(input: string): boolean {
  const t = input.trim();
  return t.length >= 2 && t.length <= MAX_WORD_CHARS && /^[\p{L}\p{M}][\p{L}\p{M}' -]*$/u.test(t);
}

/** Exact name of a bundled passage ("Bergpredigt", "sermon on the mount"). */
function isPericopeName(input: string): boolean {
  const q = foldKey(input);
  return PERICOPES.some((p) => [...p.names.de, ...p.names.en, ...p.names.pl].some((n) => foldKey(n) === q));
}

function passageOf(hit: QueryHit, lang: UiLang): QuickCandidate {
  const { canonFrom, canonTo } = hit.ref;
  const label = passageLabel(canonFrom, canonTo, lang);
  if (hit.kind === 'pericope' && hit.pericope != null) {
    const names = PERICOPES[hit.pericope]!.names;
    return { kind: 'passage', from: canonFrom, to: canonTo, label, pericope: names[lang][0] ?? names.en[0] };
  }
  return { kind: 'passage', from: canonFrom, to: canonTo, label };
}

/** Candidates for the typed line, best first (empty for an empty line). */
export function resolveQuick(input: string, lang: UiLang): QuickCandidate[] {
  const text = input.trim();
  if (!text) return [];
  const strong = parseStrongNumber(text);
  if (strong) {
    return [{ kind: 'strong', ...strong, label: `${strong.testament === 'OT' ? 'H' : 'G'}${strong.number}` }];
  }
  const references = parseReferenceHits(text, lang).map((h) => passageOf(h, lang));
  if (references.length > 0) return references.slice(0, MAX_CANDIDATES);
  const names = findPericopes(text, 3).map((h) => passageOf(h, lang));
  const word: QuickCandidate[] = isWordQuery(text) ? [{ kind: 'word', text, label: text }] : [];
  // A full passage name wins over the word; a partial one is offered after it.
  const ordered = isPericopeName(text) ? [...names, ...word] : [...word, ...names];
  return ordered.slice(0, MAX_CANDIDATES);
}

/** The workspace target of a candidate (⌘/Ctrl+Enter). */
export function targetOf(c: QuickCandidate): QuickTarget {
  switch (c.kind) {
    case 'passage':
      return { kind: 'passage', from: c.from, to: c.to };
    case 'strong':
      return { kind: 'strong', testament: c.testament, number: c.number };
    case 'word':
      return { kind: 'word', text: c.text };
  }
}

/** A candidate for a target of the tray model (empty popup: verse of the day, recent passages). */
export function candidateOfTarget(target: QuickTarget, label: string): QuickCandidate | null {
  switch (target.kind) {
    case 'passage':
      return { kind: 'passage', from: target.from, to: target.to, label };
    case 'strong':
      return { kind: 'strong', testament: target.testament, number: target.number, label };
    case 'word':
      return { kind: 'word', text: target.text, label };
    default:
      return null;
  }
}

export interface DefRun {
  text: string;
  bold: boolean;
  italic: boolean;
}

/**
 * The start of a lexicon definition (HTML subset of the lexicon) as styled runs of at most `max`
 * visible characters, cut at a word and ended with "…"; line breaks become spaces.
 */
export function definitionPreview(html: string, max = 420): DefRun[] {
  const out: DefRun[] = [];
  let used = 0;
  for (const r of styledText(html)) {
    const text = r.text === BREAK ? ' ' : r.text.replace(/\s+/g, ' ');
    if (used + text.length <= max) {
      out.push({ ...r, text });
      used += text.length;
      continue;
    }
    let cut = text.slice(0, Math.max(0, max - used));
    const space = cut.lastIndexOf(' ');
    if (space > 0) cut = cut.slice(0, space);
    out.push({ ...r, text: `${cut.trimEnd()}…` });
    break;
  }
  return out;
}
