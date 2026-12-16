/**
 * Verses for the lower third: from a cue ("Show on stream" in the reader) or a typed passage
 * (verse box). Long verses are split exactly like slides (`verseSlides`, `MAX_SLIDE_CHARS`) and
 * paged. Bible text of every edition is free (ADR 0010), so no guard charge; the lower third always
 * shows reference and edition.
 */
import { api, type LiveCue, type VersionInfo } from '../ipc/api';
import { fromCanonId } from '../core/bibleref/canon';
import { chaptersOf, verseSlides, versesInRange, type PassageInput, type PassageRange } from '../panels/slides/deck';
import { refLang } from '../panels/slides/build';
import type { LowerThird } from './overlay';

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

/** A lower-third page with the canon ids of its verse (for the session log, A4; never sent to the engine). */
export interface LivePage extends LowerThird {
  canonIds: number[];
}

/** Lower-third pages of a passage: one per verse, long verses in parts. */
export function lowerThirdPages(p: PassageInput): LivePage[] {
  return verseSlides(p).map((s) => ({ reference: s.reference, text: s.text, edition: s.edition, canonIds: s.source.canonIds }));
}

/** The lower third the engine paints (without the canon ids). */
export function lowerThirdOf(page: LivePage): LowerThird {
  return { reference: page.reference, text: page.text, edition: page.edition };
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
