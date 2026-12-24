/**
 * One-box commands „Präsentation aus …“: from a passage (comparison, passage guide), a dispute
 * dossier or topic path, a word study, a search or a verse list. The plain „Präsentation aus
 * Röm 8“ is the built-in deck intent (`app/palette`), which uses the same generator.
 * Registered lazily: the palette module imports the panel registry, which imports this panel.
 */
import { formatReference } from '../../core/bibleref';
import { translate } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import type { PaletteItem } from '../../app/CommandPalette';
import { userApi } from '../../ipc/api';
import { parseStrong } from '../search/query';
import { parseCanonRanges } from './deck';
import { dossierGroups, findDossiers, findGroups } from './dossiers';
import { presentFrom, type PresentSource } from './gather';
import './texts';
import './texts.themes';
import { registerPaletteSource } from '../../app/palette/sources';

const KEYWORD = /^(neue\s+)?(präsentation|praesentation|prasentation|presentation|prezentacja|folien|slides|slajdy)\s*(aus|zu|zum|zur|from|on|about|z|o)?\s*:?\s*(.*)$/iu;

type Sub = 'compare' | 'guide' | 'topic' | 'word' | 'search' | 'list';
const SUBS: readonly [Sub, RegExp][] = [
  ['compare', /^(vergleich|vergleiche|compare|comparison|porównanie|porownanie)\b\s*:?\s*/iu],
  ['guide', /^(stellenführer|stellenfuhrer|führer|fuhrer|passage guide|guide|przewodnik)\b\s*:?\s*/iu],
  ['topic', /^(thema|themenpfad|streitstelle|topic|topic path|dispute|temat|ścieżka|miejsce sporne)\b\s*:?\s*/iu],
  ['word', /^(wortstudie|wort|word study|word|studium słowa|słowo|slowo)\b\s*:?\s*/iu],
  ['search', /^(suche|search|szukaj|wyszukiwanie)\b\s*:?\s*/iu],
  ['list', /^(versliste|liste|verse list|list|lista wersetów|lista)\b\s*:?\s*/iu],
];

const lang = () => useSettings.getState().uiLang;
const tr = (key: string, vars?: Record<string, string | number>) => translate(lang(), key, vars);
const refLang = () => (lang() === 'en' ? 'en' : 'de'); // parsed back by `parseCanonRanges` (Polish forms: by the UI language)

function item(id: string, label: string, source: PresentSource): PaletteItem {
  return { id: `slides-gen-${id}`, label, hint: tr('panel.slides'), section: 'command', run: () => void presentFrom(source) };
}

function refLabel(from: number, to: number): string {
  return formatReference(from, to === from ? undefined : to, lang(), 'short').replace(/(\d)-(\d)/g, '$1–$2');
}

function passageItems(text: string, only?: Sub): PaletteItem[] {
  const ranges = parseCanonRanges(text, refLang(), lang());
  const r = ranges[0];
  if (!r || ranges.length > 1) return [];
  const label = refLabel(r.from, r.to);
  const out: PaletteItem[] = [];
  if (!only || only === 'compare') out.push(item(`compare-${r.from}-${r.to}`, tr('slides.cmd.compare', { ref: label }), { kind: 'compare', from: r.from, to: r.to }));
  if (!only || only === 'guide') out.push(item(`guide-${r.from}-${r.to}`, tr('slides.cmd.guide', { ref: label }), { kind: 'guide', from: r.from, to: r.to }));
  return out;
}

function topicItems(text: string): PaletteItem[] {
  const l = lang();
  return [
    ...findGroups(text, l).map((g) => item(`topic-${g.id}`, tr('slides.cmd.topic', { t: g.title }), { kind: 'topic', groupId: g.id })),
    ...findDossiers(text, l, 6).map((d) => item(`dossier-${d.id}`, tr('slides.cmd.dossier', { t: d.title }), { kind: 'dossier', id: d.id })),
  ];
}

async function listItems(text: string): Promise<PaletteItem[]> {
  const all = await userApi.listCollections().catch(() => []);
  const q = text.toLowerCase();
  return all
    .filter((c) => !q || c.name.toLowerCase().includes(q))
    .slice(0, 6)
    .map((c) => item(`collection-${c.id}`, tr('slides.cmd.collection', { t: c.name }), { kind: 'collection', id: c.id, title: c.name }));
}

export async function slidesPaletteItems(query: string): Promise<PaletteItem[]> {
  const m = KEYWORD.exec(query.trim());
  if (!m) return [];
  let rest = (m[4] ?? '').trim();
  let sub: Sub | undefined;
  for (const [kind, re] of SUBS) {
    const hit = re.exec(rest);
    if (hit) {
      sub = kind;
      rest = rest.slice(hit[0].length).trim();
      break;
    }
  }
  if (!rest && !sub) {
    // „Präsentation“ alone: the group-A passage in every form.
    const p = useLinks.getState().passage.A;
    const from = p.book * 1_000_000 + p.chapter * 1000 + (p.verse ?? 0);
    const to = p.verse != null ? p.book * 1_000_000 + p.chapter * 1000 + (p.verseTo ?? p.verse) : from + 999;
    return passageItems(refLabel(from, to));
  }
  switch (sub) {
    case 'compare':
    case 'guide':
      return passageItems(rest, sub);
    case 'topic':
      return rest
        ? topicItems(rest)
        : dossierGroups(lang()).map((g) => item(`topic-${g.id}`, tr('slides.cmd.topic', { t: g.title }), { kind: 'topic', groupId: g.id }));
    case 'word': {
      const strong = parseStrong(rest);
      if (!strong) return [];
      const w = `${strong.testament === 'OT' ? 'H' : 'G'}${strong.number}`;
      return [item(`word-${w}`, tr('slides.cmd.word', { w }), { kind: 'word', testament: strong.testament, number: strong.number })];
    }
    case 'search':
      return rest ? [item(`search-${rest}`, tr('slides.cmd.search', { q: rest }), { kind: 'search', query: rest })] : [];
    case 'list':
      return listItems(rest);
    default: {
      const strong = parseStrong(rest);
      if (strong) return slidesPaletteItems(`präsentation wort ${rest}`);
      const passages = passageItems(rest);
      if (passages.length > 0) return passages;
      return [...topicItems(rest), item(`search-${rest}`, tr('slides.cmd.search', { q: rest }), { kind: 'search', query: rest })];
    }
  }
}

registerPaletteSource(slidesPaletteItems);
