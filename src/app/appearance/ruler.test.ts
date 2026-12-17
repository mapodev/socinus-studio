/** Reading ruler geometry (FEATURES C6): pointer placement, keyboard steps, bounds. */
import { describe, expect, it } from 'vitest';
import { bandAtPointer, bandHeight, bandStart, clampBand, stepBand, type RulerBox } from './ruler';

const box: RulerBox = { viewport: 600, line: 30, lines: 2 };

describe('reading ruler', () => {
  it('is as tall as its lines, never taller than the view', () => {
    expect(bandHeight(box)).toBe(60);
    expect(bandHeight({ ...box, lines: 5 })).toBe(150);
    expect(bandHeight({ viewport: 100, line: 30, lines: 5 })).toBe(100);
  });

  it('starts a third down the view', () => {
    expect(bandStart(box)).toBe(170);
  });

  it('centres on the pointer and stays inside the view', () => {
    expect(bandAtPointer(300, box)).toBe(270);
    expect(bandAtPointer(5, box)).toBe(0);
    expect(bandAtPointer(599, box)).toBe(540);
    expect(clampBand(-40, box)).toBe(0);
    expect(clampBand(1000, box)).toBe(540);
  });

  it('moves one line per arrow key', () => {
    const scroll = { top: 400, max: 2000 };
    expect(stepBand(170, 1, box, scroll)).toEqual({ top: 200, scroll: 400 });
    expect(stepBand(170, -1, box, scroll)).toEqual({ top: 140, scroll: 400 });
  });

  it('scrolls the text a line at the edges instead of leaving the view', () => {
    expect(stepBand(540, 1, box, { top: 400, max: 2000 })).toEqual({ top: 540, scroll: 430 });
    expect(stepBand(0, -1, box, { top: 400, max: 2000 })).toEqual({ top: 0, scroll: 370 });
    // Part of a line left before the edge: the band reaches it, the text scrolls the rest.
    expect(stepBand(520, 1, box, { top: 400, max: 2000 })).toEqual({ top: 540, scroll: 410 });
  });

  it('stops at the start and the end of the text', () => {
    expect(stepBand(0, -1, box, { top: 0, max: 2000 })).toEqual({ top: 0, scroll: 0 });
    expect(stepBand(540, 1, box, { top: 2000, max: 2000 })).toEqual({ top: 540, scroll: 2000 });
    expect(stepBand(540, 1, box, { top: 1990, max: 2000 })).toEqual({ top: 540, scroll: 2000 });
  });
});
