/**
 * One-box entries "Ask: …" (answer card) and "Search by meaning: …" (search tab Meaning).
 * Registered lazily: the palette module imports the panel registry, which imports this panel.
 */
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { PaletteItem } from '../../app/CommandPalette';
import { openPanel } from '../../app/workspaceApi';
import { parseAsk } from './ask';
import './texts';
import { registerPaletteSource } from '../../app/palette/sources';

export function askItems(query: string): PaletteItem[] {
  const q = query.trim();
  if (q.length < 3) return [];
  const lang = useSettings.getState().uiLang;
  const tr = (k: string, v?: Record<string, string | number>) => translate(lang, k, v);
  const items: PaletteItem[] = [];
  const ask = parseAsk(q);
  if (ask) {
    items.push({
      id: 'ask',
      label: tr('palette.ask', { q: ask.question }),
      hint: tr('panel.answer'),
      section: 'command',
      // A typed keyword wins; a question-like input comes right after passages and commands.
      fixedScore: ask.explicit ? 2100 : 1500,
      // The one box asks the whole library (a reused panel drops its scope).
      run: () => openPanel('answer', { question: ask.question, scope: null, scopeLabel: null, nav: Date.now() }, { reuse: true }),
    });
  }
  if (!ask?.explicit && !/\d/.test(q)) {
    items.push({
      id: 'meaning',
      label: tr('palette.meaning', { q }),
      hint: tr('panel.search'),
      section: 'search',
      fixedScore: 600,
      run: () => openPanel('search', { tab: 'meaning', query: q, like: null }, { reuse: true }),
    });
  }
  return items;
}

registerPaletteSource(askItems);
