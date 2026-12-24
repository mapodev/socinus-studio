/**
 * State of one Live Studio window that more than one panel needs (`ui/*Panel.tsx`): settings,
 * broadcast phase, the engine, its stats, stream health, the message line and the session log.
 * Everything else stays local to its panel. One store per studio, handed down by context, so a
 * remount (StrictMode, tests) starts clean.
 */
import { createContext, useContext, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useT, type UiLang } from '../app/i18n';
import { useSettings } from '../app/store';
import type { LiveMediaLibrary, LiveRecordedFile, LiveRecordStatus, LiveSessionStatus, LiveSettings, PreachingEntry } from '../ipc/api';
import type { SessionRecorder } from '../panels/preachinglog/recorder';
import { videoSettings } from './encode';
import type { LiveEngine } from './engine';
import type { Take } from './engine/composition';
import type { EngineStats } from './engine/protocol';
import { liveErrorText, mediaErrorText, type MediaDevice } from './errors';
import { initialEditor, type EditorState } from './scene/edit';
import { defaultShow, type LiveShow } from './scene/model';

/**
 * The broadcast: `off` (nothing encodes), `starting`, `live`, `stopping`. `recording` (package K):
 * off air, but the encoders run for a recording alone; like on air, the encoded formats, the
 * microphone and the scene collection stay as they are (every `phase === 'off'` check means "not
 * encoding"). While live, a recording shows only in `recording` below.
 */
export type Phase = 'off' | 'starting' | 'live' | 'stopping' | 'recording';

/** A recording (package K, `record.ts`): starting, running (with its last status) or stopping. */
export interface RecordingState {
  step: 'starting' | 'on' | 'stopping';
  /** Last status from Rust (polled every second while `on`); null until the first answer. */
  status: LiveRecordStatus | null;
  /** The formats it records (canvas format ids). */
  formats: string[];
}

export interface LiveState {
  settings: LiveSettings;
  /**
   * Scenes, sources and canvas formats (`scene/model.ts`). Not drawn yet: the compositor still
   * runs the fixed 0.4.x scene (protocol v1) until package A switches it over; package C loads and
   * saves it, package B edits it.
   */
  show: LiveShow;
  phase: Phase;
  /** The message line under the preview (already translated). */
  message: string | null;
  stats: EngineStats | null;
  /** Health of the session while live (polled every second). */
  status: LiveSessionStatus | null;
  /** The engine of the current canvas (`PreviewPanel`). */
  engine: LiveEngine | null;
  /**
   * Bumped when an engine is ready. Engine effects wait for it (0 = none announced yet), so a new
   * engine gets its camera, microphone and lower third once, not again on the announcing render.
   */
  engineGen: number;
  /** Bumped to replace an engine that was closed (worker died, or disposed after a stop timeout). */
  engineKey: number;
  /** Session log while on air (A4): every verse put on the lower third, with its time. */
  recorder: SessionRecorder | null;
  /** The saved session whose outputs dialog is open (after Stop). */
  session: PreachingEntry | null;
  /** Canvas editor (package B, `ui/CanvasEditor.tsx`): edited format, selection, snapping, undo. */
  editor: EditorState;
  /**
   * The saved show `show` belongs to and is autosaved to (`persist.ts`); null until the show of
   * the last session is loaded (autosave waits for it, so the default show never replaces it).
   */
  showFile: LiveShowFile | null;
  /**
   * A saved show is being read and may replace `show` any moment (`persist.ts`): nothing starts
   * then, for the formats of the show and of the encoders would differ.
   */
  showLoading: boolean;
  /** The media library (ids and metadata; the files stay in Rust); null until listed. */
  media: LiveMediaLibrary | null;
  /** The last program change of the studio (`studio.ts` `takeScene`); the engine plays its transition once. */
  take: Take | null;
  /**
   * While a transition runs: the scene going out, whose videos and slideshows keep running until
   * `until` (`performance.now()` milliseconds; package I).
   */
  outgoing: { sceneId: string; until: number } | null;
  /** Outputs the worker stopped while live and the destinations turned off with them (`broadcast.ts` `outputHalted`). */
  halted: HaltedOutput[];
  /** The running recording (package K); null when not recording. */
  recording: RecordingState | null;
  /** Files of the last recording that ended (for "Show in Finder"). */
  recordedFiles: LiveRecordedFile[];
}

/** An output stopped while live (lag fallback, or its encoder failed again; package I). */
export interface HaltedOutput {
  format: string;
  reason: 'lag' | 'failed';
  /** Destination ids that were on and were turned off because of it (turned on again by Resume or at the end). */
  destinations: string[];
}

/** A saved show (`live-shows/<id>.json` in Rust). */
export interface LiveShowFile {
  id: string;
  /** '' = unnamed (the UI shows a default). */
  name: string;
}

export type LiveStore = StoreApi<LiveState>;

export function createLiveStore(settings: LiveSettings): LiveStore {
  const preset = settings.config.video;
  return createStore<LiveState>()(() => ({
    settings,
    show: defaultShow(videoSettings(preset), videoSettings(preset, 'portrait')),
    phase: 'off',
    message: null,
    stats: null,
    status: null,
    engine: null,
    engineGen: 0,
    engineKey: 0,
    recorder: null,
    session: null,
    editor: initialEditor(),
    showFile: null,
    showLoading: false,
    media: null,
    take: null,
    outgoing: null,
    halted: [],
    recording: null,
    recordedFiles: [],
  }));
}

export const LiveStoreContext = createContext<LiveStore | null>(null);

export function useLiveStore(): LiveStore {
  const store = useContext(LiveStoreContext);
  if (!store) throw new Error('Live Studio panel outside its studio');
  return store;
}

export function useLive<T>(selector: (s: LiveState) => T): T {
  return useStore(useLiveStore(), selector);
}

/** Translator and UI language for steps that outlive a render (going live, ending, saving the session). */
export interface Speech {
  t: (key: string, vars?: Record<string, string | number>) => string;
  uiLang: UiLang;
}

/** The latest `Speech`, as a ref of stable identity: listeners and engine callbacks read it when they fire. */
export function useSpeech(): { readonly current: Speech } {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const ref = useRef<Speech>({ t, uiLang });
  ref.current = { t, uiLang };
  return ref;
}

/**
 * Reporters for the message line in the current language. Stable: device, edition and lower-third
 * effects report through them, and a language change must never restart the camera, the
 * microphone or the edition fetch.
 */
export function useFail(): { fail: (e: unknown) => void; deviceFail: (e: unknown, device: MediaDevice) => void } {
  const store = useLiveStore();
  const speech = useSpeech();
  // Made once per component, not memoised: a new identity would restart those effects on air.
  const [reporters] = useState(() => ({
    fail: (e: unknown) => store.setState({ message: liveErrorText(e, speech.current.t) }),
    deviceFail: (e: unknown, device: MediaDevice) => store.setState({ message: mediaErrorText(e, device, speech.current.t) }),
  }));
  return reporters;
}

/**
 * Listener removers of one effect run (`listenHere` resolves asynchronously): `keep` holds a
 * remover, or calls it at once when the effect was already cleaned up; `dispose` removes all.
 */
export function listenerSet(): { keep: (off: () => void) => void; dispose: () => void } {
  let disposed = false;
  const offs: (() => void)[] = [];
  return {
    keep: (off) => (disposed ? off() : void offs.push(off)),
    dispose: () => {
      disposed = true;
      offs.forEach((off) => off());
    },
  };
}
