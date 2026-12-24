/**
 * Messages between the mixer in the window (`graph.ts`) and its AudioWorklet processors
 * (`worklet.ts`). Parameters go in, meter readings and program audio come out; no DSP on the main
 * thread.
 */
import type { MasterParams, MeterReading, StripParams } from './dsp';

export const CHANNEL_PROCESSOR = 'live-mix-channel';
export const MASTER_PROCESSOR = 'live-mix-master';

/** Samples per program block sent to the window (and on to the compositor worker's encoder). */
export const BLOCK = 1024;
/** Meter readings are sent about this often (ms). */
export const METER_MS = 50;

export type ToChannel =
  | { type: 'params'; params: StripParams }
  /** The RNNoise module's bytes (sent once per worklet scope; noise suppression waits for them). */
  | { type: 'rnnoise'; bytes: ArrayBuffer }
  | { type: 'dispose' };

export type ToMaster = { type: 'params'; params: MasterParams } | { type: 'capture'; on: boolean };

export interface MeterMessage {
  type: 'meter';
  reading: MeterReading;
  /** Gain reduction per filter id (dB, ≤ 0; noise suppression: voice probability 0…1). */
  activity: Record<string, number>;
}

export type FromChannel = MeterMessage | { type: 'suppression'; state: 'running' | 'unavailable'; detail?: string };

export type FromMaster =
  | (MeterMessage & { reduction: number })
  /** Program audio, planar stereo, transferred. */
  | { type: 'block'; channels: [Float32Array, Float32Array] };
