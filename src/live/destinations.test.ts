/** Destinations (package J): ids, routes, who goes live, turning off while live, health of all. */
import { describe, expect, it } from 'vitest';
import type { LiveConfig, LiveDestination, LiveDestStatus } from '../ipc/api';
import { broadcastOver, destinationId, goLiveFormats, goLiveIds, health, isLastActive, isReady, isRoute, newDestination, routeFor, routeOptions } from './destinations';
import { canvasFormat } from './scene/model';

const LANDSCAPE = canvasFormat('landscape', { w: 1280, h: 720 }, { fps: 30, kbps: 4500 }, true);
const PORTRAIT = canvasFormat('portrait', { w: 720, h: 1280 }, { fps: 30, kbps: 4500 }, false);
const SQUARE = canvasFormat('square', { w: 1080, h: 1080 }, { fps: 30, kbps: 4500 }, true);
const FORMATS = [LANDSCAPE, PORTRAIT, SQUARE];

const dest = (id: string, patch: Partial<LiveDestination> = {}): LiveDestination => ({ id, name: id, preset: 'custom', server: 'rtmps://host/app', output: 'landscape', enabled: true, ...patch });
const config = (destinations: LiveDestination[]): LiveConfig => ({ destinations, video: '720p30' });
const st = (id: string, state: LiveDestStatus['state'], patch: Partial<LiveDestStatus> = {}): LiveDestStatus => ({
  id,
  state,
  error: null,
  kbps: 0,
  bytesSent: 0,
  queueMs: 0,
  dropped: 0,
  reconnects: 0,
  uptimeS: 0,
  ...patch,
});

describe('destinations', () => {
  it('get ids from the preset that are free and valid keychain names', () => {
    expect(destinationId('twitch', [])).toBe('twitch');
    expect(destinationId('youtubeShorts', ['youtube'])).toBe('youtube-shorts');
    expect(destinationId('youtube', ['youtube', 'youtube-2'])).toBe('youtube-3');
    for (const id of [destinationId('youtubeShorts', []), destinationId('linkedin', ['linkedin'])]) expect(id).toMatch(/^[a-z0-9-]{1,32}$/);
  });

  it('route to any canvas format, by the platform orientation', () => {
    expect(routeOptions(FORMATS).map((f) => f.id)).toEqual(['landscape', 'portrait', 'square']);
    expect(isRoute('square')).toBe(true);
    expect(isRoute('Square')).toBe(false);
    expect(routeFor('tiktok', FORMATS)).toBe('portrait');
    expect(routeFor('twitch', FORMATS)).toBe('landscape');
    expect(routeFor('custom', FORMATS, 'portrait'), 'custom keeps its route').toBe('portrait');
    expect(routeFor('instagram', [LANDSCAPE]), 'no portrait format: the one there is').toBe('landscape');
  });

  it('start new destinations with the platform server, route and on', () => {
    const cfg = config([dest('twitch')]);
    expect(newDestination('twitch', 'Twitch', cfg, FORMATS)).toEqual({
      id: 'twitch-2',
      name: 'Twitch',
      preset: 'twitch',
      server: 'rtmps://ingest.global-contribute.live-video.net/app',
      output: 'landscape',
      enabled: true,
    });
    expect(newDestination('tiktok', 'TikTok', cfg, FORMATS)).toMatchObject({ id: 'tiktok', server: '', output: 'portrait' });
  });

  it('go live with the enabled, ready destinations of a running output', () => {
    const cfg = config([
      dest('yt'),
      dest('off', { enabled: false }),
      dest('nokey'),
      dest('noserver', { server: '' }),
      dest('tiktok', { output: 'portrait' }),
      dest('tw'),
    ]);
    const keys = ['yt', 'off', 'noserver', 'tiktok', 'tw'];
    expect(isReady(cfg.destinations[0]!, keys)).toBe(true);
    expect(isReady(cfg.destinations[2]!, keys)).toBe(false);
    expect(goLiveIds(cfg, keys, ['landscape'])).toEqual(['yt', 'tw']);
    expect(goLiveIds(cfg, keys, ['landscape', 'portrait'])).toEqual(['yt', 'tiktok', 'tw']);
    expect(goLiveIds(cfg, [], ['landscape'])).toEqual([]);
  });

  it('encode the formats ready destinations are routed to, at most two, in the show order', () => {
    const keys = ['yt', 'tiktok', 'ig', 'off'];
    const cfg = config([dest('tiktok', { output: 'portrait' }), dest('yt'), dest('off', { output: 'square', enabled: false }), dest('nokey', { output: 'square' })]);
    expect(goLiveFormats(cfg, keys, FORMATS)).toEqual(['landscape', 'portrait']);
    expect(goLiveFormats(config([dest('tiktok', { output: 'portrait' })]), keys, FORMATS), 'portrait alone').toEqual(['portrait']);
    const three = config([...cfg.destinations, dest('ig', { output: 'square' })]);
    expect(goLiveFormats(three, keys, FORMATS), 'the third format stays off').toEqual(['landscape', 'portrait']);
    expect(goLiveFormats(three, keys, [SQUARE, PORTRAIT, LANDSCAPE])).toEqual(['square', 'portrait']);
    expect(goLiveFormats(config([dest('gone', { output: 'deleted' })]), ['gone'], FORMATS), 'a route to a removed format').toEqual([]);
  });

  it('keep the last destination on air from being turned off', () => {
    const list = [st('a', 'live'), st('b', 'stopped'), st('c', 'off')];
    expect(isLastActive('a', list)).toBe(true);
    expect(isLastActive('b', list)).toBe(false);
    expect(isLastActive('a', [st('a', 'live'), st('b', 'reconnecting')])).toBe(false);
  });

  it('end the broadcast once no destination is on air', () => {
    expect(broadcastOver([])).toBe(false);
    expect(broadcastOver([st('a', 'stopped'), st('b', 'live')])).toBe(false);
    expect(broadcastOver([st('a', 'stopped'), st('b', 'connecting')])).toBe(false);
    expect(broadcastOver([st('a', 'stopped'), st('b', 'off')])).toBe(true);
    expect(broadcastOver([st('a', 'stopped')])).toBe(true);
  });

  it('add up the health of all destinations', () => {
    const list = [
      st('a', 'live', { kbps: 4500, dropped: 2, reconnects: 1, queueMs: 120 }),
      st('b', 'live', { kbps: 4400, dropped: 0, queueMs: 300 }),
      st('c', 'off', { kbps: 500, dropped: 7, reconnects: 2 }),
    ];
    expect(health(list)).toEqual({ level: 'ok', live: 2, total: 2, kbps: 8900, dropped: 9, reconnects: 3, queueMs: 300 });
    expect(health([st('a', 'live'), st('b', 'reconnecting')]).level).toBe('warn');
    expect(health([st('a', 'live'), st('b', 'stopped', { error: 'refused' })]).level).toBe('bad');
    expect(health([st('a', 'off')])).toMatchObject({ level: 'idle', live: 0, total: 0 });
    expect(health([]).level).toBe('idle');
  });
});
