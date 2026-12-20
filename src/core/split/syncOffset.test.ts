import { describe, expect, it } from 'vitest';
import { buildSyncPoints } from './syncPoints';
import { anchorOf, arrayGeometry, clampOffset, contentEnd, followerOffset, maxOffsetOf, orientPoints, restOffset, settleTarget, type ListGeometry } from './syncOffset';

/** A list of verse heights starting at `start` (a chapter title above the first verse). */
function list(heights: readonly number[], opts: { start?: number; maxOffset?: number } = {}): ListGeometry {
  const tops: number[] = [];
  let y = opts.start ?? 0;
  for (const h of heights) {
    tops.push(y);
    y += h;
  }
  return arrayGeometry(tops, heights, opts.maxOffset);
}

describe('anchorOf', () => {
  const g = list([100, 50, 200]);
  it('gives the verse at the top edge and the fraction above it', () => {
    expect(anchorOf(0, g)).toEqual({ index: 0, fraction: 0 });
    expect(anchorOf(50, g)).toEqual({ index: 0, fraction: 0.5 });
    expect(anchorOf(100, g)).toEqual({ index: 1, fraction: 0 });
    expect(anchorOf(300, g)).toEqual({ index: 2, fraction: 0.75 });
  });
  it('clamps above the first and below the last verse; null for an empty list', () => {
    expect(anchorOf(-40, g)).toEqual({ index: 0, fraction: 0 });
    expect(anchorOf(Number.NaN, g)).toEqual({ index: 0, fraction: 0 });
    expect(anchorOf(999, g)).toEqual({ index: 2, fraction: 1 });
    expect(anchorOf(10, list([]))).toBeNull();
  });
  it('treats the area above the first verse (a title) as its start', () => {
    expect(anchorOf(30, list([100], { start: 60 }))).toEqual({ index: 0, fraction: 0 });
  });
  it('picks the last of several verses starting on one line', () => {
    expect(anchorOf(10, arrayGeometry([0, 0, 0, 40], [0, 0, 40, 40]))).toEqual({ index: 2, fraction: 0.25 });
  });
});

describe('clampOffset', () => {
  it('clamps to 0 and the largest offset, else the bottom of the last verse', () => {
    const g = list([100, 100, 100], { maxOffset: 120 });
    expect(clampOffset(-5, g)).toBe(0);
    expect(clampOffset(80, g)).toBe(80);
    expect(clampOffset(500, g)).toBe(120);
    const plain = list([100, 100, 100]);
    expect(contentEnd(plain)).toBe(300);
    expect(maxOffsetOf(plain)).toBe(300);
    expect(maxOffsetOf(list([10], { maxOffset: -30 }))).toBe(0);
  });
});

describe('followerOffset', () => {
  // Leader 4 verses, follower 5: follower verse 2 has no counterpart (an extra verse).
  const leader = list([100, 100, 100, 100]);
  const follower = list([50, 50, 80, 50, 50]);
  const points = orientPoints(buildSyncPoints([1, 2, 3, 4], [1, 2, null, 3, 4]), 'a');

  it('puts the follower on the counterpart at an anchor', () => {
    expect(followerOffset(0, points, leader, follower)?.offset).toBe(0);
    expect(followerOffset(100, points, leader, follower)?.offset).toBe(50);
    expect(followerOffset(200, points, leader, follower)?.offset).toBe(180);
  });
  it('interpolates linearly between anchors, passing the extra verse', () => {
    // Between leader 100..200 the follower runs 50..180 (verse 1 and the extra verse 2).
    expect(followerOffset(150, points, leader, follower)?.offset).toBe(115);
  });
  it('maps the last anchored verse onto its counterpart and clamps', () => {
    expect(followerOffset(350, points, leader, follower)?.offset).toBe(255);
    expect(followerOffset(400, points, leader, follower)?.offset).toBe(280);
    const short = list([50, 50, 80, 50, 50], { maxOffset: 200 });
    expect(followerOffset(400, points, leader, short)?.offset).toBe(200);
  });
  it('moves one to one outside the anchored range (titles level, unloaded neighbour chapters)', () => {
    // Follower: a neighbour chapter (3 verses, 300 px) and a 60 px title before the shared chapter.
    const lead = list([100, 100, 100], { start: 40 });
    const withBefore = list([100, 100, 100, 100, 100, 100, 100], { start: 0 });
    const keys = orientPoints(buildSyncPoints([4, 5, 6], [1, 2, 3, 4, 5, 6, 7]), 'a');
    // Leader at its title (0..40) ↔ follower just above its verse 4 (300), not at its own start.
    expect(followerOffset(0, keys, lead, withBefore)?.offset).toBe(260);
    expect(followerOffset(40, keys, lead, withBefore)?.offset).toBe(300);
    // Below the last anchored verse (leader content ends at 340) the follower does not race on.
    expect(followerOffset(340, keys, lead, withBefore)?.offset).toBe(600);
    const longer = list([100, 100, 100, 100], { start: 40 });
    expect(followerOffset(390, keys, longer, withBefore)?.offset).toBe(650);
  });
  it("follows from the counterpart's top past a last anchored verse without height of its own", () => {
    // Leader verses 2 and 3 start on one line (100); in the follower they are 100 px apart, so the
    // target moves from verse 2's place to verse 3's there, not a verse's height beyond it.
    const lead = arrayGeometry([0, 100, 100], [100, 0, 0]);
    const own = list([100, 100, 100]);
    const keys = orientPoints(buildSyncPoints([1, 2, 3], [1, 2, 3]), 'a');
    expect(followerOffset(100, keys, lead, own)?.offset).toBe(200);
    expect(followerOffset(99.5, keys, lead, own)?.offset).toBeCloseTo(99.5);
  });
  it('has no target without any anchor (the follower holds still)', () => {
    const none = orientPoints(buildSyncPoints([1, 2], [3, 4]), 'a');
    expect(followerOffset(200, none, leader, follower)).toBeNull();
    expect(restOffset(200, none, leader, follower)).toBeNull();
  });
  it('rests verse-exactly inside the anchored range and one to one outside it', () => {
    // Leader: a neighbour chapter (keys 1–3) the follower has not loaded, then the shared verses 4–6.
    const lead = list([100, 100, 100, 100, 100, 100]);
    const own = list([50, 80, 50], { start: 30 });
    const keys = orientPoints(buildSyncPoints([1, 2, 3, 4, 5, 6], [4, 5, 6]), 'a');
    expect(restOffset(450, keys, lead, own)).toBe(120);
    // Leader in its verse 2 (no counterpart, before the anchored range): one to one, clamped at 0.
    expect(restOffset(150, keys, lead, own)).toBe(0);
  });
  it('is null for an empty list', () => {
    expect(followerOffset(0, points, list([]), follower)).toBeNull();
  });
});

describe('settleTarget', () => {
  const leader = list([100, 100, 100, 100]);
  const follower = list([50, 50, 80, 50, 50]);
  const points = orientPoints(buildSyncPoints([1, 2, 3, 4], [1, 2, null, 3, 4]), 'a');

  it('makes the counterpart the top verse with the same fraction', () => {
    expect(settleTarget({ index: 1, fraction: 0.5 }, points, leader, follower)).toEqual({ index: 1, viewOffset: 25, offset: 75, counterpart: true });
    expect(settleTarget({ index: 2, fraction: 0 }, points, leader, follower)?.index).toBe(3);
  });
  it('interpolates by verse index for a verse without counterpart', () => {
    // Follower → leader: follower verse 2 has none; between anchors (1↔1) and (3↔2).
    const back = orientPoints(buildSyncPoints([1, 2, 3, 4], [1, 2, null, 3, 4]), 'b');
    const t = settleTarget({ index: 2, fraction: 0 }, back, follower, leader);
    expect(t?.counterpart).toBe(false);
    expect(t?.index).toBe(1);
    expect(t?.offset).toBeCloseTo(150);
  });
});
