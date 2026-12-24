/**
 * The split view's integration with the keyboard, the menus and "find on page" (plan 1.0.0 PC3):
 *
 * - **Active pane:** the pane that has the focus or was clicked last (the main pane included). The
 *   split actions (`actions.ts`) and ⌘F act on it; it is marked in its bar.
 * - **Find on page:** ⌘F in a split reader opens the bar of the active companion pane
 *   (`registerPaneFind`); in the main pane the reader's own bar opens as before.
 * - **Commands** of the open view (`SplitCommand`: cycle the panes with ⌥⌘] ⌥⌘[ or F6 ⇧F6, maximise, couple or
 *   decouple), handed in by the reader panel through `commandRef`.
 * - **Announcements** for screen readers: a pane coupled or decoupled (chain button, menu, key), all
 *   panes synchronised.
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { registerPaneFind } from '../../../app/find/registry';
import { useT } from '../../../app/i18n';
import { cyclePane, type SplitCommand } from './actions';
import type { SplitAction } from './menus';
import { MAIN, type SplitState } from './state';

export interface SplitCommandsInput {
  panelId: string;
  /** The split view's root (companion panes are `[data-pane]` sections inside it). */
  rootRef: RefObject<HTMLDivElement | null>;
  /** The main pane's body and scroll element (siblings of the root). */
  bodyRef: RefObject<HTMLDivElement | null>;
  mainScroll: RefObject<HTMLDivElement | null>;
  /** Scroll elements of the companion panes. */
  scrollEls: RefObject<Map<string, HTMLDivElement>>;
  /** Pane ids in reading order. */
  order: readonly string[];
  /** The maximised pane, if any: the others are hidden, so neither the pane cycle nor ⌘F reaches them. */
  maximised: string | null;
  state: SplitState;
  activeRef: MutableRefObject<string | null>;
  commandRef: MutableRefObject<((c: SplitCommand) => void) | null>;
  toggleMaximise: (pane: string) => void;
  toggleCoupled: (pane: string) => void;
  /** Runs a change of the saved state as the pane menus do (alignment, announcement, maximised pane). */
  runState: (a: SplitAction) => void;
}

export function useSplitCommands({ panelId, rootRef, bodyRef, mainScroll, scrollEls, order, maximised, state, activeRef, commandRef, toggleMaximise, toggleCoupled, runState }: SplitCommandsInput) {
  const t = useT();
  const [active, setActiveState] = useState<string | null>(activeRef.current ?? MAIN);
  const setActive = useCallback(
    (id: string) => {
      activeRef.current = id;
      setActiveState(id);
    },
    [activeRef],
  );
  // A pane that went is no longer active; with a pane maximised, that pane is the active one.
  useEffect(() => {
    if (maximised && active !== maximised) setActive(maximised);
    else if (active && !order.includes(active)) setActive(MAIN);
  }, [order, maximised, active, setActive]);

  useEffect(() => {
    const root = rootRef.current;
    const body = bodyRef.current;
    const fromPane = (e: Event) => {
      const id = (e.target as Element | null)?.closest?.('[data-pane]')?.getAttribute('data-pane');
      if (id) setActive(id);
    };
    const fromMain = () => setActive(MAIN);
    root?.addEventListener('focusin', fromPane);
    root?.addEventListener('pointerdown', fromPane, true);
    body?.addEventListener('focusin', fromMain);
    body?.addEventListener('pointerdown', fromMain, true);
    return () => {
      root?.removeEventListener('focusin', fromPane);
      root?.removeEventListener('pointerdown', fromPane, true);
      body?.removeEventListener('focusin', fromMain);
      body?.removeEventListener('pointerdown', fromMain, true);
    };
  }, [rootRef, bodyRef, setActive]);

  // ⌘F: the bar of the active companion pane (`findTicks` raises its tick).
  const [findTicks, setFindTicks] = useState<Record<string, number>>({});
  /** The panes on screen, in reading order (only the maximised one while a pane is maximised). */
  const orderNow = useRef(order);
  orderNow.current = maximised ? [maximised] : order;
  useEffect(
    () =>
      registerPaneFind(panelId, () => {
        const id = activeRef.current;
        if (!id || id === MAIN || !orderNow.current.includes(id)) return false;
        setFindTicks((ts) => ({ ...ts, [id]: (ts[id] ?? 0) + 1 }));
        return true;
      }),
    [panelId, activeRef],
  );

  const focusPane = useCallback(
    (id: string) => {
      const el = id === MAIN ? mainScroll.current : scrollEls.current?.get(id);
      setActive(id);
      el?.focus({ preventScroll: true });
    },
    [mainScroll, scrollEls, setActive],
  );
  const latest = useRef({ toggleMaximise, toggleCoupled, focusPane, runState });
  latest.current = { toggleMaximise, toggleCoupled, focusPane, runState };
  useEffect(() => {
    commandRef.current = (c) => {
      const l = latest.current;
      switch (c.kind) {
        case 'cycle': {
          const next = cyclePane(orderNow.current, activeRef.current ?? MAIN, c.delta);
          if (next) l.focusPane(next);
          break;
        }
        case 'maximise':
          l.toggleMaximise(c.pane);
          break;
        case 'toggleCoupled':
          l.toggleCoupled(c.pane);
          break;
        case 'state':
          l.runState(c.action);
          break;
      }
    };
    return () => {
      commandRef.current = null;
    };
  }, [commandRef, activeRef]);

  // Coupling changes are announced (the chain button, its menu entry and the key all end up here).
  // A repeated message gets a different invisible ending, so a screen reader reads it again.
  const [said, setSaid] = useState({ text: '', n: 0 });
  const say = useCallback((text: string) => setSaid((p) => ({ text, n: p.n + 1 })), []);
  /** "Synchronise all panes" ran; `changes`: some pane was decoupled (its state change announces it). */
  const syncing = useRef(false);
  const announceSync = useCallback(
    (changes: boolean) => {
      if (changes) syncing.current = true;
      else say(t('split.announce.syncAll'));
    },
    [say, t],
  );
  const prevCoupled = useRef<Record<string, boolean> | null>(null);
  useEffect(() => {
    const now = Object.fromEntries(Object.entries(state.panes).map(([id, p]) => [id, p.coupled]));
    const prev = prevCoupled.current;
    prevCoupled.current = now;
    if (!prev) return;
    const changed = Object.keys(now).filter((id) => id in prev && prev[id] !== now[id]);
    if (changed.length === 0) return;
    if (syncing.current && changed.every((id) => now[id])) {
      syncing.current = false;
      say(t('split.announce.syncAll'));
      return;
    }
    syncing.current = false;
    const id = changed[0]!;
    say(t(now[id] ? 'split.announce.coupled' : 'split.announce.decoupled', { n: order.indexOf(id) + 1 }));
  }, [state.panes, order, t, say]);
  const announcement = said.text + (said.n % 2 ? '\u200b' : '');

  return { active, findTicks, announcement, announceSync };
}
