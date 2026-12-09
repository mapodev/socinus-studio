/** Alles-Suche als Quelle der Befehlspalette: Bibel (Standardausgabe), Werke, Lexikon. */
import { registerPaletteSource, type PaletteItem } from '../../app/CommandPalette';
import { api, inTauri } from '../../ipc/api';
import { useLinks, useSettings } from '../../app/store';
import { translate } from '../../app/i18n';
import { openPanel, openWork } from '../../app/workspaceApi';
import { parseQuery } from './query';
import { lexiconSuggestions } from './paletteLexicon';
import './texts';
import './saved/palette';

let latest = 0;
const bookNames = new Map<string, Map<number, string>>();

async function names(version: string): Promise<Map<number, string>> {
  let m = bookNames.get(version);
  if (!m) {
    const lang = useSettings.getState().uiLang;
    const books = await api.listBooks(version);
    m = new Map(books.map((b) => [b.book, b.nameLocal ?? (lang === 'de' ? b.nameDe : b.nameEn)]));
    bookNames.set(version, m);
  }
  return m;
}

const plain = (segs: { t: string }[]) => segs.map((s) => s.t).join('').replace(/\s+/g, ' ').trim();

registerPaletteSource(async (raw) => {
  const q = raw.trim();
  if (!inTauri() || q.length < 2) return [];
  const parsed = parseQuery(q);
  if (parsed.error) return [];
  const id = ++latest;
  await new Promise((r) => setTimeout(r, 180));
  if (id !== latest) return [];
  const { uiLang, defaultVersion } = useSettings.getState();
  const tr = (k: string, v?: Record<string, string | number>) => translate(uiLang, k, v);
  const res = await api.searchAll(defaultVersion, parsed.query, parsed.firstWord, 3, uiLang);
  if (id !== latest) return [];
  const bn = await names(defaultVersion);
  const items: PaletteItem[] = [];
  for (const h of res.bible.hits) {
    items.push({
      id: `sb-${h.canonId}`,
      label: `${bn.get(h.book) ?? h.book} ${h.chapter},${h.verse} – ${plain(h.segs).slice(0, 80)}`,
      hint: `${tr('palette.search.bible')} ${defaultVersion}`,
      run: () => {
        useLinks.getState().setPassage('A', { book: h.book, chapter: h.chapter, verse: h.verse });
        openPanel('reader', {}, { reuse: true });
      },
    });
  }
  for (const h of res.works.hits) {
    items.push({
      id: `sw-${h.blockId}-${h.kind}`,
      label: `${h.sectionTitle ?? h.workTitle} – ${plain(h.segs).slice(0, 70)}`,
      hint: tr('palette.search.works'),
      run: () => openWork(h.workId, h.blockId),
    });
  }
  // A typed passage keeps the lead: name matches only with a real headword prefix.
  for (const e of lexiconSuggestions(res.lexicon, q, uiLang)) {
    const sid = `${e.testament === 'OT' ? 'H' : 'G'}${e.number}`;
    items.push({
      id: `sl-${sid}`,
      label: `${sid} ${e.lemma ?? ''} ${e.gloss?.text ?? ''}`.trim(),
      hint: tr('palette.search.lexicon'),
      run: () => {
        useLinks.getState().setWord('A', { testament: e.testament, strong: e.number });
        openPanel('lexicon', {}, { reuse: true });
      },
    });
  }
  items.push({
    id: 'sall',
    label: tr('palette.search.all', { q }),
    hint: tr('panel.search'),
    run: () => openPanel('search', { query: q }, { reuse: true }),
  });
  return items;
});
