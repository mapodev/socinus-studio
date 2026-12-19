import { describe, expect, it } from 'vitest';
import { defaultShow, type Source } from '../scene/model';
import { videoSettings } from '../encode';
import { DEFAULT_MIX, dbToGain, newDeviceChannel, newFilter, newSourceChannel, newToneChannel, type AudioMix } from './model';
import { echoRisk, masterParams, moveChannel, moveFilter, patchChannel, removeChannel, shownChannels, stripParams, withMix } from './plan';

const video: Source = { id: 'v1', kind: 'video', name: 'Clip', mediaId: null, loop: true, restart: true, inS: 0, outS: null, end: 'hold', muted: false, volume: 1 };
const screen: Source = { id: 's1', kind: 'screen', name: '', cursor: true, surface: 'any', fps: 30, maxHeight: 1080 };

describe('shown channels', () => {
  it('lists saved channels, then a default one per offering source; drops channels of gone sources', () => {
    const mix: AudioMix = { ...DEFAULT_MIX, channels: [newDeviceChannel('mic'), newSourceChannel('saved-v', 'v1'), newSourceChannel('old', 'gone')] };
    const shown = shownChannels(mix, [video, screen], ['s1', 'v1', 'nowhere']);
    expect(shown.map((s) => [s.channel.id, s.saved])).toEqual([
      ['mic', true],
      ['saved-v', true],
      ['src-s1', false],
    ]);
  });
});

describe('strip parameters', () => {
  it('turns dB into gains, monitoring into routing and the sync offset into samples', () => {
    const c = { ...newDeviceChannel('a'), gainDb: 6, volumeDb: -6, syncMs: 100, monitor: 'monitor' as const };
    const p = stripParams(c, new Set(), 48_000);
    expect(p.inputGain).toBeCloseTo(dbToGain(6), 9);
    expect(p.volume).toBeCloseTo(dbToGain(-6), 9);
    expect(p.toProgram).toBe(false);
    expect(p.toMonitor).toBe(true);
    expect(p.delaySamples).toBe(4800);
    expect(stripParams({ ...c, monitor: 'both' }, new Set(), 48_000)).toMatchObject({ toProgram: true, toMonitor: true });
    expect(stripParams({ ...c, monitor: 'off' }, new Set(), 48_000)).toMatchObject({ toProgram: true, toMonitor: false });
  });

  it('solo puts only soloed channels on the monitor, without touching the program', () => {
    const a = { ...newToneChannel('a'), monitor: 'both' as const };
    const b = newToneChannel('b');
    expect(stripParams(a, new Set(['b']), 48_000)).toMatchObject({ toProgram: true, toMonitor: false });
    expect(stripParams(b, new Set(['b']), 48_000)).toMatchObject({ toProgram: true, toMonitor: true });
  });

  it('applies the source’s own level and mute before the fader', () => {
    const c = newSourceChannel('x', 'v1');
    expect(stripParams(c, new Set(), 48_000, { muted: false, volume: 0.5 }).inputGain).toBe(0.5);
    expect(stripParams(c, new Set(), 48_000, { muted: true, volume: 1 }).inputGain).toBe(0);
  });

  it('master: fader and limiter', () => {
    expect(masterParams({ ...DEFAULT_MIX, master: { volumeDb: -6, limiter: false, limitDb: -3, monitorDb: 0 } })).toEqual({ volume: dbToGain(-6), limiter: false, limitDb: -3 });
  });
});

describe('echo warning', () => {
  it('names monitored, unmuted microphones (and soloed ones)', () => {
    const mic = { ...newDeviceChannel('mic'), monitor: 'both' as const };
    const tone = { ...newToneChannel('t'), monitor: 'both' as const };
    expect(echoRisk([{ channel: mic, saved: true }, { channel: tone, saved: true }], new Set()).map((c) => c.id)).toEqual(['mic']);
    expect(echoRisk([{ channel: { ...mic, muted: true }, saved: true }], new Set())).toEqual([]);
    expect(echoRisk([{ channel: newDeviceChannel('m2'), saved: true }], new Set(['m2'])).map((c) => c.id)).toEqual(['m2']);
  });
});

describe('edits', () => {
  const show = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));

  it('the first edit saves the whole default mix; a source channel is saved when edited', () => {
    const next = withMix(show, (mix) => patchChannel(mix, mix.channels[0]!, { volumeDb: -3 }));
    expect(next.audio?.channels).toHaveLength(1);
    expect(next.audio?.channels[0]).toMatchObject({ id: 'mic-1', volumeDb: -3 });
    const src = newSourceChannel('src-v1', 'v1');
    const after = patchChannel(next.audio!, src, { muted: true, kind: 'tone', id: 'evil' } as never);
    expect(after.channels[1]).toMatchObject({ id: 'src-v1', kind: 'source', muted: true });
    expect(withMix(next, (m) => m)).toBe(next);
  });

  it('moves and removes channels and filters', () => {
    const mix: AudioMix = { ...DEFAULT_MIX, channels: [newToneChannel('a'), newToneChannel('b')] };
    expect(moveChannel(mix, 'b', -1).channels.map((c) => c.id)).toEqual(['b', 'a']);
    expect(moveChannel(mix, 'a', -1)).toBe(mix);
    expect(removeChannel(mix, 'a').channels.map((c) => c.id)).toEqual(['b']);
    const f = [newFilter('gate', 'g'), newFilter('limiter', 'l')];
    expect(moveFilter(f, 'l', -1).map((x) => x.id)).toEqual(['l', 'g']);
    expect(moveFilter(f, 'l', 1)).toBe(f);
  });
});
