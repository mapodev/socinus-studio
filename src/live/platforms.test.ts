/** Platform presets (package J): every preset fits the encoder, and route checks, fitting and applying work. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { LivePreset } from '../ipc/api';
import { AUDIO, KEYFRAME_SECONDS } from './encode';
import { applySetting, ENCODER, fitFormat, maxKbpsFor, platformName, platformOf, PLATFORMS, rangeFor, routeIssues, serverAllowed, type Platform } from './platforms';
import { canvasFormat, MAX_SIDE, MIN_SIDE, orientationOf, scaledOutput } from './scene/model';

const ALL: LivePreset[] = ['youtube', 'youtubeShorts', 'tiktok', 'twitch', 'facebook', 'instagram', 'kick', 'linkedin', 'x', 'custom'];

const landscape = (fps = 30, kbps = 4500, short = 720) => ({ ...canvasFormat('landscape', { w: 1280, h: 720 }, { fps, kbps }, true, short) });
const portrait = (fps = 30, kbps = 4500, short = 720) => ({ ...canvasFormat('portrait', { w: 720, h: 1280 }, { fps, kbps }, true, short) });

/** A format of the platform's orientation with one of its settings. */
function formatFor(p: Platform, s: { shortSide: number; fps: number; kbps: number }) {
  const f = p.orientation === 'portrait' ? portrait() : landscape();
  return { ...f, output: scaledOutput(f.base, s.shortSide), fps: s.fps, videoKbps: s.kbps };
}

/** Variant names of `live::config::Preset::ALL` in camelCase. */
function rustPresets(): string[] {
  const rust = readFileSync(new URL('../../src-tauri/src/live/config.rs', import.meta.url), 'utf8');
  const all = /pub const ALL: \[Preset; \d+\] = \[([^\]]+)\]/.exec(rust)![1]!;
  return [...all.matchAll(/Preset::(\w+)/g)].map((m) => m[1]!.charAt(0).toLowerCase() + m[1]!.slice(1));
}

describe('platform presets', () => {
  it('cover every preset id once, the same as Rust', () => {
    expect(PLATFORMS.map((p) => p.id)).toEqual(ALL);
    expect(rustPresets()).toEqual(ALL);
  });

  it('use the default server of Rust for YouTube', () => {
    const rust = readFileSync(new URL('../../src-tauri/src/live/config.rs', import.meta.url), 'utf8');
    expect(rust).toContain(`Preset::Youtube => "${platformOf('youtube').server}"`);
  });

  it('fit the encoder: frame rates, bitrates, sizes, key frames and audio', () => {
    for (const p of PLATFORMS) {
      expect(p.limits.maxFps, p.id).toBeLessThanOrEqual(ENCODER.maxFps);
      expect(p.limits.maxKbps, p.id).toBeLessThanOrEqual(ENCODER.maxKbps);
      expect(p.limits.maxKbps, p.id).toBeGreaterThanOrEqual(ENCODER.minKbps);
      expect(p.limits.maxShortSide, p.id).toBeLessThanOrEqual(MAX_SIDE);
      expect(KEYFRAME_SECONDS, `${p.id}: the encoder's key-frame interval`).toBeLessThanOrEqual(p.limits.maxKeyframeSeconds);
      if (p.limits.maxAudioKbps !== undefined) expect(AUDIO.kbps, p.id).toBeLessThanOrEqual(p.limits.maxAudioKbps);
      for (const s of p.settings) {
        const at = `${p.id} ${s.shortSide}p${s.fps}`;
        expect(Number.isInteger(s.fps) && s.fps >= 1 && s.fps <= ENCODER.maxFps, at).toBe(true);
        expect(s.kbps >= ENCODER.minKbps && s.kbps <= ENCODER.maxKbps, at).toBe(true);
        expect(s.shortSide >= MIN_SIDE && s.shortSide <= MAX_SIDE && s.shortSide % 2 === 0, at).toBe(true);
        // Each documented setting is within the platform's own limits.
        expect(routeIssues(p, formatFor(p, s)), at).toEqual([]);
      }
    }
  });

  it('have RTMPS servers where they have one, and say where the others come from', () => {
    for (const p of PLATFORMS) {
      if (p.server) expect(p.server, p.id).toMatch(/^rtmps:\/\/[a-z0-9.-]+\/[a-z0-9]+$/);
      expect(p.hints, p.id).toContain('where');
    }
    expect(PLATFORMS.filter((p) => p.server).map((p) => p.id)).toEqual(['youtube', 'youtubeShorts', 'twitch']);
  });

  it('give Twitch 60 fps, its bitrate cap and 2 s key frames', () => {
    const twitch = platformOf('twitch');
    expect(twitch.settings[0]).toEqual({ shortSide: 1080, fps: 60, kbps: 6000 });
    expect(twitch.settings.some((s) => s.fps === 30)).toBe(true);
    expect(twitch.limits).toMatchObject({ maxKbps: 6000, maxKeyframeSeconds: 2, maxFps: 60 });
    expect(twitch.orientation).toBe('landscape');
  });

  it('want portrait for TikTok, Instagram and Shorts, landscape for the others', () => {
    const portraitIds = PLATFORMS.filter((p) => p.orientation === 'portrait').map((p) => p.id);
    expect(portraitIds).toEqual(['youtubeShorts', 'tiktok', 'instagram']);
    expect(platformOf('custom').orientation).toBeNull();
  });

  it('read unknown presets as custom and name custom in the UI language', () => {
    expect(platformOf('vimeo').id).toBe('custom');
    expect(platformName(platformOf('custom'), (k) => `<${k}>`)).toBe('<live.preset.custom>');
    expect(platformName(platformOf('twitch'), (k) => `<${k}>`)).toBe('Twitch');
  });
});

describe('route checks', () => {
  it('warn about orientation, size, frame rate and bitrate', () => {
    expect(routeIssues(platformOf('tiktok'), landscape())).toEqual([{ kind: 'orientation', want: 'portrait', got: 'landscape' }]);
    expect(routeIssues(platformOf('linkedin'), landscape(60, 8000, 1080))).toEqual([
      { kind: 'fps', max: 30 },
      { kind: 'kbps', max: 6000 },
    ]);
    expect(routeIssues(platformOf('linkedin'), landscape(30, 4000, 1440))).toEqual([{ kind: 'size', max: 1080 }]);
    expect(routeIssues(platformOf('twitch'), landscape(30, 8000, 1080))).toEqual([{ kind: 'kbps', max: 6000 }]);
    expect(routeIssues(platformOf('custom'), portrait(60, 51_000, 2160))).toEqual([]);
  });

  it('apply the documented ranges per size and frame rate', () => {
    const fb = platformOf('facebook');
    expect(rangeFor(fb.limits, 1080, 30)).toEqual({ shortSide: 1080, fps: 30, minKbps: 3000, maxKbps: 6000 });
    expect(rangeFor(fb.limits, 720, 50)).toEqual({ shortSide: 720, fps: 60, minKbps: 2250, maxKbps: 6000 });
    expect(maxKbpsFor(fb.limits, 1080, 60)).toBe(9000);
    expect(routeIssues(fb, landscape(30, 8000, 1080))).toEqual([{ kind: 'kbps', max: 6000 }]);
    expect(routeIssues(fb, landscape(30, 1000, 720))).toEqual([{ kind: 'kbpsLow', min: 1500 }]);
    const yt = platformOf('youtube');
    expect(routeIssues(yt, landscape(30, 4000, 1080))).toEqual([{ kind: 'kbpsLow', min: 5000 }]);
    expect(routeIssues(yt, landscape(30, 4500, 720))).toEqual([]);
    expect(rangeFor(platformOf('twitch').limits, 1080, 60)).toBeNull();
  });

  it('refuse plain RTMP only where the platform takes RTMPS only', () => {
    expect(serverAllowed(platformOf('facebook'), 'rtmp://live-api.facebook.com/rtmp')).toBe(false);
    expect(serverAllowed(platformOf('facebook'), ' RTMPS://live-api-s.facebook.com:443/rtmp ')).toBe(true);
    expect(serverAllowed(platformOf('custom'), 'rtmp://host/app')).toBe(true);
  });
});

describe('fitting and applying settings', () => {
  it('fits a format to every platform on it and leaves a fitting one alone', () => {
    const f = landscape(60, 12_000, 1440);
    const fitted = fitFormat(f, [platformOf('twitch'), platformOf('linkedin')]);
    expect({ output: fitted.output, fps: fitted.fps, kbps: fitted.videoKbps }).toEqual({ output: { w: 1920, h: 1080 }, fps: 30, kbps: 6000 });
    expect(fitted.base).toEqual(f.base);
    const ok = landscape(30, 4500, 720);
    expect(fitFormat(ok, [platformOf('twitch')])).toBe(ok);
    expect(fitFormat(f, [])).toBe(f);
  });

  it("applies a platform's setting, still within the others on the same format", () => {
    const twitch = platformOf('twitch');
    const applied = applySetting(landscape(), twitch.settings[0]!, [twitch]);
    expect({ output: applied.output, fps: applied.fps, kbps: applied.videoKbps }).toEqual({ output: { w: 1920, h: 1080 }, fps: 60, kbps: 6000 });
    // YouTube's 1080p60 recommendation (17 Mbit/s) on a format Twitch also takes: Twitch's cap wins.
    const both = applySetting(landscape(), platformOf('youtube').settings[1]!, [platformOf('youtube'), twitch]);
    expect({ fps: both.fps, kbps: both.videoKbps }).toEqual({ fps: 60, kbps: 6000 });
    // Portrait keeps its aspect.
    const tiktok = platformOf('tiktok');
    const p = applySetting(portrait(), tiktok.settings[0]!, [tiktok]);
    expect(p.output).toEqual({ w: 1080, h: 1920 });
    expect(orientationOf(p.output)).toBe('portrait');
  });
});
