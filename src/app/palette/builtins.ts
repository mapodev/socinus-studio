/**
 * Built-in items of the one box: passages and Strong numbers, commands with arguments
 * ("share John 3:16"), every panel and every registered action. Synchronous, so the box reacts
 * on each key stroke; async sources (search hits) are merged in `usePaletteItems`.
 */
import { canonId, formatReference, type Ref } from '../../core/bibleref';
import { interpretQuery, parseReferenceHits, type QueryHit } from '../../core/bibleref/query';
import { PERICOPES } from '../../core/bibleref/pericopes';
import { PANELS } from '../../panels/registry';
import { formatKeys, listActions, newNote, newSlideDeck, openAtPassage, runAction, sharePassage } from '../actions';
import { translate, UI_LANGS, type UiLang } from '../i18n';
import { useLinks, useSettings } from '../store';
import { openPanel } from '../workspaceApi';
import { parseIntent } from './intents';
import { parsePassages } from '../copyverses/passages';
import { openCopyVerses } from '../copyverses/store';
import '../copyverses/texts';
import { isDeepLink, openLinkText } from '../deeplinks';
import { listSaved } from '../layouts';
import { runDynamic } from '../menu/dynamic';
import { menuEnv } from '../menu/env';
import type { Plat } from '../menu/model';
import type { MenuEnv } from '../menu/state';
import { useUi, type SettingsTab } from '../ui';
import { actionKeywords, entriesByAction, entryAvailable, menuKeywords, menuOnlyItems, menuPath } from './menuItems';
import type { PaletteItem } from './sources';
import '../texts';
import './texts';

/** Words that find a panel in any UI language. */
const PANEL_KEYWORDS: Record<string, string> = {
  home: 'home start startseite strona',
  shortcuts: 'keyboard shortcuts tastenkürzel skróty klawiszowe keys menu',
  reader: 'bible bibel biblia read lesen czytaj text',
  lexicon: 'lexicon lexikon leksykon strong dictionary wörterbuch',
  search: 'search suche szukaj find concordance konkordanz',
  share: 'share teilen udostępnij image card bild karte',
  library: 'library bibliothek biblioteka works werke dzieła books bücher',
  mybooks: 'my books eigene bücher moje książki personal books persönliche bücher own documents word docx odt markdown compile',
  work: 'work werk dzieło book buch read',
  guide: 'passage guide stellenführer przewodnik exegesis exegese',
  notes: 'notes notizen notatki documents dokumente',
  collections: 'verse lists verslisten listy wersetów collections sammlungen',
  crossrefs: 'cross references querverweise odsyłacze tsk',
  compare: 'compare vergleich porównanie versions ausgaben',
  slides: 'slides folien slajdy presentation präsentation prezentacja',
  wordstudy: 'word study wortstudie studium słowa strong greek hebrew griechisch hebräisch',
  entity: 'look up nachschlagen hasło factbook author autor book page buchseite work page werkseite',
  explore: 'explore überblick przegląd books explorer bücher intertext arcs bögen visual chart diagramm',
  plans: 'reading plans lesepläne leseplan plany czytania bible in a year bibel in einem jahr',
  progress: 'reading progress lesefortschritt postęp czytania coverage abdeckung pokrycie read chapters gelesene kapitel przeczytane rozdziały streak serie heatmap',
  topics: 'topic paths themenpfade ścieżki tematyczne themen topics trinity trinität',
  persons: 'persons personen osoby history geschichte historia timeline zeitleiste map karte mapa socinians sozinianer',
  dossier: 'dispute dossiers streitstellen streitfragen miejsca sporne spory trinity trinität trójca apologetics apologetik',
  drill: 'objection trainer einwand trainer trening zarzutów drill practise üben ćwicz flashcards karteikarten apologetics',
  rebuttal: 'rebuttal builder antwort baukasten kreator odpowiedzi response proof texts belegstellen verse list stellenliste',
  bookmarks: 'bookmarks lesezeichen zakładki favourites favoriten categories kategorien kategorie recently visited zuletzt besucht ostatnio odwiedzone',
  prayer: 'prayer list gebetsliste lista modlitewna gebet pray beten modlitwa intercession fürbitte anliegen requests pray today heute beten',
  highlights: 'highlights markierungen zakreślenia colours farben kolory marked markiert underline unterstrichen categories kategorien',
  history: 'verlauf history historia undo rückgängig cofnij redo wiederholen ponów',
  memory: 'memorize memorise memory verses auswendiglernen lernverse nauka na pamięć wersety scripture memory flashcards spaced repetition',
  bookbuilder: 'book builder buch baukasten kreator książki own book eigenes buch moja książka compose zusammenstellen pdf print drucken',
  refaudit: 'reference auditor stellenprüfung bibelstellen prüfen manuskript manuscript kontrola odnośników scripture index register indeks proofread korrektur',
};

function refLabel(ref: Ref, lang: UiLang): string {
  const l = lang;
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
  return parseReferenceHits(text, lang)[0]?.ref ?? null;
}

/** Label of a hit: the reference, or "Name · reference" for a passage found by name. */
function hitLabel(hit: QueryHit, lang: UiLang): string {
  const base = refLabel(hit.ref, lang);
  if (hit.kind === 'pericope') return `${PERICOPES[hit.pericope!]!.names[lang][0]} · ${base}`;
  if (hit.spans.length > 1) {
    // A list such as Mt 5,3.5.7: the chapter label, then each span's verses.
    const en = lang === 'en';
    const chapter = refLabel({ ...hit.ref, verseFrom: undefined, chapterTo: undefined }, lang);
    const verse = (id: number) => id % 1000;
    const parts = hit.spans.map((x) => (x.from === x.to ? `${verse(x.from)}` : `${verse(x.from)}-${verse(x.to)}`));
    return `${chapter}${en ? ':' : ','}${parts.join(en ? ',' : '.')}`;
  }
  return base;
}

/** Group-A passage as a Ref (for commands typed without an argument). */
function currentRef(): Ref {
  const p = useLinks.getState().passage.A;
  const from = canonId({ book: p.book, chapter: p.chapter, verse: p.verse ?? 0 });
  const to = canonId({ book: p.book, chapter: p.chapter, verse: p.verse != null ? (p.verseTo ?? p.verse) : 999 });
  return { raw: '', start: 0, end: 0, book: p.book, chapter: p.chapter, verseFrom: p.verse, verseTo: p.verseTo, canonFrom: from, canonTo: to } as Ref;
}

/** Opens the word study of a Strong number in its report view (`report`: a time stamp the panel reacts to). */
function openReport(testament: 'OT' | 'NT', strong: number): void {
  useLinks.getState().setWord('A', { testament, strong });
  openPanel('wordstudy', { report: Date.now() }, { reuse: true });
}

/** Items for passages, Strong numbers and commands with an argument (fixed scores, always kept). */
export function dynamicItems(query: string, lang: UiLang): PaletteItem[] {
  const tr = (k: string, v?: Record<string, string | number>) => translate(lang, k, v);
  const q = query.trim();
  const items: PaletteItem[] = [];
  if (!q) return items;
  // A pasted socinusstudio:// link (N45).
  if (isDeepLink(q)) {
    items.push({ id: 'deeplink', label: tr('link.open'), hint: q.length > 60 ? `${q.slice(0, 60)}…` : q, section: 'go', fixedScore: 2100, run: () => void openLinkText(q) });
    return items;
  }

  const intent = parseIntent(q);
  if (intent) {
    const ref = intent.kind === 'search' || intent.kind === 'study' || intent.kind === 'report' ? null : parseRef(intent.rest, lang);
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
      case 'copy':
        if (!intent.rest || parsePassages(intent.rest, lang).ranges.length > 0) {
          const passage = intent.rest || label;
          items.push({ id: 'intent-copy', label: tr('intent.copy', { ref: passage }), hint: tr('menu.copy-verses'), section: 'command', fixedScore: 2000, run: () => openCopyVerses({ passage }) });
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
      case 'report': {
        // The one-click word-study report (CW2): the word study opens straight in its report view.
        const m = /^([GHgh])\s?(\d{1,5})$/.exec(intent.rest);
        if (m) {
          const testament = m[1]!.toUpperCase() === 'H' ? 'OT' : 'NT';
          const strong = Number(m[2]);
          items.push({
            id: 'intent-report',
            label: tr('intent.report', { w: `${m[1]!.toUpperCase()}${strong}` }),
            hint: tr('panel.wordstudy'),
            section: 'command',
            fixedScore: 2000,
            run: () => openReport(testament, strong),
          });
        }
        break;
      }
    }
  }

  const hits = interpretQuery(q, lang);
  hits.forEach((hit: QueryHit, i) => {
    const label = hitLabel(hit, lang);
    const base = hit.kind === 'pericope' ? `pericope-${hit.pericope}` : `ref${i === 0 ? '' : `-${i}`}`;
    items.push({
      id: base,
      label,
      hint: tr('palette.go'),
      section: 'go',
      fixedScore: hit.kind === 'pericope' ? 1800 - i : 1900 - i,
      run: () => openAtPassage('reader', hit.ref),
    });
    // The guide offer follows the best hit only.
    if (i === 0) items.push({ id: `${base}-guide`, label: tr('intent.guide', { ref: refLabel(hit.ref, lang) }), hint: tr('panel.guide'), section: 'go', fixedScore: 1100, run: () => openAtPassage('guide', hit.ref) });
  });

  const strong = /^([GHgh])\s?(\d{1,5})$/.exec(q);
  if (strong) {
    const testament = strong[1]!.toUpperCase() === 'H' ? 'OT' : 'NT';
    const number = Number(strong[2]);
    const sid = `${strong[1]!.toUpperCase()}${number}`;
    const focus = () => useLinks.getState().setWord('A', { testament, strong: number });
    items.push({ id: 'strong', label: sid, hint: tr('panel.lexicon'), section: 'go', fixedScore: 1900, run: () => { focus(); openPanel('lexicon', {}, { reuse: true }); } });
    items.push({ id: 'strong-study', label: tr('intent.study', { w: sid }), hint: tr('panel.wordstudy'), section: 'go', fixedScore: 1850, run: () => { focus(); openPanel('wordstudy', {}, { reuse: true }); } });
    items.push({ id: 'strong-report', label: tr('intent.report', { w: sid }), hint: tr('panel.wordstudy'), section: 'go', fixedScore: 1840, run: () => openReport(testament, number) });
  }
  return items;
}

/** Pages of the settings dialog, each reachable by name (PLAN-1.0.0 §4.2 PT1); a new tab fails type-checking here. */
const SETTINGS_PAGE_SET = { general: true, reader: true, shortcuts: true, sync: true, ai: true, news: true, about: true } satisfies Record<SettingsTab, true>;
export const SETTINGS_PAGES = Object.keys(SETTINGS_PAGE_SET) as SettingsTab[];

/**
 * Every panel, every visible action and every menu command (menu parity, `menuItems.ts`), the
 * settings pages and the saved layouts, matched by the fuzzy ranking. An action with a menu entry
 * shows only while that entry is enabled and carries its menu path as hint.
 */
export function staticItems(lang: UiLang, env?: MenuEnv, plat?: Plat): PaletteItem[] {
  const tr = (k: string, v?: Record<string, string | number>) => translate(lang, k, v);
  const live = env && plat ? null : menuEnv();
  // The box's own input has the focus, which would count as typing in a field (Undo/Redo always
  // enabled): the box offers them only when the app has something to undo or redo.
  const given = env ?? live!.env;
  const menu: MenuEnv = { ...given, ctx: { ...given.ctx, editing: false } };
  const platform = plat ?? live!.plat;
  const byAction = entriesByAction(platform);
  const open = tr('palette.open');
  const panels: PaletteItem[] = PANELS.map((p) => {
    const entries = byAction.get(`panel-${p.id}`) ?? [];
    return {
      id: `open-${p.id}`,
      label: tr(p.titleKey),
      hint: open,
      // Its name in every UI language, as actions have (a template of the same name must not outrank it).
      keywords: [PANEL_KEYWORDS[p.id] ?? '', ...UI_LANGS.map((l) => translate(l, p.titleKey)), ...entries.map(menuKeywords)].filter(Boolean).join('\n') || undefined,
      section: 'panel' as const,
      run: () => openPanel(p.id, {}, { reuse: p.id === 'home' || p.id === 'search' || p.id === 'library' }),
    };
  });
  const { themeMode, uiLang } = useSettings.getState();
  const actions: PaletteItem[] = listActions()
    .filter(([id, def]) => !def.hidden && id !== `theme-${themeMode}` && id !== `lang-${uiLang}`)
    .flatMap(([id, def]) => {
      const entries = byAction.get(id) ?? [];
      const entry = entries[0];
      if (entry && !entryAvailable(entry, menu)) return [];
      return [
        {
          id: `action-${id}`,
          label: tr(def.labelKey),
          hint: entry ? menuPath(entry, lang) : undefined,
          keywords: actionKeywords(def.keywords, entries, def.labelKey),
          shortcut: def.keys ? formatKeys(def.keys) : undefined,
          section: id.startsWith('theme-') || id.startsWith('lang-') || id.startsWith('toggle-') || id.startsWith('font-') ? ('setting' as const) : ('command' as const),
          run: () => runAction(id),
        },
      ];
    });
  const settings: PaletteItem[] = SETTINGS_PAGES.map((tab) => ({
    id: `settings-${tab}`,
    label: tr(`palette.settings.${tab}`),
    keywords: UI_LANGS.map((l) => translate(l, `palette.settings.${tab}`)).join('\n'),
    section: 'setting',
    run: () => useUi.getState().openSettings(tab),
  }));
  const layouts: PaletteItem[] = listSaved().map((l) => ({
    // Encoded: a "@" in the name would read as the query mark of a recent item.
    id: `layout-saved-${encodeURIComponent(l.name)}`,
    label: l.name,
    hint: tr('palette.layout'),
    keywords: `layout template vorlage szablon ${UI_LANGS.map((x) => translate(x, 'palette.layout')).join(' ')}`,
    section: 'command',
    run: () => runDynamic(`layout:${l.name}`),
  }));
  return [...panels, ...actions, ...menuOnlyItems(lang, platform, menu), ...settings, ...layouts];
}
