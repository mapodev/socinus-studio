/**
 * Dispute dossiers in the one box (PLAN-1.0.0 §4.2 PT1): a dossier by its title, its passage label
 * or its question, in the UI language first, then in the other two. Index texts only
 * (`src-tauri/data/dossiers.json`): no full text, so no dossier read is charged.
 */
import { translate, UI_LANGS, type UiLang } from '../../app/i18n';
import type { PaletteItem } from '../../app/palette/sources';
import { useSettings } from '../../app/store';
import { openDossier } from '../../app/workspaceApi';
import { dossierById, findDossiers } from '../slides/dossiers';
import '../../app/palette/texts';

const LIMIT = 5;

export function dossierItems(raw: string, lang: UiLang): PaletteItem[] {
  const q = raw.trim();
  if (q.length < 3) return [];
  const seen = new Set<string>();
  const items: PaletteItem[] = [];
  for (const l of [lang, ...UI_LANGS.filter((x) => x !== lang)]) {
    for (const [n, d] of findDossiers(q, l, LIMIT).entries()) {
      if (seen.has(d.id) || items.length >= LIMIT) continue;
      seen.add(d.id);
      const shown = l === lang ? d : (dossierById(d.id, lang) ?? d);
      items.push({
        id: `dossier-${d.id}`,
        label: `${shown.title} · ${shown.label}`,
        hint: translate(lang, 'palette.dossier'),
        section: 'go',
        fixedScore: (l === lang ? 760 : 700) - n,
        run: () => openDossier(d.id),
      });
    }
  }
  return items;
}

export default (q: string) => dossierItems(q, useSettings.getState().uiLang);
