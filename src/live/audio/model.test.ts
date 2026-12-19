import { describe, expect, it } from 'vitest';
import { checkShow, defaultShow } from '../scene/model';
import { videoSettings } from '../encode';
import {
  channelOfSource,
  cleanAudioMix,
  DEFAULT_MIX,
  dbToFader,
  dbToGain,
  faderToDb,
  filterParams,
  FILTER_KINDS,
  gainToDb,
  MAX_CHANNELS,
  mixOf,
  newFilter,
  newToneChannel,
  SILENT_DB,
  voiceChain,
} from './model';

describe('levels and the fader taper', () => {
  it('converts dB and gain both ways; silence is −∞', () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3);
    expect(dbToGain(SILENT_DB)).toBe(0);
    expect(gainToDb(0)).toBe(-Infinity);
    expect(gainToDb(dbToGain(-18))).toBeCloseTo(-18, 9);
  });

  it('maps the fader to dB monotonically with 0 dB at 85 % and back', () => {
    expect(faderToDb(0)).toBe(SILENT_DB);
    expect(faderToDb(0.85)).toBeCloseTo(0, 9);
    expect(faderToDb(1)).toBe(10);
    let last = -Infinity;
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const db = faderToDb(p);
      expect(db).toBeGreaterThanOrEqual(last);
      last = db;
      if (db > SILENT_DB) expect(dbToFader(db)).toBeCloseTo(Math.min(1, p), 6);
    }
    expect(dbToFader(SILENT_DB)).toBe(0);
  });
});

describe('filters', () => {
  it('get their defaults from the table; the voice chain is suppression, gate, compressor, limiter', () => {
    expect(newFilter('gate', 'g')).toEqual({ id: 'g', kind: 'gate', on: true, openDb: -26, closeDb: -32, attackMs: 25, holdMs: 200, releaseMs: 150 });
    expect(filterParams('suppress')).toEqual([]);
    let n = 0;
    expect(voiceChain(() => `f${++n}`).map((f) => f.kind)).toEqual(['suppress', 'gate', 'compressor', 'limiter']);
    expect(FILTER_KINDS).toEqual(['suppress', 'gate', 'compressor', 'limiter', 'gain', 'eq']);
  });
});

describe('the mix of a show', () => {
  it('defaults to the system microphone when the show has none', () => {
    const show = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
    expect(show.audio).toBeUndefined();
    expect(mixOf(show)).toBe(DEFAULT_MIX);
    expect(DEFAULT_MIX.channels).toEqual([expect.objectContaining({ kind: 'device', deviceId: '', processing: true, volumeDb: 0 })]);
    expect(DEFAULT_MIX.master).toEqual({ volumeDb: 0, limiter: true, limitDb: -1, monitorDb: 0 });
  });

  it('gives a source without a saved channel a default one for the window', () => {
    const r = channelOfSource(DEFAULT_MIX, 'video-1');
    expect(r.saved).toBe(false);
    expect(r.channel).toMatchObject({ id: 'src-video-1', kind: 'source', sourceId: 'video-1', volumeDb: 0 });
  });
});

describe('cleanAudioMix', () => {
  it('repairs channels, filters and the master', () => {
    const repairs: string[] = [];
    const mix = cleanAudioMix(
      {
        channels: [
          { id: 'a', kind: 'device', volumeDb: 99, gainDb: -99, pan: 3, syncMs: 12.6, monitor: 'loud', filters: [{ id: 'f', kind: 'gate', openDb: -40, closeDb: -20 }, { id: 'x', kind: 'reverb' }] },
          { id: 'b', kind: 'source', sourceId: 'gone' },
          { id: 'c', kind: 'source', sourceId: 's1' },
          { id: 'd', kind: 'source', sourceId: 's1' },
          { id: 'e', kind: 'tone', frequency: 5, levelDb: 3 },
          { id: 'm', kind: 'media', mediaId: 'NOT AN ID', loop: 'yes' },
          { id: 'a', kind: 'tone' },
          'junk',
        ],
        master: { volumeDb: -500, limiter: 'no', limitDb: 5 },
      },
      new Set(['s1']),
      repairs,
    )!;
    expect(mix.channels.map((c) => c.id)).toEqual(['a', 'c', 'e', 'm']);
    expect(mix.channels[0]).toMatchObject({ volumeDb: 10, gainDb: -20, pan: 1, syncMs: 13, monitor: 'off', deviceId: '', processing: true });
    expect(mix.channels[0]!.filters).toEqual([{ id: 'f', kind: 'gate', on: true, openDb: -40, closeDb: -40, attackMs: 25, holdMs: 200, releaseMs: 150 }]);
    expect(mix.channels[2]).toMatchObject({ frequency: 20, levelDb: 0 });
    expect(mix.channels[3]).toMatchObject({ mediaId: null, loop: true });
    expect(mix.master).toEqual({ volumeDb: SILENT_DB, limiter: true, limitDb: 0, monitorDb: 0 });
    expect(repairs).toEqual([
      'audio.channels[0].filters[1]: dropped',
      'audio.channels[1]: dropped',
      'audio.channels[6]: duplicate id dropped',
      'audio.channels[7]: dropped',
      'audio.channels.d: second channel of source s1 dropped',
    ]);
  });

  it('drops a mix that is not an object and caps the channel count', () => {
    const repairs: string[] = [];
    expect(cleanAudioMix('loud', new Set(), repairs)).toBeNull();
    expect(repairs).toEqual(['audio: not an object, dropped']);
    const many = Array.from({ length: MAX_CHANNELS + 2 }, (_, i) => newToneChannel(`t${i}`));
    const r2: string[] = [];
    expect(cleanAudioMix({ channels: many }, new Set(), r2)!.channels).toHaveLength(MAX_CHANNELS);
    expect(r2).toHaveLength(2);
  });

  it('is part of checkShow: kept when present, absent otherwise', () => {
    const show = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
    const plain = checkShow(JSON.parse(JSON.stringify(show)));
    expect(plain.ok && plain.show.audio).toBeUndefined();
    const withAudio = checkShow({ ...show, audio: { channels: [newToneChannel('t1')], master: DEFAULT_MIX.master } });
    expect(withAudio.ok && withAudio.show.audio?.channels[0]).toMatchObject({ id: 't1', kind: 'tone', frequency: 1000, levelDb: -18 });
  });
});
