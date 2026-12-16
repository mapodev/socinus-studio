/**
 * Smart lists (FEATURES B5): evaluating a rule and describing it. `highlight`, `tag` and `author`
 * rules are evaluated by the backend (`smart_rule_items`); a `search` rule runs here with the
 * search panel's own parser and grammar builder, page by page up to `SMART_MAX_ITEMS` verses
 * (pages of 100, the backend's page limit). Only canon ids are kept, never verse text.
 */
import { api, listsApi, SMART_MAX_ITEMS, type Anchor, type RuleSearch, type SmartItems, type SmartRule } from '../../ipc/api';
import { grammarApi } from '../../ipc/grammar';
import { parseQuery as parseSearch, parseStrong } from '../search/query';
import { sanitizeGrammar } from '../search/saved/model';
import { toDto } from '../search/grammar/model';
import type { SavedSearch } from '../../ipc/searches';

const PAGE = 100;

export interface SearchIo {
  bible: typeof api.searchBible;
  strong: typeof api.searchStrong;
  grammar: typeof grammarApi.search;
}

const defaultIo: SearchIo = {
  bible: (...a) => api.searchBible(...a),
  strong: (...a) => api.searchStrong(...a),
  grammar: (...a) => grammarApi.search(...a),
};

/** Verse anchors of canon ids, deduplicated, in canon order, cut at `SMART_MAX_ITEMS`. */
export function verseItems(ids: readonly number[], more: boolean): SmartItems {
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  return {
    anchors: unique.slice(0, SMART_MAX_ITEMS).map((id): Anchor => ({ type: 'bible', version: null, canonFrom: id, canonTo: id })),
    truncated: more || unique.length > SMART_MAX_ITEMS,
  };
}

/** Runs pages of a search until `SMART_MAX_ITEMS` hits or the end. */
async function pages(run: (offset: number) => Promise<{ hits: { canonId: number }[]; more: boolean }>): Promise<SmartItems> {
  const ids: number[] = [];
  let more = true;
  for (let offset = 0; more && ids.length < SMART_MAX_ITEMS; offset += PAGE) {
    const page = await run(offset);
    ids.push(...page.hits.map((h) => h.canonId));
    more = page.more && page.hits.length > 0;
  }
  return verseItems(ids, more);
}

/** Thrown when a search rule cannot run (empty or invalid query); the panel shows the message key. */
export class RuleError extends Error {
  constructor(readonly key: string) {
    super(key);
  }
}

export async function runSearch(s: RuleSearch, defaultVersion: string, io: SearchIo = defaultIo): Promise<SmartItems> {
  const version = s.filters.version || defaultVersion;
  const scope = s.filters.scope ?? {};
  if (s.kind === 'bible') {
    const parsed = parseSearch(s.query);
    if (parsed.error) throw new RuleError('collections.smart.badQuery');
    return pages((offset) => io.bible(version, parsed.query, scope, offset, PAGE, false));
  }
  if (s.kind === 'strong') {
    const strong = s.filters.strong ?? parseStrong(s.query);
    if (!strong) throw new RuleError('collections.smart.badQuery');
    return pages((offset) => io.strong(version, strong.testament, strong.number, scope, offset, PAGE, false));
  }
  const g = sanitizeGrammar(s.filters.grammar);
  const dto = g ? toDto(g, s.filters.basis ?? 'na', []) : null;
  if (!dto) throw new RuleError('collections.smart.badQuery');
  return pages((offset) => io.grammar(dto, null, offset, PAGE));
}

/** The passages of a rule (refreshed on every open of the smart list). */
export async function evaluateRule(rule: SmartRule, defaultVersion: string, io: SearchIo = defaultIo): Promise<SmartItems> {
  if (rule.kind === 'search') return runSearch(rule.search, defaultVersion, io);
  return listsApi.ruleItems(rule);
}

/** A saved search usable as a rule (its hits are verses), as the rule's search. */
export function searchOfSaved(s: Pick<SavedSearch, 'kind' | 'query' | 'filters'>): RuleSearch | null {
  const kind = (['bible', 'strong', 'grammar'] as const).find((k) => k === s.kind);
  return kind ? { kind, query: s.query, filters: s.filters } : null;
}

/** A short description of a rule for the list ("Highlighted: yellow, blue"). */
export function describeRule(rule: SmartRule, t: (key: string, args?: Record<string, string | number>) => string): string {
  switch (rule.kind) {
    case 'highlight':
      return t('collections.smart.desc.highlight', { colors: rule.colors.map((c) => t(`collections.smart.color.${c}`)).join(', ') });
    case 'tag':
      return t('collections.smart.desc.tag', { tag: rule.tag });
    case 'author':
      return t('collections.smart.desc.author', { author: rule.author });
    case 'search':
      return t(`collections.smart.desc.${rule.search.kind}`, { query: rule.search.query });
  }
}
