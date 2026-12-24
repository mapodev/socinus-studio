/**
 * One-box results (FEATURES L13): persons and places of persons & history. A person opens its
 * life picture, a place the map at that place. Registered by `src/app/palette/featureSources.ts`,
 * which loads this module on the first query (topic paths: `src/panels/topics/palette.ts`).
 */
import { translate, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import type { PaletteItem } from '../../app/palette/sources';
import { PERSONS, PLACES, lifeSpan, nameMatch, personNames, placeNames } from './history';

export function historyItems(query: string, lang: UiLang): PaletteItem[] {
  const tr = (k: string) => translate(lang, k);
  const scored: { item: PaletteItem; score: number }[] = [];
  for (const p of PERSONS) {
    const m = nameMatch(query, personNames(p));
    if (m === 0) continue;
    scored.push({
      score: 700 + m * 20,
      item: {
        id: `person-${p.id}`,
        label: `${p.name[lang]} (${lifeSpan(p, lang)})`,
        hint: tr('palette.person'),
        keywords: personNames(p).join(' '),
        run: () => openPanel('persons', { personId: p.id, placeId: null }, { reuse: true }),
      },
    });
  }
  for (const pl of PLACES) {
    const m = nameMatch(query, placeNames(pl));
    if (m === 0) continue;
    scored.push({
      score: 660 + m * 20,
      item: {
        id: `place-${pl.id}`,
        label: pl.name[lang],
        hint: tr('palette.place'),
        keywords: placeNames(pl).join(' '),
        run: () => openPanel('persons', { personId: null, view: 'map', placeId: pl.id }, { reuse: true }),
      },
    });
  }
  return scored.sort((a, b) => b.score - a.score).map(({ item, score }) => ({ ...item, fixedScore: score }));
}

export default (q: string) => historyItems(q, useSettings.getState().uiLang);
