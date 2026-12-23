/**
 * Verses and cards of the Bible layers (package E): from a cue ("Show on stream" in the reader), a
 * typed passage (verse box) or the run sheet. Long verses are split exactly like slides
 * (`verseSlides`, `MAX_SLIDE_CHARS`) and paged. Only free editions go on air (`isFreeEdition`):
 * Bible text of those is free (ADR 0010), so no guard charge; every layer shows reference and
 * edition. Imported modules may be under copyright and are not offered. Pure apart from the
 * chapter reads (`api.getChapter`) and the history in `localStorage`.
 */
import { api, type LiveCue, type VersionInfo } from '../ipc/api';
import { fromCanonId } from '../core/bibleref/canon';
import { chaptersOf, formatRange, rangeFromCanon, verseSlides, versesInRange, type PassageInput, type PassageRange } from '../panels/slides/deck';
import { refLang } from '../panels/slides/build';
import type { LowerThird } from './overlay';

/**
 * Whether an edition may go on stream: the free Bible editions of the app's packages (`bible.szdb`,
 * `bibles.szdb`, the LXX files and RNT1630). Modules the user imported are left out: their licence
 * is unknown. Protected works never appear in the version list at all.
 */
export function isFreeEdition(v: Pick<VersionInfo, 'module' | 'protected'>): boolean {
  return !v.module && !v.protected;
}

/** Contiguous runs of canon ids within one book → passage ranges. */
export function cueRanges(canonIds: readonly number[]): PassageRange[] {
  const ids = [...new Set(canonIds)].sort((a, b) => a - b);
  const out: PassageRange[] = [];
  for (const id of ids) {
    let ref;
    try {
      ref = fromCanonId(id);
    } catch {
      continue;
    }
    const last = out[out.length - 1];
    if (last && last.book === ref.book && last.chapterTo === ref.chapter && last.verseTo + 1 === ref.verse) {
      last.verseTo = ref.verse;
    } else {
      out.push({ book: ref.book, chapterFrom: ref.chapter, verseFrom: ref.verse, chapterTo: ref.chapter, verseTo: ref.verse });
    }
  }
  return out;
}

/** Ranges as canon id pairs, the form the run sheet saves (`RunVerse.ranges`). */
export function canonPairs(ranges: readonly PassageRange[]): [number, number][] {
  return ranges.map((r) => [r.book * 1_000_000 + r.chapterFrom * 1000 + r.verseFrom, r.book * 1_000_000 + r.chapterTo * 1000 + Math.min(999, r.verseTo)]);
}

/** Canon id pairs back to ranges (pairs that are no canon ids are left out). */
export function rangesOfPairs(pairs: readonly (readonly [number, number])[]): PassageRange[] {
  const out: PassageRange[] = [];
  for (const [from, to] of pairs) {
    try {
      out.push(rangeFromCanon(from, to));
    } catch {
      // not a canon id
    }
  }
  return out;
}

/** Short label of a passage („Joh 3,16-18; Röm 8,28“) in the reference language of an edition. */
export function passageLabel(ranges: readonly PassageRange[], edition: Pick<VersionInfo, 'lang'> | undefined): string {
  return ranges.map((r) => formatRange(r, refLang(edition), 'short')).join('; ');
}

/** Where a page's verse is in its edition (local numbering, as `getChapter` takes it). */
export interface VerseAt {
  book: number;
  chapter: number;
  verse: number;
}

/**
 * A page of a verse layer: one verse, or one part of a long verse. The canon ids are for the
 * session log (A4) and `at` for stepping to the next verse; neither is painted.
 */
export interface LivePage extends LowerThird {
  canonIds: number[];
  at: VerseAt;
  /** Part of a split verse (1-based), null when the verse fits on one page. */
  part: { index: number; count: number } | null;
}

/** Pages of a passage: one per verse, long verses in parts. */
export function lowerThirdPages(p: PassageInput): LivePage[] {
  return verseSlides(p).map((s) => ({
    reference: s.reference,
    text: s.text,
    edition: s.edition,
    canonIds: s.source.canonIds,
    at: { book: s.source.book, chapter: s.source.chapter, verse: s.source.verse },
    part: s.part,
  }));
}

/** Reference of a page with its part („Joh 3,16 (1/2)“). */
export function pageReference(page: Pick<LivePage, 'reference' | 'part'>): string {
  return page.part ? `${page.reference} (${page.part.index}/${page.part.count})` : page.reference;
}

/** The lower third of a page (without canon ids). */
export function lowerThirdOf(page: LivePage): LowerThird {
  return { reference: pageReference(page), text: page.text, edition: page.edition };
}

/** Loads the verses of `ranges` in `edition` (one chapter per call) and pages them. */
export async function loadPages(ranges: readonly PassageRange[], edition: VersionInfo): Promise<LivePage[]> {
  const pages: LivePage[] = [];
  for (const range of ranges) {
    const rows = (await Promise.all(chaptersOf(range).map((c) => api.getChapter(edition.code, range.book, c)))).flat();
    const verses = versesInRange(
      rows.map((r) => ({ chapter: r.chapter, verse: r.verse, canonId: r.canonId, text: r.text })),
      range,
    );
    if (verses.length === 0) continue;
    pages.push(...lowerThirdPages({ range, lang: refLang(edition), version: edition.code, edition: edition.title, protected: edition.protected, verses }));
  }
  return pages;
}

/** Pages of a cue from a workspace window; `null` when its edition is not installed. */
export async function cuePages(cue: LiveCue, editions: readonly VersionInfo[]): Promise<{ edition: VersionInfo; pages: LivePage[] } | null> {
  const edition = editions.find((v) => v.code === cue.version);
  if (!edition) return null;
  return { edition, pages: await loadPages(cueRanges(cue.canonIds), edition) };
}

/**
 * The verse before (−1) or after (+1) `at` in `edition`, as a one-verse range: within its
 * chapter, else the first verse of the next or the last of the previous chapter of the same
 * book. Null at the start or end of the book (or when the edition has no such chapter).
 */
export async function neighbourVerse(edition: VersionInfo, at: VerseAt, delta: 1 | -1): Promise<PassageRange | null> {
  const verses = async (chapter: number) => {
    if (chapter < 1) return [];
    const rows = await api.getChapter(edition.code, at.book, chapter).catch(() => []);
    return rows.filter((r) => r.verse > 0 && r.text.trim() !== '').sort((a, b) => a.verse - b.verse);
  };
  const here = await verses(at.chapter);
  let next = delta > 0 ? here.find((r) => r.verse > at.verse) : here.filter((r) => r.verse < at.verse).at(-1);
  if (!next) {
    const other = await verses(at.chapter + delta);
    next = delta > 0 ? other[0] : other.at(-1);
  }
  if (!next) return null;
  return { book: at.book, chapterFrom: next.chapter, verseFrom: next.verse, chapterTo: next.chapter, verseTo: next.verse };
}

/** How long auto paging shows a page: about 16 characters a second, within 4–20 s. */
export function readingMs(text: string): number {
  return Math.min(20_000, Math.max(4000, Math.round(Array.from(text).length * 62)));
}

// ---------------------------------------------------------------------------------------------
// Quiz cards.

/** A quiz card of the Live Studio on air: question, options, the right one, and whether it is shown. */
export interface StudioQuiz {
  question: string;
  options: string[];
  answer: number;
  revealed: boolean;
}

/** Words of a quiz card in the UI language. */
export interface QuizLabels {
  /** „Antwort“ */
  answer: string;
  /** „Bibelquiz“ */
  quiz: string;
}

/** Option letter: A, B, C … */
export const optionLetter = (i: number): string => String.fromCharCode(65 + i);

/**
 * A quiz card as a lower third, for a scene without a quiz layer: question above, options as
 * the text; revealed, the right answer instead of the options.
 */
export function quizLowerThird(q: StudioQuiz, l: QuizLabels): LowerThird {
  const right = q.options[q.answer];
  if (q.revealed && right !== undefined) return { reference: q.question, text: `${l.answer}: ${optionLetter(q.answer)}) ${right}`, edition: l.quiz };
  return { reference: q.question, text: q.options.map((o, i) => `${optionLetter(i)}) ${o}`).join('   '), edition: l.quiz };
}

/** Longest texts of a quiz card (the overlay shows at most three lines of text anyway). */
const QUIZ_CARD_MAX = { reference: 160, text: 1200, edition: 160 } as const;

/**
 * The lower third of a Bible quiz sent by a workspace window (`LIVE_QUIZ`), checked: three strings,
 * shortened; anything else (and null) takes the card off.
 */
export function quizCardOf(payload: unknown): LowerThird | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null);
  const reference = str(p.reference, QUIZ_CARD_MAX.reference);
  const text = str(p.text, QUIZ_CARD_MAX.text);
  const edition = str(p.edition, QUIZ_CARD_MAX.edition);
  if (reference === null || text === null || edition === null || (!reference.trim() && !text.trim())) return null;
  return { reference, text, edition };
}

// ---------------------------------------------------------------------------------------------
// Recent verses (references only, in local storage; a full backup takes them along).

export interface RecentVerse {
  ranges: [number, number][];
  edition: string;
  label: string;
}

export const HISTORY_KEY = 'sozzini.live.recentVerses';
/** The key of builds before 1.0.0, outside the app's namespace: its value is taken over once. */
const OLD_HISTORY_KEY = 'socinus.live.recentVerses';
export const MAX_HISTORY = 12;

/** `list` with `entry` first (an earlier entry of the same passage and edition goes), at most `MAX_HISTORY`. */
export function withRecent(list: readonly RecentVerse[], entry: RecentVerse): RecentVerse[] {
  const key = (e: RecentVerse) => `${e.edition}|${JSON.stringify(e.ranges)}`;
  return [entry, ...list.filter((e) => key(e) !== key(entry))].slice(0, MAX_HISTORY);
}

type RecentStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The saved list, moved from the old key to the new one when only that has it. */
function savedRecent(storage: RecentStorage): string | null {
  const saved = storage.getItem(HISTORY_KEY);
  const old = storage.getItem(OLD_HISTORY_KEY);
  if (old === null) return saved;
  try {
    if (saved === null) storage.setItem(HISTORY_KEY, old);
    storage.removeItem(OLD_HISTORY_KEY);
  } catch {
    // Full storage: the old key stays and is read again next time.
  }
  return saved ?? old;
}

/** The recent verses saved on this computer (broken entries are left out). */
export function loadRecent(storage: RecentStorage | null = safeStorage()): RecentVerse[] {
  try {
    const raw: unknown = JSON.parse((storage && savedRecent(storage)) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((e): e is RecentVerse => {
        const r = e as Partial<RecentVerse> | null;
        return (
          !!r &&
          typeof r.edition === 'string' &&
          typeof r.label === 'string' &&
          Array.isArray(r.ranges) &&
          r.ranges.every((x) => Array.isArray(x) && x.length === 2 && x.every((n) => Number.isInteger(n)))
        );
      })
      .slice(0, MAX_HISTORY)
      .map((e) => ({ ranges: e.ranges.map(([a, b]) => [a, b] as [number, number]), edition: e.edition.slice(0, 40), label: e.label.slice(0, 200) }));
  } catch {
    return [];
  }
}

export function saveRecent(list: readonly RecentVerse[], storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, MAX_HISTORY)));
  } catch {
    // Full or unavailable storage: the history lives for this session only.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
