/**
 * A companion pane of the split view (ADR 0012 point 2): one Bible edition or imported Bible module in
 * read or interlinear mode, with continuous scroll over its chapter window (the chapter and its
 * neighbours, loaded by `useContinuous` like the reader's own continuous scroll and through the same
 * command). Its place is `center` (in its own numbering), set by the split view (coupled: translated
 * from the leader) or by the pane itself (scroll, own navigation). Words show their Strong tooltip,
 * notes their popover; a click on a word sets the link group's word like the reader does.
 *
 * The scroll element is handed to `register` so the split view can attach it to the coupler.
 */
import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, type BookInfo } from '../../../ipc/api';
import type { ChapterData, VerseNote } from '../../../ipc/reader';
import { useLinks, useSettings, type LinkGroup, type Passage } from '../../../app/store';
import { useT } from '../../../app/i18n';
import { errorText } from '../../../app/userData';
import { openPanel } from '../../../app/workspaceApi';
import { hebrewDisplay, isHebrew } from '../../../core/originalText';
import { ContinuousChapter, type NeighbourCallbacks } from '../ContinuousChapter';
import { NotePopover, TooltipHost, anchorOf, type Anchor, type TooltipControl } from '../Popovers';
import { bookLong } from '../PassagePicker';
import { SECTION_ATTR, useContinuous } from '../useContinuous';
import { refKey } from '../continuous';
import type { ChapterRef } from '../navigate';
import { InterlinearSection } from './InterlinearSection';
import { NO_HIGHLIGHTS } from './model';
import type { PaneMode } from './state';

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
  /** The chapter at the pane's reading line changed by scrolling. */
  onCenter: (id: string, ref: ChapterRef) => void;
  /** Its books (for names and navigation), reported to the split view. */
  onBooks: (id: string, books: BookInfo[]) => void;
  /** Called with the scroll element once it exists and with null when it goes. */
  register: (id: string, el: HTMLDivElement | null) => void;
  /** A reference in a note: the panel moves there. */
  go: (p: Passage) => void;
  ariaLabel: string;
}

const FALLBACK: ChapterRef = { book: 1, chapter: 1 };

export const CompanionPane = memo(function CompanionPane({ id, panelId, source, mode, lang, center, jump, group, onCenter, onBooks, register, go, ariaLabel }: CompanionPaneProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const fontSize = useSettings((s) => s.fontSize);
  const versePerLine = useSettings((s) => s.versePerLine);
  const hebrewAccents = useSettings((s) => s.hebrewAccents);
  const hebrewVowels = useSettings((s) => s.hebrewVowels);
  const setWord = useLinks((s) => s.setWord);
  const [books, setBooks] = useState<BookInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tooltip = useRef<TooltipControl | null>(null);
  const [note, setNote] = useState<{ anchor: Anchor; note: VerseNote } | null>(null);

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
    // A little room above the verse, as the reader leaves it.
    sc.scrollTop = rect ? sc.scrollTop + rect.top - sc.getBoundingClientRect().top - 8 : top;
  });

  const plainHebrew = (hebrewAccents && hebrewVowels) || !isHebrew(lang);
  const asShown = useCallback(
    (d: ChapterData): ChapterData =>
      plainHebrew ? d : { ...d, verses: d.verses.map((v) => ({ ...v, text: hebrewDisplay(v.text, { accents: hebrewAccents, vowels: hebrewVowels }) })) },
    [plainHebrew, hebrewAccents, hebrewVowels],
  );
  const sections = useMemo(() => {
    const out: { ref: ChapterRef; data: ChapterData }[] = [];
    if (cont.before) out.push({ ref: cont.before.ref, data: asShown(cont.before.data) });
    if (center && centerData) out.push({ ref: center, data: asShown(centerData) });
    if (cont.after) out.push({ ref: cont.after.ref, data: asShown(cont.after.data) });
    return out;
  }, [cont.before, cont.after, center, centerData, asShown]);

  const latest = useRef({ group, setWord, source, go });
  latest.current = { group, setWord, source, go };
  const callbacks = useMemo<NeighbourCallbacks>(
    () => ({
      onVerse: () => undefined,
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
      onXref: (row) => openPanel('crossrefs', { group: latest.current.group, canonId: row.canonIds[0], version: latest.current.source }, { reuse: true }),
      onRef: (canon) => {
        setNote(null);
        latest.current.go({ book: Math.floor(canon / 1_000_000), chapter: Math.floor(canon / 1000) % 1000, verse: canon % 1000 || undefined });
      },
    }),
    [],
  );

  const titleOf = (r: ChapterRef) => {
    const b = books.find((x) => x.book === r.book);
    return b ? `${bookLong(b, uiLang)} ${r.chapter}` : '';
  };
  const protectedText = sections.some((s) => s.data.protected);
  const blockCopy = (e: { preventDefault: () => void }) => {
    if (protectedText) e.preventDefault();
  };

  return (
    <>
      <div
        ref={scrollRef}
        className={`rd-scroll rd-continuous sv-scroll${protectedText ? ' protected' : ''}`}
        style={{ fontSize }}
        tabIndex={0}
        role="document"
        aria-label={ariaLabel}
        aria-busy={center != null && !centerData ? true : undefined}
        lang={lang}
        onScroll={() => {
          tooltip.current?.hide();
          cont.onScroll();
        }}
        onWheel={(e) => cont.onWheel(e.deltaY)}
        onCopy={blockCopy}
        onCut={blockCopy}
        onKeyDown={(e) => {
          // Scrolling keys scroll this pane; they must not move the main reader's selection or chapter.
          if (/^(Arrow|Page|Home|End| )/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
        }}
      >
        {error && <p className="error rd-message">{error}</p>}
        {sections.map((s) =>
          mode === 'interlinear' ? (
            <InterlinearSection key={refKey(s.ref)} panelId={`${panelId}-${id}`} version={source} chapter={s.ref} data={s.data} title={titleOf(s.ref)} onWordClick={callbacks.onWordClick} />
          ) : (
            <ContinuousChapter
              key={refKey(s.ref)}
              panelId={`${panelId}-${id}`}
              chapter={s.ref}
              data={s.data}
              title={titleOf(s.ref)}
              lang={lang}
              versePerLine={versePerLine}
              highlights={NO_HIGHLIGHTS}
              callbacks={callbacks}
            />
          ),
        )}
      </div>
      <TooltipHost control={tooltip} />
      {note && createPortal(<NotePopover anchor={note.anchor} note={note.note} onRef={callbacks.onRef} onClose={() => setNote(null)} />, document.body)}
    </>
  );
});
