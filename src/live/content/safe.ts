/**
 * Safe areas of the Live Studio (docs/livestream/PLAN.md §13.3, package S3): the one place that
 * says where text may sit in a canvas format, so nothing is cut off at the edges or hidden under
 * the buttons and captions of a vertical-video app. Used by the card slots of studio content
 * (`slots.ts`), the card painters and the default 9:16 lower third of the Bible layers
 * (`overlay.ts` `lowerThirdBox`).
 *
 * - **Title-safe** in every format: 5 % of the canvas's shorter side on each edge, the margin the
 *   lower third has always kept (`overlay.ts` `SAFE_MARGIN`).
 * - **Platform-safe** in portrait formats on top of it: without the parts the platforms' own UI
 *   covers (`PLATFORM_ZONES` of `scene/snap.ts`). Which platforms count follows the destinations
 *   routed to the format (package J); a format without such a destination, and every default that
 *   knows no destinations, keeps clear of all zones (their union, which is TikTok's today).
 *
 * The slide layouts of the Live Studio's portrait format use the same union in base pixels
 * (`PORTRAIT_COVERED` of `panels/slides/themes.ts`, package S2); `safe.test.ts` checks that both
 * agree. Pure: no DOM.
 */
import type { LivePreset } from '../../ipc/api';
import { PLATFORM_ZONES, type Insets, type PlatformZone } from '../scene/snap';
import type { Rect, Size } from '../scene/transform';

/** Title-safe margin per edge, in parts of the canvas's shorter side. */
export const TITLE_SAFE = 0.05;

/**
 * Platform zones a destination preset's app puts over a portrait picture. Instagram has no zone of
 * its own yet: its Reels UI (caption at the bottom, buttons on the right) is closest to TikTok's.
 */
const PRESET_ZONES: Partial<Record<LivePreset, PlatformZone['id']>> = {
  tiktok: 'tiktok',
  youtubeShorts: 'shorts',
  instagram: 'tiktok',
};

/** Every edge the covered insets of `zones` reach, the widest per edge (fractions of the frame). */
export function coveredInsets(zones: readonly PlatformZone[]): Insets {
  const out: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const z of zones) {
    out.top = Math.max(out.top, z.covered.top);
    out.right = Math.max(out.right, z.covered.right);
    out.bottom = Math.max(out.bottom, z.covered.bottom);
    out.left = Math.max(out.left, z.covered.left);
  }
  return out;
}

/** The union of every platform zone: the default when no destination says which apps watch. */
export const ALL_ZONES: readonly PlatformZone[] = PLATFORM_ZONES;

/** A destination as far as the safe area cares: its platform and the format it is routed to. */
export interface RoutedDestination {
  preset: LivePreset;
  output: string;
  enabled?: boolean;
}

/**
 * The platform zones that cover a format: none for landscape and square formats; for a portrait
 * format those of the platforms its enabled destinations stream to, or all zones when none of them
 * is a vertical-video app (or there are none).
 */
export function zonesFor(format: { id: string; base: Size }, destinations: readonly RoutedDestination[] = []): PlatformZone[] {
  if (format.base.h <= format.base.w) return [];
  const ids = new Set<PlatformZone['id']>();
  for (const d of destinations) {
    if (d.output !== format.id || d.enabled === false) continue;
    const zone = PRESET_ZONES[d.preset];
    if (zone) ids.add(zone);
  }
  const zones = PLATFORM_ZONES.filter((z) => ids.has(z.id));
  return zones.length > 0 ? zones : [...ALL_ZONES];
}

/** The default zones of a canvas size that knows no destinations: all of them in portrait, none else. */
export function defaultZones(base: Size): PlatformZone[] {
  return base.h > base.w ? [...ALL_ZONES] : [];
}

/** Edges kept clear, in pixels of a `base`-sized canvas. */
export interface EdgePixels {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Pixels the platform apps cover on each edge of a `base`-sized canvas, rounded up. */
export function zoneEdges(base: Size, zones: readonly PlatformZone[]): EdgePixels {
  const c = coveredInsets(zones);
  return { top: Math.ceil(c.top * base.h), right: Math.ceil(c.right * base.w), bottom: Math.ceil(c.bottom * base.h), left: Math.ceil(c.left * base.w) };
}

/**
 * Pixels kept clear on each edge of a `base`-sized canvas: the title-safe margin (rounded like the
 * lower third's), and the covered parts of `zones` rounded up to whole pixels.
 */
export function safeEdges(base: Size, zones: readonly PlatformZone[] = defaultZones(base)): EdgePixels {
  const title = Math.round(Math.min(base.w, base.h) * TITLE_SAFE);
  const z = zoneEdges(base, zones);
  return { top: Math.max(title, z.top), right: Math.max(title, z.right), bottom: Math.max(title, z.bottom), left: Math.max(title, z.left) };
}

/** The region text may use in a `base`-sized canvas, in its pixels. */
export function safeRect(base: Size, zones: readonly PlatformZone[] = defaultZones(base)): Rect {
  const e = safeEdges(base, zones);
  return { x: e.left, y: e.top, w: Math.max(1, base.w - e.left - e.right), h: Math.max(1, base.h - e.top - e.bottom) };
}

/**
 * Pixels of a box that lie in the parts of its canvas the platform apps cover, per edge of the box
 * (0 when clear). A card keeps its text out of them; its own padding keeps it title-safe.
 */
export function coveredInBox(box: Rect, canvas: Size, zones: readonly PlatformZone[]): EdgePixels {
  if (zones.length === 0) return { top: 0, right: 0, bottom: 0, left: 0 };
  const e = zoneEdges(canvas, zones);
  const clip = (v: number, size: number) => Math.max(0, Math.min(size, v));
  return {
    top: clip(e.top - box.y, box.h),
    right: clip(box.x + box.w - (canvas.w - e.right), box.w),
    bottom: clip(box.y + box.h - (canvas.h - e.bottom), box.h),
    left: clip(e.left - box.x, box.w),
  };
}

/** Whether rectangle `r` lies inside `outer` (pixels; a hair of rounding allowed). */
export function inside(r: Rect, outer: Rect, slack = 0.5): boolean {
  return r.x >= outer.x - slack && r.y >= outer.y - slack && r.x + r.w <= outer.x + outer.w + slack && r.y + r.h <= outer.y + outer.h + slack;
}
