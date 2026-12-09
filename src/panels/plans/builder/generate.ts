/**
 * Custom reading plans (V030-PLAN F7): the days of a plan, computed from its spec. Pure and
 * deterministic, so the same spec always yields the same days (progress refers to day numbers).
 *
 * - The scope becomes a sequence of chapter pieces (KJV verse counts, `kjvVerseCount`).
 * - The pace fixes the number of days N: N days, the reading days up to a date, or N = chapters /
 *   chapters per day.
 * - The pieces are spread over the days **balanced by verse count**: day boundaries stay on chapter
 *   boundaries and are chosen by dynamic programming (least squared deviation from the mean).
 *   Long chapters are split only when `splitLong` is on, or when there are more days than chapters.
 * - Reading days follow a weekday mask (bit 0 = Monday); day k of a plan is the k-th reading day
 *   from the plan's start day.
 * - After an edit, `keep` freezes the first days verbatim (their verse counts, taken from the schedule
 *   before the edit); the rest is spread over the remaining days.
 *
 * **Spec v1 is frozen.** Progress is stored as day numbers, so a plan's days must never change once
 * it runs: any change to the output of `generateV1` (balancing, splitting, joining, the verse count
 * table) silently shifts running plans. The golden tests in `generate.test.ts` pin it. A better
 * algorithm needs spec `v: 2` (Rust `PlanSpec::validate` too) and a new case in `generateDays`.
 */
import { chapterCount, fromCanonId, kjvVerseCount } from '../../../core/bibleref';
import type { CustomPlan, PlanScope, PlanSpec } from '../../../ipc/plans';
import type { PlanDay, ReadingPlan } from '../plans';

/** Longest plan (as `custom_plans::MAX_DAYS` in Rust). */
export const MAX_PLAN_DAYS = 3650;
export const MAX_PER_DAY = 50;
export const MAX_RANGES = 200;
/** Most verses a scope may cover (twice the Bible; typed ranges may repeat). */
export const MAX_SCOPE_VERSES = 2 * 31_102;
/** Largest stored spec (`custom_plans::MAX_SPEC_BYTES` in Rust). */
export const MAX_SPEC_BYTES = 8192;
export const ALL_WEEKDAYS = 0b111_1111;
export const WORKDAYS = 0b001_1111;

/** A piece of one chapter: verses `from`…`to` (inclusive). */
export interface Unit {
  book: number;
  chapter: number;
  from: number;
  to: number;
}

const size = (u: Unit) => u.to - u.from + 1;
const versesOf = (book: number, chapter: number) => kjvVerseCount(book, chapter) ?? 0;

function wholeBooks(books: Iterable<number>): Unit[] {
  const out: Unit[] = [];
  for (const book of books) {
    for (let chapter = 1; chapter <= chapterCount(book); chapter += 1) out.push({ book, chapter, from: 1, to: versesOf(book, chapter) });
  }
  return out;
}

const span = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => first + i);

/** Chapter pieces of a range of canon ids (real verses), across chapters and books. */
export function rangeUnits(from: number, to: number): Unit[] {
  const a = fromCanonId(from);
  const b = fromCanonId(to);
  const out: Unit[] = [];
  let { book, chapter } = a;
  for (let guard = 0; guard < 1200; guard += 1) {
    const last = versesOf(book, chapter);
    if (last === 0) break;
    const first = book === a.book && chapter === a.chapter ? Math.max(1, a.verse) : 1;
    const end = book === b.book && chapter === b.chapter ? Math.min(last, b.verse) : last;
    if (end >= first) out.push({ book, chapter, from: first, to: end });
    if (book === b.book && chapter === b.chapter) break;
    if (chapter < chapterCount(book)) chapter += 1;
    else {
      book += 1;
      chapter = 1;
    }
  }
  return out;
}

/** The sequence of chapter pieces of a scope, in reading order. */
export function scopeUnits(scope: PlanScope): Unit[] {
  switch (scope.kind) {
    case 'bible':
      return wholeBooks(span(1, 66));
    case 'ot':
      return wholeBooks(span(1, 39));
    case 'nt':
      return wholeBooks(span(40, 66));
    case 'books':
      return wholeBooks([...new Set(scope.books)].filter((b) => b >= 1 && b <= 66).sort((x, y) => x - y));
    case 'ranges':
      return scope.ranges.flatMap(([f, t]) => rangeUnits(f, t));
  }
}

// ---- calendar ---------------------------------------------------------------------------------

/** Weekday of a calendar day (days since 1970-01-01, a Thursday): 0 = Monday … 6 = Sunday. */
export const weekdayOf = (day: number) => (((day + 3) % 7) + 7) % 7;

const isReading = (day: number, mask: number) => (mask & (1 << weekdayOf(day))) !== 0;

/** Offsets (0…6) of the reading days in the first week from `start`. */
function weekOffsets(start: number, mask: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 7; i += 1) if (isReading(start + i, mask)) out.push(i);
  return out;
}

/** Reading days in `[start, end]`. */
export function readingDaysBetween(start: number, end: number, mask: number): number {
  if (end < start) return 0;
  const offsets = weekOffsets(start, mask);
  const n = end - start + 1;
  const rest = n % 7;
  return Math.floor(n / 7) * offsets.length + offsets.filter((o) => o < rest).length;
}

/** Calendar day of reading day `n` (from 1) counted from `start`. */
export function nthReadingDay(start: number, mask: number, n: number): number {
  const offsets = weekOffsets(start, mask);
  if (offsets.length === 0) return start + n - 1;
  const i = n - 1;
  return start + Math.floor(i / offsets.length) * 7 + offsets[i % offsets.length]!;
}

/** Number of days of a plan (before `keep`). */
export function planLength(spec: PlanSpec, units: readonly Unit[] = scopeUnits(spec.scope)): number {
  const pace = spec.pace;
  switch (pace.kind) {
    case 'days':
      return pace.days;
    case 'until':
      return readingDaysBetween(spec.startDay, pace.endDay, spec.weekdays);
    case 'chapters':
      return Math.ceil(units.length / Math.max(1, pace.perDay));
  }
}

// ---- balancing --------------------------------------------------------------------------------

/** Splits pieces longer than `piece` verses into near-equal parts of at most `piece` verses. */
function splitUnits(units: readonly Unit[], piece: number): Unit[] {
  const out: Unit[] = [];
  for (const u of units) {
    const n = size(u);
    if (n <= piece) {
      out.push(u);
      continue;
    }
    const parts = Math.min(n, Math.ceil(n / piece));
    let from = u.from;
    for (let p = 0; p < parts; p += 1) {
      const to = u.from - 1 + Math.round((n * (p + 1)) / parts);
      out.push({ ...u, from, to });
      from = to + 1;
    }
  }
  return out;
}

/**
 * Day boundaries for `units` over `days` days: indexes b[0] = 0 < b[1] < … < b[days] = units.length.
 * Dynamic programming over boundaries near their ideal position: least squared deviation from the
 * mean, plus `midPenalty` for every day that ends inside a chapter. Falls back to the nearest
 * boundary per day if the band holds no solution.
 */
export function partition(units: readonly Unit[], days: number, midPenalty = 0): number[] {
  const u = units.length;
  const mid = (j: number) => j > 0 && j < u && units[j]!.book === units[j - 1]!.book && units[j]!.chapter === units[j - 1]!.chapter;
  const prefix = [0];
  for (const unit of units) prefix.push(prefix[prefix.length - 1]! + size(unit));
  const total = prefix[u]!;
  const mean = total / days;
  const largest = units.reduce((m, x) => Math.max(m, size(x)), 0);
  const band = 2 * largest + mean;
  // Candidates per boundary d: prefix positions within the band around d · mean.
  const cands: number[][] = [[0]];
  let lo = 0;
  for (let d = 1; d < days; d += 1) {
    const target = d * mean;
    while (lo < u && prefix[lo]! < target - band) lo += 1;
    const list: number[] = [];
    for (let j = Math.max(lo, d); j <= u - (days - d) && prefix[j]! <= target + band; j += 1) list.push(j);
    cands.push(list);
  }
  cands.push([u]);
  let cost = [0];
  const back: number[][] = [[0]];
  for (let d = 1; d <= days; d += 1) {
    const prev = cands[d - 1]!;
    const here = cands[d]!;
    const next: number[] = [];
    const from: number[] = [];
    for (const j of here) {
      let best = Infinity;
      let arg = -1;
      for (let k = 0; k < prev.length; k += 1) {
        const i = prev[k]!;
        if (i >= j || cost[k] === Infinity) continue;
        const dev = prefix[j]! - prefix[i]! - mean;
        const c = cost[k]! + dev * dev + (mid(j) ? midPenalty : 0);
        if (c < best) {
          best = c;
          arg = k;
        }
      }
      next.push(best);
      from.push(arg);
    }
    cost = next;
    back.push(from);
  }
  if (cost[0] !== Infinity && days >= 1) {
    const out = new Array<number>(days + 1);
    let k = 0;
    for (let d = days; d >= 0; d -= 1) {
      out[d] = cands[d]![k]!;
      if (d > 0) k = back[d]![k]!;
    }
    return out;
  }
  // Fallback: nearest boundary to the ideal position, kept strictly increasing.
  const out = [0];
  for (let d = 1; d < days; d += 1) {
    let j = Math.max(out[d - 1]! + 1, 1);
    while (j < u - (days - d) && Math.abs(prefix[j + 1]! - d * mean) <= Math.abs(prefix[j]! - d * mean)) j += 1;
    out.push(Math.min(j, u - (days - d)));
  }
  out.push(u);
  return out;
}

/** Canon range of joined pieces; whole chapters as verse 0…999 (as the bundled plans). */
function toRange(first: Unit, last: Unit): [number, number] {
  const whole = first.from === 1 && last.to === versesOf(last.book, last.chapter);
  const id = (u: Unit, verse: number) => u.book * 1_000_000 + u.chapter * 1000 + verse;
  return whole ? [id(first, 0), id(last, 999)] : [id(first, first.from), id(last, last.to)];
}

/** Readings of one day: adjacent pieces of the same book are joined. */
export function dayReadings(units: readonly Unit[]): [number, number][] {
  const out: [number, number][] = [];
  let first: Unit | null = null;
  let last: Unit | null = null;
  for (const u of units) {
    const follows =
      last !== null &&
      u.book === last.book &&
      ((u.chapter === last.chapter && u.from === last.to + 1) ||
        (u.chapter === last.chapter + 1 && u.from === 1 && last.to === versesOf(last.book, last.chapter)));
    if (follows) last = u;
    else {
      if (first && last) out.push(toRange(first, last));
      first = u;
      last = u;
    }
  }
  if (first && last) out.push(toRange(first, last));
  return out;
}

/** A day ending inside a chapter costs as much as a day off the mean by this fraction. */
const MID_PENALTY = 0.15;

/** Spreads `units` over `days` days, starting with day number `firstDay`. */
function spread(units: readonly Unit[], days: number, splitLong: boolean, firstDay: number): PlanDay[] {
  if (days < 1 || units.length === 0) return [];
  const total = units.reduce((s, u) => s + size(u), 0);
  const n = Math.min(days, total);
  const mean = total / n;
  // More days than chapters: chapters must be split. With `splitLong`, chapters come in small
  // pieces, and a day ends inside a chapter only where that evens the days out clearly.
  let pieces: readonly Unit[] = units;
  if (splitLong) pieces = splitUnits(units, Math.max(1, Math.min(mean, Math.ceil(mean / 4))));
  else if (units.length < n) pieces = splitUnits(units, mean);
  const b = partition(pieces, n, (MID_PENALTY * mean) ** 2);
  const out: PlanDay[] = [];
  for (let d = 0; d < n; d += 1) {
    const part = pieces.slice(b[d], b[d + 1]);
    out.push({ day: firstDay + d, readings: dayReadings(part), verses: part.reduce((s, u) => s + size(u), 0) });
  }
  return out;
}

/** Cuts the sequence after `verses` verses (a piece may be split). */
function cutAt(units: readonly Unit[], verses: number): [Unit[], Unit[]] {
  const head: Unit[] = [];
  let left = verses;
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i]!;
    if (left <= 0) return [head, units.slice(i)];
    if (size(u) <= left) {
      head.push(u);
      left -= size(u);
    } else {
      head.push({ ...u, to: u.from + left - 1 });
      return [head, [{ ...u, from: u.from + left }, ...units.slice(i + 1)]];
    }
  }
  return [head, []];
}

/** Days 1…k exactly as kept: each takes the next `verses[d]` verses. */
function keptDays(units: readonly Unit[], verses: readonly number[]): [PlanDay[], Unit[]] {
  const out: PlanDay[] = [];
  let rest: Unit[] = [...units];
  verses.forEach((n, i) => {
    const [part, tail] = cutAt(rest, n);
    out.push({ day: i + 1, readings: dayReadings(part), verses: part.reduce((s, u) => s + size(u), 0) });
    rest = tail;
  });
  return [out, rest];
}

/** Spec v1 (frozen, see the module comment). */
function generateV1(spec: PlanSpec): PlanDay[] {
  const units = scopeUnits(spec.scope);
  const n = Math.min(MAX_PLAN_DAYS, planLength(spec, units));
  const keep = spec.keep && spec.keep.length >= 1 && spec.keep.length < n ? spec.keep : undefined;
  if (!keep) return spread(units, n, spec.splitLong, 1);
  const [head, tail] = keptDays(units, keep);
  return [...head, ...spread(tail, n - keep.length, spec.splitLong, keep.length + 1)];
}

/** The days of a plan spec; no days for a spec version this build does not know. */
export function generateDays(spec: PlanSpec): PlanDay[] {
  switch (spec.v) {
    case 1:
      return generateV1(spec);
    default:
      return [];
  }
}

/** Verses covered by days 1…`days`. */
export function versesThrough(days: readonly PlanDay[], through: number): number {
  return days.slice(0, through).reduce((s, d) => s + d.verses, 0);
}

/** Chapters, verses and books of a scope (for the summary). */
export function scopeStats(scope: PlanScope): { chapters: number; verses: number } {
  const units = scopeUnits(scope);
  return { chapters: units.length, verses: units.reduce((s, u) => s + size(u), 0) };
}

/** A checked spec, or the key of the first problem (`plans.builder.err.*`). */
export function checkSpec(spec: PlanSpec): { ok: true; days: number } | { ok: false; error: string } {
  if (spec.weekdays < 1 || spec.weekdays > ALL_WEEKDAYS) return { ok: false, error: 'plans.builder.err.weekdays' };
  if (spec.scope.kind === 'ranges' && spec.scope.ranges.length > MAX_RANGES) return { ok: false, error: 'plans.builder.err.scope' };
  const { verses } = scopeStats(spec.scope);
  if (verses === 0) return { ok: false, error: 'plans.builder.err.scope' };
  if (verses > MAX_SCOPE_VERSES) return { ok: false, error: 'plans.builder.err.big' };
  if (spec.pace.kind === 'until' && spec.pace.endDay < spec.startDay) return { ok: false, error: 'plans.builder.err.end' };
  if (spec.pace.kind === 'chapters' && !(spec.pace.perDay >= 1 && spec.pace.perDay <= MAX_PER_DAY)) return { ok: false, error: 'plans.builder.err.pace' };
  const days = planLength(spec);
  if (!Number.isInteger(days) || days < 1 || days > MAX_PLAN_DAYS) return { ok: false, error: 'plans.builder.err.length' };
  if (days > verses) return { ok: false, error: 'plans.builder.err.short' };
  if (spec.keep) {
    const kept = spec.keep.reduce((s, v) => s + v, 0);
    if (spec.keep.length >= days || spec.keep.some((v) => !(Number.isInteger(v) && v >= 1)) || verses - kept < days - spec.keep.length) {
      return { ok: false, error: 'plans.builder.err.keep' };
    }
  }
  if (JSON.stringify(spec).length > MAX_SPEC_BYTES) return { ok: false, error: 'plans.builder.err.big' };
  return { ok: true, days };
}

// ---- custom plans as reading plans --------------------------------------------------------------

const cache = new Map<string, PlanDay[]>();

/** The days of a stored spec (cached by its JSON). */
export function cachedDays(spec: PlanSpec): PlanDay[] {
  const key = JSON.stringify(spec);
  let days = cache.get(key);
  if (!days) {
    days = generateDays(spec);
    if (cache.size > 64) cache.clear();
    cache.set(key, days);
  }
  return days;
}

/** A custom plan as a reading plan of the panel; `description` is the scope/pace summary. */
export function customReadingPlan(plan: CustomPlan, description: string): ReadingPlan {
  const name = { de: plan.name, en: plan.name, pl: plan.name };
  const text = { de: description, en: description, pl: description };
  return { id: plan.id, title: name, description: text, days: cachedDays(plan.spec), weekdays: plan.spec.weekdays, custom: plan };
}
