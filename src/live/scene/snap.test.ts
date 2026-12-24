import { describe, expect, it } from 'vitest';
import { insetRect, PLATFORM_ZONES, SAFE_AREAS, snapRect, snapTargets, snapValue } from './snap';

const FHD = { w: 1920, h: 1080 };

describe('snap targets', () => {
  it('has canvas edges and centre lines by default', () => {
    const t = snapTargets(FHD);
    expect(t.x.map((l) => l.pos).sort((a, b) => a - b)).toEqual([0, 960, 1920]);
    expect(t.y.map((l) => l.pos).sort((a, b) => a - b)).toEqual([0, 540, 1080]);
  });

  it('adds safe areas, platform zones and other items', () => {
    const t = snapTargets(FHD, { canvas: false, safe: 'title', others: [{ x: 100, y: 100, w: 200, h: 100 }] });
    expect(t.x.filter((l) => l.kind === 'safe').map((l) => Math.round(l.pos * 1000) / 1000)).toEqual([96, 1824]);
    expect(t.x.filter((l) => l.kind === 'item').map((l) => l.pos)).toEqual([100, 300, 200]);
    const tiktok = PLATFORM_ZONES.find((z) => z.id === 'tiktok')!;
    const v = snapTargets({ w: 1080, h: 1920 }, { canvas: false, platform: tiktok });
    expect(v.y.map((l) => Math.round(l.pos))).toEqual([Math.round(1920 * 0.07), Math.round(1920 * (1 - 0.26))]);
  });

  it('describes the uncovered rectangle of an inset', () => {
    const r = insetRect(FHD, SAFE_AREAS.action);
    const expected = { x: 67.2, y: 37.8, w: 1785.6, h: 1004.4 };
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(r[k]).toBeCloseTo(expected[k], 6);
  });
});

describe('snapping', () => {
  const t = snapTargets(FHD);

  it('moves a box onto the nearest line within the threshold, per axis', () => {
    // Left edge 5 px right of the canvas edge; vertical centre 3 px above the middle.
    const r = snapRect({ x: 5, y: 437, w: 400, h: 200 }, t, 8);
    expect(r.dx).toBe(-5);
    expect(r.dy).toBe(3);
    expect(r.guides).toEqual([
      { axis: 'x', pos: 0, kind: 'edge' },
      { axis: 'y', pos: 540, kind: 'centre' },
    ]);
  });

  it('leaves a box alone outside the threshold', () => {
    expect(snapRect({ x: 50, y: 50, w: 100, h: 100 }, t, 8)).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it('snaps a single dragged edge', () => {
    expect(snapValue(1915, 'x', t, 8)).toEqual({ value: 1920, guide: { axis: 'x', pos: 1920, kind: 'edge' } });
    expect(snapValue(1900, 'x', t, 8)).toEqual({ value: 1900, guide: null });
  });
});
