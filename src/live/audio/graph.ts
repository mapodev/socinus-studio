/**
 * The audio mixer of a Live Studio window (package H): one `AudioContext` for the life of the
 * studio (48 kHz, the stream's rate), one AudioWorklet node per channel and one for the master
 * (`worklet.ts`; all DSP runs there), the monitor bus to the speakers or headphones, and the
 * hand-over of the program mix to the engine (`AudioSink`, `LiveEngine.setAudioFeed`/`pushAudio`).
 *
 * `apply(show, offers)` brings the running graph in line with the show's mix: channels come and
 * go, inputs (re)connect when their device, file or offered sound changes, strips get new
 * parameters. Inputs can change at any time, also while live (the context and its rate stay).
 *
 *   device/file/tone/source ─▶ [channel strip] ─▶ out 0 ─▶ [master] ─▶ blocks ─▶ engine ─▶ encoder
 *                                              └▶ out 1 ─▶ monitor gain ─▶ speakers/headphones
 */
import { mixOf, dbToGain, type AudioChannel, type DeviceChannel, type MasterBus, type MediaChannel, type ToneChannel } from './model';
import type { LiveShow } from '../scene/model';
import type { AudioOffer, AudioOffers } from './inputs';
import { masterParams, shownChannels, stripParams, type ShownChannel } from './plan';
import { CHANNEL_PROCESSOR, MASTER_PROCESSOR, type FromChannel, type FromMaster, type MeterMessage, type ToChannel, type ToMaster } from './protocol';

/** What the mixer feeds: the audio side of the engine. */
export interface AudioSink {
  readonly closed: boolean;
  /** The mixer feeds the stream at `sampleRate` (null: it stopped, the stream carries silence). */
  setAudioFeed(sampleRate: number | null): void;
  /** One block of the program mix (planar stereo, transferred). */
  pushAudio(channels: Float32Array[], arrivalMs: number): void;
}

/** Browser services of the mixer, replaced in tests. */
export interface MixerDeps {
  createContext(): AudioContext;
  workletUrl: string;
  /** The RNNoise module's bytes; null where it cannot be loaded (noise suppression is then off). */
  rnnoiseBytes(): Promise<ArrayBuffer | null>;
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  /** Ids of the system's audio inputs. */
  microphones(): Promise<string[]>;
  /** Calls `listener` when devices come or go; returns the unsubscribe. */
  onDeviceChange(listener: () => void): () => void;
  /** A captured device went away (the message line). */
  onLost(error: unknown): void;
  /** A detached `<audio>` element for `url` (media library), CORS-enabled. */
  createAudio(url: string): HTMLAudioElement;
  mediaUrl(id: string): string;
  now(): number;
}

export type InputState = 'idle' | 'starting' | 'running' | 'waiting' | 'muted' | 'ended' | 'error';
export type SuppressionState = 'running' | 'waiting' | 'unavailable';

export interface ChannelStatus {
  input: InputState;
  error: unknown;
  /** Label of the captured device (device channels). */
  label: string;
  /** Noise suppression of the channel, if a suppression filter is on. */
  suppression: SuppressionState | null;
  suppressionDetail: string;
  /** Media channels: the file is playing. */
  playing: boolean;
}

const IDLE: ChannelStatus = { input: 'idle', error: null, label: '', suppression: null, suppressionDetail: '', playing: false };

interface Live {
  node: AudioWorkletNode;
  /** Identity of the connected input (device and processing, file, offered sound). */
  key: string;
  /** Bumped by every (dis)connect: a device answering late is stopped. */
  gen: number;
  input: AudioNode | null;
  /** Owned by the channel (stopped/closed when it goes). */
  stream: MediaStream | null;
  element: HTMLAudioElement | null;
  osc: OscillatorNode | null;
  toneGain: GainNode | null;
  /** The device that is captured (the track's settings) and since when (`MixerDeps.now`). */
  device: string;
  since: number;
  /** Channel on the system's default device: the one it lost, until it is back. */
  lost: string;
  /** `lost` was seen missing: once listed again, the channel goes back to it, once. */
  gone: boolean;
  /** The device may be opened again without the user (`followDevices`): once, not in a loop. */
  mayRetry: boolean;
  offs: (() => void)[];
  status: ChannelStatus;
  paramsKey: string;
  /** RNNoise bytes were sent to its worklet scope through this node. */
  rnnoiseSent: boolean;
  /** The worklet's last word on noise suppression. */
  suppression: SuppressionState | null;
  suppressionDetail: string;
}

export type MeterListener = (m: MeterMessage & { reduction?: number }) => void;

const MASTER_KEY = '#master';

/**
 * After this long without an answer from `getUserMedia` a device channel says it waits for the
 * system's permission (macOS asks once per app; an unanswered prompt keeps the request open
 * without an end), instead of "Starting …" for ever. A late answer still connects it.
 */
export const DEVICE_WAIT_MS = 8000;

/** A capture that ran this long is opened again when it ends, also if its device was never seen missing. */
export const DEVICE_STABLE_MS = 10_000;

/** Numbers for tracks and elements, so an input key names the offered object itself. */
const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
function objectId(o: object): number {
  let id = objectIds.get(o);
  if (id === undefined) {
    id = nextObjectId++;
    objectIds.set(o, id);
  }
  return id;
}

function inputKey(c: AudioChannel, offer: AudioOffer | undefined): string {
  switch (c.kind) {
    case 'device':
      return `device:${c.processing ? 1 : 0}:${c.deviceId}`;
    case 'media':
      return `media:${c.mediaId ?? ''}`;
    case 'tone':
      return 'tone';
    case 'source':
      return offer ? `source:${objectId(offer.track ?? offer.element!)}` : 'source:none';
  }
}

export class AudioMixer {
  private readonly master: AudioWorkletNode;
  private readonly monitor: GainNode;
  private readonly live = new Map<string, Live>();
  private readonly meters = new Map<string, Set<MeterListener>>();
  private readonly listeners = new Set<() => void>();
  private readonly elementSources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
  private readonly solo = new Set<string>();
  private sink: AudioSink | null = null;
  private last: { show: LiveShow; offers: AudioOffers } | null = null;
  private shown: ShownChannel[] = [];
  private rnnoise: Promise<ArrayBuffer | null> | null = null;
  private rnnoiseBytes: ArrayBuffer | null = null;
  private rnnoiseFailed = false;
  private masterKey = '';
  private readonly offDeviceChange: () => void;
  private deviceSeq = 0;
  private disposed = false;
  /** Bumped by every status change (snapshot for `useSyncExternalStore`). */
  version = 0;

  /** Creates the context and loads the worklet; rejects where Web Audio or worklets fail. */
  static async start(deps: MixerDeps): Promise<AudioMixer> {
    const ctx = deps.createContext();
    try {
      await ctx.audioWorklet.addModule(deps.workletUrl);
    } catch (e) {
      void ctx.close().catch(() => undefined);
      throw e;
    }
    const mixer = new AudioMixer(ctx, deps);
    // Not awaited: a context that waits for a user gesture would keep the panel in "Audio is
    // starting …"; the panel shows it as paused with a button that resumes it (`resume`).
    if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
    return mixer;
  }

  /** Resumes a suspended context (from a click: WebKit may wait for a user gesture). */
  resume(): void {
    if (!this.disposed && this.ctx.state !== 'running' && this.ctx.state !== 'closed') void this.ctx.resume().catch(() => undefined).then(() => this.emit());
  }

  /** Opens the input of channel `id` again (a device that failed, ended or waits for permission). */
  retry(id: string): void {
    const live = this.live.get(id);
    if (!live || this.disposed) return;
    live.key = '';
    this.reapply();
  }

  private constructor(
    private readonly ctx: AudioContext,
    private readonly deps: MixerDeps,
  ) {
    this.master = new AudioWorkletNode(ctx, MASTER_PROCESSOR, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    // The master's output only keeps the graph running; the stream gets its blocks.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    this.master.connect(sink).connect(ctx.destination);
    this.monitor = ctx.createGain();
    this.monitor.connect(ctx.destination);
    this.master.port.onmessage = (e: MessageEvent<FromMaster>) => this.fromMaster(e.data);
    this.offDeviceChange = deps.onDeviceChange(() => void this.followDevices());
    ctx.onstatechange = () => {
      if (this.disposed) return;
      // WebKit interrupts a context when another app takes the audio device; resume it.
      if (ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => undefined);
      this.emit();
    };
  }

  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  /** `running`, `suspended`, `interrupted` (WebKit) or `closed`. */
  get state(): string {
    return this.ctx.state;
  }

  /** The channels shown by the last `apply`. */
  get channels(): readonly ShownChannel[] {
    return this.shown;
  }

  statusOf(id: string): ChannelStatus {
    return this.live.get(id)?.status ?? IDLE;
  }

  get soloed(): ReadonlySet<string> {
    return this.solo;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Meter readings of channel `id` (about every 50 ms). */
  onMeter(id: string, listener: MeterListener): () => void {
    return this.listen(id, listener);
  }

  /** Meter readings of the master (with the limiter's gain reduction). */
  onMasterMeter(listener: MeterListener): () => void {
    return this.listen(MASTER_KEY, listener);
  }

  private listen(key: string, listener: MeterListener): () => void {
    let set = this.meters.get(key);
    if (!set) this.meters.set(key, (set = new Set()));
    set.add(listener);
    return () => void set.delete(listener);
  }

  private emit(): void {
    this.version += 1;
    for (const l of this.listeners) l();
  }

  // -----------------------------------------------------------------------------------------------
  // The graph follows the show.

  /** Brings channels, inputs and parameters in line with `show` and the offered sounds. */
  apply(show: LiveShow, offers: AudioOffers): void {
    if (this.disposed) return;
    this.last = { show, offers };
    offers.routesElements = true;
    const mix = mixOf(show);
    const shown = shownChannels(mix, show.sources, offers.ids());
    const keep = new Set<string>();
    const wantsRnnoise = shown.some((s) => s.channel.filters.some((f) => f.kind === 'suppress' && f.on));
    if (wantsRnnoise) this.loadRnnoise();
    for (const { channel } of shown) {
      keep.add(channel.id);
      const live = this.live.get(channel.id) ?? this.create(channel.id);
      const offer = channel.kind === 'source' ? offers.get(channel.sourceId) : undefined;
      const key = inputKey(channel, offer);
      if (key !== live.key) {
        this.disconnect(live);
        live.key = key;
        this.connect(live, channel, offer);
      } else this.update(live, channel);
      const params = stripParams(channel, this.solo, this.ctx.sampleRate, channel.kind === 'source' ? offers.levelOf(channel.sourceId) : undefined);
      const paramsKey = JSON.stringify(params);
      if (paramsKey !== live.paramsKey) {
        live.paramsKey = paramsKey;
        this.post(live, { type: 'params', params });
      }
      if (wantsRnnoise && this.rnnoiseBytes && !live.rnnoiseSent) {
        live.rnnoiseSent = true;
        this.post(live, { type: 'rnnoise', bytes: this.rnnoiseBytes.slice(0) });
      }
      this.suppressionStatus(live, channel);
    }
    for (const id of [...this.live.keys()]) if (!keep.has(id)) this.destroy(id);
    const master = masterParams(mix);
    const masterKey = JSON.stringify(master);
    if (masterKey !== this.masterKey) {
      this.masterKey = masterKey;
      this.toMaster({ type: 'params', params: master });
    }
    this.monitor.gain.setTargetAtTime(dbToGain(mix.master.monitorDb), this.ctx.currentTime, 0.02);
    this.shown = shown;
    this.emit();
  }

  private reapply(): void {
    if (this.last) this.apply(this.last.show, this.last.offers);
  }

  /** Applies a changed channel at once (a fader being dragged), before the show catches up. */
  preview(channel: AudioChannel): void {
    const live = this.live.get(channel.id);
    if (!live || !this.last || this.disposed) return;
    const level = channel.kind === 'source' ? this.last.offers.levelOf(channel.sourceId) : undefined;
    const params = stripParams(channel, this.solo, this.ctx.sampleRate, level);
    const paramsKey = JSON.stringify(params);
    if (paramsKey === live.paramsKey) return;
    live.paramsKey = paramsKey;
    this.post(live, { type: 'params', params });
    this.update(live, channel);
  }

  /** Applies a changed master bus at once. */
  previewMaster(master: MasterBus): void {
    if (this.disposed) return;
    const params = masterParams({ channels: [], master });
    const key = JSON.stringify(params);
    if (key !== this.masterKey) {
      this.masterKey = key;
      this.toMaster({ type: 'params', params });
    }
    this.monitor.gain.setTargetAtTime(dbToGain(master.monitorDb), this.ctx.currentTime, 0.02);
  }

  /** Solo puts the channel on the monitor alone (with other soloed ones); the stream is untouched. */
  setSolo(id: string, on: boolean): void {
    if (on === this.solo.has(id)) return;
    if (on) this.solo.add(id);
    else this.solo.delete(id);
    this.reapply();
  }

  private create(id: string): Live {
    const node = new AudioWorkletNode(this.ctx, CHANNEL_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 2,
      outputChannelCount: [2, 2],
      channelCount: 2,
      channelCountMode: 'max',
      channelInterpretation: 'speakers',
    });
    node.connect(this.master, 0, 0);
    node.connect(this.monitor, 1, 0);
    const live: Live = { node, key: '', gen: 0, input: null, stream: null, element: null, osc: null, toneGain: null, device: '', since: 0, lost: '', gone: false, mayRetry: false, offs: [], status: IDLE, paramsKey: '', rnnoiseSent: false, suppression: null, suppressionDetail: '' };
    node.port.onmessage = (e: MessageEvent<FromChannel>) => {
      const m = e.data;
      if (m.type === 'meter') this.meters.get(id)?.forEach((l) => l(m));
      else if (this.live.get(id) === live) {
        live.suppression = m.state;
        live.suppressionDetail = m.detail ?? '';
        this.reapply();
      }
    };
    this.live.set(id, live);
    return live;
  }

  private destroy(id: string): void {
    const live = this.live.get(id);
    if (!live) return;
    this.live.delete(id);
    this.solo.delete(id);
    this.disconnect(live);
    this.post(live, { type: 'dispose' });
    live.node.port.onmessage = null;
    live.node.disconnect();
  }

  private post(live: Live, m: ToChannel): void {
    live.node.port.postMessage(m);
  }

  private toMaster(m: ToMaster): void {
    this.master.port.postMessage(m);
  }

  private setStatus(live: Live, patch: Partial<ChannelStatus>): void {
    live.status = { ...live.status, ...patch };
    this.emit();
  }

  private suppressionStatus(live: Live, channel: AudioChannel): void {
    const on = channel.filters.some((f) => f.kind === 'suppress' && f.on);
    let state: SuppressionState | null = null;
    let detail = '';
    if (on) {
      if (this.rnnoiseFailed) state = 'unavailable';
      else if (live.suppression) {
        state = live.suppression;
        detail = live.suppressionDetail;
      } else state = 'waiting';
    }
    if (state !== live.status.suppression || detail !== live.status.suppressionDetail) live.status = { ...live.status, suppression: state, suppressionDetail: detail };
  }

  private loadRnnoise(): void {
    if (this.rnnoise) return;
    this.rnnoise = this.deps.rnnoiseBytes().then(
      (bytes) => bytes,
      () => null,
    );
    void this.rnnoise.then((bytes) => {
      if (this.disposed) return;
      this.rnnoiseBytes = bytes;
      this.rnnoiseFailed = bytes === null;
      this.reapply();
    });
  }

  // -----------------------------------------------------------------------------------------------
  // Inputs.

  private connect(live: Live, channel: AudioChannel, offer: AudioOffer | undefined): void {
    switch (channel.kind) {
      case 'device':
        void this.connectDevice(live, channel);
        return;
      case 'tone':
        this.connectTone(live, channel);
        return;
      case 'media':
        this.connectMedia(live, channel);
        return;
      case 'source':
        this.connectOffer(live, offer);
        return;
    }
  }

  private async connectDevice(live: Live, c: DeviceChannel): Promise<void> {
    const gen = live.gen;
    if (c.deviceId) this.setLost(live, '');
    this.setStatus(live, { input: 'starting', error: null, label: '' });
    const waiting = setTimeout(() => {
      if (gen === live.gen && !this.disposed && live.status.input === 'starting') this.setStatus(live, { input: 'waiting' });
    }, DEVICE_WAIT_MS);
    let stream: MediaStream;
    try {
      stream = await this.deps.getUserMedia({
        audio: { deviceId: c.deviceId ? { exact: c.deviceId } : undefined, echoCancellation: c.processing, noiseSuppression: c.processing, autoGainControl: c.processing },
        video: false,
      });
    } catch (e) {
      if (gen === live.gen && !this.disposed) {
        live.mayRetry = false;
        this.setStatus(live, { input: 'error', error: e });
      }
      return;
    } finally {
      clearTimeout(waiting);
    }
    if (gen !== live.gen || this.disposed) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const track = stream.getAudioTracks()[0];
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      this.setStatus(live, { input: 'error', error: new DOMException('no audio track', 'NotFoundError') });
      return;
    }
    const source = this.ctx.createMediaStreamSource(stream);
    source.connect(live.node);
    live.input = source;
    live.stream = stream;
    live.device = track.getSettings?.().deviceId || c.deviceId;
    live.since = this.deps.now();
    live.mayRetry = false;
    if (live.device === live.lost) this.setLost(live, '');
    this.watchTrack(live, track, () => {
      if (!c.deviceId) this.setLost(live, live.device);
      if (this.deps.now() - live.since >= DEVICE_STABLE_MS) live.mayRetry = true;
      this.deps.onLost(new Error('[live] microphone: the microphone was disconnected'));
      // It may be back already (a loose plug), or the system's default is another device now.
      void this.followDevices();
    });
    this.setStatus(live, { input: track.muted ? 'muted' : 'running', label: track.label });
  }

  private setLost(live: Live, device: string): void {
    live.lost = device;
    live.gone = false;
  }

  /**
   * The system's devices changed, or a captured one ended: opens the device of each channel that
   * lost it, or failed to open it, once it is listed again. A channel on the system's default takes
   * the current default meanwhile and goes back when the device it lost returns. A device that
   * fails again waits until it has been seen missing: opening a device can itself announce a
   * change, which must not make a loop. A channel switched to another device is left alone.
   */
  private async followDevices(): Promise<void> {
    const seq = ++this.deviceSeq;
    let ids: string[];
    try {
      ids = await this.deps.microphones();
    } catch {
      return;
    }
    if (this.disposed || seq !== this.deviceSeq) return;
    for (const { channel } of this.shown) {
      const live = this.live.get(channel.id);
      if (!live || channel.kind !== 'device') continue;
      const own = channel.deviceId || live.lost;
      const listed = own ? ids.includes(own) : ids.length > 0;
      if (!listed) {
        live.mayRetry = true;
        live.gone = live.lost !== '';
      }
      const { input } = live.status;
      const down = input === 'ended' || input === 'error';
      // Not `mayRetry`: opening the current default meanwhile has used that up.
      const back = live.gone && listed && (down || input === 'running' || input === 'muted');
      if (back) live.gone = false;
      if (back || (live.mayRetry && down && (channel.deviceId ? listed : ids.length > 0))) this.retry(channel.id);
    }
  }

  private watchTrack(live: Live, track: MediaStreamTrack, onEnded?: () => void): void {
    const ended = () => {
      this.setStatus(live, { input: 'ended' });
      onEnded?.();
    };
    const muted = () => this.setStatus(live, { input: track.muted ? 'muted' : 'running' });
    track.addEventListener('ended', ended);
    track.addEventListener('mute', muted);
    track.addEventListener('unmute', muted);
    live.offs.push(() => {
      track.removeEventListener('ended', ended);
      track.removeEventListener('mute', muted);
      track.removeEventListener('unmute', muted);
    });
  }

  private connectTone(live: Live, c: ToneChannel): void {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = c.frequency;
    gain.gain.value = dbToGain(c.levelDb);
    osc.connect(gain).connect(live.node);
    osc.start();
    live.osc = osc;
    live.toneGain = gain;
    live.input = gain;
    this.setStatus(live, { input: 'running', error: null });
  }

  private connectMedia(live: Live, c: MediaChannel): void {
    if (!c.mediaId) {
      this.setStatus(live, { input: 'waiting', error: null, playing: false });
      return;
    }
    const el = this.deps.createAudio(this.deps.mediaUrl(c.mediaId));
    el.loop = c.loop;
    const source = this.ctx.createMediaElementSource(el);
    source.connect(live.node);
    live.element = el;
    live.input = source;
    const playing = () => this.setStatus(live, { playing: !el.paused, input: 'running' });
    const failed = () => this.setStatus(live, { input: 'error', error: el.error, playing: false });
    el.addEventListener('play', playing);
    el.addEventListener('pause', playing);
    el.addEventListener('ended', playing);
    el.addEventListener('error', failed);
    live.offs.push(() => {
      el.removeEventListener('play', playing);
      el.removeEventListener('pause', playing);
      el.removeEventListener('ended', playing);
      el.removeEventListener('error', failed);
    });
    this.setStatus(live, { input: 'running', error: null, playing: false });
  }

  private connectOffer(live: Live, offer: AudioOffer | undefined): void {
    if (!offer) {
      this.setStatus(live, { input: 'waiting', error: null });
      return;
    }
    try {
      let source: AudioNode;
      if (offer.track) {
        source = this.ctx.createMediaStreamSource(new MediaStream([offer.track]));
        this.watchTrack(live, offer.track);
      } else {
        const el = offer.element!;
        let s = this.elementSources.get(el);
        if (!s) {
          s = this.ctx.createMediaElementSource(el);
          this.elementSources.set(el, s);
        }
        source = s;
      }
      source.connect(live.node);
      live.input = source;
      this.setStatus(live, { input: offer.track?.muted ? 'muted' : 'running', error: null });
    } catch (e) {
      this.setStatus(live, { input: 'error', error: e });
    }
  }

  /** Changes of an input that need no reconnect (tone frequency and level, file loop). */
  private update(live: Live, c: AudioChannel): void {
    if (c.kind === 'tone' && live.osc && live.toneGain) {
      live.osc.frequency.setTargetAtTime(c.frequency, this.ctx.currentTime, 0.01);
      live.toneGain.gain.setTargetAtTime(dbToGain(c.levelDb), this.ctx.currentTime, 0.01);
    }
    if (c.kind === 'media' && live.element) live.element.loop = c.loop;
  }

  private disconnect(live: Live): void {
    live.gen += 1;
    for (const off of live.offs) off();
    live.offs = [];
    try {
      live.input?.disconnect();
    } catch {
      /* already disconnected */
    }
    live.input = null;
    live.stream?.getTracks().forEach((t) => t.stop());
    live.stream = null;
    if (live.osc) {
      live.osc.stop();
      live.osc.disconnect();
      live.osc = null;
      live.toneGain = null;
    }
    if (live.element) {
      live.element.pause();
      live.element.removeAttribute('src');
      live.element.load();
      live.element = null;
    }
    live.status = { ...IDLE, suppression: live.status.suppression, suppressionDetail: live.status.suppressionDetail };
  }

  // -----------------------------------------------------------------------------------------------
  // Media channels.

  /** Play, pause or restart the file of media channel `id` (call from a click). */
  media(id: string, action: 'play' | 'pause' | 'restart'): Promise<void> {
    const el = this.live.get(id)?.element;
    if (!el) return Promise.resolve();
    if (action === 'pause') {
      el.pause();
      return Promise.resolve();
    }
    if (action === 'restart') el.currentTime = 0;
    return el.play();
  }

  // -----------------------------------------------------------------------------------------------
  // The stream.

  /** Feeds the program mix to `sink` (the current engine), or stops feeding (`null`). */
  setSink(sink: AudioSink | null): void {
    if (sink === this.sink) return;
    this.sink = sink;
    sink?.setAudioFeed(this.ctx.sampleRate);
    this.toMaster({ type: 'capture', on: sink !== null });
  }

  private fromMaster(m: FromMaster): void {
    if (m.type === 'block') {
      const sink = this.sink;
      if (sink && !sink.closed) sink.pushAudio(m.channels, this.deps.now());
      return;
    }
    this.meters.get(MASTER_KEY)?.forEach((l) => l(m));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offDeviceChange();
    if (this.last) this.last.offers.routesElements = false;
    for (const id of [...this.live.keys()]) this.destroy(id);
    this.sink?.setAudioFeed(null);
    this.sink = null;
    this.master.port.onmessage = null;
    this.listeners.clear();
    this.meters.clear();
    void this.ctx.close().catch(() => undefined);
  }
}
