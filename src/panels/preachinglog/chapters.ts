/**
 * Outputs of a stream or presentation session (A4): YouTube chapter lines, a description text
 * (show notes) and the verse-list name. Pure: no React, no IPC.
 *
 * YouTube's chapter rules: the first timestamp is 00:00, at least three timestamps, each chapter
 * at least 10 seconds long. Consecutive repeats of the same passage or slide are one chapter.
 */
import { formatReference, type DisplayLang } from '../../core/bibleref';
import type { UiLang } from '../../app/i18n';
import type { CanonSpan, PreachingMark } from '../../ipc/api';

/** Shortest chapter YouTube accepts (seconds). */
export const MIN_CHAPTER_S = 10;
/** Fewest timestamps for YouTube to show chapters. */
export const MIN_CHAPTERS = 3;
/** Longest chapter title (YouTube cuts long ones anyway). */
export const MAX_CHAPTER_TITLE = 100;

const LOCALE: Record<UiLang, string> = { de: 'de-DE', en: 'en-GB', pl: 'pl-PL' };

export interface Chapter {
  offsetS: number;
  title: string;
}

/** "Johannes 3,16" / "John 3:16" / "Ewangelia według św. Jana 3,16"; ranges with an en dash. */
export function passageLabel(span: CanonSpan, lang: UiLang): string {
  try {
    return formatReference(span[0], span[1], lang as DisplayLang, 'long').replace(/(\d)-(\d)/g, '$1–$2');
  } catch {
    return '';
  }
}

/** `HH:MM:SS`; hours keep counting past 99. */
export function timestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

function markTitle(m: PreachingMark, lang: UiLang): string {
  const title = m.range ? passageLabel(m.range, lang) : m.label.trim();
  const clean = title.replace(/\s+/g, ' ').trim();
  return clean.length > MAX_CHAPTER_TITLE ? `${clean.slice(0, MAX_CHAPTER_TITLE - 1).trimEnd()}…` : clean;
}

/**
 * The chapters of a session:
 * - marks in time order, consecutive repeats dropped;
 * - a chapter starting less than `MIN_CHAPTER_S` after the one before replaces it (the later
 *   passage is what stayed on screen) and keeps its start; this also puts a mark of the first
 *   seconds at 00:00;
 * - the first chapter starts at 00:00 — before a later first mark comes `intro`;
 * - with `durationS`, a last chapter shorter than `MIN_CHAPTER_S` is dropped.
 */
export function chapters(marks: readonly PreachingMark[], lang: UiLang, intro: string, durationS?: number): Chapter[] {
  const sorted = marks
    .map((m, i) => ({ m, i }))
    .sort((a, b) => a.m.offsetS - b.m.offsetS || a.i - b.i)
    .map(({ m }) => ({ offsetS: Math.max(0, Math.floor(m.offsetS)), title: markTitle(m, lang) }))
    .filter((c) => c.title !== '');
  if (sorted.length === 0) return [];
  const out: Chapter[] = [];
  if (sorted[0]!.offsetS > 0) out.push({ offsetS: 0, title: intro });
  for (const c of sorted) {
    const last = out[out.length - 1];
    if (last && last.title === c.title) continue;
    if (last && c.offsetS - last.offsetS < MIN_CHAPTER_S) {
      last.title = c.title;
      const before = out[out.length - 2];
      if (before && before.title === last.title) out.pop();
      continue;
    }
    out.push({ ...c });
  }
  if (durationS !== undefined && out.length > 1 && durationS - out[out.length - 1]!.offsetS < MIN_CHAPTER_S) out.pop();
  return out;
}

/** "00:12:34 Johannes 3,16", one line per chapter. */
export function chapterLines(list: readonly Chapter[]): string {
  return list.map((c) => `${timestamp(c.offsetS)} ${c.title}`).join('\n');
}

export function dateLabel(ms: number, lang: UiLang): string {
  return new Intl.DateTimeFormat(LOCALE[lang], { day: 'numeric', month: 'numeric', year: 'numeric' }).format(new Date(ms));
}

export function longDateLabel(ms: number, lang: UiLang): string {
  return new Intl.DateTimeFormat(LOCALE[lang], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(ms));
}

export interface DescriptionInput {
  title: string;
  place: string;
  heldAt: number;
  passages: readonly CanonSpan[];
  chapters: readonly Chapter[];
}

export interface DescriptionLabels {
  /** "Bible passages" */
  passages: string;
  /** "Chapters" */
  chapters: string;
}

/**
 * The description text: title, date and place, the passages with their full references, and the
 * chapter lines (only with at least `MIN_CHAPTERS`, otherwise YouTube ignores them). References
 * only (the app has no public website link builder; `socinusstudio://` links open only in Studio).
 */
export function description(d: DescriptionInput, lang: UiLang, labels: DescriptionLabels): string {
  const parts: string[] = [];
  const head = [d.title.trim(), [longDateLabel(d.heldAt, lang), d.place.trim()].filter(Boolean).join(' · ')].filter(Boolean);
  parts.push(head.join('\n'));
  const refs = d.passages.map((p) => passageLabel(p, lang)).filter(Boolean);
  if (refs.length > 0) parts.push(`${labels.passages}:\n${refs.map((r) => `• ${r}`).join('\n')}`);
  if (d.chapters.length >= MIN_CHAPTERS) parts.push(`${labels.chapters}:\n${chapterLines(d.chapters)}`);
  return parts.join('\n\n');
}
