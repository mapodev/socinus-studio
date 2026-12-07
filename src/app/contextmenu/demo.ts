/**
 * Test-only screenshot run (development builds): with `VITE_CTXMENU_DEMO=word,verse,chapter` the
 * first reader opens these menus one after another through the keyboard path (the same code as
 * Shift+F10), first in the light, then in the dark theme (`VITE_CTXMENU_DEMO_SCHEMES`), every
 * `VITE_CTXMENU_DEMO_GAP` ms. No input events are simulated.
 */
import { useSettings } from '../store';
import type { ColorScheme } from '../../theme/theme';

type Kind = 'word' | 'verse' | 'chapter';

let started = false;

export function runContextMenuDemo(_panelId: string, prepare: () => void, open: (kind: Kind) => void): void {
  const env = import.meta.env as Record<string, string | undefined>;
  const spec = env.VITE_CTXMENU_DEMO;
  if (!spec || started) return;
  started = true;
  const kinds = spec.split(',').filter((k): k is Kind => k === 'word' || k === 'verse' || k === 'chapter');
  const schemes = (env.VITE_CTXMENU_DEMO_SCHEMES ?? 'light,dark').split(',') as ColorScheme[];
  const gap = Number(env.VITE_CTXMENU_DEMO_GAP ?? 9000);
  const steps = schemes.flatMap((scheme) => kinds.map((kind) => ({ scheme, kind })));
  prepare();
  steps.forEach(({ scheme, kind }, i) => {
    window.setTimeout(() => useSettings.getState().setThemeMode(scheme), 4000 + i * gap);
    window.setTimeout(() => open(kind), 5500 + i * gap);
  });
}
