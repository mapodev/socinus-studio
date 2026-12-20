/**
 * New picture sources and their first layout (1.0.0 package D; pure). A new item lands on top of
 * its scene, except a colour, which is meant as a background and lands at the bottom.
 */
import { palettes } from '../../theme/colors';
import { lowerThirdBox } from '../overlay';
import { MAX_ITEMS, MAX_SOURCES, newId, type CanvasFormat, type ItemLayout, type LiveShow, type SceneItem, type Source, type SourceKind } from '../scene/model';
import { fullCanvas } from '../scene/transform';
import { slotLayout } from '../content/slots';
import { LINE_HEIGHT, PADDING } from './text';

/** The kinds this package adds through the "Add source" menu. */
export const PICTURE_KINDS = ['image', 'slideshow', 'colour', 'text'] as const satisfies readonly SourceKind[];
export type PictureKind = (typeof PICTURE_KINDS)[number];

/** A new source of `kind` with its defaults; `text` is the placeholder of a new text source. */
export function newPictureSource(kind: PictureKind, id: string, name: string, text: string): Source {
  switch (kind) {
    case 'image':
      return { id, kind, name, mediaId: null };
    case 'slideshow':
      return { id, kind, name, mediaIds: [], intervalS: 8, loop: true, order: 'sequence', transition: 'fade', transitionMs: 700 };
    case 'colour':
      return { id, kind, name, colour: palettes.light.accent.toLowerCase(), colour2: null, angle: 180, shape: 'linear', stops: [] };
    case 'text':
      return {
        id,
        kind,
        name,
        text,
        font: 'display',
        colour: '#ffffff',
        background: null,
        align: 'centre',
        size: 64,
        bold: true,
        outline: null,
        outlineWidth: 4,
        shadow: '#00000099',
        wrap: true,
        ticker: false,
        tickerSpeed: 150,
      };
  }
}

/**
 * First layout of a new item in `format`: pictures and colours fill the canvas (pictures fitted,
 * colours stretched); a text gets a band across the middle, as high as one line of its size; a
 * verse lower third (package E) the title-safe band at the bottom.
 */
export function firstLayout(source: Source, format: CanvasFormat): ItemLayout {
  if (source.kind === 'verse' && source.layout === 'lowerThird') return { ...fullCanvas('fit'), ...lowerThirdBox(format.base), hidden: false };
  if (source.kind === 'card') return slotLayout(source.placement, format);
  if (source.kind === 'text') {
    const h = Math.min(1, (source.size * (LINE_HEIGHT + 2 * PADDING)) / format.base.h);
    return { ...fullCanvas('fit'), x: 0.1, w: 0.8, y: (1 - h) / 2, h, hidden: false };
  }
  return { ...fullCanvas(source.kind === 'colour' ? 'stretch' : 'fit'), hidden: false };
}

/** Name of the n-th source of a kind: '' for the first (the kind's own name), then "<kind> 2" … */
export function nextName(show: LiveShow, kind: SourceKind, kindLabel: string): string {
  const n = show.sources.filter((s) => s.kind === kind).length;
  return n === 0 ? '' : `${kindLabel} ${n + 1}`;
}

/** Whether a scene takes one more item, and the show one more source (`fresh`). */
export function canAdd(show: LiveShow, sceneId: string, fresh: boolean): boolean {
  const scene = show.scenes.find((s) => s.id === sceneId);
  return !!scene && scene.items.length < MAX_ITEMS && (!fresh || show.sources.length < MAX_SOURCES);
}

/**
 * `show` with an item of `source` added to a scene, laid out in `format` (`source` new: it joins
 * the show's sources; else it must be one of them). Unchanged when the scene or a limit says no.
 */
export function addSourceItem(show: LiveShow, sceneId: string, source: Source, format: CanvasFormat, itemId: string = newId()): LiveShow {
  const fresh = !show.sources.some((s) => s.id === source.id);
  if (!canAdd(show, sceneId, fresh)) return show;
  // A verse lower third gets its own band in every format: one derived from 16:9 would be a thin strip in 9:16.
  // A slide fills the canvas of every format: its painter lays the slide out for each (package S5).
  const formats = (source.kind === 'verse' && source.layout === 'lowerThird') || source.kind === 'card' || source.kind === 'slide' ? show.formats : [format];
  const layouts = Object.fromEntries(formats.map((f) => [f.id, firstLayout(source, f)]));
  const item: SceneItem = { id: itemId, sourceId: source.id, name: '', visible: true, locked: false, opacity: 1, layouts };
  const bottom = source.kind === 'colour';
  return {
    ...show,
    sources: fresh ? [...show.sources, source] : show.sources,
    scenes: show.scenes.map((s) => (s.id === sceneId ? { ...s, items: bottom ? [item, ...s.items] : [...s.items, item] } : s)),
  };
}

/** Sources of the show not in the scene yet (for "Add existing"). */
export function sourcesNotIn(show: LiveShow, sceneId: string): Source[] {
  const used = new Set(show.scenes.find((s) => s.id === sceneId)?.items.map((i) => i.sourceId) ?? []);
  return show.sources.filter((s) => !used.has(s.id));
}
