/**
 * Scroll coupler of the split view for N panes (ADR 0012 point 5; the Socinus Bible coordinator
 * `useSplitSync.ts` extended from two halves to any number of panes). Pure TypeScript: panes are
 * handed in as small interfaces (geometry, scroll offset, scroll setter) and time comes from a clock,
 * so the coupler runs the same in rows, columns and mixed grids and is tested without a DOM.
 *
 * - **Leader:** the coupled pane the user touched last (`touch`: wheel, pointer, keyboard, find) or that
 *   moved programmatically (`claim`: passage jump, read-aloud). The first coupled pane leads until then.
 * - **Follow:** a scroll event of the leader schedules one frame (`clock.frame`); in it every coupled
 *   follower gets `followerOffset` against the leader, computed from the anchors of that pair. The
 *   anchors are built once per pair of verse lists (`keysVersion`), never per frame.
 * - **Echoes:** the offsets the coupler set are remembered per follower; a scroll event of a follower
 *   within ±`echoPx` of one of them is its own echo and is dropped. Any other scroll event of a
 *   follower (layout shift, content loaded above) changes nothing; only `touch`/`claim` change the leader.
 * - **Rest = verse-exact:** `idleMs` after the leader's last scroll event every follower is aligned once
 *   with `restOffset` (verse-exact inside the anchored range; above the leader's first verse and in a
 *   neighbour chapter the other pane has not loaded, the linear target, so titles line up).
 *   Likewise once a pane's content or layout changed (`changed`), after re-coupling (`setCoupled`) and on
 *   `alignAll`.
 * - **Decoupled panes** neither lead nor follow; they keep their own place.
 *
 * Measurements (`onMeasure`): `lag` = time from the leader's scroll event to the follower's echo,
 * `frame` = time spent in one follow frame, `settle` = one alignment at rest.
 */
import { buildSyncPoints, type SyncKey, type SyncPoints } from './syncPoints';
import { anchorOf, followerOffset, orientPoints, restOffset, type ListGeometry } from './syncOffset';

/** Echo of a follower: a scroll event within ±2 px of an offset the coupler set. */
export const ECHO_PX = 2;
/** Rest: this long without a scroll event of the leader. */
export const IDLE_MS = 150;
/** At most this many expected offsets are remembered per follower. */
const PENDING_MAX = 16;

/** Geometry of a pane plus the keys of its verses. */
export interface PaneGeometry extends ListGeometry {
  /** Key of each verse (`syncKeyOf`), in reading order. */
  keys: ArrayLike<SyncKey>;
  /** Changes whenever `keys` changes (new chapter, new edition); not on mere layout changes. */
  keysVersion: number;
}

/** What the coupler needs of a pane. */
export interface CouplerPane {
  readonly id: string;
  /** Current geometry, or null while the pane shows no verses. */
  geometry(): PaneGeometry | null;
  scrollTop(): number;
  /** Scrolls the pane; returns the offset it actually took (clamped and rounded by the view). */
  scrollTo(y: number): number;
}

export interface CouplerClock {
  /** Runs `cb` before the next frame; returns a cancel function. */
  frame(cb: () => void): () => void;
  /** Runs `cb` after `ms`; returns a cancel function. */
  timer(cb: () => void, ms: number): () => void;
  now(): number;
}

/** What happened at rest: the leader and the key of its top verse (commentary panes follow it). */
export interface SettleInfo {
  leader: string;
  key: SyncKey;
  /** The leader came to rest after its own scrolling (idle timer), not an alignment after a change. */
  rest?: boolean;
}

export interface CouplerOptions {
  idleMs?: number;
  echoPx?: number;
  onLeader?: (id: string | null) => void;
  onSettle?: (info: SettleInfo) => void;
  onMeasure?: (kind: 'lag' | 'frame' | 'settle', ms: number) => void;
}

interface Entry {
  pane: CouplerPane;
  coupled: boolean;
  expected: number[];
  /** Time of the leader's scroll event the last offset set here answered (−1: none). */
  cause: number;
}

interface CachedPoints {
  leadVersion: number;
  followVersion: number;
  points: SyncPoints;
}

/**
 * `window.requestAnimationFrame` / `setTimeout` / `performance.now`. A hidden document (window
 * covered or minimised, screen locked) gets no animation frames: a frame-long timeout stands in, so
 * the panes stay aligned while nobody sees them (read-aloud keeps scrolling the main pane).
 */
export const browserClock: CouplerClock = {
  frame: (cb) => {
    if (typeof document !== 'undefined' && document.hidden) {
      const id = setTimeout(cb, 16);
      return () => clearTimeout(id);
    }
    const id = requestAnimationFrame(cb);
    return () => cancelAnimationFrame(id);
  },
  timer: (cb, ms) => {
    const id = setTimeout(cb, ms);
    return () => clearTimeout(id);
  },
  now: () => performance.now(),
};

export class Coupler {
  private readonly entries = new Map<string, Entry>();
  private readonly cache = new Map<string, CachedPoints>();
  private lead: string | null = null;
  private cancelFrame: (() => void) | null = null;
  private cancelIdle: (() => void) | null = null;
  private cancelAlign: (() => void) | null = null;
  /** Panes to align once at the next alignment frame (`*` = every follower). */
  private readonly toAlign = new Set<string>();
  private lastLeadEvent = 0;
  private readonly idleMs: number;
  private readonly echoPx: number;

  constructor(
    private readonly clock: CouplerClock,
    private readonly opts: CouplerOptions = {},
  ) {
    this.idleMs = opts.idleMs ?? IDLE_MS;
    this.echoPx = opts.echoPx ?? ECHO_PX;
  }

  /** Adds (or replaces) a pane. */
  add(pane: CouplerPane, coupled: boolean): void {
    const old = this.entries.get(pane.id);
    this.entries.set(pane.id, { pane, coupled, expected: old?.expected ?? [], cause: -1 });
    this.dropCache(pane.id);
    if (coupled && (this.lead == null || !this.entries.get(this.lead)?.coupled)) this.setLeader(pane.id);
    else if (coupled) this.align(pane.id);
  }

  remove(id: string): void {
    this.entries.delete(id);
    this.dropCache(id);
    this.toAlign.delete(id);
    if (this.lead === id) this.setLeader(this.firstCoupled());
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  leader(): string | null {
    return this.lead;
  }

  /** Whether the leader rests: no scroll event of it within the idle time (no rest pending). */
  resting(): boolean {
    return this.cancelIdle == null;
  }

  isCoupled(id: string): boolean {
    return this.entries.get(id)?.coupled ?? false;
  }

  /** Couples or decouples a pane. Coupling again aligns it once to the leader. */
  setCoupled(id: string, coupled: boolean): void {
    const e = this.entries.get(id);
    if (!e || e.coupled === coupled) return;
    e.coupled = coupled;
    e.expected = [];
    if (!coupled) {
      this.toAlign.delete(id);
      if (this.lead === id) this.setLeader(this.firstCoupled());
      return;
    }
    if (this.lead == null) this.setLeader(id);
    else this.align(id);
  }

  /** The user acts in a pane (wheel, pointer, keyboard, find): a coupled pane becomes the leader. */
  touch(id: string): void {
    const e = this.entries.get(id);
    if (!e?.coupled || this.lead === id) return;
    e.expected = [];
    this.setLeader(id);
  }

  /**
   * A pane moves programmatically (jump, read-aloud): it leads, and the followers are aligned to it at
   * the next frame (its scroll event may have come before the claim and counted as a follower's).
   */
  claim(id: string): void {
    this.touch(id);
    if (this.lead === id) this.align('*');
  }

  /** A scroll event of a pane. */
  scrolled(id: string): void {
    const e = this.entries.get(id);
    if (!e?.coupled) return;
    if (id === this.lead) {
      this.lastLeadEvent = this.clock.now();
      if (!this.cancelFrame) this.cancelFrame = this.clock.frame(() => this.frame());
      this.cancelIdle?.();
      this.cancelIdle = this.clock.timer(() => {
        this.cancelIdle = null;
        this.settle(null, true);
      }, this.idleMs);
      return;
    }
    const y = e.pane.scrollTop();
    const i = e.expected.findIndex((v) => Math.abs(v - y) <= this.echoPx);
    if (i >= 0) {
      e.expected.splice(0, i + 1);
      if (e.cause >= 0) this.opts.onMeasure?.('lag', this.clock.now() - e.cause);
    }
  }

  /**
   * The content or layout of a pane changed (chapter loaded, font size, resize). Its anchors are
   * rebuilt when its keys changed; followers are aligned once to the leader at the next frame.
   */
  changed(id: string): void {
    if (!this.entries.has(id)) return;
    if (id === this.lead) this.align('*');
    else this.align(id);
  }

  /** Aligns every coupled follower once to the leader ("Synchronise all panes"). */
  alignAll(): void {
    this.align('*');
  }

  /** Aligns one pane, or every follower (`*`), at the next frame. */
  align(id: string): void {
    this.toAlign.add(id);
    if (!this.cancelAlign) {
      this.cancelAlign = this.clock.frame(() => {
        this.cancelAlign = null;
        const all = this.toAlign.has('*');
        const only = all ? null : new Set(this.toAlign);
        this.toAlign.clear();
        this.settle(only);
      });
    }
  }

  dispose(): void {
    this.cancelFrame?.();
    this.cancelIdle?.();
    this.cancelAlign?.();
    this.cancelFrame = this.cancelIdle = this.cancelAlign = null;
    this.entries.clear();
    this.cache.clear();
  }

  /** Anchors of the pair (leader, follower), rebuilt only when the keys of either side changed. */
  pointsOf(leadId: string, lead: PaneGeometry, followId: string, follow: PaneGeometry): SyncPoints {
    const key = `${leadId}\u0000${followId}`;
    const hit = this.cache.get(key);
    if (hit && hit.leadVersion === lead.keysVersion && hit.followVersion === follow.keysVersion) return hit.points;
    const points = buildSyncPoints(lead.keys, follow.keys);
    this.cache.set(key, { leadVersion: lead.keysVersion, followVersion: follow.keysVersion, points });
    return points;
  }

  private setLeader(id: string | null): void {
    if (this.lead === id) return;
    this.lead = id;
    this.opts.onLeader?.(id);
  }

  private firstCoupled(): string | null {
    for (const [id, e] of this.entries) if (e.coupled) return id;
    return null;
  }

  private dropCache(id: string): void {
    for (const k of [...this.cache.keys()]) {
      const [a, b] = k.split('\u0000');
      if (a === id || b === id) this.cache.delete(k);
    }
  }

  private followers(): Entry[] {
    const out: Entry[] = [];
    for (const [id, e] of this.entries) if (id !== this.lead && e.coupled) out.push(e);
    return out;
  }

  private move(e: Entry, y: number): void {
    if (Math.abs(e.pane.scrollTop() - y) < 0.5) return;
    const got = e.pane.scrollTo(y);
    e.cause = this.lastLeadEvent;
    e.expected.push(got);
    if (e.expected.length > PENDING_MAX) e.expected.shift();
  }

  /** One follow frame: every coupled follower to the linear target of the leader's offset. */
  private frame(): void {
    this.cancelFrame = null;
    const t0 = this.clock.now();
    const lead = this.lead == null ? undefined : this.entries.get(this.lead);
    const lg = lead?.pane.geometry();
    if (!lead || !lg || lg.count === 0) return;
    const y = lead.pane.scrollTop();
    for (const f of this.followers()) {
      const fg = f.pane.geometry();
      if (!fg || fg.count === 0) continue;
      const t = followerOffset(y, orientPoints(this.pointsOf(lead.pane.id, lg, f.pane.id, fg), 'a'), lg, fg);
      if (t) this.move(f, t.offset);
    }
    this.opts.onMeasure?.('frame', this.clock.now() - t0);
  }

  /** Verse-exact alignment of the followers (`only`: just these) to the leader's top verse. */
  private settle(only: ReadonlySet<string> | null = null, rest = false): void {
    const t0 = this.clock.now();
    const lead = this.lead == null ? undefined : this.entries.get(this.lead);
    const lg = lead?.pane.geometry();
    if (!lead || !lg || lg.count === 0) return;
    const y = lead.pane.scrollTop();
    const anchor = anchorOf(y, lg);
    if (!anchor) return;
    for (const f of this.followers()) {
      if (only && !only.has(f.pane.id)) continue;
      const fg = f.pane.geometry();
      if (!fg || fg.count === 0) continue;
      const target = restOffset(y, orientPoints(this.pointsOf(lead.pane.id, lg, f.pane.id, fg), 'a'), lg, fg);
      if (target != null) this.move(f, target);
    }
    this.opts.onMeasure?.('settle', this.clock.now() - t0);
    this.opts.onSettle?.({ leader: lead.pane.id, key: lg.keys[anchor.index] ?? null, ...(rest ? { rest } : {}) });
  }
}
