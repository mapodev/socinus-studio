/**
 * Slots of studio content on air (docs/livestream/PLAN.md §13.3 "Take", package S3; pure): a take
 * puts an entry into a slot of the scene on air, a `card` source of the placement the entry wants.
 * A scene without such a slot gets one, laid out for every canvas format:
 *
 * - **lower third**: the Bible layers' band box (`overlay.ts` `lowerThirdBox`): title-safe in
 *   16:9, and in 9:16 above the captions and beside the buttons of the vertical-video apps;
 * - **side**: the right 40 % of the safe area in landscape and square formats; the lower part of
 *   the safe area in portrait ones;
 * - **full**: the whole canvas (the card painter keeps its text clear of covered parts).
 *
 * The safe area follows the platforms routed to each format (`safe.ts`). Layout edits to a slot are
 * ordinary item edits and stay in the show; saved layouts are never moved.
 */
import { lowerThirdBox } from '../overlay';
import { CARD_PLACEMENTS, layoutFor, MAX_ITEMS, MAX_SOURCES, type CanvasFormat, type CardPlacement, type CardSource, type ItemLayout, type LiveShow, type SceneItem, type Source, type VerseStyle } from '../scene/model';
import { fullCanvas } from '../scene/transform';
import { safeRect, zonesFor, type RoutedDestination } from './safe';

/** Width of a side slot in landscape and square formats, in parts of the canvas width. */
export const SIDE_WIDTH = 0.4;
/** Height of a side slot in portrait formats, in parts of the safe area's height. */
export const SIDE_PORTRAIT_HEIGHT = 0.55;

/**
 * The scene a take puts its slot into: the program scene, in studio mode too (a take goes on air at
 * once; the preview scene is the user's to edit). A scene switch to a scene without the slot takes
 * the card off (`run.ts`); the next take adds the slot there.
 */
export function slotSceneId(show: LiveShow): string {
  return show.programSceneId;
}

/** Natural box of a slot of `placement` in `format` (fractions of its canvas). */
export function slotLayout(placement: CardPlacement, format: Pick<CanvasFormat, 'id' | 'base'>, destinations: readonly RoutedDestination[] = []): ItemLayout {
  const zones = zonesFor(format, destinations);
  const base = format.base;
  if (placement === 'full') return { ...fullCanvas('fit'), hidden: false };
  if (placement === 'lowerThird') return { ...fullCanvas('fit'), ...lowerThirdBox(base, zones), hidden: false };
  const r = safeRect(base, zones);
  if (base.h > base.w) {
    const h = Math.round(r.h * SIDE_PORTRAIT_HEIGHT);
    return { ...fullCanvas('fit'), x: r.x / base.w, y: (r.y + r.h - h) / base.h, w: r.w / base.w, h: h / base.h, hidden: false };
  }
  const w = Math.min(r.w, base.w * SIDE_WIDTH);
  return { ...fullCanvas('fit'), x: (r.x + r.w - w) / base.w, y: r.y / base.h, w: w / base.w, h: r.h / base.h, hidden: false };
}

/** A card source with this placement. */
const isSlot = (placement: CardPlacement) => (s: Source): s is CardSource => s.kind === 'card' && s.placement === placement;

export interface SlotRequest {
  placement: CardPlacement;
  sceneId: string;
  /** Colourway of a new card source (the show's look). */
  style: VerseStyle;
  /** Name of a new card source ('' = the kind's translated name). */
  name: string;
  destinations: readonly RoutedDestination[];
  newId: () => string;
}

export interface Slot {
  /** The show with the slot (the same object when nothing had to change). */
  show: LiveShow;
  sourceId: string;
}

/**
 * The slot of a placement in a scene: its topmost visible card item of that placement, else its
 * topmost hidden one (shown again), else a new item of a card source of that placement the show
 * already has, else a new card source with its item, on top of the scene with a box of its own in
 * every format. Null when the scene is gone or full (`MAX_ITEMS`, `MAX_SOURCES`).
 */
export function ensureSlot(show: LiveShow, req: SlotRequest): Slot | null {
  const scene = show.scenes.find((s) => s.id === req.sceneId);
  if (!scene) return null;
  const slots = new Set(show.sources.filter(isSlot(req.placement)).map((s) => s.id));
  const items = scene.items.filter((i) => slots.has(i.sourceId));
  const visible = [...items].reverse().find((i) => i.visible);
  if (visible) return { show, sourceId: visible.sourceId };
  const hidden = items.at(-1);
  if (hidden) {
    const shown = { ...show, scenes: show.scenes.map((s) => (s === scene ? { ...s, items: s.items.map((i) => (i === hidden ? { ...i, visible: true } : i)) } : s)) };
    return { show: shown, sourceId: hidden.sourceId };
  }
  if (scene.items.length >= MAX_ITEMS) return null;
  const existing = show.sources.find(isSlot(req.placement));
  if (!existing && show.sources.length >= MAX_SOURCES) return null;
  const source: CardSource = existing ?? { id: req.newId(), kind: 'card', name: req.name, placement: req.placement, style: req.style };
  const layouts: Record<string, ItemLayout> = {};
  for (const f of show.formats) layouts[f.id] = slotLayout(req.placement, f, req.destinations);
  const item: SceneItem = { id: req.newId(), sourceId: source.id, name: '', visible: true, locked: false, opacity: 1, layouts };
  return {
    show: {
      ...show,
      sources: existing ? show.sources : [...show.sources, source],
      scenes: show.scenes.map((s) => (s === scene ? { ...s, items: [...s.items, item] } : s)),
    },
    sourceId: source.id,
  };
}

/**
 * `show` with a card source moved to another placement: its unlocked items get the natural box of
 * the new placement in every format (a band box would squash a full card); hidden stays hidden.
 */
export function switchCardPlacement(show: LiveShow, sourceId: string, placement: CardPlacement, destinations: readonly RoutedDestination[] = []): LiveShow {
  const source = show.sources.find((s) => s.id === sourceId);
  if (!source || source.kind !== 'card' || source.placement === placement || !CARD_PLACEMENTS.includes(placement)) return show;
  const relaid = (item: SceneItem): SceneItem => {
    if (item.sourceId !== sourceId || item.locked) return item;
    const layouts: Record<string, ItemLayout> = { ...item.layouts };
    for (const f of show.formats) layouts[f.id] = { ...slotLayout(placement, f, destinations), hidden: layoutFor(item, f, show.formats).hidden };
    return { ...item, layouts };
  };
  return {
    ...show,
    sources: show.sources.map((s) => (s.id === sourceId ? { ...source, placement } : s)),
    scenes: show.scenes.map((sc) => (sc.items.some((i) => i.sourceId === sourceId) ? { ...sc, items: sc.items.map(relaid) } : sc)),
  };
}

/** `show` with every verse, quiz and card source in one colourway ("Apply to all layers"). */
export function applyStyleToAll(show: LiveShow, style: VerseStyle): LiveShow {
  let changed = false;
  const sources = show.sources.map((s) => {
    if ((s.kind === 'verse' || s.kind === 'quiz' || s.kind === 'card') && s.style !== style) {
      changed = true;
      return { ...s, style };
    }
    return s;
  });
  return changed ? { ...show, sources } : show;
}
