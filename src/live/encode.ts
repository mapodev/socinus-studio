/**
 * Encoder settings (docs/livestream/PLAN.md §6.2 "Encoder settings"): H.264 without B-frames
 * (`latencyMode: "realtime"`), length-prefixed NAL units with an avcC description
 * (`avc.format: "avc"`), constant bitrate, a key frame every 2 s and on request; AAC-LC stereo
 * 48 kHz. Pure functions; the encoders themselves run in the compositor worker.
 */
import type { LiveVideoPreset } from '../ipc/api';

export interface VideoSettings {
  width: number;
  height: number;
  fps: number;
  kbps: number;
  /** H.264 profile and level: Main 3.1 for 720p, High 4.0 for 1080p (also 1080×1920). */
  codec: string;
}

const LANDSCAPE: Readonly<Record<LiveVideoPreset, VideoSettings>> = {
  '720p30': { width: 1280, height: 720, fps: 30, kbps: 4500, codec: 'avc1.4d401f' },
  '1080p30': { width: 1920, height: 1080, fps: 30, kbps: 8000, codec: 'avc1.640028' },
};

/** Portrait sizes of the 9:16 format of a new show. */
const PORTRAIT: Readonly<Record<LiveVideoPreset, VideoSettings>> = {
  '720p30': { width: 720, height: 1280, fps: 30, kbps: 4500, codec: 'avc1.4d401f' },
  '1080p30': { width: 1080, height: 1920, fps: 30, kbps: 8000, codec: 'avc1.640028' },
};

/** Settings of a quality preset (`live.json`); they only seed the formats of a new show. */
export function videoSettings(preset: LiveVideoPreset, format: 'landscape' | 'portrait' = 'landscape'): VideoSettings {
  return (format === 'portrait' ? PORTRAIT : LANDSCAPE)[preset];
}

export const AUDIO = { sampleRate: 48_000, channels: 2, kbps: 160, codec: 'mp4a.40.2' } as const;

/** YouTube wants a key frame at least every 4 s; 2 s is its recommendation. */
export const KEYFRAME_SECONDS = 2;
/** Frames waiting in an encoder beyond this are skipped (counted as dropped). */
export const MAX_ENCODE_QUEUE = 3;

export function videoEncoderConfig(s: VideoSettings): VideoEncoderConfig {
  return {
    codec: s.codec,
    width: s.width,
    height: s.height,
    bitrate: s.kbps * 1000,
    framerate: s.fps,
    bitrateMode: 'constant',
    latencyMode: 'realtime',
    hardwareAcceleration: 'prefer-hardware',
    avc: { format: 'avc' },
  };
}

export function audioEncoderConfig(): AudioEncoderConfig {
  return { codec: AUDIO.codec, sampleRate: AUDIO.sampleRate, numberOfChannels: AUDIO.channels, bitrate: AUDIO.kbps * 1000 };
}

/** Whether frame `index` must be a key frame: the first, every `KEYFRAME_SECONDS`, or on request. */
export function wantsKeyFrame(index: number, fps: number, lastKey: number | null, requested: boolean): boolean {
  if (requested || lastKey === null) return true;
  return index - lastKey >= Math.round(fps * KEYFRAME_SECONDS);
}

/** Same bytes (to send a decoder configuration only when it changed). */
export function sameBytes(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Bytes of a `decoderConfig.description` (ArrayBuffer or a view of one). */
export function descriptionBytes(d: AllowSharedBufferSource | undefined): Uint8Array | null {
  if (!d) return null;
  if (d instanceof ArrayBuffer) return new Uint8Array(d.slice(0));
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer);
  return null;
}
