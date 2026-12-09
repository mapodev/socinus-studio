/**
 * Opening a context menu: resolve the contributions for the target, then show them natively
 * (Tauri) or as the HTML fallback. Keyboard: Shift+F10 and the context-menu key.
 */
import { inTauri } from '../../ipc/api';
import { errorText } from '../userData';
import { translate } from '../i18n';
import { useSettings } from '../store';
import { popupHtml } from './HtmlMenu';
import { popupNative } from './native';
import { resolveMenu } from './registry';
import type { MenuNode, Target } from './types';
import './hooks';

export interface OpenOptions {
  /** Client coordinates of the pointer, or of the element for keyboard-opened menus. */
  x: number;
  y: number;
  /** Opened from the keyboard: the native menu is placed at `x/y` instead of at the pointer. */
  keyboard?: boolean;
  /** Where errors of an entry are reported (default: the reader toast of the target, else the console). */
  onError?: (message: string) => void;
}

/** Shift+F10 or the context-menu key (Windows/Linux keyboards). */
export function isContextMenuKey(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
}

let forceHtml = false;

/** Tests and the browser preview use the HTML menu. */
export function setHtmlMenus(on: boolean): void {
  forceHtml = on;
}

let openCount = 0;

/** Opens the context menu of a target; resolves when it is shown. Returns false if it has no entries. */
export async function openContextMenu(target: Target, opts: OpenOptions): Promise<boolean> {
  const lang = useSettings.getState().uiLang;
  const report = (e: unknown) => {
    const text = errorText(e, (k, v) => translate(lang, k, v));
    if (opts.onError) opts.onError(text);
    else if ('host' in target && target.host) target.host.message(text, true);
    else console.error('context menu', e);
  };
  openCount += 1;
  const mine = openCount;
  const nodes = await resolveMenu(target, lang);
  // A newer right-click while this one was resolving wins.
  if (mine !== openCount || nodes.length === 0) return false;
  const run = (n: Extract<MenuNode, { type: 'item' }>) => {
    try {
      void Promise.resolve(n.run?.()).catch(report);
    } catch (e) {
      report(e);
    }
  };
  await popupMenu(nodes, run, opts);
  return true;
}

/** Shows ready-made entries (e.g. the reader's recent positions) natively or as the HTML menu. */
export async function popupMenu(nodes: readonly MenuNode[], run: (n: Extract<MenuNode, { type: 'item' }>) => void, opts: Pick<OpenOptions, 'x' | 'y' | 'keyboard'>): Promise<void> {
  if (inTauri() && !forceHtml) {
    try {
      await popupNative(nodes, run, opts.keyboard ? { x: opts.x, y: opts.y } : undefined);
      return;
    } catch (e) {
      console.warn('native context menu failed, using the HTML menu', e);
    }
  }
  popupHtml(nodes, run, { x: opts.x, y: opts.y });
}
