/**
 * QA round 1 of the Live Studio, engine side: decoder configurations of a refused batch reach Rust
 * with the next push and batches stay within Rust's limits (#11); outputs changed while live reach
 * the worker once encoding stopped (#19); a new engine continues a session's clock (#3).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeBatch, encodeBatch, FLAG_CONFIG, FLAG_KEY, MAX_BATCH_ENTRIES, TRACK_AUDIO, TRACK_VIDEO_LANDSCAPE, type BatchEntry } from './batch';

const workers = vi.hoisted(() => [] as { onmessage: ((e: MessageEvent) => void) | null; posted: { type: string; [k: string]: unknown }[] }[]);
const pushes = vi.hoisted(() => ({ sent: [] as Uint8Array[], refuse: 0 }));

vi.mock('./engine/worker.ts?worker', () => ({
  default: class {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    posted: unknown[] = [];
    constructor() {
      workers.push(this as never);
    }
    postMessage(m: unknown) {
      this.posted.push(m);
    }
    terminate() {}
  },
}));
vi.mock('./capture-worklet.ts?worker&url', () => ({ default: 'worklet.js' }));
vi.mock('../panels/slides/render', () => ({ slideFontsReady: async () => undefined }));
vi.mock('./overlay', () => ({ drawLowerThird: () => undefined }));
vi.mock('../ipc/api', () => ({
  liveApi: {
    push: async (bytes: Uint8Array) => {
      pushes.sent.push(bytes.slice());
      if (pushes.refuse > 0) {
        pushes.refuse -= 1;
        throw new Error('[live] protocol: batch entry of 0 bytes');
      }
    },
  },
}));

const { LiveEngine } = await import('./engine');
const { compositionOf, startOutputs } = await import('./engine/composition');
const { videoSettings } = await import('./encode');
const { defaultShow } = await import('./scene/model');

const show = () => defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));

function engine(s = show()) {
  const events = { stats: vi.fn(), error: vi.fn(), recovered: vi.fn(), failed: vi.fn() };
  const canvas = { transferControlToOffscreen: () => ({}) } as unknown as HTMLCanvasElement;
  const e = new LiveEngine(canvas, { width: 1280, height: 720, fps: 30 }, 'Test', events, compositionOf(s, 'landscape'));
  const worker = workers[workers.length - 1]!;
  const reply = (data: unknown) => worker.onmessage!({ data } as MessageEvent);
  const live = async () => {
    const started = e.startEncoding(startOutputs(s));
    reply({ type: 'started', ok: true, error: null, originMs: 1234 });
    await started;
  };
  return { e, events, worker, reply, live, show: s };
}

const entry = (track: number, flags: number, tsUs: number, byte = 1): BatchEntry => ({ track, flags, tsUs, data: new Uint8Array([byte]) });
const kinds = (bytes: Uint8Array) => decodeBatch(bytes).map((x) => `${x.track}:${x.flags}:${x.tsUs}`);

beforeEach(() => {
  vi.useFakeTimers();
  pushes.sent.length = 0;
  pushes.refuse = 0;
});
afterEach(() => vi.useRealTimers());

describe('live engine, QA round 1', () => {
  it('the decoder configurations of a refused batch go along with the next push (QA1 #11)', async () => {
    const { live, reply } = engine();
    await live();
    pushes.refuse = 1;
    const withConfig = encodeBatch([entry(TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 100, 7), entry(TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 100), entry(TRACK_AUDIO, FLAG_CONFIG, 90, 8)]);
    reply({ type: 'batch', bytes: withConfig.buffer });
    reply({ type: 'batch', bytes: encodeBatch([entry(TRACK_VIDEO_LANDSCAPE, 0, 133)]).buffer });
    reply({ type: 'batch', bytes: encodeBatch([entry(TRACK_VIDEO_LANDSCAPE, 0, 166)]).buffer });
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes.sent).toHaveLength(3);
    // The second push carries both configurations of the refused one; after it went through, none.
    expect(kinds(pushes.sent[1]!)).toEqual([`${TRACK_VIDEO_LANDSCAPE}:${FLAG_CONFIG}:100`, `${TRACK_AUDIO}:${FLAG_CONFIG}:90`, `${TRACK_VIDEO_LANDSCAPE}:0:133`]);
    expect(kinds(pushes.sent[2]!)).toEqual([`${TRACK_VIDEO_LANDSCAPE}:0:166`]);
  });

  it('a newer configuration of a track replaces the carried one; a carried one is given up after a few refusals', async () => {
    const { live, reply } = engine();
    await live();
    pushes.refuse = 1;
    reply({ type: 'batch', bytes: encodeBatch([entry(TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 100, 1), entry(TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 100)]).buffer });
    reply({ type: 'batch', bytes: encodeBatch([entry(TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 200, 2), entry(TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 200)]).buffer });
    await vi.advanceTimersByTimeAsync(0);
    expect(kinds(pushes.sent[1]!)).toEqual([`${TRACK_VIDEO_LANDSCAPE}:${FLAG_CONFIG}:200`, `${TRACK_VIDEO_LANDSCAPE}:${FLAG_KEY}:200`]);
    // A configuration Rust keeps refusing stops being sent along.
    pushes.sent.length = 0;
    pushes.refuse = 10;
    reply({ type: 'batch', bytes: encodeBatch([entry(TRACK_AUDIO, FLAG_CONFIG, 300, 3)]).buffer });
    for (let i = 0; i < 6; i++) reply({ type: 'batch', bytes: encodeBatch([entry(TRACK_AUDIO, 0, 310 + i)]).buffer });
    await vi.advanceTimersByTimeAsync(0);
    const carried = pushes.sent.slice(1).map((b) => kinds(b).includes(`${TRACK_AUDIO}:${FLAG_CONFIG}:300`));
    expect(carried).toEqual([true, true, true, false, false, false]);
  });

  it('a push with carried configurations stays within the entries Rust takes (QA1 #11)', async () => {
    const { live, reply } = engine();
    await live();
    pushes.refuse = 1;
    reply({ type: 'batch', bytes: encodeBatch([entry(TRACK_AUDIO, FLAG_CONFIG, 1)]).buffer });
    const full = Array.from({ length: MAX_BATCH_ENTRIES }, (_, i) => entry(TRACK_AUDIO, 0, 10 + i));
    reply({ type: 'batch', bytes: encodeBatch(full).buffer });
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes.sent.slice(1).map((b) => decodeBatch(b).length)).toEqual([MAX_BATCH_ENTRIES, 1]);
    expect(decodeBatch(pushes.sent[1]!)[0]!.flags).toBe(FLAG_CONFIG);
  });

  it('outputs changed while live reach the worker once encoding stopped (QA1 #19)', async () => {
    const { e, worker, reply, live, show: s } = engine();
    await live();
    worker.posted.length = 0;
    // The 9:16 format goes on air too while live: the worker refuses that, the engine must send it again later.
    const both = { ...s, formats: s.formats.map((f) => ({ ...f, active: true })) };
    e.setComposition(compositionOf(both, 'landscape'));
    const canvases = () => worker.posted.filter((m) => m.type === 'canvas');
    expect(canvases()).toHaveLength(1);
    reply({ type: 'error', message: '[live] settings: the outputs cannot change while live' });
    const stopped = e.stopEncoding();
    reply({ type: 'stopped' });
    await stopped;
    expect(canvases()).toHaveLength(2);
    expect(canvases()[1]!.outputs).toEqual(canvases()[0]!.outputs);
  });

  it('a new engine continues the session clock and sample rate it is given (QA1 #3)', async () => {
    const { e, worker, reply, show: s } = engine();
    const started = e.startEncoding(startOutputs(s), { originMs: 5555, sampleRate: 44_100 });
    expect(worker.posted.find((m) => m.type === 'start')).toMatchObject({ originMs: 5555, sampleRate: 44_100 });
    reply({ type: 'started', ok: true, error: null, originMs: 5555 });
    await started;
    expect(e.encodingOrigin).toBe(5555);
    expect(e.encodingSampleRate).toBe(44_100);
  });

  it('says why encoding failed: the worker, the encoders, or Rust refusing pushes', async () => {
    const { events, reply, live } = engine();
    await live();
    reply({ type: 'failed', message: '[live] video encoder: for good' });
    expect(events.failed).toHaveBeenCalledWith('[live] video encoder: for good', 'encoder');
  });

  it("a stopped output's track leaves the backlog gate: it waits for no key frame of it (QA2 Live #4)", async () => {
    const both = show();
    both.formats = both.formats.map((f) => ({ ...f, active: true }));
    const { e, reply, live, show: s } = engine(both);
    await live();
    const gate = (e as unknown as { gate: { forget: (track: number) => void } }).gate;
    const forget = vi.spyOn(gate, 'forget');
    const portrait = compositionOf(s, 'landscape').outputs.find((o) => o.format === 'portrait' && o.encode !== false);
    expect(portrait).toBeDefined();
    reply({ type: 'degraded', format: 'portrait', action: 'reduced', width: 540, height: 960 });
    expect(forget).not.toHaveBeenCalled();
    reply({ type: 'degraded', format: 'portrait', action: 'stopped', width: 540, height: 960, reason: 'lag' });
    expect(forget).toHaveBeenCalledWith(portrait!.track);
  });
});
