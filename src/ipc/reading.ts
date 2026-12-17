/**
 * Typed calls of the reading progress and coverage (`commands/reading.rs`, FEATURES A2): which
 * Bible chapters and work sections were read when (automatically by the readers, by hand, through
 * ticked reading plan days, or imported from Socinus Bible). Local to this device, in backups.
 * Part of the IPC layer; `api.ts` re-exports it.
 */
import { invoke } from './invoke';

/** A KJV chapter. */
export interface ChapterRef {
  book: number;
  chapter: number;
}

export interface CoverageQuery {
  /** Readings at or after this time (Unix ms); null = from the start. */
  from: number | null;
  /** Readings before this time; null = up to now. */
  to: number | null;
  /** Only readings in this edition; null = every edition combined. */
  version: string | null;
  /** Minutes east of UTC (calendar days of the streaks). */
  tzOffsetMin: number;
}

export interface ChapterStat {
  book: number;
  chapter: number;
  count: number;
  lastAt: number;
}

export interface WorkStat {
  work: string;
  lang: string;
  /** Distinct sections read. */
  sections: number;
  count: number;
  lastAt: number;
  /** Library id and title when this content package has the work. */
  workId: number | null;
  title: string | null;
}

export interface Coverage {
  chapters: ChapterStat[];
  works: WorkStat[];
  readings: number;
  activeDays: number;
  streak: { current: number; longest: number };
  editions: string[];
  /** Readings stored in all periods. */
  total: number;
  /** Reading progress records of the phone in the sync mirror (offered for import). */
  synced: number;
}

export interface ReadingImport {
  added: number;
  known: number;
  skipped: number;
}

/** A ticked reading plan day with the whole chapters it reads. */
export interface PlanDayChapters {
  planId: string;
  day: number;
  chapters: ChapterRef[];
}

/** Bounds of `user::reading` (Rust refuses more). */
export const READING_LIMITS = {
  /** Chapters per mark/unmark action (the whole Bible). */
  mark: 1189,
  planDays: 5000,
  planDayChapters: 200,
} as const;

export const readingApi = {
  coverage: (query: CoverageQuery) => invoke<Coverage>('reading_coverage', { query }),
  /** Marks chapters as read now (one undo step). */
  mark: (chapters: ChapterRef[], version: string | null) => invoke<number>('reading_mark', { chapters, version }),
  /** Removes every reading of the chapters (one undo step). */
  unmark: (chapters: ChapterRef[]) => invoke<number>('reading_unmark', { chapters }),
  /** Automatic mark of the Bible reader (not undoable; once per chapter in 12 hours). */
  auto: (book: number, chapter: number, version: string | null) => invoke<boolean>('reading_auto', { book, chapter, version }),
  /** Automatic mark of the work reader. */
  sectionAuto: (workId: number, sectionId: number) => invoke<boolean>('reading_section_auto', { workId, sectionId }),
  unmarkWork: (work: string, lang: string) => invoke<number>('reading_work_unmark', { work, lang }),
  /** Counts ticked reading plan days (once). */
  countPlans: (days: PlanDayChapters[]) => invoke<number>('reading_count_plans', { days }),
  /** Imports the phone's reading progress from the sync mirror. */
  importSynced: () => invoke<ReadingImport>('reading_import_synced'),
  /** Removes all reading progress (ask first). */
  reset: () => invoke<number>('reading_reset'),
};
