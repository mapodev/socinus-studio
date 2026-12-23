/**
 * Fake Web Audio for tests of the mixer (`graph.test.ts`, `MixerPanel.test.tsx`, studio tests):
 * nodes record their connections, worklet ports record what the window posts and let a test
 * answer as the worklet would. Install with `installFakeAudio()` (stubs the globals).
 */
import { vi } from 'vitest';

export class FakeParam {
  constructor(public value: number) {}
  setTargetAtTime(v: number): void {
    this.value = v;
  }
}

export class FakeNode {
  readonly connections: { to: FakeNode; output: number; input: number }[] = [];
  disconnected = 0;
  constructor(
    readonly ctx: FakeAudioContext,
    readonly label: string,
  ) {
    ctx.nodes.push(this);
  }
  connect<N extends FakeNode>(to: N, output = 0, input = 0): N {
    this.connections.push({ to, output, input });
    return to;
  }
  disconnect(): void {
    this.connections.length = 0;
    this.disconnected += 1;
  }
}

export class FakeGain extends FakeNode {
  readonly gain = new FakeParam(1);
}

export class FakeOscillator extends FakeNode {
  readonly frequency = new FakeParam(440);
  type = 'sine';
  started = false;
  stopped = false;
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
  }
}

export class FakePort {
  readonly sent: unknown[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  postMessage(m: unknown): void {
    this.sent.push(m);
  }
  /** Answers as the worklet processor would. */
  reply(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
  last<T = { type: string }>(type: string): T | undefined {
    return [...this.sent].reverse().find((m) => (m as { type: string }).type === type) as T | undefined;
  }
}

export class FakeWorkletNode extends FakeNode {
  readonly port = new FakePort();
  constructor(
    ctx: FakeAudioContext,
    readonly processor: string,
    readonly options: AudioWorkletNodeOptions,
  ) {
    super(ctx, processor);
  }
}

export class FakeMediaSource extends FakeNode {
  constructor(
    ctx: FakeAudioContext,
    readonly media: MediaStream | HTMLMediaElement,
  ) {
    super(ctx, 'media');
  }
}

export class FakeAudioContext {
  readonly nodes: FakeNode[] = [];
  readonly destination: FakeNode;
  sampleRate = 48_000;
  currentTime = 0;
  state: string = 'running';
  closed = false;
  onstatechange: (() => void) | null = null;
  readonly modules: string[] = [];
  failModule: unknown = null;
  readonly audioWorklet = {
    addModule: async (url: string) => {
      if (this.failModule) throw this.failModule;
      this.modules.push(url);
    },
  };
  constructor() {
    this.destination = new FakeNode(this, 'destination');
  }
  createGain(): FakeGain {
    return new FakeGain(this, 'gain');
  }
  createOscillator(): FakeOscillator {
    return new FakeOscillator(this, 'oscillator');
  }
  createMediaStreamSource(stream: MediaStream): FakeMediaSource {
    return new FakeMediaSource(this, stream);
  }
  createMediaElementSource(el: HTMLMediaElement): FakeMediaSource {
    return new FakeMediaSource(this, el);
  }
  async resume(): Promise<void> {
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.closed = true;
    this.state = 'closed';
  }
  /** Worklet nodes of `processor` made in this context. */
  worklets(processor: string): FakeWorkletNode[] {
    return this.nodes.filter((n): n is FakeWorkletNode => n instanceof FakeWorkletNode && n.processor === processor);
  }
}

export class FakeTrack extends EventTarget {
  readonly kind = 'audio';
  muted = false;
  readyState: 'live' | 'ended' = 'live';
  stopped = false;
  constructor(
    readonly label = 'Fake microphone',
    readonly deviceId = '',
  ) {
    super();
  }
  getSettings(): { deviceId: string } {
    return { deviceId: this.deviceId };
  }
  stop(): void {
    this.stopped = true;
    this.readyState = 'ended';
  }
}

export class FakeStream {
  constructor(readonly tracks: FakeTrack[]) {}
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks;
  }
}

/** Stubs `AudioContext`, `AudioWorkletNode` and `MediaStream`; returns the contexts made. */
export function installFakeAudio(): FakeAudioContext[] {
  const made: FakeAudioContext[] = [];
  vi.stubGlobal(
    'AudioContext',
    class extends FakeAudioContext {
      constructor() {
        super();
        made.push(this);
      }
    },
  );
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  vi.stubGlobal('MediaStream', class extends FakeStream {});
  return made;
}
