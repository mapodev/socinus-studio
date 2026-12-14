/**
 * Whether this webview can run the Live Studio (owner decisions O3/O4): macOS 14 or later with the
 * WebKit of Safari 26 (`AudioEncoder`), WebView2 on Windows; not Linux in 0.4.2. Missing features
 * grey the live controls out with an explanation instead of failing mid-stream.
 */
import type { LivePlatform } from '../ipc/api';
import { AUDIO, audioEncoderConfig, videoEncoderConfig, videoSettings } from './encode';

export type Feature =
  | 'secureContext'
  | 'getUserMedia'
  | 'videoEncoder'
  | 'audioEncoder'
  | 'h264'
  | 'aac'
  | 'offscreenCanvas'
  | 'webgl2'
  | 'worker'
  | 'audioWorklet';

/** What the probe found (`probeEnvironment` in the browser, plain objects in tests). */
export interface Environment {
  secureContext: boolean;
  getUserMedia: boolean;
  videoEncoder: boolean;
  audioEncoder: boolean;
  h264: boolean;
  aac: boolean;
  offscreenCanvas: boolean;
  webgl2: boolean;
  worker: boolean;
  audioWorklet: boolean;
}

export const FEATURES: readonly Feature[] = ['secureContext', 'getUserMedia', 'videoEncoder', 'audioEncoder', 'h264', 'aac', 'offscreenCanvas', 'webgl2', 'worker', 'audioWorklet'];

export type Support =
  | { ok: true }
  | { ok: false; reason: 'macosTooOld' | 'linux'; version: string }
  | { ok: false; reason: 'features'; missing: Feature[] };

/** The verdict from the platform (Rust) and the webview probe. */
export function supportOf(platform: LivePlatform, env: Environment): Support {
  if (!platform.supported) return { ok: false, reason: platform.reason ?? 'linux', version: platform.version };
  const missing = FEATURES.filter((f) => !env[f]);
  return missing.length === 0 ? { ok: true } : { ok: false, reason: 'features', missing };
}

async function configSupported(check: () => Promise<{ supported?: boolean }>): Promise<boolean> {
  try {
    return (await check()).supported === true;
  } catch {
    return false;
  }
}

function hasWebgl2(): boolean {
  try {
    return typeof OffscreenCanvas !== 'undefined' && new OffscreenCanvas(1, 1).getContext('webgl2') !== null;
  } catch {
    return false;
  }
}

/** Probes this webview (H.264 at the 720p preset, AAC-LC 48 kHz stereo). */
export async function probeEnvironment(): Promise<Environment> {
  const g = globalThis as unknown as Record<string, unknown>;
  const videoEncoder = typeof g.VideoEncoder === 'function';
  const audioEncoder = typeof g.AudioEncoder === 'function';
  const h264 = videoEncoder && (await configSupported(() => VideoEncoder.isConfigSupported(videoEncoderConfig(videoSettings('720p30')))));
  const aac = audioEncoder && (await configSupported(() => AudioEncoder.isConfigSupported(audioEncoderConfig())));
  return {
    secureContext: globalThis.isSecureContext === true,
    getUserMedia: typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function',
    videoEncoder,
    audioEncoder,
    h264,
    aac: aac && AUDIO.channels === 2,
    offscreenCanvas: typeof g.OffscreenCanvas === 'function',
    webgl2: hasWebgl2(),
    worker: typeof g.Worker === 'function',
    audioWorklet: typeof g.AudioWorkletNode === 'function',
  };
}
