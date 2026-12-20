/**
 * Sources of the Live Studio (1.0.0 package D): the "Add source" menu of the layer list (new
 * image, slideshow, colour or text source, or an existing source of the show) and the properties
 * of the selected layer's source. Also runs the painters of the picture sources
 * (`sources/pictures.ts`) for the studio window.
 *
 * Later packages add their kinds with `provideSourceKind` and their property views with
 * `provideSourceProperties` (both at module load), so this file does not change for them.
 *
 * Source edits change every scene that shows the source; they are saved with the show but are not
 * steps of the editor's undo (which restores scenes only). Adding a layer and the fit of a layer are.
 */
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Plus, Trash2, X } from 'lucide-react';
import { createContext, use, useEffect, useId, useState, type ComponentType, type ReactNode } from 'react';
import { addTexts, useT } from '../../app/i18n';
import { liveApi, liveMediaUrl, type LiveMediaItem } from '../../ipc/api';
import { palettes } from '../../theme/colors';
import { liveErrorText } from '../errors';
import { loadMedia } from '../persist';
import { editedFormat, editedScene, setItemLayout } from '../scene/edit';
import {
  COUNTDOWN_MARK,
  layoutFor,
  MAX_COLOUR_STOPS,
  MAX_COUNTDOWN_S,
  TIME_OF_DAY,
  type TextCountdown,
  MAX_MEDIA_IDS,
  MAX_TEXT,
  type ColourSource,
  type ImageSource,
  type LiveShow,
  type SceneItem,
  type SlideshowSource,
  type Source,
  type SourceKind,
  type TextFont,
  type TextSource,
} from '../scene/model';
import type { FitMode } from '../scene/transform';
import { addSourceItem, canAdd, newPictureSource, nextName, PICTURE_KINDS, sourcesNotIn } from '../sources/add';
import { startPictureSources, type PictureSources } from '../sources/pictures';
import { useLive, useLiveStore, useSpeech, type LiveStore } from '../store';
import { editScenes, EditorMenu, patchEditor, type MenuLine } from './CanvasEditor';
import { provideAddSource } from './LayersPanel';
import './SourcesPanel.css';

addTexts({
  de: {
    'live.sources.title': 'Eigenschaften',
    'live.sources.none': 'Eine Ebene auswählen, um ihre Quelle einzustellen.',
    'live.sources.noProps': 'Für diese Quelle gibt es hier keine Einstellungen.',
    'live.sources.add': 'Quelle hinzufügen',
    'live.sources.existing': 'Vorhandene Quelle',
    'live.sources.full': 'Die Szene ist voll.',
    'live.sources.textDefault': 'Titel',
    'live.sources.failed': '{name} kann nicht angezeigt werden ({message}).',
    'live.sources.pictures': 'Bilder der Medienbibliothek',
    'live.sources.noPictures': 'Noch keine Bilder in der Medienbibliothek.',
    'live.sources.import': 'Bilder importieren …',
    'live.sources.importing': 'Wird importiert …',
    'live.sources.importFailed': 'Nicht übernommen: {names} (Format oder Größe, siehe Medien).',
    'live.sources.pick': '{name} wählen',
    'live.sources.inSlideshow': '{name} in der Diashow',
    'live.sources.picture': 'Bild',
    'live.sources.noPicture': 'Kein Bild gewählt.',
    'live.sources.missing': 'Das Bild ist nicht mehr in der Medienbibliothek.',
    'live.sources.fit': 'Im Rahmen',
    'live.sources.fit.fit': 'Einpassen',
    'live.sources.fit.fill': 'Ausfüllen',
    'live.sources.fit.stretch': 'Strecken',
    'live.sources.slides': 'Bilder der Diashow ({n})',
    'live.sources.noSlides': 'Noch keine Bilder. Unten anklicken, um sie hinzuzufügen (noch einmal anklicken nimmt sie heraus).',
    'live.sources.slideUp': '{name} nach vorn',
    'live.sources.slideDown': '{name} nach hinten',
    'live.sources.slideRemove': '{name} entfernen',
    'live.sources.interval': 'Sekunden je Bild',
    'live.sources.order': 'Reihenfolge',
    'live.sources.order.sequence': 'Der Reihe nach',
    'live.sources.order.shuffle': 'Zufällig',
    'live.sources.transition': 'Übergang',
    'live.sources.transition.fade': 'Überblenden',
    'live.sources.transition.cut': 'Schnitt',
    'live.sources.transitionMs': 'Dauer (ms)',
    'live.sources.loop': 'Wiederholen',
    'live.sources.prev': 'Vorheriges Bild',
    'live.sources.next': 'Nächstes Bild',
    'live.sources.fill': 'Füllung',
    'live.sources.fill.solid': 'Einfarbig',
    'live.sources.fill.linear': 'Linearer Verlauf',
    'live.sources.fill.radial': 'Radialer Verlauf',
    'live.sources.colour': 'Farbe',
    'live.sources.colour1': 'Anfang',
    'live.sources.colour2': 'Ende',
    'live.sources.angle': 'Winkel (°)',
    'live.sources.stops': 'Zwischenfarben',
    'live.sources.stopAdd': 'Zwischenfarbe hinzufügen',
    'live.sources.stopAt': 'Position der Zwischenfarbe {n} (%)',
    'live.sources.stopRemove': 'Zwischenfarbe {n} entfernen',
    'live.sources.opacity': 'Deckkraft von {name} (%)',
    'live.sources.text': 'Text',
    'live.sources.font': 'Schrift',
    'live.sources.font.text': 'Text',
    'live.sources.font.small': 'Klein',
    'live.sources.font.display': 'Überschrift',
    'live.sources.font.hebrew': 'Hebräisch',
    'live.sources.font.mono': 'Festbreite',
    'live.sources.size': 'Größe (px)',
    'live.sources.bold': 'Fett',
    'live.sources.align': 'Ausrichtung',
    'live.sources.align.start': 'Links',
    'live.sources.align.centre': 'Mitte',
    'live.sources.align.end': 'Rechts',
    'live.sources.wrap': 'Zeilen am Rahmen umbrechen',
    'live.sources.background': 'Hintergrund',
    'live.sources.outline': 'Kontur',
    'live.sources.outlineWidth': 'Konturstärke (px)',
    'live.sources.shadow': 'Schatten',
    'live.sources.ticker': 'Laufschrift',
    'live.sources.tickerSpeed': 'Tempo (px/s)',
    'live.sources.countdown': 'Rückwärts zählen',
    'live.sources.countdownHint': '{time} im Text zeigt die verbleibende Zeit.',
    'live.sources.countdownMode': 'Zählt',
    'live.sources.countdownMode.duration': 'ab Sendebeginn der Szene',
    'live.sources.countdownMode.until': 'bis zu einer Uhrzeit',
    'live.sources.countdownMinutes': 'Minuten',
    'live.sources.countdownAt': 'Uhrzeit',
  },
  en: {
    'live.sources.title': 'Properties',
    'live.sources.none': 'Select a layer to set up its source.',
    'live.sources.noProps': 'This source has no settings here.',
    'live.sources.add': 'Add source',
    'live.sources.existing': 'Existing source',
    'live.sources.full': 'The scene is full.',
    'live.sources.textDefault': 'Title',
    'live.sources.failed': '{name} cannot be shown ({message}).',
    'live.sources.pictures': 'Pictures of the media library',
    'live.sources.noPictures': 'No pictures in the media library yet.',
    'live.sources.import': 'Import pictures …',
    'live.sources.importing': 'Importing …',
    'live.sources.importFailed': 'Not added: {names} (format or size, see Media).',
    'live.sources.pick': 'Choose {name}',
    'live.sources.inSlideshow': '{name} in the slideshow',
    'live.sources.picture': 'Picture',
    'live.sources.noPicture': 'No picture chosen.',
    'live.sources.missing': 'The picture is no longer in the media library.',
    'live.sources.fit': 'In its box',
    'live.sources.fit.fit': 'Fit',
    'live.sources.fit.fill': 'Fill',
    'live.sources.fit.stretch': 'Stretch',
    'live.sources.slides': 'Slideshow pictures ({n})',
    'live.sources.noSlides': 'No pictures yet. Click them below to add them (click again to take one out).',
    'live.sources.slideUp': 'Move {name} earlier',
    'live.sources.slideDown': 'Move {name} later',
    'live.sources.slideRemove': 'Remove {name}',
    'live.sources.interval': 'Seconds per picture',
    'live.sources.order': 'Order',
    'live.sources.order.sequence': 'In order',
    'live.sources.order.shuffle': 'Shuffle',
    'live.sources.transition': 'Transition',
    'live.sources.transition.fade': 'Fade',
    'live.sources.transition.cut': 'Cut',
    'live.sources.transitionMs': 'Length (ms)',
    'live.sources.loop': 'Loop',
    'live.sources.prev': 'Previous picture',
    'live.sources.next': 'Next picture',
    'live.sources.fill': 'Fill',
    'live.sources.fill.solid': 'Solid colour',
    'live.sources.fill.linear': 'Linear gradient',
    'live.sources.fill.radial': 'Radial gradient',
    'live.sources.colour': 'Colour',
    'live.sources.colour1': 'Start',
    'live.sources.colour2': 'End',
    'live.sources.angle': 'Angle (°)',
    'live.sources.stops': 'Colours in between',
    'live.sources.stopAdd': 'Add a colour in between',
    'live.sources.stopAt': 'Position of colour {n} (%)',
    'live.sources.stopRemove': 'Remove colour {n}',
    'live.sources.opacity': 'Opacity of {name} (%)',
    'live.sources.text': 'Text',
    'live.sources.font': 'Font',
    'live.sources.font.text': 'Text',
    'live.sources.font.small': 'Small',
    'live.sources.font.display': 'Heading',
    'live.sources.font.hebrew': 'Hebrew',
    'live.sources.font.mono': 'Monospace',
    'live.sources.size': 'Size (px)',
    'live.sources.bold': 'Bold',
    'live.sources.align': 'Alignment',
    'live.sources.align.start': 'Left',
    'live.sources.align.centre': 'Centre',
    'live.sources.align.end': 'Right',
    'live.sources.wrap': 'Wrap lines at the box',
    'live.sources.background': 'Background',
    'live.sources.outline': 'Outline',
    'live.sources.outlineWidth': 'Outline width (px)',
    'live.sources.shadow': 'Shadow',
    'live.sources.ticker': 'Ticker',
    'live.sources.tickerSpeed': 'Speed (px/s)',
    'live.sources.countdown': 'Countdown',
    'live.sources.countdownHint': '{time} in the text shows the time left.',
    'live.sources.countdownMode': 'Counts',
    'live.sources.countdownMode.duration': 'from when the scene goes on air',
    'live.sources.countdownMode.until': 'to a time of day',
    'live.sources.countdownMinutes': 'Minutes',
    'live.sources.countdownAt': 'Time',
  },
  pl: {
    'live.sources.title': 'Właściwości',
    'live.sources.none': 'Wybierz warstwę, aby ustawić jej źródło.',
    'live.sources.noProps': 'To źródło nie ma tu ustawień.',
    'live.sources.add': 'Dodaj źródło',
    'live.sources.existing': 'Istniejące źródło',
    'live.sources.full': 'Scena jest pełna.',
    'live.sources.textDefault': 'Tytuł',
    'live.sources.failed': 'Nie można wyświetlić: {name} ({message}).',
    'live.sources.pictures': 'Obrazy z biblioteki mediów',
    'live.sources.noPictures': 'Brak obrazów w bibliotece mediów.',
    'live.sources.import': 'Importuj obrazy …',
    'live.sources.importing': 'Importowanie …',
    'live.sources.importFailed': 'Nie dodano: {names} (format lub rozmiar, zob. Pliki multimedialne).',
    'live.sources.pick': 'Wybierz {name}',
    'live.sources.inSlideshow': '{name} w pokazie slajdów',
    'live.sources.picture': 'Obraz',
    'live.sources.noPicture': 'Nie wybrano obrazu.',
    'live.sources.missing': 'Obrazu nie ma już w bibliotece mediów.',
    'live.sources.fit': 'W ramce',
    'live.sources.fit.fit': 'Dopasuj',
    'live.sources.fit.fill': 'Wypełnij',
    'live.sources.fit.stretch': 'Rozciągnij',
    'live.sources.slides': 'Obrazy pokazu ({n})',
    'live.sources.noSlides': 'Brak obrazów. Kliknij poniżej, aby je dodać (ponowne kliknięcie usuwa obraz).',
    'live.sources.slideUp': 'Przesuń {name} wcześniej',
    'live.sources.slideDown': 'Przesuń {name} później',
    'live.sources.slideRemove': 'Usuń {name}',
    'live.sources.interval': 'Sekundy na obraz',
    'live.sources.order': 'Kolejność',
    'live.sources.order.sequence': 'Po kolei',
    'live.sources.order.shuffle': 'Losowo',
    'live.sources.transition': 'Przejście',
    'live.sources.transition.fade': 'Przenikanie',
    'live.sources.transition.cut': 'Cięcie',
    'live.sources.transitionMs': 'Czas (ms)',
    'live.sources.loop': 'Powtarzaj',
    'live.sources.prev': 'Poprzedni obraz',
    'live.sources.next': 'Następny obraz',
    'live.sources.fill': 'Wypełnienie',
    'live.sources.fill.solid': 'Jeden kolor',
    'live.sources.fill.linear': 'Gradient liniowy',
    'live.sources.fill.radial': 'Gradient kołowy',
    'live.sources.colour': 'Kolor',
    'live.sources.colour1': 'Początek',
    'live.sources.colour2': 'Koniec',
    'live.sources.angle': 'Kąt (°)',
    'live.sources.stops': 'Kolory pośrednie',
    'live.sources.stopAdd': 'Dodaj kolor pośredni',
    'live.sources.stopAt': 'Położenie koloru {n} (%)',
    'live.sources.stopRemove': 'Usuń kolor {n}',
    'live.sources.opacity': 'Krycie: {name} (%)',
    'live.sources.text': 'Tekst',
    'live.sources.font': 'Czcionka',
    'live.sources.font.text': 'Tekst',
    'live.sources.font.small': 'Mała',
    'live.sources.font.display': 'Nagłówek',
    'live.sources.font.hebrew': 'Hebrajska',
    'live.sources.font.mono': 'Stała szerokość',
    'live.sources.size': 'Rozmiar (px)',
    'live.sources.bold': 'Pogrubienie',
    'live.sources.align': 'Wyrównanie',
    'live.sources.align.start': 'Do lewej',
    'live.sources.align.centre': 'Do środka',
    'live.sources.align.end': 'Do prawej',
    'live.sources.wrap': 'Zawijaj wiersze w ramce',
    'live.sources.background': 'Tło',
    'live.sources.outline': 'Kontur',
    'live.sources.outlineWidth': 'Grubość konturu (px)',
    'live.sources.shadow': 'Cień',
    'live.sources.ticker': 'Pasek przewijany',
    'live.sources.tickerSpeed': 'Prędkość (px/s)',
    'live.sources.countdown': 'Odliczanie',
    'live.sources.countdownHint': '{time} w tekście pokazuje pozostały czas.',
    'live.sources.countdownMode': 'Liczy',
    'live.sources.countdownMode.duration': 'od wejścia sceny na antenę',
    'live.sources.countdownMode.until': 'do godziny',
    'live.sources.countdownMinutes': 'Minuty',
    'live.sources.countdownAt': 'Godzina',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

// ---------------------------------------------------------------------------------------------
// Extension points for the source kinds of other packages.

/** Makes a new source of a kind for the "Add source" menu (its id from `newId()`). */
export type MakeSource = (show: LiveShow, t: T) => Source;

export interface PropertiesProps<S extends Source = Source> {
  source: S;
  item: SceneItem;
  sceneId: string;
}

const addKinds = new Map<SourceKind, MakeSource>();
/** Views by kind; each takes the props of its own kind (`any` because props are contravariant). */
const propertyViews = new Map<SourceKind, ComponentType<PropertiesProps<any>>>();

/** Adds a kind to the "Add source" menu (`null` removes it); entries follow `SOURCE_KINDS` order. */
export function provideSourceKind(kind: SourceKind, make: MakeSource | null): void {
  if (make) addKinds.set(kind, make);
  else addKinds.delete(kind);
}

/** The properties view of a kind (`null` removes it). */
export function provideSourceProperties<S extends Source>(kind: S['kind'], view: ComponentType<PropertiesProps<S>> | null): void {
  if (view) propertyViews.set(kind, view);
  else propertyViews.delete(kind);
}

// ---------------------------------------------------------------------------------------------
// Edits.

/** Changes a source of the show (every scene that shows it follows). */
function patchSource<S extends Source>(store: LiveStore, id: string, patch: Partial<Omit<S, 'id' | 'kind'>>): void {
  editScenes(store, (show) => {
    const i = show.sources.findIndex((s) => s.id === id);
    if (i < 0) return show;
    const sources = show.sources.slice();
    sources[i] = { ...sources[i]!, ...patch } as Source;
    return { ...show, sources };
  });
}

/** Label of a source in lists: its name, else its kind (a text adds its first words). */
function sourceLabel(source: Source, t: T): string {
  if (source.name) return source.name;
  const kind = t(`live.kind.${source.kind}`);
  if (source.kind !== 'text' || !source.text.trim()) return kind;
  const words = Array.from(source.text.trim().replace(/\s+/g, ' '));
  return `${kind}: ${words.slice(0, 24).join('')}${words.length > 24 ? '…' : ''}`;
}

/** The "Add source" menu of a scene: new sources of every provided kind, and the show's other sources. */
function addMenu(store: LiveStore, sceneId: string, t: T): MenuLine[] {
  const { show } = store.getState();
  const kinds = [...addKinds.keys()];
  const add = (make: () => Source | null) => () => {
    const source = make();
    if (!source) return;
    const itemId = crypto.randomUUID();
    editScenes(store, (x, editor) => addSourceItem(x, sceneId, source, editedFormat(x, editor), itemId));
    if (store.getState().show.scenes.some((sc) => sc.items.some((i) => i.id === itemId))) patchEditor(store, { selected: itemId });
  };
  const others = sourcesNotIn(show, sceneId);
  const full = !canAdd(show, sceneId, false);
  return [
    ...kinds.map((kind) => ({
      id: `new-${kind}`,
      label: t(`live.kind.${kind}`),
      disabled: !canAdd(show, sceneId, true),
      run: add(() => addKinds.get(kind)?.(store.getState().show, t) ?? null),
    })),
    null,
    {
      id: 'existing',
      label: t('live.sources.existing'),
      disabled: full || others.length === 0,
      children: others.map((source) => ({ id: `existing-${source.id}`, label: sourceLabel(source, t), run: add(() => source) })),
    },
  ];
}

for (const kind of PICTURE_KINDS) {
  provideSourceKind(kind, (show, t) => newPictureSource(kind, crypto.randomUUID(), nextName(show, kind, t(`live.kind.${kind}`)), t('live.sources.textDefault')));
}

// ---------------------------------------------------------------------------------------------
// The panel.

export function SourcesPanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const show = useLive((s) => s.show);
  const selected = useLive((s) => s.editor.selected);
  const [menu, setMenu] = useState<{ sceneId: string; x: number; y: number } | null>(null);
  const [runner, setRunner] = useState<PictureSources | null>(null);

  // One painter runner per studio window.
  useEffect(() => {
    const r = startPictureSources(store, (e, source, media) => {
      const sp = speech.current;
      const name = media?.name || sourceLabel(source, sp.t);
      store.setState({ message: sp.t('live.sources.failed', { name, message: liveErrorText(e, sp.t) }) });
    });
    setRunner(r);
    return () => {
      r.dispose();
      setRunner(null);
    };
  }, [store, speech]);

  useEffect(() => {
    provideAddSource((sceneId, at) => setMenu({ sceneId, x: at.x, y: at.y }));
    return () => provideAddSource(null);
  }, []);

  const scene = editedScene(show);
  const item = scene.items.find((i) => i.id === selected) ?? null;
  const source = item ? (show.sources.find((s) => s.id === item.sourceId) ?? null) : null;
  const View = source ? propertyViews.get(source.kind) : undefined;

  let body: ReactNode;
  if (!item || !source) body = <p className="live-list-empty">{t('live.sources.none')}</p>;
  else if (!View) body = <p className="live-list-empty">{t('live.sources.noProps')}</p>;
  else
    body = (
      <StepContext value={runner}>
        <View key={source.id} source={source} item={item} sceneId={scene.id} />
      </StepContext>
    );

  return (
    <section className="live-dock-panel live-sources" aria-labelledby="live-sources-title">
      <div className="live-dock-head">
        <h2 id="live-sources-title">
          {t('live.sources.title')}
          {source ? <span className="live-sources-of"> · {sourceLabel(source, t)}</span> : null}
        </h2>
      </div>
      <div className="live-sources-body">{body}</div>
      <datalist id={PALETTE_ID}>
        {PALETTE.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      {menu ? <EditorMenu lines={addMenu(store, menu.sceneId, t)} label={t('live.sources.add')} x={menu.x} y={menu.y} onClose={() => setMenu(null)} /> : null}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Building blocks of the property views.

/** The painter runner, for the slideshow's previous/next buttons. */
const StepContext = createContext<PictureSources | null>(null);

function Row({ label, children, htmlFor }: { label: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="live-prop">
      {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
      <div className="live-prop-control">{children}</div>
    </div>
  );
}

/** A number field that commits values within `min`..`max` while typing and clamps on leaving. */
function NumberField({ id, value, min, max, step = 1, label, onCommit }: { id?: string; value: number; min: number; max: number; step?: number; label?: string; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string, clampIt: boolean) => {
    const v = Number(text.replace(',', '.'));
    if (text.trim() === '' || !Number.isFinite(v)) return;
    if (v >= min && v <= max) onCommit(v);
    else if (clampIt) onCommit(Math.min(max, Math.max(min, v)));
  };
  return (
    <input
      id={id}
      type="number"
      inputMode="decimal"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={draft ?? String(Math.round(value * 100) / 100)}
      onChange={(e) => {
        setDraft(e.target.value);
        commit(e.target.value, false);
      }}
      onBlur={(e) => {
        commit(e.target.value, true);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit(e.currentTarget.value, true);
          setDraft(null);
        }
      }}
    />
  );
}

const PALETTE_ID = 'live-sources-palette';
/** Palette colours offered by the colour fields (`src/theme/colors.ts`), plus black and white. */
const PALETTE = [...new Set(['#ffffff', '#000000', ...Object.values(palettes).flatMap((p) => [p.accent, p.background, p.text, p.groupedBackground])].map((c) => c.toLowerCase()))].filter((c) =>
  /^#[0-9a-f]{6}$/.test(c),
);

/** Colour `#rrggbb[aa]` as a colour well and an opacity in per cent. */
function ColourField({ value, label, onChange }: { value: string; label: string; onChange: (v: string) => void }) {
  const t = useT();
  const rgb = value.slice(0, 7);
  const alpha = value.length === 9 ? parseInt(value.slice(7), 16) / 255 : 1;
  const withAlpha = (hex: string, a: number) => {
    const aa = Math.round(Math.min(1, Math.max(0, a)) * 255);
    return aa === 255 ? hex.toLowerCase() : `${hex.toLowerCase()}${aa.toString(16).padStart(2, '0')}`;
  };
  return (
    <span className="live-colour">
      <input type="color" aria-label={label} list={PALETTE_ID} value={rgb} onChange={(e) => onChange(withAlpha(e.target.value, alpha))} />
      <NumberField value={Math.round(alpha * 100)} min={0} max={100} label={t('live.sources.opacity', { name: label })} onCommit={(v) => onChange(withAlpha(rgb, v / 100))} />
      <span aria-hidden="true">%</span>
    </span>
  );
}

/** An optional colour: a checkbox, and the colour when on. */
function OptionalColour({ value, label, fallback, onChange }: { value: string | null; label: string; fallback: string; onChange: (v: string | null) => void }) {
  return (
    <Row label={label}>
      <input type="checkbox" aria-label={label} checked={value !== null} onChange={(e) => onChange(e.target.checked ? fallback : null)} />
      {value !== null ? <ColourField value={value} label={label} onChange={onChange} /> : null}
    </Row>
  );
}

function Choice<V extends string>({ label, value, options, onChange }: { label: string; value: V; options: readonly { value: V; label: string }[]; onChange: (v: V) => void }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as V)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

/** Fit of the selected layer's picture in its box, in the edited format (an undoable layer edit). */
function FitRow({ item, sceneId }: { item: SceneItem; sceneId: string }) {
  const t = useT();
  const store = useLiveStore();
  const show = useLive((s) => s.show);
  const editor = useLive((s) => s.editor);
  const format = editedFormat(show, editor);
  const layout = layoutFor(item, format, show.formats);
  const set = (fit: FitMode) => editScenes(store, (x) => setItemLayout(x, sceneId, item.id, format.id, { ...layout, fit }));
  return (
    <Row label={t('live.sources.fit')}>
      <span className="live-segments" role="group" aria-label={t('live.sources.fit')}>
        {(['fit', 'fill', 'stretch'] as const).map((fit) => (
          <button key={fit} type="button" aria-pressed={layout.fit === fit} disabled={item.locked} onClick={() => set(fit)}>
            {t(`live.sources.fit.${fit}`)}
          </button>
        ))}
      </span>
    </Row>
  );
}

/** Pictures of the media library to click on, and an import button (`onImported`: the pictures picked in its dialog). */
function PicturePicker({
  chosen,
  label,
  onClick,
  onImported,
}: {
  chosen: ReadonlySet<string>;
  label: (name: string) => string;
  onClick: (id: string) => void;
  onImported: (ids: string[]) => void;
}) {
  const t = useT();
  const store = useLiveStore();
  const media = useLive((s) => s.media);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const pictures = (media?.items ?? []).filter((m) => m.kind === 'image');

  const importPictures = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await liveApi.mediaImport('image');
      if (r.failed.length > 0) setNote(t('live.sources.importFailed', { names: r.failed.map((f) => f.name).join(', ') }));
      await loadMedia(store);
      const ids = [...r.added, ...r.existing].filter((m) => m.kind === 'image').map((m) => m.id);
      if (ids.length > 0) onImported(ids);
    } catch (e) {
      setNote(liveErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="live-sources-picker">
      <span className="live-sources-caption">{t('live.sources.pictures')}</span>
      {pictures.length === 0 && media ? <p className="live-note">{t('live.sources.noPictures')}</p> : null}
      {pictures.length > 0 ? (
        <div className="live-sources-media">
          {pictures.map((m) => (
            <Thumb key={m.id} item={m} pressed={chosen.has(m.id)} label={label(m.name || m.id.slice(0, 12))} onClick={() => onClick(m.id)} />
          ))}
        </div>
      ) : null}
      <button type="button" className="live-sources-wide" disabled={busy} onClick={() => void importPictures()}>
        {busy ? t('live.sources.importing') : t('live.sources.import')}
      </button>
      {note ? (
        <p className="live-note" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}

function Thumb({ item, pressed, label, onClick }: { item: LiveMediaItem; pressed: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" className="live-sources-thumb" aria-pressed={pressed} aria-label={label} title={label} onClick={onClick}>
      {item.thumb ? <img src={liveMediaUrl(item.id, true)} alt="" loading="lazy" draggable={false} /> : <span>{(item.name || '?').slice(0, 2)}</span>}
    </button>
  );
}

// ---------------------------------------------------------------------------------------------
// Property views of this package's kinds.

function ImageProperties({ source, item, sceneId }: PropertiesProps<ImageSource>) {
  const t = useT();
  const store = useLiveStore();
  const media = useLive((s) => s.media);
  const picked = media?.items.find((m) => m.id === source.mediaId);
  return (
    <>
      <Row label={t('live.sources.picture')}>
        <span className="live-sources-value">{source.mediaId === null ? t('live.sources.noPicture') : picked ? picked.name : media ? t('live.sources.missing') : ''}</span>
      </Row>
      <FitRow item={item} sceneId={sceneId} />
      <PicturePicker
        chosen={new Set(source.mediaId ? [source.mediaId] : [])}
        label={(name) => t('live.sources.pick', { name })}
        onClick={(mediaId) => patchSource<ImageSource>(store, source.id, { mediaId })}
        onImported={(ids) => patchSource<ImageSource>(store, source.id, { mediaId: ids[0]! })}
      />
    </>
  );
}

function SlideshowProperties({ source, item, sceneId }: PropertiesProps<SlideshowSource>) {
  const t = useT();
  const store = useLiveStore();
  const runner = use(StepContext);
  const media = useLive((s) => s.media);
  const byId = new Map((media?.items ?? []).map((m) => [m.id, m]));
  const patch = (p: Partial<SlideshowSource>) => patchSource<SlideshowSource>(store, source.id, p);
  const setIds = (ids: string[]) => patch({ mediaIds: ids.slice(0, MAX_MEDIA_IDS) });
  const move = (i: number, d: number) => {
    const ids = source.mediaIds.slice();
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setIds(ids);
  };
  const nameOf = (id: string) => byId.get(id)?.name || id.slice(0, 12);
  return (
    <>
      <div className="live-sources-caption-row">
        <span className="live-sources-caption">{t('live.sources.slides', { n: source.mediaIds.length })}</span>
        <button type="button" aria-label={t('live.sources.prev')} title={t('live.sources.prev')} disabled={source.mediaIds.length < 2} onClick={() => runner?.step(source.id, -1)}>
          <ChevronLeft size={14} />
        </button>
        <button type="button" aria-label={t('live.sources.next')} title={t('live.sources.next')} disabled={source.mediaIds.length < 2} onClick={() => runner?.step(source.id, 1)}>
          <ChevronRight size={14} />
        </button>
      </div>
      {source.mediaIds.length === 0 ? <p className="live-note">{t('live.sources.noSlides')}</p> : null}
      {source.mediaIds.length > 0 ? (
        <ol className="live-sources-slides">
          {source.mediaIds.map((id, i) => {
            const m = byId.get(id);
            const name = nameOf(id);
            return (
              <li key={`${id}-${i}`} className={m ? undefined : 'is-missing'}>
                {m?.thumb ? <img src={liveMediaUrl(id, true)} alt="" loading="lazy" draggable={false} /> : <span className="live-sources-noimg" />}
                <span className="live-sources-name" title={m ? name : t('live.sources.missing')}>
                  {name}
                </span>
                <button type="button" aria-label={t('live.sources.slideUp', { name })} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp size={12} />
                </button>
                <button type="button" aria-label={t('live.sources.slideDown', { name })} disabled={i === source.mediaIds.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown size={12} />
                </button>
                <button type="button" aria-label={t('live.sources.slideRemove', { name })} onClick={() => setIds(source.mediaIds.filter((_, k) => k !== i))}>
                  <X size={12} />
                </button>
              </li>
            );
          })}
        </ol>
      ) : null}
      <Row label={t('live.sources.interval')}>
        <NumberField value={source.intervalS} min={1} max={3600} label={t('live.sources.interval')} onCommit={(v) => patch({ intervalS: v })} />
      </Row>
      <Choice
        label={t('live.sources.order')}
        value={source.order}
        options={(['sequence', 'shuffle'] as const).map((v) => ({ value: v, label: t(`live.sources.order.${v}`) }))}
        onChange={(order) => patch({ order })}
      />
      <Choice
        label={t('live.sources.transition')}
        value={source.transition}
        options={(['fade', 'cut'] as const).map((v) => ({ value: v, label: t(`live.sources.transition.${v}`) }))}
        onChange={(transition) => patch({ transition })}
      />
      {source.transition === 'fade' ? (
        <Row label={t('live.sources.transitionMs')}>
          <NumberField value={source.transitionMs} min={100} max={5000} step={100} label={t('live.sources.transitionMs')} onCommit={(v) => patch({ transitionMs: Math.round(v) })} />
        </Row>
      ) : null}
      <Row label={t('live.sources.loop')}>
        <input type="checkbox" aria-label={t('live.sources.loop')} checked={source.loop} onChange={(e) => patch({ loop: e.target.checked })} />
      </Row>
      <FitRow item={item} sceneId={sceneId} />
      <PicturePicker
        chosen={new Set(source.mediaIds)}
        label={(name) => t('live.sources.inSlideshow', { name })}
        onClick={(id) => setIds(source.mediaIds.includes(id) ? source.mediaIds.filter((x) => x !== id) : [...source.mediaIds, id])}
        onImported={(ids) => setIds([...source.mediaIds, ...ids.filter((id) => !source.mediaIds.includes(id))])}
      />
    </>
  );
}

type Fill = 'solid' | 'linear' | 'radial';

function ColourProperties({ source }: PropertiesProps<ColourSource>) {
  const t = useT();
  const store = useLiveStore();
  const patch = (p: Partial<ColourSource>) => patchSource<ColourSource>(store, source.id, p);
  const fill: Fill = source.colour2 === null ? 'solid' : source.shape;
  const setFill = (f: Fill) => (f === 'solid' ? patch({ colour2: null }) : patch({ colour2: source.colour2 ?? palettes.dark.background.toLowerCase(), shape: f }));
  const setStop = (i: number, p: Partial<ColourSource['stops'][number]>) => patch({ stops: source.stops.map((s, k) => (k === i ? { ...s, ...p } : s)) });
  return (
    <>
      <Choice label={t('live.sources.fill')} value={fill} options={(['solid', 'linear', 'radial'] as const).map((v) => ({ value: v, label: t(`live.sources.fill.${v}`) }))} onChange={setFill} />
      <Row label={fill === 'solid' ? t('live.sources.colour') : t('live.sources.colour1')}>
        <ColourField value={source.colour} label={fill === 'solid' ? t('live.sources.colour') : t('live.sources.colour1')} onChange={(colour) => patch({ colour })} />
      </Row>
      {source.colour2 !== null ? (
        <>
          <Row label={t('live.sources.colour2')}>
            <ColourField value={source.colour2} label={t('live.sources.colour2')} onChange={(colour2) => patch({ colour2 })} />
          </Row>
          {source.shape === 'linear' ? (
            <Row label={t('live.sources.angle')}>
              <input type="range" min={0} max={359} aria-label={t('live.sources.angle')} value={Math.round(source.angle)} onChange={(e) => patch({ angle: Number(e.target.value) })} />
              <NumberField value={source.angle} min={0} max={359} label={t('live.sources.angle')} onCommit={(angle) => patch({ angle })} />
            </Row>
          ) : null}
          <div className="live-sources-caption-row">
            <span className="live-sources-caption">{t('live.sources.stops')}</span>
            <button
              type="button"
              aria-label={t('live.sources.stopAdd')}
              title={t('live.sources.stopAdd')}
              disabled={source.stops.length >= MAX_COLOUR_STOPS}
              onClick={() => patch({ stops: [...source.stops, { colour: '#ffffff', at: 0.5 }] })}
            >
              <Plus size={14} />
            </button>
          </div>
          {source.stops.map((stop, i) => (
            <div className="live-prop live-sources-stop" key={i}>
              <ColourField value={stop.colour} label={`${t('live.sources.colour')} ${i + 1}`} onChange={(colour) => setStop(i, { colour })} />
              <input type="range" min={0} max={100} aria-label={t('live.sources.stopAt', { n: i + 1 })} value={Math.round(stop.at * 100)} onChange={(e) => setStop(i, { at: Number(e.target.value) / 100 })} />
              <button type="button" aria-label={t('live.sources.stopRemove', { n: i + 1 })} onClick={() => patch({ stops: source.stops.filter((_, k) => k !== i) })}>
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </>
      ) : null}
    </>
  );
}

const FONTS: readonly TextFont[] = ['display', 'text', 'small', 'hebrew', 'mono'];

function TextProperties({ source }: PropertiesProps<TextSource>) {
  const t = useT();
  const store = useLiveStore();
  const id = useId();
  const patch = (p: Partial<TextSource>) => patchSource<TextSource>(store, source.id, p);
  return (
    <>
      <label className="live-sources-caption" htmlFor={`${id}-text`}>
        {t('live.sources.text')}
      </label>
      <textarea id={`${id}-text`} className="live-sources-text" rows={3} maxLength={MAX_TEXT} value={source.text} onChange={(e) => patch({ text: e.target.value })} />
      <Choice label={t('live.sources.font')} value={source.font} options={FONTS.map((f) => ({ value: f, label: t(`live.sources.font.${f}`) }))} onChange={(font) => patch({ font })} />
      <Row label={t('live.sources.size')}>
        <NumberField value={source.size} min={8} max={400} label={t('live.sources.size')} onCommit={(size) => patch({ size })} />
        <label className="live-check">
          <input type="checkbox" checked={source.bold} onChange={(e) => patch({ bold: e.target.checked })} />
          {t('live.sources.bold')}
        </label>
      </Row>
      <Row label={t('live.sources.colour')}>
        <ColourField value={source.colour} label={t('live.sources.colour')} onChange={(colour) => patch({ colour })} />
      </Row>
      <Row label={t('live.sources.align')}>
        <span className="live-segments" role="group" aria-label={t('live.sources.align')}>
          {(['start', 'centre', 'end'] as const).map((align) => (
            <button key={align} type="button" aria-pressed={source.align === align} onClick={() => patch({ align })}>
              {t(`live.sources.align.${align}`)}
            </button>
          ))}
        </span>
      </Row>
      <Row label={t('live.sources.wrap')}>
        <input type="checkbox" aria-label={t('live.sources.wrap')} checked={source.wrap} disabled={source.ticker} onChange={(e) => patch({ wrap: e.target.checked })} />
      </Row>
      <OptionalColour value={source.background} label={t('live.sources.background')} fallback="#000000aa" onChange={(background) => patch({ background })} />
      <OptionalColour value={source.outline} label={t('live.sources.outline')} fallback="#000000" onChange={(outline) => patch({ outline })} />
      {source.outline !== null ? (
        <Row label={t('live.sources.outlineWidth')}>
          <NumberField value={source.outlineWidth} min={0} max={40} label={t('live.sources.outlineWidth')} onCommit={(outlineWidth) => patch({ outlineWidth })} />
        </Row>
      ) : null}
      <OptionalColour value={source.shadow} label={t('live.sources.shadow')} fallback="#00000099" onChange={(shadow) => patch({ shadow })} />
      <Row label={t('live.sources.ticker')}>
        <input type="checkbox" aria-label={t('live.sources.ticker')} checked={source.ticker} onChange={(e) => patch({ ticker: e.target.checked })} />
        {source.ticker ? <NumberField value={source.tickerSpeed} min={10} max={2000} step={10} label={t('live.sources.tickerSpeed')} onCommit={(tickerSpeed) => patch({ tickerSpeed })} /> : null}
      </Row>
      <CountdownRows source={source} patch={patch} />
    </>
  );
}

/** A countdown in the text (package N): `{time}` shows the time left. */
function CountdownRows({ source, patch }: { source: TextSource; patch: (p: Partial<TextSource>) => void }) {
  const t = useT();
  const cd = source.countdown;
  const set = (p: Partial<TextCountdown>) => cd && patch({ countdown: { ...cd, ...p } });
  const toggle = (on: boolean) =>
    patch(
      on
        ? { countdown: cd ?? { mode: 'duration', seconds: 300, at: '10:00' }, text: source.text.includes(COUNTDOWN_MARK) ? source.text : `${source.text}${source.text ? ' ' : ''}${COUNTDOWN_MARK}` }
        : { countdown: undefined },
    );
  return (
    <>
      <Row label={t('live.sources.countdown')}>
        <input type="checkbox" aria-label={t('live.sources.countdown')} checked={cd != null} onChange={(e) => toggle(e.target.checked)} />
      </Row>
      {cd ? (
        <>
          <Choice
            label={t('live.sources.countdownMode')}
            value={cd.mode}
            options={(['duration', 'until'] as const).map((v) => ({ value: v, label: t(`live.sources.countdownMode.${v}`) }))}
            onChange={(mode) => set({ mode })}
          />
          {cd.mode === 'duration' ? (
            <Row label={t('live.sources.countdownMinutes')}>
              <NumberField value={Math.round(cd.seconds / 6) / 10} min={0.5} max={MAX_COUNTDOWN_S / 60} step={0.5} label={t('live.sources.countdownMinutes')} onCommit={(m) => set({ seconds: Math.round(m * 60) })} />
            </Row>
          ) : (
            <Row label={t('live.sources.countdownAt')}>
              <input type="time" aria-label={t('live.sources.countdownAt')} value={cd.at} onChange={(e) => TIME_OF_DAY.test(e.target.value) && set({ at: e.target.value })} />
            </Row>
          )}
          <p className="live-sources-hint">{t('live.sources.countdownHint')}</p>
        </>
      ) : null}
    </>
  );
}

provideSourceProperties<ImageSource>('image', ImageProperties);
provideSourceProperties<SlideshowSource>('slideshow', SlideshowProperties);
provideSourceProperties<ColourSource>('colour', ColourProperties);
provideSourceProperties<TextSource>('text', TextProperties);
