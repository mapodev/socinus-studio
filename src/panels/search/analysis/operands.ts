/**
 * Operands of the set operations: another tab's result, a saved search or a verse list, each
 * turned into a set of canon IDs. Saved searches run through the same hit source as the tabs.
 */
import { userApi, type SearchScope } from '../../../ipc/api';
import { hitsApi, type HitSource } from '../../../ipc/hits';
import type { SavedSearch, SearchRange } from '../../../ipc/searches';
import { chapterPieces } from '../../../app/copyverses/passages';
import { fromCanonId, kjvVerseCount } from '../../../core/bibleref';
import { parseQuery, parseStrong } from '../query';
import { spansOfKey } from '../RangeSelect';
import { extractInlineRange } from '../inlineRange';
import type { QueryLang } from '../../../core/bibleref/query';
import { sanitizeGrammar } from '../saved/model';
import { toDto } from '../grammar/model';
import { anchorIds, canonSet } from './model';
import type { ResultTab } from './results';

/** Most verses of one operand (as many as one analysis returns). */
export const MAX_OPERAND = 50_000;

export type Operand = { kind: 'tab'; tab: ResultTab } | { kind: 'saved'; id: number } | { kind: 'list'; id: number };

export function operandKey(o: Operand): string {
  return o.kind === 'tab' ? `tab:${o.tab}` : `${o.kind}:${o.id}`;
}

export function parseOperandKey(k: string): Operand | null {
  const [kind, v] = k.split(':');
  if (kind === 'tab' && (v === 'bible' || v === 'strong' || v === 'grammar')) return { kind, tab: v };
  const id = Number(v);
  if ((kind === 'saved' || kind === 'list') && Number.isInteger(id) && id > 0) return { kind, id };
  return null;
}

/** Saved searches that can be an operand (their tab has a hit source). */
export const OPERAND_KINDS: readonly string[] = ['bible', 'strong', 'grammar'];

/** The hit source of a saved Bible, Strong or grammar search; null for other kinds or an invalid query. */
export function savedSource(s: SavedSearch, ranges: readonly SearchRange[], fallbackVersion: string, lang: QueryLang = 'en'): HitSource | null {
  const version = s.filters.version ?? fallbackVersion;
  // A range typed into the query (`in:Paulusbriefe`) replaces the picked one, as in the tab.
  const inline = s.kind === 'grammar' ? null : extractInlineRange(s.query, lang, ranges);
  if (inline && inline.unknown.length > 0) return null;
  const query = inline?.rest ?? s.query;
  const spans = inline?.spans ?? (s.filters.range ? spansOfKey(s.filters.range, ranges) : undefined);
  if (s.kind === 'grammar') {
    const g = sanitizeGrammar(s.filters.grammar);
    const query = g ? toDto(g, s.filters.basis ?? 'na', spans ?? []) : null;
    return query ? { kind: 'grammar', query } : null;
  }
  const scope: SearchScope = { ...(s.filters.scope ?? {}), ...(spans ? { ranges: spans } : {}) };
  const strong = s.kind === 'strong' ? (parseStrong(query) ?? s.filters.strong ?? null) : s.kind === 'bible' ? parseStrong(query) : null;
  if (strong) return { kind: 'strong', version, testament: strong.testament, number: strong.number, scope };
  if (s.kind !== 'bible') return null;
  const p = parseQuery(query);
  return p.error ? null : { kind: 'bible', version, query: p.query, scope };
}

/** Verses of a canon range (KJV counting; a "whole chapter" end like 999 stops at the last verse). */
export function expandRange(from: number, to: number): number[] {
  const out: number[] = [];
  for (const p of chapterPieces({ from, to })) {
    const c = fromCanonId(p.from);
    const last = Math.min(p.to, p.from - c.verse + (kjvVerseCount(c.book, c.chapter) ?? 999));
    for (let id = p.from; id <= last; id += 1) out.push(id);
  }
  return out;
}

export interface Resolved {
  ids: number[];
  truncated: boolean;
}

export async function sourceIds(source: HitSource): Promise<Resolved> {
  const a = await hitsApi.analyse(source);
  return { ids: canonSet(a.refs.map((r) => r[0])), truncated: a.truncated };
}

export async function listIds(id: number): Promise<Resolved> {
  const items = await userApi.collectionItems(id);
  const ids = anchorIds(items.map((i) => i.anchor), expandRange, MAX_OPERAND);
  return { ids, truncated: ids.length >= MAX_OPERAND };
}
