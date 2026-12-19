/**
 * Labels of run-sheet entries (package S3): the run sheet's rows, the bridge state for the
 * workspace windows (`publish.ts`) and the session log. Plain text from the entry's own fields,
 * rendered as text only (never HTML); a quote's label is "author, work", never its text.
 */
import { addTexts } from '../../app/i18n';
import type { RunItem } from '../scene/model';
import { passageLabel, rangesOfPairs } from '../verses';

/** Translates a text key. */
export type T = (key: string, vars?: Record<string, string | number>) => string;

addTexts({
  de: {
    'live.kind.card': 'Karte',
    'live.content.kind.point': 'Punkt',
    'live.content.kind.outline': 'Gliederung',
    'live.content.kind.text': 'Text',
    'live.content.kind.quote': 'Zitat',
    'live.content.kind.word': 'Wortstudie',
    'live.content.kind.compare': 'Vergleich',
    'live.content.kind.person': 'Person',
    'live.content.kind.timeline': 'Zeitleiste',
    'live.content.kind.picture': 'Bild',
    'live.content.kind.dossier': 'Streitstelle',
    'live.content.kind.plan': 'Leseplan',
    'live.content.kind.slide': 'Folie',
    'live.content.slideN': 'Folie {n}',
    'live.content.planDay': '{plan}, Tag {day}',
  },
  en: {
    'live.kind.card': 'Card',
    'live.content.kind.point': 'Point',
    'live.content.kind.outline': 'Outline',
    'live.content.kind.text': 'Text',
    'live.content.kind.quote': 'Quote',
    'live.content.kind.word': 'Word study',
    'live.content.kind.compare': 'Comparison',
    'live.content.kind.person': 'Person',
    'live.content.kind.timeline': 'Timeline',
    'live.content.kind.picture': 'Picture',
    'live.content.kind.dossier': 'Disputed passage',
    'live.content.kind.plan': 'Reading plan',
    'live.content.kind.slide': 'Slide',
    'live.content.slideN': 'Slide {n}',
    'live.content.planDay': '{plan}, day {day}',
  },
  pl: {
    'live.kind.card': 'Karta',
    'live.content.kind.point': 'Punkt',
    'live.content.kind.outline': 'Konspekt',
    'live.content.kind.text': 'Tekst',
    'live.content.kind.quote': 'Cytat',
    'live.content.kind.word': 'Studium słowa',
    'live.content.kind.compare': 'Porównanie',
    'live.content.kind.person': 'Osoba',
    'live.content.kind.timeline': 'Oś czasu',
    'live.content.kind.picture': 'Obraz',
    'live.content.kind.dossier': 'Miejsce sporne',
    'live.content.kind.plan': 'Plan czytania',
    'live.content.kind.slide': 'Slajd',
    'live.content.slideN': 'Slajd {n}',
    'live.content.planDay': '{plan}, dzień {day}',
  },
});

/** Characters of a free text shown as a label. */
const SNIPPET = 80;
const snippet = (s: string) => (s.length > SNIPPET ? `${s.slice(0, SNIPPET - 1).trimEnd()}…` : s);
const join = (sep: string, ...parts: (string | null | undefined)[]) => parts.map((p) => p?.trim()).filter(Boolean).join(sep);

/** Label of a studio-content entry: the main text and a detail (its kind, or its document). */
export function contentLabel(item: RunItem, t: T): { text: string; detail: string } {
  const kind = t(`live.content.kind.${item.kind}`);
  const detail = (own: string) => join(' · ', item.group?.title, own || kind);
  switch (item.kind) {
    case 'point':
      return { text: join(' ', item.number, item.title) || item.sub, detail: detail('') };
    case 'outline':
      return { text: item.title || item.points[0] || kind, detail: detail('') };
    case 'text':
      return { text: item.title || snippet(item.text), detail: detail(item.source) };
    case 'quote':
      return { text: join(', ', item.author, item.work) || kind, detail: detail('') };
    case 'word':
      return { text: join(' ', item.lemma, item.translit && `(${item.translit})`), detail: detail(item.strong) };
    case 'compare':
      return { text: passageLabel(rangesOfPairs(item.ranges), undefined), detail: detail(item.editions.join(' · ')) };
    case 'person':
      return { text: item.name, detail: detail(item.dates) };
    case 'timeline':
      return { text: item.title || kind, detail: detail('') };
    case 'picture':
      return { text: item.caption || kind, detail: detail(item.credit) };
    case 'dossier':
      return { text: item.title, detail: detail(item.reference) };
    case 'plan':
      return { text: t('live.content.planDay', { plan: item.plan, day: item.day }), detail: detail('') };
    case 'slide':
      return { text: t('live.content.slideN', { n: item.index + 1 }), detail: detail('') };
    case 'verse':
      return { text: passageLabel(rangesOfPairs(item.ranges), undefined), detail: detail(item.edition) };
    case 'quiz':
      return { text: item.question || item.options.join(' / '), detail: detail('') };
  }
}
