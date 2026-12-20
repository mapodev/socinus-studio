/**
 * The reader panel's hook into the split view (ADR 0012): parses `params.split`, offers the toolbar
 * button and, with two or more panes, the `SplitView` next to the reader's body. With a single pane
 * nothing of the split view runs: the parameters are not parsed again until they change, no view is
 * rendered, no coupler exists (inert path).
 */
import { useCallback, useMemo, useRef, type RefObject } from 'react';
import { Columns2 } from 'lucide-react';
import type { BookInfo, VersionInfo } from '../../../ipc/api';
import type { LinkGroup, Passage } from '../../../app/store';
import { useT } from '../../../app/i18n';
import { popupMenu } from '../../../app/contextmenu/open';
import type { Mode } from '../readerModel';
import { splitButtonMenu } from './menus';
import { sourceCandidates } from './model';
import { parseSplit, type SplitState } from './state';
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
}

export function useSplitHost(input: SplitHostInput) {
  const t = useT();
  const state = useMemo(() => parseSplit(input.raw), [input.raw]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const ownScroll = useRef<string | null>(null);
  /** The reader's continuous scroll moved its passage to this chapter (not a jump: the primary keeps following). */
  const noteScroll = useCallback((r: { book: number; chapter: number }) => {
    ownScroll.current = `${r.book}:${r.chapter}`;
  }, []);
  const { setParams } = input;
  const save = useMemo(() => (next: SplitState | null) => setParams({ split: next ?? undefined }), [setParams]);
  const latest = useRef({ state, input, save });
  latest.current = { state, input, save };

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

  const { panelId, group, scrollRef, version, mode, passage, versions, books, go } = input;
  const host = useMemo<SplitHost>(
    () => ({ panelId, group, scrollRef, bodyRef, version, mode, passage, versions, books, go, ownScroll, save }),
    [panelId, group, scrollRef, version, mode, passage, versions, books, go, save],
  );
  const view = state ? <SplitView state={state} host={host} /> : null;
  return { active: state != null, bodyRef, button, view, noteScroll };
}
