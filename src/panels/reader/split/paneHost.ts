/**
 * The context-menu host of a companion pane (plan 1.0.0 PC3): what the reader's menu items may do in
 * the pane. Mode switches act on the pane (read or interlinear; the parallel mode is the main pane's);
 * the selection tools (note editor, verse lists, context rail) are the main pane's, so they take the
 * verse there when the main pane shows it too (`inMain`), else the rail opens as a panel and a note is
 * created on its own (`ctxItems.ts`). Moving to a passage moves the panel, as a jump from the pane does.
 */
import type { ReaderHost } from '../../../app/contextmenu/types';
import type { LinkGroup, Passage } from '../../../app/store';
import { openPanel } from '../../../app/workspaceApi';
import { SECTION_ATTR } from '../useContinuous';
import type { SplitAction } from './menus';
import type { PaneConfig } from './state';

export interface PaneHostInput {
  id: string;
  /** Position of the pane (1-based). */
  n: number;
  cfg: PaneConfig;
  group: LinkGroup | null;
  /** The main pane's host. */
  main: ReaderHost;
  /** The main pane's scroll element (does it show the verse?). */
  mainScroll: HTMLElement | null;
  /** The main pane's chapter: its selection tools act on this chapter only. */
  mainPassage: Pick<Passage, 'book' | 'chapter'>;
  /** First canon id of the verse the menu is about, if any. */
  canon: number | null;
  maximised: boolean;
  run: (a: SplitAction) => void;
  toggleCoupled: () => void;
  toggleMaximise: () => void;
  pick: () => void;
}

/**
 * Whether the main pane's current chapter shows the verse. In continuous scroll the scroll element
 * also holds neighbour chapters (`[data-cs="b:c"]` sections), whose verses the main pane's selection
 * tools cannot take.
 */
export function mainShows(mainScroll: HTMLElement | null, passage: Pick<Passage, 'book' | 'chapter'>, canon: number | null): boolean {
  if (canon == null || !mainScroll) return false;
  const sections = mainScroll.querySelector(`[${SECTION_ATTR}]`) != null;
  const chapter = sections ? mainScroll.querySelector(`[${SECTION_ATTR}="${passage.book}:${passage.chapter}"]`) : mainScroll;
  return chapter?.querySelector(`[data-canon="${canon}"]`) != null;
}

export function paneHost({ id, n, cfg, group, main, mainScroll, mainPassage, canon, maximised, run, toggleCoupled, toggleMaximise, pick }: PaneHostInput): ReaderHost {
  const inMain = mainShows(mainScroll, mainPassage, canon);
  let picked: readonly number[] = canon != null ? [canon] : [];
  return {
    group,
    mode: cfg.mode,
    setMode: (m) => {
      if (m !== 'parallel') run({ kind: 'mode', pane: id, mode: m });
    },
    select: (ids) => {
      picked = ids;
    },
    showRail: () => {
      if (inMain) {
        main.select(picked);
        main.showRail();
        return;
      }
      openPanel('context', { group, version: cfg.source, ...(picked[0] != null ? { canonId: picked[0] } : {}) }, { reuse: true });
    },
    openTool: (tool) => {
      if (!inMain) return;
      main.select(picked);
      main.openTool(tool);
    },
    message: main.message,
    highlights: [],
    go: main.go,
    pick,
    pane: {
      n,
      coupled: cfg.coupled,
      maximised,
      inMain,
      toggleCoupled,
      syncThis: () => run({ kind: 'syncThis', pane: id }),
      toggleMaximise,
      close: () => run({ kind: 'close', pane: id }),
    },
  };
}
