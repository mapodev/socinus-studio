/**
 * Suche: Reiter Bibel | Werke | Grundtext | Bedeutung. Eingabe mit Syntaxhilfe und Verlauf, Treffer virtualisiert und
 * seitenweise nachgeladen; Klick auf einen Bibeltreffer setzt die Stelle der Verknüpfungsgruppe.
 */
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { CircleHelp, Search, X } from 'lucide-react';
import {
  api,
  type BibleSearchPage,
  type BookInfo,
  type SearchScope,
  type Seg,
  type StrongHit,
  type Testament,
  type VersionInfo,
  type WorkCount,
  type WorkFacet,
  type WorkHit,
} from '../../ipc/api';
import { useLinks, useSettings } from '../../app/store';
import { VersionOptions } from '../../app/VersionOptions';
import { useT } from '../../app/i18n';
import { chapterVerse } from '../../core/bibleref';
import { getDockApi, openPanel, openWork } from '../../app/workspaceApi';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { parseQuery, parseStrong } from './query';
import { pushHistory, useSearchHistory } from './history';
import { clearSearchHistory } from '../../app/undo/handlers/search';
import { BookChart } from './BookChart';
import { VirtualList } from '../../app/virtual/VirtualList';
import { LangBadge } from '../lexicon/LangBadge';
import { MeaningTab } from './MeaningTab';
import { DidYouMean } from './DidYouMean';
import { ImportedTab } from './ImportedTab';
import './texts';
import './search.css';
import { versionLabel } from '../../ipc/modules';
import { PresentButton } from '../slides/PresentMenu';
import { anchorPoint } from '../../app/contextmenu/detect';
import { isContextMenuKey, openContextMenu } from '../../app/contextmenu/open';
import type { SearchHitTarget } from '../../app/contextmenu/types';
import './ctxItems';
import { useDialogFocus } from '../../app/focusTrap';
import { HitsInSelect, OpenInButton, ReferenceCard, useHitsTarget, useTypedReference, useVersesIn } from './HitsIn';
import { bookNameLabel } from '../reader/bookLabels';
import { Floating } from '../../app/floating';
import { SaveSearchButton, SavedSearchesMenu, useSavedRun, useSavedRunTab } from './saved/SavedSearches';
import { errorText } from '../../app/userData';
import { backendNote } from './backendNote';
import { RangeSelect, spansOfKey, useSavedRanges } from './RangeSelect';
import { extractInlineRange } from './inlineRange';
import { appendAt, PageGate } from './paging';
import { HitAnalysisView, KwicView, openVerse, ViewSwitch, type HitView } from './analysis/ViewSwitch';
import { useTabResults } from './analysis/results';
import type { HitSource } from '../../ipc/hits';

const GrammarTab = lazy(() => import('./grammar/GrammarTab').then((m) => ({ default: m.GrammarTab })));

const PAGE = 50;
type Tab = 'bible' | 'works' | 'strong' | 'grammar' | 'meaning' | 'imported';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

function Marked({ segs }: { segs: Seg[] }) {
  return (
    <>
      {segs.map((s, i) => (s.h ? <mark key={i}>{s.t}</mark> : <span key={i}>{s.t}</span>))}
    </>
  );
}

function SyntaxHelp({ id, anchor, onClose }: { id: string; anchor: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, true, { onClose });
  return (
    <Floating id={id} anchor={anchor} matchWidth gap={4} floatingRef={ref} className="search-pop" role="dialog" aria-label={t('search.help.title')}>
      <div className="search-pop-head">
        <strong>{t('search.help.title')}</strong>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('app.close')} title={t('app.close')}>
          <X size={14} />
        </button>
      </div>
      <ul>
        {['and', 'phrase', 'or', 'not', 'wild', 'near', 'strong', 'range', 'caps'].map((k) => (
          <li key={k}>{t(`search.help.${k}`)}</li>
        ))}
      </ul>
    </Floating>
  );
}

interface InputProps {
  value: string;
  onChange: (v: string) => void;
  onCommit: () => void;
  placeholder: string;
  history: string[];
  onClearHistory: () => void;
  notes: string[];
}

function SearchInput({ value, onChange, onCommit, placeholder, history, onClearHistory, notes }: InputProps) {
  const t = useT();
  const [help, setHelp] = useState(false);
  const [focus, setFocus] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const shown = history.filter((h) => h !== value && h.toLowerCase().startsWith(value.trim().toLowerCase())).slice(0, 8);
  return (
    <div className="search-input-wrap">
      <div ref={box} className="search-input">
        <Search size={15} />
        <input
          autoFocus
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocus(true)}
          onBlur={() => setTimeout(() => setFocus(false), 120)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onCommit();
            if (e.key === 'Escape') setFocus(false);
          }}
        />
        {value && (
          <button type="button" className="icon-btn" onClick={() => onChange('')} aria-label={t('search.clear')} title={t('search.clear')}>
            <X size={14} />
          </button>
        )}
        <button type="button" className="icon-btn" onClick={() => setHelp((h) => !h)} aria-label={t('search.help')} title={t('search.help')} aria-pressed={help} aria-expanded={help} aria-controls={help ? helpId : undefined}>
          <CircleHelp size={15} />
        </button>
      </div>
      {help && <SyntaxHelp id={helpId} anchor={box} onClose={() => setHelp(false)} />}
      {focus && shown.length > 0 && (
        <Floating anchor={box} matchWidth gap={4} className="search-history" role="listbox" aria-label={t('search.history')}>
          {shown.map((h) => (
            <button key={h} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onChange(h)}>
              {h}
            </button>
          ))}
          <button type="button" className="clear" onMouseDown={(e) => e.preventDefault()} onClick={onClearHistory}>
            {t('search.history.clear')}
          </button>
        </Floating>
      )}
      {notes.map((n) => (
        <div key={n} className="search-note">
          {n}
        </div>
      ))}
    </div>
  );
}


const EMPTY_PAGE: BibleSearchPage = { total: 0, byBook: [], hits: [], more: false, protected: false, ms: 0 };

function BibleTab({ props, mode }: { props: PanelProps; mode: 'bible' | 'strong' }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const setPassage = useLinks((s) => s.setPassage);
  const [group] = usePanelGroup(props);

  const [input, setInput] = useState((props.params.query as string | undefined) ?? '');
  useEffect(() => {
    const q = props.params.query as string | undefined;
    if (q) setInput(q);
  }, [props.params.query]);
  const [history, setHistory] = useSearchHistory();
  const [version, setVersion] = useState((props.params.version as string | undefined) ?? defaultVersion);
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  /** Language of the searched edition (Hebrew hits read right to left). */
  const versionLang = versions.find((v) => v.code === version)?.lang;
  const [books, setBooks] = useState<BookInfo[]>([]);
  const [scope, setScope] = useState<SearchScope>({});
  /** Named search range (`builtin:…`/`saved:…`, '' = all books), applied on top of `scope`. */
  const [range, setRange] = useState('');
  const [savedRanges] = useSavedRanges();
  const [page, setPage] = useState<BibleSearchPage>(EMPTY_PAGE);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<StrongHit[]>([]);
  const [picked, setPicked] = useState<{ testament: Testament; number: number } | null>(null);
  const [gate] = useState(() => new PageGate());
  // Errors are worded in the current UI language without searching again on a language switch.
  const searchError = useEffectEvent((e: unknown) => setError(errorText(e, t)));
  const savedNote = useSavedRun(props, [mode], (r) => {
    setInput(r.query);
    if (r.filters.version) setVersion(r.filters.version);
    setScope(r.filters.scope ?? {});
    setRange(r.filters.range ?? '');
    setPicked(r.filters.strong ?? null);
  });

  const debounced = useDebounced(input, 200);
  /** `in:Paulusbriefe` typed into the field: cut from the query, it replaces the picked range. */
  const inline = useMemo(() => extractInlineRange(debounced, uiLang, savedRanges), [debounced, uiLang, savedRanges]);
  const queryText = inline.rest;
  const rangeSpans = useMemo(() => inline.spans ?? spansOfKey(range, savedRanges), [inline.spans, range, savedRanges]);
  const effScope = useMemo<SearchScope>(() => (rangeSpans ? { ...scope, ranges: rangeSpans } : scope), [scope, rangeSpans]);
  const parsed = useMemo(() => parseQuery(queryText), [queryText]);
  const typedStrong = useMemo(() => parseStrong(queryText), [queryText]);
  const strongTarget = mode === 'strong' ? (typedStrong ?? picked) : typedStrong;
  const textMode = strongTarget == null && mode === 'bible';

  useEffect(() => {
    api.listVersions().then(setVersions).catch(() => undefined);
  }, []);
  useEffect(() => {
    api.listBooks(version).then(setBooks).catch(() => setBooks([]));
  }, [version]);

  const bookLabel = useCallback((b: BookInfo) => bookNameLabel(b, undefined, uiLang), [uiLang]);
  const hitsTarget = useHitsTarget(version, versions);
  const hitIds = useMemo(() => page.hits.map((h) => h.canonId), [page.hits]);
  const altVerses = useVersesIn(hitsTarget?.code ?? null, hitIds);
  const typedRef = useTypedReference(queryText, uiLang);
  const bookName = useCallback((id: number) => {
    const b = books.find((x) => x.book === id);
    return b ? bookLabel(b) : String(id);
  }, [books, bookLabel]);

  const fetchPage = useCallback(
    (offset: number, stats: boolean): Promise<BibleSearchPage> =>
      strongTarget
        ? api.searchStrong(version, strongTarget.testament, strongTarget.number, effScope, offset, PAGE, stats)
        : api.searchBible(version, parsed.query, effScope, offset, PAGE, stats),
    [strongTarget, version, effScope, parsed],
  );

  const [view, setView] = useState<HitView>('list');
  /** The search as a hit source (analysis, set operations), null while nothing runs. */
  const hitSource = useMemo<HitSource | null>(() => {
    if (strongTarget) return { kind: 'strong', version, testament: strongTarget.testament, number: strongTarget.number, scope: effScope };
    if (textMode && parsed.error == null && queryText.trim()) return { kind: 'bible', version, query: parsed.query, scope: effScope };
    return null;
  }, [strongTarget, textMode, parsed, queryText, version, effScope]);
  const hitLabel = strongTarget ? `${strongTarget.testament === 'OT' ? 'H' : 'G'}${strongTarget.number}` : debounced.trim();
  const publish = useTabResults((s) => s.publish);
  useEffect(() => {
    if (loading || error) return;
    publish(mode, hitSource && page.total > 0 ? { label: hitLabel, source: hitSource, total: page.total } : null);
  }, [publish, hitLabel, hitSource, page.total, loading, error, mode]);

  // Neue Suche bei Änderung von Eingabe, Ausgabe oder Bereich.
  useEffect(() => {
    const runnable = inline.unknown.length === 0 && (strongTarget != null || (textMode && parsed.error == null));
    if (!runnable) {
      gate.clear();
      setPage(EMPTY_PAGE);
      setLoading(false);
      setError(null);
      return;
    }
    // Until the first page is in, no further page is fetched (it would continue the old list); after
    // a failed first page none is, the list on screen is not this search's.
    const id = gate.start();
    setLoading(true);
    fetchPage(0, true)
      .then((p) => {
        if (!gate.isCurrent(id)) return;
        setPage(p);
        setError(null);
        gate.settle(id);
      })
      .catch((e) => gate.isCurrent(id) && searchError(e))
      .finally(() => gate.isCurrent(id) && setLoading(false));
  }, [fetchPage, inline.unknown.length, strongTarget, textMode, parsed.error, gate]);

  // Lexikon-Kandidaten im Reiter Grundtext.
  useEffect(() => {
    if (mode !== 'strong' || typedStrong || parsed.error != null) {
      setEntries([]);
      return;
    }
    let alive = true;
    api
      .searchStrongEntries(parsed.firstWord, 20, uiLang)
      .then((e) => alive && setEntries(e))
      .catch(() => alive && setEntries([]));
    return () => {
      alive = false;
    };
  }, [mode, typedStrong, parsed, uiLang]);

  const loadMore = useCallback(() => {
    if (!page.more) return;
    const id = gate.claim();
    if (id === null) return;
    const offset = page.hits.length;
    fetchPage(offset, false)
      .then((p) => {
        if (!gate.isCurrent(id)) return;
        setPage((old) => {
          const hits = appendAt(old.hits, offset, p.hits);
          return hits === old.hits ? old : { ...old, hits, more: p.more, ms: p.ms };
        });
      })
      .catch((e) => gate.isCurrent(id) && setError(errorText(e, t)))
      .finally(() => gate.settle(id));
  }, [page.more, page.hits.length, fetchPage, gate, t]);

  const commit = () => setHistory(pushHistory(input));
  const go = (h: BibleSearchPage['hits'][number]) => {
    commit();
    setPassage(group ?? 'A', { book: h.book, chapter: h.chapter, verse: h.verse });
    const dock = getDockApi();
    if (dock && !dock.panels.some((p) => p.api.component === 'reader')) openPanel('reader', { version });
  };

  const hitTarget = (h: BibleSearchPage['hits'][number]): SearchHitTarget => ({ kind: 'searchHit', canonId: h.canonId, version, query: debounced, group, open: () => go(h) });

  const notes = [
    ...(inline.unknown.length > 0 ? [t('search.inlineRange.unknown', { parts: inline.unknown.join(', ') })] : []),
    ...(debounced.trim() && textMode && parsed.error && inline.unknown.length === 0 ? [t(`search.err.${parsed.error}`)] : []),
    ...(textMode ? parsed.warnings.map((w) => t(`search.warn.${w}`)) : []),
    ...(error ? [backendNote(error, t)] : []),
  ];

  const nt = books.some((b) => b.testament === 'NT');
  const ot = books.some((b) => b.testament === 'OT');
  const single = scope.bookFrom != null && scope.bookFrom === scope.bookTo;
  const setBook = (key: 'bookFrom' | 'bookTo', v: string) =>
    setScope((s) => {
      const n = { ...s, [key]: v === '' ? undefined : Number(v) } as SearchScope;
      if (n.bookFrom !== n.bookTo) {
        delete n.chapterFrom;
        delete n.chapterTo;
      }
      return n;
    });
  const protectedEdition = versions.find((v) => v.code === version)?.protected ?? false;
  /** A free edition for verse text where the searched one is protected (analysis list). */
  const freeVersion = versions.some((v) => v.code === defaultVersion && !v.protected) ? defaultVersion : 'LUT1912';
  const chapterCount = single ? (books.find((b) => b.book === scope.bookFrom)?.chapterCount ?? 0) : 0;

  return (
    <>
      <SearchInput
        value={input}
        onChange={setInput}
        onCommit={commit}
        placeholder={t(`search.placeholder.${mode}`)}
        history={history}
        onClearHistory={() => {
          clearSearchHistory();
          setHistory([]);
        }}
        notes={notes}
      />
      <div className="search-filters">
        <select aria-label={t('search.version')} value={version} onChange={(e) => { setVersion(e.target.value); setScope({}); }}>
          <VersionOptions versions={versions} label={(v) => `${versionLabel(v)} · ${v.title}${v.module ? ` · ${t('modules.badge')}` : ''}`} />
        </select>
        <HitsInSelect version={version} versions={versions} />
        <select
          aria-label={t('search.scope.all')}
          value={scope.testament ?? ''}
          onChange={(e) => setScope((s) => ({ ...s, testament: (e.target.value || undefined) as Testament | undefined }))}
        >
          <option value="">{t('search.scope.all')}</option>
          {ot && <option value="OT">{t('search.scope.OT')}</option>}
          {nt && <option value="NT">{t('search.scope.NT')}</option>}
        </select>
        <select aria-label={t('search.scope.from')} value={scope.bookFrom ?? ''} onChange={(e) => setBook('bookFrom', e.target.value)}>
          <option value="">{t('search.scope.from')}</option>
          {books.map((b) => (
            <option key={b.book} value={b.book}>
              {bookLabel(b)}
            </option>
          ))}
        </select>
        <select aria-label={t('search.scope.to')} value={scope.bookTo ?? ''} onChange={(e) => setBook('bookTo', e.target.value)}>
          <option value="">{t('search.scope.to')}</option>
          {books.map((b) => (
            <option key={b.book} value={b.book}>
              {bookLabel(b)}
            </option>
          ))}
        </select>
        {single && chapterCount > 1 && (
          <span className="search-chapters">
            {t('search.scope.chapters')}
            <input type="number" aria-label={t('search.scope.chapterFrom')} min={1} max={chapterCount} value={scope.chapterFrom ?? ''} onChange={(e) => setScope((s) => ({ ...s, chapterFrom: e.target.value ? Number(e.target.value) : undefined }))} />
            –
            <input type="number" aria-label={t('search.scope.chapterTo')} min={1} max={chapterCount} value={scope.chapterTo ?? ''} onChange={(e) => setScope((s) => ({ ...s, chapterTo: e.target.value ? Number(e.target.value) : undefined }))} />
          </span>
        )}
        <RangeSelect value={range} onChange={setRange} />
        {inline.labels.length > 0 && inline.unknown.length === 0 && (
          <span className="search-inline-range" role="status">
            {t('search.inlineRange', { names: inline.labels.join(' + ') })}
          </span>
        )}
        {(Object.keys(scope).length > 0 || range !== '') && (
          <button
            type="button"
            className="search-link"
            onClick={() => {
              setScope({});
              setRange('');
            }}
          >
            {t('search.scope.reset')}
          </button>
        )}
        <SaveSearchButton draft={{ kind: mode, query: input, filters: { version, scope, ...(range ? { range } : {}), strong: mode === 'strong' && !typedStrong ? (picked ?? undefined) : undefined } }} />
      </div>
      {savedNote}

      {mode === 'strong' && !typedStrong && entries.length > 0 && (
        <div className="search-entries" aria-label={t('search.strong.entries')}>
          {entries.map((e) => {
            const id = `${e.testament === 'OT' ? 'H' : 'G'}${e.number}`;
            const on = picked?.number === e.number && picked.testament === e.testament;
            return (
              <button key={id} type="button" className={on ? 'on' : ''} onClick={() => setPicked({ testament: e.testament, number: e.number })}>
                <span className="strong-no">{id}</span> <span className="lemma">{e.lemma}</span>{' '}
                <span className="muted">
                  {e.gloss?.text}
                  <LangBadge text={e.gloss} />
                </span>
              </button>
            );
          })}
        </div>
      )}

      {textMode && typedRef && <ReferenceCard hit={typedRef} version={version} versions={versions} group={group} />}
      <div className="search-status">
        {loading ? (
          <span className="muted">{t('search.loading')}</span>
        ) : strongTarget || (textMode && parsed.error == null && debounced.trim()) ? (
          <>
            <strong>{page.total === 1 ? t('search.total1') : t('search.total', { n: page.total.toLocaleString(uiLang) })}</strong>
            {strongTarget && <span className="strong-no">{`${strongTarget.testament === 'OT' ? 'H' : 'G'}${strongTarget.number}`}</span>}
            <span className="muted">{t('search.ms', { ms: page.ms })}</span>
            {protectedEdition && <span className="muted">{t('search.protected')}</span>}
            <span className="search-present">
              <PresentButton
                disabled={page.hits.length === 0}
                context={
                  strongTarget
                    ? { kind: 'word', testament: strongTarget.testament, number: strongTarget.number }
                    : { kind: 'search', query: debounced.trim(), canonIds: page.hits.slice(0, 20).map((h) => h.canonId), total: page.total, version }
                }
              />
            </span>
            {page.total > 0 && <ViewSwitch value={view === 'kwic' && !textMode ? 'list' : view} onChange={setView} kwic={textMode} />}
          </>
        ) : null}
      </div>

      {view === 'analysis' && hitSource && page.total > 0 ? (
        <Suspense fallback={<p className="muted search-empty">{t('search.loading')}</p>}>
          <HitAnalysisView
            source={hitSource}
            tab={mode}
            label={hitLabel}
            bookName={bookName}
            textVersion={protectedEdition ? freeVersion : version}
            textLang={protectedEdition ? versions.find((v) => v.code === freeVersion)?.lang : versionLang}
            edition={(() => { const v = versions.find((x) => x.code === version); return v ? versionLabel(v) : version; })()}
            onOpen={(id) => {
              commit();
              openVerse(group, id, version);
            }}
          />
        </Suspense>
      ) : view === 'kwic' && textMode && page.total > 0 ? (
        <Suspense fallback={<p className="muted search-empty">{t('search.loading')}</p>}>
          <KwicView hits={page.hits} total={page.total} more={page.more} onLoadMore={loadMore} onOpen={(i) => go(page.hits[i]!)} protectedText={protectedEdition} textLang={versionLang} />
        </Suspense>
      ) : (
      <>
      {page.byBook.length > 0 && books.length > 0 && (
        <div className="search-chart-box" title={t('search.chart')}>
          <BookChart
            books={books}
            counts={page.byBook}
            selected={single ? scope.bookFrom! : null}
            label={bookLabel}
            tooltip={(book, n) => t('search.chart.book', { book, n })}
            title={t('search.chart')}
            onPick={(b) => setScope((s) => (b == null ? { testament: s.testament } : { testament: s.testament, bookFrom: b, bookTo: b }))}
          />
        </div>
      )}

      {page.hits.length === 0 && !loading && !error && (strongTarget || (textMode && parsed.error == null && debounced.trim())) && <p className="muted search-empty">{t('search.none')}</p>}
      <DidYouMean
        text={queryText}
        target={protectedEdition ? null : { kind: 'bible', version }}
        active={textMode && !loading && !error && parsed.error == null && inline.unknown.length === 0 && page.total === 0 && queryText.trim() !== ''}
        onPick={(s) => setInput([s, ...inline.raw].join(' '))}
      />
      <VirtualList
        count={page.hits.length}
        rowHeight={hitsTarget ? 112 : 66}
        resetKey={fetchPage}
        onNearEnd={loadMore}
        render={(i) => {
          const h = page.hits[i]!;
          const inTarget = hitsTarget ? altVerses.get(h.canonId) : undefined;
          return (
            <div className="search-hit-row">
            <button
              type="button"
              className="search-hit"
              onClick={() => go(h)}
              onContextMenu={(e) => {
                e.preventDefault();
                void openContextMenu(hitTarget(h), { x: e.clientX, y: e.clientY });
              }}
              onKeyDown={(e) => {
                if (!isContextMenuKey(e)) return;
                e.preventDefault();
                void openContextMenu(hitTarget(h), { ...anchorPoint(e.currentTarget), keyboard: true });
              }}
            >
              <span className="ref">
                {bookName(h.book)} {chapterVerse(h.chapter, h.verse, uiLang)}
              </span>
              <span className="txt" lang={versionLang}>
                <Marked segs={h.segs} />
              </span>
              {hitsTarget && (
                <span className="alt" lang={hitsTarget.lang}>
                  {inTarget === undefined ? '…' : (inTarget ?? t('lookup.missing', { edition: versionLabel(hitsTarget) }))}
                </span>
              )}
            </button>
            {hitsTarget && <OpenInButton edition={hitsTarget} passage={h} group={group} />}
            </div>
          );
        }}
      />
      </>
      )}
    </>
  );
}

type Row = { kind: 'head'; workId: number; title: string; count: number | null } | { kind: 'hit'; hit: WorkHit };

function WorksTab({ props }: { props: PanelProps }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  void group;
  const [input, setInput] = useState((props.params.query as string | undefined) ?? '');
  useEffect(() => {
    const q = props.params.query as string | undefined;
    if (q) setInput(q);
  }, [props.params.query]);
  const [history, setHistory] = useSearchHistory();
  const [facets, setFacets] = useState<WorkFacet[]>([]);
  const [lang, setLang] = useState('');
  const [author, setAuthor] = useState('');
  const [workId, setWorkId] = useState<number | null>(null);
  const [hits, setHits] = useState<WorkHit[]>([]);
  const [works, setWorks] = useState<WorkCount[]>([]);
  const [total, setTotal] = useState(0);
  const [more, setMore] = useState(false);
  const [ms, setMs] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gate] = useState(() => new PageGate());
  // Errors are worded in the current UI language without searching again on a language switch.
  const searchError = useEffectEvent((e: unknown) => setError(errorText(e, t)));
  const savedNote = useSavedRun(props, ['works'], (r) => {
    setInput(r.query);
    setLang(r.filters.lang ?? '');
    setAuthor(r.filters.author ?? '');
    setWorkId(r.filters.workId ?? null);
  });

  const debounced = useDebounced(input, 250);
  const parsed = useMemo(() => parseQuery(debounced), [debounced]);

  useEffect(() => {
    api.searchWorkFacets().then(setFacets).catch(() => undefined);
  }, []);

  const langs = useMemo(() => [...new Set(facets.map((f) => f.lang))], [facets]);
  const authors = useMemo(
    () => [...new Set(facets.filter((f) => !lang || f.lang === lang).map((f) => f.author).filter((a): a is string => !!a))].sort(),
    [facets, lang],
  );
  const workOptions = useMemo(() => facets.filter((f) => (!lang || f.lang === lang) && (!author || f.author === author)), [facets, lang, author]);
  const pickedWork = facets.find((f) => f.id === workId);

  const filter = useMemo(() => ({ lang: lang || undefined, author: author || undefined, workId: workId ?? undefined }), [lang, author, workId]);
  const run = useCallback((offset: number) => api.searchWorks(parsed.query, filter, offset, PAGE), [parsed, filter]);

  useEffect(() => {
    if (parsed.error != null) {
      gate.clear();
      setHits([]);
      setWorks([]);
      setTotal(0);
      setMore(false);
      setLoading(false);
      setError(null);
      return;
    }
    const id = gate.start();
    setLoading(true);
    run(0)
      .then((p) => {
        if (!gate.isCurrent(id)) return;
        setHits(p.hits);
        setWorks(p.works);
        setTotal(p.total);
        setMore(p.more);
        setMs(p.ms);
        setError(null);
        gate.settle(id);
      })
      .catch((e) => gate.isCurrent(id) && searchError(e))
      .finally(() => gate.isCurrent(id) && setLoading(false));
  }, [run, parsed.error, gate]);

  const loadMore = useCallback(() => {
    if (!more) return;
    const id = gate.claim();
    if (id === null) return;
    const offset = hits.length;
    run(offset)
      .then((p) => {
        if (!gate.isCurrent(id)) return;
        setHits((old) => appendAt(old, offset, p.hits));
        setMore(p.more);
      })
      .catch((e) => gate.isCurrent(id) && setError(errorText(e, t)))
      .finally(() => gate.settle(id));
  }, [more, hits.length, run, gate, t]);

  const counts = useMemo(() => new Map(works.map((w) => [w.workId, w.count])), [works]);
  const rows = useMemo(() => {
    const out: Row[] = [];
    let last = -1;
    for (const hit of hits) {
      if (hit.workId !== last) {
        out.push({ kind: 'head', workId: hit.workId, title: hit.workTitle, count: counts.get(hit.workId) ?? null });
        last = hit.workId;
      }
      out.push({ kind: 'hit', hit });
    }
    return out;
  }, [hits, counts]);

  const commit = () => setHistory(pushHistory(input));
  const active = debounced.trim() !== '' && parsed.error == null;
  const notes = [
    ...(debounced.trim() && parsed.error ? [t(`search.err.${parsed.error}`)] : []),
    ...parsed.warnings.map((w) => t(`search.warn.${w}`)),
    ...(error ? [backendNote(error, t)] : []),
  ];

  return (
    <>
      <SearchInput
        value={input}
        onChange={setInput}
        onCommit={commit}
        placeholder={t('search.placeholder.works')}
        history={history}
        onClearHistory={() => {
          clearSearchHistory();
          setHistory([]);
        }}
        notes={notes}
      />
      <div className="search-filters">
        <select aria-label={t('search.works.lang')} value={lang} onChange={(e) => { setLang(e.target.value); setAuthor(''); setWorkId(null); }}>
          <option value="">{t('search.works.lang')}: {t('search.works.any')}</option>
          {langs.map((l) => (
            <option key={l} value={l}>
              {l.toUpperCase()}
            </option>
          ))}
        </select>
        <select aria-label={t('search.works.author')} value={author} onChange={(e) => { setAuthor(e.target.value); setWorkId(null); }}>
          <option value="">{t('search.works.author')}: {t('search.works.any')}</option>
          {authors.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <select aria-label={t('search.works.work')} value={workId ?? ''} onChange={(e) => setWorkId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">{t('search.works.work')}: {t('search.works.any')}</option>
          {workOptions.map((w) => (
            <option key={w.id} value={w.id}>
              {w.title} ({w.lang})
            </option>
          ))}
        </select>
        <SaveSearchButton draft={{ kind: 'works', query: input, filters: { lang, author, workId: workId ?? undefined, work: pickedWork?.slug ? { slug: pickedWork.slug, lang: pickedWork.lang, title: pickedWork.title } : undefined } }} />
      </div>
      {savedNote}
      <div className="search-status">
        {loading ? (
          <span className="muted">{t('search.loading')}</span>
        ) : active ? (
          <>
            <strong>{total === 1 ? t('search.total1') : t('search.total', { n: total.toLocaleString(uiLang) })}</strong>
            <span className="muted">{t('search.ms', { ms })}</span>
            <span className="muted">{t('search.protected')}</span>
          </>
        ) : null}
      </div>
      {works.length > 1 && (
        <div className="search-entries" aria-label={t('search.works.counts')} title={t('search.works.counts')}>
          {works.slice(0, 12).map((w) => (
            <button key={w.workId} type="button" onClick={() => setWorkId(w.workId)}>
              {w.title} <span className="muted">{w.lang.toUpperCase()} · {w.count}</span>
            </button>
          ))}
        </div>
      )}
      {hits.length === 0 && !loading && !error && active && <p className="muted search-empty">{t('search.none')}</p>}
      <DidYouMean text={debounced} target={{ kind: 'works', lang: lang || uiLang }} active={active && !loading && !error && total === 0} onPick={setInput} />
      <VirtualList
        count={rows.length}
        rowHeight={74}
        resetKey={run}
        onNearEnd={loadMore}
        render={(i) => {
          const r = rows[i]!;
          if (r.kind === 'head') {
            return (
              <div className="search-work-head">
                <span>{r.title}</span>
                {r.count != null && <span className="muted">{t('search.works.count', { n: r.count })}</span>}
              </div>
            );
          }
          const h = r.hit;
          return (
            <button
              type="button"
              className="search-hit"
              onClick={() => {
                commit();
                openWork(h.workId, h.blockId);
              }}
            >
              <span className="ref">
                {h.sectionTitle ?? h.workTitle}
                {h.kind === 'footnote' ? ` · ${t('search.works.footnote')}` : ''}
              </span>
              <span className="txt">
                <Marked segs={h.segs} />
              </span>
            </button>
          );
        }}
      />
    </>
  );
}

export function SearchPanel(props: PanelProps) {
  const t = useT();
  const [tab, setTab] = useState<Tab>((props.params.tab as Tab | undefined) ?? 'bible');
  useEffect(() => {
    const p = props.params.tab as Tab | undefined;
    if (p) setTab(p);
    // `grammarAt`: "Find this lemma" from the reader opens the grammar tab even if it was left.
  }, [props.params.tab, props.params.grammarAt]);
  useSavedRunTab(props, setTab);
  return (
    <div className="panel search-panel">
      <PanelHeader props={props}>
        <div className="search-tabs" role="tablist">
          {(['bible', 'works', 'strong', 'grammar', 'meaning', 'imported'] as Tab[]).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              {t(`search.tab.${k}`)}
            </button>
          ))}
        </div>
        <SavedSearchesMenu props={props} />
      </PanelHeader>
      <div className="search-body">
        {tab === 'works' ? (
          <WorksTab key="works" props={props} />
        ) : tab === 'meaning' ? (
          <MeaningTab key="meaning" props={props} />
        ) : tab === 'imported' ? (
          <ImportedTab key="imported" props={props} />
        ) : tab === 'grammar' ? (
          <Suspense fallback={<p className="muted search-empty">{t('search.loading')}</p>}>
            <GrammarTab key="grammar" props={props} />
          </Suspense>
        ) : (
          <BibleTab key={tab} props={props} mode={tab === 'strong' ? 'strong' : 'bible'} />
        )}
      </div>
    </div>
  );
}
