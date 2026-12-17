/**
 * Echoes in the library (FEATURES B21b): the panel params (what the echoes are of, scope, order)
 * and the arrangement of the echoes — by author, best match first, or on a timeline split into
 * "before" and "after" the source work ("who said this before, who said it after?"). Pure
 * functions; Rust bounds and checks everything again (`commands/echoes.rs`).
 */
import { SELECTION_MAX_CHARS, type Echo } from '../../ipc/echoes';
import { ALL_SCOPE, parseScope, type AnswerScope } from '../answer/scope';

/** What the echoes are of: a paragraph of a work, or a passage selected in a note. */
export type EchoOrigin = { kind: 'block'; workId: number; blockId: number } | { kind: 'text'; text: string; lang: string };

export type EchoOrder = 'score' | 'timeline';

export interface EchoParams {
  origin: EchoOrigin | null;
  scope: AnswerScope;
  sameAuthor: boolean;
  order: EchoOrder;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** A note selection as it is sent: trimmed and cut to `SELECTION_MAX_CHARS` characters (code points, as Rust counts). */
export function selectionText(text: string): string {
  const chars = Array.from(text.trim());
  return chars.length <= SELECTION_MAX_CHARS ? chars.join('') : chars.slice(0, SELECTION_MAX_CHARS).join('').trimEnd();
}

/** Panel params (restored layouts, links): anything malformed means "nothing chosen". */
export function parseEchoParams(raw: Record<string, unknown>): EchoParams {
  let origin: EchoOrigin | null = null;
  if (isId(raw.workId) && isId(raw.blockId)) origin = { kind: 'block', workId: raw.workId, blockId: raw.blockId };
  else if (typeof raw.text === 'string' && raw.text.trim()) {
    const lang = typeof raw.lang === 'string' && /^[a-z]{2}$/.test(raw.lang) ? raw.lang : 'en';
    origin = { kind: 'text', text: selectionText(raw.text), lang };
  }
  return {
    origin,
    scope: raw.scope ? parseScope(raw.scope) : ALL_SCOPE,
    sameAuthor: raw.sameAuthor === true,
    order: raw.order === 'timeline' ? 'timeline' : 'score',
  };
}

/** Stable key of what is asked (a new key asks again from the first page). */
export function originKey(p: EchoParams): string {
  const o = p.origin;
  const what = !o ? 'none' : o.kind === 'block' ? `b:${o.workId}:${o.blockId}` : `t:${o.lang}:${o.text}`;
  return `${what}|${JSON.stringify(p.scope)}|${p.sameAuthor ? 1 : 0}`;
}

/** Where an echo lies in time relative to the source work. */
export type Era = 'before' | 'same' | 'after' | 'undated' | 'all';

export interface AuthorGroup {
  key: string;
  author: string | null;
  /** Earliest year of the author's echoes in this group. */
  year: number | null;
  best: number;
  echoes: Echo[];
}

export interface EraSection {
  era: Era;
  groups: AuthorGroup[];
}

function eraOf(year: number | null, source: number | null): Era {
  if (year == null) return 'undated';
  if (source == null) return 'all';
  return year < source ? 'before' : year > source ? 'after' : 'same';
}

function groupByAuthor(echoes: readonly Echo[]): AuthorGroup[] {
  const map = new Map<string, AuthorGroup>();
  for (const e of echoes) {
    const key = e.author ?? '';
    let g = map.get(key);
    if (!g) map.set(key, (g = { key, author: e.author, year: null, best: 0, echoes: [] }));
    g.echoes.push(e);
    g.best = Math.max(g.best, e.score);
    if (e.year != null) g.year = g.year == null ? e.year : Math.min(g.year, e.year);
  }
  return [...map.values()];
}

const byName = (a: AuthorGroup, b: AuthorGroup) => (a.author ?? '￿').localeCompare(b.author ?? '￿');

/**
 * The echoes in sections and author groups. `score`: one section, authors by their best echo, each
 * author's echoes best first. `timeline`: before / same time / after the source year (or one
 * dated section when there is no source year), then undated; authors and echoes by year.
 */
export function arrange(echoes: readonly Echo[], order: EchoOrder, sourceYear: number | null): EraSection[] {
  if (echoes.length === 0) return [];
  if (order === 'score') {
    const groups = groupByAuthor(echoes);
    for (const g of groups) g.echoes.sort((a, b) => b.score - a.score);
    groups.sort((a, b) => b.best - a.best || byName(a, b));
    return [{ era: 'all', groups }];
  }
  const eras: Era[] = sourceYear == null ? ['all', 'undated'] : ['before', 'same', 'after', 'undated'];
  const out: EraSection[] = [];
  for (const era of eras) {
    const list = echoes.filter((e) => eraOf(e.year, sourceYear) === era);
    if (list.length === 0) continue;
    const groups = groupByAuthor(list);
    for (const g of groups) g.echoes.sort((a, b) => (a.year ?? 0) - (b.year ?? 0) || b.score - a.score);
    groups.sort((a, b) => (a.year ?? 0) - (b.year ?? 0) || byName(a, b));
    out.push({ era, groups });
  }
  return out;
}

/** Similarity as a whole percentage (0 … 100). */
export function percent(score: number): number {
  return Math.round(Math.max(0, Math.min(1, score)) * 100);
}
