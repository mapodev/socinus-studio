import { describe, expect, it, vi } from 'vitest';
import { Coupler, type CouplerClock, type CouplerPane, type PaneGeometry } from './coupler';
import { arrayGeometry } from './syncOffset';
import type { SyncKey } from './syncPoints';

/** A clock whose frames and timers run only when the test says so. */
function fakeClock() {
  let now = 0;
  let frames: (() => void)[] = [];
  let timers: { at: number; cb: () => void }[] = [];
  const clock: CouplerClock = {
    frame: (cb) => {
      frames.push(cb);
      return () => {
        frames = frames.filter((f) => f !== cb);
      };
    },
    timer: (cb, ms) => {
      const t = { at: now + ms, cb };
      timers.push(t);
      return () => {
        timers = timers.filter((x) => x !== t);
      };
    },
    now: () => now,
  };
  return {
    clock,
    /** Runs the pending frames (once). */
    frame() {
      const f = frames;
      frames = [];
      for (const cb of f) cb();
    },
    advance(ms: number) {
      now += ms;
      const due = timers.filter((t) => t.at <= now);
      timers = timers.filter((t) => t.at > now);
      for (const t of due) t.cb();
    },
  };
}

/** A pane of verses with the given keys and heights; scrolling records every offset set. */
function fakePane(id: string, keys: SyncKey[], heights: number[], view = 200) {
  const tops: number[] = [];
  let y = 0;
  for (const h of heights) {
    tops.push(y);
    y += h;
  }
  let top = 0;
  let version = 1;
  const geometry = (): PaneGeometry => ({ ...arrayGeometry(tops, heights, Math.max(0, y - view)), keys, keysVersion: version });
  const set: number[] = [];
  const pane: CouplerPane = {
    id,
    geometry,
    scrollTop: () => top,
    scrollTo: (v) => {
      top = Math.round(Math.min(Math.max(0, v), Math.max(0, y - view)));
      set.push(top);
      return top;
    },
  };
  return {
    pane,
    set,
    get top() {
      return top;
    },
    /** The user (or the view) scrolls this pane without the coupler. */
    scroll(v: number) {
      top = v;
    },
    bump() {
      version += 1;
    },
  };
}

const keys = (n: number, from = 1): SyncKey[] => Array.from({ length: n }, (_, i) => 43003000 + from + i);

describe('Coupler', () => {
  it('lets followers follow the leader once per frame and drops their echoes', () => {
    const c = fakeClock();
    const onMeasure = vi.fn();
    const k = new Coupler(c.clock, { onMeasure });
    const a = fakePane('a', keys(10), Array(10).fill(100));
    const b = fakePane('b', keys(10), Array(10).fill(50));
    k.add(a.pane, true);
    k.add(b.pane, true);
    c.frame();
    expect(k.leader()).toBe('a');
    a.scroll(300);
    k.scrolled('a');
    k.scrolled('a');
    expect(b.set).toEqual([]);
    c.frame();
    expect(b.top).toBe(150);
    // The follower's own scroll event is an echo: the leader stays.
    k.scrolled('b');
    expect(k.leader()).toBe('a');
    expect(onMeasure).toHaveBeenCalledWith('lag', expect.any(Number));
  });

  it('aligns verse-exactly at rest', () => {
    const c = fakeClock();
    const onSettle = vi.fn();
    const k = new Coupler(c.clock, { onSettle });
    // B has an extra verse at index 2 (no key): linear while scrolling, exact at rest.
    const a = fakePane('a', keys(6), Array(6).fill(100));
    const b = fakePane('b', [...keys(2), null, ...keys(4, 3)], [100, 100, 300, 100, 100, 100, 100]);
    k.add(a.pane, true);
    k.add(b.pane, true);
    c.frame();
    a.scroll(150);
    k.scrolled('a');
    c.frame();
    // While scrolling, the follower runs through its extra verse between the anchors (100↔100, 200↔500).
    expect(b.top).toBe(300);
    c.advance(150);
    // At rest: leader top verse index 1 (key 2) at fraction 0.5 → follower index 1 at fraction 0.5.
    expect(b.top).toBe(150);
    expect(onSettle).toHaveBeenCalledWith({ leader: 'a', key: 43003002, rest: true });
  });

  it('makes the touched coupled pane the leader; decoupled panes neither lead nor follow', () => {
    const c = fakeClock();
    const k = new Coupler(c.clock);
    const a = fakePane('a', keys(10), Array(10).fill(100));
    const b = fakePane('b', keys(10), Array(10).fill(100));
    const d = fakePane('d', keys(10), Array(10).fill(100));
    k.add(a.pane, true);
    k.add(b.pane, true);
    k.add(d.pane, false);
    c.frame();
    k.touch('b');
    expect(k.leader()).toBe('b');
    b.scroll(400);
    k.scrolled('b');
    c.frame();
    expect(a.top).toBe(400);
    expect(d.top).toBe(0);
    k.touch('d');
    expect(k.leader()).toBe('b');
    d.scroll(100);
    k.scrolled('d');
    c.frame();
    expect(a.top).toBe(400);
  });

  it('aligns a pane once when it is coupled again or its content changes', () => {
    const c = fakeClock();
    const k = new Coupler(c.clock);
    const a = fakePane('a', keys(10), Array(10).fill(100));
    const b = fakePane('b', keys(10), Array(10).fill(100));
    k.add(a.pane, true);
    k.add(b.pane, false);
    c.frame();
    a.scroll(300);
    k.scrolled('a');
    c.frame();
    c.advance(200);
    expect(b.top).toBe(0);
    k.setCoupled('b', true);
    c.frame();
    expect(b.top).toBe(300);
    b.scroll(0);
    b.bump();
    k.changed('b');
    c.frame();
    expect(b.top).toBe(300);
  });

  it('builds the anchors of a pair once per verse list', () => {
    const c = fakeClock();
    const k = new Coupler(c.clock);
    const a = fakePane('a', keys(5), Array(5).fill(100));
    const b = fakePane('b', keys(5), Array(5).fill(100));
    k.add(a.pane, true);
    k.add(b.pane, true);
    const ga = a.pane.geometry()!;
    const gb = b.pane.geometry()!;
    const first = k.pointsOf('a', ga, 'b', gb);
    expect(k.pointsOf('a', ga, 'b', gb)).toBe(first);
    b.bump();
    expect(k.pointsOf('a', ga, 'b', b.pane.geometry()!)).not.toBe(first);
  });

  it('hands the lead on when the leader goes and keeps three panes in step', () => {
    const c = fakeClock();
    const k = new Coupler(c.clock);
    const panes = ['a', 'b', 'c'].map((id) => fakePane(id, keys(10), Array(10).fill(100)));
    for (const p of panes) k.add(p.pane, true);
    c.frame();
    panes[0]!.scroll(500);
    k.scrolled('a');
    c.frame();
    expect(panes[1]!.top).toBe(500);
    expect(panes[2]!.top).toBe(500);
    k.remove('a');
    expect(k.leader()).toBe('b');
  });

  it('aligns the followers to a pane that claims the lead (a programmatic move)', () => {
    const c = fakeClock();
    const k = new Coupler(c.clock);
    const a = fakePane('a', keys(10), Array(10).fill(100));
    const b = fakePane('b', keys(10), Array(10).fill(100));
    k.add(a.pane, true);
    k.add(b.pane, true);
    c.frame();
    // b jumps by itself; its scroll event comes before the claim and is dropped as a follower's.
    b.scroll(600);
    k.scrolled('b');
    k.claim('b');
    expect(k.leader()).toBe('b');
    c.frame();
    expect(a.top).toBe(600);
  });

  it('keeps titles side by side above the first verse at rest', () => {
    const c = fakeClock();
    const k = new Coupler(c.clock);
    const a = fakePane('a', keys(10), Array(10).fill(100));
    const b = fakePane('b', keys(10), Array(10).fill(100));
    k.add(a.pane, true);
    k.add(b.pane, true);
    c.frame();
    a.scroll(0);
    k.scrolled('a');
    c.frame();
    c.advance(150);
    expect(b.top).toBe(0);
  });

  it('rests only while no scroll of the leader is pending (work panes read at rest only, plan 1.0.0 PC4)', () => {
    const c = fakeClock();
    const atSettle: [boolean, boolean][] = [];
    const k: Coupler = new Coupler(c.clock, { onSettle: (info) => atSettle.push([k.resting(), info.rest === true]) });
    const a = fakePane('a', keys(10), Array(10).fill(100));
    const b = fakePane('b', keys(10), Array(10).fill(50));
    k.add(a.pane, true);
    k.add(b.pane, true);
    c.frame();
    expect(k.resting()).toBe(true);
    a.scroll(120);
    k.scrolled('a');
    expect(k.resting()).toBe(false);
    // A pane that changes while the leader scrolls is aligned at once: a settle, but no rest.
    k.changed('b');
    c.frame();
    c.advance(100);
    expect(k.resting()).toBe(false);
    c.advance(60);
    expect(k.resting()).toBe(true);
    // Only the idle timer after the leader's own scrolling counts as a rest (`info.rest`).
    expect(atSettle).toEqual([
      [true, false],
      [false, false],
      [true, true],
    ]);
  });
});
