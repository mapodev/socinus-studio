/**
 * Bible reader (PLAN §5.2): read, parallel and interlinear modes; headings, layout, red letters,
 * notes, cross references, Strong hover; keyboard navigation, passage grid, per-panel history,
 * font size, verse selection (⌘ for multiple) that sets the passage of the link group; highlights
 * with a selection toolbar and click-to-remove with Undo (B07, L70), one verse per line (L35),
 * favourite and last-read marks (L36).
 *
 * Passage numbering: `book`/`chapter` are the reader's chapter, `verse`/`verseTo` canon (KJV) verse
 * numbers, like the command palette sets them; the reader maps them to local verses via `verse_map`.
 */
import './reader.css';
import './texts';
import './markTexts';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useFindBar } from '../../app/find/FindBar';
import { AArrowDown, AArrowUp, ArrowLeft, ArrowRight, BookOpenText, ChevronDown, ChevronLeft, ChevronRight, Columns3, Highlighter, List, PanelRight, Rows3, ScrollText } from 'lucide-react';
import { api, inTauri, markStartup, readingApi, userApi, type BookInfo, type Highlight, type VersionInfo } from '../../ipc/api';
import { endInView, lastVerseRow, useReadTracker } from '../progress/useReadTracker';
import { useReadSettings } from '../progress/settings';
import { undoEntry } from '../../app/undo';
import { VersionOptions } from '../../app/VersionOptions';
import { ownPassageOf } from './ownPassage';
import { readerApi, type ChapterData, type InterlinearData, type MappedVerse, type ReaderVerse, type VerseNote, type VersionColumn } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';
import { useLinks, useSettings, type Passage } from '../../app/store';
import { useT } from '../../app/i18n';
import { openPanel } from '../../app/workspaceApi';
import { anchorLabel, errorText, useUserData } from '../../app/userData';
import { usePanelVisible } from '../usePanelVisible';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { ChapterView, type VerseHandlers } from './ChapterView';
import { contextApi, type HeatVerse } from '../../ipc/context';
import { ContextRail } from '../context/ContextRail';
import { canonOfPassage, heatByVerse } from '../context/rail';
import { InterlinearView } from './InterlinearView';
import { ParallelView, type ParallelWord } from './ParallelView';
import { clickWord, hoverWord, leaveWord, parallelLemmas, reliableLemmas, type HoverWord } from './hover';
import { PassagePicker, bookLong, type PickTarget } from './PassagePicker';
import { EditionSwitch } from './EditionSwitch';
import { NotePopover, TooltipHost, anchorOf, type Anchor, type TooltipControl } from './Popovers';
import { useChapterScroll } from './useChapterScroll';
import { useReaderHistory } from './useReaderHistory';
import { edgeLoaded, neighborChapter, stepVerse } from './navigate';
import { samePassage, type Place } from './history';
import { formatKeys, IS_MAC, isAltGraph } from '../../app/actions';
import { alignParallel } from './parallel';
import { verseAnnouncement } from './announce';
import { alignKey, alignmentIndex, buildLookups, isLikely, linkOf as tokenLink, mergeLookups, type WordEntry } from './words';
import { versionOption } from '../../ipc/modules';
import { marksBy, topMark, type VerseMark } from './marks';
import { MarkToolbar, clearSelectionMarks, copySelectedVerses, lastMarkColor, markSelection, type SelectedVerse } from './MarkToolbar';
import { markActionOf, type MarkAction } from '../../app/menu/markKeys';
import { useCiteSettings } from '../../app/cite/settings';
import { useMenuContext } from '../../app/menu/state';
import { ScrollMarks, type StripMark } from './ScrollMarks';
import { favouriteChapters, loadSpots, recordSpot, type Spots } from './lastRead';
import { hebrewDisplayVerse, isHebrew } from '../../core/originalText';
import { anchorPoint, detectTarget, type DomHit } from '../../app/contextmenu/detect';
import { isContextMenuKey, openContextMenu } from '../../app/contextmenu/open';
import { useLemmaHighlight } from '../../app/contextmenu/common';
import { runContextMenuDemo } from '../../app/contextmenu/demo';
import type { ReaderHost, Target } from '../../app/contextmenu/types';
import { safeTokens } from './ChapterView';
import './ctxItems';
// Text-witness marks (FEATURES N11).
import '../textcrit/texts';
import '../textcrit/marks.css';
import { textcritApi, type WordMark } from '../../ipc/textcrit';
import { markedClasses, witnessClassName, type WitnessKind } from '../textcrit/model';
import { useReadAloud } from './ReadAloud';
// Visual filters: morphology colouring (FEATURES N18).
import { VisualFilterLegend, VisualFilterMenu, useVfReader } from './visualFilters';
// Grammar filters: grammar search hits highlighted in the chapter (FEATURES B10).
import { GrammarFilterLegend, GrammarFilterMenu, stepHit, useGrammarFilters } from './grammarFilters';
import type { GrammarFilter } from './grammarFilters/model';
import { DEFAULT_FONT, MAX_PARALLEL, NO_COLUMNS, NO_HEAT, defaultParallel, lemmaTokensOf, localVerses, passageCanon, tokenEntries, type Mode } from './readerModel';
import { useReaderRail } from './useReaderRail';
import { useSympathetic } from './useSympathetic';
import { keyboardHitOf, readerTarget } from './readerTarget';
import { ParallelChips, ReaderToast, WitnessBar, type Toast } from './ReaderBars';
// Continuous scroll and the reading ruler (FEATURES C6).
import { useFocusReading } from '../../app/appearance/focusReading';
import { ReadingRuler } from '../../app/appearance/ReadingRuler';
import { SECTION_ATTR, useContinuous } from './useContinuous';
import { ContinuousChapter, type NeighbourCallbacks } from './ContinuousChapter';
import { refKey } from './continuous';
import type { ChapterRef } from './navigate';
import { ChainBar } from '../../app/crosslinks/ChainBar';
import { useOwnAt } from '../../app/crosslinks/OwnLinks';
import { marksByVerse } from '../../app/crosslinks/model';
// Split view: several panes in one panel (ADR 0012).
import { useSplitHost } from './split/useSplitHost';
import { MAIN } from './split/state';
import { diffPatch, openDiffMenu, useDiffPane, useReaderDiff } from './diffMarks';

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
  // An unlinked reader keeps its passage in the panel parameters (saved with the layout).
  const ownPassage = useMemo(() => ownPassageOf(props.params), [props.params]);
  // A background tab keeps the passage it showed, so link-group moves load nothing until it is
  // shown again; then it catches up with the current passage. Reading aloud follows anyway.
  const visible = usePanelVisible(props.api);
  const aloudActive = useRef(false);
  const livePassage = linked ?? ownPassage;
  const shownPassage = useRef(livePassage);
  if (visible || aloudActive.current) shownPassage.current = livePassage;
  const passage = shownPassage.current;

  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [books, setBooks] = useState<BookInfo[]>([]);
  // Loaded rows carry the key of what they were loaded for: rows of the previous chapter, edition or
  // mode stay on screen (dimmed, not clickable) until the new ones arrive, but nothing acts on them.
  const chapterKey = `${version}|${passage.book}|${passage.chapter}|${uiLang}`;
  const [loaded, setLoaded] = useState<{ key: string; data: ChapterData } | null>(null);
  const [loadedIl, setLoadedIl] = useState<{ key: string; data: InterlinearData } | null>(null);
  const [loadedCols, setLoadedCols] = useState<{ key: string; columns: VersionColumn[] } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Continuous scroll (read mode): the neighbouring chapters above and below, loaded like the
  // chapter itself (useContinuous). Its callbacks are set further down, once what they call exists.
  const contOn = useFocusReading((s) => s.continuous) && mode === 'read';
  const contCalls = useRef({ error: (_e: unknown) => undefined as void, visible: (_r: ChapterRef) => undefined as void });
  const loadedHere = loaded?.key === chapterKey ? loaded.data : null;
  const centerRef = useMemo(() => ({ book: passage.book, chapter: passage.chapter }), [passage.book, passage.chapter]);
  const cont = useContinuous({
    enabled: contOn,
    version,
    lang: uiLang,
    books,
    center: centerRef,
    have: loadedHere,
    scrollRef,
    onError: (e) => contCalls.current.error(e),
    onVisible: (r) => contCalls.current.visible(r),
  });
  /** The chapter of the passage, or null while it loads. */
  const data = loadedHere ?? (contOn ? cont.cached(centerRef) : null);
  const interlinear = loadedIl?.key === chapterKey ? loadedIl.data : null;
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Set<number>>(new Set());
  // The word tooltip keeps its own state (TooltipHost): hovering never re-renders the reader.
  const tooltip = useRef<TooltipControl | null>(null);
  const [note, setNote] = useState<{ anchor: Anchor; note: VerseNote } | null>(null);
  const [picker, setPicker] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const versePerLine = useSettings((s) => s.versePerLine);
  const showHighlights = useSettings((s) => s.showHighlights);
  const setReaderOption = useSettings((s) => s.setReaderOption);
  const hebrewAccents = useSettings((s) => s.hebrewAccents);
  const hebrewVowels = useSettings((s) => s.hebrewVowels);
  // Find on page (⌘F / Ctrl+F while the reader is the active panel).
  const find = useFindBar(props.api.id, scrollRef);

  // Context rail: remembered open state, panel width (auto-collapse), overlay in narrow panels,
  // verse peeked with ⌥ while hovering.
  const { rail, setNarrowOpen, peek, setPeek, toggleRail, showRail, closeRail } = useReaderRail(rootRef);

  // Original-language display: language of the edition (Hebrew right-to-left) and the Hebrew
  // vowel/cantillation options. Hebrew editions carry no word tokens, so the text can be rewritten.
  const versionLang = versions.find((v) => v.code === version)?.lang;
  const hebrewOpts = useMemo(() => ({ accents: hebrewAccents, vowels: hebrewVowels }), [hebrewAccents, hebrewVowels]);
  const plainHebrew = hebrewAccents && hebrewVowels;
  const parallelRowsKey = `${parallelVersions.join(',')}|${passage.book}|${passage.chapter}`;
  const columns = loadedCols?.key === parallelRowsKey ? loadedCols.columns : NO_COLUMNS;
  /** The rows on screen are not (yet) those of the passage and mode. */
  const stale = mode === 'parallel' ? loadedCols != null && columns === NO_COLUMNS : loaded != null && data == null;
  // What the views draw: the rows loaded last, stale ones included (see `stale`).
  const drawn = mode === 'parallel' ? null : (data ?? loaded?.data ?? null);
  const shownData = useMemo(() => {
    if (!drawn || plainHebrew || !isHebrew(versionLang)) return drawn;
    return { ...drawn, verses: drawn.verses.map((v) => ({ ...v, ...hebrewDisplayVerse(v.text, v.tokensJson, hebrewOpts) })) };
  }, [drawn, plainHebrew, versionLang, hebrewOpts]);
  const drawnColumns = loadedCols?.columns ?? NO_COLUMNS;
  const shownColumns = useMemo(
    () =>
      plainHebrew
        ? drawnColumns
        : drawnColumns.map((c) => (isHebrew(c.lang) ? { ...c, verses: c.verses.map((v) => ({ ...v, ...hebrewDisplayVerse(v.text, v.tokensJson, hebrewOpts) })) } : c)),
    [drawnColumns, plainHebrew, hebrewOpts],
  );
  // "Mark differences against …" (CW1b): parallel columns and split panes against a base edition.
  const diff = useReaderDiff(props.params, versions);

  // Menu entries and global shortcuts arrive as actions (`sozzini:action`); only the active reader
  // reacts. The handler is set further down, once everything it calls exists.
  const menuActionRef = useRef<(id: string) => void>(() => undefined);
  useEffect(() => {
    const onAction = (e: Event) => {
      if (props.api.isActive) menuActionRef.current((e as CustomEvent<string>).detail);
    };
    window.addEventListener('sozzini:action', onAction);
    return () => window.removeEventListener('sozzini:action', onAction);
  }, [props.api]);
  const [isActive, setIsActive] = useState(props.api.isActive);
  useEffect(() => {
    const d = props.api.onDidActiveChange((e) => setIsActive(e.isActive));
    return () => d.dispose();
  }, [props.api]);

  const setParams = useCallback(
    (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch }),
    [props.api, props.params],
  );

  // Verse-exact back/forward travel with the panel, saved in its parameters (session layout, other window).
  const apply = useCallback(
    (p: Passage, record: boolean) => {
      if (group) setPassage(group, p, { history: record });
      else if (!samePassage(ownPassage, p)) props.api.updateParameters({ ...props.params, passage: p });
    },
    [group, setPassage, ownPassage, props.api, props.params],
  );
  const placeLabel = (p: Place) => {
    const b = books.find((x) => x.book === p.book);
    const name = b ? bookLong(b, uiLang) : String(p.book);
    // A top row is named by its verse where the edition counts like the canon.
    const verse = p.verse ?? (p.top && Math.floor(p.top / 1000) % 1000 === p.chapter ? p.top % 1000 : undefined);
    return `${name} ${p.chapter}${verse ? `${uiLang === 'en' ? ':' : ','}${verse}` : ''}`;
  };
  const nav = useReaderHistory({
    passage,
    saved: props.params.history,
    save: (h) => setParams({ history: h }),
    apply,
    isQuiet: (p) => {
      const q = group ? useLinks.getState().quiet[group] : null;
      return q != null && samePassage(q, p);
    },
    scrollRef,
    selection,
    label: placeLabel,
  });
  const { history, back, forward, expect } = nav;

  const booksVersion = mode === 'parallel' ? parallelVersions[0] ?? version : version;
  const parallelKey = parallelVersions.join(',');

  // Load errors are worded in the current UI language without reloading on a language switch.
  const loadError = useEffectEvent((e: unknown) => setError(errorText(e, t)));
  useEffect(() => {
    api.listVersions().then(setVersions).catch((e) => loadError(e));
  }, []);
  useEffect(() => {
    // Editions switched quickly: only the answer for the edition shown may set the book list.
    let live = true;
    api
      .listBooks(booksVersion)
      .then((b) => live && setBooks(b))
      .catch((e) => live && loadError(e));
    return () => {
      live = false;
    };
  }, [booksVersion]);

  /** Book and chapter of the rows on screen, once they are those of the passage. */
  const rowsReady = mode === 'parallel' ? columns !== NO_COLUMNS : data != null;
  const shownChapter = rowsReady ? { book: passage.book, chapter: passage.chapter } : null;
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  useEffect(() => {
    // Continuous scroll loads the chapter itself; rows already loaded for the key are not loaded again.
    if (mode === 'parallel' || contOn) return;
    const key = `${version}|${passage.book}|${passage.chapter}|${uiLang}`;
    if (loadedRef.current?.key === key) {
      setError(null);
      return;
    }
    let live = true;
    readerApi
      .chapter(version, passage.book, passage.chapter, uiLang)
      .then((d) => {
        if (!live) return;
        setLoaded({ key, data: d });
        setError(null);
      })
      .catch((e) => live && loadError(e));
    return () => {
      live = false;
    };
  }, [mode, contOn, version, passage.book, passage.chapter, uiLang]);
  // Continuous scroll: the chapter it loaded becomes the reader's rows (also when it is turned off).
  useEffect(() => {
    if (!contOn || !data) return;
    setLoaded((l) => (l?.key === chapterKey ? l : { key: chapterKey, data }));
    setError(null);
  }, [contOn, data, chapterKey]);
  // Cold-start budget (D5): the first chapter is on screen.
  useEffect(() => {
    if (data && data.verses.length > 0) markStartup('chapter-ready', true);
  }, [data]);

  // Heat marks of the chapter, keyed like the rows: a chapter change needs no extra render to clear them.
  const heatKey = `${version}|${passage.book}|${passage.chapter}`;
  const [loadedHeat, setLoadedHeat] = useState<{ key: string; heat: HeatVerse[] } | null>(null);
  useEffect(() => {
    if (mode !== 'read') return;
    let live = true;
    const key = `${version}|${passage.book}|${passage.chapter}`;
    contextApi
      .heat(version, passage.book, passage.chapter)
      .then((h) => live && setLoadedHeat({ key, heat: h }))
      .catch(() => live && setLoadedHeat({ key, heat: NO_HEAT }));
    return () => {
      live = false;
    };
  }, [mode, version, passage.book, passage.chapter]);
  const heat = loadedHeat?.key === heatKey ? loadedHeat.heat : NO_HEAT;
  const heatMap = useMemo(() => heatByVerse(heat), [heat]);

  // Highlights of the chapter (± one chapter for parallel rows from neighbouring chapters).
  const chapterBase = passage.book * 1_000_000 + passage.chapter * 1000;
  const stored = useUserData(
    () => (inTauri() ? userApi.highlightsBible(chapterBase - 1000, chapterBase + 1999, null) : Promise.resolve([] as Highlight[])),
    ['highlights'],
    [chapterBase],
    { visible },
  );
  const highlights = useMemo(
    () =>
      (stored.data ?? []).filter(
        (h) => h.anchor.type === 'bible' && (h.anchor.version == null || (mode === 'parallel' ? parallelKey.split(',').includes(h.anchor.version) : h.anchor.version === version)),
      ),
    [stored.data, mode, parallelKey, version],
  );
  const verseMarks = useMemo<Map<number, VerseMark>>(
    () => marksBy((data?.verses ?? []).map((v) => ({ key: v.verse, canonIds: v.canonIds })), highlights),
    [data, highlights],
  );
  // Own cross references and chain places of the chapter (A1): a small marker at the verse.
  const ownAt = useOwnAt(chapterBase, chapterBase + 999, mode === 'read' && visible);
  const ownMarks = useMemo(() => marksByVerse(data?.verses ?? [], ownAt.links.links, ownAt.hits), [data, ownAt.links, ownAt.hits]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.undo ? 7000 : 3000);
    return () => clearTimeout(timer);
  }, [toast]);

  /** One click on a highlight removes it; the toast offers Undo (B07). */
  const removeMark = useCallback(
    async (h: Highlight) => {
      try {
        const entry = await userApi.deleteHighlight(h.id);
        setToast({
          text: t('mark.removed'),
          undo: () => {
            setToast(null);
            // Undoes exactly this deletion (same highlight, same id) or says newer changes came first.
            void undoEntry(entry);
          },
        });
      } catch (e) {
        setToast({ text: errorText(e, t), error: true });
      }
    },
    [t],
  );
  const onParallelMark = useCallback(
    (m: VerseMark) => {
      const h = topMark(m);
      if (h) void removeMark(h);
    },
    [removeMark],
  );

  // Favourites (bookmarks) and the last-read place per book (L36).
  const bookmarks = useUserData(() => (inTauri() ? userApi.listBookmarks() : Promise.resolve([])), ['bookmarks'], [], { visible });
  const [spots, setSpots] = useState<Spots>(() => loadSpots());
  useEffect(() => setSpots(loadSpots()), [passage.book, passage.chapter, picker]);
  const favourites = useMemo(
    () => favouriteChapters((bookmarks.data ?? []).flatMap((b) => (b.anchor.type === 'bible' ? [b.anchor] : []))),
    [bookmarks.data],
  );

  // Text-witness marks (N11): on per reader, NT only; words without a link of their own (Luther 1912,
  // Elberfelder …) are marked through their likely alignment, which arrives with the chapter.
  const witnessKind = (props.params.witness as WitnessKind | undefined) ?? null;
  const witnessOn = witnessKind != null && passage.book >= 40 && mode !== 'parallel';
  const [witnessMarks, setWitnessMarks] = useState<Map<number, WordMark> | null>(null);
  useEffect(() => {
    setWitnessMarks(null);
    if (!witnessOn || !inTauri()) return;
    let live = true;
    textcritApi
      .witnessMarks(passage.book, passage.chapter)
      .then((m) => live && setWitnessMarks(new Map(m.map((x) => [x.id, x]))))
      .catch(() => live && setWitnessMarks(null));
    return () => {
      live = false;
    };
  }, [witnessOn, passage.book, passage.chapter]);

  useEffect(() => {
    if (mode !== 'interlinear') return;
    let live = true;
    const key = `${version}|${passage.book}|${passage.chapter}|${uiLang}`;
    readerApi
      .interlinear(version, passage.book, passage.chapter, uiLang)
      .then((d) => live && setLoadedIl({ key, data: d }))
      .catch((e) => live && loadError(e));
    return () => {
      live = false;
    };
  }, [mode, version, passage.book, passage.chapter, uiLang]);

  // Lookups of the rows drawn (stale ones too, so their links do not flicker while the next loads).
  const lookups = useMemo(() => {
    const base = buildLookups(drawn?.words ?? [], drawn?.strongs ?? [], drawn?.tokenStrongs ?? [], drawn?.aligns);
    return interlinear ? mergeLookups(base, buildLookups(interlinear.words, interlinear.strongs)) : base;
  }, [drawn, interlinear]);
  /** Interlinear alignments (every ordinal) of the chapter, when loaded; else the chapter's own. */
  const ilIndex = useMemo(() => (interlinear?.hasAlignments ? alignmentIndex(interlinear.alignments) : null), [interlinear]);
  const linkOfWord = useCallback((row: ReaderVerse, token: VerseToken) => tokenLink(lookups, token, row.canonId, row.verse), [lookups]);
  const witnessSrcClass = useMemo(() => {
    if (!witnessOn || !witnessMarks) return undefined;
    const shown = markedClasses(witnessKind ?? 'all');
    return (id: number | null) => {
      const m = id == null ? undefined : witnessMarks.get(id);
      return m && shown.has(m.class) ? witnessClassName(m.class, m.major) : undefined;
    };
  }, [witnessOn, witnessMarks, witnessKind]);
  const witnessWordClass = useMemo(() => {
    if (!witnessSrcClass) return undefined;
    return (row: ReaderVerse, token: VerseToken) => {
      const ids = token.srcWordIds.length > 0 ? token.srcWordIds : (lookups.aligned.get(alignKey(row.verse, token.index)) ?? []).filter(isLikely).map((a) => a.id);
      for (const id of ids) {
        const c = witnessSrcClass(id);
        if (c) return c;
      }
      return undefined;
    };
  }, [witnessSrcClass, lookups]);

  useEffect(() => {
    if (mode !== 'parallel') return;
    let live = true;
    const key = `${parallelKey}|${passage.book}|${passage.chapter}`;
    readerApi
      .parallel(parallelKey.split(','), passage.book, passage.chapter)
      .then((c) => {
        if (!live) return;
        setLoadedCols({ key, columns: c });
        setError(null);
        if (c.length > 0) markStartup('chapter-ready', true);
      })
      .catch((e) => live && loadError(e));
    return () => {
      live = false;
    };
  }, [mode, parallelKey, passage.book, passage.chapter]);

  useEffect(() => {
    setSelection(new Set());
    setNote(null);
    tooltip.current?.hide();
    setPeek(null);
  }, [passage.book, passage.chapter, version, mode, setPeek]);
  useEffect(() => setPeek(null), [passage.verse, setPeek]);

  const vf = useVfReader({ data: shownData, mode, version, lang: versionLang, book: passage.book, lookups });
  const saveGrammarFilters = useCallback((list: GrammarFilter[]) => setParams({ grammarFilters: list }), [setParams]);
  const gf = useGrammarFilters({
    raw: props.params.grammarFilters,
    save: saveGrammarFilters,
    data: shownData,
    vfData: vf.data,
    mode,
    version,
    lang: versionLang,
    book: passage.book,
    chapter: passage.chapter,
    lookups,
  });

  const focusedCanon = useMemo(() => passageCanon(passage), [passage]);
  const selectedVerses = useMemo(() => localVerses(data, selection), [data, selection]);
  const focusedVerses = useMemo(() => localVerses(data, focusedCanon), [data, focusedCanon]);

  // A new chapter opens at its top; the focused passage is centred when it or the rows change
  // (not after the user's own selection).
  const firstFocused = mode === 'parallel' ? [...focusedCanon][0] : [...focusedVerses][0];
  /** Chapter (`book:chapter`) the user scrolled or clicked into: the view stays put when it becomes current. */
  const stayRef = useRef<string | null>(null);
  const { keep: keepScroll } = useChapterScroll({
    scrollRef,
    shown: shownChapter,
    rows: mode === 'parallel' ? columns : data,
    mode,
    passage,
    focusId: firstFocused == null ? null : `${props.api.id}-${mode === 'parallel' ? 'c' : 'v'}${firstFocused}`,
    // Continuous scroll: a chapter opens at its own top among its neighbours; one the user scrolled
    // (or clicked) into stays where it is.
    chapterTop: contOn
      ? () => {
          const stay = stayRef.current === refKey(passage);
          stayRef.current = null;
          return stay ? null : (cont.topOf(passage) ?? 0);
        }
      : undefined,
  });

  // `record`: a jump the history keeps (it stores the place left, with its verse); selections and
  // verse steps are not recorded.
  const go = useCallback(
    (p: Passage, record = true) => {
      expect(p, record);
      apply(p, record);
    },
    [expect, apply],
  );

  const book = books.find((b) => b.book === passage.book);
  const title = book ? `${bookLong(book, uiLang)} ${passage.chapter}` : '';

  // Continuous scroll: the chapter at the reading line becomes the passage (link group, last-read
  // place) without a history entry, like a verse step; a later jump records the chapter being read.
  const goRef = useRef(go);
  goRef.current = go;
  contCalls.current = {
    error: (e) => setError(errorText(e, t)),
    visible: (r) => {
      if (r.book === passage.book && r.chapter === passage.chapter) return;
      stayRef.current = refKey(r);
      split.noteScroll(r);
      go({ book: r.book, chapter: r.chapter }, false);
    },
  };
  const chapterTitle = (r: ChapterRef) => {
    const b = books.find((x) => x.book === r.book);
    return b ? `${bookLong(b, uiLang)} ${r.chapter}` : '';
  };
  /** Neighbouring chapters drawn as the edition shows them (Hebrew vowels and accents). */
  const asShown = useCallback(
    (d: ChapterData): ChapterData => (plainHebrew || !isHebrew(versionLang) ? d : { ...d, verses: d.verses.map((v) => ({ ...v, ...hebrewDisplayVerse(v.text, v.tokensJson, hebrewOpts) })) }),
    [plainHebrew, versionLang, hebrewOpts],
  );
  const contBefore = cont.before?.data;
  const contAfter = cont.after?.data;
  const beforeShown = useMemo(() => (contBefore ? asShown(contBefore) : null), [contBefore, asShown]);
  const afterShown = useMemo(() => (contAfter ? asShown(contAfter) : null), [contAfter, asShown]);

  /** The next or previous verse with a grammar-filter hit, wrapping around the chapter. */
  const stepGrammarHit = (dir: 1 | -1) => {
    const to = stepHit(gf.hits, [...focusedCanon][0] ?? null, dir);
    if (to != null) go({ book: passage.book, chapter: passage.chapter, verse: to % 1000 }, false);
  };

  const step = (delta: 1 | -1) => {
    const to = neighborChapter(books, passage, delta);
    if (to) go(to);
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
      const to: Passage = { book: cur.book, chapter: cur.chapter, verse: first, verseTo: last > first ? last : undefined };
      keepScroll(to);
      go(to, false);
    },
    [keepScroll, go, linked, ownPassage],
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
  const latest = useRef({ lookups, ilIndex, uiLang, group, toggleVerse, select, goCanon, setWord, version, showRail, verseMarks, removeMark });
  latest.current = { lookups, ilIndex, uiLang, group, toggleVerse, select, goCanon, setWord, version, showRail, verseMarks, removeMark };

  /** Original-language words behind a token (own link or tagging, else its alignment). */
  const entriesOf = useCallback((row: ReaderVerse, token: VerseToken): WordEntry[] => tokenEntries(latest.current.lookups, latest.current.ilIndex, row, token), []);

  /** The word for Instant Details and corresponding-word highlighting (reliable links only). */
  const panelId = props.api.id;
  const hoverOf = useCallback(
    (row: ReaderVerse, entries: WordEntry[]): HoverWord | null => {
      const words = reliableLemmas(entries);
      return words.length > 0 ? { source: panelId, version: latest.current.version, canonIds: row.canonIds, words } : null;
    },
    [panelId],
  );

  const handlers = useMemo<VerseHandlers>(() => {
    return {
      onVerseNumber: (row, e) => latest.current.toggleVerse(row.canonIds, e),
      onWordEnter: (row, token, el) => {
        const entries = entriesOf(row, token);
        if (entries.length > 0) tooltip.current?.show(anchorOf(el), entries);
        const w = hoverOf(row, entries);
        if (w) hoverWord(w);
      },
      onWordLeave: () => {
        tooltip.current?.hide();
        leaveWord();
      },
      onWordHover: (row, token) => {
        const w = token ? hoverOf(row, entriesOf(row, token)) : null;
        if (w) hoverWord(w);
        else leaveWord();
      },
      onWordClick: (row, token) => {
        const { group: g, setWord: sw } = latest.current;
        const all = entriesOf(row, token);
        const hw = hoverOf(row, all);
        if (hw) clickWord(hw);
        const e = all.find((x) => x.strong != null);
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
      onMark: (row) => {
        const h = topMark(latest.current.verseMarks.get(row.verse));
        if (h) void latest.current.removeMark(h);
      },
    };
  }, [entriesOf, hoverOf]);

  /** Continuous scroll: what the verses of a neighbouring chapter do (ContinuousChapter). */
  const neighbourCalls = useMemo<NeighbourCallbacks>(
    () => ({
      onVerse: (r, verse) => {
        stayRef.current = refKey(r);
        goRef.current({ book: r.book, chapter: r.chapter, verse }, false);
      },
      onWordEnter: (entries, el) => {
        if (entries.length > 0) tooltip.current?.show(anchorOf(el), entries);
      },
      onWordLeave: () => tooltip.current?.hide(),
      onWordClick: (row, entries) => {
        const { group: g, setWord: sw } = latest.current;
        const e = entries.find((x) => x.strong != null);
        if (g && e && e.strong != null) sw(g, { testament: e.testament, strong: e.strong, srcWordId: e.srcWordId ?? undefined, canonId: row.canonId });
      },
      onNote: (n, el) => setNote({ note: n, anchor: anchorOf(el) }),
      onXref: (row) => {
        const { group: g, version: v } = latest.current;
        openPanel('crossrefs', { group: g, canonId: row.canonIds[0], version: v }, { reuse: true });
      },
      onRef: (canon) => latest.current.goCanon(canon),
    }),
    [],
  );

  /** Parallel mode: a tagged word of a column hovered or clicked. */
  const onParallelWord = useCallback(
    (hit: ParallelWord | null, click: boolean) => {
      if (!hit) return leaveWord();
      const tok = safeTokens(hit.verse.tokensJson)[hit.token];
      const words = parallelLemmas(hit.verse.strongs, hit.token, tok?.srcWordIds);
      if (words.length === 0) return leaveWord();
      // Corresponding words light up for reliable links only; a click on an uncertain one still
      // opens its word (as in read mode).
      const reliable = parallelLemmas(hit.verse.strongs, hit.token, tok?.srcWordIds, true);
      const w: HoverWord | null = reliable.length > 0 ? { source: `${panelId}|${hit.version}`, version: hit.version, canonIds: hit.verse.canonIds, words: reliable } : null;
      if (!click) return w ? hoverWord(w) : leaveWord();
      if (w) clickWord(w);
      const { group: g, setWord: sw } = latest.current;
      const first = words[0]!;
      if (g) sw(g, { testament: first.testament, strong: first.strong, srcWordId: first.srcWordId ?? undefined, canonId: hit.verse.canonIds[0] });
    },
    [panelId],
  );

  const onParallelVerse = useCallback((v: MappedVerse, e: ReactMouseEvent) => toggleVerse(v.canonIds, e), [toggleVerse]);

  /** Arrow up/down (⌥⌘↑/↓): move a single selected verse, over chapter and book edges (#7). */
  const [announce, setAnnounce] = useState('');
  // Read aloud (V030 F3): header button and player bar.
  const aloud = useReadAloud({
    panelId: props.api.id, isActive: () => props.api.isActive, data: mode === 'parallel' ? null : shownData, lang: versionLang, version, book: passage.book, chapter: passage.chapter,
    scrollRef, selected: selectedVerses, announce: setAnnounce, goTo: (p) => go(p, false),
    next: neighborChapter(books, passage, 1),
  });
  aloudActive.current = aloud.active;
  const verseUnits = (): number[][] =>
    mode === 'parallel' ? alignParallel(columns.map((c) => c.verses)).map((r) => r.canonIds) : (data?.verses ?? []).map((v) => v.canonIds);
  const selectUnit = (units: number[][], index: number) => {
    const next = units[index];
    if (!next) return;
    select(new Set(next));
    // Screen readers: read the verse the keyboard moved to, with its number.
    const row = mode === 'parallel' ? null : data?.verses[index];
    setAnnounce(row ? verseAnnouncement(t('reader.verseN', { n: row.verse }), row.text) : '');
    const id = mode === 'parallel' ? `c${next[0]}` : `v${data?.verses[index]?.verse}`;
    document.getElementById(`${props.api.id}-${id}`)?.scrollIntoView({ block: 'nearest' });
  };
  // Over the edge: the neighbouring chapter loads, then its first / last verse is selected.
  const pendingEdge = useRef<{ book: number; chapter: number; last: boolean } | null>(null);
  const moveSelection = (delta: 1 | -1) => {
    // Still waiting for the neighbouring chapter (or any rows): one step at a time.
    if (pendingEdge.current || !rowsReady) return;
    const units = verseUnits();
    const current = selection.size > 0 ? selection : focusedCanon;
    const s = stepVerse(units.length, units.findIndex((u) => u.some((id) => current.has(id))), delta);
    if (s.kind === 'verse') return selectUnit(units, s.index);
    const to = neighborChapter(books, passage, s.delta);
    if (!to) return;
    pendingEdge.current = { ...to, last: s.delta < 0 };
    go(to, false);
  };
  const onEdgeRows = useEffectEvent(() => {
    const edge = pendingEdge.current;
    if (!edge) return;
    if (edge.book !== passage.book || edge.chapter !== passage.chapter) {
      pendingEdge.current = null;
      return;
    }
    // The chapter the rows were loaded for (canon IDs may name another chapter; an empty one has no rows).
    if (!edgeLoaded(edge, shownChapter)) return;
    pendingEdge.current = null;
    const units = verseUnits();
    if (units.length > 0) selectUnit(units, edge.last ? units.length - 1 : 0);
  });
  useEffect(() => onEdgeRows(), [data, columns, passage.book, passage.chapter]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
    if (isContextMenuKey(e) && scrollRef.current?.contains(target)) {
      e.preventDefault();
      openByKeyboard(keyboardHit());
      return;
    }
    // AltGr (Ctrl+Alt on Windows) types `[`, `]`, `\` on many layouts: never a shortcut.
    const mod = (e.metaKey || e.ctrlKey) && !isAltGraph(e);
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

  // The rail as a dock panel of its own (`context`): it follows this reader's link group (or, for
  // an unlinked reader, stays at the verse shown now); the rail closes here.
  const ownCanon = group ? null : canonOfPassage(passage);
  const contextTitle = t('panel.context');
  const railDetach = useMemo(() => {
    const params = { group, version, ...(ownCanon == null ? {} : { canonId: ownCanon }) };
    return {
      asPanel: { component: 'context', title: contextTitle, params },
      onButton: () => {
        openPanel('context', params, { reuse: true });
        closeRail();
      },
      onDetached: closeRail,
    };
  }, [group, version, ownCanon, contextTitle, closeRail]);

  /** ⌥ + hover over a verse shows it in the rail without selecting it. */
  const onPeek = (e: ReactMouseEvent) => {
    if (!e.altKey) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-canon]');
    const canon = el ? Number(el.dataset.canon) : NaN;
    if (Number.isFinite(canon) && canon !== peek) setPeek(canon);
  };
  const railCanon = peek ?? canonOfPassage(passage);

  // Selection toolbar: the edition used for copy and share (read mode: the edition; parallel: the first column).
  const toolEdition = mode === 'parallel' ? columns[0] : null;
  const toolVerses = useMemo<SelectedVerse[]>(() => {
    if (selection.size === 0 || mode === 'interlinear') return [];
    const rows = mode === 'parallel' ? (toolEdition?.verses ?? []) : (data?.verses ?? []);
    return rows.filter((v) => v.canonIds.some((id) => selection.has(id))).map((v) => ({ verse: v.verse, canonIds: v.canonIds, text: v.text }));
  }, [selection, mode, toolEdition, data]);

  const copySelection = (footnote: boolean) => {
    if (toolVerses.length === 0) return;
    const edition = toolEdition?.version ?? version;
    const format = footnote ? useCiteSettings.getState().footnoteFormat : 'cited';
    copySelectedVerses({ verses: toolVerses, book: passage.book, chapter: passage.chapter, version: edition }, format)
      .then((truncated) => setToast({ text: truncated ? `${t('mark.copied')} ${t('cite.truncated')}` : t('mark.copied') }))
      .catch((e: unknown) => setToast({ text: errorText(e, t), error: true }));
  };
  // Edit › Highlight (Alt/⌃⌥ 1–6, 0) on the selected verses, like the toolbar buttons; one at a time
  // (a repeated key would act on highlights that are about to change).
  const markBusy = useRef(false);
  const markShortcut = (a: MarkAction) => {
    if (selection.size === 0 || mode === 'interlinear' || markBusy.current) return;
    markBusy.current = true;
    const done =
      a.kind === 'clear'
        ? clearSelectionMarks(selection, highlights).then((n) => (n > 0 ? t('mark.cleared', { n }) : t('mark.noneToClear')))
        : markSelection(selection, highlights, a.kind === 'fill' ? a.color : lastMarkColor(), a.kind === 'fill' ? 'fill' : 'underline').then(() => null);
    done
      .then((text) => {
        if (text) setToast({ text });
        if (a.kind !== 'clear') setSelection(new Set());
      })
      .catch((e: unknown) => setToast({ text: errorText(e, t), error: true }))
      .finally(() => {
        markBusy.current = false;
      });
  };
  // Context menus on words, verses and the chapter (right-click, Shift+F10, context-menu key).
  const [toolRequest, setToolRequest] = useState<{ tool: 'note' | 'list'; n: number } | null>(null);
  const kbOpened = useRef(0);
  const ctxHost = (): ReaderHost => ({
    group,
    mode,
    setMode: (m) => setParams({ mode: m, parallel: m === 'parallel' && !props.params.parallel ? defaultParallel(version) : props.params.parallel }),
    select: (ids) => select(new Set(ids)),
    showRail,
    openTool: (tool) => setToolRequest({ tool, n: Date.now() }),
    message: (text, isError) => setToast({ text, error: isError }),
    highlights,
    go: (p) => go(p),
    pick: () => setPicker(true),
  });
  /** Text the user selected with the mouse in this reader (offered for copying in free editions). */
  const textSelection = (): string | undefined => {
    const s = window.getSelection();
    const text = s && !s.isCollapsed && s.anchorNode && scrollRef.current?.contains(s.anchorNode) ? s.toString().trim() : '';
    return text || undefined;
  };
  const ctxTarget = (hit: DomHit | null): Target | null =>
    readerTarget(hit, { mode, columns, data, version, passage, selection, book, uiLang, title, host: ctxHost, textSelection, entriesOf });
  const onContextMenu = (e: ReactMouseEvent) => {
    // Always replaces the web view's menu (which would offer "Copy" for protected text).
    e.preventDefault();
    if (performance.now() - kbOpened.current < 500) return;
    const target = ctxTarget(detectTarget(e.target, scrollRef.current));
    if (target) void openContextMenu(target, { x: e.clientX, y: e.clientY });
  };
  /** Keyboard: the focused element, else the selected or focused verse, else the chapter. */
  const keyboardHit = (): DomHit | null => keyboardHitOf(scrollRef.current, { mode, columns, data, selection, focusedCanon });
  const openByKeyboard = (hit: DomHit | null) => {
    const target = ctxTarget(hit);
    const el = hit?.el ?? scrollRef.current;
    if (!target || !el) return;
    kbOpened.current = performance.now();
    void openContextMenu(target, { ...anchorPoint(el), keyboard: true });
  };
  /** Test-only (VITE_CTXMENU_DEMO): opens the menus through the keyboard path for screenshots. */
  const demoRef = useRef<(kind: 'word' | 'verse' | 'chapter') => void>(() => undefined);
  demoRef.current = (kind) => {
    const root = scrollRef.current;
    if (!root) return;
    const verse = root.querySelector('[data-ctx="verse"][data-verse="16"]') ?? root.querySelector('[data-ctx="verse"]');
    const el = kind === 'word' ? (verse?.querySelector('[data-ctx="word"].linked') ?? root.querySelector('[data-ctx="word"].linked')) : kind === 'verse' ? verse : root.querySelector('.rd-title');
    if (el) openByKeyboard(detectTarget(el, root));
  };
  useEffect(() => {
    if (!data || !import.meta.env.DEV) return;
    runContextMenuDemo(props.api.id, () => go({ book: 43, chapter: 3 }), (kind) => demoRef.current(kind));
  }, [data, props.api.id, go]);

  // "Highlight this lemma everywhere": the words of the lemma in this reader, rendered by the views
  // (a class set from outside would be lost whenever React rewrites a word's class).
  const lemma = useLemmaHighlight((s) => s.lemma);
  const lemmaTokens = useMemo(() => lemmaTokensOf(lemma, mode, data, lookups, ilIndex), [lemma, mode, data, lookups, ilIndex]);

  // Corresponding-word highlighting (V040, Accordance "sympathetic highlighting"): a word hovered
  // in another reader, or in another column of this one, marks the words with the same Strong number
  // in the same verse here. Applied straight to the DOM from the store subscription, so hovering
  // never re-renders the reader; the work is bounded to the verse(s) of the hovered word.
  useSympathetic({ scrollRef, panelId, mode, data, columns, entriesOf, versePerLine });
  // Reading progress (A2): the chapter counts as read once it was open long enough and its end in view.
  const autoRead = useReadSettings((s) => s.auto);
  const autoSeconds = useReadSettings((s) => s.seconds);
  useReadTracker({
    visitKey: visible && data && inTauri() ? `${version}|${passage.book}|${passage.chapter}` : null,
    enabled: autoRead,
    seconds: autoSeconds,
    atEnd: () => endInView(scrollRef.current, lastVerseRow(scrollRef.current, passage.book, passage.chapter)),
    onRead: () => void readingApi.auto(passage.book, passage.chapter, version).catch(() => undefined),
  });

  const stepBook = (delta: 1 | -1) => {
    const idx = book ? books.indexOf(book) : -1;
    const next = books[idx + delta];
    if (next) go({ book: next.book, chapter: 1 });
  };
  menuActionRef.current = (id) => {
    const markAction = markActionOf(id);
    if (markAction) {
      markShortcut(markAction);
      return;
    }
    if (id.startsWith('edition:')) {
      const code = id.slice('edition:'.length);
      if (mode === 'parallel') setParams({ parallel: [code, ...parallelVersions.filter((c) => c !== code)].slice(0, MAX_PARALLEL) });
      else setParams({ version: code });
      return;
    }
    switch (id) {
      case 'context-rail':
        toggleRail();
        break;
      case 'prev-chapter':
        step(-1);
        break;
      case 'next-chapter':
        step(1);
        break;
      case 'prev-book':
        stepBook(-1);
        break;
      case 'next-book':
        stepBook(1);
        break;
      case 'go-back':
        back();
        break;
      case 'go-forward':
        forward();
        break;
      case 'prev-verse':
        moveSelection(-1);
        break;
      case 'next-verse':
        moveSelection(1);
        break;
      case 'goto-passage':
        setPicker(true);
        break;
      case 'reader-mode-read':
      case 'reader-mode-parallel':
      case 'reader-mode-interlinear': {
        const m = id.slice('reader-mode-'.length) as Mode;
        setParams({ mode: m, parallel: m === 'parallel' && !props.params.parallel ? defaultParallel(version) : props.params.parallel });
        break;
      }
      case 'reader-mode-interlinear-toggle':
        setParams({ mode: mode === 'interlinear' ? 'read' : 'interlinear' });
        break;
      case 'reader-witness-toggle':
        setParams({ witness: witnessKind ? null : 'all', mode: mode === 'parallel' ? 'read' : mode });
        break;
      case 'reader-diff-toggle':
        // On: against the primary edition (the first column); a column's or pane's menu picks another base.
        if (diff) setParams({ diffBase: undefined });
        else if (mode === 'parallel' || split.active) setParams({ diffBase: mode === 'parallel' ? (parallelVersions[0] ?? version) : version });
        else setToast({ text: t('reader.diff.needsTwo') });
        break;
      case 'copy-cited':
        copySelection(false);
        break;
      case 'copy-footnote':
        copySelection(true);
        break;
    }
  };

  // The menus show this reader's state while it is the active panel.
  const patchMenu = useMenuContext((s) => s.patch);
  useEffect(() => {
    if (!isActive) return;
    patchMenu({
      readerMode: mode,
      readerVersion: mode === 'parallel' ? (parallelVersions[0] ?? version) : version,
      readerSelection: toolVerses.length > 0,
      canBack: history.past.length > 0,
      canForward: history.future.length > 0,
      readerDiff: diff != null,
    });
  }, [isActive, patchMenu, mode, version, parallelVersions, toolVerses.length, history, diff]);

  // Last-read place: the topmost visible verse, recorded once scrolling settles.
  const recordTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(recordTimer.current), []);
  const onScroll = () => {
    tooltip.current?.hide();
    if (contOn) cont.onScroll();
    if (mode !== 'read') return;
    window.clearTimeout(recordTimer.current);
    const { book: b, chapter: c } = passage;
    recordTimer.current = window.setTimeout(() => {
      const sc = scrollRef.current;
      if (!sc) return;
      const box = sc.getBoundingClientRect();
      const el = document.elementFromPoint(box.left + box.width / 2, box.top + 48)?.closest<HTMLElement>('[data-canon]');
      const canon = Number(el?.dataset.canon);
      if (canon > 0 && Math.floor(canon / 1000) === b * 1000 + c) recordSpot(b, c, canon % 1000);
    }, 1000);
  };

  const stripMarks = useMemo<StripMark[]>(() => {
    if (mode !== 'read' || !data) return [];
    const out: StripMark[] = [];
    const verseOf = (canonFrom: number, canonTo: number) => data.verses.find((v) => v.canonIds.some((id) => id >= canonFrom && id <= canonTo));
    for (const b of bookmarks.data ?? []) {
      if (b.anchor.type !== 'bible') continue;
      const v = verseOf(b.anchor.canonFrom, b.anchor.canonTo);
      if (v) out.push({ key: `f${b.id}`, kind: 'fav', targetId: `${props.api.id}-v${v.verse}`, title: `${t('reader.favourite')}: ${b.label || anchorLabel(b.anchor, uiLang)}` });
    }
    const spot = spots[passage.book];
    if (spot && spot.chapter === passage.chapter) {
      const v = verseOf(chapterBase + spot.verse, chapterBase + spot.verse);
      if (v) out.push({ key: 'last', kind: 'last', targetId: `${props.api.id}-v${v.verse}`, title: t('reader.lastRead', { verse: spot.verse }) });
    }
    return out;
  }, [mode, data, bookmarks.data, spots, passage.book, passage.chapter, chapterBase, props.api.id, t, uiLang]);

  const chapterView = mode === 'read' && gf.data ? (
    <ChapterView
      panelId={props.api.id}
      data={gf.data}
      lang={versionLang}
      title={title}
      selected={selectedVerses}
      focused={focusedVerses}
      margin={gf.data.version === 'RNT1630'}
      heat={heatMap}
      marks={verseMarks}
      own={ownMarks}
      versePerLine={versePerLine}
      handlers={handlers}
      linkOf={linkOfWord}
      lemma={lemmaTokens}
      wordClass={witnessWordClass}
      wordVf={vf.wordVf}
      wordGf={gf.wordGf}
    />
  ) : null;

  const empty = rowsReady && (mode === 'parallel' ? columns.every((c) => c.verses.length === 0) : data!.verses.length === 0);
  const split = useSplitHost({
    raw: props.params.split, panelId: props.api.id, group, scrollRef, version: booksVersion, mode, passage, versions, books, go, setParams,
    isActive: () => props.api.isActive, grammarFilters: props.params.grammarFilters, ctxHost, title, diff,
  });
  // The primary pane's chapter window for the split view's difference marks (read and interlinear mode).
  const mainDiffText = useMemo(
    () => (split.active && shownData && (mode === 'read' || mode === 'interlinear') ? { source: version, lang: versionLang, sections: (contOn ? [beforeShown, shownData, afterShown] : [shownData]).flatMap((d) => (d ? [{ data: d }] : [])) } : null),
    [split.active, shownData, beforeShown, afterShown, contOn, mode, version, versionLang],
  );
  useDiffPane({ panelId: props.api.id, paneId: MAIN, scope: scrollRef, text: mainDiffText, diff: split.active ? diff : null });
  const onParallelDiffMenu = useCallback((code: string, el: HTMLElement) => openDiffMenu(diff, code, el, t, (c) => setParams(diffPatch(diff, c))), [diff, t, setParams]);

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
            <VersionOptions versions={versions} label={(v) => versionOption(v, t('modules.badge'))} />
          </select>
        )}
        {mode !== 'parallel' && (
          <EditionSwitch versions={versions} version={version} from={props.params.showInFrom as string | undefined} onShow={(code) => setParams({ version: code, showInFrom: version })} />
        )}
        <button
          type="button"
          className="rd-passage-btn"
          onClick={() => setPicker((p) => !p)}
          onContextMenu={(e) => {
            e.preventDefault();
            const target = ctxTarget(null);
            if (target) void openContextMenu(target, { x: e.clientX, y: e.clientY });
          }}
          aria-expanded={picker}
          title={t('reader.pick')}
        >
          {title || t('reader.pick')}
          <ChevronDown size={14} />
        </button>
        <span className="toolbar-group">
          <button type="button" className="icon-btn" onClick={() => step(-1)} aria-label={t('reader.prev')} title={`${t('reader.prev')} (←)`}>
            <ChevronLeft size={16} />
          </button>
          <button type="button" className="icon-btn" onClick={() => step(1)} aria-label={t('reader.next')} title={`${t('reader.next')} (→)`}>
            <ChevronRight size={16} />
          </button>
        </span>
        <span className="rd-sep rd-hist" />
        <span className="toolbar-group rd-hist">
          <button type="button" className="icon-btn rd-hist" {...nav.buttonProps('back')} disabled={history.past.length === 0} aria-label={t('reader.back')} title={`${t('reader.back')} (${formatKeys(IS_MAC ? 'mod+[' : 'alt+arrowleft')}) · ${t('reader.recentHint')}`}>
            <ArrowLeft size={15} />
          </button>
          <button type="button" className="icon-btn rd-hist" {...nav.buttonProps('forward')} disabled={history.future.length === 0} aria-label={t('reader.forward')} title={`${t('reader.forward')} (${formatKeys(IS_MAC ? 'mod+]' : 'alt+arrowright')}) · ${t('reader.recentHint')}`}>
            <ArrowRight size={15} />
          </button>
          <button
            type="button"
            className="icon-btn rd-hist rd-recent"
            onClick={nav.openRecent}
            disabled={history.past.length === 0 && history.future.length === 0}
            aria-haspopup="menu"
            aria-label={t('reader.recent')}
            title={t('reader.recent')}
          >
            <ChevronDown size={14} />
          </button>
        </span>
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
        <span className="toolbar-group rd-font">
          <button type="button" className="icon-btn rd-font" onClick={() => setFontSize(fontSize - 1)} aria-label={t('reader.fontSmaller')} title={t('reader.fontSmaller')}>
            <AArrowDown size={16} />
          </button>
          <button type="button" className="icon-btn rd-font" onClick={() => setFontSize(fontSize + 1)} aria-label={t('reader.fontLarger')} title={t('reader.fontLarger')}>
            <AArrowUp size={16} />
          </button>
        </span>
        <button
          type="button"
          className={`icon-btn rd-hist${versePerLine ? ' active' : ''}`}
          onClick={() => setReaderOption('versePerLine', !versePerLine)}
          aria-pressed={versePerLine}
          aria-label={t('reader.versePerLine')}
          title={t('reader.versePerLine')}
        >
          <List size={16} />
        </button>
        <button
          type="button"
          className={`icon-btn rd-hist${showHighlights ? ' active' : ''}`}
          onClick={() => setReaderOption('showHighlights', !showHighlights)}
          aria-pressed={showHighlights}
          aria-label={showHighlights ? t('mark.hide') : t('mark.show')}
          title={`${showHighlights ? t('mark.hide') : t('mark.show')} · ${t('mark.hintRemove')}`}
        >
          <Highlighter size={16} />
        </button>
        {passage.book >= 40 && mode !== 'parallel' && (
          <button
            type="button"
            className={`icon-btn rd-hist${witnessKind ? ' active' : ''}`}
            onClick={() => setParams({ witness: witnessKind ? null : 'all' })}
            aria-pressed={witnessKind != null}
            aria-label={t('tc.readerToggle')}
            title={t('tc.readerToggle')}
          >
            <ScrollText size={16} />
          </button>
        )}
        {aloud.button}
        {vf.testament && <VisualFilterMenu testament={vf.testament} />}
        {gf.testament && <GrammarFilterMenu testament={gf.testament} filters={gf.filters} save={gf.save} />}
        {split.button}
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

      {mode === 'parallel' && <ParallelChips versions={versions} parallelVersions={parallelVersions} setParams={setParams} />}

      {witnessOn && <WitnessBar witnessKind={witnessKind} group={group} book={passage.book} setParams={setParams} />}

      <ChainBar passage={passage} go={go} />

      <VisualFilterLegend vf={vf} />
      <GrammarFilterLegend gf={gf} current={[...focusedCanon][0] ?? null} onStep={stepGrammarHit} />

      {picker && <PassagePicker books={books} current={passage} onPick={onPick} onClose={() => setPicker(false)} favourites={favourites} lastRead={spots} editionLang={versions.find((v) => v.code === booksVersion)?.lang} />}

      <div className="rd-main">
      <div ref={split.bodyRef} className="rd-scrollwrap">
      <div
        ref={scrollRef}
        className={`rd-scroll${isProtected ? ' protected' : ''}${stale ? ' rd-stale' : ''}${contOn ? ' rd-continuous' : ''}`}
        // The edition of selected verses dragged onto "On air" or the Live Studio (S9, live/content/drag.ts).
        data-live-edition={version}
        aria-busy={stale || undefined}
        style={{ fontSize }}
        tabIndex={0}
        role="document"
        aria-label={split.ariaLabel ?? (title || undefined)}
        onCopy={blockCopy}
        onCut={blockCopy}
        onContextMenu={onContextMenu}
        onScroll={onScroll}
        onWheel={contOn ? (e) => cont.onWheel(e.deltaY) : undefined}
        onMouseOver={rail !== 'hidden' ? onPeek : undefined}
      >
        {error && <p className="error rd-message">{error}</p>}
        {empty && !error && <p className="muted rd-message">{t('reader.empty')}</p>}
        {mode === 'read' && gf.data && contOn && cont.before && beforeShown && (
          <ContinuousChapter
            key={refKey(cont.before.ref)}
            panelId={props.api.id}
            chapter={cont.before.ref}
            data={beforeShown}
            title={chapterTitle(cont.before.ref)}
            lang={versionLang}
            versePerLine={versePerLine}
            highlights={highlights}
            callbacks={neighbourCalls}
          />
        )}
        {mode === 'read' && gf.data && (contOn ? <div className="rd-cs" {...{ [SECTION_ATTR]: refKey(passage) }}>{chapterView}</div> : chapterView)}
        {mode === 'read' && gf.data && contOn && cont.after && afterShown && (
          <ContinuousChapter
            key={refKey(cont.after.ref)}
            panelId={props.api.id}
            chapter={cont.after.ref}
            data={afterShown}
            title={chapterTitle(cont.after.ref)}
            lang={versionLang}
            versePerLine={versePerLine}
            highlights={highlights}
            callbacks={neighbourCalls}
          />
        )}
        {mode === 'interlinear' && shownData && (
          <InterlinearView
            panelId={props.api.id}
            data={shownData}
            interlinear={interlinear}
            lookups={lookups}
            title={title}
            selected={selectedVerses}
            focused={focusedVerses}
            handlers={handlers}
            srcClass={witnessSrcClass}
            srcVf={vf.srcVf}
            srcGf={gf.srcGf}
            lemma={lemmaTokens}
          />
        )}
        {mode === 'parallel' && (
          <ParallelView
            panelId={props.api.id}
            columns={shownColumns}
            chapter={passage.chapter}
            selectedCanon={selection}
            focusedCanon={focusedCanon}
            onVerse={onParallelVerse}
            highlights={highlights}
            onMark={onParallelMark}
            onWord={onParallelWord}
            diff={diff}
            onDiffMenu={onParallelDiffMenu}
          />
        )}
      </div>
      {find.bar}
      <ReadingRuler scrollRef={scrollRef} />
      <ScrollMarks scrollRef={scrollRef} marks={stripMarks} layoutKey={`${fontSize}-${versePerLine}`} />
      {toolVerses.length > 0 && (
        <MarkToolbar
          selection={selection}
          verses={toolVerses}
          book={passage.book}
          chapter={passage.chapter}
          version={toolEdition?.version ?? version}
          highlights={highlights}
          onClear={() => setSelection(new Set())}
          onMessage={(text, isError) => setToast({ text, error: isError })}
          request={toolRequest}
        />
      )}
      {toast && <ReaderToast toast={toast} />}
      </div>
      {split.view}
      {rail !== 'hidden' && (
        <aside className={`rd-rail ${rail}`}>
          <ContextRail
            canonId={railCanon}
            group={group}
            version={version}
            onPassage={go}
            onClose={closeRail}
            detach={railDetach}
          />
        </aside>
      )}
      </div>
      {aloud.bar}
      {copyHint && <div className="rd-protected-hint" role="status">{t('reader.protected')}</div>}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </div>

      <TooltipHost control={tooltip} />
      {/* Portal: dock panels are transformed, which would turn `position: fixed` into panel-relative. */}
      {note && createPortal(<NotePopover anchor={note.anchor} note={note.note} onRef={goCanon} onClose={() => setNote(null)} />, document.body)}
    </div>
  );
}
