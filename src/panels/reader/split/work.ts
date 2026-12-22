/**
 * Work panes of the split view (plan 1.0.0 PC4, ADR 0012 point 2), pure part:
 *
 * - **Source:** a pane names a Socinian work as `work:<work id>`, next to the edition codes of the Bible
 *   panes and the `cmt:<id>` of the commentary panes. Work and commentary panes stay outside the scroll
 *   coupler and the navigation coupling: their entries are not verses.
 * - **Citing passages:** which paragraphs of the work cite the leader's top verse, from the work's
 *   scripture index (`get_work_ref_index`: references and ids only, no text).
 * - **Following** (`WorkFollower`): when "follow verse" may read a section. Every section a work pane
 *   shows is one guarded `get_work_section` read, charged against the read throttle like the work panel
 *   (40 a minute, 600 an hour, 3,000 a day; `src-tauri/src/guard/`). A section is read only when the
 *   leader rests (the coupler's settle while no scroll of the leader is pending, `atRest`), at most one
 *   per rest, never sooner than `FOLLOW_SPACING_MS` after the previous read and at most
 *   `FOLLOW_HOUR_CAP` in an hour; a reading pause of the guard holds following until it is over.
 *   Passages already shown or loaded before are shown again without a read.
 */
import type { WorkRefEntry } from '../../../ipc/api';
import type { SettleInfo } from '../../../core/split/coupler';
import { isCommentary } from './commentary';

const PREFIX = 'work:';

/** Value of the "Work…" entry of a pane's source picker (opens the work chooser; never a source). */
export const WORK_CHOOSE = 'work:choose';

export const workSource = (workId: number): string => `${PREFIX}${workId}`;

/** Work id of a work source, null for every other source. */
export function workIdOf(source: string | undefined): number | null {
  const m = source ? /^work:(\d{1,9})$/.exec(source) : null;
  return m ? Number(m[1]) : null;
}

export const isWork = (source: string | undefined): boolean => workIdOf(source) != null;

/** Panes the scroll coupler and the navigation coupling leave alone: commentary and work panes. */
export const outsideCoupler = (source: string | undefined): boolean => isCommentary(source) || isWork(source);

/** A paragraph of the work that cites a passage (`canonFrom`–`canonTo`). */
export interface WorkLocation {
  sectionId: number;
  blockId: number;
  canonFrom: number;
  canonTo: number;
}

const span = (l: { canonFrom: number; canonTo: number }) => l.canonTo - l.canonFrom;

/**
 * The paragraphs of a work that cite `canon` (KJV canon id), from its scripture index: the narrowest
 * references first (one on exactly that verse before a verse range before a chapter), then in document
 * order (`order`: position of a section in the table of contents). One entry per paragraph; references
 * spanning more than two chapters (a book, a letter) cite no single verse and are left out.
 */
export function citingLocations(index: readonly WorkRefEntry[], canon: number, order: ReadonlyMap<number, number>): WorkLocation[] {
  const hits: WorkLocation[] = [];
  for (const e of index) {
    if (e.canonFrom > canon || e.canonTo < canon) continue;
    if (Math.floor(e.canonTo / 1000) - Math.floor(e.canonFrom / 1000) > 1) continue;
    for (const l of e.locations) hits.push({ sectionId: l.sectionId, blockId: l.blockId, canonFrom: e.canonFrom, canonTo: e.canonTo });
  }
  const pos = (id: number) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  hits.sort((a, b) => span(a) - span(b) || pos(a.sectionId) - pos(b.sectionId) || a.blockId - b.blockId);
  const seen = new Set<number>();
  return hits.filter((l) => !seen.has(l.blockId) && (seen.add(l.blockId), true));
}

/**
 * Which of `locs` a pane goes to: the paragraph it shows when that is one of the narrowest citations,
 * else a narrowest citation in the section it shows (no read needed), else the first. -1 without any.
 */
export function pickLocation(locs: readonly WorkLocation[], shown: { sectionId: number; blockId: number | null } | null): number {
  if (locs.length === 0) return -1;
  if (!shown) return 0;
  const best = span(locs[0]!);
  const tier = locs.filter((l) => span(l) === best);
  const same = tier.findIndex((l) => l.blockId === shown.blockId);
  if (same >= 0) return same;
  const inSection = tier.findIndex((l) => l.sectionId === shown.sectionId);
  return inSection >= 0 ? inSection : 0;
}

/**
 * The leader's top verse of a coupler settle when the leader really rests: a settle that runs while a
 * scroll of the leader is still pending (the coupler aligns its panes after a chapter loaded or a pane
 * changed) is not a rest. Null otherwise.
 */
export function atRest(coupler: { resting(): boolean }, info: SettleInfo): number | null {
  return info.key != null && coupler.resting() ? info.key : null;
}

/** Shortest time between two section reads of one following pane (at most 30 a minute). */
export const FOLLOW_SPACING_MS = 2000;
/** Section reads one following pane makes in an hour at most (half the guard's hour limit). */
export const FOLLOW_HOUR_CAP = 300;
const HOUR_MS = 3_600_000;

export interface FollowerDeps {
  now: () => number;
  timer: (fn: () => void, ms: number) => () => void;
  /** Whether the leader still rests (no scroll of it pending). */
  resting: () => boolean;
  /** The pane can show `loc` without a read (it shows it already or loaded its section before). */
  cached: (loc: WorkLocation) => boolean;
  /** Shows a passage that needs no read; null: no paragraph of the work cites the verse. */
  show: (loc: WorkLocation | null) => void;
  /** Reads the section of `loc` (one guarded `get_work_section`) and shows the passage. */
  read: (loc: WorkLocation) => void;
}

/**
 * "Follow verse" of one work pane: decides, for each rest of the leader, whether the pane shows a
 * passage at once, reads one section, or waits (spacing, hour cap, reading pause). A rest replaces a
 * waiting one; a wait that ends while the leader scrolls again is dropped (the next rest decides).
 */
export class WorkFollower {
  /** Verse handled last (shown, read or "none cites it"). */
  private done: number | null = null;
  private pending: { key: number; loc: WorkLocation } | null = null;
  private cancel: (() => void) | null = null;
  /** Times of the reads within the last hour. */
  private reads: number[] = [];
  private pausedUntil = 0;

  constructor(
    private readonly deps: FollowerDeps,
    private readonly spacing = FOLLOW_SPACING_MS,
    private readonly hourCap = FOLLOW_HOUR_CAP,
  ) {}

  /**
   * A rest of the leader on `key`, with the passage the pane should show (null: none cites the verse).
   * Returns how long the read waits in ms (0: shown or read now, or nothing to do).
   */
  rest(key: number, loc: WorkLocation | null): number {
    if (key === this.done) return 0;
    this.clearPending();
    if (!loc) {
      this.done = key;
      this.deps.show(null);
      return 0;
    }
    if (this.deps.cached(loc)) {
      this.done = key;
      this.deps.show(loc);
      return 0;
    }
    const now = this.deps.now();
    const wait = this.waitAt(now);
    if (wait <= 0) {
      this.readNow(key, loc, now);
      return 0;
    }
    this.pending = { key, loc };
    this.cancel = this.deps.timer(() => this.fire(), wait);
    return wait;
  }

  /** A section the user opened in the pane (citations strip, contents): it counts for the spacing and the cap. */
  noteRead(now = this.deps.now()): void {
    this.reads.push(now);
  }

  /** The guard paused reading for `ms`: following waits, and the verse handled last is asked again. */
  pause(ms: number, now = this.deps.now()): void {
    this.pausedUntil = Math.max(this.pausedUntil, now + ms);
    this.done = null;
  }

  /** A read failed: the next rest on the same verse tries again. */
  failed(): void {
    this.done = null;
  }

  /** Following starts over (coupled again, a section shown by hand): the next rest is followed even on the same verse. */
  reset(): void {
    this.clearPending();
    this.done = null;
  }

  /** Until when following waits for the guard's reading pause (0: not paused). */
  pausedTill(now = this.deps.now()): number {
    return this.pausedUntil > now ? this.pausedUntil : 0;
  }

  dispose(): void {
    this.clearPending();
  }

  private fire(): void {
    this.cancel = null;
    const p = this.pending;
    this.pending = null;
    // The leader moved on meanwhile: its next rest decides.
    if (!p || !this.deps.resting()) return;
    const now = this.deps.now();
    const wait = this.waitAt(now);
    if (wait > 0) {
      this.pending = p;
      this.cancel = this.deps.timer(() => this.fire(), wait);
      return;
    }
    if (this.deps.cached(p.loc)) {
      this.done = p.key;
      this.deps.show(p.loc);
      return;
    }
    this.readNow(p.key, p.loc, now);
  }

  private waitAt(now: number): number {
    this.reads = this.reads.filter((t) => now - t < HOUR_MS);
    const last = this.reads.at(-1);
    const spacing = last == null ? 0 : last + this.spacing - now;
    const cap = this.reads.length >= this.hourCap ? this.reads[this.reads.length - this.hourCap]! + HOUR_MS - now : 0;
    return Math.max(0, spacing, cap, this.pausedUntil - now);
  }

  private readNow(key: number, loc: WorkLocation, now: number): void {
    this.done = key;
    this.reads.push(now);
    this.deps.read(loc);
  }

  private clearPending(): void {
    this.cancel?.();
    this.cancel = null;
    this.pending = null;
  }
}
