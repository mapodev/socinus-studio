/**
 * The reader panel's hook into the split view (ADR 0012): parses `params.split`, offers the toolbar
 * button and, with two or more panes, the `SplitView` next to the reader's body. With a single pane
 * nothing of the split view runs: the parameters are not parsed again until they change, no view is
 * rendered, no coupler exists (inert path). The split actions of the menus, the one box and the keys
 * (`actions.ts`) reach the active reader here; "Split right/down" and the presets also open the view.
 */
import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import { Columns2 } from 'lucide-react';
import type { BookInfo, VersionInfo } from '../../../ipc/api';
import type { LinkGroup, Passage } from '../../../app/store';
import type { ReaderHost } from '../../../app/contextmenu/types';
import { useT } from '../../../app/i18n';
import { popupMenu } from '../../../app/contextmenu/open';
import { paneIds } from '../../../core/split/layoutTree';
import { versionLabel } from '../../../ipc/modules';
import type { Mode } from '../readerModel';
import { diffPatch, type DiffChange, type ReaderDiff } from '../diffMarks';
import { isSplitAction, splitCommand, type SplitCommand } from './actions';
import { splitButtonMenu } from './menus';
import { sourceCandidates } from './model';
import { MAIN, parseSplit, type SplitState } from './state';
import { SplitView, applySplitAction, type SplitHost } from './SplitView';
import './texts';

export interface SplitHostInput {
  raw: unknown;
  panelId: string;
  group: LinkGroup | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  version: string;
  mode: Mode;
  passage: Passage;
  versions: VersionInfo[];
  books: BookInfo[];
  go: (p: Passage, record?: boolean) => void;
  setParams: (patch: Record<string, unknown>) => void;
  /** Whether the reader is the active panel (only the active reader runs the split actions). */
  isActive: () => boolean;
  /** The panel's grammar filters (`params.grammarFilters`), applied in the companion panes too. */
  grammarFilters: unknown;
  /** The reader's context-menu host (companion panes hand their selection tools to it). */
  ctxHost: () => ReaderHost;
  /** The reader's title (the main pane's label adds its place in the split view). */
  title: string;
  /** "Mark differences against …" of the panel (CW1b), set from the pane menus. */
  diff: ReaderDiff | null;
}

export function useSplitHost(input: SplitHostInput) {
  const t = useT();
  const state = useMemo(() => parseSplit(input.raw), [input.raw]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const ownScroll = useRef<string | null>(null);
  const activePane = useRef<string | null>(null);
  const command = useRef<((c: SplitCommand) => void) | null>(null);
  /** The reader's continuous scroll moved its passage to this chapter (not a jump: the primary keeps following). */
  const noteScroll = useCallback((r: { book: number; chapter: number }) => {
    ownScroll.current = `${r.book}:${r.chapter}`;
  }, []);
  const { setParams } = input;
  const save = useMemo(() => (next: SplitState | null) => setParams({ split: next ?? undefined }), [setParams]);
  const latest = useRef({ state, input, save });
  latest.current = { state, input, save };

  // Split actions (View › Split View, the one box, the keys) run in the active reader only.
  useEffect(() => {
    const onAction = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (!isSplitAction(id)) return;
      const { state: s, input: i, save: sv } = latest.current;
      if (!i.isActive()) return;
      const c = splitCommand(id, s, s ? activePane.current : MAIN);
      if (!c) return;
      if (c.kind !== 'state') {
        command.current?.(c);
        return;
      }
      if (c.action.kind === 'syncAll' || c.action.kind === 'close' || c.action.kind === 'rotate' || c.action.kind === 'closeAll') {
        // The open view runs these itself (alignment, announcement, maximised pane).
        if (s && command.current) {
          command.current({ kind: 'state', action: c.action });
          return;
        }
      }
      const next = applySplitAction(s, c.action, sourceCandidates(i.versions, i.version), i.version);
      if (next !== undefined) sv(next);
    };
    window.addEventListener('sozzini:action', onAction);
    return () => window.removeEventListener('sozzini:action', onAction);
  }, []);

  const button = (
    <button
      type="button"
      className={`icon-btn rd-split-btn${state ? ' active' : ''}`}
      aria-haspopup="menu"
      aria-pressed={state != null}
      aria-label={t('split.button')}
      title={t('split.button')}
      onClick={(e) => {
        const { state: s, input: i, save: sv } = latest.current;
        const { nodes, actions } = splitButtonMenu(s, t);
        const r = e.currentTarget.getBoundingClientRect();
        void popupMenu(nodes, (n) => {
          const a = actions.get(n.id);
          if (!a) return;
          const next = applySplitAction(s, a, sourceCandidates(i.versions, i.version), i.version);
          if (next !== undefined) sv(next);
        }, { x: r.left, y: r.bottom + 4, keyboard: true });
      }}
    >
      <Columns2 size={16} />
    </button>
  );

  const { panelId, group, scrollRef, version, mode, passage, versions, books, go, grammarFilters, diff } = input;
  const ctxHost = useCallback(() => latest.current.input.ctxHost(), []);
  const setDiff = useCallback((c: DiffChange) => setParams(diffPatch(latest.current.input.diff, c)), [setParams]);
  const host = useMemo<SplitHost>(
    () => ({ panelId, group, scrollRef, bodyRef, version, mode, passage, versions, books, go, ownScroll, save, grammarFilters, ctxHost, activePane, command, diff, setDiff }),
    [panelId, group, scrollRef, version, mode, passage, versions, books, go, save, grammarFilters, ctxHost, diff, setDiff],
  );
  const view = state ? <SplitView state={state} host={host} /> : null;
  // The main pane's label for screen readers: "Main pane, pane 1 of 3, LUT1912, coupled — John 3".
  let ariaLabel: string | undefined;
  if (state) {
    const ids = paneIds(state.tree);
    const v = versions.find((x) => x.code === version);
    ariaLabel = `${t('split.primary')}, ${t('split.paneLabel', { n: ids.indexOf(MAIN) + 1, total: ids.length, edition: v ? versionLabel(v) : version, state: t('split.coupled') })}${input.title ? ` — ${input.title}` : ''}`;
  }
  return { active: state != null, bodyRef, button, view, noteScroll, ariaLabel };
}
