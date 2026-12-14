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
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useFindBar } from '../../app/find/FindBar';
import { AArrowDown, AArrowUp, ArrowLeft, ArrowRight, BookOpenText, ChevronDown, ChevronLeft, ChevronRight, Columns3, Highlighter, List, PanelRight, Rows3, ScrollText, X } from 'lucide-react';
import { api, inTauri, markStartup, userApi, type BookInfo, type Highlight, type VersionInfo } from '../../ipc/api';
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
import { RAIL_MIN_PANEL_WIDTH, canonOfPassage, heatByVerse, railMode } from '../context/rail';
import { useRail } from '../context/railStore';
import { InterlinearView } from './InterlinearView';
import { ParallelView, type ParallelWord } from './ParallelView';
import { clickWord, hoverKeys, hoverWord, leaveWord, parallelLemmas, parallelMatches, reliableLemmas, sharesVerse, useWordHover, type HoverWord } from './hover';
import { PassagePicker, bookLong, type PickTarget } from './PassagePicker';
import { EditionSwitch } from './EditionSwitch';
import { NotePopover, TooltipHost, anchorOf, type Anchor, type TooltipControl } from './Popovers';
import { useChapterScroll } from './useChapterScroll';
import { useReaderHistory } from './useReaderHistory';
import { edgeLoaded, neighborChapter, stepVerse } from './navigate';
import { samePassage, type Place } from './history';
import { formatKeys, IS_MAC } from '../../app/actions';
import { alignParallel } from './parallel';
import { verseAnnouncement } from './announce';
import { alignKey, alignmentIndex, buildLookups, entriesForToken, isLikely, linkOf as tokenLink, mergeLookups, type AlignIndex, type WordEntry, type WordLookups } from './words';
import { versionLabel, versionOption } from '../../ipc/modules';
import { marksBy, topMark, type VerseMark } from './marks';
import { MarkToolbar, clearSelectionMarks, copySelectedVerses, lastMarkColor, markSelection, type SelectedVerse } from './MarkToolbar';
import { markActionOf, type MarkAction } from '../../app/menu/markKeys';
import { useCiteSettings } from '../../app/cite/settings';
import { useMenuContext } from '../../app/menu/state';
import { ScrollMarks, type StripMark } from './ScrollMarks';
import { favouriteChapters, loadSpots, recordSpot, type Spots } from './lastRead';
import { hebrewDisplay, isHebrew } from '../../core/originalText';
import { anchorPoint, detectTarget, type DomHit } from '../../app/contextmenu/detect';
import { isContextMenuKey, openContextMenu } from '../../app/contextmenu/open';
import { useLemmaHighlight } from '../../app/contextmenu/common';
import { runContextMenuDemo } from '../../app/contextmenu/demo';
import type { ReaderHost, Target, TargetVerse, VerseTarget, WordInfo as CtxWord } from '../../app/contextmenu/types';
import { safeTokens } from './ChapterView';
import './ctxItems';
// Text-witness marks (FEATURES N11).
import '../textcrit/texts';
import '../textcrit/marks.css';
import { textcritApi, type WordMark } from '../../ipc/textcrit';
import { markedClasses, witnessClassName, type WitnessKind } from '../textcrit/model';
import { WitnessLegend } from '../textcrit/shared';
import { useReadAloud } from './ReadAloud';
// Visual filters: morphology colouring (FEATURES N18).
import { VisualFilterLegend, VisualFilterMenu, useVfReader } from './visualFilters';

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

const NO_COLUMNS: VersionColumn[] = [];
const NO_HEAT: HeatVerse[] = [];
const NO_LEMMA: ReadonlyMap<number, ReadonlySet<number>> = new Map();

/** Original-language words of a token: own link, own tagging, else its alignment (`aligned`). */
function tokenEntries(lk: WordLookups, aligned: AlignIndex | null, row: ReaderVerse, token: VerseToken): WordEntry[] {
  return entriesForToken(lk, token, row.canonId, row.verse, aligned ?? lk.aligned);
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
  /** The chapter of the passage, or null while it loads. */
  const data = loaded?.key === chapterKey ? loaded.data : null;
  const interlinear = loadedIl?.key === chapterKey ? loadedIl.data : null;
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Set<number>>(new Set());
  // The word tooltip keeps its own state (TooltipHost): hovering never re-renders the reader.
  const tooltip = useRef<TooltipControl | null>(null);
  const [note, setNote] = useState<{ anchor: Anchor; note: VerseNote } | null>(null);
  const [picker, setPicker] = useState(false);
  const [toast, setToast] = useState<{ text: string; error?: boolean; undo?: () => void } | null>(null);
  const versePerLine = useSettings((s) => s.versePerLine);
  const showHighlights = useSettings((s) => s.showHighlights);
  const setReaderOption = useSettings((s) => s.setReaderOption);
  const hebrewAccents = useSettings((s) => s.hebrewAccents);
  const hebrewVowels = useSettings((s) => s.hebrewVowels);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Find on page (⌘F / Ctrl+F while the reader is the active panel).
  const find = useFindBar(props.api.id, scrollRef);

  // Context rail: remembered open state, panel width (auto-collapse), overlay in narrow panels,
  // verse peeked with ⌥ while hovering.
  const railOpen = useRail((s) => s.open);
  const setRailOpen = useRail((s) => s.setOpen);
  // Only the rail breakpoint matters: a sash drag re-renders the reader when it is crossed, not per pixel.
  const [wide, setWide] = useState(true);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const [peek, setPeek] = useState<number | null>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => setWide((entries[0]?.contentRect.width ?? el.clientWidth) >= RAIL_MIN_PANEL_WIDTH));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rail = railMode(railOpen, wide ? RAIL_MIN_PANEL_WIDTH : 0, narrowOpen);
  const toggleRail = () => {
    if (rail === 'overlay' || (rail === 'hidden' && !wide)) setNarrowOpen((o) => !o);
    else setRailOpen(!railOpen);
  };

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
  const drawn = mode === 'parallel' ? null : (loaded?.data ?? null);
  const shownData = useMemo(() => {
    if (!drawn || plainHebrew || !isHebrew(versionLang)) return drawn;
    return { ...drawn, verses: drawn.verses.map((v) => ({ ...v, text: hebrewDisplay(v.text, hebrewOpts) })) };
  }, [drawn, plainHebrew, versionLang, hebrewOpts]);
  const drawnColumns = loadedCols?.columns ?? NO_COLUMNS;
  const shownColumns = useMemo(
    () =>
      plainHebrew
        ? drawnColumns
        : drawnColumns.map((c) => (isHebrew(c.lang) ? { ...c, verses: c.verses.map((v) => ({ ...v, text: hebrewDisplay(v.text, hebrewOpts) })) } : c)),
    [drawnColumns, plainHebrew, hebrewOpts],
  );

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
  const { history, back, forward } = nav;

  const booksVersion = mode === 'parallel' ? parallelVersions[0] ?? version : version;
  const parallelKey = parallelVersions.join(',');

  useEffect(() => {
    api.listVersions().then(setVersions).catch((e) => setError(errorText(e, t)));
  }, []);
  useEffect(() => {
    // Editions switched quickly: only the answer for the edition shown may set the book list.
    let live = true;
    api
      .listBooks(booksVersion)
      .then((b) => live && setBooks(b))
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [booksVersion]);

  /** Book and chapter of the rows on screen, once they are those of the passage. */
  const rowsReady = mode === 'parallel' ? columns !== NO_COLUMNS : data != null;
  const shownChapter = rowsReady ? { book: passage.book, chapter: passage.chapter } : null;
  useEffect(() => {
    if (mode === 'parallel') return;
    let live = true;
    const key = `${version}|${passage.book}|${passage.chapter}|${uiLang}`;
    readerApi
      .chapter(version, passage.book, passage.chapter, uiLang)
      .then((d) => {
        if (!live) return;
        setLoaded({ key, data: d });
        setError(null);
      })
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [mode, version, passage.book, passage.chapter, uiLang]);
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
      .catch((e) => live && setError(errorText(e, t)));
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [mode, parallelKey, passage.book, passage.chapter]);

  useEffect(() => {
    setSelection(new Set());
    setNote(null);
    tooltip.current?.hide();
    setPeek(null);
  }, [passage.book, passage.chapter, version, mode]);
  useEffect(() => setPeek(null), [passage.verse]);

  const vf = useVfReader({ data: shownData, mode, version, lang: versionLang, book: passage.book, lookups });

  const focusedCanon = useMemo(() => passageCanon(passage), [passage]);
  const selectedVerses = useMemo(() => localVerses(data, selection), [data, selection]);
  const focusedVerses = useMemo(() => localVerses(data, focusedCanon), [data, focusedCanon]);

  // A new chapter opens at its top; the focused passage is centred when it or the rows change
  // (not after the user's own selection).
  const firstFocused = mode === 'parallel' ? [...focusedCanon][0] : [...focusedVerses][0];
  const chapterScroll = useChapterScroll({
    scrollRef,
    shown: shownChapter,
    rows: mode === 'parallel' ? columns : data,
    mode,
    passage,
    focusId: firstFocused == null ? null : `${props.api.id}-${mode === 'parallel' ? 'c' : 'v'}${firstFocused}`,
  });

  // `record`: a jump the history keeps (it stores the place left, with its verse); selections and
  // verse steps are not recorded.
  const go = useCallback(
    (p: Passage, record = true) => {
      nav.expect(p, record);
      apply(p, record);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [apply],
  );

  const book = books.find((b) => b.book === passage.book);
  const title = book ? `${bookLong(book, uiLang)} ${passage.chapter}` : '';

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
      chapterScroll.keep(to);
      go(to, false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    if (!wide) setNarrowOpen(true);
    else setRailOpen(true);
  };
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
  useEffect(() => {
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, columns, passage.book, passage.chapter]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
    if (isContextMenuKey(e) && scrollRef.current?.contains(target)) {
      e.preventDefault();
      openByKeyboard(keyboardHit());
      return;
    }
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

  // The rail as a dock panel of its own (`context`): it follows this reader's link group (or, for
  // an unlinked reader, stays at the verse shown now); the rail closes here.
  // Stable while nothing they depend on changes: the rail is memoised.
  const closeRail = useCallback(() => (rail === 'overlay' ? setNarrowOpen(false) : setRailOpen(false)), [rail, setRailOpen]);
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
  const ctxTarget = (hit: DomHit | null): Target | null => {
    const col = mode === 'parallel' ? (columns.find((c) => c.version === hit?.version) ?? columns[0] ?? null) : null;
    if (!col && !data) return null;
    const edition = col?.version ?? data?.version ?? version;
    const prot = col ? col.protected : (data?.protected ?? false);
    const all: (TargetVerse & { chapter: number })[] = (col ? col.verses : (data?.verses ?? [])).map((v) => ({ verse: v.verse, chapter: v.chapter, canonIds: v.canonIds, text: v.text }));
    const base = { version: edition, protected: prot, book: passage.book, chapter: passage.chapter, host: ctxHost(), textSelection: prot ? undefined : textSelection() };
    const verseOf = (canon: number, withSelection: boolean): VerseTarget | null => {
      if (withSelection && selection.has(canon)) {
        const vs = all.filter((v) => v.canonIds.some((id) => selection.has(id)));
        return { ...base, kind: vs.length > 1 ? 'verses' : 'verse', canonIds: [...selection].sort((a, b) => a - b), verses: vs };
      }
      const row = all.find((v) => v.canonIds.includes(canon));
      return row ? { ...base, kind: 'verse', canonIds: [...row.canonIds].sort((a, b) => a - b), verses: [row] } : null;
    };
    if (hit?.kind === 'word' && data && !col) {
      const row = data.verses.find((v) => v.verse === hit.verse);
      const token = row ? safeTokens(row.tokensJson).find((tk) => tk.index === hit.token) : undefined;
      const verse = row ? verseOf(row.canonIds[0]!, false) : null;
      if (row && token && verse) {
        const words = entriesOf(row, token).map<CtxWord>((e) => ({
          testament: e.testament,
          strong: e.strong,
          lemma: e.lemma,
          surface: e.surface,
          translit: e.translit,
          gloss: e.gloss?.text ?? null,
          morph: e.morph,
          morphText: e.morphLabel?.text ?? null,
          srcWordId: e.srcWordId,
        }));
        return { ...base, kind: 'word', text: row.text.slice(token.start, token.end), canonId: row.canonId, token: token.index, words, verse };
      }
    }
    if ((hit?.kind === 'word' || hit?.kind === 'verse') && hit.canon != null) {
      const v = verseOf(hit.canon, true);
      if (v) return v;
    }
    const rows = all.filter((v) => v.chapter === passage.chapter);
    return { ...base, kind: 'chapter', bookName: book ? bookLong(book, uiLang) : title, verseCount: rows.length, chapterCount: book?.chapterCount ?? 0, verses: rows };
  };
  const onContextMenu = (e: ReactMouseEvent) => {
    // Always replaces the web view's menu (which would offer "Copy" for protected text).
    e.preventDefault();
    if (performance.now() - kbOpened.current < 500) return;
    const target = ctxTarget(detectTarget(e.target, scrollRef.current));
    if (target) void openContextMenu(target, { x: e.clientX, y: e.clientY });
  };
  /** Keyboard: the focused element, else the selected or focused verse, else the chapter. */
  const keyboardHit = (): DomHit | null => {
    const root = scrollRef.current;
    if (!root) return null;
    const active = document.activeElement;
    const fromFocus = active && active !== root && root.contains(active) ? detectTarget(active, root) : null;
    if (fromFocus && fromFocus.kind !== 'chapter') return fromFocus;
    const canon = selection.size > 0 ? Math.min(...selection) : [...focusedCanon][0];
    const verseEl =
      canon != null
        ? [...root.querySelectorAll<HTMLElement>('[data-ctx="verse"]')].find((el) => {
            const row = (mode === 'parallel' ? columns[0]?.verses : data?.verses)?.find((v) => v.canonIds[0] === Number(el.dataset.canon));
            return row?.canonIds.includes(canon) ?? false;
          })
        : undefined;
    return detectTarget(verseEl ?? root.querySelector('[data-ctx="chapter"]'), root);
  };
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
  }, [data, props.api.id]);

  // "Highlight this lemma everywhere": the words of the lemma in this reader, rendered by the views
  // (a class set from outside would be lost whenever React rewrites a word's class).
  const lemma = useLemmaHighlight((s) => s.lemma);
  const lemmaTokens = useMemo(() => {
    if (!lemma || mode === 'parallel' || !data) return NO_LEMMA;
    const out = new Map<number, Set<number>>();
    for (const row of data.verses) {
      for (const token of safeTokens(row.tokensJson)) {
        if (!tokenEntries(lookups, ilIndex, row, token).some((e) => e.testament === lemma.testament && e.strong === lemma.strong)) continue;
        const set = out.get(row.verse);
        if (set) set.add(token.index);
        else out.set(row.verse, new Set([token.index]));
      }
    }
    return out;
  }, [lemma, mode, data, lookups, ilIndex]);

  // Corresponding-word highlighting (V040, Accordance "sympathetic highlighting"): a word hovered
  // in another reader, or in another column of this one, marks the words with the same Strong number
  // in the same verse here. Applied straight to the DOM from the store subscription, so hovering
  // never re-renders the reader; the work is bounded to the verse(s) of the hovered word.
  const sympathetic = useSettings((s) => s.sympathetic);
  const symState = useRef({ mode, data, columns, entriesOf });
  symState.current = { mode, data, columns, entriesOf };
  useEffect(() => {
    if (!sympathetic) return;
    let marked: Element[] = [];
    const clear = () => {
      for (const el of marked) el.classList.remove('sym-hl');
      marked = [];
    };
    const mark = (el: Element | null | undefined) => {
      if (!el) return;
      el.classList.add('sym-hl');
      marked.push(el);
    };
    const apply = (w: HoverWord | null) => {
      clear();
      const root = scrollRef.current;
      if (!w || !root || w.words.length === 0) return;
      const keys = hoverKeys(w);
      const { mode: m, data: d, columns: cols, entriesOf: entries } = symState.current;
      if (m === 'parallel') {
        for (const col of cols) {
          if (w.source === `${panelId}|${col.version}`) continue;
          for (const v of col.verses) {
            if (!v.strongs?.length || !sharesVerse(v.canonIds, w.canonIds)) continue;
            const toks = parallelMatches(v.strongs, keys);
            if (toks.length === 0) continue;
            const verseEl = root.querySelector(`.rd-par-cell[data-version="${CSS.escape(col.version)}"] [data-ctx="verse"][data-canon="${v.canonIds[0]}"]`);
            for (const tok of toks) mark(verseEl?.querySelector(`[data-tok="${tok}"]`));
          }
        }
        return;
      }
      if (w.source === panelId || !d) return;
      for (const row of d.verses) {
        if (!sharesVerse(row.canonIds, w.canonIds)) continue;
        const byIndex = new Map(safeTokens(row.tokensJson).map((tk) => [tk.index, tk]));
        for (const verseEl of root.querySelectorAll(`[data-ctx="verse"][data-verse="${row.verse}"]`)) {
          for (const el of verseEl.querySelectorAll<HTMLElement>('[data-ctx="word"].linked')) {
            const token = byIndex.get(Number(el.dataset.tok));
            if (token && reliableLemmas(entries(row, token)).some((x) => keys.has(`${x.testament}:${x.strong}`))) mark(el);
          }
        }
      }
    };
    apply(useWordHover.getState().current);
    const unsub = useWordHover.subscribe((s, prev) => {
      if (s.current !== prev.current) apply(s.current);
    });
    return () => {
      unsub();
      clear();
    };
  }, [sympathetic, panelId, mode, data, columns, versePerLine]);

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
    });
  }, [isActive, patchMenu, mode, version, parallelVersions, toolVerses.length, history]);

  // Last-read place: the topmost visible verse, recorded once scrolling settles.
  const recordTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(recordTimer.current), []);
  const onScroll = () => {
    tooltip.current?.hide();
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

  const empty = rowsReady && (mode === 'parallel' ? columns.every((c) => c.verses.length === 0) : data!.verses.length === 0);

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
            // The native select sits invisibly over the label: its own width (longest option) and
            // arrow would stretch the row.
            <span className="rd-add">
              {t('reader.addVersion')}
              <select
                value=""
                aria-label={t('reader.addVersion')}
                onChange={(e) => e.target.value && setParams({ parallel: [...parallelVersions, e.target.value] })}
              >
                <option value="">{t('reader.addVersion')}</option>
                <VersionOptions
                  versions={versions.filter((v) => !parallelVersions.includes(v.code))}
                  label={(v) => `${versionLabel(v)} · ${v.title}${v.module ? ` · ${t('modules.badge')}` : ''}`}
                />
              </select>
            </span>
          )}
        </div>
      )}

      {witnessOn && (
        <div className="rd-wit-legend">
          <label>
            {t('tc.readerShow')}{' '}
            <select value={witnessKind ?? 'all'} onChange={(e) => setParams({ witness: e.target.value })}>
              {(['all', 'tr', 'na', 'diff'] as const).map((k) => (
                <option key={k} value={k}>
                  {t(`tc.kind.${k}`)}
                </option>
              ))}
            </select>
          </label>
          <WitnessLegend minor={false} />
          <button type="button" onClick={() => openPanel('witnesses', { group, book: passage.book }, { reuse: true })}>
            {t('tc.openPanel')}
          </button>
          <span title={t('tc.readerHint')}>ⓘ</span>
        </div>
      )}

      <VisualFilterLegend vf={vf} />

      {picker && <PassagePicker books={books} current={passage} onPick={onPick} onClose={() => setPicker(false)} favourites={favourites} lastRead={spots} editionLang={versions.find((v) => v.code === booksVersion)?.lang} />}

      <div className="rd-main">
      <div className="rd-scrollwrap">
      <div
        ref={scrollRef}
        className={`rd-scroll${isProtected ? ' protected' : ''}${stale ? ' rd-stale' : ''}`}
        aria-busy={stale || undefined}
        style={{ fontSize }}
        tabIndex={0}
        role="document"
        aria-label={title || undefined}
        onCopy={blockCopy}
        onCut={blockCopy}
        onContextMenu={onContextMenu}
        onScroll={onScroll}
        onMouseOver={rail !== 'hidden' ? onPeek : undefined}
      >
        {error && <p className="error rd-message">{error}</p>}
        {empty && !error && <p className="muted rd-message">{t('reader.empty')}</p>}
        {mode === 'read' && vf.data && (
          <ChapterView
            panelId={props.api.id}
            data={vf.data}
            lang={versionLang}
            title={title}
            selected={selectedVerses}
            focused={focusedVerses}
            margin={vf.data.version === 'RNT1630'}
            heat={heatMap}
            marks={verseMarks}
            versePerLine={versePerLine}
            handlers={handlers}
            linkOf={linkOfWord}
            lemma={lemmaTokens}
            wordClass={witnessWordClass}
            wordVf={vf.wordVf}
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
          />
        )}
      </div>
      {find.bar}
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
      {toast && (
        <div className={`rd-toast${toast.error ? ' error' : ''}`} role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button type="button" onClick={toast.undo}>
              {t('mark.undo')}
            </button>
          )}
        </div>
      )}
      </div>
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
