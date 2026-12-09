/**
 * Memory verses (src-tauri/src/commands/memory.rs, V030-PLAN F5). Part of the IPC layer; panels
 * call `memoryApi`. Every mutation is undoable (area `memory`); grades of a session coalesce.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Anchor } from './api';

/** A memory verse with its SM-2 state (`user::memory::MemoryVerse`). */
export interface MemoryVerse {
  id: number;
  /** Edition code. */
  version: string;
  canonFrom: number;
  canonTo: number;
  /** Deck name; empty = no deck. */
  deck: string;
  ease: number;
  interval: number;
  reps: number;
  lapses: number;
  /** Calendar day the verse is due (days since 1970-01-01). */
  dueDay: number;
  /** Calendar day of the last review; null = never practised (new). */
  lastDay: number | null;
  lastGrade: number | null;
  createdAt: number;
  updatedAt: number;
}

/** The state after a review, as `sm2.review` computes it. */
export interface MemoryReview {
  ease: number;
  interval: number;
  reps: number;
  lapses: number;
  dueDay: number;
  lastDay: number;
  lastGrade: number;
}

export const memoryApi = {
  list: (deck?: string | null) => invoke<MemoryVerse[]>('memory_list', { deck: deck ?? null }),
  due: (day: number, deck?: string | null) => invoke<MemoryVerse[]>('memory_due', { day, deck: deck ?? null }),
  add: (anchor: Anchor, version: string, deck: string, day: number) => invoke<MemoryVerse>('memory_add', { anchor, version, deck, day }),
  remove: (ids: number[]) => invoke<number>('memory_remove', { ids }),
  /** `session`: the session's coalescing key `practice:memory:<session start>` (one undo step). */
  grade: (id: number, review: MemoryReview, session: string) => invoke<MemoryVerse>('memory_grade', { id, review, session }),
  reset: (deck: string | null, day: number) => invoke<number>('memory_reset', { deck, day }),
};
