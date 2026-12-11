/**
 * Pure logic of the interpretation timeline (V040 feature 3): dates the Socinian voices by the
 * persons data (the works carry no year of writing) and groups the pre-Nicene citations by author.
 * No React, no IPC — tested in `model.test.ts`.
 */
import { PERSONS, TIMELINE } from '../persons/history';
import type { FatherCite, SocinianVoice } from '../../ipc/timeline';

/** How a voice is dated: year of the work, or the author's lifetime (death year as sort key). */
export type VoiceDate = { kind: 'work'; year: number } | { kind: 'life'; born: number | null; died: number } | { kind: 'none' };

const WORK_YEAR = new Map<string, number>();
for (const e of TIMELINE) for (const w of e.works) if (!WORK_YEAR.has(w)) WORK_YEAR.set(w, e.year);

/** Date of a voice: `work.year_orig`, else the first timeline event naming the work, else the life of its author. */
export function voiceDate(v: Pick<SocinianVoice, 'year' | 'slug'>): VoiceDate {
  if (v.year != null) return { kind: 'work', year: v.year };
  const y = WORK_YEAR.get(v.slug);
  if (y != null) return { kind: 'work', year: y };
  const authors = PERSONS.filter((p) => p.works.includes(v.slug) && p.died.year != null);
  // Works with several authors (Racovian Catechism) are dated by the latest death.
  const p = authors.sort((a, b) => (b.died.year ?? 0) - (a.died.year ?? 0))[0];
  return p ? { kind: 'life', born: p.born.year, died: p.died.year! } : { kind: 'none' };
}

const sortKey = (d: VoiceDate) => (d.kind === 'work' ? d.year : d.kind === 'life' ? d.died : Number.POSITIVE_INFINITY);

/** Voices oldest first; undated last; ties keep the server's rank order. */
export function datedVoices<V extends Pick<SocinianVoice, 'year' | 'slug'>>(voices: readonly V[]): { voice: V; date: VoiceDate }[] {
  return voices
    .map((voice, i) => ({ voice, date: voiceDate(voice), i }))
    .sort((a, b) => sortKey(a.date) - sortKey(b.date) || a.i - b.i)
    .map(({ voice, date }) => ({ voice, date }));
}

export interface FatherGroup {
  author: string;
  authorDates: string;
  /** Earliest year of the author's cites. */
  year: number;
  cites: FatherCite[];
}

/** Cites grouped by author, in order of each author's earliest cite (input is sorted by year). */
export function groupFathers(cites: readonly FatherCite[]): FatherGroup[] {
  const groups = new Map<string, FatherGroup>();
  for (const c of cites) {
    const g = groups.get(c.author);
    if (g) {
      g.cites.push(c);
      g.year = Math.min(g.year, c.year);
    } else groups.set(c.author, { author: c.author, authorDates: c.authorDates, year: c.year, cites: [c] });
  }
  return [...groups.values()].sort((a, b) => a.year - b.year);
}

/** Counts per match label (quote / partial / allusion). */
export function matchCounts(cites: readonly FatherCite[]): Record<FatherCite['matched'], number> {
  const n = { quote: 0, partial: 0, allusion: 0 };
  for (const c of cites) n[c.matched]++;
  return n;
}
