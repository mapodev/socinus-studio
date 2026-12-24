import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { videoSettings } from '../encode';
import { MAX_RECOVERIES } from './outputs';
import type { FromWorker, ToWorker } from './protocol';

/** WebCodecs stand-ins: record instances, configure at once, fail on demand. */
class FakeEncoder {
  static supported = true;
  state: 'unconfigured' | 'configured' | 'closed' = 'unconfigured';
  encodeQueueSize = 0;
  constructor(readonly init: { output: unknown; error: (e: Error) => void }) {}
  configure(): void {
    this.state = 'configured';
  }
  close(): void {
    this.state = 'closed';
  }
  flush(): Promise<void> {
    return Promise.resolve();
  }
  encode(): void {}
  /** What WebCodecs does on a fatal error: close, then call `error`. */
  crash(message: string): void {
    this.state = 'closed';
    this.init.error(new Error(message));
  }
}
const videoEncoders: FakeEncoder[] = [];
const audioEncoders: FakeEncoder[] = [];
class FakeVideoEncoder extends FakeEncoder {
  static isConfigSupported = () => Promise.resolve({ supported: FakeEncoder.supported });
  constructor(init: FakeEncoder['init']) {
    super(init);
    videoEncoders.push(this);
  }
}
class FakeAudioEncoder extends FakeEncoder {
  static isConfigSupported = () => Promise.resolve({ supported: true });
  constructor(init: FakeEncoder['init']) {
    super(init);
    audioEncoders.push(this);
  }
}

const posted: FromWorker[] = [];
const scope: { postMessage: (m: FromWorker) => void; onmessage: ((e: { data: ToWorker }) => void) | null } = {
  postMessage: (m) => posted.push(m),
  onmessage: null,
};
const send = (m: ToWorker) => scope.onmessage!({ data: m });
const settle = () => new Promise((r) => setTimeout(r, 0));
const ofType = <T extends FromWorker['type']>(type: T) => posted.filter((m): m is Extract<FromWorker, { type: T }> => m.type === type);

beforeAll(async () => {
  vi.stubGlobal('self', scope);
  vi.stubGlobal('VideoEncoder', FakeVideoEncoder);
  vi.stubGlobal('AudioEncoder', FakeAudioEncoder);
  await import('./worker');
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  send({ type: 'stop' });
  await settle();
  posted.length = 0;
  videoEncoders.length = 0;
  audioEncoders.length = 0;
  FakeEncoder.supported = true;
});

describe('compositor worker encoders', () => {
  const start = () => send({ type: 'start', video: videoSettings('720p30'), sampleRate: 48_000 });

  it('answers a start with the encoders configured', async () => {
    start();
    await settle();
    expect(ofType('started')).toEqual([{ type: 'started', ok: true, error: null, originMs: expect.any(Number) }]);
    expect(videoEncoders[0]?.state).toBe('configured');
    expect(audioEncoders[0]?.state).toBe('configured');
  });

  it('refuses a start the encoder cannot do, so the window never goes live', async () => {
    FakeEncoder.supported = false;
    start();
    await settle();
    const [reply] = ofType('started');
    expect(reply?.ok).toBe(false);
    expect(reply?.error).toContain('[live] video unsupported:');
    expect(videoEncoders).toHaveLength(0);
  });

  it('rebuilds each encoder on its own budget (MAX_RECOVERIES), then gives up and reports the failure (QA1 #4)', async () => {
    start();
    await settle();
    videoEncoders[0]!.crash('GPU process lost');
    expect(ofType('recovered')).toEqual([{ type: 'recovered', message: '[live] video encoder: GPU process lost' }]);
    expect(videoEncoders).toHaveLength(2);
    expect(videoEncoders[1]!.state).toBe('configured');
    // A late error of the replaced encoder changes nothing.
    videoEncoders[0]!.init.error(new Error('stale'));
    expect(ofType('failed')).toHaveLength(0);
    // The audio encoder has its own budget: a video rebuild does not use it up.
    audioEncoders[0]!.crash('audio gone');
    expect(ofType('failed')).toHaveLength(0);
    expect(audioEncoders).toHaveLength(2);
    expect(audioEncoders[1]!.state).toBe('configured');
    // The video encoder fails again until its budget is spent.
    for (let i = 1; i < MAX_RECOVERIES; i++) videoEncoders.at(-1)!.crash('again');
    expect(ofType('recovered')).toHaveLength(MAX_RECOVERIES + 1);
    expect(ofType('failed')).toHaveLength(0);
    videoEncoders.at(-1)!.crash('for good');
    expect(ofType('failed')).toEqual([{ type: 'failed', message: '[live] video encoder: for good' }]);
    expect(audioEncoders[1]!.state).toBe('closed');
    // Encoding is over: a new start works again.
    posted.length = 0;
    start();
    await settle();
    expect(ofType('started')[0]?.ok).toBe(true);
  });

  it('continues the clock of a session when started with its origin (QA1 #3)', async () => {
    const originMs = performance.timeOrigin + performance.now() - 60_000;
    send({ type: 'start', video: videoSettings('720p30'), sampleRate: 48_000, originMs });
    await settle();
    expect(ofType('started')).toEqual([{ type: 'started', ok: true, error: null, originMs }]);
  });

  it('a stop while the configuration is checked cancels the start', async () => {
    start();
    send({ type: 'stop' });
    await settle();
    expect(ofType('started')[0]).toEqual({ type: 'started', ok: false, error: '[live] settings: start cancelled' });
    expect(videoEncoders).toHaveLength(0);
  });
});
