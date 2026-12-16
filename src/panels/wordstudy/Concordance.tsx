/**
 * Concordance (KWIC), virtualized: fixed row height, pages of `PAGE` rows fetched on demand while
 * scrolling. Mouse: click a row. Keyboard: arrows / Page / Home / End select, Enter shows the passage.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api, type AlignKind, type KwicRow, type OccFilter, type Testament } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { parseMorph } from '../lexicon/morph';
import { describeMorph } from '../lexicon/morphLabels';
import { kwicParts } from './kwic';
import { errorText } from '../../app/userData';
import { ITEM_ATTR, useFindItems } from '../../app/find/models';

const ROW_H = 30;
const PAGE = 100;
const OVERSCAN = 8;
const VIEW_ROWS = 14;

/** Keyword with the spaces that separate it from its context (cells trim their own edges). */
function kwCell(before: string, keyword: string, after: string): string {
  return `${/\s$/.test(before) ? ' ' : ''}${keyword}${/^\s/.test(after) ? ' ' : ''}`;
}

export interface ConcordanceQuery {
  testament: Testament;
  strong: number;
  version: string;
  book: number | null;
  kind: AlignKind | null;
  /** Occurrences behind a chart slice. */
  filter?: OccFilter | null;
}

export function Concordance({
  query,
  refLabel,
  onOpen,
  onTotal,
  rtl,
}: {
  query: ConcordanceQuery;
  refLabel: (row: KwicRow) => string;
  onOpen: (row: KwicRow) => void;
  onTotal: (n: number | null) => void;
  rtl: boolean;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const listRef = useRef<HTMLDivElement>(null);
  // The count with the query it belongs to. While the next query loads, the list keeps the last
  // count's height (blank rows) instead of collapsing to one row: the report around it no longer
  // jumps up and back down on every version, level, book or slice change.
  const [count, setCount] = useState<{ key: string; n: number } | null>(null);
  const [pages, setPages] = useState<Map<number, KwicRow[]>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [active, setActive] = useState(0);
  const loading = useRef(new Set<number>());
  // Scroll events arrive faster than frames: the visible window follows once per frame.
  const scrollFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  const onScroll = useCallback(() => {
    if (scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      if (listRef.current) setScrollTop(listRef.current.scrollTop);
    });
  }, []);
  const generation = useRef(0);
  const filterKey = query.filter ? JSON.stringify(query.filter) : '';
  const key = `${query.testament}|${query.strong}|${query.version}|${query.book}|${query.kind}|${filterKey}`;
  /** Rows of the current query, null until its first page arrives. */
  const total = count && count.key === key ? count.n : null;
  /** Rows the list is laid out for: the current count, or the last one while the next loads. */
  const shown = total ?? count?.n ?? 0;

  const load = useCallback(
    (page: number) => {
      if (loading.current.has(page)) return;
      loading.current.add(page);
      const gen = generation.current;
      api
        .wordConcordance(query.testament, query.strong, query.version, { book: query.book, kind: query.kind, filter: query.filter, offset: page * PAGE, limit: PAGE })
        .then((res) => {
          if (gen !== generation.current) return;
          setCount({ key, n: res.total });
          setPages((prev) => new Map(prev).set(page, res.rows));
          setError(null);
        })
        .catch((e) => {
          if (gen !== generation.current) return;
          setError(errorText(e, t));
          // A failed query does not keep the previous query's rows on screen.
          setCount((c) => (c && c.key === key ? c : null));
        })
        .finally(() => gen === generation.current && loading.current.delete(page));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `filterKey` covers query.filter; a new `t` must not reset the list
    [query.testament, query.strong, query.version, query.book, query.kind, filterKey, key],
  );

  useEffect(() => {
    generation.current += 1;
    loading.current = new Set();
    setPages(new Map());
    setActive(0);
    setScrollTop(0);
    if (listRef.current) listRef.current.scrollTop = 0;
    load(0);
  }, [key, load]);

  useEffect(() => onTotal(total), [total, onTotal]);

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last = Math.min(shown - 1, Math.floor(scrollTop / ROW_H) + VIEW_ROWS + OVERSCAN);
  useEffect(() => {
    if (total === null) return;
    for (let p = Math.floor(first / PAGE); p <= Math.floor(Math.max(first, last) / PAGE); p += 1) {
      if (!pages.has(p)) load(p);
    }
  }, [first, last, total, pages, load]);

  // Until the first page of the current query arrives, the rows are blanks (never the last query's).
  const rowAt = (i: number): KwicRow | undefined => (total === null ? undefined : pages.get(Math.floor(i / PAGE))?.[i % PAGE]);

  // Find on page searches every loaded row, not only the rendered window (`find/models.ts`).
  const findAttrs = useFindItems({
    count: total ?? 0,
    text: (i) => {
      const row = rowAt(i);
      return row ? `${refLabel(row)} ${row.text}` : '';
    },
    reveal: (i) => {
      const el = listRef.current;
      if (el) el.scrollTop = Math.max(0, i * ROW_H - (el.clientHeight - ROW_H) / 2);
    },
  });

  const moveTo = (i: number) => {
    if (total === null || total === 0) return;
    const next = Math.max(0, Math.min(total - 1, i));
    setActive(next);
    const el = listRef.current;
    if (!el) return;
    const top = next * ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
  };

  const onKey = (e: KeyboardEvent) => {
    const step = Math.max(1, Math.floor((listRef.current?.clientHeight ?? ROW_H * VIEW_ROWS) / ROW_H) - 1);
    const moves: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + step, PageUp: active - step, Home: 0, End: (total ?? 1) - 1 };
    if (e.key in moves) {
      e.preventDefault();
      moveTo(moves[e.key]!);
    } else if (e.key === 'Enter') {
      const row = rowAt(active);
      if (row) {
        e.preventDefault();
        onOpen(row);
      }
    }
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps -- a fresh cache per UI language
  const morphCache = useMemo(() => new Map<string, string>(), [uiLang]);
  const morphTitle = (code: string | null) => {
    if (!code) return '';
    let s = morphCache.get(code);
    if (s === undefined) {
      s = describeMorph(parseMorph(code, query.testament), uiLang).summary;
      morphCache.set(code, s);
    }
    return s;
  };

  const rows = [];
  for (let i = first; i <= last; i += 1) {
    const row = rowAt(i);
    const id = `kwic-${query.strong}-${i}`;
    if (!row) {
      rows.push(<div key={i} id={id} className="ws-kwic-row placeholder" style={{ top: i * ROW_H }} />);
      continue;
    }
    const parts = kwicParts(row);
    const missing = row.text === '';
    rows.push(
      <div
        key={i}
        id={id}
        {...{ [ITEM_ATTR]: String(i) }}
        role="option"
        aria-selected={i === active}
        className={`ws-kwic-row${i === active ? ' active' : ''}${parts.found ? '' : ' nokw'}`}
        style={{ top: i * ROW_H }}
        dir={rtl ? 'rtl' : undefined}
        onClick={() => {
          setActive(i);
          onOpen(row);
        }}
        title={morphTitle(row.morph)}
      >
        <span className="ws-kwic-ref" dir="ltr">
          {refLabel(row)}
        </span>
        <span className="ws-kwic-before">
          <bdi>{parts.before.trimEnd()}</bdi>
        </span>
        <span className="ws-kwic-kw">{kwCell(parts.before, parts.keyword, parts.after)}</span>
        <span className="ws-kwic-after">{missing ? t('wordstudy.kwic.missing') : parts.found ? parts.after.trimStart() : parts.after}</span>
        {row.kind && row.kind !== 'sicher' && (
          <span className={`ws-kind ${row.kind}`} dir="ltr">
            {t(`wordstudy.align.${row.kind}`)}
          </span>
        )}
      </div>,
    );
  }

  return (
    <div className="ws-kwic">
      {error && <p className="error">{error}</p>}
      <div
        ref={listRef}
        {...findAttrs}
        className="ws-kwic-list"
        role="listbox"
        tabIndex={0}
        aria-label={t('wordstudy.section.concordance')}
        aria-activedescendant={total ? `kwic-${query.strong}-${active}` : undefined}
        onKeyDown={onKey}
        onScroll={onScroll}
        aria-busy={total === null || undefined}
        style={{ height: Math.min(VIEW_ROWS, Math.max(shown, 1)) * ROW_H + 2 }}
      >
        <div className="ws-kwic-space" style={{ height: shown * ROW_H }}>
          {rows}
        </div>
      </div>
    </div>
  );
}
