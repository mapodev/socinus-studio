import { describe, expect, it } from 'vitest';
import { audioEncoderConfig, descriptionBytes, KEYFRAME_SECONDS, sameBytes, videoEncoderConfig, videoSettings, wantsKeyFrame } from './encode';
import { fadeAlpha } from './engine/fit';

describe('encoder settings', () => {
  it('H.264 for RTMP: avcC description, no B-frames, constant bitrate', () => {
    const c = videoEncoderConfig(videoSettings('720p30'));
    expect(c).toMatchObject({ width: 1280, height: 720, framerate: 30, bitrate: 4_500_000, latencyMode: 'realtime', bitrateMode: 'constant', avc: { format: 'avc' } });
    expect(c.codec).toBe('avc1.4d401f');
    expect(videoEncoderConfig(videoSettings('1080p30')).codec).toBe('avc1.640028');
  });

  it('portrait presets for the second output swap the size', () => {
    expect(videoSettings('1080p30', 'portrait')).toMatchObject({ width: 1080, height: 1920 });
    expect(videoSettings('720p30', 'portrait')).toMatchObject({ width: 720, height: 1280 });
  });

  it('AAC-LC stereo 48 kHz', () => {
    expect(audioEncoderConfig()).toEqual({ codec: 'mp4a.40.2', sampleRate: 48_000, numberOfChannels: 2, bitrate: 160_000 });
  });

  it('a key frame first, every 2 s and on request', () => {
    expect(KEYFRAME_SECONDS).toBe(2);
    expect(wantsKeyFrame(0, 30, null, false)).toBe(true);
    expect(wantsKeyFrame(59, 30, 0, false)).toBe(false);
    expect(wantsKeyFrame(60, 30, 0, false)).toBe(true);
    expect(wantsKeyFrame(75, 30, 60, true)).toBe(true);
    // Over 10 s at 30 fps: key frames exactly at 0, 60, 120, …
    let last: number | null = null;
    const keys: number[] = [];
    for (let i = 0; i < 300; i++) {
      if (wantsKeyFrame(i, 30, last, false)) {
        keys.push(i);
        last = i;
      }
    }
    expect(keys).toEqual([0, 60, 120, 180, 240]);
  });

  it('copies decoder descriptions and compares them', () => {
    const buf = new Uint8Array([9, 1, 100, 0, 31, 9]).buffer;
    const view = new Uint8Array(buf, 1, 4);
    const copy = descriptionBytes(view)!;
    expect(Array.from(copy)).toEqual([1, 100, 0, 31]);
    expect(Array.from(descriptionBytes(buf)!)).toEqual([9, 1, 100, 0, 31, 9]);
    expect(descriptionBytes(undefined)).toBeNull();
    expect(sameBytes(copy, new Uint8Array([1, 100, 0, 31]))).toBe(true);
    expect(sameBytes(copy, new Uint8Array([1, 100, 0, 30]))).toBe(false);
    expect(sameBytes(null, copy)).toBe(false);
  });
});

describe('fades', () => {
  it('fades ease between the two values', () => {
    expect(fadeAlpha(0, 1, 100, 250, 50)).toBe(0);
    expect(fadeAlpha(0, 1, 100, 250, 225)).toBeCloseTo(0.5);
    expect(fadeAlpha(0, 1, 100, 250, 400)).toBe(1);
    expect(fadeAlpha(1, 0, 0, 0, 0)).toBe(0);
  });
});
