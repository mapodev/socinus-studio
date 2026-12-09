/**
 * Development-only start parameters for visual checks without synthetic input:
 * `?lang=de&theme=dark&wordstudy=G2316[&dim=rendering][&compare=G2962]` sets language and theme and
 * opens a maximised word study; `open=<panel>[:<json params>]` (repeatable) opens panels with
 * `openPanel`. Ignored in production builds (`import.meta.env.DEV`).
 */
import type { ColorScheme } from '../theme/colors';
import type { UiLang } from './i18n';
import { useSettings } from './store';
import { getDockApi, openPanel } from './workspaceApi';

export interface DevStart {
  lang: UiLang | null;
  theme: ColorScheme | null;
  word: { testament: 'OT' | 'NT'; strong: number } | null;
  dim: string | null;
  compare: string | null;
  open: { kind: string; params: Record<string, unknown> }[];
}

function openOf(v: string): { kind: string; params: Record<string, unknown> } | null {
  const m = /^([a-z][a-z0-9-]*)(?::(\{.*\}))?$/s.exec(v);
  if (!m) return null;
  try {
    return { kind: m[1]!, params: m[2] ? (JSON.parse(m[2]) as Record<string, unknown>) : {} };
  } catch {
    return null;
  }
}

export function parseDevStart(search: string): DevStart {
  const p = new URLSearchParams(search);
  const lang = p.get('lang');
  const theme = p.get('theme');
  const m = /^([GH])(\d{1,5})$/i.exec(p.get('wordstudy') ?? '');
  return {
    lang: lang === 'de' || lang === 'en' || lang === 'pl' ? lang : null,
    theme: theme === 'light' || theme === 'dark' || theme === 'black' ? theme : null,
    word: m ? { testament: m[1]!.toUpperCase() === 'G' ? 'NT' : 'OT', strong: Number(m[2]) } : null,
    dim: p.get('dim'),
    compare: p.get('compare'),
    open: p.getAll('open').flatMap((v) => openOf(v) ?? []),
  };
}

/** Applies the parameters; the word study opens once the workspace is ready. */
export function applyDevStart(search: string): void {
  const start = parseDevStart(search);
  const settings = useSettings.getState();
  if (start.lang) settings.setUiLang(start.lang);
  if (start.theme) settings.setThemeMode(start.theme);
  const word = start.word;
  if (!word && start.open.length === 0) return;
  const open = (tries: number) => {
    const dock = getDockApi();
    if (!dock) {
      if (tries > 0) window.setTimeout(() => open(tries - 1), 200);
      return;
    }
    for (const o of start.open) openPanel(o.kind, o.params, { reuse: true });
    if (!word) return;
    const panel = dock.addPanel({
      id: `wordstudy-dev-${Date.now()}`,
      component: 'wordstudy',
      title: 'Word study',
      params: { group: null, testament: word.testament, strong: String(word.strong), devDim: start.dim, devCompare: start.compare },
    });
    panel.api.maximize();
  };
  open(50);
}
