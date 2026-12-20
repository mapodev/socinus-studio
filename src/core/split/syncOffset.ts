/**
 * Offset computation of the split view (ADR 0012 point 5; port of Socinus Bible
 * `reader/split/syncOffset.ts`): where a following pane scrolls when the leading one stands where it
 * stands. Pure; the coupler (`coupler.ts`) passes the geometry of both panes in.
 *
 * **Coordinates:** every y is a scroll offset of the pane (its `scrollTop` space): 0 is the top of the
 * scrolled content, a verse's `y` is the top of its first line in that space. Headings above a verse
 * lie between it and the previous verse.
 *
 * - `anchorOf`: the verse at the top edge of the view and the fraction of it already scrolled past.
 * - `followerOffset` (while scrolling, once per frame): between anchors k and k+1 (tops L_k, L_k+1 in
 *   the leader, F_k, F_k+1 in the follower) linearly `y_f = F_k + (y_l − L_k) / (L_k+1 − L_k) ·
 *   (F_k+1 − F_k)`. Verses without a counterpart thus pass on one side while the other side stands
 *   still or passes its own extra verses. Outside the anchored range both panes move one to one: above
 *   the first anchor (its chapter title stays level with the leader's), and below the last anchored
 *   verse (which itself maps its height onto the counterpart's). A pane with continuous scroll may hold
 *   a neighbour chapter the other pane has not loaded; it must neither race through it nor stretch it
 *   onto the other pane's start or end (that pulled a follower chapter after chapter towards the start
 *   of its book). Without any anchor there is no target: the follower holds still (nothing it shows
 *   is comparable, e.g. while its own chapter is still being loaded).
 * - `settleTarget` (at rest, once): verse-exact. When the top verse of the leader is an anchor, its
 *   counterpart becomes the follower's top verse, scrolled in by the same fraction. Otherwise the verse
 *   interpolated between the neighbouring anchors by verse index applies.
 * - `restOffset`: the target at rest, `settleTarget` inside the anchored range, else `followerOffset`.
 * - Clamping: no target lies above 0 or below the follower's largest offset.
 */
import type { SyncPoints } from './syncPoints';

/** Place of a verse in its pane (scroll coordinates). */
export interface ItemLayout {
  y: number;
  height: number;
}

/** What the computation needs of a pane. */
export interface ListGeometry {
  /** Number of verses (rows) of the pane. */
  count: number;
  /** Place of verse `index` for every index in [0, count). */
  layoutOf: (index: number) => ItemLayout;
  /** Largest scroll offset (content height − view height, not below 0). Absent: bottom of the last verse. */
  maxOffset?: number;
}

/** Verse at the top edge of the view and how far it is scrolled past already (0 ≤ fraction ≤ 1). */
export interface Anchor {
  index: number;
  fraction: number;
}

/** Anchors seen from the leading pane: `lead[k]` ↔ `follow[k]`, both strictly increasing. */
export interface OrientedPoints {
  lead: Int32Array;
  follow: Int32Array;
}

/** Target of a following pane while scrolling. */
export interface FollowTarget {
  offset: number;
  /** Verse in which `offset` lies, and the distance from its top. */
  index: number;
  viewOffset: number;
}

/** Target of a following pane at rest. */
export interface SettleTarget {
  /** Top verse of the follower and the distance from its top. */
  index: number;
  viewOffset: number;
  /** The same as a scroll offset. */
  offset: number;
  /** The leader's top verse is an anchor; `index` is its counterpart. */
  counterpart: boolean;
}

/** `points` seen from the side that leads (`a` = first list given to `buildSyncPoints`). */
export function orientPoints(points: SyncPoints, leader: 'a' | 'b'): OrientedPoints {
  return leader === 'a' ? { lead: points.a, follow: points.b } : { lead: points.b, follow: points.a };
}

/** Bottom of the last verse (0 for an empty list). */
export function contentEnd(list: ListGeometry): number {
  if (list.count === 0) return 0;
  const last = list.layoutOf(list.count - 1);
  return last.y + last.height;
}

/** Largest allowed offset of the list (`maxOffset`, else the bottom of the last verse), never below 0. */
export function maxOffsetOf(list: ListGeometry): number {
  return Math.max(0, list.maxOffset ?? contentEnd(list));
}

/** Clamps an offset to [0, `maxOffsetOf(list)`]. */
export function clampOffset(offset: number, list: ListGeometry): number {
  if (!Number.isFinite(offset) || offset <= 0) return 0;
  return Math.min(offset, maxOffsetOf(list));
}

/**
 * The verse at offset `y` and the fraction of it above `y` (binary search over the tops). Above the
 * first verse: the first with 0; below the last: the last with 1. Null for an empty list.
 */
export function anchorOf(y: number, list: ListGeometry): Anchor | null {
  if (list.count === 0) return null;
  if (!(y > list.layoutOf(0).y)) return { index: 0, fraction: 0 };
  // Last verse whose top is ≤ y.
  let low = 0;
  let high = list.count - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (list.layoutOf(middle).y <= y) low = middle;
    else high = middle - 1;
  }
  const layout = list.layoutOf(low);
  const fraction = layout.height > 0 ? (y - layout.y) / layout.height : 0;
  return { index: low, fraction: Math.min(1, Math.max(0, fraction)) };
}

/** Largest k with `values(k) ≤ target` in an increasing sequence of length `length`, else −1. */
function lastAtOrBelow(length: number, values: (k: number) => number, target: number): number {
  let low = 0;
  let high = length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (values(middle) <= target) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

/**
 * Offset of the following pane for offset `leadY` of the leading one: linear between the anchors (head
 * of this file), clamped to the follower's ends. Null when a list is empty or the pair has no anchor.
 */
export function followerOffset(leadY: number, points: OrientedPoints, leader: ListGeometry, follower: ListGeometry): FollowTarget | null {
  const total = points.lead.length;
  if (leader.count === 0 || follower.count === 0 || total === 0) return null;
  const y = Math.min(Math.max(Number.isFinite(leadY) ? leadY : 0, 0), contentEnd(leader));
  const lead = (k: number) => leader.layoutOf(points.lead[k] ?? 0);
  const follow = (k: number) => follower.layoutOf(points.follow[k] ?? 0);
  const k = lastAtOrBelow(total, (i) => lead(i).y, y);
  let raw: number;
  if (k < 0) {
    // Above the first anchor: one to one (chapter titles level).
    raw = follow(0).y - (lead(0).y - y);
  } else if (k + 1 < total) {
    const a = lead(k).y;
    const b = lead(k + 1).y;
    const fa = follow(k).y;
    raw = b > a ? fa + ((y - a) / (b - a)) * (follow(k + 1).y - fa) : fa;
  } else {
    // The last anchored verse maps onto its counterpart, below it one to one (a verse without height
    // of its own: one to one from the counterpart's top).
    const l = lead(k);
    const f = follow(k);
    if (l.height <= 0) raw = f.y + (y - l.y);
    else raw = y <= l.y + l.height ? f.y + ((y - l.y) / l.height) * f.height : f.y + f.height + (y - l.y - l.height);
  }
  const offset = clampOffset(raw, follower);
  const anchor = anchorOf(offset, follower) ?? { index: 0, fraction: 0 };
  return { offset, index: anchor.index, viewOffset: offset - follower.layoutOf(anchor.index).y };
}

/**
 * Target of the following pane at rest for the leader's anchor (head of this file): counterpart of the
 * top verse with the same fraction, else the verse interpolated by verse index; clamped. Null when a
 * list is empty.
 */
export function settleTarget(anchor: Anchor, points: OrientedPoints, leader: Pick<ListGeometry, 'count'>, follower: ListGeometry): SettleTarget | null {
  if (follower.count === 0 || leader.count === 0) return null;
  const fraction = Math.min(1, Math.max(0, anchor.fraction));
  const leadIndex = Math.min(leader.count - 1, Math.max(0, anchor.index));
  const total = points.lead.length;
  const k = lastAtOrBelow(total, (index) => points.lead[index] ?? 0, leadIndex);

  let index: number;
  let within: number;
  const counterpart = k >= 0 && points.lead[k] === leadIndex;
  if (counterpart) {
    index = points.follow[k] ?? 0;
    within = fraction;
  } else {
    // Virtual anchors: start (0 ↔ 0) and one past the end (length ↔ length).
    const startLead = k >= 0 ? (points.lead[k] ?? 0) : 0;
    const startFollow = k >= 0 ? (points.follow[k] ?? 0) : 0;
    const nextLead = k + 1 < total ? (points.lead[k + 1] ?? 0) : leader.count;
    const nextFollow = k + 1 < total ? (points.follow[k + 1] ?? 0) : follower.count;
    const span = nextLead - startLead;
    const position = span > 0 ? startFollow + ((leadIndex + fraction - startLead) / span) * (nextFollow - startFollow) : startFollow;
    index = Math.min(follower.count - 1, Math.max(0, Math.floor(position)));
    within = Math.min(1, Math.max(0, position - index));
  }
  index = Math.min(follower.count - 1, Math.max(0, index));
  const layout = follower.layoutOf(index);
  const offset = clampOffset(layout.y + within * layout.height, follower);
  return { index, viewOffset: offset - layout.y, offset, counterpart };
}

/** Geometry from arrays of tops and heights (the DOM measurement of a pane hands these over). */
export function arrayGeometry(tops: ArrayLike<number>, heights: ArrayLike<number>, maxOffset?: number): ListGeometry {
  const count = Math.min(tops.length, heights.length);
  return {
    count,
    layoutOf: (i) => ({ y: tops[i] ?? 0, height: heights[i] ?? 0 }),
    ...(maxOffset === undefined ? {} : { maxOffset }),
  };
}

/**
 * Where a follower comes to rest for the leader's offset `leadY`: verse-exact (`settleTarget`) while
 * the leader's top verse lies inside the anchored range, else the linear target (`followerOffset`,
 * one to one there): above the first verse, in a neighbour chapter the follower has not loaded.
 */
export function restOffset(leadY: number, points: OrientedPoints, leader: ListGeometry, follower: ListGeometry): number | null {
  const anchor = anchorOf(leadY, leader);
  if (!anchor || follower.count === 0) return null;
  const total = points.lead.length;
  const inside = total > 0 && leadY >= leader.layoutOf(0).y && anchor.index >= (points.lead[0] ?? 0) && anchor.index <= (points.lead[total - 1] ?? -1);
  const target = inside ? settleTarget(anchor, points, leader, follower) : followerOffset(leadY, points, leader, follower);
  return target?.offset ?? null;
}
