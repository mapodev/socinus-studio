/**
 * Entry points of the Copy Bible Verses dialog: the Edit menu action (`copy-verses`, ⌥⌘C) and the
 * context menu items (verse "Copy as…" submenu, chapter copy group). The dialog opens prefilled
 * with the clicked verses and their edition. Imported once by `MenuDialogs`.
 */
import { verseReference } from '../../core/cite/styles';
import { registerAction } from '../actions';
import { contribute } from '../contextmenu/registry';
import type { UiLang } from '../i18n';
import { useLinks, useSettings } from '../store';
import { openCopyVerses } from './store';
import { useCopyVersesPrefs } from './templates';
import './texts';

/** Reference text of canon ids for the passage field: consecutive ids form one range ("Joh 3,16–18; Joh 3,20"). */
export function passageTextOf(canonIds: readonly number[], lang: UiLang): string {
  const ids = [...new Set(canonIds)].sort((a, b) => a - b);
  const spans: [number, number][] = [];
  for (const id of ids) {
    const last = spans.at(-1);
    if (last && id === last[1] + 1) last[1] = id;
    else spans.push([id, id]);
  }
  return spans.map(([a, b]) => verseReference(a, b, lang)).join('; ');
}

const uiLang = () => useSettings.getState().uiLang;

/** The passage of link group A for the field ("Röm 8,28" or the whole chapter "Röm 8"). */
export function groupPassageText(lang: UiLang): string {
  const p = useLinks.getState().passage.A;
  const base = p.book * 1_000_000 + p.chapter * 1_000;
  const [from, to] = p.verse != null ? [base + p.verse, base + (p.verseTo ?? p.verse)] : [base, base + 999];
  return verseReference(from, to, lang);
}

registerAction('copy-verses', {
  labelKey: 'menu.copy-verses',
  keywords: 'copy bible verses bibelverse kopieren kopiuj wersety template vorlage szablon',
  // An empty passage field starts with the passage of link group A.
  run: () => openCopyVerses(useCopyVersesPrefs.getState().passage.trim() ? {} : { passage: groupPassageText(uiLang()) }),
});

contribute({
  id: 'verse.copyVerses',
  kinds: ['verse', 'verses'],
  parent: 'verse.citeAs',
  order: 0,
  label: 'copyverses.ctx',
  run: (t) => openCopyVerses({ passage: passageTextOf(t.canonIds, uiLang()), edition: t.version }),
});

contribute({
  id: 'chapter.copyVerses',
  kinds: ['chapter'],
  group: 'copy',
  order: 25,
  label: 'copyverses.ctx',
  run: (t) => {
    // Verse 0 … 999 formats as the whole chapter ("Joh 3").
    const base = t.book * 1_000_000 + t.chapter * 1_000;
    openCopyVerses({ passage: verseReference(base, base + 999, uiLang()), edition: t.version });
  },
});
