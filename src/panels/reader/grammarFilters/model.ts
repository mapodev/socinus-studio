/**
 * Grammar filters of the reader (FEATURES B10 "grammar search hits as a visual filter"): up to
 * [`MAX_FILTERS`] structured grammar queries (presets, the grammar search's text form, or saved
 * grammar searches) whose hits in the chapter on screen are highlighted, each in its own slot
 * (colour + line style, `filters.css`). The list lives in the reader panel's parameters
 * (`grammarFilters`), so it is saved per panel with the workspace layout. Pure functions.
 */
import type { GrammarBasis, GrammarQueryDto, GrammarTestament } from '../../../ipc/grammar';
import type { ChapterHits } from '../../../ipc/grammar';
import type { SavedGrammar } from '../../../ipc/searches';
import { sanitizeGrammar } from '../../search/saved/model';
import { toDto } from '../../search/grammar/model';

/** At most four filters at once: four colours stay apart; more would be noise. */
export const MAX_FILTERS = 4;

export type GfPresetId = 'aoristParticiple' | 'subjunctive' | 'imperative' | 'infinitive' | 'articleTheos' | 'wayyiqtol' | 'otImperative' | 'otParticiple' | 'yhwh';

/** Preset queries per testament (labels `gf.preset.<id>`). Values are those of the grammar index. */
export const GF_PRESETS: Readonly<Record<GfPresetId, SavedGrammar>> = {
  aoristParticiple: { testament: 'NT', slots: [{ strongs: [], morph: { tense: ['aorist'], mood: ['participle'] } }], links: [] },
  subjunctive: { testament: 'NT', slots: [{ strongs: [], morph: { pos: ['verb'], mood: ['subjunctive'] } }], links: [] },
  imperative: { testament: 'NT', slots: [{ strongs: [], morph: { mood: ['imperative'] } }], links: [] },
  infinitive: { testament: 'NT', slots: [{ strongs: [], morph: { mood: ['infinitive'] } }], links: [] },
  articleTheos: {
    testament: 'NT',
    slots: [
      { strongs: [], morph: { pos: ['article'] } },
      { strongs: [2316], lemmaLabel: 'θεός', morph: {} },
    ],
    links: [{ kind: 'followed', distance: 0, agree: true }],
  },
  wayyiqtol: { testament: 'OT', slots: [{ strongs: [], morph: { form: ['wayyiqtol'] } }], links: [] },
  otImperative: { testament: 'OT', slots: [{ strongs: [], morph: { form: ['imperative'] } }], links: [] },
  otParticiple: { testament: 'OT', slots: [{ strongs: [], morph: { form: ['participle', 'participle-passive'] } }], links: [] },
  yhwh: { testament: 'OT', slots: [{ strongs: [3068], lemmaLabel: 'יְהוָה', morph: {} }], links: [] },
};

export const GF_PRESET_IDS = Object.keys(GF_PRESETS) as GfPresetId[];

export interface GrammarFilter {
  /** Stable key within the panel (list key, hit cache). */
  id: string;
  /** A preset (its label follows the interface language); absent for own and saved queries. */
  preset?: GfPresetId;
  /** Shown name of an own query (text form) or saved search; empty for presets. */
  name: string;
  grammar: SavedGrammar;
  /** NT text basis (`all` for presets and own queries: every edition finds its words). */
  basis: GrammarBasis;
  /** Shown or hidden (the filter stays in the list). */
  on: boolean;
}

/** Look of a slot: a `--c-*` line colour (also the tint behind the word) and its line style. */
export interface GfSlotStyle {
  token: 'markLineBlue' | 'markLineViolet' | 'markLineGreen' | 'markLineYellow';
  line: 'solid' | 'dashed' | 'dotted' | 'double';
}

/** Slot 1 … 4: distinct colour **and** line style, so the filters stay apart without colour vision. */
export const GF_SLOTS: readonly GfSlotStyle[] = [
  { token: 'markLineBlue', line: 'solid' },
  { token: 'markLineViolet', line: 'dashed' },
  { token: 'markLineGreen', line: 'dotted' },
  { token: 'markLineYellow', line: 'double' },
];

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** Same query (testament, words, links, basis): a second copy is not added. */
export const sameQuery = (a: Pick<GrammarFilter, 'grammar' | 'basis'>, b: Pick<GrammarFilter, 'grammar' | 'basis'>) =>
  a.basis === b.basis && JSON.stringify(a.grammar) === JSON.stringify(b.grammar);

/**
 * The filters stored in the panel parameters, with the right types and limits: unknown presets,
 * broken queries and duplicates dropped, at most `MAX_FILTERS`, ids unique.
 */
export function filtersOf(raw: unknown): GrammarFilter[] {
  if (!Array.isArray(raw)) return [];
  const out: GrammarFilter[] = [];
  for (const x of raw) {
    if (out.length >= MAX_FILTERS) break;
    const o = obj(x);
    const grammar = sanitizeGrammar(o?.grammar);
    if (!o || !grammar) continue;
    const preset = typeof o.preset === 'string' && (GF_PRESET_IDS as string[]).includes(o.preset) ? (o.preset as GfPresetId) : undefined;
    const basis: GrammarBasis = grammar.testament === 'NT' && (o.basis === 'na' || o.basis === 'tr') ? o.basis : 'all';
    const name = typeof o.name === 'string' ? o.name.slice(0, 120) : '';
    let id = typeof o.id === 'string' && /^[\w-]{1,40}$/.test(o.id) ? o.id : '';
    if (!id || out.some((f) => f.id === id)) id = freshId(out);
    const f: GrammarFilter = { id, ...(preset ? { preset } : {}), name, grammar, basis, on: o.on !== false };
    if (out.some((g) => sameQuery(g, f))) continue;
    out.push(f);
  }
  return out;
}

function freshId(list: readonly GrammarFilter[]): string {
  for (let i = 1; ; i += 1) if (!list.some((f) => f.id === `f${i}`)) return `f${i}`;
}

export type AddResult = { list: GrammarFilter[]; error: null } | { list: null; error: 'full' | 'duplicate' | 'empty' };

/** Adds a filter (switched on); refuses a fifth one, a duplicate or an empty query. */
export function addFilter(list: readonly GrammarFilter[], f: Omit<GrammarFilter, 'id' | 'on'>): AddResult {
  const grammar = sanitizeGrammar(f.grammar);
  if (!grammar) return { list: null, error: 'empty' };
  const basis: GrammarBasis = grammar.testament === 'NT' ? f.basis : 'all';
  if (list.some((g) => sameQuery(g, { grammar, basis }))) return { list: null, error: 'duplicate' };
  if (list.length >= MAX_FILTERS) return { list: null, error: 'full' };
  return { list: [...list, { ...f, grammar, basis, id: freshId(list), on: true }], error: null };
}

export const presetFilter = (preset: GfPresetId): Omit<GrammarFilter, 'id' | 'on'> => ({ preset, name: '', grammar: GF_PRESETS[preset], basis: 'all' });

export const toggleFilter = (list: readonly GrammarFilter[], id: string): GrammarFilter[] => list.map((f) => (f.id === id ? { ...f, on: !f.on } : f));
export const removeFilter = (list: readonly GrammarFilter[], id: string): GrammarFilter[] => list.filter((f) => f.id !== id);

/** Testament of a book (1–39 OT, 40–66 NT), else null. */
export const testamentOfBook = (book: number): GrammarTestament | null => (book >= 1 && book <= 39 ? 'OT' : book >= 40 && book <= 66 ? 'NT' : null);

/** The backend query of a filter (no ranges: the backend asks for one chapter). */
export function queryOf(f: GrammarFilter): GrammarQueryDto | null {
  return toDto({ testament: f.grammar.testament, slots: f.grammar.slots, links: f.grammar.links }, f.basis, []);
}

/** Slot (1-based) of each filter: its place in the list, so a colour stays with its filter. */
export const slotOfIndex = (i: number) => i + 1;

/** Canon chapters a chapter view touches (book·1000 + chapter), at most three, ascending. */
export function canonChapters(canonIds: readonly number[], fallback: { book: number; chapter: number }): number[] {
  const set = new Set(canonIds.map((id) => Math.floor(id / 1000)));
  if (set.size === 0) set.add(fallback.book * 1000 + fallback.chapter);
  return [...set].sort((a, b) => a - b).slice(0, 3);
}

/** Hits of one filter merged over the chapters asked for. */
export function mergeHits(parts: readonly ChapterHits[]): { matches: number; verses: ChapterHits['verses']; truncated: boolean } {
  return { matches: parts.reduce((n, p) => n + p.matches, 0), verses: parts.flatMap((p) => p.verses), truncated: parts.some((p) => p.truncated) };
}

/** `src_word.id` → slots (ascending) of the shown filters that matched it. */
export function slotsBySource(shown: readonly { slot: number; verses: ChapterHits['verses'] }[]): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const { slot, verses } of [...shown].sort((a, b) => a.slot - b.slot)) {
    for (const v of verses) {
      for (const id of v.wordIds) {
        const list = out.get(id);
        if (!list) out.set(id, [slot]);
        else if (!list.includes(slot)) list.push(slot);
      }
    }
  }
  return out;
}

/** `data-gf` value of a word linked to `ids`: its slots, space-separated (`"1"`, `"1 3"`), or undefined. */
export function gfValue(bySource: ReadonlyMap<number, readonly number[]>, ids: readonly number[]): string | undefined {
  const slots = new Set<number>();
  for (const id of ids) for (const s of bySource.get(id) ?? []) slots.add(s);
  return slots.size === 0 ? undefined : [...slots].sort((a, b) => a - b).join(' ');
}

/** Canon verses with a hit of any shown filter, ascending. */
export function hitVerses(shown: readonly { verses: ChapterHits['verses'] }[]): number[] {
  return [...new Set(shown.flatMap((s) => s.verses.map((v) => v.canonId)))].sort((a, b) => a - b);
}

/**
 * The next (`1`) or previous (`-1`) hit verse from `current` (a canon id or null = before the
 * first), wrapping around the chapter. Null when there is no hit.
 */
export function stepHit(verses: readonly number[], current: number | null, dir: 1 | -1): number | null {
  if (verses.length === 0) return null;
  if (current == null) return dir === 1 ? verses[0]! : verses.at(-1)!;
  if (dir === 1) return verses.find((v) => v > current) ?? verses[0]!;
  return [...verses].reverse().find((v) => v < current) ?? verses.at(-1)!;
}

/** Position (1-based) of `current` among the hit verses, or null when it is none of them. */
export function hitPosition(verses: readonly number[], current: number | null): number | null {
  const i = current == null ? -1 : verses.indexOf(current);
  return i < 0 ? null : i + 1;
}

/** Shown name of a filter: a preset's label in the interface language, else its own name. */
export function filterLabel(f: Pick<GrammarFilter, 'preset' | 'name'>, t: (key: string) => string): string {
  return f.preset ? t(`gf.preset.${f.preset}`) : f.name;
}
