/**
 * Speaking-time estimate of a sermon outline (FEATURES L64, sermon editor depth): words of what is
 * spoken (points, passage transitions, illustrations; notes to self are not spoken) at a speaking
 * rate, plus the read-aloud Bible passages (the sermon text and the chips of passage lines) by
 * their real length in the chosen edition. Per section (each main point with its sub-items; what
 * comes before the first one is the opening) and in total, against an optional target. Pure.
 */
import type { UiLang } from '../../app/i18n';
import type { CanonRange } from '../../app/docTitle';
import type { SermonDoc } from './model';

/**
 * Default speaking rate per UI language (words per minute). Preached speech is slower than
 * conversation; German and Polish words are longer than English ones, so fewer fit in a minute.
 */
export const DEFAULT_WPM: Record<UiLang, number> = { de: 115, en: 135, pl: 110 };

/** Within ±10 % of the target counts as on time. */
export const TARGET_TOLERANCE = 0.1;

/** Words of a text: whitespace-separated parts with a letter or digit (like the Rust count). */
export function countWords(text: string): number {
  let n = 0;
  for (const part of text.split(/\s+/u)) if (/[\p{L}\p{N}]/u.test(part)) n += 1;
  return n;
}

/** A whole chapter may end in verse 0 ("Röm 8" = 45008000–45008000): it ends in verse 999. */
export function rangeKey(r: CanonRange): string {
  const to = r.canonTo % 1000 === 0 ? r.canonTo + 999 : r.canonTo;
  return `${r.canonFrom}-${to}`;
}

/** The passages read aloud: the sermon text, then the chips of passage lines (each once). */
export function readAloudRanges(doc: SermonDoc): CanonRange[] {
  const out: CanonRange[] = [];
  const seen = new Set<string>();
  const add = (r: CanonRange) => {
    const k = rangeKey(r);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(r);
    }
  };
  if (doc.passage) add(doc.passage);
  for (const it of doc.items) if (it.kind === 'passage') it.refs.forEach(add);
  return out;
}

export interface SectionTime {
  /** Id of the main point; null for the opening (sermon text and lines before the first point). */
  id: string | null;
  /** Own words spoken. */
  words: number;
  /** Words of the read-aloud passages. */
  passageWords: number;
  /** Read-aloud passages whose length is not known (yet). */
  unknown: number;
  seconds: number;
}

export interface TimeEstimate {
  wpm: number;
  sections: SectionTime[];
  totalSeconds: number;
  /** Passages whose length is not known: the estimate is a lower bound. */
  unknown: number;
}

/** The speaking rate in effect: the document's own, else the default of the UI language. */
export function effectiveWpm(doc: Pick<SermonDoc, 'wpm'>, uiLang: UiLang): number {
  return doc.wpm ?? DEFAULT_WPM[uiLang];
}

/**
 * Estimate of `doc` at `wpm`; `passageWords` maps `rangeKey` to the passage's words in the
 * edition (null or missing: not known). A passage read twice in one section counts once.
 */
export function estimate(doc: SermonDoc, wpm: number, passageWords: ReadonlyMap<string, number | null>): TimeEstimate {
  const rate = Math.max(1, wpm);
  const sections: SectionTime[] = [];
  let current: SectionTime = { id: null, words: 0, passageWords: 0, unknown: 0, seconds: 0 };
  let read = new Set<string>();
  const readAloud = (r: CanonRange) => {
    const k = rangeKey(r);
    if (read.has(k)) return;
    read.add(k);
    const w = passageWords.get(k);
    if (w == null) current.unknown += 1;
    else current.passageWords += w;
  };
  if (doc.passage) readAloud(doc.passage);
  for (const it of doc.items) {
    if (it.kind === 'point' && it.level === 0) {
      sections.push(current);
      current = { id: it.id, words: 0, passageWords: 0, unknown: 0, seconds: 0 };
      read = new Set();
    }
    if (it.kind === 'note') continue;
    current.words += countWords(it.text);
    if (it.kind === 'passage') it.refs.forEach(readAloud);
  }
  sections.push(current);
  const out = sections.filter((s) => s.id !== null || s.words > 0 || s.passageWords > 0 || s.unknown > 0);
  for (const s of out) s.seconds = Math.round(((s.words + s.passageWords) / rate) * 60);
  return {
    wpm: rate,
    sections: out,
    totalSeconds: out.reduce((n, s) => n + s.seconds, 0),
    unknown: out.reduce((n, s) => n + s.unknown, 0),
  };
}

export type TargetStatus = 'under' | 'on' | 'over';

/** How the estimate compares with the target (null without one). */
export function targetStatus(totalSeconds: number, targetMin: number | undefined | null): TargetStatus | null {
  if (!targetMin) return null;
  const target = targetMin * 60;
  if (totalSeconds > target * (1 + TARGET_TOLERANCE)) return 'over';
  if (totalSeconds < target * (1 - TARGET_TOLERANCE)) return 'under';
  return 'on';
}

/** "4:05" (minutes:seconds) for a section; "1:02:05" past an hour. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Whole minutes, at least 1 for anything spoken ("≈ 24 min"). */
export function minutes(seconds: number): number {
  return seconds <= 0 ? 0 : Math.max(1, Math.round(seconds / 60));
}
