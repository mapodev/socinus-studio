/**
 * Hit testing of the Live Studio canvas editor (pure, unit-tested): which item is under the
 * pointer and which handle of the selected item. Canvas pixels of the format being edited; the
 * editor passes radii and offsets already divided by the preview scale.
 */
import { layoutFor, isDrawn, type CanvasFormat, type Scene, type SceneItem } from './model';
import { boxOf, centreOf, containsPoint, cornersOf, rotatePoint, type Point, type Rect } from './transform';

/** Resize handles (corners and edge midpoints) and the rotation handle above the top edge. */
export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate';
export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'rotate'];

/** An item's box on the canvas of one format. */
export interface ItemBox {
  item: SceneItem;
  rect: Rect;
  rotation: number;
  /** Visible in this format (item visible, layout not hidden, opacity > 0). */
  drawn: boolean;
}

/** Boxes of all items of `scene` in `format`, bottom first. */
export function sceneBoxes(scene: Scene, format: CanvasFormat, formats: readonly CanvasFormat[]): ItemBox[] {
  return scene.items.map((item) => {
    const layout = layoutFor(item, format, formats);
    return { item, rect: boxOf(layout, format.base), rotation: layout.rotation, drawn: isDrawn(item, layout) };
  });
}

/** The topmost visible, unlocked item whose (rotated) box contains `p`, or null. */
export function hitItem(scene: Scene, format: CanvasFormat, formats: readonly CanvasFormat[], p: Point): SceneItem | null {
  const boxes = sceneBoxes(scene, format, formats);
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i]!;
    if (b.drawn && !b.item.locked && containsPoint(b.rect, b.rotation, p)) return b.item;
  }
  return null;
}

/** Handle positions of a rotated box; the rotation handle sits `rotateOffset` above the top edge. */
export function handlePoints(r: Rect, rotation: number, rotateOffset: number): Record<Handle, Point> {
  const [nw, ne, se, sw] = cornersOf(r, rotation);
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  return {
    nw,
    n: mid(nw, ne),
    ne,
    e: mid(ne, se),
    se,
    s: mid(se, sw),
    sw,
    w: mid(sw, nw),
    rotate: rotatePoint({ x: r.x + r.w / 2, y: r.y - rotateOffset }, centreOf(r), rotation),
  };
}

/**
 * The handle within `radius` of `p` (the nearest one; corners win over edges at equal distance
 * because they come first), or null.
 */
export function hitHandle(r: Rect, rotation: number, p: Point, radius: number, rotateOffset: number): Handle | null {
  const points = handlePoints(r, rotation, rotateOffset);
  let best: Handle | null = null;
  let bestDist = radius;
  for (const h of ['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w', 'rotate'] as const) {
    const q = points[h];
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d <= bestDist && (best === null || d < bestDist)) {
      best = h;
      bestDist = d;
    }
  }
  return best;
}
