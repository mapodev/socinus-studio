/**
 * Chapters of reading plan days for the reading progress (FEATURES A2): a plan day counts the
 * chapters it reads to their end; a long chapter split between days counts on the day that
 * finishes it. Its own small module: the plans panel and the "Today" strip of the start page pass
 * these chapters along when a day is ticked, without pulling the coverage model into their chunks.
 */
import { chapterCount, kjvVerseCount } from '../../core/bibleref';
import { READING_LIMITS, type ChapterRef } from '../../ipc/api';
import type { PlanDay } from '../plans/plans';

/** Chapters a plan reading finishes: every chapter it reads to its last verse. */
export function chaptersOfReading([from, to]: [number, number]): ChapterRef[] {
  const book = Math.floor(from / 1_000_000);
  const first = Math.floor(from / 1000) % 1000;
  const last = Math.floor(to / 1000) % 1000;
  const out: ChapterRef[] = [];
  for (let c = Math.max(1, first); c <= last; c += 1) {
    if (c === last) {
      const verse = to % 1000;
      const count = kjvVerseCount(book, c);
      if (count === undefined || verse < count) continue;
    }
    if (c <= chapterCount(book)) out.push({ book, chapter: c });
  }
  return out;
}

/** Chapters a plan day finishes (at most `READING_LIMITS.planDayChapters`). */
export function chaptersOfDay(day: Pick<PlanDay, 'readings'>): ChapterRef[] {
  const seen = new Set<number>();
  const out: ChapterRef[] = [];
  for (const r of day.readings) {
    for (const c of chaptersOfReading(r)) {
      const k = c.book * 1000 + c.chapter;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(c);
      }
    }
  }
  return out.slice(0, READING_LIMITS.planDayChapters);
}
