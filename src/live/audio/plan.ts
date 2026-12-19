/**
 * Pure decisions of the audio mixer (package H): which channels it shows and runs, what each
 * channel strip gets (`StripParams`), when monitoring risks echo, and edits of the saved mix.
 */
import type { LiveShow, Source } from '../scene/model';
import type { MasterParams, StripParams } from './dsp';
import { channelOfSource, dbToGain, mixOf, type AudioChannel, type AudioFilter, type AudioMix } from './model';

export interface ShownChannel {
  channel: AudioChannel;
  /** In `show.audio` (false: a source's default channel, saved when first edited). */
  saved: boolean;
}

/**
 * The channels of the mixer in order: the saved ones (a source channel only while its source is
 * in the show), then a default channel for every source that offers sound and has none saved.
 */
export function shownChannels(mix: AudioMix, sources: readonly Source[], offered: Iterable<string>): ShownChannel[] {
  const inShow = new Set(sources.map((s) => s.id));
  const out: ShownChannel[] = [];
  for (const channel of mix.channels) if (channel.kind !== 'source' || inShow.has(channel.sourceId)) out.push({ channel, saved: true });
  for (const sourceId of offered) {
    if (!inShow.has(sourceId)) continue;
    const { channel, saved } = channelOfSource(mix, sourceId);
    if (!saved) out.push({ channel, saved: false });
  }
  return out;
}

/** A source's own level (e.g. a video source's volume and mute); 1 and unmuted by default. */
export interface SourceLevel {
  muted: boolean;
  volume: number;
}

export function stripParams(channel: AudioChannel, solo: ReadonlySet<string>, fs: number, level?: SourceLevel): StripParams {
  const sourceGain = level ? (level.muted ? 0 : Math.max(0, Math.min(1, level.volume))) : 1;
  return {
    inputGain: dbToGain(channel.gainDb) * sourceGain,
    volume: dbToGain(channel.volumeDb),
    muted: channel.muted,
    toProgram: channel.monitor !== 'monitor',
    // Solo is the monitor's: while any channel is soloed, the monitor hears only those.
    toMonitor: solo.size > 0 ? solo.has(channel.id) : channel.monitor !== 'off',
    pan: channel.pan,
    mono: channel.mono,
    delaySamples: Math.round((channel.syncMs / 1000) * fs),
    filters: channel.filters,
  };
}

export function masterParams(mix: AudioMix): MasterParams {
  return { volume: dbToGain(mix.master.volumeDb), limiter: mix.master.limiter, limitDb: mix.master.limitDb };
}

/** Device channels (microphones) the monitor plays: over speakers they feed back into themselves. */
export function echoRisk(shown: readonly ShownChannel[], solo: ReadonlySet<string>): AudioChannel[] {
  return shown
    .map((s) => s.channel)
    .filter((c) => c.kind === 'device' && !c.muted && (solo.size > 0 ? solo.has(c.id) : c.monitor !== 'off'));
}

// ---------------------------------------------------------------------------------------------
// Edits of the saved mix (not steps of the canvas editor's undo, like OBS's mixer).

/** The show with its mix changed by `fn` (the first edit saves the whole default mix). */
export function withMix(show: LiveShow, fn: (mix: AudioMix) => AudioMix): LiveShow {
  const before = mixOf(show);
  const after = fn(before);
  return after === before && show.audio ? show : { ...show, audio: after };
}

/**
 * Changes channel `channel.id` (a source's default channel is saved with the change); `patch`
 * may not change id or kind.
 */
export function patchChannel(mix: AudioMix, channel: AudioChannel, patch: Partial<AudioChannel>): AudioMix {
  const next = { ...channel, ...patch, id: channel.id, kind: channel.kind } as AudioChannel;
  const at = mix.channels.findIndex((c) => c.id === channel.id);
  const channels = mix.channels.slice();
  if (at >= 0) channels[at] = next;
  else channels.push(next);
  return { ...mix, channels };
}

export function removeChannel(mix: AudioMix, id: string): AudioMix {
  const channels = mix.channels.filter((c) => c.id !== id);
  return channels.length === mix.channels.length ? mix : { ...mix, channels };
}

/** Moves channel `id` one place up (-1) or down (1) among the saved channels. */
export function moveChannel(mix: AudioMix, id: string, by: -1 | 1): AudioMix {
  const at = mix.channels.findIndex((c) => c.id === id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= mix.channels.length) return mix;
  const channels = mix.channels.slice();
  [channels[at], channels[to]] = [channels[to]!, channels[at]!];
  return { ...mix, channels };
}

export function patchFilters(channel: AudioChannel, fn: (filters: AudioFilter[]) => AudioFilter[]): Partial<AudioChannel> {
  return { filters: fn(channel.filters) };
}

export function moveFilter(filters: AudioFilter[], id: string, by: -1 | 1): AudioFilter[] {
  const at = filters.findIndex((f) => f.id === id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= filters.length) return filters;
  const out = filters.slice();
  [out[at], out[to]] = [out[to]!, out[at]!];
  return out;
}
