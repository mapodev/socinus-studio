/**
 * Pure logic of the study views (V040 features 7–10): word differences between columns, the
 * "which source does the NT follow" estimate, column order of the harmonies, the curated
 * Christological differences of the synopsis, the map projection and zoom.
 */
import type { HarmonyId, SectionRef } from '../../ipc/openviews';

// -------------------------------------------------------------------------------------------------
// Words
// -------------------------------------------------------------------------------------------------

/** Comparison key of a word: no accents, breathings or Hebrew points, lower case, final sigma = σ. */
export function wordKey(word: string): string {
  return word
    .normalize('NFD')
    .replace(/[̀-֑ͯ-ׇ]/g, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export interface Token {
  text: string;
  /** Comparison key; empty for spaces and punctuation. */
  key: string;
}

/** Splits a verse into words and the text between them (joined back, the tokens give the text). */
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.replace(/¶/g, '').matchAll(/([\p{L}\p{M}\p{N}'’]+)|([^\p{L}\p{M}\p{N}'’]+)/gu)) {
    const t = m[0];
    out.push({ text: t, key: m[1] ? wordKey(t) : '' });
  }
  return out;
}

/** Stem used to compare inflected forms (first five letters). */
export const stem = (key: string): string => key.slice(0, 5);

/**
 * For each column the stems found in no other column. Columns without words are ignored (an empty
 * column does not make every word of the others "unique").
 */
export function uniqueStems(columns: readonly (readonly Token[])[]): Set<string>[] {
  const sets = columns.map((c) => new Set(c.filter((t) => t.key).map((t) => stem(t.key))));
  return sets.map((own, i) => {
    const others = sets.filter((s, j) => j !== i && s.size > 0);
    if (others.length === 0) return new Set<string>();
    return new Set([...own].filter((s) => !others.some((o) => o.has(s))));
  });
}

/** Share of the NT word stems that occur in the LXX passage (0–1; 0 without words). */
export function agreement(nt: readonly Token[], lxx: readonly Token[]): number {
  const words = nt.filter((t) => t.key).map((t) => stem(t.key));
  if (words.length === 0) return 0;
  const pool = new Set(lxx.filter((t) => t.key).map((t) => stem(t.key)));
  if (pool.size === 0) return 0;
  return words.filter((w) => pool.has(w)).length / words.length;
}

export type Verdict = 'close' | 'partly' | 'differs' | 'unknown';

/** Thresholds of the estimate (shown as such, never as a finding). */
export function verdict(share: number, hasBoth: boolean): Verdict {
  if (!hasBoth) return 'unknown';
  if (share >= 0.6) return 'close';
  if (share >= 0.35) return 'partly';
  return 'differs';
}

// -------------------------------------------------------------------------------------------------
// Harmonies
// -------------------------------------------------------------------------------------------------

export const HARMONY_COLUMNS: Record<HarmonyId, readonly string[]> = {
  'robertson-harmony': ['mt', 'mk', 'lk', 'jn', 'other'],
  'crockett-harmony': ['samkgs', 'chr', 'other'],
};

/** The columns of a section that have references, in the harmony's order, each with its ranges. */
export function sectionColumns(harmony: HarmonyId, refs: readonly SectionRef[]): { col: string; ranges: [number, number][] }[] {
  return HARMONY_COLUMNS[harmony]
    .map((col) => ({ col, ranges: refs.filter((r) => r.col === col).map((r) => [r.from, r.to] as [number, number]) }))
    .filter((c) => c.ranges.length > 0);
}

/** A section's references contain `canon`. */
export function sectionHas(refs: readonly SectionRef[], canon: number): boolean {
  return refs.some((r) => r.from <= canon && canon <= r.to);
}

export interface ChristologicalNote {
  /** Verse the note hangs on; the sections containing it are marked. */
  anchor: number;
  /** Verses to emphasise in the columns. */
  verses: number[];
  note: Record<'de' | 'en' | 'pl', string>;
}

/**
 * Christologically significant differences between the Gospels (FEATURES N05 line of the dispute
 * dossiers): the wording of the parallels as the editions print it, no verdict on sources.
 */
export const CHRISTOLOGICAL: readonly ChristologicalNote[] = [
  {
    anchor: 41_010_018,
    verses: [41_010_018, 42_018_019, 40_019_017],
    note: {
      de: 'Mk 10,18 und Lk 18,19: „Was nennst du mich gut? Niemand ist gut als Gott allein.“ Mt 19,17 (kritischer Text): „Was fragst du mich nach dem Guten?“',
      en: 'Mark 10:18 and Luke 18:19: “Why do you call me good? No one is good but God alone.” Matt 19:17 (critical text): “Why do you ask me about what is good?”',
      pl: 'Mk 10,18 i Łk 18,19: „Czemu nazywasz mnie dobrym? Nikt nie jest dobry, tylko sam Bóg.” Mt 19,17 (tekst krytyczny): „Czemu pytasz mnie o dobro?”',
    },
  },
  {
    anchor: 41_013_032,
    verses: [41_013_032, 40_024_036],
    note: {
      de: 'Mk 13,32: Den Tag kennt „auch der Sohn nicht, nur der Vater“. Mt 24,36 hat „auch der Sohn nicht“ im kritischen Text, nicht im Textus Receptus.',
      en: 'Mark 13:32: of the day “not even the Son” knows, “but the Father”. Matt 24:36 has “nor the Son” in the critical text, not in the Textus Receptus.',
      pl: 'Mk 13,32: dnia nie zna „ani Syn, tylko Ojciec”. Mt 24,36 ma „ani Syn” w tekście krytycznym, nie w Textus Receptus.',
    },
  },
  {
    anchor: 41_006_005,
    verses: [41_006_005, 40_013_058],
    note: {
      de: 'Mk 6,5: Er „konnte dort keine Machttat tun“. Mt 13,58: Er „tat dort nicht viele Machttaten“.',
      en: 'Mark 6:5: he “could do no mighty work there”. Matt 13:58: he “did not do many mighty works there”.',
      pl: 'Mk 6,5: „nie mógł tam zdziałać żadnego cudu”. Mt 13,58: „nie zdziałał tam wielu cudów”.',
    },
  },
  {
    anchor: 41_010_040,
    verses: [41_010_040, 40_020_023],
    note: {
      de: 'Mk 10,40 und Mt 20,23: Die Plätze zur Rechten und Linken zu geben, steht nicht bei Jesus; Matthäus fügt hinzu: „von meinem Vater“.',
      en: 'Mark 10:40 and Matt 20:23: the seats at the right and left are not Jesus’ to give; Matthew adds “by my Father”.',
      pl: 'Mk 10,40 i Mt 20,23: nie do Jezusa należy dać miejsca po prawicy i lewicy; Mateusz dodaje: „przez mojego Ojca”.',
    },
  },
  {
    anchor: 41_015_034,
    verses: [41_015_034, 40_027_046],
    note: {
      de: 'Mk 15,34 und Mt 27,46: „Mein Gott, mein Gott, warum hast du mich verlassen?“ (Ps 22,2). Lukas und Johannes überliefern den Ruf nicht.',
      en: 'Mark 15:34 and Matt 27:46: “My God, my God, why have you forsaken me?” (Ps 22:1). Luke and John do not record the cry.',
      pl: 'Mk 15,34 i Mt 27,46: „Boże mój, Boże mój, czemuś mnie opuścił?” (Ps 22,2). Łukasz i Jan nie podają tego wołania.',
    },
  },
];

/** The curated note of a section, if one of its references holds a note's anchor. */
export function christologicalNote(refs: readonly SectionRef[]): ChristologicalNote | null {
  return CHRISTOLOGICAL.find((n) => sectionHas(refs, n.anchor)) ?? null;
}

// -------------------------------------------------------------------------------------------------
// Map
// -------------------------------------------------------------------------------------------------

/** Horizontal scale of the projection: equirectangular with the parallel of the Holy Land true. */
export const LON_SCALE = Math.cos((33 * Math.PI) / 180);
/** Region of the base map (lon/lat): Europe, all of Africa and Asia to India (same as `scripts/open-data/convert/atlas.py`). */
export const BBOX = { west: -20, south: -36, east: 100, north: 66 } as const;

export interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function project(lon: number, lat: number): [number, number] {
  return [lon * LON_SCALE, -lat];
}

export const FULL_VIEW: View = { x: BBOX.west * LON_SCALE, y: -BBOX.north, w: (BBOX.east - BBOX.west) * LON_SCALE, h: BBOX.north - BBOX.south };
/** The Holy Land (start view). */
export const LEVANT_VIEW: View = fitPoints([project(33.6, 29.3), project(37.2, 33.9)], 0.04, 1.4);

/** View fitting the points with a margin (share of the size), at least `minSize` wide and high. */
export function fitPoints(points: readonly [number, number][], margin = 0.15, minSize = 1.2): View {
  if (points.length === 0) return FULL_VIEW;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  /** Start and size of one axis with the margin. */
  const grow = (a: number, b: number) => {
    const size = Math.max(b - a, minSize) * (1 + 2 * margin);
    return [(a + b) / 2 - size / 2, size] as const;
  };
  const [x, w] = grow(Math.min(...xs), Math.max(...xs));
  const [y, h] = grow(Math.min(...ys), Math.max(...ys));
  return { x, y, w, h };
}

/** Keeps the view's aspect equal to the element's (the larger side grows). */
export function fitAspect(v: View, width: number, height: number): View {
  if (width <= 0 || height <= 0) return v;
  const want = width / height;
  if (v.w / v.h > want) {
    const h = v.w / want;
    return { ...v, y: v.y - (h - v.h) / 2, h };
  }
  const w = v.h * want;
  return { ...v, x: v.x - (w - v.w) / 2, w };
}

/** Zooms by `factor` (< 1 zooms in) around the point (fx, fy) given as fractions of the view. */
export function zoomView(v: View, factor: number, fx = 0.5, fy = 0.5): View {
  const w = Math.min(Math.max(v.w * factor, 0.15), FULL_VIEW.w * 1.5);
  const h = (v.h * w) / v.w;
  return { x: v.x + (v.w - w) * fx, y: v.y + (v.h - h) * fy, w, h };
}

export function panView(v: View, dx: number, dy: number): View {
  return { ...v, x: v.x + dx, y: v.y + dy };
}

/** Labels shown at a zoom: wide views only the places with many verses. */
export function labelThreshold(viewWidth: number): number {
  if (viewWidth > 30) return Infinity;
  if (viewWidth > 12) return 200;
  if (viewWidth > 5) return 80;
  if (viewWidth > 2.5) return 25;
  if (viewWidth > 1.2) return 8;
  return 1;
}

export interface LabelCandidate<K extends string = string> {
  id: string;
  text: string;
  /** Projected point of the place. */
  at: [number, number];
  /** Higher ranks are placed first. */
  rank: number;
  kind: K;
}

export interface PlacedLabel<K extends string = string> {
  id: string;
  text: string;
  x: number;
  y: number;
  kind: K;
}

/** Most labels the map draws at once. */
const MAX_LABELS = 160;

/**
 * Greedy label placement: by rank, each label to the right of its point, skipped where it would
 * overlap one already placed (box estimated from the text length; `offset` and `size` in map units).
 */
export function placeLabels<K extends string>(candidates: readonly LabelCandidate<K>[], offset: number, size: number): PlacedLabel<K>[] {
  const boxes: [number, number, number, number][] = [];
  const out: PlacedLabel<K>[] = [];
  for (const c of [...candidates].sort((a, b) => b.rank - a.rank)) {
    if (out.length >= MAX_LABELS) break;
    const x = c.at[0] + offset;
    const top = c.at[1] - size * 0.65;
    const box: [number, number, number, number] = [x, top, x + c.text.length * size * 0.56, top + size * 1.1];
    if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
    boxes.push(box);
    out.push({ id: c.id, text: c.text, x, y: c.at[1] + size * 0.35, kind: c.kind });
  }
  return out;
}
