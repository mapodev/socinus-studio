/**
 * Screen and window capture sources (package G, docs/livestream/SCREEN.md).
 *
 * The surface comes from the system picker through `getDisplayMedia`, only from a click (user
 * gesture): on macOS WebKit presents ScreenCaptureKit's content-sharing picker itself, on Windows
 * WebView2 shows its own picker. The track reaches the compositor like the camera's
 * (`LiveEngine.sourceTrack`, else frames sent from the window).
 *
 * One capture per screen source of the show, for this session only (surfaces are never saved):
 * - picking again swaps the track while live; the old picture stays until the new one arrives,
 *   the stream never stops;
 * - a new engine (other frame size off air, a replaced worker) gets the running tracks again;
 * - a source that leaves the show stops its capture;
 * - a capture the system ends (window closed, sharing stopped in the system, permission
 *   withdrawn) keeps its last picture where the worker holds it and says so;
 * - frame rate and size caps of the source apply to a running capture at once; cursor and
 *   picker hint apply at the next pick.
 */
import { commitEdit, editedFormat, editedScene } from '../scene/edit';
import { MAX_ITEMS, MAX_SOURCES, newId, type LiveShow, type ScreenSource, type Source } from '../scene/model';
import { fullCanvas } from '../scene/transform';
import { audioOffersOf } from '../audio/inputs';
import type { LiveStore } from '../store';

/** What the window may call; null where the webview has no `getDisplayMedia`. */
export interface ScreenDeps {
  getDisplayMedia: ((options: DisplayMediaOptions) => Promise<MediaStream>) | null;
  /** The webview knows the `cursor` constraint (WebKit does not: it always shows the pointer). */
  cursorConstraint: boolean;
  /**
   * The webview can capture the system's sound with a screen (WebView2 on Windows: "Share system
   * audio" in its picker). WebKit cannot: on macOS desktop sound needs a native helper (later).
   */
  systemAudio?: boolean;
}

type ScreenConstraints = MediaTrackConstraints & { cursor?: 'always' | 'motion' | 'never' };

/** `getDisplayMedia` options; `selfBrowserSurface` is a Chromium/WebView2 option, others ignore it. */
export interface DisplayMediaOptions {
  video: ScreenConstraints;
  /** Raw system sound (no voice processing) where the webview offers it, else none. */
  audio: false | MediaTrackConstraints;
  selfBrowserSurface?: 'include' | 'exclude';
  /** Chromium/WebView2: offer "Share system audio" for whole screens. */
  systemAudio?: 'include';
}

export function browserScreenDeps(): ScreenDeps {
  const md = typeof navigator === 'undefined' ? undefined : (navigator.mediaDevices as MediaDevices | undefined);
  if (typeof md?.getDisplayMedia !== 'function') return { getDisplayMedia: null, cursorConstraint: false };
  const supported = (md.getSupportedConstraints?.() ?? {}) as MediaTrackSupportedConstraints & { cursor?: boolean };
  // WebView2 (its user agent says `Edg/`) captures system sound; WebKit has none.
  const systemAudio = typeof navigator !== 'undefined' && navigator.userAgent.includes('Edg/');
  return { getDisplayMedia: (o) => md.getDisplayMedia(o as DisplayMediaStreamOptions), cursorConstraint: supported.cursor === true, systemAudio };
}

/** Frame rate and size caps of `source` (also for `applyConstraints` on a running capture). */
export function captureCaps(source: ScreenSource): MediaTrackConstraints {
  const caps: MediaTrackConstraints = { frameRate: { ideal: source.fps, max: source.fps } };
  if (source.maxHeight > 0) caps.height = { max: source.maxHeight };
  return caps;
}

/**
 * `getDisplayMedia` options for `source`. Only `max`/`ideal` values: `min` and `exact` make the
 * call fail. The picker hint and the cursor are requests the webview may ignore.
 */
export function displayMediaOptions(source: ScreenSource, cursorConstraint: boolean, systemAudio = false): DisplayMediaOptions {
  const video: ScreenConstraints = captureCaps(source);
  if (source.surface !== 'any') video.displaySurface = source.surface;
  if (cursorConstraint) video.cursor = source.cursor ? 'always' : 'never';
  if (!systemAudio) return { video, audio: false, selfBrowserSurface: 'exclude' };
  return { video, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, selfBrowserSurface: 'exclude', systemAudio: 'include' };
}

export type CaptureSurface = 'monitor' | 'window' | 'browser' | null;

export interface CaptureInfo {
  /** The surface's name as the system gives it (window title or screen name; may be ''). */
  label: string;
  width: number;
  height: number;
  fps: number | null;
  surface: CaptureSurface;
  /** How frames reach the compositor: track in the worker, frames from the window, or not yet. */
  via: 'pending' | 'track' | 'frames';
  /** The system sends no frames right now (window minimised or on another space, screen locked). */
  muted: boolean;
  /** Pointer in the picture: as asked (`shown`/`hidden`) or the webview's choice (`system`). */
  cursor: 'shown' | 'hidden' | 'system';
}

export interface ScreenStatus {
  /** The system picker is open for this source. */
  picking: boolean;
  capture: CaptureInfo | null;
  /** The system ended the last capture; `capture` is null and the name of what was shared is in `endedLabel`. */
  ended: boolean;
  endedLabel: string;
  /** Why the last pick or option change failed: a `DOMException` from the webview, or `SHOW_FULL`. */
  error: unknown;
}

export const IDLE: ScreenStatus = Object.freeze({ picking: false, capture: null, ended: false, endedLabel: '', error: null });

/** Status key of a pick that adds a new screen source (never a source id). */
export const NEW_SOURCE = '';
/** `ScreenStatus.error` when a picked surface could not be added: the show or the scene is full. */
export const SHOW_FULL = 'showFull';
/**
 * `ScreenStatus.error` when nothing was picked in time: WebKit gives up after 60 s, but macOS 26
 * leaves its system picker open (seen 2026-12-19), so the panel says to cancel it there.
 */
export const PICK_TIMEOUT = 'pickTimeout';
const PICK_TIMEOUT_MS = 55_000;

export function captureInfo(track: MediaStreamTrack, via: CaptureInfo['via']): CaptureInfo {
  const s = track.getSettings() as MediaTrackSettings & { cursor?: string };
  const surface = s.displaySurface === 'monitor' || s.displaySurface === 'window' || s.displaySurface === 'browser' ? s.displaySurface : null;
  return {
    label: track.label,
    width: s.width ?? 0,
    height: s.height ?? 0,
    fps: typeof s.frameRate === 'number' ? s.frameRate : null,
    surface,
    via,
    muted: track.muted,
    cursor: s.cursor === 'never' ? 'hidden' : s.cursor === 'always' || s.cursor === 'motion' ? 'shown' : 'system',
  };
}

/** A new screen source with the defaults of `checkShow`. */
export function newScreenSource(name: string, id: string = newId()): ScreenSource {
  return { id, kind: 'screen', name, cursor: true, surface: 'any', fps: 30, maxHeight: 1080 };
}

/** `show` with `source` added and shown over the whole canvas of `formatId` on top of scene `sceneId`. */
export function withScreenSource(show: LiveShow, source: ScreenSource, sceneId: string, formatId: string, itemId: string = newId()): LiveShow {
  const item = { id: itemId, sourceId: source.id, name: '', visible: true, locked: false, opacity: 1, layouts: { [formatId]: { ...fullCanvas('fit'), hidden: false } } };
  return {
    ...show,
    sources: [...show.sources, source],
    scenes: show.scenes.map((s) => (s.id === sceneId ? { ...s, items: [...s.items, item] } : s)),
  };
}

/** `show` without source `id` and the items that show it. */
export function withoutSource(show: LiveShow, id: string): LiveShow {
  return {
    ...show,
    sources: show.sources.filter((s) => s.id !== id),
    scenes: show.scenes.map((s) => (s.items.some((i) => i.sourceId === id) ? { ...s, items: s.items.filter((i) => i.sourceId !== id) } : s)),
  };
}

/** `show` with screen source `id` changed by `patch`. */
export function withScreenOptions(show: LiveShow, id: string, patch: Partial<Pick<ScreenSource, 'cursor' | 'surface' | 'fps' | 'maxHeight'>>): LiveShow {
  return { ...show, sources: show.sources.map((s) => (s.id === id && s.kind === 'screen' ? { ...s, ...patch } : s)) };
}

interface Capture {
  track: MediaStreamTrack;
  /** The system sound captured with it (WebView2), offered to the audio mixer. */
  audio: MediaStreamTrack | null;
  info: CaptureInfo;
  off: () => void;
}

const sameInfo = (a: CaptureInfo, b: CaptureInfo) => (Object.keys(a) as (keyof CaptureInfo)[]).every((k) => a[k] === b[k]);

const byStore = new WeakMap<LiveStore, ScreenCaptures>();

/**
 * The running captures of a studio (made by the screen panel), for other panels that offer screen
 * sources, e.g. an "Add source" menu: `screenCapturesOf(store)?.pickNew(name)`, called in a click.
 */
export function screenCapturesOf(store: LiveStore): ScreenCaptures | null {
  return byStore.get(store) ?? null;
}

/** The screen captures of one Live Studio (one per studio store; `dispose` stops them all). */
export class ScreenCaptures {
  private readonly captures = new Map<string, Capture>();
  private readonly status = new Map<string, ScreenStatus>();
  /** Bumped by every pick and stop: a picker answering late for a stale request is stopped. */
  private readonly gens = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  /** A system picker is open (one at a time: WebKit takes one request per page). */
  private pickingKey: string | null = null;
  private disposed = false;
  /** Bumped by every status change (snapshot for `useSyncExternalStore`). */
  version = 0;

  constructor(
    private readonly store: LiveStore,
    private readonly deps: ScreenDeps = browserScreenDeps(),
  ) {
    this.unsubscribe = store.subscribe((s, prev) => {
      if (s.engine !== prev.engine && s.engine) for (const id of [...this.captures.keys()]) void this.feed(id);
      if (s.show.sources !== prev.show.sources) this.followSources(s.show.sources, prev.show.sources);
      if (s.stats !== prev.stats) this.refresh();
    });
    byStore.set(store, this);
  }

  /** Whether this webview can capture screens at all. */
  get supported(): boolean {
    return this.deps.getDisplayMedia !== null;
  }

  /** Whether the webview honours the source's `cursor` option (else the system decides). */
  get cursorConstraint(): boolean {
    return this.deps.cursorConstraint;
  }

  /** Whether a system picker is open (for any source). */
  get busy(): boolean {
    return this.pickingKey !== null;
  }

  statusOf(key: string): ScreenStatus {
    return this.status.get(key) ?? IDLE;
  }

  /** For `useSyncExternalStore`: called after every status change. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Opens the system picker for screen source `id` (call from a click). Resolves true when it captures. */
  pick(id: string): Promise<boolean> {
    const source = this.store.getState().show.sources.find((s): s is ScreenSource => s.id === id && s.kind === 'screen');
    if (!source) return Promise.resolve(false);
    return this.pickSource(source);
  }

  /**
   * Opens the system picker for `source`, which the caller adds to the show right after this call
   * (the "Add source" menu); the capture starts only if the source is in the show by then.
   */
  pickSource(source: ScreenSource): Promise<boolean> {
    return this.request(source.id, source, () => this.store.getState().show.sources.some((s) => s.id === source.id));
  }

  /**
   * Opens the system picker for a new screen source (call from a click); once a surface is picked,
   * the source is added on top of the edited scene, over the whole canvas, and selected. Resolves
   * the new source id, or null (cancelled, failed, or the show is full).
   */
  async pickNew(name: string): Promise<string | null> {
    const source = newScreenSource(name);
    const ok = await this.request(NEW_SOURCE, source, () => this.addToShow(source));
    return ok ? source.id : null;
  }

  /** Stops the capture of source `id`; its layer shows the test picture again. */
  stop(id: string): void {
    this.bump(id);
    this.release(id);
    this.store.getState().engine?.sourceReset(id);
    this.status.delete(id);
    this.emit();
  }

  /** Removes screen source `id` and its layers from the show (the capture stops). */
  remove(id: string): void {
    const s = this.store.getState();
    const next = commitEdit(s, withoutSource(s.show, id), null, Date.now());
    if (!next) return;
    const kept = editedScene(next.show).items.some((i) => i.id === next.editor.selected);
    this.store.setState(kept ? next : { ...next, editor: { ...next.editor, selected: null } });
  }

  /** Changes options of screen source `id` (frame rate and size apply to a running capture at once). */
  setOptions(id: string, patch: Parameters<typeof withScreenOptions>[2]): void {
    const s = this.store.getState();
    const next = commitEdit(s, withScreenOptions(s.show, id, patch), null, Date.now());
    if (next) this.store.setState(next);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    if (byStore.get(this.store) === this) byStore.delete(this.store);
    for (const id of [...this.captures.keys()]) this.release(id);
    this.listeners.clear();
  }

  // -----------------------------------------------------------------------------------------------

  private bump(key: string): number {
    const gen = (this.gens.get(key) ?? 0) + 1;
    this.gens.set(key, gen);
    return gen;
  }

  private patch(key: string, patch: Partial<ScreenStatus>): void {
    this.status.set(key, { ...this.statusOf(key), ...patch });
    this.emit();
  }

  private emit(): void {
    this.version += 1;
    this.listeners.forEach((l) => l());
  }

  /**
   * Calls `getDisplayMedia` at once (still inside the click) and, when a surface was picked and
   * the request is still current, lets `accept` decide (and add the source) before capturing.
   */
  private request(key: string, source: ScreenSource, accept: () => boolean): Promise<boolean> {
    if (this.disposed || this.pickingKey !== null) return Promise.resolve(false);
    const gen = this.bump(key);
    const started = Date.now();
    let pending: Promise<MediaStream>;
    try {
      if (!this.deps.getDisplayMedia) throw new DOMException('getDisplayMedia is missing', 'NotSupportedError');
      pending = this.deps.getDisplayMedia(displayMediaOptions(source, this.deps.cursorConstraint, this.deps.systemAudio === true));
    } catch (e) {
      pending = Promise.reject(e);
    }
    this.pickingKey = key;
    this.patch(key, { picking: true, error: null });
    const settled = () => {
      if (this.pickingKey === key) this.pickingKey = null;
    };
    return pending.then(
      (stream) => {
        settled();
        const track = stream.getVideoTracks()[0];
        const audio = (this.deps.systemAudio && stream.getAudioTracks?.()[0]) || null;
        for (const t of stream.getTracks()) if (t !== track && t !== audio) t.stop();
        const current = !this.disposed && gen === this.gens.get(key);
        if (!track || !current) {
          track?.stop();
          audio?.stop();
          if (current) this.patch(key, { picking: false, error: new DOMException('no video track', 'NotFoundError') });
          else if (!this.disposed) this.emit();
          return false;
        }
        if (!accept()) {
          track.stop();
          audio?.stop();
          // A new source that did not fit, or one that is no longer in the show.
          if (key === NEW_SOURCE) this.patch(key, { picking: false, error: SHOW_FULL });
          else {
            this.status.delete(key);
            this.emit();
          }
          return false;
        }
        if (key !== source.id) this.status.delete(key);
        this.attach(source.id, track, audio);
        return true;
      },
      (e: unknown) => {
        settled();
        if (this.disposed) return false;
        const late = (e as { name?: unknown } | null)?.name === 'NotAllowedError' && Date.now() - started >= PICK_TIMEOUT_MS;
        if (gen === this.gens.get(key)) this.patch(key, { picking: false, error: late ? PICK_TIMEOUT : e });
        else this.emit();
        return false;
      },
    );
  }

  private addToShow(source: ScreenSource): boolean {
    const s = this.store.getState();
    const scene = editedScene(s.show);
    if (s.show.sources.length >= MAX_SOURCES || scene.items.length >= MAX_ITEMS) return false;
    const itemId = newId();
    const next = commitEdit(s, withScreenSource(s.show, source, scene.id, editedFormat(s.show, s.editor).id, itemId), null, Date.now());
    if (!next) return false;
    this.store.setState({ ...next, editor: { ...next.editor, selected: itemId } });
    return true;
  }

  /** Takes `track` as the capture of source `id`; a previous one stops once the new track is handed over. */
  private attach(id: string, track: MediaStreamTrack, audio: MediaStreamTrack | null = null): void {
    const old = this.captures.get(id);
    const capture: Capture = { track, audio, info: captureInfo(track, 'pending'), off: () => undefined };
    // The sound goes to the mixer as a channel of this source (replacing an older capture's).
    const withdraw = audio ? audioOffersOf(this.store).offer({ sourceId: id, track: audio }) : () => undefined;
    const ended = () => this.ended(id, capture);
    const muted = () => this.update(id, capture, { muted: track.muted });
    track.addEventListener('ended', ended);
    track.addEventListener('mute', muted);
    track.addEventListener('unmute', muted);
    capture.off = () => {
      track.removeEventListener('ended', ended);
      track.removeEventListener('mute', muted);
      track.removeEventListener('unmute', muted);
      withdraw();
    };
    this.captures.set(id, capture);
    this.status.set(id, { ...IDLE, capture: capture.info });
    if (old) {
      old.off();
      old.track.stop();
      old.audio?.stop();
    }
    this.emit();
    void this.feed(id);
  }

  /** Hands the capture of `id` to the current engine: as a track, else frame by frame. */
  private async feed(id: string): Promise<void> {
    const c = this.captures.get(id);
    const engine = this.store.getState().engine;
    if (!c || !engine || engine.closed) return;
    const ok = await engine.sourceTrack(id, c.track);
    if (this.captures.get(id) !== c || this.store.getState().engine !== engine || engine.closed || c.track.readyState !== 'live') return;
    if (!ok) engine.sourcePump(id, c.track);
    this.update(id, c, { via: ok ? 'track' : 'frames' });
  }

  private update(id: string, c: Capture, patch: Partial<CaptureInfo>): void {
    if (this.captures.get(id) !== c) return;
    const info = { ...c.info, ...patch };
    if (sameInfo(info, c.info)) return;
    c.info = info;
    this.patch(id, { capture: info });
  }

  /** Re-reads size and frame rate of every capture (a resized window changes them). */
  private refresh(): void {
    for (const [id, c] of this.captures) {
      const now = captureInfo(c.track, c.info.via);
      this.update(id, c, { width: now.width, height: now.height, fps: now.fps, muted: now.muted });
    }
  }

  /** The system ended the capture: the worker keeps its last picture (a frame pump cannot, it stops). */
  private ended(id: string, c: Capture): void {
    if (this.captures.get(id) !== c) return;
    c.off();
    c.audio?.stop();
    this.captures.delete(id);
    if (c.info.via === 'frames') this.store.getState().engine?.sourceReset(id);
    this.patch(id, { picking: false, capture: null, ended: true, endedLabel: c.info.label, error: null });
  }

  /** Stops the capture of `id` (listeners off, track stopped); the status stays. */
  private release(id: string): void {
    const c = this.captures.get(id);
    if (!c) return;
    c.off();
    c.track.stop();
    c.audio?.stop();
    this.captures.delete(id);
  }

  /** Stops captures whose source left the show and applies changed caps to running captures. */
  private followSources(next: readonly Source[], prev: readonly Source[]): void {
    let changed = false;
    for (const id of new Set([...this.captures.keys(), ...this.status.keys()])) {
      if (id === NEW_SOURCE) continue;
      const source = next.find((s) => s.id === id);
      if (!source || source.kind !== 'screen') {
        this.bump(id);
        this.release(id);
        this.status.delete(id);
        changed = true;
        continue;
      }
      const before = prev.find((s) => s.id === id);
      const c = this.captures.get(id);
      if (c && before?.kind === 'screen' && (before.fps !== source.fps || before.maxHeight !== source.maxHeight)) this.applyCaps(id, c, source);
    }
    if (changed) this.emit();
  }

  private applyCaps(id: string, c: Capture, source: ScreenSource): void {
    c.track.applyConstraints(captureCaps(source)).then(
      () => this.refresh(),
      (e: unknown) => {
        if (this.captures.get(id) === c) this.patch(id, { error: e });
      },
    );
  }
}
