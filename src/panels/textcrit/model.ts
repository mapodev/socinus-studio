/**
 * Pure logic of the witness view and the construction finder: filters, labels, the attribution
 * text and the export document. No React, no IPC — tested in `model.test.ts`.
 */
import type { UiLang } from '../../app/i18n';
import type { PdfDocBlock } from '../../ipc/api';
import type { ConstructionHit, ConstructionResult, TextBasis, WitnessClass, WitnessVerseSummary } from '../../ipc/textcrit';
import { readingLabel } from '../plans/plans';
import { variantFor } from './variants';
import type { PresetInfo } from './presets';

type L = Record<UiLang, string>;

/** Required attribution of the STEPBible data (CC BY 4.0), on screen and in exports. */
export const STEPBIBLE_ATTRIBUTION: L = {
  en: 'Greek and Hebrew source text, witness codes, morphology and Strong numbers: Translators Amalgamated Greek NT (TAGNT) and Translators Amalgamated Hebrew OT (TAHOT) by STEPBible.org, based on work at Tyndale House Cambridge, licensed CC BY 4.0 (creativecommons.org/licenses/by/4.0). Source: github.com/STEPBible/STEPBible-Data. Changes: only the words of the Nestle-Aland and Textus Receptus texts are included; the witness codes are summarised into classes.',
  de: 'Griechischer und hebräischer Grundtext, Textzeugen-Kennungen, Morphologie und Strong-Nummern: Translators Amalgamated Greek NT (TAGNT) und Translators Amalgamated Hebrew OT (TAHOT) von STEPBible.org, auf Grundlage der Arbeit von Tyndale House Cambridge, Lizenz CC BY 4.0 (creativecommons.org/licenses/by/4.0). Quelle: github.com/STEPBible/STEPBible-Data. Änderungen: nur die Wörter des Nestle-Aland- und des Textus-Receptus-Textes sind enthalten; die Textzeugen-Kennungen sind zu Klassen zusammengefasst.',
  pl: 'Grecki i hebrajski tekst oryginalny, oznaczenia świadków tekstu, morfologia i numery Stronga: Translators Amalgamated Greek NT (TAGNT) i Translators Amalgamated Hebrew OT (TAHOT) ze STEPBible.org, na podstawie prac Tyndale House Cambridge, licencja CC BY 4.0 (creativecommons.org/licenses/by/4.0). Źródło: github.com/STEPBible/STEPBible-Data. Zmiany: zawarte są tylko słowa tekstu Nestle-Aland i Textus Receptus; oznaczenia świadków zebrano w klasy.',
};

// ------------------------------------------------------------------ witness list

export type WitnessKind = 'all' | 'tr' | 'na' | 'diff';

export interface VerseFilter {
  kind: WitnessKind;
  /** Only differences that affect the translation. */
  majorOnly: boolean;
  /** Only the curated Christological places. */
  curatedOnly: boolean;
}

/** `isCurated` decides what `curatedOnly` keeps (default: the six curated variants). */
export function filterVerses(
  list: readonly WitnessVerseSummary[],
  f: VerseFilter,
  isCurated: (canonId: number) => boolean = (c) => !!variantFor(c),
): WitnessVerseSummary[] {
  return list.filter((v) => {
    if (f.curatedOnly && !isCurated(v.canonId)) return false;
    if (f.majorOnly && !v.major) return false;
    switch (f.kind) {
      case 'tr':
        return v.tr > 0;
      case 'na':
        return v.na > 0;
      case 'diff':
        return v.diff + v.other > 0;
      default:
        return true;
    }
  });
}

/** CSS class of a word mark; `both` has none. Minor differences get a fainter style. */
export function witnessClassName(cls: WitnessClass, major: boolean): string {
  if (cls === 'both') return '';
  const kind = cls === 'other' ? 'diff' : cls;
  return `wit-${kind}${major ? '' : ' wit-minor'}`;
}

/** Which classes the reader marks for a chosen filter (`all` marks every class). */
export function markedClasses(kind: WitnessKind): ReadonlySet<WitnessClass> {
  switch (kind) {
    case 'tr':
      return new Set(['tr']);
    case 'na':
      return new Set(['na']);
    case 'diff':
      return new Set(['diff', 'other']);
    default:
      return new Set(['tr', 'na', 'diff', 'other']);
  }
}

// ------------------------------------------------------------------ construction labels

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Group key → readable text (`articular-G` → “with article · genitive”). */
export function groupText(group: string, t: Translate): string {
  const m = /^(articular|anarthrous)-([NGDAV?])$/.exec(group);
  if (m) return `${t(`tc.group.${m[1]}`)} · ${t(`tc.case.${m[2]}`)}`;
  return t(`tc.group.${group}`);
}

/** Label → readable text: referent keys, or Strong numbers as lemma (`G2316+G4990` → `θεός + σωτήρ`). */
export function labelText(label: string | null, lemmas: ConstructionResult['lemmas'], t: Translate): string {
  if (!label) return '';
  if (!label.startsWith('G')) return t(`tc.ref.${label}`);
  return label
    .split('+')
    .map((k) => lemmas[k]?.lemma || k)
    .join(' + ');
}

/** The Greek words of a hit, role words in brackets for plain-text exports. */
export function hitGreek(hit: ConstructionHit, brackets = false): string {
  return hit.words.map((w) => (brackets && w.role ? `[${w.surface.replace(/¶/g, '')}]` : w.surface.replace(/¶/g, ''))).join(' ');
}

export function hitKey(hit: ConstructionHit): string {
  return `${hit.canonId}:${hit.words.find((w) => w.role)?.id ?? 0}`;
}

// ------------------------------------------------------------------ export

export interface ExportInput {
  preset: PresetInfo;
  basis: TextBasis;
  scope: string;
  result: ConstructionResult;
  excluded: ReadonlySet<string>;
  lang: UiLang;
  t: Translate;
}

/** Most hit lines in one export (the PDF document template allows 3,000 blocks). */
export const EXPORT_LIMIT = 2500;

function hitLine(hit: ConstructionHit, input: ExportInput): string {
  const { result, lang, t } = input;
  const ref = readingLabel([hit.canonId, hit.canonId], lang);
  const label = labelText(hit.label, result.lemmas, t);
  const tags = [groupText(hit.group, t), label].filter(Boolean).join(' · ');
  return `${ref} — ${hitGreek(hit, true)} (${tags})`;
}

function kept(input: ExportInput): ConstructionHit[] {
  return input.result.hits.filter((h) => !input.excluded.has(hitKey(h))).slice(0, EXPORT_LIMIT);
}

export function exportTitle(input: ExportInput): string {
  return `${input.preset.title[input.lang]} – ${input.t(`tc.basis.${input.basis}`)}, ${input.scope}`;
}

/** The document for the PDF `document` template: rule, caveats, hits, attribution. */
export function exportBlocks(input: ExportInput): PdfDocBlock[] {
  const { preset, lang, t } = input;
  const hits = kept(input);
  return [
    { kind: 'heading', level: 2, text: t('tc.rule') },
    { kind: 'paragraph', level: 0, text: preset.rule[lang] },
    { kind: 'heading', level: 2, text: t('tc.caveats') },
    { kind: 'paragraph', level: 0, text: preset.caveats[lang] },
    { kind: 'heading', level: 2, text: t('tc.hitsN', { n: hits.length }) },
    ...hits.map<PdfDocBlock>((h) => ({ kind: 'bullet', level: 0, text: hitLine(h, input) })),
    { kind: 'paragraph', level: 0, text: STEPBIBLE_ATTRIBUTION[lang] },
  ];
}

export function exportMarkdown(input: ExportInput): string {
  const { preset, lang, t } = input;
  const hits = kept(input);
  return [
    `# ${exportTitle(input)}`,
    '',
    `## ${t('tc.rule')}`,
    '',
    preset.rule[lang],
    '',
    `## ${t('tc.caveats')}`,
    '',
    preset.caveats[lang],
    '',
    `## ${t('tc.hitsN', { n: hits.length })}`,
    '',
    ...hits.map((h) => `- ${hitLine(h, input)}`),
    '',
    `*${STEPBIBLE_ATTRIBUTION[lang]}*`,
    '',
  ].join('\n');
}
