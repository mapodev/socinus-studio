/**
 * Output formats of the Live Studio (1.0.0 package M, dual output): the show's canvas formats with
 * frame size (presets 1920×1080, 1280×720, 1080×1920, 720×1280, 1080×1080 or a custom even size),
 * frame rate and bitrate. A format goes on air when a ready destination is routed to it
 * (`goLiveFormats`); up to `MAX_ACTIVE_FORMATS` are encoded at the same time (YouTube 16:9 and
 * TikTok 9:16 in one session). The eye shows a format in the preview and opens it in the canvas
 * editor. While live the formats are locked and each output
 * shows its encoder figures; the lag fallback (reduced or stopped output) is marked there.
 *
 * Replaces the quality preset of 0.4.x: `settings.config.video` now only seeds new shows.
 */
import { useEffect, useState } from 'react';
import { Eye, Trash2 } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { outputFormats, readyDestinations } from '../broadcast';
import { isReady } from '../destinations';
import type { OutputStats } from '../engine/protocol';
import {
  CANVAS_PRESETS,
  MAX_ACTIVE_FORMATS,
  MAX_FORMATS,
  canvasFormat,
  evenSize,
  orientationOf,
  presetOf,
  validFormatId,
  type CanvasFormat,
  type LiveShow,
} from '../scene/model';
import { deriveTransform, type Size } from '../scene/transform';
import { useLive, useLiveStore } from '../store';
import { aspectLabel, formatName, patchEditor } from './CanvasEditor';
import './FormatsPanel.css';

addTexts({
  de: {
    'live.formats.title': 'Ausgabeformate',
    'live.formats.hint': 'Jedes Format geht an die Ziele, die es gewählt haben, bis zu {max} Formate gleichzeitig, z. B. 16:9 für YouTube und 9:16 für TikTok.',
    'live.formats.goesTo': 'Sendet an {names}',
    'live.formats.noRoute': 'Kein bereites Ziel – geht nicht auf Sendung',
    'live.formats.noDestLive': 'Läuft, aber kein Ziel nimmt dieses Format gerade',
    'live.formats.overLimit': 'Mehr als {max} Formate haben Ziele: {names} bleibt aus',
    'live.formats.show': 'In der Vorschau zeigen',
    'live.formats.shown': 'In der Vorschau',
    'live.formats.size': 'Bildgröße',
    'live.formats.custom': 'Eigene Größe',
    'live.formats.width': 'Breite',
    'live.formats.height': 'Höhe',
    'live.formats.fps': 'Bilder/s',
    'live.formats.mbps': 'Mbit/s',
    'live.formats.add': 'Format hinzufügen',
    'live.formats.addPick': 'Größe wählen …',
    'live.formats.addLimit': 'Höchstens {max} Formate',
    'live.formats.remove': 'Format {name} entfernen',
    'live.formats.lockedLive': 'Während der Sendung gesperrt',
    'live.formats.stats': '{encoded|Bild|Bilder} · {dropped} verworfen ({percent} %) · Warteschlange {queue}',
    'live.formats.reduced': 'auf {size} verkleinert (Encoder zu langsam)',
    'live.formats.stopped': 'angehalten (Encoder zu langsam)',
  },
  en: {
    'live.formats.title': 'Output formats',
    'live.formats.hint': 'Each format goes live to the destinations routed to it, up to {max} formats at once, e.g. 16:9 for YouTube and 9:16 for TikTok.',
    'live.formats.goesTo': 'Goes live to {names}',
    'live.formats.noRoute': 'No ready destination – stays off air',
    'live.formats.noDestLive': 'Running, but no destination takes this format right now',
    'live.formats.overLimit': 'More than {max} formats have destinations: {names} stays off',
    'live.formats.show': 'Show in the preview',
    'live.formats.shown': 'In the preview',
    'live.formats.size': 'Frame size',
    'live.formats.custom': 'Custom size',
    'live.formats.width': 'Width',
    'live.formats.height': 'Height',
    'live.formats.fps': 'fps',
    'live.formats.mbps': 'Mbps',
    'live.formats.add': 'Add format',
    'live.formats.addPick': 'Choose a size …',
    'live.formats.addLimit': 'At most {max} formats',
    'live.formats.remove': 'Remove format {name}',
    'live.formats.lockedLive': 'Locked while live',
    'live.formats.stats': '{encoded|frame|frames} · {dropped} dropped ({percent} %) · queue {queue}',
    'live.formats.reduced': 'reduced to {size} (encoder too slow)',
    'live.formats.stopped': 'stopped (encoder too slow)',
  },
  pl: {
    'live.formats.title': 'Formaty wyjściowe',
    'live.formats.hint': 'Każdy format nadaje do celów, które go wybrały, do {max} formatów jednocześnie, np. 16:9 na YouTube i 9:16 na TikTok.',
    'live.formats.goesTo': 'Nadaje do {names}',
    'live.formats.noRoute': 'Brak gotowego celu – nie nadaje',
    'live.formats.noDestLive': 'Działa, ale żaden cel nie odbiera teraz tego formatu',
    'live.formats.overLimit': 'Więcej niż {max} formaty mają cele: {names} pozostaje wyłączony',
    'live.formats.show': 'Pokaż w podglądzie',
    'live.formats.shown': 'W podglądzie',
    'live.formats.size': 'Rozmiar obrazu',
    'live.formats.custom': 'Własny rozmiar',
    'live.formats.width': 'Szerokość',
    'live.formats.height': 'Wysokość',
    'live.formats.fps': 'kl./s',
    'live.formats.mbps': 'Mb/s',
    'live.formats.add': 'Dodaj format',
    'live.formats.addPick': 'Wybierz rozmiar …',
    'live.formats.addLimit': 'Najwyżej {max} formaty',
    'live.formats.remove': 'Usuń format {name}',
    'live.formats.lockedLive': 'Zablokowane podczas transmisji',
    'live.formats.stats': '{encoded|klatka|klatki|klatek} · {dropped|odrzucona|odrzucone|odrzuconych} ({percent} %) · kolejka {queue}',
    'live.formats.reduced': 'zmniejszone do {size} (koder za wolny)',
    'live.formats.stopped': 'zatrzymane (koder za wolny)',
  },
});

/** Frame rates offered (Rust takes 1–60). */
export const FORMAT_FPS: readonly number[] = [24, 25, 30, 50, 60];
const CUSTOM = 'custom';
/** Bitrate limits of `check_start` (kbit/s). */
const MIN_KBPS = 300;
const MAX_KBPS = 51_000;

/** A bitrate that suits a frame size and rate (YouTube's recommendations, rounded). */
export function defaultKbps(size: Size, fps: number): number {
  const short = Math.min(size.w, size.h);
  const base = short >= 1440 ? 16_000 : short >= 1080 ? 8000 : short >= 720 ? 4500 : 2500;
  return fps > 30 ? Math.round((base * 1.5) / 500) * 500 : base;
}

/**
 * `format` with output size `size` (made even and within limits). The same aspect keeps the base
 * (the editor's coordinates); another aspect makes `size` the base and moves the items' own layouts
 * of this format over like a derived layout, so nothing is stretched.
 */
export function withFormatSize(show: LiveShow, id: string, size: Size): LiveShow {
  const format = show.formats.find((f) => f.id === id);
  if (!format) return show;
  const output = evenSize(size);
  if (output.w === format.output.w && output.h === format.output.h) return show;
  const sameAspect = Math.abs(output.w / output.h - format.base.w / format.base.h) < 0.01;
  const base = sameAspect ? format.base : output;
  const formats = show.formats.map((f) => (f.id === id ? { ...f, base, output, videoKbps: defaultKbps(output, f.fps) } : f));
  if (sameAspect) return { ...show, formats };
  const scenes = show.scenes.map((scene) => ({
    ...scene,
    items: scene.items.map((item) => {
      const own = item.layouts[id];
      if (!own) return item;
      return { ...item, layouts: { ...item.layouts, [id]: { ...deriveTransform(own, format.base, base), hidden: own.hidden } } };
    }),
  }));
  return { ...show, formats, scenes };
}

/** `format` with other settings (frame rate, bitrate, name). */
export function withFormat(show: LiveShow, id: string, patch: Partial<Pick<CanvasFormat, 'fps' | 'videoKbps' | 'name'>>): LiveShow {
  return { ...show, formats: show.formats.map((f) => (f.id === id ? { ...f, ...patch } : f)) };
}

/** A free format id for a frame size: `landscape`, `portrait` or `square` first, then numbered. */
export function newFormatId(show: LiveShow, size: Size): string {
  const kind = orientationOf(size);
  const taken = new Set(show.formats.map((f) => f.id));
  if (!taken.has(kind)) return kind;
  for (let n = 2; ; n++) {
    const id = `${kind}-${n}`;
    if (!taken.has(id) && validFormatId(id)) return id;
  }
}

/** The show with a new format of `size` (off air until a destination is routed to it); null at `MAX_FORMATS`. */
export function addFormat(show: LiveShow, size: Size): { show: LiveShow; id: string } | null {
  if (show.formats.length >= MAX_FORMATS) return null;
  const id = newFormatId(show, size);
  const s = evenSize(size);
  const format = canvasFormat(id, s, { fps: 30, kbps: defaultKbps(s, 30) }, false);
  return { show: { ...show, formats: [...show.formats, format] }, id };
}

/**
 * The show without format `id` and the items' layouts for it; null for the last format. When it
 * was the only one on air, the first other format takes its place (going live sets them anew).
 */
export function removeFormat(show: LiveShow, id: string): LiveShow | null {
  const f = show.formats.find((x) => x.id === id);
  if (!f || show.formats.length <= 1) return null;
  const scenes = show.scenes.map((scene) => ({
    ...scene,
    items: scene.items.map((item) => {
      if (!item.layouts[id]) return item;
      const layouts = { ...item.layouts };
      delete layouts[id];
      return { ...item, layouts };
    }),
  }));
  const formats = show.formats.filter((x) => x.id !== id);
  const onAir = formats.some((x) => x.active) ? formats : formats.map((x, i) => (i === 0 ? { ...x, active: true } : x));
  return { ...show, formats: onAir, scenes };
}

/** Share of dropped frames in per cent, one decimal. */
function droppedPercent(s: OutputStats): string {
  const all = s.encoded + s.dropped;
  return all > 0 ? ((100 * s.dropped) / all).toFixed(1) : '0.0';
}

export function FormatsPanel() {
  const t = useT();
  const store = useLiveStore();
  const formats = useLive((s) => s.show.formats);
  const shownId = useLive((s) => s.editor.formatId);
  const offAir = useLive((s) => s.phase === 'off');
  const outputs = useLive((s) => s.stats?.outputs ?? null);
  const encoding = useLive((s) => s.stats?.encoding ?? false);
  const destinations = useLive((s) => s.settings.config.destinations);
  // Joined to strings: fresh arrays would re-render on every store change.
  const live = useLive((s) => outputFormats(s).join(' ')).split(' ');
  const ready = useLive((s) => readyDestinations(s).join(' ')).split(' ');
  const shown = formats.find((f) => f.id === shownId) ?? formats[0];
  const keys = useLive((s) => s.settings.keys);
  /** Names of the destinations routed to `formatId` that go live (off air: would go live). */
  const routedTo = (formatId: string) =>
    destinations.filter((d) => d.output === formatId && (offAir ? d.enabled && isReady(d, keys) : ready.includes(d.id))).map((d) => d.name);

  const edit = (fn: (show: LiveShow) => LiveShow | null) => {
    const { show } = store.getState();
    const next = fn(show);
    if (next && next !== show) store.setState({ show: next });
  };

  const add = (presetId: string) => {
    const preset = CANVAS_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const added = addFormat(store.getState().show, preset.size);
    if (!added) return;
    store.setState({ show: added.show });
    patchEditor(store, { formatId: added.id, selected: null });
  };

  const remove = (id: string) => {
    const next = removeFormat(store.getState().show, id);
    if (!next) return;
    store.setState({ show: next });
    if (store.getState().editor.formatId === id) patchEditor(store, { formatId: next.formats[0]!.id, selected: null });
  };

  return (
    <section className="live-section live-formats" aria-labelledby="live-formats-title">
      <h2 id="live-formats-title">{t('live.formats.title')}</h2>
      <p className="live-note">{t('live.formats.hint', { max: MAX_ACTIVE_FORMATS })}</p>
      <ul className="live-formats-list">
        {formats.map((f) => (
          <FormatRow
            key={f.id}
            format={f}
            formats={formats}
            shown={f.id === shown?.id}
            offAir={offAir}
            live={live.includes(f.id)}
            routedTo={routedTo(f.id)}
            stats={encoding && f.active ? (outputs?.[f.id] ?? null) : null}
            onShow={() => patchEditor(store, { formatId: f.id, selected: null })}
            onEdit={edit}
            onRemove={() => remove(f.id)}
          />
        ))}
      </ul>
      <label className="live-field">
        <span>{t('live.formats.add')}</span>
        <select
          value=""
          disabled={!offAir || formats.length >= MAX_FORMATS}
          title={!offAir ? t('live.formats.lockedLive') : formats.length >= MAX_FORMATS ? t('live.formats.addLimit', { max: MAX_FORMATS }) : undefined}
          onChange={(e) => add(e.target.value)}
        >
          <option value="" disabled>
            {t('live.formats.addPick')}
          </option>
          {CANVAS_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {`${p.size.w}×${p.size.h} (${aspectLabel(p.size)})`}
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}

interface RowProps {
  format: CanvasFormat;
  formats: readonly CanvasFormat[];
  shown: boolean;
  offAir: boolean;
  /** Goes on air (off air: would go on air when going live now). */
  live: boolean;
  /** Names of the ready destinations routed to it. */
  routedTo: string[];
  stats: OutputStats | null;
  onShow: () => void;
  onEdit: (fn: (show: LiveShow) => LiveShow | null) => void;
  onRemove: () => void;
}

function FormatRow({ format: f, formats, shown, offAir, live, routedTo, stats, onShow, onEdit, onRemove }: RowProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const name = formatName(f, formats);
  const preset = presetOf(f.output);
  const [custom, setCustom] = useState(preset === null);
  const locked = !offAir;
  const lockTitle = locked ? t('live.formats.lockedLive') : undefined;
  const canRemove = offAir && formats.length > 1;
  const names = routedTo.join(', ');

  useEffect(() => {
    if (preset === null) setCustom(true);
  }, [preset]);

  const mbps = new Intl.NumberFormat(uiLang, { maximumFractionDigits: 1 }).format(f.videoKbps / 1000);
  return (
    <li className={shown ? 'live-format is-shown' : 'live-format'}>
      <div className="live-format-head">
        <span className={f.output.h > f.output.w ? 'live-format-shape is-portrait' : f.output.h === f.output.w ? 'live-format-shape is-square' : 'live-format-shape'} aria-hidden="true" />
        <strong className="live-format-name">{name}</strong>
        <button type="button" className="live-format-icon" aria-pressed={shown} aria-label={shown ? t('live.formats.shown') : t('live.formats.show')} title={shown ? t('live.formats.shown') : t('live.formats.show')} onClick={onShow}>
          <Eye size={14} aria-hidden="true" />
        </button>
        <button type="button" className="live-format-icon" disabled={!canRemove} aria-label={t('live.formats.remove', { name })} title={lockTitle ?? t('live.formats.remove', { name })} onClick={onRemove}>
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
      <p className={live ? 'live-note live-format-route is-live' : 'live-note live-format-route'}>
        {live ? (
          names ? t('live.formats.goesTo', { names }) : t('live.formats.noDestLive')
        ) : routedTo.length > 0 ? (
          <span className="live-warn">{t('live.formats.overLimit', { max: MAX_ACTIVE_FORMATS, names })}</span>
        ) : (
          t('live.formats.noRoute')
        )}
      </p>
      <div className="live-format-fields">
        <label className="live-field live-format-size">
          <span>{t('live.formats.size')}</span>
          <select
            value={custom ? CUSTOM : (preset?.id ?? CUSTOM)}
            disabled={locked}
            title={lockTitle}
            onChange={(e) => {
              const p = CANVAS_PRESETS.find((x) => x.id === e.target.value);
              if (!p) return setCustom(true);
              setCustom(false);
              onEdit((show) => withFormatSize(show, f.id, p.size));
            }}
          >
            {CANVAS_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {`${p.size.w}×${p.size.h} (${aspectLabel(p.size)})`}
              </option>
            ))}
            <option value={CUSTOM}>{t('live.formats.custom')}</option>
          </select>
        </label>
        <label className="live-field live-format-fps">
          <span>{t('live.formats.fps')}</span>
          <select value={f.fps} disabled={locked} title={lockTitle} onChange={(e) => onEdit((show) => withFormat(show, f.id, { fps: Number(e.target.value) }))}>
            {(FORMAT_FPS.includes(f.fps) ? FORMAT_FPS : [...FORMAT_FPS, f.fps].sort((a, b) => a - b)).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="live-field live-format-rate">
          <span>{t('live.formats.mbps')}</span>
          <NumberField
            value={f.videoKbps / 1000}
            text={mbps}
            min={MIN_KBPS / 1000}
            max={MAX_KBPS / 1000}
            disabled={locked}
            title={lockTitle}
            label={t('live.formats.mbps')}
            onCommit={(v) => onEdit((show) => withFormat(show, f.id, { videoKbps: Math.round(Math.min(MAX_KBPS, Math.max(MIN_KBPS, v * 1000))) }))}
          />
        </label>
      </div>
      {custom ? (
        <div className="live-format-fields">
          <label className="live-field">
            <span>{t('live.formats.width')}</span>
            <NumberField value={f.output.w} text={String(f.output.w)} min={160} max={3840} disabled={locked} title={lockTitle} label={t('live.formats.width')} onCommit={(w) => onEdit((show) => withFormatSize(show, f.id, { w, h: f.output.h }))} />
          </label>
          <label className="live-field">
            <span>{t('live.formats.height')}</span>
            <NumberField value={f.output.h} text={String(f.output.h)} min={160} max={3840} disabled={locked} title={lockTitle} label={t('live.formats.height')} onCommit={(h) => onEdit((show) => withFormatSize(show, f.id, { w: f.output.w, h }))} />
          </label>
        </div>
      ) : null}
      {stats ? (
        <p className="live-note live-format-stats" role="status">
          {t('live.formats.stats', { encoded: stats.encoded, dropped: stats.dropped, percent: droppedPercent(stats), queue: stats.encodeQueue })}
          {stats.state === 'reduced' ? <span className="live-warn"> · {t('live.formats.reduced', { size: `${stats.width ?? 0}×${stats.height ?? 0}` })}</span> : null}
          {stats.state === 'stopped' ? <span className="live-warn"> · {t('live.formats.stopped')}</span> : null}
        </p>
      ) : null}
    </li>
  );
}

/** Number input that commits on blur or Enter (not on every keystroke); invalid input snaps back. */
function NumberField(props: { value: number; text: string; min: number; max: number; disabled: boolean; title?: string; label: string; onCommit: (v: number) => void }) {
  const [text, setText] = useState(props.text);
  useEffect(() => setText(props.text), [props.text]);
  const commit = () => {
    const v = Number(text.replace(',', '.'));
    if (!Number.isFinite(v) || v < props.min || v > props.max) return setText(props.text);
    if (v !== props.value) props.onCommit(v);
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      disabled={props.disabled}
      title={props.title}
      aria-label={props.label}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setText(props.text);
      }}
    />
  );
}
