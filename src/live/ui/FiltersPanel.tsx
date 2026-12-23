/**
 * Video filters of the Live Studio (1.0.0 package O), in the dock: the filter list of the selected
 * layer's source, like OBS's effect filters. Add (menu, or the gallery of an empty list), reorder
 * (buttons, Alt+↑/↓), switch on and off, remove, and edit each filter's properties; the preview and
 * the program follow at once (the worker applies the chain, `engine/filters.ts`). Every change is a
 * step of the editor's undo history (ADR 0003), slider drags merge into one.
 *
 * Also keeps the engine supplied with the LUT and mask files the show's filters use
 * (`filters/assets.ts`), so it runs while the window is open.
 */
import { ArrowDown, ArrowUp, Blend, ChevronRight, Droplets, Focus, MoveHorizontal, Palette, Pipette, PaintBucket, Plus, RotateCcw, SlidersHorizontal, X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { addTexts, useT } from '../../app/i18n';
import { liveApi, type LiveMediaItem } from '../../ipc/api';
import { liveErrorText } from '../errors';
import { startFilterAssets } from '../filters/assets';
import {
  addVideoFilter,
  DEFAULT_KEY_COLOUR,
  filterActive,
  filtersOf,
  MASK_MODES,
  MAX_VIDEO_FILTERS,
  moveVideoFilter,
  newVideoFilter,
  patchVideoFilter,
  removeVideoFilter,
  VIDEO_FILTER_KINDS,
  videoFilterParams,
  videoParamRange,
  type VideoFilter,
  type VideoFilterKind,
} from '../filters/model';
import { loadMedia } from '../persist';
import { editedScene } from '../scene/edit';
import type { Source } from '../scene/model';
import { useLive, useLiveStore, useSpeech, type LiveStore } from '../store';
import { editScenes, EditorMenu, type MenuLine } from './CanvasEditor';
import './FiltersPanel.css';

addTexts({
  de: {
    'live.filters.title': 'Filter',
    'live.filters.add': 'Filter hinzufügen',
    'live.filters.none': 'Wählen Sie eine Ebene, um die Filter ihrer Quelle zu bearbeiten.',
    'live.filters.empty': 'Noch keine Filter. Sie wirken auf diese Quelle in jeder Szene und in beiden Formaten.',
    'live.filters.order': 'Von oben nach unten angewandt.',
    'live.filters.full': 'Höchstens {max} Filter je Quelle.',
    'live.filters.on': '{name} anwenden',
    'live.filters.open': 'Eigenschaften von {name}',
    'live.filters.up': 'Nach oben',
    'live.filters.down': 'Nach unten',
    'live.filters.remove': '{name} entfernen',
    'live.filters.reset': 'Zurücksetzen',
    'live.filters.resetHint': 'Doppelklick setzt den Wert zurück',
    'live.filters.needsFile': 'Datei wählen',
    'live.filters.missing': 'Die Datei ist nicht mehr in der Medienbibliothek.',
    'live.filters.fileFailed': 'Datei eines Filters nicht lesbar ({name}): {message}',
    'live.filters.kind.correction': 'Farbkorrektur',
    'live.filters.kind.chromaKey': 'Chroma-Key',
    'live.filters.kind.colourKey': 'Farb-Key',
    'live.filters.kind.lut': 'LUT (Farbtabelle)',
    'live.filters.kind.sharpen': 'Schärfen',
    'live.filters.kind.blur': 'Weichzeichnen',
    'live.filters.kind.mask': 'Bildmaske / Überblenden',
    'live.filters.kind.scroll': 'Bildlauf',
    'live.filters.param.gamma': 'Gamma',
    'live.filters.param.contrast': 'Kontrast',
    'live.filters.param.brightness': 'Helligkeit',
    'live.filters.param.saturation': 'Sättigung',
    'live.filters.param.hue': 'Farbton',
    'live.filters.param.opacity': 'Deckkraft',
    'live.filters.param.similarity': 'Ähnlichkeit',
    'live.filters.param.smoothness': 'Weichheit',
    'live.filters.param.spill': 'Farbsaum-Reduktion',
    'live.filters.param.amount': 'Stärke',
    'live.filters.param.radius': 'Radius (px)',
    'live.filters.param.speedX': 'Waagrecht (px/s)',
    'live.filters.param.speedY': 'Senkrecht (px/s)',
    'live.filters.keyColour': 'Key-Farbe',
    'live.filters.key.green': 'Grün',
    'live.filters.key.blue': 'Blau',
    'live.filters.key.magenta': 'Magenta',
    'live.filters.key.custom': 'Eigene Farbe',
    'live.filters.lutFile': 'Farbtabelle',
    'live.filters.noLuts': 'Noch keine LUTs in der Medienbibliothek.',
    'live.filters.importLut': '.cube importieren …',
    'live.filters.maskFile': 'Bild',
    'live.filters.noImages': 'Noch keine Bilder in der Medienbibliothek.',
    'live.filters.importImage': 'Bilder importieren …',
    'live.filters.importing': 'Wird importiert …',
    'live.filters.importFailed': 'Nicht übernommen: {names} (Format, Größe oder fehlerhafte Tabelle).',
    'live.filters.pick': '{name} wählen',
    'live.filters.mode': 'Wirkung',
    'live.filters.mode.alpha': 'Alphamaske (Transparenz)',
    'live.filters.mode.luma': 'Helligkeitsmaske',
    'live.filters.mode.multiply': 'Multiplizieren',
    'live.filters.mode.add': 'Addieren',
    'live.filters.mode.subtract': 'Subtrahieren',
    'live.filters.stretch': 'Auf die Quelle strecken',
    'live.filters.loop': 'Endlos wiederholen',
    'live.library.kind.lut': 'LUT',
  },
  en: {
    'live.filters.title': 'Filters',
    'live.filters.add': 'Add filter',
    'live.filters.none': 'Select a layer to edit the filters of its source.',
    'live.filters.empty': 'No filters yet. They act on this source in every scene and in both formats.',
    'live.filters.order': 'Applied from top to bottom.',
    'live.filters.full': 'At most {max} filters per source.',
    'live.filters.on': 'Apply {name}',
    'live.filters.open': 'Properties of {name}',
    'live.filters.up': 'Move up',
    'live.filters.down': 'Move down',
    'live.filters.remove': 'Remove {name}',
    'live.filters.reset': 'Reset',
    'live.filters.resetHint': 'Double-click resets the value',
    'live.filters.needsFile': 'Choose a file',
    'live.filters.missing': 'The file is no longer in the media library.',
    'live.filters.fileFailed': 'File of a filter not readable ({name}): {message}',
    'live.filters.kind.correction': 'Colour correction',
    'live.filters.kind.chromaKey': 'Chroma key',
    'live.filters.kind.colourKey': 'Colour key',
    'live.filters.kind.lut': 'LUT (colour table)',
    'live.filters.kind.sharpen': 'Sharpen',
    'live.filters.kind.blur': 'Blur',
    'live.filters.kind.mask': 'Image mask / blend',
    'live.filters.kind.scroll': 'Scroll',
    'live.filters.param.gamma': 'Gamma',
    'live.filters.param.contrast': 'Contrast',
    'live.filters.param.brightness': 'Brightness',
    'live.filters.param.saturation': 'Saturation',
    'live.filters.param.hue': 'Hue',
    'live.filters.param.opacity': 'Opacity',
    'live.filters.param.similarity': 'Similarity',
    'live.filters.param.smoothness': 'Smoothness',
    'live.filters.param.spill': 'Spill reduction',
    'live.filters.param.amount': 'Amount',
    'live.filters.param.radius': 'Radius (px)',
    'live.filters.param.speedX': 'Horizontal (px/s)',
    'live.filters.param.speedY': 'Vertical (px/s)',
    'live.filters.keyColour': 'Key colour',
    'live.filters.key.green': 'Green',
    'live.filters.key.blue': 'Blue',
    'live.filters.key.magenta': 'Magenta',
    'live.filters.key.custom': 'Custom colour',
    'live.filters.lutFile': 'Colour table',
    'live.filters.noLuts': 'No LUTs in the media library yet.',
    'live.filters.importLut': 'Import .cube …',
    'live.filters.maskFile': 'Picture',
    'live.filters.noImages': 'No pictures in the media library yet.',
    'live.filters.importImage': 'Import pictures …',
    'live.filters.importing': 'Importing …',
    'live.filters.importFailed': 'Not taken: {names} (format, size or a broken table).',
    'live.filters.pick': 'Choose {name}',
    'live.filters.mode': 'Effect',
    'live.filters.mode.alpha': 'Alpha mask (transparency)',
    'live.filters.mode.luma': 'Luma mask',
    'live.filters.mode.multiply': 'Multiply',
    'live.filters.mode.add': 'Add',
    'live.filters.mode.subtract': 'Subtract',
    'live.filters.stretch': 'Stretch over the source',
    'live.filters.loop': 'Loop',
    'live.library.kind.lut': 'LUT',
  },
  pl: {
    'live.filters.title': 'Filtry',
    'live.filters.add': 'Dodaj filtr',
    'live.filters.none': 'Wybierz warstwę, aby edytować filtry jej źródła.',
    'live.filters.empty': 'Brak filtrów. Działają na to źródło w każdej scenie i w obu formatach.',
    'live.filters.order': 'Stosowane od góry do dołu.',
    'live.filters.full': 'Najwyżej {max} filtrów na źródło.',
    'live.filters.on': 'Stosuj: {name}',
    'live.filters.open': 'Właściwości: {name}',
    'live.filters.up': 'W górę',
    'live.filters.down': 'W dół',
    'live.filters.remove': 'Usuń: {name}',
    'live.filters.reset': 'Przywróć',
    'live.filters.resetHint': 'Dwuklik przywraca wartość',
    'live.filters.needsFile': 'Wybierz plik',
    'live.filters.missing': 'Pliku nie ma już w bibliotece mediów.',
    'live.filters.fileFailed': 'Nie można odczytać pliku filtra ({name}): {message}',
    'live.filters.kind.correction': 'Korekcja kolorów',
    'live.filters.kind.chromaKey': 'Kluczowanie chroma',
    'live.filters.kind.colourKey': 'Kluczowanie koloru',
    'live.filters.kind.lut': 'LUT (tablica kolorów)',
    'live.filters.kind.sharpen': 'Wyostrzanie',
    'live.filters.kind.blur': 'Rozmycie',
    'live.filters.kind.mask': 'Maska obrazu / mieszanie',
    'live.filters.kind.scroll': 'Przewijanie',
    'live.filters.param.gamma': 'Gamma',
    'live.filters.param.contrast': 'Kontrast',
    'live.filters.param.brightness': 'Jasność',
    'live.filters.param.saturation': 'Nasycenie',
    'live.filters.param.hue': 'Odcień',
    'live.filters.param.opacity': 'Krycie',
    'live.filters.param.similarity': 'Podobieństwo',
    'live.filters.param.smoothness': 'Gładkość',
    'live.filters.param.spill': 'Redukcja przebarwień',
    'live.filters.param.amount': 'Siła',
    'live.filters.param.radius': 'Promień (px)',
    'live.filters.param.speedX': 'Poziomo (px/s)',
    'live.filters.param.speedY': 'Pionowo (px/s)',
    'live.filters.keyColour': 'Kolor klucza',
    'live.filters.key.green': 'Zielony',
    'live.filters.key.blue': 'Niebieski',
    'live.filters.key.magenta': 'Magenta',
    'live.filters.key.custom': 'Własny kolor',
    'live.filters.lutFile': 'Tablica kolorów',
    'live.filters.noLuts': 'Brak plików LUT w bibliotece mediów.',
    'live.filters.importLut': 'Importuj .cube …',
    'live.filters.maskFile': 'Obraz',
    'live.filters.noImages': 'Brak obrazów w bibliotece mediów.',
    'live.filters.importImage': 'Importuj obrazy …',
    'live.filters.importing': 'Importowanie …',
    'live.filters.importFailed': 'Nie przyjęto: {names} (format, rozmiar lub uszkodzona tablica).',
    'live.filters.pick': 'Wybierz: {name}',
    'live.filters.mode': 'Działanie',
    'live.filters.mode.alpha': 'Maska alfa (przezroczystość)',
    'live.filters.mode.luma': 'Maska jasności',
    'live.filters.mode.multiply': 'Mnożenie',
    'live.filters.mode.add': 'Dodawanie',
    'live.filters.mode.subtract': 'Odejmowanie',
    'live.filters.stretch': 'Rozciągnij na źródło',
    'live.filters.loop': 'Zapętl',
    'live.library.kind.lut': 'LUT',
  },
});

type T = ReturnType<typeof useT>;

const ICONS: Record<VideoFilterKind, LucideIcon> = {
  correction: SlidersHorizontal,
  chromaKey: Pipette,
  colourKey: PaintBucket,
  lut: Palette,
  sharpen: Focus,
  blur: Droplets,
  mask: Blend,
  scroll: MoveHorizontal,
};

/** Slider steps of the numbers. */
const STEPS: Record<string, number> = { gamma: 0.01, contrast: 0.01, brightness: 0.01, saturation: 0.01, hue: 1, opacity: 0.01, similarity: 1, smoothness: 1, spill: 1, amount: 0.01, radius: 0.5, speedX: 1, speedY: 1 };

/** Key colour presets (the screens studios use). */
const KEY_PRESETS = [
  { id: 'green', colour: DEFAULT_KEY_COLOUR },
  { id: 'blue', colour: '#0000ff' },
  { id: 'magenta', colour: '#ff00ff' },
] as const;

/** Slider edits of one number within this long join one undo step. */
const MERGE_MS = 1500;

const kindName = (kind: VideoFilterKind, t: T) => t(`live.filters.kind.${kind}`);

function sourceName(source: Source, t: T): string {
  return source.name || t(`live.kind.${source.kind}`);
}

/** A filter edit of the show as one editor step (`key` merges slider drags). */
function edit(store: LiveStore, fn: Parameters<typeof editScenes>[1], key: string | null = null): void {
  editScenes(store, fn, key, key ? MERGE_MS : undefined);
}

export function FiltersPanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const show = useLive((s) => s.show);
  const selected = useLive((s) => s.editor.selected);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** The filter just added or moved (its row plays a short highlight). */
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null);

  // The filter files of the whole show, for every engine of this window.
  useEffect(() => {
    const assets = startFilterAssets(store, (e, id) => {
      const sp = speech.current;
      const name = store.getState().media?.items.find((m) => m.id === id)?.name || id.slice(0, 12);
      store.setState({ message: sp.t('live.filters.fileFailed', { name, message: liveErrorText(e, sp.t) }) });
    });
    // Masks need the library's list; LUT pickers show it.
    if (!store.getState().media) loadMedia(store).catch(() => undefined);
    return () => assets.dispose();
  }, [store, speech]);

  const scene = editedScene(show);
  const item = scene.items.find((i) => i.id === selected) ?? null;
  const source = item ? (show.sources.find((s) => s.id === item.sourceId) ?? null) : null;
  const filters = source ? filtersOf(source) : [];
  const full = filters.length >= MAX_VIDEO_FILTERS;

  const add = (kind: VideoFilterKind) => {
    if (!source) return;
    const filter = newVideoFilter(kind, crypto.randomUUID());
    edit(store, (s) => addVideoFilter(s, source.id, filter));
    setOpen(filter.id);
    setFlash({ id: filter.id, n: Date.now() });
  };
  const move = (f: VideoFilter, delta: number) => {
    if (!source) return;
    edit(store, (s) => moveVideoFilter(s, source.id, f.id, delta));
    setFlash({ id: f.id, n: Date.now() });
  };

  const menuLines: MenuLine[] = VIDEO_FILTER_KINDS.map((kind) => ({ id: kind, label: kindName(kind, t), disabled: full, run: () => add(kind) }));

  let body: ReactNode;
  if (!source) body = <p className="live-list-empty">{t('live.filters.none')}</p>;
  else if (filters.length === 0)
    body = (
      <div className="live-filters-empty">
        <p className="live-note">{t('live.filters.empty')}</p>
        <div className="live-filters-gallery">
          {VIDEO_FILTER_KINDS.map((kind, i) => {
            const Icon = ICONS[kind];
            return (
              <button key={kind} type="button" className="live-filters-kind" style={{ '--i': i } as CSSProperties} onClick={() => add(kind)}>
                <Icon size={15} aria-hidden="true" />
                <span>{kindName(kind, t)}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  else
    body = (
      <>
        <ol className="live-filters-list" aria-label={t('live.filters.title')}>
          {filters.map((f, i) => (
            <FilterRow
              key={f.id}
              source={source}
              filter={f}
              first={i === 0}
              last={i === filters.length - 1}
              open={open === f.id}
              flash={flash?.id === f.id ? flash.n : 0}
              onToggleOpen={() => setOpen(open === f.id ? null : f.id)}
              onMove={(d) => move(f, d)}
              t={t}
            />
          ))}
        </ol>
        <p className="live-filters-foot">{full ? t('live.filters.full', { max: MAX_VIDEO_FILTERS }) : t('live.filters.order')}</p>
      </>
    );

  return (
    <section className="live-dock-panel live-filters" aria-labelledby="live-filters-title">
      <div className="live-dock-head">
        <h2 id="live-filters-title">
          {t('live.filters.title')}
          {source ? <span className="live-filters-of"> · {sourceName(source, t)}</span> : null}
          {filters.length > 0 ? <span className="live-filters-count">{filters.length}</span> : null}
        </h2>
        <button
          type="button"
          aria-label={t('live.filters.add')}
          title={t('live.filters.add')}
          disabled={!source || full}
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.left, y: r.bottom + 4 });
          }}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="live-filters-body">{body}</div>
      {menu ? <EditorMenu lines={menuLines} label={t('live.filters.add')} x={menu.x} y={menu.y} onClose={() => setMenu(null)} /> : null}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// One filter: its row and its properties.

interface RowProps {
  source: Source;
  filter: VideoFilter;
  first: boolean;
  last: boolean;
  open: boolean;
  /** Time of the last add or move of this filter (0: none), to replay the highlight. */
  flash: number;
  onToggleOpen: () => void;
  onMove: (delta: number) => void;
  t: T;
}

function FilterRow({ source, filter: f, first, last, open, flash, onToggleOpen, onMove, t }: RowProps) {
  const store = useLiveStore();
  const media = useLive((s) => s.media);
  const id = useId();
  const row = useRef<HTMLLIElement>(null);
  const name = kindName(f.kind, t);
  const Icon = ICONS[f.kind];
  const file = f.kind === 'lut' || f.kind === 'mask' ? f.mediaId : undefined;
  const missing = file && media ? !media.items.some((m) => m.id === file) : false;
  const needsFile = file === null;

  // A filter just added or moved lights up briefly (not with reduced motion; focus stays put).
  useEffect(() => {
    const li = row.current;
    if (!flash || !li || typeof li.animate !== 'function') return;
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const accent = getComputedStyle(li).getPropertyValue('--c-accent').trim() || 'currentColor';
    li.animate(
      [
        { boxShadow: `0 0 0 1px ${accent}, 0 4px 14px -6px ${accent}`, transform: 'translateY(-1px)' },
        { boxShadow: '0 0 0 1px transparent, 0 0 0 0 transparent', transform: 'none' },
      ],
      { duration: 700, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    );
  }, [flash]);

  const keys = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    onMove(e.key === 'ArrowUp' ? -1 : 1);
  };

  return (
    <li ref={row} className="live-filter" data-open={open || undefined} data-on={f.on || undefined} data-active={filterActive(f) || undefined}>
      <div className="live-filter-head">
        <input
          type="checkbox"
          role="switch"
          className="live-switch"
          checked={f.on}
          aria-label={t('live.filters.on', { name })}
          title={t('live.filters.on', { name })}
          onChange={(e) => edit(store, (s) => patchVideoFilter(s, source.id, f.id, { on: e.target.checked }))}
        />
        <button type="button" className="live-filter-name" aria-expanded={open} aria-controls={`${id}-props`} aria-label={t('live.filters.open', { name })} onClick={onToggleOpen} onKeyDown={keys}>
          <ChevronRight size={13} className="live-filter-chevron" aria-hidden="true" />
          <Icon size={14} aria-hidden="true" />
          <span className="live-filter-label">{name}</span>
          {needsFile || missing ? <span className="live-filter-warn">{missing ? '!' : t('live.filters.needsFile')}</span> : null}
        </button>
        <span className="live-filter-tools">
          <button type="button" aria-label={t('live.filters.up')} title={t('live.filters.up')} disabled={first} onClick={() => onMove(-1)}>
            <ArrowUp size={12} aria-hidden="true" />
          </button>
          <button type="button" aria-label={t('live.filters.down')} title={t('live.filters.down')} disabled={last} onClick={() => onMove(1)}>
            <ArrowDown size={12} aria-hidden="true" />
          </button>
          <button type="button" className="live-filter-remove" aria-label={t('live.filters.remove', { name })} title={t('live.filters.remove', { name })} onClick={() => edit(store, (s) => removeVideoFilter(s, source.id, f.id))}>
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      </div>
      <div className="live-filter-props" id={`${id}-props`} inert={!open}>
        <div className="live-filter-props-inner">
          {missing ? (
            <p className="live-note live-filter-missing" role="status">
              {t('live.filters.missing')}
            </p>
          ) : null}
          <FilterProperties source={source} filter={f} t={t} />
          <button type="button" className="live-filter-reset" onClick={() => edit(store, (s) => patchVideoFilter(s, source.id, f.id, defaultsOf(f)))}>
            <RotateCcw size={12} aria-hidden="true" />
            {t('live.filters.reset')}
          </button>
        </div>
      </div>
    </li>
  );
}

/** The numbers of a filter at their defaults (its file, key colour and switches stay). */
function defaultsOf(f: VideoFilter): Record<string, number> {
  return Object.fromEntries(videoFilterParams(f.kind).map((p) => [p, videoParamRange(f.kind, p)[2]]));
}

function FilterProperties({ source, filter: f, t }: { source: Source; filter: VideoFilter; t: T }) {
  const store = useLiveStore();
  const patch = (fields: Record<string, unknown>, key: string | null = null) => edit(store, (s) => patchVideoFilter(s, source.id, f.id, fields), key);
  const sliders = videoFilterParams(f.kind).map((p) => (
    <Slider
      key={p}
      kind={f.kind}
      param={p}
      value={(f as unknown as Record<string, number>)[p]!}
      label={t(`live.filters.param.${p}`)}
      t={t}
      onChange={(v) => patch({ [p]: v }, `filter:${source.id}:${f.id}:${p}`)}
    />
  ));
  switch (f.kind) {
    case 'chromaKey':
    case 'colourKey':
      return (
        <>
          <KeyColour value={f.keyColour} onChange={(c) => patch({ keyColour: c }, `filter:${source.id}:${f.id}:keyColour`)} t={t} />
          {sliders}
        </>
      );
    case 'lut':
      return (
        <>
          <FilePicker kind="lut" chosen={f.mediaId} onPick={(id) => patch({ mediaId: id })} t={t} />
          {sliders}
        </>
      );
    case 'mask':
      return (
        <>
          <FilePicker kind="image" chosen={f.mediaId} onPick={(id) => patch({ mediaId: id })} t={t} />
          <label className="live-filter-field">
            <span>{t('live.filters.mode')}</span>
            <select value={f.mode} onChange={(e) => patch({ mode: e.target.value })}>
              {MASK_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(`live.filters.mode.${m}`)}
                </option>
              ))}
            </select>
          </label>
          {sliders}
          <label className="live-filter-check">
            <input type="checkbox" checked={f.stretch} onChange={(e) => patch({ stretch: e.target.checked })} />
            {t('live.filters.stretch')}
          </label>
        </>
      );
    case 'scroll':
      return (
        <>
          {sliders}
          <label className="live-filter-check">
            <input type="checkbox" checked={f.loop} onChange={(e) => patch({ loop: e.target.checked })} />
            {t('live.filters.loop')}
          </label>
        </>
      );
    default:
      return <>{sliders}</>;
  }
}

/** How a number reads next to its slider. */
function shown(param: string, v: number): string {
  if (param === 'opacity' || param === 'amount') return `${Math.round(v * 100)} %`;
  if (param === 'hue') return `${Math.round(v)}°`;
  const step = STEPS[param] ?? 1;
  return step < 1 ? v.toFixed(step < 0.1 ? 2 : 1) : String(Math.round(v));
}

function Slider({ kind, param, value, label, onChange, t }: { kind: VideoFilterKind; param: string; value: number; label: string; onChange: (v: number) => void; t: T }) {
  const id = useId();
  const [lo, hi, def] = videoParamRange(kind, param);
  const fill = ((value - lo) / (hi - lo)) * 100;
  // A range around zero fills from zero (brightness, hue, speeds); others from the left.
  const zero = lo < 0 && hi > 0 ? (-lo / (hi - lo)) * 100 : 0;
  return (
    <div className="live-filter-param">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="range"
        min={lo}
        max={hi}
        step={STEPS[param] ?? 1}
        value={value}
        title={t('live.filters.resetHint')}
        style={{ '--fill': `${fill}%`, '--zero': `${zero}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(def)}
      />
      <output htmlFor={id}>{shown(param, value)}</output>
    </div>
  );
}

function KeyColour({ value, onChange, t }: { value: string; onChange: (c: string) => void; t: T }) {
  const id = useId();
  const custom = !KEY_PRESETS.some((p) => p.colour === value);
  return (
    <div className="live-filter-field" role="group" aria-labelledby={`${id}-l`}>
      <span id={`${id}-l`}>{t('live.filters.keyColour')}</span>
      <span className="live-filter-swatches">
        {KEY_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className="live-filter-swatch"
            style={{ '--swatch': p.colour } as CSSProperties}
            aria-pressed={value === p.colour}
            aria-label={t(`live.filters.key.${p.id}`)}
            title={t(`live.filters.key.${p.id}`)}
            onClick={() => onChange(p.colour)}
          />
        ))}
        <input
          type="color"
          className="live-filter-swatch live-filter-custom"
          data-pressed={custom || undefined}
          value={value.slice(0, 7)}
          aria-label={t('live.filters.key.custom')}
          title={t('live.filters.key.custom')}
          onChange={(e) => onChange(e.target.value.toLowerCase())}
        />
      </span>
    </div>
  );
}

/** A file of the media library for a LUT (`.cube`) or mask (picture) filter, with an import button. */
function FilePicker({ kind, chosen, onPick, t }: { kind: 'lut' | 'image'; chosen: string | null; onPick: (id: string) => void; t: T }) {
  const store = useLiveStore();
  const media = useLive((s) => s.media);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const id = useId();
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const files = (media?.items ?? []).filter((m) => m.kind === kind);

  const importFiles = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await liveApi.mediaImport(kind);
      await loadMedia(store);
      if (!mounted.current) return;
      if (r.failed.length > 0) setNote(t('live.filters.importFailed', { names: r.failed.map((f) => f.name).join(', ') }));
      const first = [...r.added, ...r.existing].find((m) => m.kind === kind);
      if (first) onPick(first.id);
    } catch (e) {
      if (mounted.current) setNote(liveErrorText(e, t));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <div className="live-filter-files">
      <span className="live-filter-caption" id={`${id}-caption`}>
        {t(kind === 'lut' ? 'live.filters.lutFile' : 'live.filters.maskFile')}
      </span>
      {files.length === 0 && media ? <p className="live-note">{t(kind === 'lut' ? 'live.filters.noLuts' : 'live.filters.noImages')}</p> : null}
      {files.length > 0 ? (
        <ul aria-labelledby={`${id}-caption`}>
          {files.map((m) => (
            <li key={m.id}>
              <FileButton item={m} pressed={m.id === chosen} label={t('live.filters.pick', { name: m.name || m.id.slice(0, 12) })} onClick={() => onPick(m.id)} />
            </li>
          ))}
        </ul>
      ) : null}
      <button type="button" className="live-filter-import" disabled={busy} onClick={() => void importFiles()}>
        {busy ? t('live.filters.importing') : t(kind === 'lut' ? 'live.filters.importLut' : 'live.filters.importImage')}
      </button>
      {note ? (
        <p className="live-note" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}

function FileButton({ item, pressed, label, onClick }: { item: LiveMediaItem; pressed: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" className="live-filter-file" aria-pressed={pressed} aria-label={label} title={label} onClick={onClick}>
      <span className="live-filter-file-name">{item.name || item.id.slice(0, 12)}</span>
      <span className="live-filter-file-meta">{item.width && item.height ? `${item.width}×${item.height}` : item.format.toUpperCase()}</span>
    </button>
  );
}
