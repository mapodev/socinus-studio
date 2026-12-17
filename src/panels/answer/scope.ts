/**
 * Scope of a cited answer (FEATURES B21, "ask this work"): parsing it from panel params, its chip
 * label and the scope a filtered library catalogue stands for. Pure functions; Rust checks the
 * scope again (`semantic::scope_works`) and refuses unknown works and authors.
 */
import type { AnswerScope } from '../../ipc/semantic';
import type { WorkInfo } from '../../ipc/api';

export type { AnswerScope };

export const ALL_SCOPE: AnswerScope = { kind: 'all' };
/** Most works a "works" scope may list (Rust `SCOPE_MAX_WORKS`). */
export const SCOPE_MAX_WORKS = 50;
/** Longest author name a scope may carry (Rust `SCOPE_MAX_AUTHOR`). */
export const SCOPE_MAX_AUTHOR = 200;
/** Years a time-range scope may name (Rust `SCOPE_YEARS`). */
export const SCOPE_YEARS: readonly [number, number] = [1000, 2100];

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isYear = (v: unknown): v is number => isId(v) && v >= SCOPE_YEARS[0] && v <= SCOPE_YEARS[1];

/**
 * The scope stored in panel params (restored layouts, links, MCP `open_in_app`): anything that
 * is not a well-formed, bounded scope means the whole library.
 */
export function parseScope(raw: unknown): AnswerScope {
  if (!raw || typeof raw !== 'object') return ALL_SCOPE;
  const r = raw as Record<string, unknown>;
  switch (r.kind) {
    case 'author': {
      const author = typeof r.author === 'string' ? r.author.trim() : '';
      return author && author.length <= SCOPE_MAX_AUTHOR ? { kind: 'author', author } : ALL_SCOPE;
    }
    case 'work':
      return isId(r.workId) ? { kind: 'work', workId: r.workId } : ALL_SCOPE;
    case 'works': {
      if (!Array.isArray(r.workIds) || !r.workIds.every(isId)) return ALL_SCOPE;
      const ids = [...new Set(r.workIds as number[])];
      if (ids.length === 0 || ids.length > SCOPE_MAX_WORKS) return ALL_SCOPE;
      return ids.length === 1 ? { kind: 'work', workId: ids[0]! } : { kind: 'works', workIds: ids };
    }
    case 'years':
      return isYear(r.from) && isYear(r.to) && r.from <= r.to ? { kind: 'years', from: r.from, to: r.to } : ALL_SCOPE;
    default:
      return ALL_SCOPE;
  }
}

/** Stable key of a scope (effect dependencies: a new scope asks again). */
export function scopeKey(scope: AnswerScope): string {
  switch (scope.kind) {
    case 'all':
      return 'all';
    case 'author':
      return `author:${scope.author}`;
    case 'work':
      return `work:${scope.workId}`;
    case 'works':
      return `works:${scope.workIds.join(',')}`;
    case 'years':
      return `years:${scope.from}-${scope.to}`;
  }
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * Text of the scope chip: the label the entry point passed (work title, author name) or one made
 * from the scope. `null` for the whole library (no chip).
 */
export function scopeLabel(scope: AnswerScope, t: Translate, pluralKey: (base: string, n: number) => string, label?: string | null): string | null {
  const given = typeof label === 'string' && label.trim() ? label.trim() : null;
  switch (scope.kind) {
    case 'all':
      return null;
    case 'author':
      return given ?? scope.author;
    case 'work':
      return given ?? t('answer.scope.work', { id: scope.workId });
    case 'works':
      return given ?? t(pluralKey('answer.scope.works', scope.workIds.length), { n: scope.workIds.length });
    case 'years':
      return given ?? (scope.from === scope.to ? String(scope.from) : `${scope.from}–${scope.to}`);
  }
}

export interface CatalogScopeFilter {
  query: string;
  author: string;
  year: string;
}

/**
 * The scope "Ask these works" in the library stands for: the works the filter shows (one work, or
 * up to 50), else the author or the year of the filter. `null` without a narrowing filter (the
 * language alone is the whole library) or when the filter shows nothing.
 */
export function catalogScope(filter: CatalogScopeFilter, shown: readonly Pick<WorkInfo, 'id'>[]): AnswerScope | null {
  const query = filter.query.trim();
  const year = /^\d{4}$/.test(filter.year) ? Number(filter.year) : null;
  if (!query && !filter.author && year == null) return null;
  if (shown.length === 0) return null;
  if (shown.length === 1) return { kind: 'work', workId: shown[0]!.id };
  if (shown.length <= SCOPE_MAX_WORKS) return { kind: 'works', workIds: shown.map((w) => w.id) };
  if (filter.author && !query && year == null) return { kind: 'author', author: filter.author };
  if (year != null && isYear(year) && !query && !filter.author) return { kind: 'years', from: year, to: year };
  return null;
}
