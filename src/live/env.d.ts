/**
 * Web APIs the Live Studio uses that TypeScript's DOM library does not declare yet:
 * `MediaStreamTrackProcessor` (dedicated workers; Safari 18+, Chromium) and the globals of an
 * AudioWorklet scope. Only the members the Live Studio calls.
 */

interface MediaStreamTrackProcessorInit {
  track: MediaStreamTrack;
  maxBufferSize?: number;
}

declare class MediaStreamTrackProcessor<T = VideoFrame> {
  constructor(init: MediaStreamTrackProcessorInit);
  readonly readable: ReadableStream<T>;
}

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}

declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor & { process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean }): void;
