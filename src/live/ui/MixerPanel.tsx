/**
 * Audio mixer of the Live Studio (1.0.0 package H), docked under the preview like OBS's: one strip
 * per input (microphones and audio devices, the sound of video and screen sources, music from the
 * media library, a test tone) with meter (peak, RMS, clip), fader in dB, mute, solo on the
 * monitor and the channel settings (filters, monitoring, gain, balance, sync offset), and the
 * master with its limiter. Starts the window's `AudioMixer` (`src/live/audio/graph.ts`) and hands
 * its program mix to the engine.
 *
 * Replaces the microphone part of the old devices panel. Fader and setting changes act at once
 * (`AudioMixer.preview`) and are saved with the show shortly after (`show.audio`).
 */
import { AudioWaveform, Headphones, Mic, Monitor, Music, Plus, SlidersHorizontal, TriangleAlert, Volume2, VolumeX } from 'lucide-react';
import { createContext, use, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import rnnoiseUrl from '@jitsi/rnnoise-wasm/dist/rnnoise.wasm?url';
import { addTexts, useT } from '../../app/i18n';
import { inTauri, liveApi, liveMediaUrl } from '../../ipc/api';
import { nowMs } from '../clock';
import { AUDIO } from '../encode';
import { liveErrorText, mediaErrorText } from '../errors';
import { loadMedia } from '../persist';
import { AudioMixer, type MixerDeps } from '../audio/graph';
import { audioOffersOf, mediaElementAudio } from '../audio/inputs';
import { dbToFader, faderToDb, gainToDb, mixOf, newDeviceChannel, newMediaChannel, newToneChannel, MAX_CHANNELS, SILENT_DB, type AudioChannel, type AudioMix, type MasterBus } from '../audio/model';
import { echoRisk, patchChannel, withMix } from '../audio/plan';
import { newId } from '../scene/model';
import { provideVideoAudio } from '../sources/video';
import { useFail, useLive, useLiveStore, type LiveStore } from '../store';
import { EditorMenu, type MenuLine } from './CanvasEditor';
import { ChannelSettings, MasterSettings } from './MixerSettings';
import mixerWorkletUrl from '../audio/worklet.ts?worker&url';
import './MixerPanel.css';

addTexts({
  de: {
    'live.mixer.title': 'Audio-Mixer',
    'live.mixer.add': 'Audioeingang hinzufügen',
    'live.mixer.addDevice': 'Mikrofon oder Audiogerät',
    'live.mixer.deviceDefault': 'Standardgerät des Systems',
    'live.mixer.addTone': 'Testton (1 kHz, −18 dBFS)',
    'live.mixer.addMedia': 'Musik aus der Medienbibliothek',
    'live.mixer.importAudio': 'Audio importieren …',
    'live.mixer.noAudioMedia': 'Noch keine Audiodateien',
    'live.mixer.desktopMac': 'Systemton: unter macOS erst mit einem Zusatzmodul (später)',
    'live.mixer.desktopWin': 'Systemton: beim Wählen eines Bildschirms „Audio teilen“ ankreuzen',
    'live.mixer.full': 'Höchstens {max} Kanäle.',
    'live.mixer.kind.device': 'Mikrofon',
    'live.mixer.kind.tone': 'Testton',
    'live.mixer.kind.media': 'Musik',
    'live.mixer.kind.source': 'Quelle',
    'live.mixer.master': 'Summe',
    'live.mixer.mute': '{name} stummschalten',
    'live.mixer.unmute': 'Ton für {name} einschalten',
    'live.mixer.solo': '{name} allein mithören (Solo)',
    'live.mixer.settings': 'Einstellungen von {name}',
    'live.mixer.volume': 'Lautstärke von {name}',
    'live.mixer.silent': '−∞',
    'live.mixer.db': '{db} dB',
    'live.mixer.clip': 'Übersteuert',
    'live.mixer.limiting': 'Limiter greift: {db} dB',
    'live.mixer.monitored': 'Wird mitgehört',
    'live.mixer.monitorOnly': 'Nur mitgehört, nicht im Stream',
    'live.mixer.state.starting': 'Startet …',
    'live.mixer.state.waitingDevice': 'Wartet auf den Zugriff: macOS fragt nach dem Mikrofon. Im Dialog erlauben oder unter Systemeinstellungen › Datenschutz & Sicherheit › Mikrofon.',
    'live.mixer.retry': 'Erneut versuchen',
    'live.mixer.resume': 'Audio starten',
    'live.mixer.state.waitingSource': 'Kein Ton: die Quelle spielt gerade nicht',
    'live.mixer.state.waitingMedia': 'Keine Datei gewählt',
    'live.mixer.state.muted': 'Das System liefert gerade keinen Ton',
    'live.mixer.state.ended': 'Gerät getrennt',
    'live.mixer.echo': 'Ein Mikrofon wird mitgehört: über Lautsprecher gibt das Echo und Rückkopplung. Kopfhörer verwenden.',
    'live.mixer.unsupported': 'Der Audio-Mixer braucht Web Audio mit AudioWorklet; diese Webansicht hat es nicht. Der Stream bleibt stumm.',
    'live.mixer.failed': 'Der Audio-Mixer konnte nicht starten ({message}). Der Stream bleibt stumm.',
    'live.mixer.starting': 'Audio startet …',
    'live.mixer.suspended': 'Audio ist angehalten (nutzt ein anderes Programm das Gerät?) und wird fortgesetzt …',
  },
  en: {
    'live.mixer.title': 'Audio mixer',
    'live.mixer.add': 'Add audio input',
    'live.mixer.addDevice': 'Microphone or audio device',
    'live.mixer.deviceDefault': 'System default device',
    'live.mixer.addTone': 'Test tone (1 kHz, −18 dBFS)',
    'live.mixer.addMedia': 'Music from the media library',
    'live.mixer.importAudio': 'Import audio …',
    'live.mixer.noAudioMedia': 'No audio files yet',
    'live.mixer.desktopMac': 'Desktop audio: on macOS only with a helper module (later)',
    'live.mixer.desktopWin': 'Desktop audio: tick “Share audio” when picking a screen',
    'live.mixer.full': 'At most {max} channels.',
    'live.mixer.kind.device': 'Microphone',
    'live.mixer.kind.tone': 'Test tone',
    'live.mixer.kind.media': 'Music',
    'live.mixer.kind.source': 'Source',
    'live.mixer.master': 'Master',
    'live.mixer.mute': 'Mute {name}',
    'live.mixer.unmute': 'Unmute {name}',
    'live.mixer.solo': 'Hear {name} alone (solo)',
    'live.mixer.settings': 'Settings of {name}',
    'live.mixer.volume': 'Volume of {name}',
    'live.mixer.silent': '−∞',
    'live.mixer.db': '{db} dB',
    'live.mixer.clip': 'Clipping',
    'live.mixer.limiting': 'Limiter working: {db} dB',
    'live.mixer.monitored': 'Monitored',
    'live.mixer.monitorOnly': 'Monitor only, not in the stream',
    'live.mixer.state.starting': 'Starting …',
    'live.mixer.state.waitingDevice': 'Waiting for access: macOS asks for the microphone. Allow it in the dialog or in System Settings › Privacy & Security › Microphone.',
    'live.mixer.retry': 'Try again',
    'live.mixer.resume': 'Start audio',
    'live.mixer.state.waitingSource': 'No sound: the source is not playing',
    'live.mixer.state.waitingMedia': 'No file chosen',
    'live.mixer.state.muted': 'The system sends no sound right now',
    'live.mixer.state.ended': 'Device disconnected',
    'live.mixer.echo': 'A microphone is monitored: over speakers this causes echo and feedback. Use headphones.',
    'live.mixer.unsupported': 'The audio mixer needs Web Audio with AudioWorklet, which this web view lacks. The stream stays silent.',
    'live.mixer.failed': 'The audio mixer could not start ({message}). The stream stays silent.',
    'live.mixer.starting': 'Audio is starting …',
    'live.mixer.suspended': 'Audio is paused (is another app using the device?) and resuming …',
  },
  pl: {
    'live.mixer.title': 'Mikser audio',
    'live.mixer.add': 'Dodaj wejście audio',
    'live.mixer.addDevice': 'Mikrofon lub urządzenie audio',
    'live.mixer.deviceDefault': 'Domyślne urządzenie systemu',
    'live.mixer.addTone': 'Ton testowy (1 kHz, −18 dBFS)',
    'live.mixer.addMedia': 'Muzyka z biblioteki multimediów',
    'live.mixer.importAudio': 'Importuj audio …',
    'live.mixer.noAudioMedia': 'Brak plików audio',
    'live.mixer.desktopMac': 'Dźwięk systemowy: w macOS dopiero z modułem pomocniczym (później)',
    'live.mixer.desktopWin': 'Dźwięk systemowy: przy wyborze ekranu zaznacz „Udostępnij dźwięk”',
    'live.mixer.full': 'Najwyżej {max} kanałów.',
    'live.mixer.kind.device': 'Mikrofon',
    'live.mixer.kind.tone': 'Ton testowy',
    'live.mixer.kind.media': 'Muzyka',
    'live.mixer.kind.source': 'Źródło',
    'live.mixer.master': 'Suma',
    'live.mixer.mute': 'Wycisz {name}',
    'live.mixer.unmute': 'Włącz dźwięk {name}',
    'live.mixer.solo': 'Odsłuchaj tylko {name} (solo)',
    'live.mixer.settings': 'Ustawienia: {name}',
    'live.mixer.volume': 'Głośność: {name}',
    'live.mixer.silent': '−∞',
    'live.mixer.db': '{db} dB',
    'live.mixer.clip': 'Przesterowanie',
    'live.mixer.limiting': 'Limiter działa: {db} dB',
    'live.mixer.monitored': 'Odsłuchiwany',
    'live.mixer.monitorOnly': 'Tylko odsłuch, nie w transmisji',
    'live.mixer.state.starting': 'Uruchamianie …',
    'live.mixer.state.waitingDevice': 'Czeka na dostęp: macOS pyta o mikrofon. Zezwól w oknie dialogowym lub w Ustawieniach systemowych › Prywatność i ochrona › Mikrofon.',
    'live.mixer.retry': 'Spróbuj ponownie',
    'live.mixer.resume': 'Uruchom dźwięk',
    'live.mixer.state.waitingSource': 'Brak dźwięku: źródło teraz nie gra',
    'live.mixer.state.waitingMedia': 'Nie wybrano pliku',
    'live.mixer.state.muted': 'System nie dostarcza teraz dźwięku',
    'live.mixer.state.ended': 'Urządzenie odłączone',
    'live.mixer.echo': 'Mikrofon jest odsłuchiwany: przez głośniki powstaje echo i sprzężenie. Użyj słuchawek.',
    'live.mixer.unsupported': 'Mikser audio wymaga Web Audio z AudioWorklet, którego ten widok nie ma. Transmisja pozostaje cicha.',
    'live.mixer.failed': 'Nie udało się uruchomić miksera audio ({message}). Transmisja pozostaje cicha.',
    'live.mixer.starting': 'Uruchamianie dźwięku …',
    'live.mixer.suspended': 'Dźwięk wstrzymany (czy inny program używa urządzenia?), wznawianie …',
  },
});

type T = ReturnType<typeof useT>;

// ---------------------------------------------------------------------------------------------
// The mixer of a studio.

const byStore = new WeakMap<LiveStore, AudioMixer>();

/** The running mixer of a studio (for other panels, hotkeys and QA); null before it started. */
export function mixerOf(store: LiveStore): AudioMixer | null {
  return byStore.get(store) ?? null;
}

/** Whether the webview has what the mixer needs. */
export function mixerSupported(): boolean {
  return typeof AudioContext === 'function' && typeof AudioWorkletNode === 'function';
}

function browserDeps(onLost: MixerDeps['onLost']): MixerDeps {
  return {
    createContext: () => new AudioContext({ sampleRate: AUDIO.sampleRate, latencyHint: 'interactive' }),
    workletUrl: mixerWorkletUrl,
    rnnoiseBytes: async () => {
      const r = await fetch(rnnoiseUrl);
      if (!r.ok) throw new Error(`[live] noise suppression: ${r.status}`);
      return await r.arrayBuffer();
    },
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
    microphones: async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput').map((d) => d.deviceId),
    onDeviceChange: (listener) => {
      const md = navigator.mediaDevices as MediaDevices | undefined;
      md?.addEventListener('devicechange', listener);
      return () => md?.removeEventListener('devicechange', listener);
    },
    onLost,
    createAudio: (url) => {
      const el = new Audio();
      el.crossOrigin = 'anonymous';
      el.preload = 'auto';
      el.src = url;
      return el;
    },
    mediaUrl: (id) => liveMediaUrl(id),
    now: nowMs,
  };
}

type MixerState = { mixer: AudioMixer | null; failure: unknown; unsupported: boolean };

/** How long the mixer waits for the saved show before it plays the window's show. */
const SHOW_WAIT_MS = 3000;

/** Starts the studio's mixer, keeps it in line with the show and feeds the engine. */
function useMixer(store: LiveStore): MixerState {
  const [state, setState] = useState<MixerState>({ mixer: null, failure: null, unsupported: false });
  const engineGen = useLive((s) => s.engineGen);
  const { deviceFail } = useFail();

  useEffect(() => {
    if (!mixerSupported()) {
      setState({ mixer: null, failure: null, unsupported: true });
      return;
    }
    let alive = true;
    let running: AudioMixer | null = null;
    AudioMixer.start(browserDeps((e) => deviceFail(e, 'microphone'))).then(
      (m) => {
        if (!alive) return m.dispose();
        running = m;
        byStore.set(store, m);
        setState({ mixer: m, failure: null, unsupported: false });
      },
      (e: unknown) => {
        if (alive) setState({ mixer: null, failure: e, unsupported: false });
      },
    );
    return () => {
      alive = false;
      if (running && byStore.get(store) === running) byStore.delete(store);
      running?.dispose();
    };
  }, [store, deviceFail]);

  // Devices open only for the saved show, not for the default one shown while it loads (else the
  // system microphone would open and close at every start of a show without one). Persistence
  // that never answers does not keep the mixer silent for long.
  const loaded = useLive((s) => s.showFile !== null);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (loaded) return;
    const timer = setTimeout(() => setWaited(true), SHOW_WAIT_MS);
    return () => clearTimeout(timer);
  }, [loaded]);
  const ready = loaded || waited || !inTauri();

  const mixer = state.mixer;
  useEffect(() => {
    if (!mixer || !ready) return;
    const offers = audioOffersOf(store);
    const run = () => mixer.apply(store.getState().show, offers);
    run();
    const offShow = store.subscribe((s, prev) => {
      if (s.show !== prev.show) run();
    });
    const offOffers = offers.subscribe(run);
    // Video sources (package F) play their sound through the mixer from now on (their elements
    // reopen at the same position, now routed); withdrawn again they reopen muted.
    provideVideoAudio(mediaElementAudio(store));
    return () => {
      provideVideoAudio(null);
      offShow();
      offOffers();
    };
  }, [mixer, store, ready]);

  useEffect(() => {
    if (!mixer || engineGen === 0) return;
    mixer.setSink(store.getState().engine);
  }, [mixer, engineGen, store]);

  return state;
}

/** Changes the show's mix (not an undo step of the canvas editor). */
export function setMix(store: LiveStore, fn: (mix: AudioMix) => AudioMix): void {
  store.setState((s) => {
    const show = withMix(s.show, fn);
    return show === s.show ? s : { show };
  });
}

// ---------------------------------------------------------------------------------------------
// Values committed shortly after the last change (a drag saves once, not 60 times a second).

const COMMIT_MS = 150;

/**
 * A control's value while it is being changed: `preview` acts at once, `commit` runs once the
 * changes stop (or the pointer/key is released). The shown value is the draft until the store has it.
 */
export function useDraft<V>(value: V, preview: (v: V) => void, commit: (v: V) => void): { shown: V; change: (v: V) => void; flush: () => void } {
  const [draft, setDraft] = useState<{ v: V } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<{ v: V } | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const p = pending.current;
    pending.current = null;
    if (p) commitRef.current(p.v);
  };
  // Commit what is pending when the control goes.
  useEffect(() => () => flush(), []);
  useEffect(() => {
    if (draft && !pending.current && Object.is(draft.v, value)) setDraft(null);
  }, [draft, value]);
  return {
    shown: draft ? draft.v : value,
    change: (v: V) => {
      setDraft({ v });
      preview(v);
      pending.current = { v };
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, COMMIT_MS);
    },
    flush,
  };
}

// ---------------------------------------------------------------------------------------------
// The panel.

interface MixerContextValue {
  mixer: AudioMixer;
  store: LiveStore;
}
const MixerContext = createContext<MixerContextValue | null>(null);

export function useMixerContext(): MixerContextValue {
  const v = use(MixerContext);
  if (!v) throw new Error('mixer view outside its panel');
  return v;
}

/** Name of a channel in the strip: its own, the source's, the file's, the device's, or its kind. */
export function channelName(c: AudioChannel, t: T, ctx: { sources: { id: string; name: string; kind: string }[]; media: { id: string; name: string }[] | null; label: string }): string {
  if (c.name) return c.name;
  switch (c.kind) {
    case 'source': {
      const s = ctx.sources.find((x) => x.id === c.sourceId);
      return s?.name || (s ? t(`live.kind.${s.kind}`) : t('live.mixer.kind.source'));
    }
    case 'media':
      return ctx.media?.find((m) => m.id === c.mediaId)?.name || t('live.mixer.kind.media');
    case 'device':
      return ctx.label || t('live.mixer.kind.device');
    case 'tone':
      return `${t('live.mixer.kind.tone')} ${c.frequency} Hz`;
  }
}

export function MixerPanel() {
  const t = useT();
  const store = useLiveStore();
  const { mixer, failure, unsupported } = useMixer(store);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  let body: ReactNode;
  if (unsupported) body = <p className="live-list-empty">{t('live.mixer.unsupported')}</p>;
  else if (failure) body = <p className="live-list-empty">{t('live.mixer.failed', { message: liveErrorText(failure, t) })}</p>;
  else if (!mixer) body = <p className="live-list-empty">{t('live.mixer.starting')}</p>;
  else body = <MixerBody onSettings={setOpen} />;

  return (
    <section className="live-dock-panel live-mixer" aria-labelledby="live-mixer-title">
      <div className="live-dock-head">
        <h2 id="live-mixer-title">{t('live.mixer.title')}</h2>
        <button
          type="button"
          disabled={!mixer}
          aria-label={t('live.mixer.add')}
          title={t('live.mixer.add')}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.left, y: r.bottom });
          }}
        >
          <Plus size={15} />
        </button>
      </div>
      {mixer ? (
        <MixerContext value={{ mixer, store }}>
          {body}
          {menu ? <AddMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} onAdded={setOpen} /> : null}
          {open === '#master' ? <MasterSettings onClose={() => setOpen(null)} /> : open ? <ChannelSettings id={open} onClose={() => setOpen(null)} /> : null}
        </MixerContext>
      ) : (
        body
      )}
    </section>
  );
}

function MixerBody({ onSettings }: { onSettings: (id: string) => void }) {
  const t = useT();
  const { mixer } = useMixerContext();
  useSyncExternalStore(mixer.subscribe, () => mixer.version);
  const show = useLive((s) => s.show);
  const media = useLive((s) => s.media);
  const shown = mixer.channels;
  const echo = echoRisk(shown, mixer.soloed);
  const names = { sources: show.sources, media: media?.items ?? null };
  return (
    <div className="live-mixer-body">
      {mixer.state !== 'running' ? (
        <p className="live-mixer-note">
          {t('live.mixer.suspended')}
          {/* A click is the user gesture WebKit may wait for. */}
          <button type="button" className="live-mixer-retry" onClick={() => mixer.resume()}>
            {t('live.mixer.resume')}
          </button>
        </p>
      ) : null}
      {echo.length > 0 ? (
        <p className="live-mixer-note is-warning" role="alert">
          <TriangleAlert size={13} aria-hidden="true" /> {t('live.mixer.echo')}
        </p>
      ) : null}
      {/* The channels scroll; the master stays pinned below them (a short dock never lets it cover a channel). */}
      <ul className="live-mixer-list" aria-labelledby="live-mixer-title">
        {shown.map(({ channel }) => (
          <ChannelRow key={channel.id} channel={channel} name={channelName(channel, t, { ...names, label: mixer.statusOf(channel.id).label })} onSettings={() => onSettings(channel.id)} />
        ))}
      </ul>
      <ul className="live-mixer-master" aria-label={t('live.mixer.master')}>
        <MasterRow master={mixOf(show).master} onSettings={() => onSettings('#master')} />
      </ul>
    </div>
  );
}

const KIND_ICON = { device: Mic, tone: AudioWaveform, media: Music, source: Monitor } as const;

function ChannelRow({ channel, name, onSettings }: { channel: AudioChannel; name: string; onSettings: () => void }) {
  const t = useT();
  const { mixer, store } = useMixerContext();
  const status = mixer.statusOf(channel.id);
  const soloed = mixer.soloed.has(channel.id);
  const commit = (patch: Partial<AudioChannel>) => setMix(store, (mix) => patchChannel(mix, mixOf(store.getState().show).channels.find((c) => c.id === channel.id) ?? channel, patch));
  const fader = useDraft(
    channel.volumeDb,
    (db) => mixer.preview({ ...channel, volumeDb: db }),
    (db) => commit({ volumeDb: db }),
  );
  const Icon = KIND_ICON[channel.kind];
  const state = stateText(channel, status, t);
  return (
    <li className={`live-mixer-row${channel.muted ? ' is-muted' : ''}`} data-channel={channel.id}>
      <div className="live-mixer-top">
        <Icon size={13} aria-hidden="true" className="live-mixer-icon" />
        <span className="live-mixer-name" title={name}>
          {name}
        </span>
        {channel.monitor !== 'off' ? <Headphones size={12} aria-label={t(channel.monitor === 'monitor' ? 'live.mixer.monitorOnly' : 'live.mixer.monitored')} className="live-mixer-flag" /> : null}
        <span className="live-mixer-db">{dbLabel(fader.shown, t)}</span>
      </div>
      <Meter subscribe={(l) => mixer.onMeter(channel.id, l)} />
      {state ? (
        <p className={`live-mixer-state${status.input === 'error' || status.input === 'ended' ? ' is-error' : ''}`}>
          {state}
          {/* A device that failed, went away or waits for permission can be opened again without reopening the studio. */}
          {channel.kind === 'device' && (status.input === 'error' || status.input === 'ended' || status.input === 'waiting') ? (
            <button type="button" className="live-mixer-retry" onClick={() => mixer.retry(channel.id)}>
              {t('live.mixer.retry')}
            </button>
          ) : null}
        </p>
      ) : null}
      <div className="live-mixer-controls">
        <input
          type="range"
          className="live-mixer-fader"
          min={0}
          max={1000}
          step={1}
          value={Math.round(dbToFader(fader.shown) * 1000)}
          aria-label={t('live.mixer.volume', { name })}
          aria-valuetext={dbLabel(fader.shown, t)}
          onChange={(e) => fader.change(roundDb(faderToDb(Number(e.target.value) / 1000)))}
          onPointerUp={fader.flush}
          onKeyUp={fader.flush}
          onDoubleClick={() => fader.change(0)}
        />
        <button type="button" aria-pressed={channel.muted} aria-label={t(channel.muted ? 'live.mixer.unmute' : 'live.mixer.mute', { name })} title={t(channel.muted ? 'live.mixer.unmute' : 'live.mixer.mute', { name })} onClick={() => commit({ muted: !channel.muted })}>
          {channel.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
        </button>
        <button type="button" aria-pressed={soloed} aria-label={t('live.mixer.solo', { name })} title={t('live.mixer.solo', { name })} onClick={() => mixer.setSolo(channel.id, !soloed)}>
          <Headphones size={14} />
        </button>
        <button type="button" aria-label={t('live.mixer.settings', { name })} title={t('live.mixer.settings', { name })} onClick={onSettings}>
          <SlidersHorizontal size={14} />
        </button>
      </div>
    </li>
  );
}

function MasterRow({ master, onSettings }: { master: MasterBus; onSettings: () => void }) {
  const t = useT();
  const { mixer, store } = useMixerContext();
  const name = t('live.mixer.master');
  const fader = useDraft(
    master.volumeDb,
    (db) => mixer.previewMaster({ ...master, volumeDb: db }),
    (db) => setMix(store, (mix) => ({ ...mix, master: { ...mix.master, volumeDb: db } })),
  );
  return (
    <li className="live-mixer-row is-master" data-channel="master">
      <div className="live-mixer-top">
        <span className="live-mixer-name">{name}</span>
        {master.limiter ? <span className="live-mixer-flag live-mixer-limiter">Limiter</span> : null}
        <span className="live-mixer-db">{dbLabel(fader.shown, t)}</span>
      </div>
      <Meter subscribe={(l) => mixer.onMasterMeter(l)} limiter />
      <div className="live-mixer-controls">
        <input
          type="range"
          className="live-mixer-fader"
          min={0}
          max={1000}
          step={1}
          value={Math.round(dbToFader(fader.shown) * 1000)}
          aria-label={t('live.mixer.volume', { name })}
          aria-valuetext={dbLabel(fader.shown, t)}
          onChange={(e) => fader.change(roundDb(faderToDb(Number(e.target.value) / 1000)))}
          onPointerUp={fader.flush}
          onKeyUp={fader.flush}
          onDoubleClick={() => fader.change(0)}
        />
        <button type="button" aria-label={t('live.mixer.settings', { name })} title={t('live.mixer.settings', { name })} onClick={onSettings}>
          <SlidersHorizontal size={14} />
        </button>
      </div>
    </li>
  );
}

const roundDb = (db: number) => (db <= SILENT_DB ? SILENT_DB : Math.round(db * 10) / 10);

export function dbLabel(db: number, t: T): string {
  if (db <= SILENT_DB) return t('live.mixer.silent');
  const v = db.toFixed(1).replace('-', '−');
  return t('live.mixer.db', { db: db > 0 ? `+${v}` : v });
}

function stateText(c: AudioChannel, s: ReturnType<AudioMixer['statusOf']>, t: T): string | null {
  switch (s.input) {
    case 'starting':
      return t('live.mixer.state.starting');
    case 'waiting':
      return t(c.kind === 'media' ? 'live.mixer.state.waitingMedia' : c.kind === 'device' ? 'live.mixer.state.waitingDevice' : 'live.mixer.state.waitingSource');
    case 'muted':
      return t('live.mixer.state.muted');
    case 'ended':
      return t('live.mixer.state.ended');
    case 'error':
      return c.kind === 'device' ? mediaErrorText(s.error, 'microphone', t) : liveErrorText(s.error ?? 'error', t);
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Meter: two bars (RMS filled, peak line, peak hold), clip light. Drawn from the readings
// directly (no React render per reading).

const FLOOR_DB = -60;
const HOLD_MS = 1500;
const CLIP_MS = 2000;

/** Position of a level on the meter, 0…100 %. */
export function meterPercent(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(100, ((db - FLOOR_DB) / -FLOOR_DB) * 100));
}

function Meter({ subscribe, limiter = false }: { subscribe: (l: Parameters<AudioMixer['onMeter']>[1]) => () => void; limiter?: boolean }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const subscribeRef = useRef(subscribe);
  subscribeRef.current = subscribe;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const bars = Array.from(el.querySelectorAll<HTMLElement>('.live-mixer-bar'));
    const clip = el.querySelector<HTMLElement>('.live-mixer-clip')!;
    const hold = [
      { db: -Infinity, at: 0 },
      { db: -Infinity, at: 0 },
    ];
    let clipUntil = 0;
    return subscribeRef.current((m) => {
      const now = performance.now();
      let peakDb = -Infinity;
      for (let c = 0; c < 2; c++) {
        const peak = gainToDb(m.reading.peak[c]!);
        const rms = gainToDb(m.reading.rms[c]!);
        peakDb = Math.max(peakDb, peak);
        const h = hold[c]!;
        if (peak >= h.db || now - h.at > HOLD_MS) {
          h.db = peak;
          h.at = now;
        }
        const bar = bars[c]!;
        bar.style.setProperty('--rms', `${meterPercent(rms)}%`);
        bar.style.setProperty('--peak', `${meterPercent(peak)}%`);
        bar.style.setProperty('--hold', `${meterPercent(h.db)}%`);
      }
      if (m.reading.clip) clipUntil = now + CLIP_MS;
      clip.dataset.on = now < clipUntil ? 'true' : 'false';
      // For tests and QA: the last peak (dBFS) and, on the master, the limiter's reduction.
      el.dataset.peakDb = Number.isFinite(peakDb) ? peakDb.toFixed(1) : '-inf';
      if (limiter && 'reduction' in m) el.dataset.reductionDb = (m.reduction ?? 0).toFixed(1);
    });
  }, [limiter]);
  return (
    <div ref={ref} className="live-mixer-meter" aria-hidden="true">
      <div className="live-mixer-bars">
        <div className="live-mixer-bar" />
        <div className="live-mixer-bar" />
      </div>
      <span className="live-mixer-clip" data-on="false" title={t('live.mixer.clip')} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// "Add audio input".

function AddMenu({ x, y, onClose, onAdded }: { x: number; y: number; onClose: () => void; onAdded: (id: string) => void }) {
  const t = useT();
  const { store } = useMixerContext();
  const media = useLive((s) => s.media);
  const os = useLive((s) => s.settings.platform.os);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    let alive = true;
    void navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => alive && setDevices(list.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const full = mixOf(store.getState().show).channels.length >= MAX_CHANNELS;
  const add = (channel: AudioChannel) => {
    setMix(store, (mix) => (mix.channels.length >= MAX_CHANNELS ? mix : { ...mix, channels: [...mix.channels, channel] }));
    onAdded(channel.id);
  };
  const audio = (media?.items ?? []).filter((m) => m.kind === 'audio');
  const importAudio = async () => {
    try {
      const r = await liveApi.mediaImport('audio');
      await loadMedia(store);
      const first = [...r.added, ...r.existing].find((m) => m.kind === 'audio');
      if (first) add(newMediaChannel(newId(), first.id));
    } catch (e) {
      store.setState({ message: liveErrorText(e, t) });
    }
  };
  const lines: MenuLine[] = [
    {
      id: 'device',
      label: t('live.mixer.addDevice'),
      disabled: full,
      children: [
        { id: 'device-default', label: t('live.mixer.deviceDefault'), run: () => add(newDeviceChannel(newId(), '')) },
        ...devices.map((d, i) => ({ id: `device-${i}`, label: d.label || `${t('live.mixer.kind.device')} ${i + 1}`, run: () => add(newDeviceChannel(newId(), d.deviceId)) })),
      ],
    },
    {
      id: 'media',
      label: t('live.mixer.addMedia'),
      disabled: full,
      children: [
        ...(audio.length === 0 ? [{ id: 'media-none', label: t('live.mixer.noAudioMedia'), disabled: true }] : audio.map((m) => ({ id: `media-${m.id}`, label: m.name || m.id.slice(0, 12), run: () => add(newMediaChannel(newId(), m.id)) }))),
        null,
        { id: 'media-import', label: t('live.mixer.importAudio'), run: () => void importAudio() },
      ],
    },
    { id: 'tone', label: t('live.mixer.addTone'), disabled: full, run: () => add(newToneChannel(newId())) },
    null,
    { id: 'desktop', label: t(os === 'windows' ? 'live.mixer.desktopWin' : 'live.mixer.desktopMac'), disabled: true },
  ];
  return <EditorMenu lines={lines} label={t('live.mixer.add')} x={x} y={y} onClose={onClose} />;
}
