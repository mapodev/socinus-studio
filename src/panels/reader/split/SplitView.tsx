/**
 * Split view of the reader panel (ADR 0012): 2–6 panes in one panel, arranged by the layout tree
 * (`core/split/layoutTree.ts`) side by side, stacked or in mixed grids, with sashes between them.
 *
 * - **Panes are absolutely positioned** from `layoutRects`, in a stable DOM order (main first, then by
 *   id), so splitting, rotating or resizing never remounts a pane and never resets its scroll offset.
 *   The primary pane is the reader's own body (`host.bodyRef`, a sibling of this view): it is moved into
 *   its rectangle by style, so the reader keeps every feature it has.
 * - **Coupler** (`core/split/coupler.ts`): every pane's scroll element is attached (`geometry.ts`);
 *   coupled panes follow the leader verse by verse, decoupled ones read on their own.
 * - **Navigation coupling** (ADR 0012 point 6): when the leader's chapter changes, each coupled pane
 *   loads the same place in its own numbering (`translate.ts`); a pane whose edition lacks it shows
 *   "Not in this edition" and keeps its last text. A leading companion moves the primary pane too
 *   (quietly: no history entry). The primary pane leads again after any other move of its passage
 *   (a jump from another panel, the passage picker, its own buttons).
 * - **Saved** in `params.split` (`state.ts`): tree, sources, modes, coupling, places of decoupled panes.
 *   The minimum-size flip and the maximised pane are view state only.
 * - **Integration** (plan 1.0.0 PC3): commentary panes follow the leader's top verse at rest
 *   (`CommentaryPane`, fed by the coupler's settle); the active pane, ⌘F per pane, the keyboard and
 *   menu commands and the announcements live in `useSplitCommands`; each companion pane gets the
 *   reader's context menu through `paneHost`.
 * - **Work panes** (plan 1.0.0 PC4, `WorkPane`): a Socinian work that follows the leader's top verse at
 *   a real rest (`rest`, the coupler's settle gated by `atRest`) or is read freely; outside the coupler.
 */
import './split.css';
import './texts';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, Ellipsis, Link2, Link2Off, X } from 'lucide-react';
import type { BookInfo, VersionInfo } from '../../../ipc/api';
import { useSettings, type LinkGroup, type Passage } from '../../../app/store';
import { useT } from '../../../app/i18n';
import { popupMenu } from '../../../app/contextmenu/open';
import { VersionOptions } from '../../../app/VersionOptions';
import { modulesApi, versionLabel, versionOption, type ModuleInfo } from '../../../ipc/modules';
import type { ReaderHost } from '../../../app/contextmenu/types';
import { useModuleImport } from '../../modules/importStore';
import { Coupler, browserClock } from '../../../core/split/coupler';
import { MIN_FRACTION, layoutRects, moveSash, pane, paneIds, splitAt, type LayoutNode, type SashRect } from '../../../core/split/layoutTree';
import { samePassage } from '../history';
import { neighborChapter, type ChapterRef } from '../navigate';
import { PassagePicker, bookLong } from '../PassagePicker';
import type { Mode } from '../readerModel';
import { CompanionPane, type PaneJump } from './CompanionPane';
import { CommentaryPane } from './CommentaryPane';
import { WorkChooser, WorkPane, type WorkNav, type WorkPaneInfo, type WorkRest } from './WorkPane';
import { WORK_CHOOSE, atRest, isWork, outsideCoupler, workIdOf, workSource } from './work';
import { chapterOfCanon, commentaryId, commentarySource, isCommentary } from './commentary';
import type { SplitCommand } from './actions';
import { paneHost } from './paneHost';
import { useSplitCommands } from './useSplitCommands';
import { attachPane } from './geometry';
import { paneMenu, type SplitAction } from './menus';
import { BAR_PX, minPaneSize, sourceCandidates } from './model';
import { Sash } from './Sash';
import { MAIN, addPane, applyPreset, coupleAll, equalizeAround, equalizeSplit, nextSource, removePane, resizeSash, rotateAround, setPane, type SplitState } from './state';
import { chapterOfKey, translateChapter } from './translate';
import { diffMenu, useDiffStatuses, type DiffChange, type ReaderDiff } from '../diffMarks';
import { DiffBadge } from '../DiffBadge';

/** What the split view needs of the reader panel. */
export interface SplitHost {
  panelId: string;
  group: LinkGroup | null;
  /** The primary pane's scroll element and its body (moved into the first pane's rectangle). */
  scrollRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
  /** Edition of the primary pane (parallel mode: its first column). */
  version: string;
  mode: Mode;
  passage: Passage;
  versions: VersionInfo[];
  books: BookInfo[];
  /** Moves the primary pane; `record` = a history entry. */
  go: (p: Passage, record?: boolean) => void;
  /** `book:chapter` the primary pane's own continuous scroll just moved it to (set by the reader). */
  ownScroll: RefObject<string | null>;
  /** Saves the split state (null = one pane again). */
  save: (next: SplitState | null) => void;
  /** The panel's grammar filters (`params.grammarFilters`): companion panes apply them too. */
  grammarFilters: unknown;
  /** The main pane's context-menu host (companion panes hand their selection tools to it). */
  ctxHost: () => ReaderHost;
  /** The active pane (focus or last click), shared with the reader panel's split actions. */
  activePane: MutableRefObject<string | null>;
  /** Set by the view: runs a split command of the reader panel's actions. */
  command: MutableRefObject<((c: SplitCommand) => void) | null>;
  /** "Mark differences against …" (CW1b): the base edition and options, and a change from a pane menu. */
  diff: ReaderDiff | null;
  setDiff: (c: DiffChange) => void;
}

/** Gives the focus to `el` once a popover is gone, unless the click that closed it went to another control. */
function refocus(el: () => HTMLElement | null | undefined): void {
  window.requestAnimationFrame(() => {
    if (document.activeElement == null || document.activeElement === document.body) el()?.focus();
  });
}

const sameRef = (a: ChapterRef | null | undefined, b: ChapterRef | null | undefined) => a?.book === b?.book && a?.chapter === b?.chapter;
const byId = (a: string, b: string) => (a === MAIN ? -1 : b === MAIN ? 1 : Number(a.slice(1)) - Number(b.slice(1)));

/** Applies an action of a split menu to the state (`null` = close the split view). */
export function applySplitAction(state: SplitState | null, a: SplitAction, candidates: readonly string[], primary: string): SplitState | null | undefined {
  switch (a.kind) {
    case 'split':
      return addPane(state, a.pane, a.dir, nextSource(state, primary, candidates));
    case 'preset':
      return applyPreset(state, a.name, (taken) => candidates.find((c) => c !== primary && !taken.includes(c)) ?? candidates[0] ?? primary);
    case 'closeAll':
      return null;
    default:
      if (!state) return undefined;
  }
  switch (a.kind) {
    case 'syncAll':
      return coupleAll(state);
    case 'syncThis':
      return setPane(state, a.pane, { coupled: true });
    case 'rotate':
      return rotateAround(state, a.pane);
    case 'equal':
      return equalizeAround(state, a.pane);
    case 'mode':
      return setPane(state, a.pane, { mode: a.mode });
    case 'close':
      return removePane(state, a.pane);
    default:
      return undefined;
  }
}

/** A sash drag: the move from where it began, and the panes of its split then (`dragMove`). */
interface SashDrag {
  sash: SashRect;
  delta: number;
  min: number;
  panes: string;
}

/** The drag's move applied to `tree`; a split that no longer holds the same panes is left alone. */
export function dragMove(tree: LayoutNode, d: SashDrag): LayoutNode {
  const at = splitAt(tree, d.sash.path);
  return at && paneIds(at).join(',') === d.panes ? moveSash(tree, d.sash.path, d.sash.index, d.delta, d.min) : tree;
}

export const SplitView = memo(function SplitView({ state, host }: { state: SplitState; host: SplitHost }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const fontSize = useSettings((s) => s.fontSize);
  const rootRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number; em: number } | null>(null);
  const [dragTree, setDragTree] = useState<LayoutNode | null>(null);
  const [maxedId, setMaxed] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [leader, setLeader] = useState<string | null>(MAIN);
  const [centers, setCenters] = useState<Record<string, ChapterRef | null>>(() =>
    Object.fromEntries(Object.entries(state.panes).map(([id, p]) => [id, !p.coupled && p.place ? { book: p.place.book, chapter: p.place.chapter } : null])),
  );
  const centersNow = useRef(centers);
  centersNow.current = centers;
  /** Chapter jumps of companions (their own ‹ ›): the pane scrolls to the chapter's top. */
  /** Numbers the jumps across the panel's lifetime: a pane that stays mounted while its entry is dropped (edition change) never sees a number again. */
  const jumpSeq = useRef(0);
  // A decoupled pane reopens at the verse it was left at (its saved place).
  const [jumps, setJumps] = useState<Record<string, PaneJump>>(() => {
    const out: Record<string, PaneJump> = {};
    for (const [id, p] of Object.entries(state.panes)) {
      if (p.coupled || !p.place?.verse) continue;
      jumpSeq.current += 1;
      out[id] = { ref: { book: p.place.book, chapter: p.place.chapter }, verse: p.place.verse, seq: jumpSeq.current };
    }
    return out;
  });
  /** The verse at the top of each pane when it last came to rest (read when a pane is saved decoupled). */
  const restVerses = useRef<Record<string, { book: number; chapter: number; verse: number }>>({});
  /** Bumped when a decoupled pane rests on another verse: only then is its place saved again. */
  const [restSeq, setRestSeq] = useState(0);
  const onRest = useCallback((id: string, place: { book: number; chapter: number; verse: number }) => {
    const cur = restVerses.current[id];
    if (cur && cur.book === place.book && cur.chapter === place.chapter && cur.verse === place.verse) return;
    restVerses.current = { ...restVerses.current, [id]: place };
    // A coupled pane's rest re-renders nothing (it is kept for when the pane is decoupled; QA2 #6).
    if (latest.current.state.panes[id]?.coupled === false) setRestSeq((n) => n + 1);
  }, []);
  const [missing, setMissing] = useState<Record<string, boolean>>({});
  const [booksOf, setBooksOf] = useState<Record<string, BookInfo[]>>({});

  /** The leader's top verse at rest (KJV canon id): commentary panes follow it. */
  const [follow, setFollow] = useState<number | null>(() => host.passage.book * 1_000_000 + host.passage.chapter * 1000 + (host.passage.verse ?? 1));
  /** The same at a real rest only (`atRest`: no scroll of the leader pending): work panes follow it. */
  const [rest, setRest] = useState<WorkRest | null>(() => ({ key: host.passage.book * 1_000_000 + host.passage.chapter * 1000 + (host.passage.verse ?? 1), seq: 0 }));
  /** The leader's last real rest, also while no work pane shows (then `rest` is not updated: QA2 #6). */
  const lastRest = useRef<number | null>(null);
  const hasWork = Object.values(state.panes).some((p) => isWork(p.source));
  const hasWorkNow = useRef(hasWork);
  hasWorkNow.current = hasWork;
  const coupler = useMemo(() => {
    const c: Coupler = new Coupler(browserClock, {
      onLeader: (id) => setLeader(id),
      onSettle: (info) => {
        if (info.key != null) setFollow(info.key);
        // A new rest after the leader's own scrolling, or another verse at rest. An alignment at rest on
        // the same verse keeps the state: a new object for each would re-render the view for nothing.
        const key = atRest(c, info);
        if (key == null) return;
        lastRest.current = key;
        // Only work panes follow rests: without one, a reading pause re-renders nothing.
        if (hasWorkNow.current) setRest((r) => (r && r.key === key && !info.rest ? r : { key, seq: (r?.seq ?? 0) + 1 }));
      },
    });
    return c;
  }, []);
  useEffect(() => () => coupler.dispose(), [coupler]);
  // A work pane added later starts from the leader's latest rest.
  useEffect(() => {
    const key = lastRest.current;
    if (hasWork && key != null) setRest((r) => (r && r.key === key ? r : { key, seq: (r?.seq ?? 0) + 1 }));
  }, [hasWork]);
  const resting = useCallback(() => coupler.resting(), [coupler]);
  /** What each work pane shows (place label, saved own section) and the steps of its ‹ ›. */
  const [workInfo, setWorkInfo] = useState<Record<string, WorkPaneInfo>>({});
  const [workNav, setWorkNav] = useState<Record<string, WorkNav>>({});
  const [choosing, setChoosing] = useState<string | null>(null);
  const onWorkInfo = useCallback((id: string, info: WorkPaneInfo | null) => {
    setWorkInfo((m) => {
      const cur = m[id];
      if (info ? cur && cur.section === info.section && cur.title === info.title && cur.workTitle === info.workTitle : !cur) return m;
      const out = { ...m };
      if (info) out[id] = info;
      else delete out[id];
      return out;
    });
  }, []);

  const latest = useRef({ state, host, min: { w: 0, h: 0 } });

  // ---- Box and primary body -------------------------------------------------------------
  const place = useCallback(() => {
    const root = rootRef.current;
    const body = host.bodyRef.current;
    if (!root) return;
    // The body leaves the flow first, so this view takes the whole width next to the rail.
    if (body && body.style.position !== 'absolute') body.style.position = 'absolute';
    const em = parseFloat(getComputedStyle(root).fontSize) || 13;
    const next = { x: root.offsetLeft, y: root.offsetTop, w: root.clientWidth, h: root.clientHeight, em };
    setBox((b) => (b && b.x === next.x && b.y === next.y && b.w === next.w && b.h === next.h && b.em === next.em ? b : next));
  }, [host.bodyRef]);
  useLayoutEffect(() => {
    place();
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(place);
    ro.observe(root);
    return () => ro.disconnect();
  }, [place]);
  // The body goes back into the flow when the split view closes.
  useLayoutEffect(() => {
    const body = host.bodyRef.current;
    return () => {
      if (body) for (const k of ['position', 'left', 'top', 'width', 'height', 'visibility', 'zIndex'] as const) body.style[k] = '';
    };
  }, [host.bodyRef]);

  const tree = dragTree ?? state.tree;
  const order = useMemo(() => paneIds(state.tree), [state.tree]);
  const shown = useMemo(() => [...order].sort(byId), [order]);
  // A maximised pane that a preset or another window closed is no longer maximised.
  const maxed = maxedId && order.includes(maxedId) ? maxedId : null;
  useEffect(() => {
    if (maxedId && !order.includes(maxedId)) setMaxed(null);
    setPicking((p) => (p && !order.includes(p) ? null : p));
  }, [order, maxedId]);
  const min = useMemo(() => minPaneSize(box?.em ?? 13, fontSize), [box?.em, fontSize]);
  latest.current = { state, host, min };
  const layout = useMemo(() => (box ? layoutRects(tree, { x: 0, y: 0, w: box.w, h: box.h }, min) : null), [tree, box, min]);
  const full = useMemo(() => (box && maxed ? layoutRects(pane(maxed), { x: 0, y: 0, w: box.w, h: box.h }, min).panes.get(maxed) : undefined), [box, maxed, min]);
  const rectOf = (id: string) => (maxed === id ? full : layout?.panes.get(id));

  useLayoutEffect(() => {
    const body = host.bodyRef.current;
    const r = maxed && maxed !== MAIN ? layout?.panes.get(MAIN) : rectOf(MAIN);
    if (!body || !box || !r) return;
    body.style.left = `${box.x + r.x}px`;
    body.style.top = `${box.y + r.y + BAR_PX}px`;
    body.style.width = `${r.w}px`;
    body.style.height = `${Math.max(0, r.h - BAR_PX)}px`;
    body.style.visibility = maxed && maxed !== MAIN ? 'hidden' : '';
    body.style.zIndex = maxed === MAIN ? '3' : '';
  });

  // ---- Coupler wiring -------------------------------------------------------------------
  const isCoupled = (id: string) => id === MAIN || (state.panes[id]?.coupled ?? false);
  const coupledNow = useRef<Record<string, boolean>>({});
  coupledNow.current = Object.fromEntries(order.map((id) => [id, isCoupled(id) && !missing[id]]));
  useLayoutEffect(() => {
    const el = host.scrollRef.current;
    if (!el) return;
    const detach = attachPane(coupler, MAIN, el, { coupled: true });
    coupler.claim(MAIN);
    return detach;
  }, [coupler, host.scrollRef]);
  const detachers = useRef(new Map<string, () => void>());
  const scrollEls = useRef(new Map<string, HTMLDivElement>());
  const register = useCallback(
    (id: string, el: HTMLDivElement | null) => {
      detachers.current.get(id)?.();
      detachers.current.delete(id);
      scrollEls.current.delete(id);
      if (el) {
        detachers.current.set(id, attachPane(coupler, id, el, { coupled: coupledNow.current[id] ?? true }));
        scrollEls.current.set(id, el);
      }
    },
    [coupler],
  );
  /** A commentary pane's scroll element: focus and find only; its entries are not verses (never coupled). */
  const registerPlain = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) scrollEls.current.set(id, el);
    else scrollEls.current.delete(id);
  }, []);
  useEffect(() => {
    for (const id of order) if (id !== MAIN && coupler.has(id)) coupler.setCoupled(id, coupledNow.current[id] ?? false);
  });

  // ---- Navigation coupling --------------------------------------------------------------
  const { passage, version } = host;
  /** The primary passage this view moved the primary pane to (not a claim of the primary). */
  const ourNav = useRef<ChapterRef | null>(null);
  /** The new leader also moved (a jump, its own ‹ ›): the others follow it even if their chapter overlaps. */
  const navigated = useRef(false);
  const lastLeader = useRef<string | null>(null);
  const prevPassage = useRef(passage);
  useEffect(() => {
    const prev = prevPassage.current;
    prevPassage.current = passage;
    // The primary pane's own continuous scroll reached another chapter (reported by the reader just
    // before the passage changed): no move of its own. Read and cleared on every run.
    const own = host.ownScroll.current;
    host.ownScroll.current = null;
    if (samePassage(prev, passage)) return;
    const nav = ourNav.current;
    if (nav && sameRef(nav, passage) && passage.verse == null) {
      ourNav.current = null;
      return;
    }
    if (own === `${passage.book}:${passage.chapter}` && passage.verse == null) return;
    // Any other change (picker, history, a jump from another panel): the primary leads and moves the others.
    navigated.current = true;
    coupler.claim(MAIN);
  }, [passage, coupler, host.ownScroll]);

  const leadSource = leader == null || leader === MAIN ? version : (state.panes[leader]?.source ?? version);
  const leadRef: ChapterRef | null = leader == null || leader === MAIN ? { book: passage.book, chapter: passage.chapter } : (centers[leader] ?? null);
  // Coupled panes follow the leader's chapter; a decoupled one without a chapter of its own starts there.
  const followKey = order
    .filter((id) => id !== leader && !outsideCoupler(state.panes[id]?.source) && (isCoupled(id) || !centers[id]))
    .map((id) => `${id}=${id === MAIN ? version : state.panes[id]?.source}`)
    .join(',');
  const leadKey = leadRef ? `${leader}|${leadSource}|${leadRef.book}:${leadRef.chapter}|${followKey}` : null;
  useEffect(() => {
    if (!leadRef) return;
    const newLeader = lastLeader.current !== leader && !navigated.current;
    lastLeader.current = leader;
    navigated.current = false;
    let live = true;
    for (const id of order) {
      if (id === leader || (!isCoupled(id) && (centersNow.current[id] || placing.current.has(id)))) continue;
      const to = id === MAIN ? version : state.panes[id]?.source;
      if (!to || outsideCoupler(to)) continue;
      // When only the leader changed (the user touched another pane), a follower whose chapter already
      // holds the start of the leader's chapter stays: translating there and back is not always the
      // identity (KJV Malachi 4 starts in Luther's 3; Luther's 3 starts in KJV 3).
      const current = id === MAIN ? { book: passage.book, chapter: passage.chapter } : (centersNow.current[id] ?? null);
      const back = newLeader && current && !missing[id] ? translateChapter(to, current, leadSource) : Promise.resolve(null);
      void back
        .then((b) => (b && sameRef(b, leadRef) ? current : translateChapter(leadSource, leadRef, to)))
        .then((ref) => {
          if (!live) return;
          const h = latest.current.host;
          if (id === MAIN) {
            if (!ref || sameRef(ref, h.passage)) return;
            ourNav.current = ref;
            h.go({ book: ref.book, chapter: ref.chapter }, false);
            return;
          }
          setMissing((m) => (m[id] === (ref == null) ? m : { ...m, [id]: ref == null }));
          if (ref) setCenters((cs) => (sameRef(ref, cs[id]) ? cs : { ...cs, [id]: ref }));
        })
        // A failed read leaves the pane as it is (not "Not in this edition").
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
    // Runs when the leader's chapter or the set of coupled panes and their sources change (`leadKey`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadKey]);

  // At rest a coupled companion held short at the end (or start) of its chapter window moves the window
  // on by one chapter when it numbers the leader's top verse into that neighbour (KJV Joel 2:30 = Hebrew
  // 3:3): the verse can then reach its top line. Only then: a follower holding inside its window for a
  // verse placed elsewhere (Romans 16:25–27 after 14:23 in some editions) stays where it holds (§3.5).
  useEffect(() => {
    if (follow == null) return;
    let live = true;
    for (const id of order) {
      const to = state.panes[id]?.source;
      if (id === MAIN || id === coupler.leader() || !to || outsideCoupler(to) || !isCoupled(id) || missing[id]) continue;
      void chapterOfKey(to, follow)
        .then((ref) => {
          const el = scrollEls.current.get(id);
          if (!live || !ref || !el) return;
          const atEnd = el.scrollTop >= el.scrollHeight - el.clientHeight - 2;
          const atStart = el.scrollTop <= 1;
          setCenters((cs) => {
            const at = cs[id];
            if (!at || at.book !== ref.book) return cs;
            const step = ref.chapter - at.chapter;
            return (step === 1 && atEnd) || (step === -1 && atStart) ? { ...cs, [id]: ref } : cs;
          });
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
    // Runs once per rest (the leader's top verse); the panes and their state are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow]);

  /**
   * The chapter at a companion's reading line changed by scrolling. Only the leader and decoupled panes
   * move their window this way: a coupled follower's chapter comes from the leader (above), else its
   * continuous scroll could pull it chapter after chapter away while it follows.
   */
  const onCenter = useCallback(
    (id: string, ref: ChapterRef) => {
      if (coupledNow.current[id] && coupler.leader() !== id) return;
      setCenters((cs) => (sameRef(cs[id], ref) ? cs : { ...cs, [id]: ref }));
    },
    [coupler],
  );
  // Panes that went or changed their edition forget what belonged to the old one. A coupled pane gets
  // the leader's chapter again; a decoupled one keeps its place, translated into the new edition.
  const sourcesKey = order.map((id) => `${id}=${state.panes[id]?.source ?? ''}`).join(',');
  const prevSources = useRef(new Map<string, string>());
  /** Decoupled panes whose place is being translated into their new edition. */
  const placing = useRef(new Set<string>());
  useEffect(() => {
    const prev = prevSources.current;
    const next = new Map(order.filter((id) => id !== MAIN).map((id) => [id, state.panes[id]?.source ?? '']));
    prevSources.current = next;
    const drop = [...prev.keys()].filter((id) => next.get(id) !== prev.get(id));
    if (drop.length === 0) return;
    const without = (keep: (id: string) => boolean) => <T,>(m: Record<string, T>) => {
      const out = { ...m };
      for (const id of drop) if (!keep(id)) delete out[id];
      return out;
    };
    const old = centersNow.current;
    // A decoupled pane keeps its chapter until it is translated into the new edition (never the leader's).
    const own = (id: string) => next.has(id) && state.panes[id]?.coupled === false && old[id] != null;
    setCenters(without(own));
    setMissing(without(() => false));
    setJumps(without(() => false));
    setBooksOf(without(() => false));
    setWorkInfo(without(() => false));
    setWorkNav(without(() => false));
    for (const id of drop) {
      const from = prev.get(id);
      const to = next.get(id);
      const at = old[id];
      if (!from || !to || !at || !own(id) || outsideCoupler(from) || outsideCoupler(to)) continue;
      placing.current.add(id);
      void translateChapter(from, at, to)
        .then(
          (ref) => ref,
          () => null,
        )
        .then((ref) => {
          placing.current.delete(id);
          // Not in the new edition: the pane starts at the leader's chapter (no chapter → followKey).
          setCenters((cs) => {
            if (prevSources.current.get(id) !== to) return cs;
            if (ref) return sameRef(ref, cs[id]) ? cs : { ...cs, [id]: ref };
            const out = { ...cs };
            delete out[id];
            return out;
          });
        });
    }
    // Runs when the set of panes or their editions change (`sourcesKey`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcesKey]);
  const onBooks = useCallback((id: string, books: BookInfo[]) => setBooksOf((b) => ({ ...b, [id]: books })), []);
  /** A reference in a companion's note moves the panel (stable, so the panes' memo holds). */
  const goFromPane = useCallback((p: Passage) => latest.current.host.go(p), []);

  // A decoupled pane keeps its own place in the panel parameters: its chapter and, at rest, the verse
  // at its top (plan §3.4 #3: it reopens there); a work pane read freely its section.
  useEffect(() => {
    let next = state;
    for (const [id, p] of Object.entries(state.panes)) {
      if (isWork(p.source)) {
        const w = workInfo[id];
        if (!p.coupled && w && p.section !== w.section) next = { ...next, panes: { ...next.panes, [id]: { ...p, section: w.section } } };
        continue;
      }
      const c = centers[id];
      if (p.coupled || !c) continue;
      const rest = restVerses.current[id];
      const verse = rest && sameRef(rest, c) ? rest.verse : p.place && sameRef(p.place, c) ? p.place.verse : undefined;
      if (p.place && sameRef(p.place, c) && p.place.verse === verse) continue;
      next = { ...next, panes: { ...next.panes, [id]: { ...p, place: { book: c.book, chapter: c.chapter, ...(verse ? { verse } : {}) } } } };
    }
    if (next !== state) {
      const timer = window.setTimeout(() => latest.current.host.save(next), 400);
      return () => window.clearTimeout(timer);
    }
    // `restSeq`: a decoupled pane rested on another verse (`restVerses`).
  }, [centers, restSeq, state, workInfo]);

  // ---- Actions ----------------------------------------------------------------------------
  const toggleCoupled = (id: string) => {
    const { state: s, host: h } = latest.current;
    const p = s.panes[id];
    if (!p) return;
    // A commentary pane decoupled keeps the chapter it shows (it followed the leader's verse until now).
    if (p.coupled && isCommentary(p.source) && follow != null) setCenters((cs) => ({ ...cs, [id]: chapterOfCanon(follow) }));
    // A work pane read freely keeps the section it shows.
    const own = p.coupled && isWork(p.source) ? workInfoNow.current[id]?.section : undefined;
    h.save(setPane(s, id, { coupled: !p.coupled, ...(own ? { section: own } : {}) }));
  };
  const workInfoNow = useRef(workInfo);
  workInfoNow.current = workInfo;
  /** A following work pane moved by hand (‹ ›, contents) reads freely from there on. */
  const freeWork = (id: string, section: number | null) => {
    const { state: s, host: h } = latest.current;
    const p = s.panes[id];
    const at = section ?? workInfoNow.current[id]?.section;
    if (p?.coupled) h.save(setPane(s, id, { coupled: false, ...(at ? { section: at } : {}) }));
  };
  const freeNow = useRef(freeWork);
  freeNow.current = freeWork;
  const onWorkFree = useCallback((id: string, section: number | null) => freeNow.current(id, section), []);
  const openPicker = useCallback((id: string) => setPicking(id), []);
  const toggleMaximise = useCallback((id: string) => setMaxed((m) => (m === id ? null : id)), []);
  const { active, findTicks, announcement, announceSync } = useSplitCommands({
    panelId: host.panelId,
    rootRef,
    bodyRef: host.bodyRef,
    mainScroll: host.scrollRef,
    scrollEls,
    order,
    maximised: maxed,
    state,
    activeRef: host.activePane,
    commandRef: host.command,
    toggleMaximise,
    toggleCoupled,
    runState: (a) => runNow.current(a),
  });
  const candidates = useMemo(() => sourceCandidates(host.versions, version), [host.versions, version]);
  const run = useCallback(
    (a: SplitAction) => {
      const { state: s, host: h } = latest.current;
      if (a.kind === 'maximise') {
        setMaxed(a.pane);
        return;
      }
      if (a.kind === 'diff') {
        h.setDiff(a.change);
        return;
      }
      if (a.kind === 'syncAll' || a.kind === 'syncThis') {
        // Coupling again forgets the own place and aligns once (coupler.setCoupled / alignAll).
        browserClock.frame(() => coupler.alignAll());
        if (a.kind === 'syncAll') announceSync(Object.values(s.panes).some((p) => !p.coupled));
      }
      const next = applySplitAction(s, a, candidates, h.version);
      if (next !== undefined) h.save(next);
      if (a.kind === 'close' && maxed === a.pane) setMaxed(null);
    },
    [candidates, coupler, maxed, announceSync],
  );
  const openMenu = (id: string, el: HTMLElement) => {
    const cfg = state.panes[id];
    const code = id === MAIN ? version : cfg && !outsideCoupler(cfg.source) ? cfg.source : null;
    const { nodes, actions } = paneMenu(state, id, maxed, t, code ? diffMenu(host.diff, code, t) : undefined);
    const r = el.getBoundingClientRect();
    void popupMenu(nodes, (n) => {
      const a = actions.get(n.id);
      if (a) run(a);
    }, { x: r.left, y: r.bottom + 4, keyboard: true });
  };
  const setSource = (id: string, source: string) => host.save(setPane(state, id, { source }));
  /** A pane's edition that is not installed (any more): a removed module, another content package. */
  const missingEdition = (source: string) => !isCommentary(source) && !isWork(source) && host.versions.length > 0 && !host.versions.some((v) => v.code === source);
  /** A companion's own navigation: it leads (coupled panes follow), its view goes to the verse or the chapter's top. */
  const jumpTo = (id: string, to: ChapterRef, verse?: number) => {
    const cfg = state.panes[id];
    if (cfg && isCommentary(cfg.source)) {
      // A commentary pane read on its own: it leaves the leader's verse and keeps this chapter.
      setCenters((cs) => ({ ...cs, [id]: to }));
      if (cfg.coupled) host.save(setPane(state, id, { coupled: false }));
      return;
    }
    navigated.current = true;
    coupler.claim(id);
    setCenters((cs) => ({ ...cs, [id]: to }));
    jumpSeq.current += 1;
    const seq = jumpSeq.current;
    setJumps((js) => ({ ...js, [id]: { ref: to, verse, seq } }));
  };
  const step = (id: string, delta: 1 | -1) => {
    const cfg = state.panes[id];
    if (cfg && isWork(cfg.source)) {
      freeWork(id, null);
      setWorkNav((ns) => ({ ...ns, [id]: { delta, seq: (ns[id]?.seq ?? 0) + 1 } }));
      return;
    }
    const c = cfg && isCommentary(cfg.source) && cfg.coupled && follow != null ? chapterOfCanon(follow) : centers[id];
    const books = booksOf[id];
    const to = c && books ? neighborChapter(books, c, delta) : null;
    if (to) jumpTo(id, to);
  };
  /** The work chooser closes (a pick, Escape, a click outside): focus goes back to the pane's source picker. */
  const closeChooser = (id: string) => {
    setChoosing(null);
    // Within this split view: other readers have panes of the same ids.
    refocus(() => rootRef.current?.querySelector<HTMLSelectElement>(`[data-pane="${id}"] select.sv-source`));
  };
  const closePicker = useCallback(() => {
    setPicking((p) => {
      if (p) refocus(() => scrollEls.current.get(p));
      return null;
    });
  }, []);

  // ---- Sashes -------------------------------------------------------------------------------
  /** Smallest share of a split a pane may get: the minimum pane size along the sash's direction. */
  const minShare = useCallback((sash: SashRect) => {
    const px = sash.dir === 'row' ? latest.current.min.w : latest.current.min.h;
    return Math.min(0.45, Math.max(MIN_FRACTION, sash.length > 0 ? px / sash.length : MIN_FRACTION));
  }, []);
  /**
   * The drag in progress. Its move is applied to the latest saved tree, for the preview and on release,
   * so a change made during the drag (undo, a menu) is kept; `panes` are the split's panes when the
   * drag began: a split that changed underneath is left alone.
   */
  const dragging = useRef<SashDrag | null>(null);
  const onDrag = useCallback(
    (sash: SashRect, delta: number) => {
      const tree = latest.current.state.tree;
      const at = splitAt(tree, sash.path);
      const panes = dragging.current?.panes ?? (at ? paneIds(at).join(',') : '');
      dragging.current = { sash, delta, min: minShare(sash), panes };
      setDragTree(dragMove(tree, dragging.current));
    },
    [minShare],
  );
  const onDragEnd = useCallback((commit: boolean) => {
    const d = dragging.current;
    dragging.current = null;
    setDragTree(null);
    if (!commit || !d) return;
    const s = latest.current.state;
    const tree = dragMove(s.tree, d);
    if (tree !== s.tree) latest.current.host.save({ ...s, tree });
  }, []);
  const onStep = useCallback(
    (sash: SashRect, delta: number | null) => {
      const s = latest.current.state;
      latest.current.host.save(delta == null ? equalizeSplit(s, sash.path) : resizeSash(s, sash.path, sash.index, delta, minShare(sash)));
    },
    [minShare],
  );

  // ---- Commentary modules (sources of commentary panes) --------------------------------------
  const revision = useModuleImport((s) => s.revision);
  const [commentaries, setCommentaries] = useState<ModuleInfo[]>([]);
  useEffect(() => {
    let live = true;
    modulesApi
      .list()
      .then((l) => live && setCommentaries(l.filter((m) => m.kind === 'commentary' && m.enabled)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [revision]);

  // ---- Context menus of the companion panes ------------------------------------------------
  const ctxHost = useCallback(
    (id: string, canon: number | null): ReaderHost => {
      const { state: s, host: h } = latest.current;
      const cfg = s.panes[id]!;
      return paneHost({
        id,
        n: paneIds(s.tree).indexOf(id) + 1,
        cfg,
        group: h.group,
        main: h.ctxHost(),
        mainScroll: h.scrollRef.current,
        mainPassage: h.passage,
        canon,
        maximised: maxedNow.current === id,
        run: (a) => runNow.current(a),
        toggleCoupled: () => toggleNow.current(id),
        toggleMaximise: () => toggleMaximise(id),
        pick: () => setPicking(id),
      });
    },
    [toggleMaximise],
  );
  const maxedNow = useRef(maxed);
  maxedNow.current = maxed;
  const runNow = useRef(run);
  runNow.current = run;
  const toggleNow = useRef(toggleCoupled);
  toggleNow.current = toggleCoupled;

  // ---- Render -------------------------------------------------------------------------------
  const diffStatuses = useDiffStatuses(host.panelId);
  const total = order.length;
  const editionOf = (id: string) => {
    const code = id === MAIN ? version : (state.panes[id]?.source ?? '');
    const cmt = commentaryId(code);
    if (cmt != null) return commentaries.find((m) => m.id === cmt)?.short ?? t('split.commentary');
    if (isWork(code)) return workInfo[id]?.workTitle ?? t('split.work');
    const v = host.versions.find((x) => x.code === code);
    return v ? versionLabel(v) : code;
  };
  const placeOf = (id: string) => {
    if (id !== MAIN && isWork(state.panes[id]?.source)) return workInfo[id]?.title ?? '';
    const cmtFollows = id !== MAIN && isCommentary(state.panes[id]?.source) && state.panes[id]?.coupled && follow != null;
    const ref = id === MAIN ? passage : cmtFollows ? chapterOfCanon(follow) : centers[id];
    const books = id === MAIN ? host.books : booksOf[id];
    const b = ref ? books?.find((x) => x.book === ref.book) : undefined;
    return b && ref ? `${bookLong(b, uiLang)} ${ref.chapter}` : '';
  };
  const labelOf = (id: string) =>
    `${id === MAIN ? `${t('split.primary')}, ` : ''}${t('split.paneLabel', { n: order.indexOf(id) + 1, total, edition: editionOf(id), state: stateOf(id) })}`;
  /** The chain button names what it does: couple or decouple; for a work pane follow the verse or read freely. */
  const chainLabel = (source: string, coupled: boolean) =>
    isWork(source) ? t(coupled ? 'split.work.free' : 'split.work.follow') : t(coupled ? 'split.decouple' : 'split.couple');
  const stateOf = (id: string) => (isWork(state.panes[id]?.source) ? (isCoupled(id) ? t('split.work.following') : t('split.work.reading')) : isCoupled(id) ? t('split.coupled') : t('split.decoupled'));

  return (
    <div
      ref={rootRef}
      className="sv-root"
      onKeyDown={(e) => {
        // Arrow keys on pane bars, sashes and companion panes stay here; the reader steps chapters with them.
        if (/^Arrow/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
      }}
    >
      {box &&
        shown.map((id) => {
          const r = rectOf(id);
          if (!r) return null;
          const hidden = maxed != null && maxed !== id;
          const cfg = state.panes[id];
          const n = order.indexOf(id) + 1;
          return (
            <section
              key={id}
              className={`sv-pane${id === MAIN ? ' sv-main' : ''}${leader === id && total > 1 ? ' sv-lead' : ''}${cfg && !cfg.coupled ? ' sv-free' : ''}${active === id ? ' sv-active' : ''}${cfg && isCommentary(cfg.source) ? ' sv-cmt-pane' : ''}${cfg && isWork(cfg.source) ? ' sv-work-pane' : ''}`}
              style={{ left: r.x, top: r.y, width: r.w, height: r.h, visibility: hidden ? 'hidden' : undefined, zIndex: maxed === id ? 3 : undefined }}
              aria-label={labelOf(id)}
              data-pane={id}
            >
              <div className="sv-bar">
                <span className="sv-num" title={leader === id ? t('split.leads') : undefined}>
                  {n}
                </span>
                {cfg ? (
                  <select
                    className="sv-source"
                    aria-label={t('split.edition', { n })}
                    value={cfg.source}
                    onChange={(e) => (e.target.value === WORK_CHOOSE ? setChoosing(id) : setSource(id, e.target.value))}
                  >
                    <VersionOptions versions={host.versions} label={(v) => versionOption(v, t('modules.badge'))} />
                    {missingEdition(cfg.source) && <option value={cfg.source}>{t('split.notInstalled', { code: cfg.source })}</option>}
                    {(commentaries.length > 0 || isCommentary(cfg.source)) && (
                      <optgroup label={t('split.commentaries')}>
                        {isCommentary(cfg.source) && !commentaries.some((m) => commentarySource(m.id) === cfg.source) && <option value={cfg.source}>{t('split.commentary')}</option>}
                        {commentaries.map((m) => (
                          <option key={m.id} value={commentarySource(m.id)}>
                            {m.short} · {m.title}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label={t('split.works')}>
                      {isWork(cfg.source) && <option value={cfg.source}>{editionOf(id)}</option>}
                      <option value={WORK_CHOOSE}>{t('split.workChoose')}</option>
                    </optgroup>
                  </select>
                ) : (
                  <span className="sv-edition">{editionOf(id)}</span>
                )}
                {cfg ? (
                  <button
                    type="button"
                    className="sv-place"
                    onMouseDown={(e) => {
                      // The open picker closes on any mousedown outside it; this button toggles it itself.
                      if (picking === id) e.stopPropagation();
                    }}
                    onClick={() => (picking === id ? closePicker() : setPicking(id))}
                    aria-label={isWork(cfg.source) ? t('split.work.pick', { n }) : t('split.pick', { n })}
                    title={isWork(cfg.source) ? t('split.work.pick', { n }) : t('split.pick', { n })}
                    disabled={isWork(cfg.source) ? !workInfo[id] : !booksOf[id]?.length}
                  >
                    {placeOf(id)}
                  </button>
                ) : (
                  <span className="sv-place">{placeOf(id)}</span>
                )}
                {host.diff &&
                  (cfg && isWork(cfg.source) ? (
                    // Difference marks (CW1b) compare editions; a work pane is not marked.
                    <span className="rd-diff-badge none" title={t('split.work.notMarked')} aria-label={t('split.work.notMarked')} role="note">
                      {t('reader.diff.none')}
                    </span>
                  ) : (
                    <DiffBadge status={diffStatuses.get(id)} base={host.diff.base} code={id === MAIN ? version : (cfg?.source ?? '')} />
                  ))}
                <span className="sv-spacer" />
                {cfg && (
                  <>
                    <button type="button" className="icon-btn" onClick={() => step(id, -1)} aria-label={t(isWork(cfg.source) ? 'split.work.prev' : 'split.prev')} title={t(isWork(cfg.source) ? 'split.work.prev' : 'split.prev')}>
                      <ChevronLeft size={14} />
                    </button>
                    <button type="button" className="icon-btn" onClick={() => step(id, 1)} aria-label={t(isWork(cfg.source) ? 'split.work.next' : 'split.next')} title={t(isWork(cfg.source) ? 'split.work.next' : 'split.next')}>
                      <ChevronRight size={14} />
                    </button>
                    <button
                      type="button"
                      className={`icon-btn sv-chain${cfg.coupled ? ' active' : ''}`}
                      onClick={() => toggleCoupled(id)}
                      aria-pressed={cfg.coupled}
                      aria-label={chainLabel(cfg.source, cfg.coupled)}
                      title={chainLabel(cfg.source, cfg.coupled)}
                    >
                      {cfg.coupled ? <Link2 size={14} /> : <Link2Off size={14} />}
                    </button>
                  </>
                )}
                <button type="button" className="icon-btn" aria-haspopup="menu" aria-label={t('split.menu')} title={t('split.menu')} onClick={(e) => openMenu(id, e.currentTarget)}>
                  <Ellipsis size={14} />
                </button>
                {cfg && (
                  <button type="button" className="icon-btn" onClick={() => run({ kind: 'close', pane: id })} aria-label={t('split.closePane')} title={t('split.closePane')}>
                    <X size={14} />
                  </button>
                )}
              </div>
              {cfg && picking === id && booksOf[id] && (
                <PassagePicker
                  books={booksOf[id]}
                  current={centers[id] ?? { book: booksOf[id][0]?.book ?? 1, chapter: 1 }}
                  onPick={(p) => {
                    closePicker();
                    jumpTo(id, { book: p.book, chapter: p.chapter }, p.verse);
                  }}
                  onClose={closePicker}
                  editionLang={host.versions.find((v) => v.code === cfg.source)?.lang}
                />
              )}
              {cfg && choosing === id && (
                <WorkChooser
                  current={workIdOf(cfg.source)}
                  n={n}
                  onPick={(w) => {
                    closeChooser(id);
                    if (workSource(w) !== cfg.source) setSource(id, workSource(w));
                  }}
                  onClose={() => closeChooser(id)}
                />
              )}
              {cfg && (
                <div className="sv-body">
                  {missing[id] && (
                    <div className="sv-missing" role="status">
                      {t('split.notInEdition')}
                    </div>
                  )}
                  {workIdOf(cfg.source) != null ? (
                    <WorkPane
                      key={cfg.source}
                      id={id}
                      panelId={host.panelId}
                      workId={workIdOf(cfg.source)!}
                      coupled={cfg.coupled}
                      rest={rest}
                      resting={resting}
                      section={cfg.section ?? null}
                      nav={workNav[id] ?? null}
                      picking={picking === id}
                      openPicker={openPicker}
                      onClosePicker={closePicker}
                      onFree={onWorkFree}
                      onInfo={onWorkInfo}
                      go={goFromPane}
                      register={registerPlain}
                      findTick={findTicks[id] ?? 0}
                      ariaLabel={labelOf(id)}
                    />
                  ) : commentaryId(cfg.source) != null ? (
                    <CommentaryPane
                      id={id}
                      panelId={host.panelId}
                      moduleId={commentaryId(cfg.source)!}
                      coupled={cfg.coupled}
                      follow={follow}
                      center={centers[id] ?? null}
                      group={host.group}
                      onBooks={onBooks}
                      register={registerPlain}
                      findTick={findTicks[id] ?? 0}
                      ariaLabel={labelOf(id)}
                    />
                  ) : missingEdition(cfg.source) ? (
                    <div className="sv-scroll">
                      <p className="error rd-message">{t('split.missingEdition', { code: cfg.source })}</p>
                    </div>
                  ) : (
                    <CompanionPane
                      id={id}
                      panelId={host.panelId}
                      source={cfg.source}
                      mode={cfg.mode}
                      lang={host.versions.find((v) => v.code === cfg.source)?.lang}
                      center={centers[id] ?? null}
                      jump={jumps[id] ?? null}
                      group={host.group}
                      grammarFilters={host.grammarFilters}
                      onCenter={onCenter}
                      onRest={onRest}
                      onBooks={onBooks}
                      register={register}
                      go={goFromPane}
                      ctxHost={ctxHost}
                      findTick={findTicks[id] ?? 0}
                      ariaLabel={labelOf(id)}
                      diff={host.diff}
                    />
                  )}
                </div>
              )}
            </section>
          );
        })}
      {box &&
        !maxed &&
        layout?.sashes.map((s) => {
          const split = splitAt(tree, s.path);
          const before = split?.sizes.slice(0, s.index + 1).reduce((a, b) => a + b, 0) ?? 0.5;
          return <Sash key={`${s.path.join('.')}-${s.index}`} sash={s} percent={before * 100} onDrag={onDrag} onDragEnd={onDragEnd} onStep={onStep} />;
        })}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
});
