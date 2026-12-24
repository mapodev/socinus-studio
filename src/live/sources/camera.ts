/**
 * Camera sources of the Live Studio (1.0.0, "several cameras"): every camera source of the show
 * captures its own device at the same time (`getUserMedia` per source, with the `deviceId`
 * constraint) and feeds its own source in the compositor the way screen captures do (`screen.ts`):
 * a transferred track, else frames sent from the window (`feed.ts`, with its flow control).
 *
 * - **Choice per source, kept on this computer**: off, automatic or a device. Device ids belong to
 *   this computer, so the choices are stored here (`CAMERAS_KEY`, by source id); a source without
 *   a choice uses its show's `deviceId` ('' = automatic).
 * - **Automatic** cameras take, in show order, the cameras no source chose, so the second camera
 *   of the interview template shows the second device without a choice. A running automatic
 *   camera keeps its device when others come and go. Before the system lists device ids (no
 *   permission yet), the first automatic camera opens the system default and the others wait for
 *   the list. No free camera left: the source shows its test picture and says so.
 * - **A chosen device that is not connected** (unplugged, or a show from another computer) is not
 *   replaced by another camera: the source shows its test picture until it is back or another
 *   choice is made.
 * - **Unplugged**: the source goes back to its test picture at once (never the last frame for
 *   ever), the message line says so, and the camera opens again when the system lists it again
 *   (`devicechange`).
 * - A new engine (other frame size off air, a replaced worker) gets the running tracks again; the
 *   size and frame rate of the primary output apply to running cameras at once.
 */
import { primaryVideo } from '../engine/composition';
import type { CameraSource, LiveShow, Source } from '../scene/model';
import type { LiveStore } from '../store';

/** A camera choice: `null` = off, `''` = automatic, otherwise a device id. */
export type CameraChoice = string | null;

export interface CameraDevice {
  /** '' while the system lists cameras without ids (no permission yet). */
  deviceId: string;
  label: string;
}

/** Choices of this computer per camera source id (`localStorage`). */
export const CAMERAS_KEY = 'sozzini.live.cameras';
/** The single camera picker before several cameras (`{ camera, mirror }`): read once, for the first camera. */
export const LEGACY_CAMERA_KEY = 'sozzini.live.camera';
/** Choices remembered at most (sources of other shows included); the oldest go first. */
export const MAX_CHOICES = 64;
/** Longest device id kept (`checkShow` takes 256 for `deviceId`). */
const MAX_DEVICE_ID = 256;

/** What a camera source opens. */
export interface CameraPlan {
  /** Device to open: '' = the system default; null = none (its test picture shows). */
  open: string | null;
  /**
   * `off`: switched off here; `chosen`: the chosen device; `auto`: picked automatically; `wait`:
   * automatic, waiting for the device list; `none`: automatic, no free camera; `missing`: the
   * chosen device is not connected.
   */
  why: 'off' | 'chosen' | 'auto' | 'wait' | 'none' | 'missing';
}

/** The choice of a camera source: this computer's, else its show's `deviceId`. */
export function cameraChoice(source: CameraSource, choices: Readonly<Record<string, CameraChoice>>): CameraChoice {
  const c = choices[source.id];
  return c === undefined ? source.deviceId : c;
}

/**
 * Which device each camera source opens (pure), in show order. `current`: the device each running
 * capture really has (an automatic camera keeps it while it is still free).
 */
export function planCameras(
  cameras: readonly CameraSource[],
  choices: Readonly<Record<string, CameraChoice>>,
  devices: readonly CameraDevice[],
  current: ReadonlyMap<string, string> = new Map(),
): Map<string, CameraPlan> {
  const listed = new Set(devices.map((d) => d.deviceId).filter(Boolean));
  const known = listed.size > 0;
  const wanted = cameras.map((c) => cameraChoice(c, choices));
  const taken = new Set(wanted.filter((w): w is string => !!w && listed.has(w)));
  const out = new Map<string, CameraPlan>();
  const autos: CameraSource[] = [];
  cameras.forEach((c, i) => {
    const w = wanted[i]!;
    if (w === null) out.set(c.id, { open: null, why: 'off' });
    else if (w === '') autos.push(c);
    else if (!known || listed.has(w)) out.set(c.id, { open: w, why: 'chosen' });
    else out.set(c.id, { open: null, why: 'missing' });
  });
  if (!known) {
    autos.forEach((c, n) => out.set(c.id, n === 0 ? { open: '', why: 'auto' } : { open: null, why: 'wait' }));
    return out;
  }
  // Running automatic cameras keep their device; the others take the free ones in list order.
  const rest: CameraSource[] = [];
  for (const c of autos) {
    const d = current.get(c.id);
    if (d && listed.has(d) && !taken.has(d)) {
      taken.add(d);
      out.set(c.id, { open: d, why: 'auto' });
    } else rest.push(c);
  }
  const free = devices.map((d) => d.deviceId).filter((id) => id && !taken.has(id));
  rest.forEach((c, n) => out.set(c.id, n < free.length ? { open: free[n]!, why: 'auto' } : { open: null, why: 'none' }));
  return out;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * This computer's choices; the single picker of before (`LEGACY_CAMERA_KEY`) becomes the choice of
 * `firstCamera` (the show's first camera, which it fed) and is removed.
 */
export function loadChoices(storage: Store | null, firstCamera: string | null): Record<string, CameraChoice> {
  const out: Record<string, CameraChoice> = {};
  if (!storage) return out;
  try {
    const v = JSON.parse(storage.getItem(CAMERAS_KEY) ?? 'null') as { choices?: unknown } | null;
    const c = v && typeof v.choices === 'object' && v.choices !== null ? (v.choices as Record<string, unknown>) : null;
    if (c) {
      for (const [id, choice] of Object.entries(c).slice(-MAX_CHOICES)) {
        if (id.length <= 64 && (choice === null || (typeof choice === 'string' && choice.length <= MAX_DEVICE_ID))) out[id] = choice;
      }
      return out;
    }
    const legacy = JSON.parse(storage.getItem(LEGACY_CAMERA_KEY) ?? 'null') as { camera?: unknown } | null;
    if (legacy && firstCamera && (legacy.camera === null || (typeof legacy.camera === 'string' && legacy.camera.length <= MAX_DEVICE_ID))) {
      out[firstCamera] = legacy.camera;
      saveChoices(storage, out);
    }
    if (legacy) storage.removeItem(LEGACY_CAMERA_KEY);
  } catch {
    // Unreadable: every camera is automatic.
  }
  return out;
}

export function saveChoices(storage: Store | null, choices: Readonly<Record<string, CameraChoice>>): void {
  try {
    const entries = Object.entries(choices).slice(-MAX_CHOICES);
    storage?.setItem(CAMERAS_KEY, JSON.stringify({ choices: Object.fromEntries(entries) }));
  } catch {
    // Storage full or unavailable: the choice lasts until the window closes.
  }
}

/** The camera sources of a show, in show order. */
export function cameraSources(show: Pick<LiveShow, 'sources'>): CameraSource[] {
  return show.sources.filter((s): s is CameraSource => s.kind === 'camera');
}

/**
 * How a camera is mirrored: not at all, in the operator's views only (the default for a presenter
 * facing the camera, as video calls show the self-view), or also on air (stream and recording).
 */
export type MirrorMode = 'off' | 'preview' | 'all';
export const MIRROR_MODES: readonly MirrorMode[] = ['off', 'preview', 'all'];

export function mirrorModeOf(source: CameraSource): MirrorMode {
  return source.mirrorOutput ? 'all' : source.mirror ? 'preview' : 'off';
}

/** `show` with camera source `id` mirrored as `mode` says. */
export function withMirror(show: LiveShow, id: string, mode: MirrorMode): LiveShow {
  if (!show.sources.some((s) => s.id === id && s.kind === 'camera' && mirrorModeOf(s) !== mode)) return show;
  return {
    ...show,
    sources: show.sources.map((s) => {
      if (s.id !== id || s.kind !== 'camera') return s;
      const { mirrorOutput: _old, ...rest } = s;
      return { ...rest, mirror: mode !== 'off', ...(mode === 'all' ? { mirrorOutput: true as const } : {}) };
    }),
  };
}

export interface CameraStatus {
  /**
   * `off`, `missing` (the chosen device is not connected), `waiting` (for the device list), `none`
   * (automatic, no free camera), `opening`, `live` or `error` (`error` says why).
   */
  state: 'off' | 'missing' | 'waiting' | 'none' | 'opening' | 'live' | 'error';
  /** Name of the device captured or being opened ('' while unknown). */
  label: string;
  /** How its frames reach the compositor. */
  via: 'pending' | 'track' | 'frames';
  /** It was unplugged and has not run since. */
  lost: boolean;
  error: unknown;
}

/** Status of a camera source the plan opens nothing for. */
const IDLE_STATES: Record<CameraPlan['why'], CameraStatus['state']> = { off: 'off', wait: 'waiting', none: 'none', missing: 'missing', chosen: 'opening', auto: 'opening' };

export const CAMERA_IDLE: CameraStatus = Object.freeze({ state: 'off', label: '', via: 'pending', lost: false, error: null });

/** What the runner may call (replaced in tests). */
export interface CameraDeps {
  /** Null where the webview has none (the studio's support check says so; cameras keep their test picture). */
  getUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null;
  /** The system's cameras (`videoinput`). */
  devices: () => Promise<CameraDevice[]>;
  /** Calls `listener` when cameras come or go; returns the unsubscribe. */
  onDeviceChange: (listener: () => void) => () => void;
  storage: Store | null;
}

export function browserCameraDeps(): CameraDeps {
  const md = typeof navigator === 'undefined' ? undefined : (navigator.mediaDevices as MediaDevices | undefined);
  let storage: Store | null = null;
  try {
    storage = typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    storage = null;
  }
  return {
    getUserMedia: typeof md?.getUserMedia === 'function' ? (c) => md.getUserMedia(c) : null,
    devices: async () => ((await md?.enumerateDevices()) ?? []).filter((d) => d.kind === 'videoinput').map((d) => ({ deviceId: d.deviceId, label: d.label })),
    onDeviceChange: (listener) => {
      md?.addEventListener('devicechange', listener);
      return () => md?.removeEventListener('devicechange', listener);
    },
    storage,
  };
}

interface Capture {
  /** The device asked for ('' = the system default). */
  asked: string;
  /** The device it really is (the track's settings). */
  device: string;
  track: MediaStreamTrack;
  via: CameraStatus['via'];
  off: () => void;
}

/** The camera size and frame rate: those of the primary output. */
function wanted(show: LiveShow): MediaTrackConstraints {
  const v = primaryVideo(show);
  return { width: { ideal: v.width }, height: { ideal: v.height }, frameRate: { ideal: v.fps } };
}

const byStore = new WeakMap<LiveStore, CameraCaptures>();
const runnerListeners = new Set<() => void>();

/** The running cameras of a studio (made by the devices panel), for other panels. */
export function cameraCapturesOf(store: LiveStore): CameraCaptures | null {
  return byStore.get(store) ?? null;
}

/** Calls `listener` when a studio's camera runner is made or disposed (`cameraCapturesOf` changes). */
export function subscribeCameraCaptures(listener: () => void): () => void {
  runnerListeners.add(listener);
  return () => void runnerListeners.delete(listener);
}

const runnersChanged = () => runnerListeners.forEach((l) => l());

/** The camera captures of one Live Studio (one per studio store; `dispose` stops them all). */
export class CameraCaptures {
  private readonly captures = new Map<string, Capture>();
  private readonly status = new Map<string, CameraStatus>();
  /** Bumped by every open and release: a `getUserMedia` answering late is stopped. */
  private readonly gens = new Map<string, number>();
  /** Device being opened per source. */
  private readonly opening = new Map<string, string>();
  /** Device that failed to open (or was unplugged) per source: not tried again before the device list changes or `retry`. */
  private readonly failed = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private readonly offDeviceChange: () => void;
  private choices: Record<string, CameraChoice>;
  private list: CameraDevice[] = [];
  private listSeq = 0;
  private queued = false;
  private disposed = false;
  /** Bumped by every status change (snapshot for `useSyncExternalStore`). */
  version = 0;

  constructor(
    private readonly store: LiveStore,
    /** A camera could not be opened or was unplugged (the message line). */
    private readonly onError: (error: unknown) => void,
    private readonly deps: CameraDeps = browserCameraDeps(),
  ) {
    this.choices = loadChoices(deps.storage, cameraSources(store.getState().show)[0]?.id ?? null);
    this.unsubscribe = store.subscribe((s, prev) => {
      if (s.engine !== prev.engine && s.engine) this.queue(true);
      else if (s.show.sources !== prev.show.sources) this.queue(false);
      if (s.show.formats !== prev.show.formats) this.applySize(s.show, prev.show);
    });
    this.offDeviceChange = deps.onDeviceChange(() => void this.refresh(true));
    byStore.set(store, this);
    runnersChanged();
    void this.refresh(false);
  }

  /** The system's cameras as last listed. */
  get devices(): readonly CameraDevice[] {
    return this.list;
  }

  choiceOf(source: CameraSource): CameraChoice {
    return cameraChoice(source, this.choices);
  }

  statusOf(id: string): CameraStatus {
    return this.status.get(id) ?? CAMERA_IDLE;
  }

  /** For `useSyncExternalStore`: called after every status change. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Chooses the device of camera source `id` on this computer (`null` off, '' automatic). */
  choose(id: string, choice: CameraChoice): void {
    if (this.disposed) return;
    const { [id]: _old, ...rest } = this.choices;
    this.choices = { ...rest, [id]: choice };
    saveChoices(this.deps.storage, this.choices);
    this.failed.delete(id);
    this.sync();
  }

  /** Opens the camera of source `id` again after it failed (another app may have released it). */
  retry(id: string): void {
    if (this.disposed) return;
    this.failed.delete(id);
    this.sync();
  }

  /** Mirrors camera source `id` as `mode` says (saved with the show). */
  setMirror(id: string, mode: MirrorMode): void {
    const s = this.store.getState();
    const show = withMirror(s.show, id, mode);
    if (show !== s.show) this.store.setState({ show });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    this.offDeviceChange();
    if (byStore.get(this.store) === this) byStore.delete(this.store);
    for (const id of [...this.captures.keys()]) this.release(id);
    this.opening.clear();
    this.listeners.clear();
    runnersChanged();
  }

  // -----------------------------------------------------------------------------------------------

  /** Lists the cameras again (`fresh`: the list changed, so failed devices are tried again) and follows. */
  private async refresh(fresh: boolean): Promise<void> {
    const seq = ++this.listSeq;
    let list: CameraDevice[];
    try {
      list = await this.deps.devices();
    } catch {
      list = [];
    }
    if (this.disposed || seq !== this.listSeq) return;
    this.list = list;
    if (fresh) this.failed.clear();
    this.sync();
    this.emit();
  }

  /** Follows the show after the other listeners of the same change (the engine declares a new source first). */
  private queue(feedAll: boolean): void {
    if (feedAll) queueMicrotask(() => this.feedAll());
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.sync();
    });
  }

  private feedAll(): void {
    if (this.disposed) return;
    for (const id of this.captures.keys()) void this.feed(id);
  }

  /** Opens, switches and closes the captures as the plan says. */
  private sync(): void {
    if (this.disposed) return;
    const cameras = cameraSources(this.store.getState().show);
    const current = new Map<string, string>();
    for (const [id, c] of this.captures) current.set(id, c.device);
    for (const [id, d] of this.opening) if (d) current.set(id, d);
    const plan = planCameras(cameras, this.choices, this.list, current);
    let changed = false;
    for (const camera of cameras) {
      const p = plan.get(camera.id)!;
      const c = this.captures.get(camera.id);
      if (p.open === null) {
        if (c || this.opening.has(camera.id)) {
          this.bump(camera.id);
          this.opening.delete(camera.id);
          this.release(camera.id);
          this.store.getState().engine?.sourceReset(camera.id);
        }
        changed = this.set(camera.id, { state: IDLE_STATES[p.why], label: '', via: 'pending', error: null }) || changed;
        continue;
      }
      if (c && (c.asked === p.open || c.device === p.open)) continue;
      if (this.opening.get(camera.id) === p.open) continue;
      if (this.failed.get(camera.id) === p.open) continue;
      this.open(camera.id, p.open);
    }
    // Sources that left the show.
    const ids = new Set(cameras.map((c) => c.id));
    for (const id of new Set([...this.captures.keys(), ...this.status.keys(), ...this.opening.keys()])) {
      if (ids.has(id)) continue;
      this.bump(id);
      this.opening.delete(id);
      this.release(id);
      this.status.delete(id);
      changed = true;
    }
    if (changed) this.emit();
  }

  private open(id: string, device: string): void {
    const getUserMedia = this.deps.getUserMedia;
    if (!getUserMedia) return;
    const gen = this.bump(id);
    this.opening.set(id, device);
    this.set(id, { state: 'opening', label: this.list.find((d) => d.deviceId === device)?.label ?? '', error: null });
    this.emit();
    const video: MediaTrackConstraints = { ...wanted(this.store.getState().show), ...(device ? { deviceId: { exact: device } } : {}) };
    let pending: Promise<MediaStream>;
    try {
      pending = getUserMedia({ video, audio: false });
    } catch (e) {
      pending = Promise.reject(e);
    }
    pending.then(
      (stream) => {
        const track = stream.getVideoTracks()[0];
        for (const t of stream.getTracks()) if (t !== track) t.stop();
        if (this.disposed || gen !== this.gens.get(id)) {
          track?.stop();
          return;
        }
        this.opening.delete(id);
        if (!track) return this.fail(id, device, new DOMException('no video track', 'NotFoundError'));
        this.attach(id, device, track);
        // With the permission given, the system lists the cameras with ids and names now.
        if (!this.list.some((d) => d.deviceId)) void this.refresh(false);
      },
      (e: unknown) => {
        if (this.disposed || gen !== this.gens.get(id)) return;
        this.opening.delete(id);
        this.fail(id, device, e);
      },
    );
  }

  private fail(id: string, device: string, error: unknown): void {
    this.failed.set(id, device);
    this.set(id, { state: 'error', via: 'pending', error });
    this.emit();
    this.onError(error);
  }

  /** Takes `track` as the capture of source `id`; a previous one stops (its picture stays until the new frames). */
  private attach(id: string, asked: string, track: MediaStreamTrack): void {
    const old = this.captures.get(id);
    const settings = track.getSettings?.() ?? {};
    const capture: Capture = { asked, device: settings.deviceId || asked, track, via: 'pending', off: () => undefined };
    const ended = () => this.ended(id, capture);
    track.addEventListener?.('ended', ended);
    capture.off = () => track.removeEventListener?.('ended', ended);
    this.captures.set(id, capture);
    this.failed.delete(id);
    if (old) {
      old.off();
      old.track.stop();
    }
    this.set(id, { state: 'live', label: track.label, via: 'pending', lost: false, error: null });
    this.emit();
    void this.feed(id);
  }

  /** Hands the capture of `id` to the current engine: as a track, else frame by frame. */
  private async feed(id: string): Promise<void> {
    const c = this.captures.get(id);
    const engine = this.store.getState().engine;
    if (!c || !engine || engine.closed) return;
    const ok = await engine.sourceTrack(id, c.track);
    if (this.captures.get(id) !== c || this.store.getState().engine !== engine || engine.closed || c.track.readyState === 'ended') return;
    if (!ok) engine.sourcePump(id, c.track);
    c.via = ok ? 'track' : 'frames';
    if (this.set(id, { via: c.via })) this.emit();
  }

  /**
   * Unplugged (or taken by the system): the source shows its test picture at once and the message
   * line says so; it opens again when the system lists the camera again. `stop()` of our own never
   * fires `ended`.
   */
  private ended(id: string, c: Capture): void {
    if (this.captures.get(id) !== c) return;
    c.off();
    this.captures.delete(id);
    // Not opened again before the system lists its cameras anew (`devicechange`).
    this.failed.set(id, this.list.some((d) => d.deviceId) ? c.device : c.asked);
    this.store.getState().engine?.sourceReset(id);
    this.set(id, { state: 'none', label: '', via: 'pending', lost: true, error: null });
    this.emit();
    this.onError(new Error('[live] camera: the camera was disconnected'));
  }

  /** Stops the capture of `id` (listener off, track stopped). */
  private release(id: string): void {
    const c = this.captures.get(id);
    if (!c) return;
    c.off();
    c.track.stop();
    this.captures.delete(id);
  }

  /** The primary output's size or rate changed: running cameras follow at once. */
  private applySize(show: LiveShow, prev: LiveShow): void {
    const a = primaryVideo(show);
    const b = primaryVideo(prev);
    if (a.width === b.width && a.height === b.height && a.fps === b.fps) return;
    for (const c of this.captures.values()) void c.track.applyConstraints?.(wanted(show)).catch(() => undefined);
  }

  private bump(id: string): number {
    const gen = (this.gens.get(id) ?? 0) + 1;
    this.gens.set(id, gen);
    return gen;
  }

  /** Changes the status of `id`; true when it changed. */
  private set(id: string, patch: Partial<CameraStatus>): boolean {
    const before = this.statusOf(id);
    const next = { ...before, ...patch };
    if ((Object.keys(next) as (keyof CameraStatus)[]).every((k) => next[k] === before[k])) return false;
    this.status.set(id, next);
    return true;
  }

  private emit(): void {
    this.version += 1;
    this.listeners.forEach((l) => l());
  }
}

/** Whether a source is a camera (for panels that list sources). */
export const isCamera = (s: Source): s is CameraSource => s.kind === 'camera';
