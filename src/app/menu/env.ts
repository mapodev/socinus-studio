/**
 * The live `MenuEnv`: menu context, settings, rail and runtime lists read from their stores, plus
 * a hook that re-renders when any of them changes.
 */
import { useSyncExternalStore } from 'react';
import { actionDef } from '../actions';
import { PLATFORM } from '../platform';
import { useLinks, useSettings } from '../store';
import { panelDef } from '../../panels/registry';
import { useRail } from '../../panels/context/railStore';
import type { UiLang } from '../i18n';
import type { Plat } from './model';
import { dynamicEntries, useMenuData } from './dynamic';
import { useMenuContext, type MenuEnv } from './state';
import { useWindows } from '../windows/workspace';
import { useSession } from '../sessions/sessions';
import { undoMenuLabels } from '../undo';
import { useUndoStore } from '../undo/store';

/** `check` keys that are on right now. */
export function checkedKeys(): Set<string> {
  const s = useSettings.getState();
  const c = useMenuContext.getState();
  const on = new Set<string>([`theme:${s.themeMode}`, `lang:${s.uiLang}`]);
  for (const k of ['versePerLine', 'paragraphs', 'verseNumbers', 'headings', 'notes', 'redLetters', 'showHighlights', 'hebrewAccents', 'hebrewVowels', 'sympathetic'] as const) if (s[k]) on.add(`set:${k}`);
  if (c.activeKind === 'reader' && c.readerMode) on.add(`mode:${c.readerMode}`);
  if (c.activeKind === 'reader' && c.readerDiff) on.add('reader:diff');
  if (useRail.getState().open) on.add('rail');
  if (!s.hintsDismissed) on.add('hints');
  return on;
}

export function menuEnv(): { plat: Plat; lang: UiLang; env: MenuEnv } {
  const lang = useSettings.getState().uiLang;
  const ctx = useMenuContext.getState();
  return {
    plat: PLATFORM === 'macos' ? 'mac' : 'other',
    lang,
    env: {
      ctx,
      checked: checkedKeys(),
      hasWord: useLinks.getState().word.A != null,
      isPanel: (id) => panelDef(id) != null,
      hasAction: (id) => actionDef(id) != null,
      dynamic: (source) => dynamicEntries(source, lang),
      labels: undoMenuLabels(useUndoStore.getState().state, lang, ctx.editing),
    },
  };
}

const STORES = [useSettings, useMenuContext, useRail, useLinks, useMenuData, useWindows, useSession, useUndoStore] as const;
let version = 0;

/** Subscribes to every store the menus read; the callback runs on any change. */
export function subscribeMenuEnv(cb: () => void): () => void {
  const subs = STORES.map((s) =>
    (s.subscribe as (l: () => void) => () => void)(() => {
      version += 1;
      cb();
    }),
  );
  return () => subs.forEach((u) => u());
}

/** A number that changes whenever the menus may look different (for React re-renders). */
export function useMenuVersion(): number {
  return useSyncExternalStore(subscribeMenuEnv, () => version);
}
