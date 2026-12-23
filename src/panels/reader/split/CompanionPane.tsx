/**
 * A companion pane of the split view (ADR 0012 point 2): one Bible edition or imported Bible module in
 * read or interlinear mode, with continuous scroll over its chapter window (the chapter and its
 * neighbours, loaded by `useContinuous` like the reader's own continuous scroll and through the same
 * command). Its place is `center` (in its own numbering), set by the split view (coupled: translated
 * from the leader) or by the pane itself (scroll, own navigation). Words show their Strong tooltip,
 * notes their popover; a click on a word sets the link group's word like the reader does.
 *
 * Integration with the reader (plan 1.0.0 PC3), each for the pane's own edition and chapters:
 * corresponding-word highlighting both ways (`usePaneSympathetic`, hovers published as
 * `paneHoverSource`), the reader's context menu (`paneTarget`, with the pane's entries), its own
 * "find on page" bar (`usePaneFind`), the user's highlights and own-link marks, and the visual and
 * grammar filters on its current chapter (like the reader, which filters its current chapter only).
 *
 * The scroll element is handed to `register` so the split view can attach it to the coupler.
 */
import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { api, inTauri, userApi, type BookInfo, type Highlight } from '../../../ipc/api';
import type { ChapterData, ReaderVerse, VerseNote } from '../../../ipc/reader';
import { useLinks, useSettings, type LinkGroup, type Passage } from '../../../app/store';
import { useT } from '../../../app/i18n';
import { errorText, useUserData } from '../../../app/userData';
import { openPanel } from '../../../app/workspaceApi';
import { anchorPoint, detectTarget } from '../../../app/contextmenu/detect';
import { isContextMenuKey, openContextMenu } from '../../../app/contextmenu/open';
import type { ReaderHost } from '../../../app/contextmenu/types';
import { useOwnAt } from '../../../app/crosslinks/OwnLinks';
import { selectionTextIn } from '../../../app/selectionGuard';
import { marksByVerse } from '../../../app/crosslinks/model';
import { hebrewDisplayVerse, isHebrew } from '../../../core/originalText';
import { ContinuousChapter, type NeighbourCallbacks } from '../ContinuousChapter';
import { NotePopover, TooltipHost, anchorOf, type Anchor, type TooltipControl } from '../Popovers';
import { bookLong } from '../PassagePicker';
import { SECTION_ATTR, useContinuous } from '../useContinuous';
import { refKey } from '../continuous';
import { clickWord, hoverWord, leaveWord, reliableLemmas, type HoverWord } from '../hover';
import { chapterLookups, paneHoverSource, usePaneSympathetic } from '../useSympathetic';
import { useVfReader } from '../visualFilters/useVfReader';
import { useGrammarFilters } from '../grammarFilters';
import type { ChapterRef } from '../navigate';
import { buildLookups, type WordEntry } from '../words';
import { InterlinearSection } from './InterlinearSection';
import { paneKeyboardHit, paneTarget, type PaneSection } from './paneTarget';
import type { PaneMode } from './state';
import { usePaneFind } from './usePaneFind';
import { useDiffPane, type ReaderDiff } from '../diffMarks';

/** Room a jump leaves above the line its verse starts on, as the reader leaves it. */
const JUMP_ROOM = 8;

/**
 * The verse at the top of a pane's scroll element: its chapter section and local number. The first one
 * not scrolled away, except its last words on or above the first line another verse starts on, where
 * a jump to that verse put it: the pane reopens there and must not move up a verse each time.
 */
export function topVerse(sc: HTMLElement | null): { book: number; chapter: number; verse: number } | null {
  if (!sc) return null;
  const top = sc.getBoundingClientRect().top;
  const placeOf = (el: HTMLElement) => {
    const [book, chapter] = (el.closest(`[${SECTION_ATTR}]`)?.getAttribute(SECTION_ATTR) ?? '').split(':').map(Number);
    const verse = Number(el.dataset.verse);
    return book && chapter && Number.isInteger(verse) && verse > 0 ? { book, chapter, verse } : null;
  };
  let first: HTMLElement | null = null;
  let before: string | undefined;
  for (const el of sc.querySelectorAll<HTMLElement>(`[${SECTION_ATTR}] [data-verse]`)) {
    // A verse in several pieces (paragraphs, poetry lines) starts with its first one.
    const starts = el.dataset.verse !== before;
    before = el.dataset.verse;
    if (el.getBoundingClientRect().bottom <= top + 1) continue;
    first ??= el;
    const line = (el.getClientRects()[0] ?? el.getBoundingClientRect()).top - top;
    if (line > JUMP_ROOM + 1) break;
    if (starts && line >= -1) return placeOf(el);
  }
  return first && placeOf(first);
}

/** A pane's own navigation target. */
export interface PaneJump {
  ref: ChapterRef;
  verse?: number;
  seq: number;
}

export interface CompanionPaneProps {
  id: string;
  panelId: string;
  source: string;
  mode: PaneMode;
  /** Language of the edition (`hbo` reads right to left, Hebrew vowels/accents options apply). */
  lang: string | undefined;
  /** The pane's chapter in its own numbering; null while the split view works it out. */
  center: ChapterRef | null;
  /** A jump (a new `seq` each time): once that chapter is drawn the pane scrolls to the verse or its top. */
  jump: PaneJump | null;
  group: LinkGroup | null;
  /** The panel's grammar filters (`params.grammarFilters`), applied to the pane's chapter too. */
  grammarFilters: unknown;
  /** The chapter at the pane's reading line changed by scrolling. */
  onCenter: (id: string, ref: ChapterRef) => void;
  /** The pane came to rest after scrolling: the verse at its top (saved for a decoupled pane). */
  onRest?: (id: string, place: { book: number; chapter: number; verse: number }) => void;
  /** Its books (for names and navigation), reported to the split view. */
  onBooks: (id: string, books: BookInfo[]) => void;
  /** Called with the scroll element once it exists and with null when it goes. */
  register: (id: string, el: HTMLDivElement | null) => void;
  /** A reference in a note: the panel moves there. */
  go: (p: Passage) => void;
  /** The context-menu host of this pane (`canon`: the verse the menu is about, if any). */
  ctxHost: (id: string, canon: number | null) => ReaderHost;
  /** Raised by the split view when ⌘F should open this pane's find bar. */
  findTick: number;
  ariaLabel: string;
  /** "Mark differences against …" of the panel (CW1b). */
  diff: ReaderDiff | null;
}

const FALLBACK: ChapterRef = { book: 1, chapter: 1 };
const NO_HIGHLIGHTS: readonly Highlight[] = [];
const noSave = () => undefined;
/** Lookups while no chapter is drawn. */
const NO_LOOKUPS = buildLookups([], []);

export const CompanionPane = memo(function CompanionPane(props: CompanionPaneProps) {
  const { id, panelId, source, mode, lang, center, jump, group, grammarFilters, onCenter, onRest, onBooks, register, go, ctxHost, findTick, ariaLabel, diff } = props;
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const fontSize = useSettings((s) => s.fontSize);
  const versePerLine = useSettings((s) => s.versePerLine);
  const hebrewAccents = useSettings((s) => s.hebrewAccents);
  const hebrewVowels = useSettings((s) => s.hebrewVowels);
  const showHighlights = useSettings((s) => s.showHighlights);
  const setWord = useLinks((s) => s.setWord);
  const [books, setBooks] = useState<BookInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tooltip = useRef<TooltipControl | null>(null);
  const [note, setNote] = useState<{ anchor: Anchor; note: VerseNote } | null>(null);
  const hoverSource = paneHoverSource(panelId, id);

  const loadError = useEffectEvent((e: unknown) => setError(errorText(e, t)));
  const reportBooks = useEffectEvent((b: BookInfo[]) => onBooks(id, b));
  useEffect(() => {
    let live = true;
    api
      .listBooks(source)
      .then((b) => {
        if (!live) return;
        setBooks(b);
        reportBooks(b);
      })
      .catch((e: unknown) => live && loadError(e));
    return () => {
      live = false;
    };
  }, [source]);

  const cont = useContinuous({
    enabled: center != null && books.length > 0,
    version: source,
    lang: uiLang,
    books,
    center: center ?? FALLBACK,
    have: null,
    scrollRef,
    onError: (e) => setError(errorText(e, t)),
    onVisible: (r) => onCenter(id, r),
  });
  const centerData = center ? cont.cached(center) : null;
  useEffect(() => {
    if (centerData) setError(null);
  }, [centerData]);

  useLayoutEffect(() => {
    register(id, scrollRef.current);
    return () => register(id, null);
  }, [id, register]);

  // At rest after scrolling, the verse at the pane's top is reported (a decoupled pane reopens there).
  const restTimer = useRef<number | undefined>(undefined);
  const restAfterScroll = () => {
    if (!onRest) return;
    window.clearTimeout(restTimer.current);
    restTimer.current = window.setTimeout(() => {
      const sc = scrollRef.current;
      const top = topVerse(sc);
      if (top) onRest(id, top);
    }, 400);
  };
  useEffect(() => () => window.clearTimeout(restTimer.current), []);

  // A jump waits until its chapter is drawn (after the window's own scroll anchoring, declared above).
  const pendingJump = useRef<PaneJump | null>(null);
  const seenJump = useRef(0);
  if (jump && jump.seq !== seenJump.current) {
    seenJump.current = jump.seq;
    pendingJump.current = jump;
  }
  useLayoutEffect(() => {
    const j = pendingJump.current;
    const sc = scrollRef.current;
    if (!j || !sc || !center) return;
    // The pane went elsewhere before the chapter was drawn: the jump is void.
    if (refKey(j.ref) !== refKey(center)) {
      pendingJump.current = null;
      return;
    }
    const top = cont.topOf(j.ref);
    if (top == null) return;
    pendingJump.current = null;
    const verse = j.verse ? sc.querySelector<HTMLElement>(`[${SECTION_ATTR}="${refKey(j.ref)}"] [data-verse="${j.verse}"]`) : null;
    const rect = verse?.getClientRects()[0];
    sc.scrollTop = rect ? sc.scrollTop + rect.top - sc.getBoundingClientRect().top - JUMP_ROOM : top;
  });

  const plainHebrew = (hebrewAccents && hebrewVowels) || !isHebrew(lang);
  const asShown = useCallback(
    (d: ChapterData): ChapterData =>
      plainHebrew ? d : { ...d, verses: d.verses.map((v) => ({ ...v, ...hebrewDisplayVerse(v.text, v.tokensJson, { accents: hebrewAccents, vowels: hebrewVowels }) })) },
    [plainHebrew, hebrewAccents, hebrewVowels],
  );
  const centerShown = useMemo(() => (centerData ? asShown(centerData) : null), [centerData, asShown]);

  // Visual and grammar filters on the pane's current chapter (the reader filters its current chapter only).
  const centerLookups = useMemo(() => (centerShown ? chapterLookups(centerShown) : NO_LOOKUPS), [centerShown]);
  const vf = useVfReader({ data: centerShown, mode, version: source, lang, book: center?.book ?? 0, lookups: centerLookups });
  const gf = useGrammarFilters({ raw: grammarFilters, save: noSave, data: centerShown, vfData: vf.data, mode, version: source, lang, book: center?.book ?? 0, chapter: center?.chapter ?? 0, lookups: centerLookups });
  const centerDrawn = mode === 'read' ? (gf.data ?? centerShown) : centerShown;

  const sections = useMemo(() => {
    const out: PaneSection[] = [];
    if (cont.before) out.push({ ref: cont.before.ref, data: asShown(cont.before.data) });
    if (center && centerDrawn) out.push({ ref: center, data: centerDrawn });
    if (cont.after) out.push({ ref: cont.after.ref, data: asShown(cont.after.data) });
    return out;
  }, [cont.before, cont.after, center, centerDrawn, asShown]);

  // The user's highlights over the pane's chapter window (canon ids, so the main pane shows the same marks).
  const base = center ? center.book * 1_000_000 + center.chapter * 1000 : 0;
  const stored = useUserData(() => (inTauri() && base > 0 ? userApi.highlightsBible(base - 1000, base + 1999, null) : Promise.resolve(NO_HIGHLIGHTS as Highlight[])), ['highlights'], [base]);
  const highlights = useMemo(
    () => (showHighlights ? (stored.data ?? NO_HIGHLIGHTS).filter((h) => h.anchor.type === 'bible' && (h.anchor.version == null || h.anchor.version === source)) : NO_HIGHLIGHTS),
    [stored.data, showHighlights, source],
  );
  // Own cross references and chain places of the current chapter (A1), as in the reader.
  const ownAt = useOwnAt(base, base + 999, mode === 'read' && base > 0);
  const own = useMemo(() => marksByVerse(centerDrawn?.verses ?? [], ownAt.links.links, ownAt.hits), [centerDrawn, ownAt.links, ownAt.hits]);

  usePaneSympathetic({ scrollRef, source: hoverSource, sections, versePerLine });
  // Differences against the base pane (CW1b): this pane's chapter window, published for the others too.
  const diffText = useMemo(() => ({ source, lang, sections }), [source, lang, sections]);
  useDiffPane({ panelId, paneId: id, scope: scrollRef, text: diffText, diff });

  const latest = useRef({ group, setWord, source, go, hoverSource });
  latest.current = { group, setWord, source, go, hoverSource };
  const hoverOf = (row: ReaderVerse, entries: WordEntry[]): HoverWord | null => {
    const words = reliableLemmas(entries);
    return words.length > 0 ? { source: latest.current.hoverSource, version: latest.current.source, canonIds: row.canonIds, words } : null;
  };
  const hoverRef = useRef(hoverOf);
  hoverRef.current = hoverOf;
  const callbacks = useMemo<NeighbourCallbacks>(
    () => ({
      onVerse: () => undefined,
      onWordEnter: (entries, el, row) => {
        if (entries.length > 0) tooltip.current?.show(anchorOf(el), entries);
        const w = hoverRef.current(row, entries);
        if (w) hoverWord(w);
      },
      onWordLeave: () => {
        tooltip.current?.hide();
        leaveWord();
      },
      onWordClick: (row, entries) => {
        const { group: g, setWord: sw } = latest.current;
        const w = hoverRef.current(row, entries);
        if (w) clickWord(w);
        const e = entries.find((x) => x.strong != null);
        if (g && e && e.strong != null) sw(g, { testament: e.testament, strong: e.strong, srcWordId: e.srcWordId ?? undefined, canonId: row.canonId });
      },
      onNote: (n, el) => setNote({ note: n, anchor: anchorOf(el) }),
      onXref: (row) => openPanel('crossrefs', { group: latest.current.group, canonId: row.canonIds[0], version: latest.current.source }, { reuse: true }),
      onRef: (canon) => {
        setNote(null);
        latest.current.go({ book: Math.floor(canon / 1_000_000), chapter: Math.floor(canon / 1000) % 1000, verse: canon % 1000 || undefined });
      },
    }),
    [],
  );
  const onIlHover = useCallback((row: ReaderVerse, entries: WordEntry[] | null) => {
    const w = entries ? hoverRef.current(row, entries) : null;
    if (w) hoverWord(w);
    else leaveWord();
  }, []);

  const titleOf = (r: ChapterRef) => {
    const b = books.find((x) => x.book === r.book);
    return b ? `${bookLong(b, uiLang)} ${r.chapter}` : '';
  };
  const protectedText = sections.some((s) => s.data.protected);
  const blockCopy = (e: { preventDefault: () => void }) => {
    if (protectedText) e.preventDefault();
  };

  // ---- Context menu (right-click, Shift+F10, context-menu key) ---------------------------------
  const kbOpened = useRef(0);
  const targetInput = (canon: number | null) => ({
    sections,
    center,
    mode,
    version: source,
    books,
    uiLang,
    host: (): ReaderHost => ({ ...ctxHost(id, canon), highlights }),
    // Never text of a protected view the selection runs into (QA2 #1).
    textSelection: () => selectionTextIn(scrollRef.current),
  });
  const onContextMenu = (e: MouseEvent) => {
    // Always replaces the web view's menu (which would offer "Copy" for protected text).
    e.preventDefault();
    e.stopPropagation();
    if (performance.now() - kbOpened.current < 500) return;
    const hit = detectTarget(e.target, scrollRef.current);
    const target = paneTarget(hit, targetInput(hit?.canon ?? null));
    if (target) void openContextMenu(target, { x: e.clientX, y: e.clientY });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (isContextMenuKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      const hit = paneKeyboardHit(scrollRef.current, { sections, center, mode });
      const target = paneTarget(hit, targetInput(hit?.canon ?? null));
      const el = hit?.el ?? scrollRef.current;
      if (!target || !el) return;
      kbOpened.current = performance.now();
      void openContextMenu(target, { ...anchorPoint(el), keyboard: true });
      return;
    }
    // Scrolling keys scroll this pane; they must not move the main reader's selection or chapter.
    if (/^(Arrow|Page|Home|End| )/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
  };

  const findBar = usePaneFind(hoverSource, scrollRef, findTick);

  return (
    <>
      <div
        ref={scrollRef}
        className={`rd-scroll rd-continuous sv-scroll${protectedText ? ' protected' : ''}`}
        // The edition of selected verses dragged onto "On air" or the Live Studio (S9, live/content/drag.ts).
        data-live-edition={source}
        style={{ fontSize }}
        tabIndex={0}
        role="document"
        aria-label={ariaLabel}
        aria-busy={center != null && !centerData ? true : undefined}
        lang={lang}
        onScroll={() => {
          tooltip.current?.hide();
          cont.onScroll();
          restAfterScroll();
        }}
        onWheel={(e) => cont.onWheel(e.deltaY)}
        onCopy={blockCopy}
        onCut={blockCopy}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
      >
        {error && <p className="error rd-message">{error}</p>}
        {sections.map((s) => {
          const current = center != null && refKey(s.ref) === refKey(center);
          return mode === 'interlinear' ? (
            <InterlinearSection
              key={refKey(s.ref)}
              panelId={`${panelId}-${id}`}
              version={source}
              chapter={s.ref}
              data={s.data}
              title={titleOf(s.ref)}
              onWordClick={callbacks.onWordClick}
              onWordHover={onIlHover}
              srcVf={current ? vf.srcVf : undefined}
              srcGf={current ? gf.srcGf : undefined}
            />
          ) : (
            <ContinuousChapter
              key={refKey(s.ref)}
              panelId={`${panelId}-${id}`}
              chapter={s.ref}
              data={s.data}
              title={titleOf(s.ref)}
              lang={lang}
              versePerLine={versePerLine}
              highlights={highlights}
              callbacks={callbacks}
              own={current ? own : undefined}
              wordVf={current ? vf.wordVf : undefined}
              wordGf={current ? gf.wordGf : undefined}
            />
          );
        })}
      </div>
      {findBar}
      <TooltipHost control={tooltip} />
      {note && createPortal(<NotePopover anchor={note.anchor} note={note.note} onRef={callbacks.onRef} onClose={() => setNote(null)} />, document.body)}
    </>
  );
});
