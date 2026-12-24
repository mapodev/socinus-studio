/**
 * A work pane of the split view (plan 1.0.0 PC4, ADR 0012 point 2): one Socinian work next to the
 * Bible panes, one section at a time.
 *
 * - **Follow verse** (coupled): at each rest of the leader (`rest`, the coupler's settle gated by
 *   `atRest`), the pane goes to the paragraphs of the work that cite the leader's top verse (the work's
 *   scripture index, `citingLocations`), the narrowest citation first. The strip above the text names
 *   the verse and steps through the other citing passages, each read only when chosen. `WorkFollower`
 *   rations the reads: at most one section per rest, none while the leader scrolls.
 * - **Read freely** (decoupled): the pane keeps its own section (`section`, saved in `params.split`),
 *   moved by the bar's ‹ › (previous and next section) and its contents (table of contents).
 *
 * Content protection as in the work panel: every section shown is one guarded `get_work_section` read
 * (a section loaded before comes from a small cache, as there); the DOM holds one section; no free
 * selection, no native copy, cut, drag or context menu of the web view. Copying goes through the export
 * guard only: a paragraph's tools and its context menu copy with citation (`workQuotable` →
 * `cite_work_quote`, at most 1,200 characters, export limits). No new command and no excerpt lists
 * (D3): other citing passages are named by their place in the list and read only on click. Difference
 * marks (CW1b) do not apply to work panes. Not attached to the scroll coupler: its blocks are not verses.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { ChevronLeft, ChevronRight, ListTree, Quote, Underline } from 'lucide-react';
import { api, inTauri, MARK_COLORS, parseGuardError, userApi, type GlossaryEntry, type Highlight, type MarkColor, type MarkStyle, type WorkBlock, type WorkFootnote, type WorkInfo, type WorkRefEntry, type WorkSection, type WorkToc } from '../../../ipc/api';
import { useSettings, type Passage } from '../../../app/store';
import { useT } from '../../../app/i18n';
import { errorText, useUserData } from '../../../app/userData';
import { openContextMenu } from '../../../app/contextmenu/open';
import { CopyMenu } from '../../../app/cite/CopyMenu';
import { workQuotable } from '../../../app/cite/copy';
import { workMarks, type VerseMark } from '../marks';
import '../markTexts';
import '../marks.css';
import { useColorNames } from '../../highlights/labels';
import { markTitle, underlineTitle } from '../../highlights/model';
import { InlineText, SectionView, type InlineHandlers } from '../../work/WorkText';
import { TocTree } from '../../work/TocTree';
import { Popover, type PopoverAnchor } from '../../work/Popover';
import { SectionCache } from '../../work/sectionCache';
import { passageOf, refLabel } from '../../work/refs';
import '../../work/work.css';
import '../../library/texts';
import { usePaneFind } from './usePaneFind';
import { FOLLOW_SPACING_MS, WorkFollower, citingLocations, pickLocation, type WorkLocation } from './work';

/** The leader's top verse at a rest (KJV canon id); `seq` grows with every rest. */
export interface WorkRest {
  key: number;
  seq: number;
}

/** A step of the bar's ‹ › (previous or next section). */
export interface WorkNav {
  delta: 1 | -1;
  seq: number;
}

/** What the pane shows, for the bar (place button, labels) and the saved own section. */
export interface WorkPaneInfo {
  section: number;
  title: string;
  workTitle: string;
}

export interface WorkPaneProps {
  id: string;
  panelId: string;
  workId: number;
  /** "Follow verse"; decoupled the pane is read freely. */
  coupled: boolean;
  rest: WorkRest | null;
  /** Whether the leader still rests (a waiting read is dropped when it scrolls again). */
  resting: () => boolean;
  /** Own section of a pane read freely (saved). */
  section: number | null;
  nav: WorkNav | null;
  /** The contents are open (the bar's place button toggles them). */
  picking: boolean;
  openPicker: (id: string) => void;
  onClosePicker: () => void;
  /** The user moved a following pane by hand: it reads freely from now on, at `section`. */
  onFree: (id: string, section: number | null) => void;
  onInfo: (id: string, info: WorkPaneInfo | null) => void;
  /** A Bible reference in the work moves the panel's reader. */
  go: (p: Passage) => void;
  /** The scroll element, for focus and "find on page" (never attached to the coupler). */
  register: (id: string, el: HTMLDivElement | null) => void;
  findTick: number;
  ariaLabel: string;
}

type Pop =
  | { kind: 'footnote'; anchor: PopoverAnchor; note: WorkFootnote; number: number; glossary: Map<string, GlossaryEntry> }
  | { kind: 'glossary'; anchor: PopoverAnchor; entry: GlossaryEntry }
  | { kind: 'mark'; anchor: PopoverAnchor; block: WorkBlock };

const reduced = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const block = (e: { preventDefault: () => void }) => e.preventDefault();

let worksOnce: Promise<WorkInfo[]> | null = null;
/** The catalogue of works (titles only), loaded once per session for the work chooser. */
export function loadWorks(): Promise<WorkInfo[]> {
  worksOnce ??= api.listWorks().catch((e: unknown) => {
    worksOnce = null;
    throw e;
  });
  return worksOnce;
}

export const WorkPane = memo(function WorkPane(props: WorkPaneProps) {
  const { id, panelId, workId, coupled, rest, section, nav, picking, openPicker, onClosePicker, onFree, onInfo, go, register, findTick, ariaLabel } = props;
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const fontSize = useSettings((s) => s.fontSize);
  const colorNames = useColorNames();
  const scrollRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const idPrefix = `${panelId}-${id}w`;

  const [toc, setToc] = useState<WorkToc | null>(null);
  const [index, setIndex] = useState<WorkRefEntry[] | null>(null);
  const [shown, setShown] = useState<WorkSection | null>(null);
  /** The paragraph brought into view (a citing one while following); `seq` scrolls to it again. */
  const [target, setTarget] = useState<{ block: number | null; seq: number }>({ block: null, seq: 0 });
  const [citing, setCiting] = useState<{ key: number; locs: WorkLocation[]; at: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);

  /** Sections read before (each read was charged): shown again without a new request. */
  const cache = useRef(new SectionCache(48));
  const gen = useRef(0);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const targetRef = useRef(target.block);
  targetRef.current = target.block;
  const live = useRef({ coupled, resting: props.resting, verse: rest?.key ?? null });
  live.current = { coupled, resting: props.resting, verse: rest?.key ?? null };
  /** A Bible reference clicked in the pane: the rest it causes keeps the pane where it is. */
  const hold = useRef<[number, number] | null>(null);

  useLayoutEffect(() => {
    register(id, scrollRef.current);
    return () => register(id, null);
  }, [id, register]);

  // Table of contents (titles only) and, while following, the scripture index (references and ids only).
  useEffect(() => {
    let on = true;
    api
      .getWorkToc(workId)
      .then((tc) => on && setToc(tc))
      .catch((e: unknown) => on && setNotice(errorText(e, t)));
    return () => {
      on = false;
    };
    // `t` only formats the error.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workId]);
  useEffect(() => {
    if (!coupled || index) return;
    let on = true;
    api
      .getWorkRefIndex(workId)
      .then((ix) => on && setIndex(ix))
      .catch((e: unknown) => on && setNotice(errorText(e, t)));
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workId, coupled, index]);

  const showSection = useCallback((sec: WorkSection, blockId: number | null) => {
    setShown(sec);
    setTarget((tg) => ({ block: blockId, seq: tg.seq + 1 }));
  }, []);

  /** One guarded section read (`get_work_section`); `sectionId` null = the work's first section. */
  const readSection = useCallback(
    (sectionId: number | null, blockId: number | null, onFail?: (e: unknown) => void) => {
      const g = ++gen.current;
      setBusy(true);
      api
        .getWorkSection(workId, sectionId)
        .then((sec) => {
          // Charged either way: keep it for a later visit even when a newer read took over.
          cache.current.put(sec);
          if (g !== gen.current) return;
          showSection(sec, blockId);
          setNotice(null);
        })
        .catch((e: unknown) => {
          if (g !== gen.current) return;
          onFail?.(e);
          const p = parseGuardError(e);
          setNotice(p?.kind === 'readPause' ? t('split.work.pause', { min: Math.max(1, p.minutes) }) : errorText(e, t));
        })
        .finally(() => {
          if (g === gen.current) setBusy(false);
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workId, showSection],
  );
  const readNow = useRef(readSection);
  readNow.current = readSection;

  const follower = useMemo(
    () =>
      new WorkFollower({
        now: () => Date.now(),
        timer: (fn, ms) => {
          const h = window.setTimeout(fn, ms);
          return () => window.clearTimeout(h);
        },
        resting: () => live.current.resting(),
        cached: (loc) => shownRef.current?.section.id === loc.sectionId || cache.current.get(loc.sectionId) != null,
        show: (loc) => {
          // A read still under way for an earlier rest must not replace what this rest shows (QA2 #4).
          gen.current += 1;
          setBusy(false);
          setNotice(null);
          if (!loc) {
            setTarget((tg) => ({ block: null, seq: tg.seq }));
            return;
          }
          const sec = shownRef.current?.section.id === loc.sectionId ? shownRef.current : cache.current.get(loc.sectionId);
          if (sec) showSection(sec, loc.blockId);
        },
        read: (loc) => {
          if (!live.current.coupled) return;
          readNow.current(loc.sectionId, loc.blockId, (e) => {
            const p = parseGuardError(e);
            if (p?.kind === 'readPause') follower.pause(Math.max(1, p.minutes) * 60_000);
            else follower.failed();
          });
        },
      }),
    // One follower per pane (the work never changes: the split view keys the pane by its source).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => () => follower.dispose(), [follower]);

  /** A section the user asked for (contents, ‹ ›, the citations strip): from the cache or one read. */
  const openByUser = useCallback(
    (sectionId: number | null, blockId: number | null) => {
      setNotice(null);
      follower.supersede(live.current.verse);
      const sec = sectionId != null ? (shownRef.current?.section.id === sectionId ? shownRef.current : cache.current.get(sectionId)) : undefined;
      if (sec) {
        gen.current += 1;
        setBusy(false);
        showSection(sec, blockId);
        return;
      }
      follower.noteRead();
      readSection(sectionId, blockId);
    },
    [follower, readSection, showSection],
  );

  const order = useMemo(() => new Map((toc?.sections ?? []).map((s, i) => [s.id, i])), [toc]);

  // Coupled again: following starts over (even on the verse it followed before).
  useEffect(() => {
    if (!coupled) return;
    hold.current = null;
    follower.reset();
  }, [coupled, follower]);

  // Follow verse: one decision per rest of the leader (show, read one section, or wait).
  useEffect(() => {
    if (!coupled || !rest || !index || !toc) return;
    const locs = citingLocations(index, rest.key, order);
    const h = hold.current;
    if (h && rest.key >= h[0] && rest.key <= h[1]) {
      // The reader went to a reference of this pane: the pane stays on the paragraph that cites it.
      follower.supersede(rest.key);
      setNotice(null);
      const at = locs.findIndex((l) => l.blockId === targetRef.current);
      setCiting({ key: rest.key, locs, at: Math.max(0, at) });
      return;
    }
    hold.current = null;
    const cur = shownRef.current ? { sectionId: shownRef.current.section.id, blockId: targetRef.current } : null;
    const at = pickLocation(locs, cur);
    setCiting({ key: rest.key, locs, at: Math.max(0, at) });
    const wait = follower.rest(rest.key, at >= 0 ? locs[at]! : null);
    const min = Math.max(1, Math.ceil(wait / 60_000));
    if (wait > FOLLOW_SPACING_MS) setNotice(follower.pausedTill() ? t('split.work.pause', { min }) : t('split.work.budget', { min }));
    // Also a rest back on the verse shown: a notice about a wait that was dropped goes.
    else setNotice(null);
    // `t` only formats the notice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coupled, rest, index, toc, order, follower]);

  // Read freely: a waiting follow read is dropped; a pane without a section opens its own (or the first).
  useEffect(() => {
    if (coupled) return;
    follower.reset();
    setCiting(null);
    if (!shownRef.current) openByUser(section, null);
    // Runs when the pane starts reading freely; the saved section counts only then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coupled]);

  // ‹ › of the bar: previous or next section (the split view decoupled a following pane before).
  const navSeen = useRef(nav?.seq ?? 0);
  useEffect(() => {
    if (!nav || nav.seq === navSeen.current) return;
    navSeen.current = nav.seq;
    const sec = shownRef.current;
    const to = sec ? (nav.delta > 0 ? sec.nextId : sec.prevId) : null;
    if (to != null) openByUser(to, null);
  }, [nav, openByUser]);

  // What the bar shows and the split view saves.
  useEffect(() => {
    if (!shown || !toc) return;
    const entry = toc.sections.find((s) => s.id === shown.section.id);
    onInfo(id, { section: shown.section.id, title: entry?.title || shown.section.title, workTitle: toc.work.title });
  }, [shown, toc, id, onInfo]);
  useEffect(() => () => onInfo(id, null), [id, onInfo]);

  // Bring the paragraph into view: at once in a new section, smoothly within the same one.
  const lastSection = useRef<number | null>(null);
  useLayoutEffect(() => {
    const sc = scrollRef.current;
    if (!sc || !shown) return;
    const fresh = lastSection.current !== shown.section.id;
    lastSection.current = shown.section.id;
    const node = target.block != null ? document.getElementById(`${idPrefix}-b${target.block}`) : null;
    if (!node) {
      if (fresh) sc.scrollTop = 0;
      return;
    }
    const top = Math.max(0, node.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - sc.clientHeight / 5);
    if (fresh || reduced() || typeof sc.scrollTo !== 'function') sc.scrollTop = top;
    else sc.scrollTo({ top, behavior: 'smooth' });
    // Runs for every new target (`seq`) and section.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, target.seq]);

  // ---- Contents --------------------------------------------------------------------------------
  useEffect(() => {
    if (!picking) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) onClosePicker();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [picking, onClosePicker]);
  // The contents open with the focus on the current section (else the first); Escape closes them
  // and gives the focus back to the pane (QA2 #9).
  useEffect(() => {
    if (!picking || !toc) return;
    let tries = 0;
    let frame = 0;
    const focus = () => {
      const box = pickerRef.current;
      const current = box?.querySelector<HTMLElement>('.toc-row.current .toc-title');
      if (current) return current.focus();
      // The tree scrolls the current row into its window first.
      if (shownRef.current && ++tries < 6) {
        frame = window.requestAnimationFrame(focus);
        return;
      }
      box?.querySelector<HTMLElement>('.toc-title')?.focus();
    };
    frame = window.requestAnimationFrame(focus);
    return () => window.cancelAnimationFrame(frame);
  }, [picking, toc]);
  const onPickerKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    onClosePicker();
  };
  const pickSection = (sid: number) => {
    onClosePicker();
    if (coupled) onFree(id, sid);
    openByUser(sid, null);
  };

  // ---- Citations strip (follow verse) ----------------------------------------------------------
  const goCiting = (at: number) => {
    const loc = citing?.locs[at];
    if (!citing || !loc) return;
    setCiting({ ...citing, at });
    openByUser(loc.sectionId, loc.blockId);
  };
  const refText = citing ? refLabel(citing.key, citing.key, uiLang) : '';

  // ---- Work text: references, notes, highlights, copying through the guard ------------------------
  const slug = toc?.work.slug ?? null;
  const workLang = toc?.work.lang ?? 'de';
  const handlers = useMemo<InlineHandlers>(
    () => ({
      onRef: (ref) => {
        setPop(null);
        hold.current = [ref.canonFrom, ref.canonTo];
        // A read still waiting must not fire while the reader is on its way there.
        follower.supersede(null);
        go(passageOf(ref.canonFrom, ref.canonTo));
      },
      onFootnote: (note, number, el) => setPop({ kind: 'footnote', anchor: { rect: el.getBoundingClientRect() }, note, number, glossary: new Map((shownRef.current?.glossary ?? []).map((g) => [g.key, g])) }),
      onGlossary: (entry, el) => setPop({ kind: 'glossary', anchor: { rect: el.getBoundingClientRect() }, entry }),
    }),
    [go, follower],
  );
  const closePop = useCallback(() => setPop(null), []);
  const stored = useUserData(() => (slug && inTauri() ? userApi.highlightsWork(slug, workLang) : Promise.resolve([] as Highlight[])), ['highlights'], [slug, workLang]);
  const blockMarks = useMemo(() => (slug ? workMarks(stored.data ?? [], slug, workLang) : new Map<number, VerseMark>()), [stored.data, slug, workLang]);
  const onMarkMenu = useCallback((b: WorkBlock, el: HTMLElement) => setPop({ kind: 'mark', anchor: { rect: el.getBoundingClientRect() }, block: b }), []);
  const markBlock = async (b: WorkBlock, color: MarkColor, style: MarkStyle) => {
    if (!slug) return;
    setPop(null);
    try {
      const old = (stored.data ?? []).filter((h) => h.style === style && h.anchor.type === 'work' && h.anchor.blockId === b.id && h.anchor.workSlug === slug);
      await Promise.all(old.map((h) => userApi.deleteHighlight(h.id)));
      await userApi.addHighlight({ type: 'work', workSlug: slug, lang: workLang, blockId: b.id, charStart: 0, charEnd: [...b.text].length }, color, style);
    } catch (e) {
      setToast({ text: errorText(e, t), error: true });
    }
  };
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(timer);
  }, [toast]);
  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    // Never the web view's menu (it would offer "Copy" for protected text).
    e.preventDefault();
    e.stopPropagation();
    const row = (e.target as HTMLElement).closest<HTMLElement>('.wb-row');
    const blockId = Number(row?.id.slice(row.id.lastIndexOf('-b') + 2));
    if (!row || !Number.isFinite(blockId)) return;
    const b = shown?.blocks.find((x) => x.id === blockId);
    const markEl = row.firstElementChild as HTMLElement | null;
    const markable = slug != null && b != null && b.kind !== 'hr' && b.text.length > 0 && markEl != null;
    // The work panel's paragraph entries (copy through the guard, echoes, open), registered on first
    // use: a static import would load the work panel's openers with every reader.
    void import('../../work/ctxItems').then(() =>
      openContextMenu(
        {
          kind: 'workBlock',
          workId,
          blockId,
          title: toc?.work.title ?? '',
          slug,
          lang: workLang,
          mark: markable ? () => onMarkMenu(b, markEl) : undefined,
          message: (text, isError) => setToast({ text, error: isError }),
        },
        { x: e.clientX, y: e.clientY },
      ),
    );
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Page keys scroll this pane; nothing reaches the reader's chapter keys.
    if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === ' ' || e.key === 'PageDown' || e.key === 'PageUp' || e.key === 'Home' || e.key === 'End')) e.stopPropagation();
  };

  const findBar = usePaneFind(`${panelId}#${id}`, scrollRef, findTick);
  const none = coupled && citing != null && citing.locs.length === 0;
  return (
    <div className="sv-work">
      {coupled && (
        <div className={`sv-work-cite${busy ? ' busy' : ''}`} data-key={citing?.key}>
          <Quote size={12} aria-hidden="true" />
          <span className="sv-work-cite-text" role="status" aria-live="polite">
            {citing == null ? (
              t('split.work.loading')
            ) : none ? (
              t('split.work.noCite', { ref: refText })
            ) : (
              <>
                <b>{refText}</b> · {citing.locs.length === 1 ? t('split.work.cite') : t('split.work.cites', { i: citing.at + 1, n: citing.locs.length })}
              </>
            )}
          </span>
          {citing && citing.locs.length > 1 && (
            <>
              <button type="button" className="icon-btn" onClick={() => goCiting(citing.at - 1)} disabled={citing.at <= 0} aria-label={t('split.work.prevCite')} title={t('split.work.prevCite')}>
                <ChevronLeft size={13} />
              </button>
              <button type="button" className="icon-btn" onClick={() => goCiting(citing.at + 1)} disabled={citing.at >= citing.locs.length - 1} aria-label={t('split.work.nextCite')} title={t('split.work.nextCite')}>
                <ChevronRight size={13} />
              </button>
            </>
          )}
        </div>
      )}
      {notice && (
        <div className="sv-missing sv-work-notice" role="status">
          {notice}
        </div>
      )}
      <div
        ref={scrollRef}
        className="work-scroll rd-scroll protected sv-scroll sv-work-scroll"
        tabIndex={0}
        role="document"
        aria-label={ariaLabel}
        aria-busy={busy || undefined}
        lang={workLang}
        data-work={workId}
        onCopy={block}
        onCut={block}
        onDragStart={block}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
      >
        <div className="work-text sv-work-text" style={{ fontSize }}>
          {shown ? (
            <div key={shown.section.id} className="sv-work-sec">
              <SectionView section={shown} idPrefix={idPrefix} targetBlock={target.block} handlers={handlers} marks={blockMarks} onMarkMenu={slug ? onMarkMenu : undefined} markLabel={t('mark.toolbar')} />
            </div>
          ) : (
            <div className="sv-work-empty">
              <p>{none ? t('split.work.noCite', { ref: refText }) : t('split.work.loading')}</p>
              {none && toc && (
                <button type="button" className="work-btn" onClick={() => openPicker(id)}>
                  <ListTree size={15} /> {t('split.work.openContents')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {picking && toc && (
        <div ref={pickerRef} className="rd-picker sv-work-toc" role="dialog" aria-label={t('split.work.contents')} onKeyDown={onPickerKey}>
          <div className="rd-picker-label">{toc.work.title}</div>
          <TocTree sections={toc.sections} current={shown?.section.id ?? null} onOpen={pickSection} />
        </div>
      )}
      {pop && (
        <Popover anchor={pop.anchor} onClose={closePop} label={pop.kind}>
          {pop.kind === 'footnote' && (
            <div className="pop-note">
              <div className="pop-head">
                <span className="pop-label">{t('work.footnote', { n: pop.number })}</span>
              </div>
              <p>
                <InlineText text={pop.note.text} marks={pop.note.marks} refs={pop.note.refs} glossary={pop.glossary} handlers={handlers} />
              </p>
            </div>
          )}
          {pop.kind === 'glossary' && (
            <div className="pop-note">
              <div className="pop-head">
                <span className="pop-label">{pop.entry.name}</span>
                <span className="pop-version">{t('work.glossary')}</span>
              </div>
              <p>
                <InlineText text={pop.entry.text} marks={pop.entry.marks} refs={[]} handlers={handlers} />
              </p>
            </div>
          )}
          {pop.kind === 'mark' && (
            <div className="wk-marktools" role="toolbar" aria-label={t('mark.toolbar')}>
              {MARK_COLORS.map((c) => (
                <button key={c} type="button" className={`rd-swatch sw-${c}`} title={markTitle(t, c, colorNames)} aria-label={markTitle(t, c, colorNames)} onClick={() => void markBlock(pop.block, c, 'fill')} />
              ))}
              <button type="button" className="rd-mt" title={underlineTitle(t, 'blue', colorNames)} aria-label={underlineTitle(t, 'blue', colorNames)} onClick={() => void markBlock(pop.block, 'blue', 'underline')}>
                <Underline size={15} />
              </button>
              <div className="wk-cite">
                <CopyMenu load={() => workQuotable(workId, pop.block.id)} onMessage={(text, error) => setToast({ text, error })} onDone={() => setPop(null)} />
              </div>
            </div>
          )}
        </Popover>
      )}
      {findBar}
      {toast && (
        <div className={`rd-toast${toast.error ? ' error' : ''}`} role="status">
          <span>{toast.text}</span>
        </div>
      )}
    </div>
  );
});

/** Lower case without accents, for the chooser's filter. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();

/**
 * The work chooser of a pane ("Work…" in the source picker): the library's catalogue (titles and
 * authors only), filtered by language and by words of the title or author; ↑ ↓ and Enter pick.
 */
export function WorkChooser({ current, n, onPick, onClose }: { current: number | null; n: number; onPick: (workId: number) => void; onClose: () => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [works, setWorks] = useState<WorkInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [lang, setLang] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    let on = true;
    loadWorks()
      .then((w) => {
        if (!on) return;
        setWorks(w);
        // The interface language first, when the library has works in it (the current work's language otherwise).
        const cur = w.find((x) => x.id === current);
        setLang(cur?.lang ?? (w.some((x) => x.lang === uiLang) ? uiLang : null));
      })
      .catch((e: unknown) => on && setError(errorText(e, t)));
    return () => {
      on = false;
    };
    // Loaded once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  const langs = useMemo(() => {
    const count = new Map<string, number>();
    for (const w of works ?? []) count.set(w.lang, (count.get(w.lang) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([l]) => l);
  }, [works]);
  const shown = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    return (works ?? [])
      .filter((w) => (lang == null || w.lang === lang) && words.every((x) => fold(`${w.title} ${w.author ?? ''}`).includes(x)))
      .sort((a, b) => a.title.localeCompare(b.title, uiLang));
  }, [works, query, lang, uiLang]);
  useEffect(() => setCursor(0), [query, lang]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${cursor}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [cursor]);

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      setCursor((c) => Math.min(Math.max(0, shown.length - 1), Math.max(0, c + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const w = shown[cursor];
      if (w) onPick(w.id);
    }
  };
  const listId = `sv-work-list-${n}`;
  return (
    <div ref={ref} className="rd-picker sv-work-chooser" role="dialog" aria-label={t('split.work.choose', { n })} onKeyDown={onKey}>
      <input
        className="rd-picker-input"
        type="search"
        autoFocus
        value={query}
        placeholder={t('split.work.search')}
        aria-label={t('split.work.search')}
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={shown[cursor] ? `${listId}-${shown[cursor]!.id}` : undefined}
        onChange={(e) => setQuery(e.target.value)}
      />
      {langs.length > 1 && (
        <div className="sv-work-langs" role="group">
          {[null, ...langs].map((l) => (
            <button key={l ?? 'all'} type="button" className={`sv-work-lang${lang === l ? ' on' : ''}`} aria-pressed={lang === l} onClick={() => setLang(l)}>
              {l == null ? t('split.work.all') : l.toUpperCase()}
            </button>
          ))}
        </div>
      )}
      {error && <p className="error">{error}</p>}
      {works && shown.length === 0 && <p className="muted sv-work-none">{t('split.work.none')}</p>}
      <ul ref={listRef} id={listId} className="sv-work-list" role="listbox" aria-label={t('split.works')}>
        {shown.map((w, i) => (
          <li
            key={w.id}
            id={`${listId}-${w.id}`}
            data-i={i}
            role="option"
            aria-selected={i === cursor}
            className={`sv-work-item${i === cursor ? ' cursor' : ''}${w.id === current ? ' current' : ''}`}
            onMouseEnter={() => setCursor(i)}
            onClick={() => onPick(w.id)}
          >
            <span className="sv-work-title">{w.title}</span>
            <span className="sv-work-meta">
              {[w.author, w.yearOrig].filter(Boolean).join(' · ')}
              {w.status === 'wip' && <span className="sv-work-wip">{t('split.work.wip')}</span>}
              <span className="sv-work-badge">{w.lang.toUpperCase()}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
