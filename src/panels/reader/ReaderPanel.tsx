/**
 * Bible reader (PLAN §5.2): read, parallel and interlinear modes; headings, layout, red letters,
 * notes, cross references, Strong hover; keyboard navigation, passage grid, per-panel history,
 * font size, verse selection (⌘ for multiple) that sets the passage of the link group.
 *
 * Passage numbering: `book`/`chapter` are the reader's chapter, `verse`/`verseTo` canon (KJV) verse
 * numbers, like the command palette sets them; the reader maps them to local verses via `verse_map`.
 */
import './reader.css';
import './texts';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { AArrowDown, AArrowUp, ArrowLeft, ArrowRight, BookOpenText, ChevronDown, ChevronLeft, ChevronRight, Columns3, PanelRight, Rows3, X } from 'lucide-react';
import { api, type BookInfo, type VersionInfo } from '../../ipc/api';
import { readerApi, type ChapterData, type InterlinearData, type MappedVerse, type ReaderVerse, type VerseNote, type VersionColumn } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';
import { useLinks, useSettings, type Passage } from '../../app/store';
import { useT } from '../../app/i18n';
import { openPanel } from '../../app/workspaceApi';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { ChapterView, type VerseHandlers } from './ChapterView';
import { contextApi, type HeatVerse } from '../../ipc/context';
import { ContextRail } from '../context/ContextRail';
import { canonOfPassage, heatByVerse, railMode } from '../context/rail';
import { useRail } from '../context/railStore';
import { InterlinearView } from './InterlinearView';
import { ParallelView } from './ParallelView';
import { PassagePicker, bookLong, type PickTarget } from './PassagePicker';
import { NotePopover, StrongTooltip, anchorOf, type Anchor } from './Popovers';
import { emptyHistory, goBack, goForward, pushHistory, type History } from './history';
import { alignParallel } from './parallel';
import { buildLookups, entriesForToken, entryForWord, mergeLookups, type WordEntry } from './words';
import { openPresentMenu } from '../slides/PresentMenu';

type Mode = 'read' | 'parallel' | 'interlinear';

const DEFAULT_FONT = 18;
/** Same limit as `MAX_PARALLEL` in src-tauri/src/commands/reader.rs. */
const MAX_PARALLEL = 6;

function defaultParallel(version: string): string[] {
  const second = version === 'LUT1912' ? 'RNT1630' : 'LUT1912';
  return [...new Set([version, second, 'KJV'])];
}

/** Canon verses of a passage (`verse`..`verseTo`) in the reader's chapter. */
function passageCanon(p: Passage): Set<number> {
  const out = new Set<number>();
  if (p.verse == null) return out;
  const base = p.book * 1_000_000 + p.chapter * 1000;
  for (let v = p.verse; v <= Math.max(p.verse, p.verseTo ?? p.verse); v += 1) out.add(base + v);
  return out;
}

/** Local verse numbers of the chapter whose canon IDs meet `canon`. */
function localVerses(data: ChapterData | null, canon: ReadonlySet<number>): Set<number> {
  return new Set((data?.verses ?? []).filter((v) => v.canonIds.some((id) => canon.has(id))).map((v) => v.verse));
}

export function ReaderPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const fontSize = useSettings((s) => s.fontSize);
  const setFontSize = useSettings((s) => s.setFontSize);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const version = (props.params.version as string | undefined) ?? defaultVersion;
  const mode = (props.params.mode as Mode | undefined) ?? 'read';
  const parallelVersions = (props.params.parallel as string[] | undefined) ?? defaultParallel(version);
  const linked = useLinks((s) => (group ? s.passage[group] : null));
  const setPassage = useLinks((s) => s.setPassage);
  const setWord = useLinks((s) => s.setWord);
  const [ownPassage, setOwnPassage] = useState<Passage>({ book: 43, chapter: 1 });
  const passage = linked ?? ownPassage;

  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [books, setBooks] = useState<BookInfo[]>([]);
  const [data, setData] = useState<ChapterData | null>(null);
  const [interlinear, setInterlinear] = useState<InterlinearData | null>(null);
  const [columns, setColumns] = useState<VersionColumn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<History<Passage>>(emptyHistory);
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [tooltip, setTooltip] = useState<{ anchor: Anchor; entries: WordEntry[] } | null>(null);
  const [note, setNote] = useState<{ anchor: Anchor; note: VerseNote } | null>(null);
  const [picker, setPicker] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // Context rail: remembered open state, panel width (auto-collapse), overlay in narrow panels,
  // verse peeked with ⌥ while hovering.
  const railOpen = useRail((s) => s.open);
  const setRailOpen = useRail((s) => s.setOpen);
  const [panelWidth, setPanelWidth] = useState(1200);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const [peek, setPeek] = useState<number | null>(null);
  const [heat, setHeat] = useState<HeatVerse[]>([]);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => setPanelWidth(entries[0]?.contentRect.width ?? el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rail = railMode(railOpen, panelWidth, narrowOpen);
  const toggleRail = () => {
    if (rail === 'overlay' || (rail === 'hidden' && panelWidth < 900)) setNarrowOpen((o) => !o);
    else setRailOpen(!railOpen);
  };

  // Cmd+\ comes from the native menu or the global shortcut as the `context-rail` action;
  // only the active reader reacts.
  const toggleRailRef = useRef(toggleRail);
  toggleRailRef.current = toggleRail;
  useEffect(() => {
    const onAction = (e: Event) => {
      if ((e as CustomEvent<string>).detail === 'context-rail' && props.api.isActive) toggleRailRef.current();
    };
    window.addEventListener('sozzini:action', onAction);
    return () => window.removeEventListener('sozzini:action', onAction);
  }, [props.api]);

  const setParams = useCallback(
    (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch }),
    [props.api, props.params],
  );

  const booksVersion = mode === 'parallel' ? parallelVersions[0] ?? version : version;
  const parallelKey = parallelVersions.join(',');

  useEffect(() => {
    api.listVersions().then(setVersions).catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    api.listBooks(booksVersion).then(setBooks).catch((e) => setError(String(e)));
  }, [booksVersion]);

  useEffect(() => {
    if (mode === 'parallel') return;
    let live = true;
    readerApi
      .chapter(version, passage.book, passage.chapter)
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [mode, version, passage.book, passage.chapter]);

  useEffect(() => {
    setHeat([]);
    if (mode !== 'read') return;
    let live = true;
    contextApi
      .heat(version, passage.book, passage.chapter)
      .then((h) => live && setHeat(h))
      .catch(() => live && setHeat([]));
    return () => {
      live = false;
    };
  }, [mode, version, passage.book, passage.chapter]);
  const heatMap = useMemo(() => heatByVerse(heat), [heat]);

  useEffect(() => {
    if (mode !== 'interlinear') return;
    let live = true;
    setInterlinear(null);
    readerApi
      .interlinear(version, passage.book, passage.chapter)
      .then((d) => live && setInterlinear(d))
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [mode, version, passage.book, passage.chapter]);

  useEffect(() => {
    if (mode !== 'parallel') return;
    let live = true;
    readerApi
      .parallel(parallelKey.split(','), passage.book, passage.chapter)
      .then((c) => {
        if (!live) return;
        setColumns(c);
        setError(null);
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [mode, parallelKey, passage.book, passage.chapter]);

  useEffect(() => {
    setSelection(new Set());
    setNote(null);
    setTooltip(null);
    setPeek(null);
  }, [passage.book, passage.chapter, version, mode]);
  useEffect(() => setPeek(null), [passage.verse]);

  const lookups = useMemo(() => {
    const base = buildLookups(data?.words ?? [], data?.strongs ?? [], data?.tokenStrongs ?? []);
    return interlinear ? mergeLookups(base, buildLookups(interlinear.words, interlinear.strongs)) : base;
  }, [data, interlinear]);

  const focusedCanon = useMemo(() => passageCanon(passage), [passage]);
  const selectedVerses = useMemo(() => localVerses(data, selection), [data, selection]);
  const focusedVerses = useMemo(() => localVerses(data, focusedCanon), [data, focusedCanon]);

  // Scroll the focused passage into view when it or the chapter changes (not after own selection).
  const skipScroll = useRef(false);
  useEffect(() => {
    if (skipScroll.current) {
      skipScroll.current = false;
      return;
    }
    if (passage.verse == null) return;
    const id =
      mode === 'parallel'
        ? `${props.api.id}-c${[...focusedCanon][0]}`
        : `${props.api.id}-v${[...focusedVerses][0] ?? ''}`;
    document.getElementById(id)?.scrollIntoView({ block: 'center' });
  }, [data, columns, passage.verse, mode]);

  const go = useCallback(
    (p: Passage, record = true) => {
      const cur = linked ?? ownPassage;
      if (record && (p.book !== cur.book || p.chapter !== cur.chapter)) setHistory((h) => pushHistory(h, cur));
      if (group) setPassage(group, p);
      else setOwnPassage(p);
    },
    [group, linked, ownPassage, setPassage],
  );

  const book = books.find((b) => b.book === passage.book);
  const title = book ? `${bookLong(book, uiLang)} ${passage.chapter}` : '';

  const step = (delta: number) => {
    if (!book) return;
    const idx = books.indexOf(book);
    const ch = passage.chapter + delta;
    if (ch < 1) {
      const prev = books[idx - 1];
      if (prev) go({ book: prev.book, chapter: prev.chapterCount });
    } else if (ch > book.chapterCount) {
      const next = books[idx + 1];
      if (next) go({ book: next.book, chapter: 1 });
    } else go({ book: book.book, chapter: ch });
  };
  const back = () => {
    const r = goBack(history, passage);
    if (!r) return;
    setHistory(r.history);
    go(r.value, false);
  };
  const forward = () => {
    const r = goForward(history, passage);
    if (!r) return;
    setHistory(r.history);
    go(r.value, false);
  };

  /** Sets the selection (canon IDs) and the group passage to its first..last verse. */
  const select = useCallback(
    (canon: Set<number>) => {
      setSelection(canon);
      if (canon.size === 0) return;
      const sorted = [...canon].sort((a, b) => a - b);
      const first = sorted[0]! % 1000;
      const last = sorted.at(-1)! % 1000;
      const cur = linked ?? ownPassage;
      skipScroll.current = true;
      go({ book: cur.book, chapter: cur.chapter, verse: first, verseTo: last > first ? last : undefined }, false);
    },
    [go, linked, ownPassage],
  );

  const toggleVerse = useCallback(
    (canonIds: readonly number[], e: ReactMouseEvent | null) => {
      const multi = e != null && (e.metaKey || e.ctrlKey);
      const next = new Set(multi ? selection : []);
      const has = canonIds.every((id) => selection.has(id));
      if (multi && has) for (const id of canonIds) next.delete(id);
      else if (!multi && has && selection.size === canonIds.length) next.clear();
      else for (const id of canonIds) next.add(id);
      select(next);
    },
    [selection, select],
  );

  const goCanon = useCallback(
    (canonFrom: number) => {
      const b = Math.floor(canonFrom / 1_000_000);
      const c = Math.floor((canonFrom % 1_000_000) / 1000);
      const v = canonFrom % 1000;
      go({ book: b, chapter: c, verse: v || undefined });
      setNote(null);
    },
    [go],
  );

  // Handlers read the latest state through a ref so the memoized views do not re-render on hover.
  const showRail = () => {
    if (panelWidth < 900) setNarrowOpen(true);
    else setRailOpen(true);
  };
  const latest = useRef({ lookups, uiLang, group, interlinear, toggleVerse, select, goCanon, setWord, version, showRail });
  latest.current = { lookups, uiLang, group, interlinear, toggleVerse, select, goCanon, setWord, version, showRail };

  const handlers = useMemo<VerseHandlers>(() => {
    const entriesOf = (row: ReaderVerse, token: VerseToken): WordEntry[] => {
      const { lookups: lk, uiLang: lang, interlinear: il } = latest.current;
      const own = entriesForToken(lk, lang, token, row.canonId);
      if (own.length > 0 || !il) return own;
      const a = il.alignments.find((x) => x.verse === row.verse && x.tokenIndex === token.index);
      const e = a ? entryForWord(lk, lang, a.srcWordId, a.kind, a.confidence / 1000) : null;
      return e ? [e] : [];
    };
    return {
      onVerseNumber: (row, e) => latest.current.toggleVerse(row.canonIds, e),
      onWordEnter: (row, token, el) => {
        const entries = entriesOf(row, token);
        if (entries.length > 0) setTooltip({ anchor: anchorOf(el), entries });
      },
      onWordLeave: () => setTooltip(null),
      onWordClick: (row, token) => {
        const { group: g, setWord: sw } = latest.current;
        const e = entriesOf(row, token).find((x) => x.strong != null);
        if (!g || !e || e.strong == null) return;
        sw(g, { testament: e.testament, strong: e.strong, srcWordId: e.srcWordId ?? undefined, canonId: row.canonId });
      },
      onNote: (n, el) => setNote({ note: n, anchor: anchorOf(el) }),
      onXref: (row) => {
        const { group: g, version: v } = latest.current;
        latest.current.select(new Set(row.canonIds));
        openPanel('crossrefs', { group: g, canonId: row.canonIds[0], version: v }, { reuse: true });
      },
      onRef: (canon) => latest.current.goCanon(canon),
      onHeat: (row) => {
        latest.current.select(new Set(row.canonIds));
        latest.current.showRail();
      },
      isLinked: (row, token) => token.srcWordIds.length > 0 || latest.current.lookups.tokenStrongs.has(`${row.canonId}:${token.index}`),
    };
  }, []);

  const onParallelVerse = useCallback((v: MappedVerse, e: ReactMouseEvent) => toggleVerse(v.canonIds, e), [toggleVerse]);

  /** Arrow up/down: move a single selected verse through the chapter. */
  const moveSelection = (delta: number) => {
    const units: number[][] =
      mode === 'parallel'
        ? alignParallel(columns.map((c) => c.verses)).map((r) => r.canonIds)
        : (data?.verses ?? []).map((v) => v.canonIds);
    if (units.length === 0) return;
    const current = selection.size > 0 ? selection : focusedCanon;
    const idx = units.findIndex((u) => u.some((id) => current.has(id)));
    const nextIdx = Math.max(0, Math.min(units.length - 1, idx < 0 ? 0 : idx + delta));
    const next = units[nextIdx]!;
    select(new Set(next));
    const id = mode === 'parallel' ? `c${next[0]}` : `v${data?.verses[nextIdx]?.verse}`;
    document.getElementById(`${props.api.id}-${id}`)?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
    const mod = e.metaKey || e.ctrlKey;
    let handled = true;
    if (mod && (e.key === '+' || e.key === '=')) setFontSize(fontSize + 1);
    else if (mod && e.key === '-') setFontSize(fontSize - 1);
    else if (mod && e.key === '0') setFontSize(DEFAULT_FONT);
    else if ((e.altKey && e.key === 'ArrowLeft') || (mod && e.key === '[')) back();
    else if ((e.altKey && e.key === 'ArrowRight') || (mod && e.key === ']')) forward();
    else if (!mod && e.key === 'ArrowLeft') step(-1);
    else if (!mod && e.key === 'ArrowRight') step(1);
    else if (!mod && e.key === 'ArrowUp') moveSelection(-1);
    else if (!mod && e.key === 'ArrowDown') moveSelection(1);
    else if (e.key === 'Escape') {
      if (rail === 'overlay') setNarrowOpen(false);
      setSelection(new Set());
      setNote(null);
      setPicker(false);
    } else handled = false;
    if (handled) e.preventDefault();
  };

  const onPick = (p: PickTarget) => {
    setPicker(false);
    go({ book: p.book, chapter: p.chapter, verse: p.verse });
    scrollRef.current?.focus();
  };

  const isProtected = mode === 'parallel' ? columns.some((c) => c.protected) : (data?.protected ?? false);
  const [copyHint, setCopyHint] = useState(false);
  useEffect(() => {
    if (!copyHint) return;
    const timer = setTimeout(() => setCopyHint(false), 2500);
    return () => clearTimeout(timer);
  }, [copyHint]);
  const blockCopy = (e: { preventDefault: () => void }) => {
    if (!isProtected) return;
    e.preventDefault();
    setCopyHint(true);
  };

  const modes: { id: Mode; icon: typeof BookOpenText }[] = [
    { id: 'read', icon: BookOpenText },
    { id: 'parallel', icon: Columns3 },
    { id: 'interlinear', icon: Rows3 },
  ];

  /** ⌥ + hover over a verse shows it in the rail without selecting it. */
  const onPeek = (e: ReactMouseEvent) => {
    if (!e.altKey) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-canon]');
    const canon = el ? Number(el.dataset.canon) : NaN;
    if (Number.isFinite(canon) && canon !== peek) setPeek(canon);
  };
  const railCanon = peek ?? canonOfPassage(passage);

  const empty = mode === 'parallel' ? columns.every((c) => c.verses.length === 0) : data != null && data.verses.length === 0;

  return (
    <div ref={rootRef} className="panel reader rd-panel" onKeyDown={onKeyDown}>
      <PanelHeader props={props}>
        {mode !== 'parallel' && (
          <select
            className="rd-version"
            aria-label={t('reader.version')}
            title={versions.find((v) => v.code === version)?.title}
            value={version}
            onChange={(e) => setParams({ version: e.target.value })}
          >
            {versions.map((v) => (
              <option key={v.code} value={v.code}>
                {v.code}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="rd-passage-btn" onClick={() => setPicker((p) => !p)} aria-expanded={picker} title={t('reader.pick')}>
          {title || t('reader.pick')}
          <ChevronDown size={14} />
        </button>
        <button type="button" className="icon-btn" onClick={() => step(-1)} aria-label={t('reader.prev')} title={`${t('reader.prev')} (←)`}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" className="icon-btn" onClick={() => step(1)} aria-label={t('reader.next')} title={`${t('reader.next')} (→)`}>
          <ChevronRight size={16} />
        </button>
        <span className="rd-sep rd-hist" />
        <button type="button" className="icon-btn rd-hist" onClick={back} disabled={history.past.length === 0} aria-label={t('reader.back')} title={`${t('reader.back')} (⌥←)`}>
          <ArrowLeft size={15} />
        </button>
        <button type="button" className="icon-btn rd-hist" onClick={forward} disabled={history.future.length === 0} aria-label={t('reader.forward')} title={`${t('reader.forward')} (⌥→)`}>
          <ArrowRight size={15} />
        </button>
        <span className="rd-sep" />
        <div className="rd-segmented" role="group">
          {modes.map(({ id, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={mode === id ? 'active' : ''}
              aria-pressed={mode === id}
              title={t(`reader.mode.${id}`)}
              onClick={() => setParams({ mode: id, parallel: id === 'parallel' && !props.params.parallel ? defaultParallel(version) : props.params.parallel })}
            >
              <Icon size={14} />
              <span>{t(`reader.mode.${id}`)}</span>
            </button>
          ))}
        </div>
        <span className="rd-sep rd-font" />
        <button type="button" className="icon-btn rd-font" onClick={() => setFontSize(fontSize - 1)} aria-label={t('reader.fontSmaller')} title={t('reader.fontSmaller')}>
          <AArrowDown size={16} />
        </button>
        <button type="button" className="icon-btn rd-font" onClick={() => setFontSize(fontSize + 1)} aria-label={t('reader.fontLarger')} title={t('reader.fontLarger')}>
          <AArrowUp size={16} />
        </button>
        <span className="rd-sep" />
        <button
          type="button"
          className={`icon-btn rd-rail-btn${rail !== 'hidden' ? ' active' : ''}`}
          onClick={toggleRail}
          aria-pressed={rail !== 'hidden'}
          aria-label={t('context.toggle')}
          title={t('context.toggle')}
        >
          <PanelRight size={16} />
        </button>
      </PanelHeader>

      {mode === 'parallel' && (
        <div className="rd-chips">
          {parallelVersions.map((code) => (
            <span key={code} className="rd-chip" title={versions.find((v) => v.code === code)?.title}>
              {code}
              {parallelVersions.length > 1 && (
                <button type="button" aria-label={t('reader.removeVersion')} onClick={() => setParams({ parallel: parallelVersions.filter((c) => c !== code) })}>
                  <X size={12} />
                </button>
              )}
            </span>
          ))}
          {parallelVersions.length < MAX_PARALLEL && (
            <select
              className="rd-add"
              value=""
              aria-label={t('reader.addVersion')}
              onChange={(e) => e.target.value && setParams({ parallel: [...parallelVersions, e.target.value] })}
            >
              <option value="">{t('reader.addVersion')}</option>
              {versions
                .filter((v) => !parallelVersions.includes(v.code))
                .map((v) => (
                  <option key={v.code} value={v.code}>
                    {v.code} · {v.title}
                  </option>
                ))}
            </select>
          )}
        </div>
      )}

      {picker && <PassagePicker books={books} current={passage} onPick={onPick} onClose={() => setPicker(false)} />}

      <div className="rd-main">
      <div
        ref={scrollRef}
        className={`rd-scroll${isProtected ? ' protected' : ''}`}
        style={{ fontSize }}
        tabIndex={0}
        onCopy={blockCopy}
        onCut={blockCopy}
        onContextMenu={(e) => {
          if (selection.size > 0) openPresentMenu(e, { kind: 'verses', canonIds: [...selection], version });
          else blockCopy(e);
        }}
        onScroll={tooltip ? () => setTooltip(null) : undefined}
        onMouseOver={rail !== 'hidden' ? onPeek : undefined}
      >
        {error && <p className="error rd-message">{error}</p>}
        {empty && !error && <p className="muted rd-message">{t('reader.empty')}</p>}
        {mode === 'read' && data && (
          <ChapterView
            panelId={props.api.id}
            data={data}
            title={title}
            selected={selectedVerses}
            focused={focusedVerses}
            margin={data.version === 'RNT1630'}
            heat={heatMap}
            handlers={handlers}
          />
        )}
        {mode === 'interlinear' && data && (
          <InterlinearView
            panelId={props.api.id}
            data={data}
            interlinear={interlinear}
            lookups={lookups}
            title={title}
            selected={selectedVerses}
            focused={focusedVerses}
            handlers={handlers}
          />
        )}
        {mode === 'parallel' && (
          <ParallelView
            panelId={props.api.id}
            columns={columns}
            chapter={passage.chapter}
            selectedCanon={selection}
            focusedCanon={focusedCanon}
            onVerse={onParallelVerse}
          />
        )}
      </div>
      {rail !== 'hidden' && (
        <aside className={`rd-rail ${rail}`}>
          <ContextRail
            canonId={railCanon}
            group={group}
            version={version}
            onPassage={go}
            onClose={rail === 'overlay' ? () => setNarrowOpen(false) : () => setRailOpen(false)}
          />
        </aside>
      )}
      </div>
      {copyHint && <div className="rd-protected-hint" role="status">{t('reader.protected')}</div>}

      {/* Portal: dock panels are transformed, which would turn `position: fixed` into panel-relative. */}
      {tooltip && createPortal(<StrongTooltip anchor={tooltip.anchor} entries={tooltip.entries} />, document.body)}
      {note && createPortal(<NotePopover anchor={note.anchor} note={note.note} onRef={goCanon} onClose={() => setNote(null)} />, document.body)}
    </div>
  );
}
