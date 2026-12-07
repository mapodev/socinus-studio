/**
 * Built-in items of the one box: passages and Strong numbers, commands with arguments
 * ("share John 3:16"), every panel and every registered action. Synchronous, so the box reacts
 * on each key stroke; async sources (search hits) are merged in `usePaletteItems`.
 */
import { canonId, formatReference, parseQuery, type Ref } from '../../core/bibleref';
import { PANELS } from '../../panels/registry';
import { formatKeys, listActions, newNote, newSlideDeck, openAtPassage, runAction, sharePassage } from '../actions';
import { translate, type UiLang } from '../i18n';
import { useLinks, useSettings } from '../store';
import { openPanel } from '../workspaceApi';
import { parseIntent } from './intents';
import type { PaletteItem } from './sources';
import '../texts';

/** Words that find a panel in any UI language. */
const PANEL_KEYWORDS: Record<string, string> = {
  home: 'home start startseite strona',
  reader: 'bible bibel biblia read lesen czytaj text',
  lexicon: 'lexicon lexikon leksykon strong dictionary wörterbuch',
  search: 'search suche szukaj find concordance konkordanz',
  share: 'share teilen udostępnij image card bild karte',
  library: 'library bibliothek biblioteka works werke dzieła books bücher',
  work: 'work werk dzieło book buch read',
  guide: 'passage guide stellenführer przewodnik exegesis exegese',
  notes: 'notes notizen notatki documents dokumente',
  collections: 'verse lists verslisten listy wersetów collections sammlungen',
  crossrefs: 'cross references querverweise odsyłacze tsk',
  compare: 'compare vergleich porównanie versions ausgaben',
  slides: 'slides folien slajdy presentation präsentation prezentacja',
  wordstudy: 'word study wortstudie studium słowa strong greek hebrew griechisch hebräisch',
};

function refLabel(ref: Ref, lang: UiLang): string {
  const l = lang === 'en' ? 'en' : 'de';
  if (ref.verseFrom == null) {
    const last = ref.chapterTo ?? ref.chapter;
    const from = canonId({ book: ref.book, chapter: ref.chapter, verse: 0 });
    const to = canonId({ book: ref.book, chapter: last, verse: 999 });
    return formatReference(from, to, l, 'long');
  }
  return formatReference(ref.canonFrom, ref.canonTo, l, 'long');
}

function parseRef(text: string, lang: UiLang): Ref | null {
  if (!text.trim()) return null;
  return parseQuery(text, lang === 'en' ? 'en' : 'de', { allowTrailingText: false });
}

/** Group-A passage as a Ref (for commands typed without an argument). */
function currentRef(): Ref {
  const p = useLinks.getState().passage.A;
  const from = canonId({ book: p.book, chapter: p.chapter, verse: p.verse ?? 0 });
  const to = canonId({ book: p.book, chapter: p.chapter, verse: p.verse != null ? (p.verseTo ?? p.verse) : 999 });
  return { raw: '', start: 0, end: 0, book: p.book, chapter: p.chapter, verseFrom: p.verse, verseTo: p.verseTo, canonFrom: from, canonTo: to } as Ref;
}

/** Items for passages, Strong numbers and commands with an argument (fixed scores, always kept). */
export function dynamicItems(query: string, lang: UiLang): PaletteItem[] {
  const tr = (k: string, v?: Record<string, string | number>) => translate(lang, k, v);
  const q = query.trim();
  const items: PaletteItem[] = [];
  if (!q) return items;

  const intent = parseIntent(q);
  if (intent) {
    const ref = intent.kind === 'search' || intent.kind === 'study' ? null : parseRef(intent.rest, lang);
    const target = ref ?? (intent.rest ? null : currentRef());
    const label = target ? refLabel(target, lang) : '';
    switch (intent.kind) {
      case 'search':
        if (intent.rest) {
          items.push({ id: 'intent-search', label: tr('intent.search', { q: intent.rest }), hint: tr('panel.search'), section: 'command', fixedScore: 2000, run: () => openPanel('search', { query: intent.rest }, { reuse: true }) });
        }
        break;
      case 'deck':
        if (target || !intent.rest) {
          const text = ref ? intent.rest : intent.rest || '';
          items.push({
            id: 'intent-deck',
            label: text ? tr('intent.deck', { ref: label }) : tr('action.newDeck'),
            hint: tr('panel.slides'),
            section: 'command',
            fixedScore: 2000,
            run: () => void newSlideDeck(text),
          });
        }
        break;
      case 'share':
        if (target) {
          // A share card holds verses: a whole chapter shares its first verse.
          const verse = target.verseFrom != null ? target : { ...target, verseFrom: 1, verseTo: undefined, chapterTo: undefined, canonFrom: target.canonFrom - (target.canonFrom % 1000) + 1, canonTo: target.canonFrom - (target.canonFrom % 1000) + 1 };
          items.push({ id: 'intent-share', label: tr('intent.share', { ref: refLabel(verse, lang) }), hint: tr('panel.share'), section: 'command', fixedScore: 2000, run: () => sharePassage(verse) });
        }
        break;
      case 'guide':
        if (target) items.push({ id: 'intent-guide', label: tr('intent.guide', { ref: label }), hint: tr('panel.guide'), section: 'command', fixedScore: 2000, run: () => openAtPassage('guide', target) });
        break;
      case 'compare':
        if (target) items.push({ id: 'intent-compare', label: tr('intent.compare', { ref: label }), hint: tr('panel.compare'), section: 'command', fixedScore: 2000, run: () => openAtPassage('compare', target) });
        break;
      case 'note':
        if (ref || !intent.rest) {
          items.push({
            id: 'intent-note',
            label: ref ? tr('intent.note', { ref: label }) : tr('action.newNote'),
            hint: tr('panel.notes'),
            section: 'command',
            fixedScore: 2000,
            run: () => void newNote(ref),
          });
        }
        break;
      case 'study': {
        const m = /^([GHgh])\s?(\d{1,5})$/.exec(intent.rest);
        if (m) {
          const testament = m[1]!.toUpperCase() === 'H' ? 'OT' : 'NT';
          const strong = Number(m[2]);
          items.push({
            id: 'intent-study',
            label: tr('intent.study', { w: `${m[1]!.toUpperCase()}${strong}` }),
            hint: tr('panel.wordstudy'),
            section: 'command',
            fixedScore: 2000,
            run: () => {
              useLinks.getState().setWord('A', { testament, strong });
              openPanel('wordstudy', {}, { reuse: true });
            },
          });
        }
        break;
      }
    }
  }

  const ref = parseRef(q, lang);
  if (ref) {
    items.push({
      id: 'ref',
      label: refLabel(ref, lang),
      hint: tr('palette.go'),
      section: 'go',
      fixedScore: 1900,
      run: () => openAtPassage('reader', ref),
    });
    items.push({ id: 'ref-guide', label: tr('intent.guide', { ref: refLabel(ref, lang) }), hint: tr('panel.guide'), section: 'go', fixedScore: 1100, run: () => openAtPassage('guide', ref) });
  }

  const strong = /^([GHgh])\s?(\d{1,5})$/.exec(q);
  if (strong) {
    const testament = strong[1]!.toUpperCase() === 'H' ? 'OT' : 'NT';
    const number = Number(strong[2]);
    const sid = `${strong[1]!.toUpperCase()}${number}`;
    const focus = () => useLinks.getState().setWord('A', { testament, strong: number });
    items.push({ id: 'strong', label: sid, hint: tr('panel.lexicon'), section: 'go', fixedScore: 1900, run: () => { focus(); openPanel('lexicon', {}, { reuse: true }); } });
    items.push({ id: 'strong-study', label: tr('intent.study', { w: sid }), hint: tr('panel.wordstudy'), section: 'go', fixedScore: 1850, run: () => { focus(); openPanel('wordstudy', {}, { reuse: true }); } });
  }
  return items;
}

/** Every panel and visible action, matched by the fuzzy ranking. */
export function staticItems(lang: UiLang): PaletteItem[] {
  const tr = (k: string) => translate(lang, k);
  const open = tr('palette.open');
  const panels: PaletteItem[] = PANELS.map((p) => ({
    id: `open-${p.id}`,
    label: tr(p.titleKey),
    hint: open,
    keywords: PANEL_KEYWORDS[p.id],
    section: 'panel',
    run: () => openPanel(p.id, {}, { reuse: p.id === 'home' || p.id === 'search' || p.id === 'library' }),
  }));
  const { scheme, uiLang } = useSettings.getState();
  const actions: PaletteItem[] = listActions()
    .filter(([id, def]) => !def.hidden && id !== `theme-${scheme}` && id !== `lang-${uiLang}`)
    .map(([id, def]) => ({
      id: `action-${id}`,
      label: tr(def.labelKey),
      keywords: def.keywords,
      shortcut: def.keys ? formatKeys(def.keys) : undefined,
      section: id.startsWith('theme-') || id.startsWith('lang-') || id.startsWith('toggle-') || id.startsWith('font-') ? 'setting' : 'command',
      run: () => runAction(id),
    }));
  return [...panels, ...actions];
}
