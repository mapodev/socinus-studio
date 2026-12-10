/**
 * A search range typed into the search field (0.4.0): `in:Paulusbriefe`, `in:Paul`, `in:Röm–Phlm`,
 * `in:"Röm; 1 Kor 1–4"`, `in:„Pauline letters“`. The same keyword in every UI language (`in:`, also
 * `range:`, `bereich:`, `zakres:`); the value is a saved range name, a built-in range name in any
 * language, a range text as in the range manager (books, chapters, passages, `;` and `-`), or the
 * unique beginning of a range name ("Paulus" → Pauline letters). Several `in:` are joined (union).
 * The directive is cut from the query; the rest is searched in the range. Pure, no I/O.
 */
import { foldKey, type QueryLang } from '../../core/bibleref/query';
import type { SearchRange } from '../../ipc/searches';
import { BUILTIN_RANGES, builtinName, builtinSpans, normalizeSpans, parseRangeSpec, type BuiltinRange, type Span } from './ranges';

export interface InlineRange {
  /** The input without the range directives. */
  rest: string;
  /** Spans of the typed range(s); `null` when none was typed (or one was not understood). */
  spans: Span[] | null;
  /** Names of the ranges as understood, for the status line. */
  labels: string[];
  /** Range keys (`builtin:…`/`saved:…`) of named ranges, `null` where a range text was typed. */
  keys: (string | null)[];
  /** Typed values that were not understood (the search does not run then). */
  unknown: string[];
  /** The directives as typed (`in:Paulus`), to put back after a corrected query. */
  raw: string[];
}

/** `in:`/`range:`/`bereich:`/`zakres:` + a quoted value or one word, at the start or after a space. */
const DIRECTIVE = /(^|\s)(?:in|range|bereich|zakres):(?:"([^"]*)"?|„([^“”"]*)[“”"]?|“([^”"]*)[”"]?|«([^»]*)»?|'([^']*)'?|(\S+))/giu;

/** Built-in and saved ranges whose name or one of its words begins with `prefix`. */
function byPrefix(prefix: string, saved: readonly SearchRange[]): ({ kind: 'builtin'; r: BuiltinRange } | { kind: 'saved'; r: SearchRange })[] {
  const k = foldKey(prefix);
  if (k.length < 3) return [];
  const hit = (name: string) => {
    const f = foldKey(name);
    return f.startsWith(k) || f.split(/[\s()–-]+/u).some((w) => w.startsWith(k));
  };
  return [
    ...saved.filter((s) => hit(s.name)).map((r) => ({ kind: 'saved' as const, r })),
    ...BUILTIN_RANGES.filter((b) => b.names.some(hit)).map((r) => ({ kind: 'builtin' as const, r })),
  ];
}

/** Spans and label of one typed value, or null. */
function resolve(value: string, lang: QueryLang, saved: readonly SearchRange[]): { spans: Span[]; label: string; key: string | null } | null {
  const v = value.trim();
  if (!v) return null;
  // 1. The user's own range by name (it wins over a book of the same name).
  const own = saved.find((s) => foldKey(s.name) === foldKey(v));
  if (own) return { spans: own.spans, label: own.name, key: `saved:${own.id}` };
  // 2. A range text: built-in names in any language, books, chapters, passages.
  const parsed = parseRangeSpec(v, lang);
  if (parsed.unknown.length === 0 && parsed.spans.length > 0) {
    const builtin = BUILTIN_RANGES.find((b) => b.names.some((n) => foldKey(n) === foldKey(v)) || foldKey(b.id) === foldKey(v));
    return { spans: parsed.spans, label: builtin ? builtinName(builtin, lang) : v, key: builtin ? `builtin:${builtin.id}` : null };
  }
  // 3. The unique beginning of a range name.
  const found = byPrefix(v, saved);
  if (found.length === 1) {
    const f = found[0]!;
    return f.kind === 'saved'
      ? { spans: f.r.spans, label: f.r.name, key: `saved:${f.r.id}` }
      : { spans: builtinSpans(f.r.id), label: builtinName(f.r, lang), key: `builtin:${f.r.id}` };
  }
  return null;
}

export function extractInlineRange(input: string, lang: QueryLang, saved: readonly SearchRange[]): InlineRange {
  const values: string[] = [];
  const raw: string[] = [];
  const rest = input.replace(DIRECTIVE, (m: string, lead: string, ...groups: (string | undefined)[]) => {
    const v = groups.slice(0, 6).find((g) => g != null);
    if (v != null) values.push(v);
    raw.push(m.slice(lead.length));
    return lead;
  });
  if (values.length === 0) return { rest: input, spans: null, labels: [], keys: [], unknown: [], raw: [] };
  const spans: Span[] = [];
  const labels: string[] = [];
  const keys: (string | null)[] = [];
  const unknown: string[] = [];
  for (const v of values) {
    const r = resolve(v, lang, saved);
    if (r) {
      spans.push(...r.spans);
      labels.push(r.label);
      keys.push(r.key);
    } else unknown.push(v.trim() || '""');
  }
  return { rest: rest.replace(/\s+/gu, ' ').trim(), spans: unknown.length === 0 ? normalizeSpans(spans) : null, labels, keys, unknown, raw };
}
