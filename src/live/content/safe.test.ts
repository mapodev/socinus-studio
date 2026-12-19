/** Safe areas (package S3): one source for the card slots, the 9:16 lower third and S2's slide layouts. */
import { describe, expect, it } from 'vitest';
import { PORTRAIT_COVERED } from '../../panels/slides/themes';
import { lowerThirdBox, SAFE_MARGIN } from '../overlay';
import { PLATFORM_ZONES } from '../scene/snap';
import { ALL_ZONES, coveredInBox, inside, safeEdges, safeRect, TITLE_SAFE, zoneEdges, zonesFor } from './safe';

const PORTRAIT = { w: 1080, h: 1920 };
const LANDSCAPE = { w: 1920, h: 1080 };
const px = (r: { x: number; y: number; w: number; h: number }, base: { w: number; h: number }) => ({ x: r.x * base.w, y: r.y * base.h, w: r.w * base.w, h: r.h * base.h });

describe('safe areas', () => {
  it("agrees with the slides' portrait layout (S2's PORTRAIT_COVERED) on the covered parts", () => {
    expect(zoneEdges(PORTRAIT, ALL_ZONES)).toEqual(PORTRAIT_COVERED);
    expect(ALL_ZONES).toBe(PLATFORM_ZONES);
  });

  it('keeps the title-safe margin of the lower third in every format', () => {
    expect(TITLE_SAFE).toBe(SAFE_MARGIN);
    expect(safeEdges(LANDSCAPE)).toEqual({ top: 54, right: 54, bottom: 54, left: 54 });
    // Portrait: the wider of title-safe and the apps' parts on each edge.
    expect(safeEdges(PORTRAIT)).toEqual({ top: 135, right: 162, bottom: 500, left: 54 });
  });

  it('counts the platforms routed to a portrait format, all of them when none is known', () => {
    const portrait = { id: 'portrait', base: PORTRAIT };
    expect(zonesFor({ id: 'landscape', base: LANDSCAPE }, [{ preset: 'tiktok', output: 'landscape' }])).toEqual([]);
    expect(zonesFor(portrait).map((z) => z.id)).toEqual(['tiktok', 'shorts']);
    expect(zonesFor(portrait, [{ preset: 'youtubeShorts', output: 'portrait' }]).map((z) => z.id)).toEqual(['shorts']);
    expect(zonesFor(portrait, [{ preset: 'youtubeShorts', output: 'portrait', enabled: false }]).map((z) => z.id)).toEqual(['tiktok', 'shorts']);
    expect(zonesFor(portrait, [{ preset: 'youtube', output: 'portrait' }]).map((z) => z.id)).toEqual(['tiktok', 'shorts']);
    expect(zonesFor(portrait, [{ preset: 'instagram', output: 'portrait' }]).map((z) => z.id)).toEqual(['tiktok']);
  });

  it("puts the 9:16 verse lower third above the apps' captions and beside their buttons", () => {
    const box = px(lowerThirdBox(PORTRAIT), PORTRAIT);
    expect(inside(box, safeRect(PORTRAIT))).toBe(true);
    expect(box.y + box.h).toBeCloseTo(PORTRAIT.h - PORTRAIT_COVERED.bottom);
    expect(box.x + box.w).toBeCloseTo(PORTRAIT.w - PORTRAIT_COVERED.right);
    expect(coveredInBox(box, PORTRAIT, ALL_ZONES)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it('leaves the 16:9 lower third where it was', () => {
    const box = px(lowerThirdBox(LANDSCAPE), LANDSCAPE);
    expect(box.x).toBeCloseTo(54);
    expect(box.w).toBeCloseTo(1920 - 108);
    expect(box.y + box.h).toBeCloseTo(1080 - 54);
  });

  it('says which parts of a box the apps cover', () => {
    const full = { x: 0, y: 0, w: 1080, h: 1920 };
    expect(coveredInBox(full, PORTRAIT, ALL_ZONES)).toEqual(PORTRAIT_COVERED);
    expect(coveredInBox(full, PORTRAIT, [])).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    expect(coveredInBox({ x: 100, y: 1500, w: 900, h: 300 }, PORTRAIT, ALL_ZONES)).toEqual({ top: 0, right: 82, bottom: 300, left: 0 });
  });
});
