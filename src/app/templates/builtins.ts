/**
 * The built-in workspace templates (PLAN-1.0.0 §4.2, PT2). Each is data — id, title and text keys,
 * an icon, its arrangement (`model.ts`) — and `build(api)`, which lays the arrangement out in an
 * emptied dock. The order is the order of the gallery and of the shortcuts ⌘1 … ⌘7 (Study and
 * Parallel keep ⌘1 and ⌘2 of the former layout presets).
 *
 * Parallel is one reader with three panes (LUT1912 · RNT1630 · KJV) through the split view's layout
 * tree (`src/core/split/`); it replaces the former preset of three reader panels. Saved layouts and
 * sessions that hold those three panels still restore as they are: they are plain reader panels.
 */
import type { DockviewApi } from 'dockview-react';
import { preset } from '../../core/split/layoutTree';
import { MAIN, type SplitState } from '../../panels/reader/split/state';
import { translate } from '../i18n';
import { useSettings } from '../store';
import { column, group, panel, row, toSerialized, type TemplateNode } from './model';

export type BuiltinId = 'study' | 'parallel' | 'exegesis' | 'wordstudy' | 'works' | 'sermon' | 'live';

export interface BuiltinTemplate {
  id: BuiltinId;
  /** `template.<id>.title`, `template.<id>.text`. */
  titleKey: string;
  textKey: string;
  /** lucide icon name (resolved by the gallery). */
  icon: string;
  tree: TemplateNode;
  /** Panel (reading order) in front when the workspace is ready. */
  focus: number;
  /**
   * A second button in the gallery that runs an app action (Live: open the Live Studio window); after
   * applying, the notice `noticeKey` offers it too.
   */
  extra?: { labelKey: string; action: string; noticeKey: string };
  /** Replaces the panels of the dock with this template's workspace. */
  build: (api: DockviewApi) => void;
}

const A = { group: 'A' } as const;

/** The three panes of the Parallel template (the split view's saved state, `params.split`). */
export const PARALLEL_SPLIT: SplitState = {
  tree: preset('row3', [MAIN, 'p2', 'p3']),
  panes: {
    p2: { source: 'RNT1630', mode: 'read', coupled: true },
    p3: { source: 'KJV', mode: 'read', coupled: true },
  },
};

/** Exegesis: the reading text beside Luther 1912 interlinear (original words aligned to it). */
export const EXEGESIS_SPLIT: SplitState = {
  tree: preset('row2', [MAIN, 'p2']),
  panes: { p2: { source: 'LUT1912', mode: 'interlinear', coupled: true } },
};

/** Default dock size for a build before the dock was measured (dockview scales the layout). */
const FALLBACK = { width: 1200, height: 800 };

function def(id: BuiltinId, icon: string, tree: TemplateNode, focus: number, extra?: BuiltinTemplate['extra']): BuiltinTemplate {
  return {
    id,
    titleKey: `template.${id}.title`,
    textKey: `template.${id}.text`,
    icon,
    tree,
    focus,
    ...(extra ? { extra } : {}),
    build: (api) => buildTree(api, tree, focus),
  };
}

/** Lays `tree` out in the dock (replacing its panels), sized to the dock. */
export function buildTree(api: DockviewApi, tree: TemplateNode, focus = 0): void {
  const lang = useSettings.getState().uiLang;
  const width = api.width > 0 ? api.width : FALLBACK.width;
  const height = api.height > 0 ? api.height : FALLBACK.height;
  api.fromJSON(toSerialized(tree, { width, height, stamp: Date.now(), focus, title: (c) => translate(lang, `panel.${c}`) }));
}

export const TEMPLATES: readonly BuiltinTemplate[] = [
  def('study', 'GraduationCap', row([group([panel('home', { group: null }), panel('reader', A)], 1), group([panel('lexicon', A)])], [0.64, 0.36]), 1),
  def('parallel', 'Columns3', group([panel('reader', { group: 'A', version: 'LUT1912', split: PARALLEL_SPLIT })]), 0),
  def(
    'exegesis',
    'Microscope',
    row([group([panel('reader', { group: 'A', split: EXEGESIS_SPLIT })]), column([group([panel('lexicon', A)]), group([panel('guide', A), panel('context', A)])], [0.5, 0.5])], [0.62, 0.38]),
    0,
  ),
  def('wordstudy', 'ChartColumn', row([group([panel('reader', A)]), column([group([panel('wordstudy', A)]), group([panel('search', A)])], [0.6, 0.4])], [0.46, 0.54]), 0),
  def('works', 'Library', row([group([panel('library', { group: null })]), group([panel('work', A)]), group([panel('reader', A)])], [0.24, 0.44, 0.32]), 0),
  def(
    'sermon',
    'Mic',
    row([group([panel('reader', A)]), group([panel('sermon', A)]), column([group([panel('guide', A), panel('notes', A)]), group([panel('slides', A)])], [0.55, 0.45])], [0.32, 0.4, 0.28]),
    1,
  ),
  def(
    'live',
    'Radio',
    row(
      [
        column([group([panel('reader', A)]), group([panel('collections', A), panel('preachinglog', { group: null })])], [0.6, 0.4]),
        group([panel('prompter', { group: null })]),
        group([panel('slides', A)]),
      ],
      [0.36, 0.34, 0.3],
    ),
    0,
    { labelKey: 'templates.openLiveStudio', action: 'live-studio', noticeKey: 'templates.liveReady' },
  ),
];

export function builtinTemplate(id: string): BuiltinTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
