/**
 * Glue between the menus and the rest of the shell: the macOS menu bar (updated by Rust from
 * `menu.json` whenever language or state change, only what differs; events routed back to
 * actions) and the menu context taken from the dock (active panel, panel count).
 */
import type { DockviewApi } from 'dockview-react';
import { inTauri, listenMenu, menuUpdate } from '../../ipc/api';
import { bumpMenuData, startMenuData } from './dynamic';
import { menuEnv, subscribeMenuEnv } from './env';
import { installMenuActions, runNativeMenuId } from './menuActions';
import { nativeState } from './state';
import { useMenuContext } from './state';

/** Keeps the native macOS menu in step with language and state. Returns the cleanup. */
export function connectNativeMenu(): () => void {
  installMenuActions();
  const stopData = startMenuData();
  if (!inTauri() || menuEnv().plat !== 'mac') return stopData;
  let unlisten: (() => void) | null = null;
  let alive = true;
  void listenMenu((id) => runNativeMenuId(id)).then((u) => {
    if (alive) unlisten = u;
    else u();
  });
  let sent = '';
  let timer: number | undefined;
  const push = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const { lang, env } = menuEnv();
      const state = nativeState(lang, env);
      const json = JSON.stringify(state);
      if (json === sent) return;
      sent = json;
      void menuUpdate(state).catch((e: unknown) => console.error('menu_update', e));
    }, 80);
  };
  push();
  const unsub = subscribeMenuEnv(push);
  return () => {
    alive = false;
    window.clearTimeout(timer);
    unlisten?.();
    unsub();
    stopData();
  };
}

/** Publishes the dock's active panel and panel count to the menu context. */
export function connectDockContext(api: DockviewApi): () => void {
  let params: { dispose: () => void } | null = null;
  const publish = () => {
    const p = api.activePanel;
    const kind = p?.api.component ?? null;
    // Document panels keep the open document in their parameters (`documentId`).
    const docOpen = kind != null && DOC_PANELS.has(kind) && p?.params?.documentId != null;
    useMenuContext.getState().patch({ activeKind: kind, panelCount: api.panels.length, docOpen });
    bumpMenuData();
  };
  const sync = () => {
    params?.dispose();
    params = api.activePanel?.api.onDidParametersChange(publish) ?? null;
    publish();
  };
  sync();
  const subs = [api.onDidActivePanelChange(sync), api.onDidAddPanel(sync), api.onDidRemovePanel(sync), api.onDidLayoutFromJSON(sync)];
  return () => {
    params?.dispose();
    subs.forEach((s) => s.dispose());
  };
}

const DOC_PANELS = new Set(['notes', 'study', 'sermon']);
