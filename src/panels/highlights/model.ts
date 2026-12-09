/**
 * Pure logic of the highlights overview: scope → filter, grouping of rows under book / work
 * headings, colour names and the Markdown export (references and the user's colour names only,
 * never passage text).
 */
import { MARK_COLORS, type Anchor, type MarkColor } from '../../ipc/api';
import type { HighlightCounts, HighlightFilter, HighlightLabel, HighlightRow } from '../../ipc/highlights';
import { bookName } from '../../core/bibleref';
import { refOf } from '../../app/userData';
import { extendedBookOf } from '../../core/bibleref/books.extended';
import type { UiLang } from '../../app/i18n';

type T = (key: string, vars?: Record<string, string | number>) => string;

/** `all`, `bible`, `ot`, `nt`, `works`, `book:<n>`, `work:<lang>:<slug>`. */
export type Scope = string;

const OT = [...Array.from({ length: 39 }, (_, i) => i + 1), ...Array.from({ length: 20 }, (_, i) => i + 67)];
const NT = Array.from({ length: 27 }, (_, i) => i + 40);

/** Filter for a scope (without colours and style). */
export function scopeFilter(scope: Scope): HighlightFilter {
  if (scope === 'bible') return { kind: 'bible' };
  if (scope === 'ot') return { books: OT };
  if (scope === 'nt') return { books: NT };
  if (scope === 'works') return { kind: 'work' };
  if (scope.startsWith('book:')) return { books: [Number(scope.slice(5))] };
  if (scope.startsWith('work:')) {
    const [, lang, ...slug] = scope.split(':');
    return { workSlug: slug.join(':'), lang };
  }
  return {};
}

export type ColorNames = Partial<Record<MarkColor, string>>;

export function namesOf(labels: readonly HighlightLabel[] | undefined): ColorNames {
  const out: ColorNames = {};
  for (const l of labels ?? []) out[l.color] = l.name;
  return out;
}

/** "Gelb – Verheißungen", or just "Gelb" for an unnamed colour. */
export function colorName(t: T, color: MarkColor, names: ColorNames): string {
  const base = t(`highlights.color.${color}`);
  const name = names[color];
  return name ? t('highlights.named', { color: base, name }) : base;
}

/** Tooltip of a colour button in the reader: "Gelb markieren – Verheißungen". */
export function markTitle(t: T, color: MarkColor, names: ColorNames): string {
  const mark = t(`mark.${color}`);
  const name = names[color];
  return name ? t('highlights.markNamed', { mark, name }) : mark;
}

/** Tooltip of the underline button (underlines in `color`): "Unterstreichen – Verheißungen". */
export function underlineTitle(t: T, color: MarkColor, names: ColorNames): string {
  const mark = t('mark.underline');
  const name = names[color];
  return name ? t('highlights.markNamed', { mark, name }) : mark;
}

/** Name of a Bible book, including the deuterocanonical books 67–86. */
export function bookLabel(book: number, lang: UiLang): string {
  const ext = extendedBookOf(book);
  return bookName(book, lang) ?? (ext ? (lang === 'de' ? ext.nameDe : ext.nameEn) : String(book));
}

/** Edition whose text is protected (the guard counts its previews against the read throttle). */
const PROTECTED_EDITION = 'RNT1630';

/** Whether resolving `a` counts against the read throttle (works and RNT 1630). */
export function isProtectedAnchor(a: Anchor, defaultVersion: string): boolean {
  return a.type === 'work' || (a.version ?? defaultVersion) === PROTECTED_EDITION;
}

/** Key of an anchor (previews follow the anchor, not the highlight's place in the list). */
export function anchorKey(a: Anchor): string {
  return a.type === 'bible' ? `b:${a.version ?? ''}:${a.canonFrom}:${a.canonTo}:${a.wordFrom ?? ''}:${a.wordTo ?? ''}` : `w:${a.lang}:${a.workSlug}:${a.blockId}:${a.charStart}:${a.charEnd}`;
}

/** Count of a heading from `highlights_counts` (all matching rows, loaded or not). */
export function headCount(key: string, counts: HighlightCounts | undefined): number | undefined {
  if (!counts) return undefined;
  if (key.startsWith('b')) return counts.books.find((b) => `b${b.book}` === key)?.count;
  return counts.works.find((w) => `w${w.lang}:${w.workSlug}` === key)?.count;
}

/** A book or work scope whose book / work no longer has any highlight. */
export function staleScope(scope: Scope, counts: HighlightCounts): boolean {
  if (scope.startsWith('book:')) return !counts.books.some((b) => `book:${b.book}` === scope);
  if (scope.startsWith('work:')) return !counts.works.some((w) => `work:${w.lang}:${w.workSlug}` === scope);
  return false;
}

/** Index of the next (`dir` 1) or previous (-1) highlight row after `from`, skipping headings. */
export function nextItem(list: readonly ListRow[], from: number, dir: 1 | -1): number | null {
  for (let i = from + dir; i >= 0 && i < list.length; i += dir) {
    if (list[i]!.kind === 'item') return i;
  }
  return null;
}

/** Reference of a row: "Röm 8,28" (with edition if fixed) or "§ section title" for works. */
export function rowRef(row: HighlightRow, lang: UiLang): string {
  const a = row.anchor;
  if (a.type === 'bible') {
    const ref = refOf(a.canonFrom, a.canonTo, lang);
    return a.version ? `${ref} ${a.version}` : ref;
  }
  return row.place?.sectionTitle ?? `${a.workSlug} · ${a.blockId}`;
}

export interface Group {
  key: string;
  label: string;
}

/** The heading a row belongs to: its Bible book, or its work (and section). */
export function groupOf(row: HighlightRow, lang: UiLang): Group {
  const a = row.anchor;
  if (a.type === 'bible') {
    const book = Math.floor(a.canonFrom / 1_000_000);
    return { key: `b${book}`, label: bookLabel(book, lang) };
  }
  const work = row.place ? (row.place.author ? `${row.place.author}, ${row.place.title}` : row.place.title) : `${a.workSlug} (${a.lang})`;
  return { key: `w${a.lang}:${a.workSlug}`, label: work };
}

export type ListRow = { kind: 'head'; key: string; label: string; count: number } | { kind: 'item'; row: HighlightRow };

/** Rows with a heading before each new book / work (rows come in canon order). */
export function groupRows(rows: readonly HighlightRow[], lang: UiLang): ListRow[] {
  const out: ListRow[] = [];
  let head = null as Extract<ListRow, { kind: 'head' }> | null;
  for (const row of rows) {
    const g = groupOf(row, lang);
    if (head?.key !== g.key) {
      head = { kind: 'head', key: g.key, label: g.label, count: 0 };
      out.push(head);
    }
    head.count += 1;
    out.push({ kind: 'item', row });
  }
  return out;
}

/**
 * Markdown list of the highlights: headings per book / work, one line per highlight with its
 * reference and colour (name). Contains no passage text.
 */
export function markdownList(rows: readonly HighlightRow[], names: ColorNames, lang: UiLang, t: T): string {
  const lines = [`# ${t('highlights.exportTitle')}`, ''];
  for (const r of groupRows(rows, lang)) {
    if (r.kind === 'head') {
      if (lines.at(-1) !== '') lines.push('');
      lines.push(`## ${r.label}`, '');
    } else {
      const style = r.row.style === 'underline' ? ` (${t('highlights.style.underline')})` : '';
      lines.push(`- ${rowRef(r.row, lang)} — ${colorName(t, r.row.color, names)}${style}`);
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** Selection after a click: plain = toggle one, shift = range from the anchor row. */
export function clickSelect(selected: ReadonlySet<number>, ids: readonly number[], id: number, anchor: number | null, shift: boolean): Set<number> {
  const next = new Set(selected);
  if (shift && anchor != null) {
    const a = ids.indexOf(anchor);
    const b = ids.indexOf(id);
    if (a >= 0 && b >= 0) {
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(ids[i]!);
      return next;
    }
  }
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export { MARK_COLORS };
