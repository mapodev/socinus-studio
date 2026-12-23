/**
 * Work panes (plan 1.0.0 PC4, §3.4 item 13), pure part: sources, the passages that cite a verse, and
 * the follower that rations section reads (fake timers). The last block runs the real scroll coupler
 * with the follower as the split view wires them: scrolling the leader never reads a section, each
 * rest reads at most one, and half an hour of scrolling through Romans stays below the read throttle
 * of `get_work_section` (40 a minute, 600 an hour, 3,000 a day).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkRefEntry } from '../../../ipc/api';
import { Coupler, type CouplerClock, type CouplerPane, type PaneGeometry } from '../../../core/split/coupler';
import { arrayGeometry } from '../../../core/split/syncOffset';
import { FOLLOW_HOUR_CAP, FOLLOW_MINUTE_CAP, FOLLOW_SPACING_MS, FollowBudget, WORK_CHOOSE, WorkFollower, atRest, citingLocations, isWork, outsideCoupler, pickLocation, workIdOf, workSource, type FollowerDeps, type WorkLocation } from './work';

const ROM = 45_000_000;
const v = (chapter: number, verse: number) => ROM + chapter * 1000 + verse;
const entry = (canonFrom: number, canonTo: number, ...locations: [number, number][]): WorkRefEntry => ({ canonFrom, canonTo, locations: locations.map(([sectionId, blockId]) => ({ sectionId, blockId })) });

describe('work sources', () => {
  it('names a work as work:<id>, apart from editions, commentaries and the chooser entry', () => {
    expect(workSource(12)).toBe('work:12');
    expect(workIdOf('work:12')).toBe(12);
    expect(isWork('work:12')).toBe(true);
    for (const s of ['KJV', 'cmt:7', 'work:', 'work:x', WORK_CHOOSE, undefined]) expect(isWork(s)).toBe(false);
    expect(outsideCoupler('work:3')).toBe(true);
    expect(outsideCoupler('cmt:3')).toBe(true);
    expect(outsideCoupler('LUT1912')).toBe(false);
  });
});

describe('citingLocations', () => {
  const order = new Map([
    [10, 0],
    [20, 1],
    [30, 2],
  ]);
  const index = [
    entry(v(3, 21), v(3, 26), [20, 201]),
    entry(v(3, 24), v(3, 24), [30, 301], [10, 101]),
    entry(v(3, 0), v(3, 999), [10, 100]),
    entry(v(3, 1), v(4, 25), [20, 205]),
    entry(ROM, ROM + 999_999, [10, 102]),
    entry(v(3, 24), v(3, 25), [30, 301]),
  ];
  it('puts the narrowest references first, then document order, one entry per paragraph', () => {
    const locs = citingLocations(index, v(3, 24), order);
    expect(locs.map((l) => l.blockId)).toEqual([101, 301, 201, 100, 205]);
    expect(locs[0]).toEqual({ sectionId: 10, blockId: 101, canonFrom: v(3, 24), canonTo: v(3, 24) });
  });
  it('leaves out references to a whole book and finds none for an uncited verse', () => {
    expect(citingLocations(index, v(3, 24), order).some((l) => l.blockId === 102)).toBe(false);
    expect(citingLocations(index, v(9, 1), order)).toEqual([]);
  });
});

describe('pickLocation', () => {
  const locs: WorkLocation[] = [
    { sectionId: 10, blockId: 101, canonFrom: v(3, 24), canonTo: v(3, 24) },
    { sectionId: 30, blockId: 301, canonFrom: v(3, 24), canonTo: v(3, 24) },
    { sectionId: 20, blockId: 201, canonFrom: v(3, 21), canonTo: v(3, 26) },
  ];
  it('stays on the paragraph shown, else in the section shown, else takes the first', () => {
    expect(pickLocation(locs, { sectionId: 30, blockId: 301 })).toBe(1);
    expect(pickLocation(locs, { sectionId: 30, blockId: 399 })).toBe(1);
    expect(pickLocation(locs, { sectionId: 77, blockId: 1 })).toBe(0);
    expect(pickLocation(locs, null)).toBe(0);
    expect(pickLocation([], null)).toBe(-1);
  });
  it('does not stay on a wider citation when a narrower one exists', () => {
    expect(pickLocation(locs, { sectionId: 20, blockId: 201 })).toBe(0);
  });
});

/** A follower on vitest's fake timers; `cachedSections` are shown without a read. */
function follower(opts: { resting?: () => boolean; cachedSections?: number[]; budget?: FollowBudget } = {}) {
  const read = vi.fn<(loc: WorkLocation) => void>();
  const show = vi.fn<(loc: WorkLocation | null) => void>();
  const cached = new Set(opts.cachedSections ?? []);
  const deps: FollowerDeps = {
    now: () => Date.now(),
    timer: (fn, ms) => {
      const h = setTimeout(fn, ms);
      return () => clearTimeout(h);
    },
    resting: opts.resting ?? (() => true),
    cached: (loc) => cached.has(loc.sectionId),
    show,
    read,
  };
  return { f: new WorkFollower(deps, opts.budget ?? new FollowBudget()), read, show, cached };
}
const loc = (sectionId: number, blockId = sectionId * 10): WorkLocation => ({ sectionId, blockId, canonFrom: v(1, 1), canonTo: v(1, 1) });

describe('WorkFollower', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it('reads at most one section per rest and nothing again for the same verse', () => {
    const { f, read } = follower();
    expect(f.rest(v(1, 1), loc(1))).toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
    f.rest(v(1, 1), loc(1));
    vi.advanceTimersByTime(10_000);
    f.rest(v(1, 1), loc(2));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('shows a cached passage at once without a read, and says when no passage cites the verse', () => {
    const { f, read, show } = follower({ cachedSections: [5] });
    f.rest(v(1, 2), loc(5));
    f.rest(v(1, 3), null);
    expect(read).not.toHaveBeenCalled();
    expect(show.mock.calls.map((c) => c[0]?.sectionId ?? null)).toEqual([5, null]);
  });

  it('keeps the spacing: a rest soon after a read waits, a newer rest replaces it, only one read follows', () => {
    const { f, read } = follower();
    f.rest(v(1, 1), loc(1));
    vi.advanceTimersByTime(300);
    expect(f.rest(v(1, 2), loc(2))).toBe(FOLLOW_SPACING_MS - 300);
    vi.advanceTimersByTime(300);
    f.rest(v(1, 3), loc(3));
    vi.advanceTimersByTime(FOLLOW_SPACING_MS);
    expect(read.mock.calls.map((c) => c[0].sectionId)).toEqual([1, 3]);
  });

  it('drops a waiting read when the leader scrolls again; the next rest decides', () => {
    let resting = true;
    const { f, read } = follower({ resting: () => resting });
    f.rest(v(1, 1), loc(1));
    f.rest(v(1, 2), loc(2));
    resting = false;
    vi.advanceTimersByTime(FOLLOW_SPACING_MS * 3);
    expect(read).toHaveBeenCalledTimes(1);
    resting = true;
    f.rest(v(1, 2), loc(2));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('stops at the hour cap until the oldest read leaves the hour', () => {
    const { f, read } = follower({ budget: new FollowBudget(Infinity, FOLLOW_HOUR_CAP) });
    for (let i = 0; i < FOLLOW_HOUR_CAP; i++) {
      f.rest(v(1, 1) + i, loc(i + 1));
      vi.advanceTimersByTime(FOLLOW_SPACING_MS);
    }
    expect(read).toHaveBeenCalledTimes(FOLLOW_HOUR_CAP);
    const wait = f.rest(v(2, 1), loc(999));
    expect(wait).toBe(3_600_000 - FOLLOW_HOUR_CAP * FOLLOW_SPACING_MS);
    vi.advanceTimersByTime(wait - 1);
    expect(read).toHaveBeenCalledTimes(FOLLOW_HOUR_CAP);
    vi.advanceTimersByTime(1);
    expect(read).toHaveBeenCalledTimes(FOLLOW_HOUR_CAP + 1);
  });

  it('waits out a reading pause of the guard and then asks again for the same verse', () => {
    const { f, read } = follower();
    f.rest(v(1, 1), loc(1));
    f.pause(5 * 60_000);
    expect(f.pausedTill()).toBe(Date.now() + 5 * 60_000);
    expect(f.rest(v(1, 1), loc(1))).toBe(5 * 60_000);
    vi.advanceTimersByTime(5 * 60_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(f.pausedTill()).toBe(0);
  });

  it('stops at the minute cap of all following panes (QA2 #7)', () => {
    const { f, read } = follower();
    for (let i = 0; i < FOLLOW_MINUTE_CAP; i++) {
      f.rest(v(1, 1) + i, loc(i + 1));
      vi.advanceTimersByTime(FOLLOW_SPACING_MS);
    }
    expect(read).toHaveBeenCalledTimes(FOLLOW_MINUTE_CAP);
    const wait = f.rest(v(2, 1), loc(999));
    expect(wait).toBe(60_000 - FOLLOW_MINUTE_CAP * FOLLOW_SPACING_MS);
    vi.advanceTimersByTime(wait);
    expect(read).toHaveBeenCalledTimes(FOLLOW_MINUTE_CAP + 1);
  });

  it('shares the caps and the guard’s pause between the following panes (QA2 #7)', () => {
    const budget = new FollowBudget();
    const panes = Array.from({ length: 5 }, () => follower({ budget }));
    // Five panes following the same rests read each its own section: together at most the minute cap.
    for (let i = 0; i < 20; i++) {
      for (const p of panes) p.f.rest(v(1, 1) + i, loc(100 + i));
      vi.advanceTimersByTime(FOLLOW_SPACING_MS);
    }
    const total = () => panes.reduce((n, p) => n + p.read.mock.calls.length, 0);
    // One pane alone would have read 20 sections in these 40 s; all five together read as many.
    expect(total()).toBe(FOLLOW_MINUTE_CAP);
    // One pane hears of a reading pause: the others (their reads still waiting) wait for it too.
    panes[0]!.f.pause(5 * 60_000);
    panes[1]!.f.rest(v(3, 1), loc(500));
    expect(panes[1]!.f.pausedTill()).toBe(Date.now() + 5 * 60_000);
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(total()).toBe(FOLLOW_MINUTE_CAP);
    vi.advanceTimersByTime(1);
    expect(total()).toBeGreaterThan(FOLLOW_MINUTE_CAP);
  });

  it('a rest back on the verse handled last drops the read still waiting (QA2 #3)', () => {
    const { f, read } = follower();
    f.rest(v(1, 1), loc(1));
    vi.advanceTimersByTime(300);
    // B waits for the spacing; the reader goes back to A before it is read.
    expect(f.rest(v(1, 2), loc(2))).toBeGreaterThan(0);
    vi.advanceTimersByTime(300);
    expect(f.rest(v(1, 1), loc(1))).toBe(0);
    vi.advanceTimersByTime(FOLLOW_SPACING_MS * 3);
    expect(read.mock.calls.map((c) => c[0].sectionId)).toEqual([1]);
  });

  it('asks again by itself when the guard’s reading pause ends (QA2 #8)', () => {
    let resting = true;
    const { f, read } = follower({ resting: () => resting });
    f.rest(v(1, 1), loc(1));
    // The read is refused with a reading pause: no further rest comes while the reader waits.
    f.pause(5 * 60_000);
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(read.mock.calls.map((c) => c[0].sectionId)).toEqual([1, 1]);
    // A pause that ends while the leader scrolls: dropped, the next rest decides.
    f.pause(60_000);
    resting = false;
    vi.advanceTimersByTime(60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('a passage the user opened replaces the waiting read, also after a reading pause', () => {
    const { f, read, show } = follower({ cachedSections: [9] });
    f.rest(v(1, 1), loc(1));
    vi.advanceTimersByTime(300);
    expect(f.rest(v(1, 2), loc(2))).toBeGreaterThan(0);
    // The user steps to another passage on 1:2: the read waiting for it is off, and so is the next rest there.
    f.supersede(v(1, 2));
    vi.advanceTimersByTime(FOLLOW_SPACING_MS * 3);
    expect(f.rest(v(1, 2), loc(2))).toBe(0);
    expect(read.mock.calls.map((c) => c[0].sectionId)).toEqual([1]);
    expect(show).not.toHaveBeenCalled();
    // The same while a refused read waits for the end of the guard's pause.
    f.rest(v(1, 3), loc(3));
    f.pause(5 * 60_000);
    f.supersede(v(1, 3));
    vi.advanceTimersByTime(10 * 60_000);
    expect(read.mock.calls.map((c) => c[0].sectionId)).toEqual([1, 3]);
    // The next verse is followed as before.
    f.rest(v(1, 4), loc(4));
    expect(read.mock.calls.map((c) => c[0].sectionId)).toEqual([1, 3, 4]);
  });

  it('counts reads the user asks for in the spacing; reset follows the same verse again', () => {
    const { f, read } = follower();
    f.noteRead();
    expect(f.rest(v(1, 1), loc(1))).toBe(FOLLOW_SPACING_MS);
    vi.advanceTimersByTime(FOLLOW_SPACING_MS);
    expect(read).toHaveBeenCalledTimes(1);
    f.reset();
    vi.advanceTimersByTime(FOLLOW_SPACING_MS);
    f.rest(v(1, 1), loc(1));
    expect(read).toHaveBeenCalledTimes(2);
  });
});

// ---- The coupler and the follower together -------------------------------------------------------

/** Verse keys of Romans (433 verses) as one long chapter list, 40 px per verse. */
const ROMANS = [32, 29, 31, 25, 21, 23, 25, 39, 33, 21, 36, 21, 14, 23, 33, 27].flatMap((n, c) => Array.from({ length: n }, (_, i) => v(c + 1, i + 1)));
const VERSE_PX = 40;

/** A frame clock on vitest's fake timers (one frame = 16 ms). */
const fakeClock: CouplerClock = {
  frame: (cb) => {
    const h = setTimeout(cb, 16);
    return () => clearTimeout(h);
  },
  timer: (cb, ms) => {
    const h = setTimeout(cb, ms);
    return () => clearTimeout(h);
  },
  now: () => Date.now(),
};

function leaderPane(id: string) {
  const tops = ROMANS.map((_, i) => i * VERSE_PX);
  const heights = ROMANS.map(() => VERSE_PX);
  const max = ROMANS.length * VERSE_PX - 400;
  let top = 0;
  const geometry = (): PaneGeometry => ({ ...arrayGeometry(tops, heights, max), keys: ROMANS, keysVersion: 1 });
  const pane: CouplerPane = { id, geometry, scrollTop: () => top, scrollTo: (y) => (top = Math.max(0, Math.min(max, Math.round(y)))) };
  return {
    pane,
    set: (y: number) => (top = Math.max(0, Math.min(max, y))),
    get top() {
      return top;
    },
    max,
  };
}

/** The split view's wiring: coupler settle → `atRest` → the work pane's follower (every verse cited in its own section). */
function wired() {
  const reads: { at: number; key: number; resting: boolean }[] = [];
  let rests = 0;
  let lastKey = 0;
  const f = new WorkFollower(
    {
      now: () => Date.now(),
      timer: fakeClock.timer,
      resting: () => k.resting(),
      cached: () => false,
      show: () => undefined,
      read: (l) => reads.push({ at: Date.now(), key: l.canonFrom, resting: k.resting() }),
    },
    new FollowBudget(),
  );
  const k: Coupler = new Coupler(fakeClock, {
    onSettle: (info) => {
      const key = atRest(k, info);
      if (key == null) return;
      rests += 1;
      lastKey = key;
      f.rest(key, { sectionId: key, blockId: key, canonFrom: key, canonTo: key });
    },
  });
  const lead = leaderPane('main');
  k.add(lead.pane, true);
  k.claim('main');
  vi.advanceTimersByTime(20);
  return { k, lead, reads, f, rests: () => rests, lastKey: () => lastKey };
}

/** Scrolls the leader by `step` px every 16 ms for `ms`, as a wheel or a dragged scroll bar does. */
function scroll(w: ReturnType<typeof wired>, ms: number, step: number) {
  for (let t = 0; t < ms; t += 16) {
    w.lead.set(w.lead.top + step >= w.lead.max ? 0 : w.lead.top + step);
    w.k.scrolled('main');
    vi.advanceTimersByTime(16);
  }
}

describe('follow verse with the scroll coupler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it('never reads while the leader scrolls, also when a chapter loads mid-scroll; one read at the rest', () => {
    const w = wired();
    const before = w.reads.length;
    scroll(w, 5000, 6);
    // A chapter appended while scrolling makes the coupler align its panes: a settle, but no rest.
    w.k.changed('main');
    scroll(w, 2000, 6);
    expect(w.reads.length).toBe(before);
    vi.advanceTimersByTime(200);
    expect(w.reads.length).toBe(before + 1);
    expect(w.reads.at(-1)!.key).toBe(w.lastKey());
  });

  it('half an hour through Romans with short stops: at most one read per rest, below 40 a minute and 600 an hour', () => {
    const w = wired();
    const start = Date.now();
    const restsBefore = w.rests();
    const readsBefore = w.reads.length;
    // Scroll 1.2 s, stop 0.4 s (a rest after 150 ms), again and again, for 30 minutes.
    while (Date.now() - start < 30 * 60_000) {
      scroll(w, 1200, 5);
      vi.advanceTimersByTime(400);
    }
    const rests = w.rests() - restsBefore;
    const reads = w.reads.slice(readsBefore);
    expect(rests).toBeGreaterThan(1000);
    expect(reads.length).toBeLessThanOrEqual(rests);
    expect(reads.length).toBeLessThanOrEqual(FOLLOW_HOUR_CAP);
    expect(reads.length).toBeLessThan(600);
    let perMinute = 0;
    for (let i = 0, j = 0; i < reads.length; i++) {
      while (reads[i]!.at - reads[j]!.at >= 60_000) j += 1;
      perMinute = Math.max(perMinute, i - j + 1);
    }
    expect(perMinute).toBeLessThanOrEqual(FOLLOW_MINUTE_CAP);
    // Every read happened while the leader rested, and never sooner than the spacing after the one before.
    expect(reads.every((r) => r.resting)).toBe(true);
    expect(reads.every((r, i) => i === 0 || r.at - reads[i - 1]!.at >= FOLLOW_SPACING_MS)).toBe(true);
  }, 120_000);
});
