/**
 * The window side of the mixer with fake Web Audio: channels and inputs follow the show, strips
 * get their parameters, solo and monitoring route, the program mix reaches the engine.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { videoSettings } from '../encode';
import { defaultShow, type LiveShow, type Source } from '../scene/model';
import type { StripParams } from './dsp';
import { AudioMixer, DEVICE_STABLE_MS, DEVICE_WAIT_MS, type AudioSink, type MixerDeps } from './graph';
import { AudioOffers, mediaElementAudio } from './inputs';
import { DEFAULT_MIX, newDeviceChannel, newFilter, newMediaChannel, newToneChannel, type AudioChannel, type AudioMix } from './model';
import { CHANNEL_PROCESSOR, MASTER_PROCESSOR } from './protocol';
import { FakeAudioContext, FakeGain, FakeMediaSource, FakeOscillator, FakeStream, FakeTrack, FakeWorkletNode, installFakeAudio } from './testAudio';

let ctx: FakeAudioContext;
let deps: MixerDeps & { gum: Mock<(c: MediaStreamConstraints) => Promise<FakeStream>>; audio: HTMLAudioElement[]; time: number; listed: string[]; lost: unknown[]; changed: Set<() => void> };
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  installFakeAudio();
  ctx = new FakeAudioContext();
  const audio: HTMLAudioElement[] = [];
  deps = {
    createContext: () => ctx as unknown as AudioContext,
    workletUrl: 'mixer-worklet.js',
    rnnoiseBytes: vi.fn(async () => new ArrayBuffer(8)),
    gum: vi.fn(async (_c: MediaStreamConstraints) => new FakeStream([new FakeTrack('USB mic')])),
    getUserMedia: (c) => deps.gum(c) as unknown as Promise<MediaStream>,
    createAudio: (url) => {
      const el = Object.assign(new EventTarget(), { src: url, loop: false, paused: true, currentTime: 5, error: null, play: vi.fn(async () => undefined), pause: vi.fn(), load: vi.fn(), removeAttribute: vi.fn() });
      audio.push(el as unknown as HTMLAudioElement);
      return el as unknown as HTMLAudioElement;
    },
    mediaUrl: (id) => `livemedia://localhost/${id}`,
    microphones: async () => deps.listed,
    onDeviceChange: (listener) => {
      deps.changed.add(listener);
      return () => void deps.changed.delete(listener);
    },
    onLost: (e) => void deps.lost.push(e),
    now: () => deps.time,
    audio,
    time: 1234,
    listed: ['builtin', 'usb'],
    lost: [],
    changed: new Set(),
  };
});

afterEach(() => vi.unstubAllGlobals());

const base = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
const withChannels = (channels: AudioChannel[], show: LiveShow = base): LiveShow => ({ ...show, audio: { ...DEFAULT_MIX, channels } });
const channelNodes = () => ctx.worklets(CHANNEL_PROCESSOR);
const lastParams = (node: FakeWorkletNode) => node.port.last<{ params: StripParams }>('params')?.params;

async function started(show: LiveShow = base, offers = new AudioOffers()) {
  const mixer = await AudioMixer.start(deps);
  mixer.apply(show, offers);
  await flush();
  return { mixer, offers };
}

describe('AudioMixer', () => {
  it('loads the worklet and builds master, monitor and one strip per channel', async () => {
    const { mixer } = await started();
    expect(ctx.modules).toEqual(['mixer-worklet.js']);
    const [master] = ctx.worklets(MASTER_PROCESSOR);
    expect(master!.connections[0]!.to).toBeInstanceOf(FakeGain);
    expect((master!.connections[0]!.to as FakeGain).gain.value).toBe(0);
    const [node] = channelNodes();
    expect(node!.options).toMatchObject({ numberOfInputs: 1, numberOfOutputs: 2, outputChannelCount: [2, 2] });
    expect(node!.connections.map((c) => [c.to === master, c.output])).toEqual([
      [true, 0],
      [false, 1],
    ]);
    expect(mixer.channels.map((c) => c.channel.id)).toEqual(['mic-1']);
  });

  it('refuses to start when the worklet cannot load (and closes its context)', async () => {
    ctx.failModule = new Error('CSP');
    await expect(AudioMixer.start(deps)).rejects.toThrow('CSP');
    expect(ctx.closed).toBe(true);
  });

  it('captures the default microphone with the system voice processing and reports its label', async () => {
    const { mixer } = await started();
    expect(deps.gum).toHaveBeenCalledWith({ audio: { deviceId: undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    const source = ctx.nodes.find((n) => n instanceof FakeMediaSource)!;
    expect(source.connections[0]!.to).toBe(channelNodes()[0]);
    expect(mixer.statusOf('mic-1')).toMatchObject({ input: 'running', label: 'USB mic' });
  });

  it('switches the device: the old capture stops, a late answer is dropped', async () => {
    const { mixer, offers } = await started();
    const first = (await deps.gum.mock.results[0]!.value) as FakeStream;
    let answer: (s: FakeStream) => void = () => undefined;
    deps.gum.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    mixer.apply(withChannels([{ ...newDeviceChannel('mic-1', 'dev-2'), processing: false }]), offers);
    expect(first.tracks[0]!.stopped).toBe(true);
    expect(deps.gum).toHaveBeenLastCalledWith({ audio: { deviceId: { exact: 'dev-2' }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
    // A third switch before the second answered.
    mixer.apply(withChannels([newDeviceChannel('mic-1', 'dev-3')]), offers);
    const late = new FakeStream([new FakeTrack()]);
    answer(late);
    await flush();
    expect(late.tracks[0]!.stopped).toBe(true);
    expect(mixer.statusOf('mic-1').input).toBe('running');
  });

  it('reports a refused microphone and an ended track', async () => {
    deps.gum.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    const { mixer, offers } = await started();
    expect(mixer.statusOf('mic-1')).toMatchObject({ input: 'error' });
    mixer.apply(withChannels([newDeviceChannel('mic-1', 'other')]), offers);
    await flush();
    const stream = (await deps.gum.mock.results[1]!.value) as FakeStream;
    stream.tracks[0]!.dispatchEvent(new Event('ended'));
    expect(mixer.statusOf('mic-1').input).toBe('ended');
  });

  /** The system lists `ids` from now on and says so. */
  const plugged = async (...ids: string[]) => {
    deps.listed = ids;
    deps.changed.forEach((l) => l());
    await flush();
  };
  /** The capture opened last ends, as when its device is unplugged. */
  const unplug = async () => {
    ((await deps.gum.mock.results.at(-1)!.value) as FakeStream).tracks[0]!.dispatchEvent(new Event('ended'));
    await flush();
  };
  const usb = () => withChannels([newDeviceChannel('mic-1', 'usb')]);

  it('an unplugged microphone is reported and opened again when it is plugged in again (audit B1)', async () => {
    const { mixer } = await started(usb());
    deps.time += 60_000;
    deps.listed = ['builtin'];
    await unplug();
    expect(mixer.statusOf('mic-1').input).toBe('ended');
    expect(deps.lost.map(String)).toEqual(['Error: [live] microphone: the microphone was disconnected']);
    await plugged('builtin');
    expect(deps.gum).toHaveBeenCalledTimes(1);
    await plugged('builtin', 'usb');
    expect(deps.gum).toHaveBeenCalledTimes(2);
    expect(mixer.statusOf('mic-1').input).toBe('running');
    // Also with its first second on air, and when the system says so before the track ends.
    await plugged('builtin');
    await unplug();
    await plugged('builtin', 'usb');
    expect(mixer.statusOf('mic-1').input).toBe('running');
    // A loose plug the list never showed missing.
    deps.time += DEVICE_STABLE_MS;
    await unplug();
    expect(deps.gum).toHaveBeenCalledTimes(4);
    expect(mixer.statusOf('mic-1').input).toBe('running');
    mixer.dispose();
    expect(deps.changed.size).toBe(0);
  });

  it('a microphone that keeps failing is not opened in a loop, only after it was gone (audit B1)', async () => {
    // Opening announces a device change, as macOS may.
    deps.gum.mockImplementation(async () => {
      queueMicrotask(() => deps.changed.forEach((l) => l()));
      throw new DOMException('busy', 'NotReadableError');
    });
    const { mixer } = await started(usb());
    await plugged('builtin', 'usb');
    await plugged('builtin', 'usb');
    expect(deps.gum).toHaveBeenCalledTimes(1);
    expect(mixer.statusOf('mic-1').input).toBe('error');
    await plugged('builtin');
    await plugged('builtin', 'usb');
    await plugged('builtin', 'usb');
    expect(deps.gum).toHaveBeenCalledTimes(2);
    // A capture that ends at once every time does not loop either.
    deps.gum.mockImplementation(async () => {
      const track = new FakeTrack('USB mic', 'usb');
      setTimeout(() => track.dispatchEvent(new Event('ended')), 0);
      return new FakeStream([track]);
    });
    await plugged('builtin');
    await plugged('builtin', 'usb');
    await new Promise((r) => setTimeout(r, 5));
    await plugged('builtin', 'usb');
    await new Promise((r) => setTimeout(r, 5));
    expect(deps.gum).toHaveBeenCalledTimes(3);
    expect(mixer.statusOf('mic-1').input).toBe('ended');
  });

  it('a channel switched to another microphone stays there when the old one comes back (audit B1)', async () => {
    const { mixer, offers } = await started(usb());
    deps.time += 60_000;
    deps.listed = ['builtin'];
    await unplug();
    mixer.apply(withChannels([newDeviceChannel('mic-1', 'builtin')]), offers);
    await flush();
    await plugged('builtin', 'usb');
    expect(deps.gum).toHaveBeenCalledTimes(2);
    expect(deps.gum).toHaveBeenLastCalledWith(expect.objectContaining({ audio: expect.objectContaining({ deviceId: { exact: 'builtin' } }) as unknown }));
    expect(mixer.statusOf('mic-1').input).toBe('running');
  });

  it("the system's default microphone goes on with the next one and back to the lost one (audit B1)", async () => {
    let system = 'usb';
    deps.gum.mockImplementation(async () => new FakeStream([new FakeTrack(system, system)]));
    const { mixer } = await started();
    expect(mixer.statusOf('mic-1').label).toBe('usb');
    deps.time += 60_000;
    system = 'builtin';
    deps.listed = ['builtin'];
    await unplug();
    expect(mixer.statusOf('mic-1')).toMatchObject({ input: 'running', label: 'builtin' });
    await plugged('builtin');
    expect(deps.gum).toHaveBeenCalledTimes(2);
    system = 'usb';
    await plugged('builtin', 'usb');
    expect(mixer.statusOf('mic-1')).toMatchObject({ input: 'running', label: 'usb' });
    // Nothing is lost any more: further changes leave the running capture alone.
    await plugged('builtin', 'usb', 'webcam');
    expect(deps.gum).toHaveBeenCalledTimes(3);
  });

  it("the system's default microphone goes back to the lost one without another event in between, and tries that once (audit B1)", async () => {
    let system = 'usb';
    deps.gum.mockImplementation(async () => new FakeStream([new FakeTrack(system, system)]));
    const { mixer } = await started();
    deps.time += 60_000;
    // The system says so first, then the capture ends and the current default takes over.
    system = 'builtin';
    await plugged('builtin');
    expect(deps.gum).toHaveBeenCalledTimes(1);
    await unplug();
    expect(mixer.statusOf('mic-1')).toMatchObject({ input: 'running', label: 'builtin' });
    system = 'usb';
    await plugged('builtin', 'usb');
    expect(deps.gum).toHaveBeenCalledTimes(3);
    expect(mixer.statusOf('mic-1')).toMatchObject({ input: 'running', label: 'usb' });
    // The system keeps its new default this time, and opening announces a change, as macOS may.
    system = 'builtin';
    await plugged('builtin');
    await unplug();
    expect(deps.gum).toHaveBeenCalledTimes(4);
    deps.gum.mockImplementation(async () => {
      setTimeout(() => deps.changed.forEach((l) => l()), 0);
      return new FakeStream([new FakeTrack(system, system)]);
    });
    await plugged('builtin', 'usb');
    await new Promise((r) => setTimeout(r, 20));
    expect(deps.gum).toHaveBeenCalledTimes(5);
    expect(mixer.statusOf('mic-1')).toMatchObject({ input: 'running', label: 'builtin' });
  });

  it('says it waits for permission when the system never answers, and opens the device again on retry', async () => {
    vi.useFakeTimers();
    try {
      // An unanswered macOS microphone prompt: getUserMedia neither resolves nor rejects.
      deps.gum.mockImplementationOnce(() => new Promise(() => undefined));
      const { mixer } = await started();
      expect(mixer.statusOf('mic-1').input).toBe('starting');
      vi.advanceTimersByTime(DEVICE_WAIT_MS);
      expect(mixer.statusOf('mic-1').input).toBe('waiting');
      mixer.retry('mic-1');
      await flush();
      expect(deps.gum).toHaveBeenCalledTimes(2);
      expect(mixer.statusOf('mic-1')).toMatchObject({ input: 'running', label: 'USB mic' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts without waiting for a context that waits for a user gesture; resume() resumes it', async () => {
    let resumed = 0;
    ctx.state = 'suspended';
    ctx.resume = () => {
      resumed += 1;
      // WebKit keeps the promise open until a gesture.
      return resumed === 1 ? new Promise(() => undefined) : Promise.resolve(void (ctx.state = 'running'));
    };
    const mixer = await AudioMixer.start(deps);
    expect(mixer.state).toBe('suspended');
    mixer.resume();
    await flush();
    expect(resumed).toBe(2);
    expect(mixer.state).toBe('running');
  });

  it('posts strip parameters only when they change', async () => {
    const { mixer, offers } = await started(withChannels([newToneChannel('t')]));
    const node = channelNodes()[0]!;
    expect(lastParams(node)).toMatchObject({ volume: 1, muted: false, toProgram: true, toMonitor: false });
    const count = node.port.sent.length;
    mixer.apply(withChannels([newToneChannel('t')]), offers);
    expect(node.port.sent.length).toBe(count);
    mixer.apply(withChannels([{ ...newToneChannel('t'), volumeDb: -6, muted: true }]), offers);
    expect(lastParams(node)).toMatchObject({ muted: true });
    expect(lastParams(node)!.volume).toBeCloseTo(0.501, 3);
    // A fader being dragged acts before the show has it.
    mixer.preview({ ...newToneChannel('t'), volumeDb: -20 });
    expect(lastParams(node)!.volume).toBeCloseTo(0.1, 3);
  });

  it('plays a tone at its frequency and level and retunes it without reconnecting', async () => {
    const { mixer, offers } = await started(withChannels([newToneChannel('t', 1000, -18)]));
    const osc = ctx.nodes.find((n): n is FakeOscillator => n instanceof FakeOscillator)!;
    expect(osc.started).toBe(true);
    expect(osc.frequency.value).toBe(1000);
    const gain = osc.connections[0]!.to as FakeGain;
    expect(gain.gain.value).toBeCloseTo(0.1259, 4);
    mixer.apply(withChannels([newToneChannel('t', 440, -6)]), offers);
    expect(ctx.nodes.filter((n) => n instanceof FakeOscillator)).toHaveLength(1);
    expect(osc.frequency.value).toBe(440);
    expect(gain.gain.value).toBeCloseTo(0.501, 3);
  });

  it('takes the sound sources offer; an element only once; withdrawn sound waits', async () => {
    const video: Source = { id: 'v1', kind: 'video', name: 'Clip', mediaId: null, loop: true, restart: true, inS: 0, outS: null, end: 'hold', muted: false, volume: 1 };
    const show: LiveShow = { ...base, sources: [...base.sources, video], audio: { ...DEFAULT_MIX, channels: [] } };
    const offers = new AudioOffers();
    const { mixer } = await started(show, offers);
    expect(mixer.channels).toEqual([]);
    const routes = mediaElementAudio({} as never);
    // Not this mixer's offers: nothing routes through a store without a mixer.
    expect(routes.attach('v1', {} as HTMLMediaElement)).toBe(false);
    const el = new EventTarget() as unknown as HTMLMediaElement;
    const withdraw = offers.offer({ sourceId: 'v1', element: el });
    mixer.apply(show, offers);
    expect(mixer.channels.map((c) => [c.channel.id, c.saved])).toEqual([['src-v1', false]]);
    expect(mixer.statusOf('src-v1').input).toBe('running');
    offers.level('v1', false, 0.25);
    mixer.apply(show, offers);
    expect(lastParams(channelNodes()[0]!)!.inputGain).toBe(0.25);
    withdraw();
    offers.offer({ sourceId: 'v1', element: el });
    mixer.apply(show, offers);
    expect(ctx.nodes.filter((n) => n instanceof FakeMediaSource && n.media === el)).toHaveLength(1);
    offers.offer({ sourceId: 'v1', track: new FakeTrack() as unknown as MediaStreamTrack });
    mixer.apply({ ...show, audio: { ...DEFAULT_MIX, channels: [{ ...newToneChannel('x'), id: 'x' }, { id: 'keep', kind: 'source', sourceId: 'v1', name: '', volumeDb: 0, gainDb: 0, muted: false, monitor: 'off', pan: 0, mono: false, syncMs: 0, filters: [] }] } }, offers);
    expect(mixer.statusOf('keep').input).toBe('running');
  });

  it('solo routes the monitor only; the program stays', async () => {
    const { mixer } = await started(withChannels([{ ...newToneChannel('a'), monitor: 'both' }, newToneChannel('b')]));
    const [a, b] = channelNodes();
    mixer.setSolo('b', true);
    expect(lastParams(a!)).toMatchObject({ toProgram: true, toMonitor: false });
    expect(lastParams(b!)).toMatchObject({ toProgram: true, toMonitor: true });
    mixer.setSolo('b', false);
    expect(lastParams(a!)).toMatchObject({ toMonitor: true });
    expect(mixer.soloed.size).toBe(0);
  });

  it('feeds the program blocks to the engine and stops on dispose', async () => {
    const { mixer } = await started();
    const pushed: number[] = [];
    const sink: AudioSink & { rates: (number | null)[] } = {
      closed: false,
      rates: [],
      setAudioFeed(r) {
        this.rates.push(r);
      },
      pushAudio: (ch, at) => void pushed.push(ch[0]!.length, at),
    };
    mixer.setSink(sink);
    const master = ctx.worklets(MASTER_PROCESSOR)[0]!;
    expect(master.port.last('capture')).toEqual({ type: 'capture', on: true });
    expect(sink.rates).toEqual([48_000]);
    master.port.reply({ type: 'block', channels: [new Float32Array(1024), new Float32Array(1024)] });
    expect(pushed).toEqual([1024, 1234]);
    const stream = (await deps.gum.mock.results[0]!.value) as FakeStream;
    mixer.dispose();
    expect(sink.rates).toEqual([48_000, null]);
    expect(stream.tracks[0]!.stopped).toBe(true);
    expect(ctx.closed).toBe(true);
    expect(channelNodes()[0]!.port.last('dispose')).toEqual({ type: 'dispose' });
  });

  it('loads RNNoise once a suppression filter is on and shows what the worklet says', async () => {
    const mic = { ...newDeviceChannel('mic-1'), filters: [newFilter('suppress', 'ns')] } as AudioChannel;
    const { mixer, offers } = await started(withChannels([newToneChannel('t')]));
    expect(deps.rnnoiseBytes).not.toHaveBeenCalled();
    mixer.apply(withChannels([mic]), offers);
    expect(mixer.statusOf('mic-1').suppression).toBe('waiting');
    await flush();
    expect(deps.rnnoiseBytes).toHaveBeenCalledTimes(1);
    const node = channelNodes().at(-1)!;
    expect(node.port.last<{ bytes: ArrayBuffer }>('rnnoise')!.bytes.byteLength).toBe(8);
    node.port.reply({ type: 'suppression', state: 'unavailable', detail: 'CompileError' });
    expect(mixer.statusOf('mic-1')).toMatchObject({ suppression: 'unavailable', suppressionDetail: 'CompileError' });
  });

  it('removes a channel that left the mix', async () => {
    const { mixer, offers } = await started(withChannels([newToneChannel('a'), newToneChannel('b')]));
    const [, b] = channelNodes();
    mixer.apply(withChannels([newToneChannel('a')]), offers);
    expect(b!.port.last('dispose')).toBeTruthy();
    expect(b!.disconnected).toBeGreaterThan(0);
    expect(mixer.channels.map((c) => c.channel.id)).toEqual(['a']);
  });

  it('plays a file of the media library on demand', async () => {
    const mix: AudioMix = { ...DEFAULT_MIX, channels: [newMediaChannel('m', 'abc')] };
    const { mixer } = await started({ ...base, audio: mix });
    expect(deps.audio[0]!.src).toBe('livemedia://localhost/abc');
    expect(deps.audio[0]!.loop).toBe(true);
    await mixer.media('m', 'restart');
    expect(deps.audio[0]!.currentTime).toBe(0);
    expect(deps.audio[0]!.play).toHaveBeenCalled();
  });
});
