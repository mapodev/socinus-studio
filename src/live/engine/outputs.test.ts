import { describe, expect, it } from 'vitest';
import { videoSettings } from '../encode';
import { codecFor, lagStep, lagging, outputFrameSlot, reducedVideo } from './outputs';

describe('frame thinning', () => {
  it('an output at the clock rate takes every frame, one at half the rate every second', () => {
    expect([0, 1, 2, 3].map((i) => outputFrameSlot(i, 30, 30))).toEqual([0, 1, 2, 3]);
    expect([0, 1, 2, 3, 4, 5].map((i) => outputFrameSlot(i, 60, 30))).toEqual([0, 0, 1, 1, 2, 2]);
    // 25 next to 30: five of six clock frames, none twice.
    const slots = Array.from({ length: 31 }, (_, i) => outputFrameSlot(i, 30, 25));
    expect(new Set(slots).size).toBe(26);
    expect(slots.at(-1)).toBe(25);
  });
});

describe('lag fallback', () => {
  it('lags with more than 5 % and at least two dropped frames in a second', () => {
    expect(lagging(30, 0)).toBe(false);
    expect(lagging(29, 1)).toBe(false);
    expect(lagging(28, 2)).toBe(true);
    expect(lagging(100, 3)).toBe(false);
  });

  it('reduces the secondary output first, stops it when it is small, never touches the primary', () => {
    const land = { active: true, width: 1920, height: 1080 };
    expect(lagStep([land, { active: true, width: 1080, height: 1920 }])).toEqual({ index: 1, action: 'reduce' });
    expect(lagStep([land, { active: true, width: 720, height: 1280 }])).toEqual({ index: 1, action: 'stop' });
    expect(lagStep([land, { active: false, width: 720, height: 1280 }])).toBeNull();
    expect(lagStep([land])).toBeNull();
  });

  it('a reduced output keeps its aspect and rate at 720p with a lower bitrate and level', () => {
    expect(reducedVideo(videoSettings('1080p30', 'portrait'))).toEqual({ width: 720, height: 1280, fps: 30, kbps: 5300, codec: 'avc1.4d401f' });
    expect(reducedVideo({ width: 1080, height: 1080, fps: 30, kbps: 6000, codec: codecFor(1080, 1080, 30) })).toMatchObject({ width: 720, height: 720 });
    const small = videoSettings('720p30', 'portrait');
    expect(reducedVideo(small)).toBe(small);
  });
});
