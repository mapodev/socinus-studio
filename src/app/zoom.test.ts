import { describe, expect, it } from 'vitest';
import { ZOOM_MAX, ZOOM_MIN, clampZoom, stepZoom, zoomLabel } from './zoom';

describe('zoom', () => {
  it('steps by 10 % without float drift', () => {
    let z = 1;
    for (let i = 0; i < 3; i += 1) z = stepZoom(z, 1);
    expect(z).toBe(1.3);
    for (let i = 0; i < 6; i += 1) z = stepZoom(z, -1);
    expect(z).toBe(0.7);
  });
  it('stays within bounds', () => {
    expect(stepZoom(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
    expect(stepZoom(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
    expect(clampZoom(9)).toBe(ZOOM_MAX);
    expect(clampZoom(0.1)).toBe(ZOOM_MIN);
  });
  it('repairs saved garbage', () => {
    expect(clampZoom(undefined)).toBe(1);
    expect(clampZoom(NaN)).toBe(1);
    expect(clampZoom('2')).toBe(1);
  });
  it('formats a percentage', () => {
    expect(zoomLabel(1.1)).toBe('110 %');
  });
});
