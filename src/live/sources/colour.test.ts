/** Colour sources (package D): which the worker draws, painted gradients and their geometry. */
import { describe, expect, it } from 'vitest';
import { newVideoFilter } from '../filters/model';
import { checkShow, type ColourSource } from '../scene/model';
import { colourPainter, drawGradient, gradientSize, gradientStops, isPaintedColour, linearLine, MAX_GRADIENT_PIXELS } from './colour';
import { workerSourceOf } from './feed';
import { env, fakeCanvases, fakeContext, type FakeBitmap } from './testFakes';

const colour = (patch: Partial<ColourSource> = {}): ColourSource => ({ id: 'c', kind: 'colour', name: '', colour: '#ff0000', colour2: '#0000ff', angle: 90, shape: 'linear', stops: [], ...patch });

describe('colour sources', () => {
  it('leaves solid colours and plain linear gradients to the worker and paints the rest', () => {
    expect(isPaintedColour(colour({ colour2: null, shape: 'radial', stops: [{ colour: '#ffffff', at: 0.5 }] }))).toBe(false);
    expect(isPaintedColour(colour())).toBe(false);
    expect(isPaintedColour(colour({ shape: 'radial' }))).toBe(true);
    expect(isPaintedColour(colour({ stops: [{ colour: '#ffffff', at: 0.5 }] }))).toBe(true);
    expect(workerSourceOf(colour())).toMatchObject({ feed: 'colour', angle: 90 });
    expect(workerSourceOf(colour({ shape: 'radial' }))).toEqual({ id: 'c', feed: 'bitmap' });
  });

  it('paints a colour with switched-on video filters, so the worker can filter its picture (package O)', () => {
    const blur = newVideoFilter('blur', 'b');
    expect(isPaintedColour(colour({ colour2: null, filters: [blur] }))).toBe(true);
    expect(workerSourceOf(colour({ colour2: null, filters: [blur] }))).toEqual({ id: 'c', feed: 'bitmap', filters: [{ kind: 'blur', radius: 8 }] });
    // Switched off, or a LUT without its file: drawn by the worker as before, nothing to filter.
    expect(isPaintedColour(colour({ colour2: null, filters: [{ ...blur, on: false }] }))).toBe(false);
    expect(workerSourceOf(colour({ colour2: null, filters: [newVideoFilter('lut', 'l')] }))).toMatchObject({ feed: 'colour' });
    expect(workerSourceOf(colour({ colour2: null, filters: [newVideoFilter('lut', 'l')] }))).not.toHaveProperty('filters');
    // Other kinds carry their chain.
    expect(workerSourceOf({ id: 'cam', kind: 'camera', name: '', deviceId: '', mirror: false, filters: [newVideoFilter('chromaKey', 'k')] })).toMatchObject({ feed: 'video', filters: [{ kind: 'chromaKey', similarity: 0.4 }] });
  });

  it('sorts the stops between both ends and keeps equal positions in order (a hard edge)', () => {
    const s = colour({
      stops: [
        { colour: '#222222', at: 0.7 },
        { colour: '#111111', at: 0.3 },
        { colour: '#333333', at: 0.3 },
      ],
    });
    expect(gradientStops(s).map((x) => [x.colour, x.at])).toEqual([
      ['#ff0000', 0],
      ['#111111', 0.3],
      ['#333333', 0.3],
      ['#222222', 0.7],
      ['#0000ff', 1],
    ]);
  });

  it('lays the linear gradient line like the worker shader (CSS angles)', () => {
    // 90° = to the right over the whole width; 0° = upwards over the height.
    expect(linearLine(90, 200, 100)).toEqual({ x0: 0, y0: expect.closeTo(50), x1: 200, y1: expect.closeTo(50) });
    const up = linearLine(0, 200, 100);
    expect([up.x0, up.y0, up.x1, up.y1].map((v) => Math.round(v))).toEqual([100, 100, 100, 0]);
    // 45° in a 200×100 box: length |200·sin| + |100·cos| along (√½, −√½), through the centre.
    const d = linearLine(45, 200, 100);
    expect(Math.hypot(d.x1 - d.x0, d.y1 - d.y0)).toBeCloseTo(300 * Math.SQRT1_2);
    expect((d.x0 + d.x1) / 2).toBeCloseTo(100);
    expect((d.y0 + d.y1) / 2).toBeCloseTo(50);
  });

  it('paints a radial gradient as an ellipse reaching the corners', () => {
    const ctx = fakeContext();
    drawGradient(ctx as unknown as OffscreenCanvasRenderingContext2D, colour({ shape: 'radial', stops: [{ colour: '#00ff00', at: 0.5 }] }), 400, 100);
    const ops = ctx.calls.map((c) => c.op);
    expect(ops).toEqual(['setTransform', 'radialGradient', 'clearRect', 'fillRect', 'setTransform']);
    expect(ctx.calls[0]!.args).toEqual([1, 0, 0, 0.25, 0, 0]);
    expect(ctx.calls[1]!.args).toEqual([200, 200, 0, 200, 200, 200 * Math.SQRT2]);
    const g = ctx.calls[3]!.fillStyle as { stops: [number, string][] };
    expect(g.stops).toEqual([
      [0, '#ff0000'],
      [0.5, '#00ff00'],
      [1, '#0000ff'],
    ]);
  });

  it('paints once per change, in the box aspect within the pixel budget', () => {
    const c = fakeCanvases();
    const sent: [FakeBitmap | null, number][] = [];
    const p = colourPainter((b, fade) => void sent.push([b as unknown as FakeBitmap, fade]), { canvas: c.make as never });
    const radial = colour({ shape: 'radial' });
    p.update(radial, env({ box: { w: 3840, h: 2160 } }));
    p.update({ ...radial, name: 'renamed' }, env({ box: { w: 3840, h: 2160 } }));
    expect(sent).toHaveLength(1);
    const size = gradientSize({ w: 3840, h: 2160 });
    expect(size.w * size.h).toBeLessThanOrEqual(MAX_GRADIENT_PIXELS);
    expect(size.w / size.h).toBeCloseTo(16 / 9, 2);
    expect([sent[0]![0]!.width, sent[0]![0]!.height]).toEqual([size.w, size.h]);
    p.update({ ...radial, colour: '#00ff00' }, env({ box: { w: 3840, h: 2160 } }));
    p.update({ ...radial, colour: '#00ff00' }, env({ box: { w: 400, h: 400 } }));
    expect(sent).toHaveLength(3);
    p.repaint();
    expect(sent).toHaveLength(4);
  });

  it('checks new fields: shape, stops (at most 8, positions 0..1)', () => {
    const r = checkShow({ schema: 1, sources: [{ id: 'c', kind: 'colour', colour2: '#FFFFFF', shape: 'radial', stops: [...Array(12)].map((_, i) => ({ colour: '#ABCDEF', at: i - 2 })) }] });
    if (!r.ok) throw new Error('expected a show');
    const s = r.show.sources[0] as ColourSource;
    expect(s.shape).toBe('radial');
    expect(s.stops).toHaveLength(8);
    expect(s.stops.map((x) => x.at)).toEqual([0, 0, 0, 1, 1, 1, 1, 1]);
    expect(s.stops[0]!.colour).toBe('#abcdef');
  });
});
