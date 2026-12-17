/**
 * Session recorder (A4): while the Live Studio is on air or a presentation runs, every verse put on
 * screen and every slide shown is one time mark (offset from the start). Only canon ranges and
 * titles are kept, never text. Pure (the clock is passed in).
 */
import { PREACHING_MAX_MARKS, type CanonSpan, type PreachingKind, type PreachingInput, type PreachingMark } from '../../ipc/api';

/** Sessions shorter than this are tests or slips: not logged. */
export const MIN_SESSION_S = 30;
/** Longest label kept (`MAX_LABEL` in Rust). */
export const MAX_MARK_LABEL = 200;

/** A passage or a title to mark; `null` marks nothing (blank slide, black screen). */
export type MarkInput = { range: CanonSpan } | { label: string } | null;

/** The canon span of a list of canon ids (min … max), `null` for none. */
export function spanOf(canonIds: readonly number[]): CanonSpan | null {
  const ids = canonIds.filter((n) => Number.isInteger(n) && n > 0);
  if (ids.length === 0) return null;
  return [Math.min(...ids), Math.max(...ids)];
}

/** Canon ids as spans of consecutive verses, in order of first appearance (duplicates dropped). */
export function spansOf(canonIds: readonly number[]): CanonSpan[] {
  const out: CanonSpan[] = [];
  const seen = new Set<number>();
  for (const id of canonIds) {
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const last = out[out.length - 1];
    if (last && last[1] + 1 === id) last[1] = id;
    else out.push([id, id]);
  }
  return out;
}

function cleanLabel(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > MAX_MARK_LABEL ? `${t.slice(0, MAX_MARK_LABEL - 1).trimEnd()}…` : t;
}

export class SessionRecorder {
  readonly startedAt: number;
  private readonly list: PreachingMark[] = [];

  constructor(startedAt: number) {
    this.startedAt = startedAt;
  }

  get marks(): readonly PreachingMark[] {
    return this.list;
  }

  /** Records `input` at `now`; the same passage or title right again is not a new mark. */
  mark(now: number, input: MarkInput): void {
    if (!input || this.list.length >= PREACHING_MAX_MARKS) return;
    const offsetS = Math.max(0, Math.floor((now - this.startedAt) / 1000));
    const mark: PreachingMark = 'range' in input ? { offsetS, range: input.range, label: '' } : { offsetS, range: null, label: cleanLabel(input.label) };
    if (!mark.range && !mark.label) return;
    const last = this.list[this.list.length - 1];
    if (last && last.label === mark.label && last.range?.[0] === mark.range?.[0] && last.range?.[1] === mark.range?.[1]) return;
    this.list.push(mark);
  }

  /** The entry to save, or `null` when the session is too short or showed nothing. */
  finish(now: number, kind: PreachingKind, title: string): PreachingInput | null {
    const durationS = Math.max(0, Math.floor((now - this.startedAt) / 1000));
    if (durationS < MIN_SESSION_S || this.list.length === 0) return null;
    return { heldAt: this.startedAt, durationS, kind, title: cleanLabel(title) || kind, place: '', passages: [], marks: [...this.list] };
  }
}
