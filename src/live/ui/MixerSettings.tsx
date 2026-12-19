/**
 * Settings of one mixer channel or the master (package H), a sheet next to the mixer like OBS's
 * "Advanced audio properties" and "Filters" windows: name, input (device and the system's voice
 * processing, file and loop, tone), gain, balance, mono, sync offset, monitoring with the echo
 * warning, and the filter chain (add, order, toggle, remove, parameters, live gain reduction).
 */
import { ArrowDown, ArrowUp, Pause, Play, RotateCcw, Trash2, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { addTexts, useT } from '../../app/i18n';
import { liveErrorText } from '../errors';
import {
  filterParams,
  FILTER_KINDS,
  MAX_FILTERS,
  MAX_SYNC_MS,
  mixOf,
  MONITOR_MODES,
  newFilter,
  paramRange,
  voiceChain,
  type AudioChannel,
  type AudioFilter,
  type FilterKind,
  type MasterBus,
  type MonitorMode,
} from '../audio/model';
import { moveChannel, moveFilter, patchChannel, removeChannel } from '../audio/plan';
import { newId } from '../scene/model';
import { useLive } from '../store';
import { channelName, dbLabel, setMix, useDraft, useMixerContext } from './MixerPanel';

addTexts({
  de: {
    'live.mixer.close': 'Schließen',
    'live.mixer.name': 'Name',
    'live.mixer.input': 'Eingang',
    'live.mixer.device': 'Gerät',
    'live.mixer.processing': 'Sprachverarbeitung des Systems (Echo- und Rauschunterdrückung, automatische Verstärkung)',
    'live.mixer.frequency': 'Frequenz (Hz)',
    'live.mixer.toneLevel': 'Pegel (dBFS)',
    'live.mixer.file': 'Datei',
    'live.mixer.loop': 'In Schleife',
    'live.mixer.play': 'Abspielen',
    'live.mixer.pause': 'Anhalten',
    'live.mixer.restart': 'Von vorn',
    'live.mixer.sourceLevel': 'Lautstärke und Stummschaltung der Quelle selbst wirken vor diesem Regler.',
    'live.mixer.gain': 'Eingangsverstärkung',
    'live.mixer.pan': 'Panorama',
    'live.mixer.mono': 'Als Mono mischen',
    'live.mixer.sync': 'Synchronversatz (ms, Ton später als das Bild)',
    'live.mixer.monitor': 'Mithören',
    'live.mixer.monitor.off': 'Aus',
    'live.mixer.monitor.monitor': 'Nur mithören (nicht im Stream)',
    'live.mixer.monitor.both': 'Mithören und senden',
    'live.mixer.monitorOut': 'Mithören geht an das Ausgabegerät des Systems.',
    'live.mixer.filters': 'Filter',
    'live.mixer.noFilters': 'Keine Filter.',
    'live.mixer.addFilter': 'Filter hinzufügen …',
    'live.mixer.voiceChain': 'Sprachkette (Rauschunterdrückung, Gate, Kompressor, Limiter)',
    'live.mixer.filterOn': '{name} an',
    'live.mixer.filterUp': 'Nach oben',
    'live.mixer.filterDown': 'Nach unten',
    'live.mixer.filterRemove': '{name} entfernen',
    'live.mixer.filter.suppress': 'Rauschunterdrückung (RNNoise)',
    'live.mixer.filter.gate': 'Noise Gate',
    'live.mixer.filter.compressor': 'Kompressor',
    'live.mixer.filter.limiter': 'Begrenzer (Limiter)',
    'live.mixer.filter.gain': 'Verstärkung',
    'live.mixer.filter.eq': '3-Band-EQ',
    'live.mixer.param.openDb': 'Öffnen ab (dB)',
    'live.mixer.param.closeDb': 'Schließen unter (dB)',
    'live.mixer.param.attackMs': 'Ansprechzeit (ms)',
    'live.mixer.param.holdMs': 'Haltezeit (ms)',
    'live.mixer.param.releaseMs': 'Abklingzeit (ms)',
    'live.mixer.param.ratio': 'Verhältnis (x:1)',
    'live.mixer.param.thresholdDb': 'Schwelle (dB)',
    'live.mixer.param.outputDb': 'Ausgangsverstärkung (dB)',
    'live.mixer.param.gainDb': 'Verstärkung (dB)',
    'live.mixer.param.lowDb': 'Tiefen, 200 Hz (dB)',
    'live.mixer.param.midDb': 'Mitten, 1 kHz (dB)',
    'live.mixer.param.highDb': 'Höhen, 5 kHz (dB)',
    'live.mixer.gateOpen': 'offen',
    'live.mixer.gateClosed': 'geschlossen',
    'live.mixer.reduction': '−{db} dB',
    'live.mixer.voice': 'Sprache {pct} %',
    'live.mixer.suppress.waiting': 'RNNoise lädt …',
    'live.mixer.suppress.unavailable': 'RNNoise ist hier nicht verfügbar ({detail}); der Ton geht ungefiltert durch.',
    'live.mixer.channelUp': 'Kanal nach oben',
    'live.mixer.channelDown': 'Kanal nach unten',
    'live.mixer.remove': 'Kanal entfernen',
    'live.mixer.reset': 'Auf Standard zurücksetzen',
    'live.mixer.masterVolume': 'Summenpegel',
    'live.mixer.limiter': 'Limiter auf der Summe (nichts übersteuert im Stream)',
    'live.mixer.limitDb': 'Obergrenze (dBFS)',
    'live.mixer.monitorDb': 'Mithörpegel',
  },
  en: {
    'live.mixer.close': 'Close',
    'live.mixer.name': 'Name',
    'live.mixer.input': 'Input',
    'live.mixer.device': 'Device',
    'live.mixer.processing': 'System voice processing (echo and noise suppression, automatic gain)',
    'live.mixer.frequency': 'Frequency (Hz)',
    'live.mixer.toneLevel': 'Level (dBFS)',
    'live.mixer.file': 'File',
    'live.mixer.loop': 'Loop',
    'live.mixer.play': 'Play',
    'live.mixer.pause': 'Pause',
    'live.mixer.restart': 'From the start',
    'live.mixer.sourceLevel': 'The source’s own volume and mute act before this fader.',
    'live.mixer.gain': 'Input gain',
    'live.mixer.pan': 'Balance',
    'live.mixer.mono': 'Mono',
    'live.mixer.sync': 'Sync offset (ms, sound later than the picture)',
    'live.mixer.monitor': 'Monitoring',
    'live.mixer.monitor.off': 'Off',
    'live.mixer.monitor.monitor': 'Monitor only (not in the stream)',
    'live.mixer.monitor.both': 'Monitor and output',
    'live.mixer.monitorOut': 'Monitoring plays on the system’s output device.',
    'live.mixer.filters': 'Filters',
    'live.mixer.noFilters': 'No filters.',
    'live.mixer.addFilter': 'Add filter …',
    'live.mixer.voiceChain': 'Voice chain (noise suppression, gate, compressor, limiter)',
    'live.mixer.filterOn': '{name} on',
    'live.mixer.filterUp': 'Move up',
    'live.mixer.filterDown': 'Move down',
    'live.mixer.filterRemove': 'Remove {name}',
    'live.mixer.filter.suppress': 'Noise suppression (RNNoise)',
    'live.mixer.filter.gate': 'Noise gate',
    'live.mixer.filter.compressor': 'Compressor',
    'live.mixer.filter.limiter': 'Limiter',
    'live.mixer.filter.gain': 'Gain',
    'live.mixer.filter.eq': '3-band EQ',
    'live.mixer.param.openDb': 'Open above (dB)',
    'live.mixer.param.closeDb': 'Close below (dB)',
    'live.mixer.param.attackMs': 'Attack (ms)',
    'live.mixer.param.holdMs': 'Hold (ms)',
    'live.mixer.param.releaseMs': 'Release (ms)',
    'live.mixer.param.ratio': 'Ratio (x:1)',
    'live.mixer.param.thresholdDb': 'Threshold (dB)',
    'live.mixer.param.outputDb': 'Output gain (dB)',
    'live.mixer.param.gainDb': 'Gain (dB)',
    'live.mixer.param.lowDb': 'Low, 200 Hz (dB)',
    'live.mixer.param.midDb': 'Mid, 1 kHz (dB)',
    'live.mixer.param.highDb': 'High, 5 kHz (dB)',
    'live.mixer.gateOpen': 'open',
    'live.mixer.gateClosed': 'closed',
    'live.mixer.reduction': '−{db} dB',
    'live.mixer.voice': 'Voice {pct} %',
    'live.mixer.suppress.waiting': 'RNNoise is loading …',
    'live.mixer.suppress.unavailable': 'RNNoise is not available here ({detail}); the sound passes unfiltered.',
    'live.mixer.channelUp': 'Move channel up',
    'live.mixer.channelDown': 'Move channel down',
    'live.mixer.remove': 'Remove channel',
    'live.mixer.reset': 'Reset to defaults',
    'live.mixer.masterVolume': 'Master level',
    'live.mixer.limiter': 'Limiter on the master (nothing clips in the stream)',
    'live.mixer.limitDb': 'Ceiling (dBFS)',
    'live.mixer.monitorDb': 'Monitor level',
  },
  pl: {
    'live.mixer.close': 'Zamknij',
    'live.mixer.name': 'Nazwa',
    'live.mixer.input': 'Wejście',
    'live.mixer.device': 'Urządzenie',
    'live.mixer.processing': 'Systemowe przetwarzanie mowy (redukcja echa i szumu, automatyczne wzmocnienie)',
    'live.mixer.frequency': 'Częstotliwość (Hz)',
    'live.mixer.toneLevel': 'Poziom (dBFS)',
    'live.mixer.file': 'Plik',
    'live.mixer.loop': 'W pętli',
    'live.mixer.play': 'Odtwórz',
    'live.mixer.pause': 'Wstrzymaj',
    'live.mixer.restart': 'Od początku',
    'live.mixer.sourceLevel': 'Głośność i wyciszenie samego źródła działają przed tym suwakiem.',
    'live.mixer.gain': 'Wzmocnienie wejścia',
    'live.mixer.pan': 'Balans',
    'live.mixer.mono': 'Miksuj jako mono',
    'live.mixer.sync': 'Przesunięcie synchronizacji (ms, dźwięk później niż obraz)',
    'live.mixer.monitor': 'Odsłuch',
    'live.mixer.monitor.off': 'Wyłączony',
    'live.mixer.monitor.monitor': 'Tylko odsłuch (nie w transmisji)',
    'live.mixer.monitor.both': 'Odsłuch i wyjście',
    'live.mixer.monitorOut': 'Odsłuch gra na systemowym urządzeniu wyjściowym.',
    'live.mixer.filters': 'Filtry',
    'live.mixer.noFilters': 'Brak filtrów.',
    'live.mixer.addFilter': 'Dodaj filtr …',
    'live.mixer.voiceChain': 'Łańcuch głosowy (redukcja szumu, bramka, kompresor, limiter)',
    'live.mixer.filterOn': '{name} włączony',
    'live.mixer.filterUp': 'W górę',
    'live.mixer.filterDown': 'W dół',
    'live.mixer.filterRemove': 'Usuń {name}',
    'live.mixer.filter.suppress': 'Redukcja szumu (RNNoise)',
    'live.mixer.filter.gate': 'Bramka szumów',
    'live.mixer.filter.compressor': 'Kompresor',
    'live.mixer.filter.limiter': 'Ogranicznik (limiter)',
    'live.mixer.filter.gain': 'Wzmocnienie',
    'live.mixer.filter.eq': 'Korektor 3-pasmowy',
    'live.mixer.param.openDb': 'Otwórz powyżej (dB)',
    'live.mixer.param.closeDb': 'Zamknij poniżej (dB)',
    'live.mixer.param.attackMs': 'Atak (ms)',
    'live.mixer.param.holdMs': 'Podtrzymanie (ms)',
    'live.mixer.param.releaseMs': 'Zwolnienie (ms)',
    'live.mixer.param.ratio': 'Stosunek (x:1)',
    'live.mixer.param.thresholdDb': 'Próg (dB)',
    'live.mixer.param.outputDb': 'Wzmocnienie wyjścia (dB)',
    'live.mixer.param.gainDb': 'Wzmocnienie (dB)',
    'live.mixer.param.lowDb': 'Niskie, 200 Hz (dB)',
    'live.mixer.param.midDb': 'Średnie, 1 kHz (dB)',
    'live.mixer.param.highDb': 'Wysokie, 5 kHz (dB)',
    'live.mixer.gateOpen': 'otwarta',
    'live.mixer.gateClosed': 'zamknięta',
    'live.mixer.reduction': '−{db} dB',
    'live.mixer.voice': 'Mowa {pct} %',
    'live.mixer.suppress.waiting': 'Ładowanie RNNoise …',
    'live.mixer.suppress.unavailable': 'RNNoise nie jest tu dostępny ({detail}); dźwięk przechodzi bez filtra.',
    'live.mixer.channelUp': 'Kanał w górę',
    'live.mixer.channelDown': 'Kanał w dół',
    'live.mixer.remove': 'Usuń kanał',
    'live.mixer.reset': 'Przywróć domyślne',
    'live.mixer.masterVolume': 'Poziom sumy',
    'live.mixer.limiter': 'Limiter na sumie (nic nie przesteruje w transmisji)',
    'live.mixer.limitDb': 'Pułap (dBFS)',
    'live.mixer.monitorDb': 'Poziom odsłuchu',
  },
});

type T = ReturnType<typeof useT>;

/** A slider with its value; acts at once (`preview`), saved when the changes stop. */
function Slider(props: { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; preview: (v: number) => void; commit: (v: number) => void }) {
  const id = useId();
  const d = useDraft(props.value, props.preview, props.commit);
  return (
    <div className="live-mixer-slider">
      <label htmlFor={id}>{props.label}</label>
      <input id={id} type="range" min={props.min} max={props.max} step={props.step} value={d.shown} aria-valuetext={props.format(d.shown)} onChange={(e) => d.change(Number(e.target.value))} onPointerUp={d.flush} onKeyUp={d.flush} />
      <output htmlFor={id}>{props.format(d.shown)}</output>
    </div>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div ref={ref} className="live-mixer-sheet" role="dialog" aria-label={title} tabIndex={-1}>
      <div className="live-mixer-sheet-head">
        <h3>{title}</h3>
        <button type="button" aria-label={t('live.mixer.close')} title={t('live.mixer.close')} onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <div className="live-mixer-sheet-body">{children}</div>
    </div>
  );
}

const fixed = (digits: number, unit = '') => (v: number) => `${v.toFixed(digits).replace('-', '−')}${unit}`;

export function ChannelSettings({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const { mixer, store } = useMixerContext();
  useSyncExternalStore(mixer.subscribe, () => mixer.version);
  const show = useLive((s) => s.show);
  const media = useLive((s) => s.media);
  const shown = mixer.channels.find((c) => c.channel.id === id);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const isDevice = shown?.channel.kind === 'device';
  useEffect(() => {
    if (!isDevice) return;
    let alive = true;
    void navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => alive && setDevices(list.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [isDevice]);
  // The channel went away (removed, its source left the show).
  useEffect(() => {
    if (!shown) onClose();
  }, [shown, onClose]);
  if (!shown) return null;
  const channel = shown.channel;
  const status = mixer.statusOf(id);
  const name = channelName(channel, t, { sources: show.sources, media: media?.items ?? null, label: status.label });
  const current = () => mixOf(store.getState().show).channels.find((c) => c.id === id) ?? channel;
  const commit = (patch: Partial<AudioChannel>) => setMix(store, (mix) => patchChannel(mix, current(), patch));
  const preview = (patch: Partial<AudioChannel>) => mixer.preview({ ...current(), ...patch } as AudioChannel);
  const mix = mixOf(show);
  const at = mix.channels.findIndex((c) => c.id === id);
  const setFilters = (fn: (f: AudioFilter[]) => AudioFilter[]) => commit({ filters: fn(current().filters) });
  const monitored = channel.kind === 'device' && channel.monitor !== 'off';

  return (
    <Sheet title={t('live.mixer.settings', { name })} onClose={onClose}>
      <label className="live-field">
        <span>{t('live.mixer.name')}</span>
        <input type="text" maxLength={80} placeholder={channelName({ ...channel, name: '' }, t, { sources: show.sources, media: media?.items ?? null, label: status.label })} defaultValue={channel.name} onBlur={(e) => e.target.value !== channel.name && commit({ name: e.target.value.trim() })} />
      </label>

      <fieldset className="live-mixer-group">
        <legend>{t('live.mixer.input')}</legend>
        {channel.kind === 'device' ? (
          <>
            <label className="live-field">
              <span>{t('live.mixer.device')}</span>
              <select value={channel.deviceId} onChange={(e) => commit({ deviceId: e.target.value })}>
                <option value="">{t('live.mixer.deviceDefault')}</option>
                {devices.map((d, i) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `${t('live.mixer.kind.device')} ${i + 1}`}
                  </option>
                ))}
                {channel.deviceId && !devices.some((d) => d.deviceId === channel.deviceId) ? <option value={channel.deviceId}>{status.label || channel.deviceId.slice(0, 8)}</option> : null}
              </select>
            </label>
            <label className="live-check">
              <input type="checkbox" checked={channel.processing} onChange={(e) => commit({ processing: e.target.checked })} />
              <span>{t('live.mixer.processing')}</span>
            </label>
          </>
        ) : null}
        {channel.kind === 'tone' ? (
          <>
            <Slider label={t('live.mixer.frequency')} value={channel.frequency} min={20} max={20000} step={1} format={fixed(0, ' Hz')} preview={() => undefined} commit={(v) => commit({ frequency: v })} />
            <Slider label={t('live.mixer.toneLevel')} value={channel.levelDb} min={-60} max={0} step={0.5} format={fixed(1, ' dBFS')} preview={() => undefined} commit={(v) => commit({ levelDb: v })} />
          </>
        ) : null}
        {channel.kind === 'media' ? (
          <>
            <label className="live-field">
              <span>{t('live.mixer.file')}</span>
              <select value={channel.mediaId ?? ''} onChange={(e) => commit({ mediaId: e.target.value || null })}>
                <option value="">—</option>
                {(media?.items ?? [])
                  .filter((m) => m.kind === 'audio' || m.id === channel.mediaId)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id.slice(0, 12)}
                    </option>
                  ))}
              </select>
            </label>
            <label className="live-check">
              <input type="checkbox" checked={channel.loop} onChange={(e) => commit({ loop: e.target.checked })} />
              <span>{t('live.mixer.loop')}</span>
            </label>
            <div className="live-row">
              <button type="button" disabled={!channel.mediaId} onClick={() => void mixer.media(id, status.playing ? 'pause' : 'play').catch((e: unknown) => store.setState({ message: liveErrorText(e, t) }))}>
                {status.playing ? <Pause size={14} /> : <Play size={14} />} {t(status.playing ? 'live.mixer.pause' : 'live.mixer.play')}
              </button>
              <button type="button" disabled={!channel.mediaId} onClick={() => void mixer.media(id, 'restart').catch((e: unknown) => store.setState({ message: liveErrorText(e, t) }))}>
                <RotateCcw size={14} /> {t('live.mixer.restart')}
              </button>
            </div>
          </>
        ) : null}
        {channel.kind === 'source' ? <p className="live-note">{t('live.mixer.sourceLevel')}</p> : null}
        <Slider label={t('live.mixer.gain')} value={channel.gainDb} min={-20} max={30} step={0.5} format={fixed(1, ' dB')} preview={(v) => preview({ gainDb: v })} commit={(v) => commit({ gainDb: v })} />
        <Slider label={t('live.mixer.pan')} value={channel.pan} min={-1} max={1} step={0.05} format={(v) => (v === 0 ? 'C' : v < 0 ? `L ${Math.round(-v * 100)}` : `R ${Math.round(v * 100)}`)} preview={(v) => preview({ pan: v })} commit={(v) => commit({ pan: v })} />
        <label className="live-check">
          <input type="checkbox" checked={channel.mono} onChange={(e) => commit({ mono: e.target.checked })} />
          <span>{t('live.mixer.mono')}</span>
        </label>
        <Slider label={t('live.mixer.sync')} value={channel.syncMs} min={0} max={MAX_SYNC_MS} step={10} format={fixed(0, ' ms')} preview={() => undefined} commit={(v) => commit({ syncMs: v })} />
      </fieldset>

      <fieldset className="live-mixer-group">
        <legend>{t('live.mixer.monitor')}</legend>
        <div className="live-mixer-segments" role="radiogroup" aria-label={t('live.mixer.monitor')}>
          {MONITOR_MODES.map((m: MonitorMode) => (
            <button key={m} type="button" role="radio" aria-checked={channel.monitor === m} onClick={() => commit({ monitor: m })}>
              {t(`live.mixer.monitor.${m}`)}
            </button>
          ))}
        </div>
        {monitored ? (
          <p className="live-mixer-note is-warning" role="alert">
            <TriangleAlert size={13} aria-hidden="true" /> {t('live.mixer.echo')}
          </p>
        ) : (
          <p className="live-note">{t('live.mixer.monitorOut')}</p>
        )}
      </fieldset>

      <fieldset className="live-mixer-group">
        <legend>{t('live.mixer.filters')}</legend>
        <FilterList channel={channel} status={status} onChange={setFilters} preview={(filters) => preview({ filters })} />
      </fieldset>

      <div className="live-row live-mixer-sheet-foot">
        {shown.saved ? (
          <>
            <button type="button" disabled={at <= 0} aria-label={t('live.mixer.channelUp')} title={t('live.mixer.channelUp')} onClick={() => setMix(store, (m) => moveChannel(m, id, -1))}>
              <ArrowUp size={14} />
            </button>
            <button type="button" disabled={at < 0 || at >= mix.channels.length - 1} aria-label={t('live.mixer.channelDown')} title={t('live.mixer.channelDown')} onClick={() => setMix(store, (m) => moveChannel(m, id, 1))}>
              <ArrowDown size={14} />
            </button>
          </>
        ) : null}
        {shown.saved ? (
          <button type="button" className="live-mixer-danger" onClick={() => setMix(store, (m) => removeChannel(m, id))}>
            <Trash2 size={14} /> {t(channel.kind === 'source' ? 'live.mixer.reset' : 'live.mixer.remove')}
          </button>
        ) : null}
      </div>
    </Sheet>
  );
}

function FilterList({ channel, status, onChange, preview }: { channel: AudioChannel; status: ReturnType<ReturnType<typeof useMixerContext>['mixer']['statusOf']>; onChange: (fn: (f: AudioFilter[]) => AudioFilter[]) => void; preview: (filters: AudioFilter[]) => void }) {
  const t = useT();
  const { mixer } = useMixerContext();
  const ref = useRef<HTMLDivElement>(null);
  const filters = channel.filters;
  const full = filters.length >= MAX_FILTERS;

  // Live gain reduction per filter, written straight into its label.
  useEffect(() => {
    return mixer.onMeter(channel.id, (m) => {
      const root = ref.current;
      if (!root) return;
      for (const el of root.querySelectorAll<HTMLElement>('[data-activity]')) {
        const id = el.dataset.activity!;
        const kind = el.dataset.kind as FilterKind;
        const v = m.activity[id];
        el.textContent = v === undefined ? '' : activityText(kind, v, t);
      }
    });
  }, [mixer, channel.id, t]);

  const add = (kind: FilterKind | 'voice') => {
    if (kind === 'voice') onChange((f) => [...f, ...voiceChain(newId)].slice(0, MAX_FILTERS));
    else onChange((f) => (f.length >= MAX_FILTERS ? f : [...f, newFilter(kind, newId()) as AudioFilter]));
  };

  return (
    <div ref={ref} className="live-mixer-filters">
      {filters.length === 0 ? <p className="live-note">{t('live.mixer.noFilters')}</p> : null}
      {filters.map((f, i) => {
        const fname = t(`live.mixer.filter.${f.kind}`);
        const patch = (p: Record<string, number>) => filters.map((x) => (x.id === f.id ? ({ ...x, ...p } as AudioFilter) : x));
        return (
          <div key={f.id} className={`live-mixer-filter${f.on ? '' : ' is-off'}`}>
            <div className="live-mixer-filter-head">
              <label className="live-check">
                <input type="checkbox" checked={f.on} aria-label={t('live.mixer.filterOn', { name: fname })} onChange={(e) => onChange((all) => all.map((x) => (x.id === f.id ? { ...x, on: e.target.checked } : x)))} />
                <span>{fname}</span>
              </label>
              <span className="live-mixer-activity" data-activity={f.id} data-kind={f.kind} />
              <button type="button" disabled={i === 0} aria-label={t('live.mixer.filterUp')} title={t('live.mixer.filterUp')} onClick={() => onChange((all) => moveFilter(all, f.id, -1))}>
                <ArrowUp size={13} />
              </button>
              <button type="button" disabled={i === filters.length - 1} aria-label={t('live.mixer.filterDown')} title={t('live.mixer.filterDown')} onClick={() => onChange((all) => moveFilter(all, f.id, 1))}>
                <ArrowDown size={13} />
              </button>
              <button type="button" aria-label={t('live.mixer.filterRemove', { name: fname })} title={t('live.mixer.filterRemove', { name: fname })} onClick={() => onChange((all) => all.filter((x) => x.id !== f.id))}>
                <Trash2 size={13} />
              </button>
            </div>
            {f.kind === 'suppress' && f.on && status.suppression && status.suppression !== 'running' ? (
              <p className={`live-note${status.suppression === 'unavailable' ? ' live-mixer-error' : ''}`}>{status.suppression === 'waiting' ? t('live.mixer.suppress.waiting') : t('live.mixer.suppress.unavailable', { detail: status.suppressionDetail || '—' })}</p>
            ) : null}
            {filterParams(f.kind).map((p) => {
              const [min, max] = paramRange(f.kind, p);
              const value = (f as unknown as Record<string, number>)[p]!;
              const step = p === 'ratio' ? 0.5 : p.endsWith('Ms') ? 1 : 0.5;
              return <Slider key={p} label={t(`live.mixer.param.${p}`)} value={value} min={min} max={max} step={step} format={fixed(p.endsWith('Ms') ? 0 : 1)} preview={(v) => preview(patch({ [p]: v }))} commit={(v) => onChange(() => patch({ [p]: v }))} />;
            })}
          </div>
        );
      })}
      <div className="live-row">
        <select
          aria-label={t('live.mixer.addFilter')}
          value=""
          disabled={full}
          onChange={(e) => {
            const v = e.target.value as FilterKind | 'voice' | '';
            if (v) add(v);
          }}
        >
          <option value="">{t('live.mixer.addFilter')}</option>
          {FILTER_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`live.mixer.filter.${k}`)}
            </option>
          ))}
          <option value="voice">{t('live.mixer.voiceChain')}</option>
        </select>
      </div>
    </div>
  );
}

function activityText(kind: FilterKind, v: number, t: T): string {
  if (kind === 'suppress') return t('live.mixer.voice', { pct: Math.round(v * 100) });
  if (kind === 'gate') return t(v > -1 ? 'live.mixer.gateOpen' : 'live.mixer.gateClosed');
  if (kind === 'compressor' || kind === 'limiter') return v < -0.05 ? t('live.mixer.reduction', { db: (-v).toFixed(1) }) : '';
  return '';
}

export function MasterSettings({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { mixer, store } = useMixerContext();
  const master = mixOf(useLive((s) => s.show)).master;
  const commit = (patch: Partial<MasterBus>) => setMix(store, (mix) => ({ ...mix, master: { ...mix.master, ...patch } }));
  const preview = (patch: Partial<MasterBus>) => mixer.previewMaster({ ...mixOf(store.getState().show).master, ...patch });
  return (
    <Sheet title={t('live.mixer.settings', { name: t('live.mixer.master') })} onClose={onClose}>
      <Slider label={t('live.mixer.masterVolume')} value={Math.max(-60, master.volumeDb)} min={-60} max={10} step={0.5} format={(v) => dbLabel(v, t)} preview={(v) => preview({ volumeDb: v })} commit={(v) => commit({ volumeDb: v })} />
      <label className="live-check">
        <input type="checkbox" checked={master.limiter} onChange={(e) => commit({ limiter: e.target.checked })} />
        <span>{t('live.mixer.limiter')}</span>
      </label>
      <Slider label={t('live.mixer.limitDb')} value={master.limitDb} min={-20} max={0} step={0.5} format={fixed(1, ' dBFS')} preview={(v) => preview({ limitDb: v })} commit={(v) => commit({ limitDb: v })} />
      <Slider label={t('live.mixer.monitorDb')} value={Math.max(-60, master.monitorDb)} min={-60} max={10} step={0.5} format={(v) => dbLabel(v, t)} preview={(v) => preview({ monitorDb: v })} commit={(v) => commit({ monitorDb: v })} />
      <p className="live-note">{t('live.mixer.monitorOut')}</p>
    </Sheet>
  );
}
