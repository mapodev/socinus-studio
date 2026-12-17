/**
 * "Check my document" against the dispute dossiers (FEATURES N02 badges, B11): the passages a
 * note, study or sermon cites, the dossiers at a passage (bundled index, link text only) and the
 * summary line. Pure: no React, no IPC.
 */
import { parsePolishReferences } from '../../core/bibleref';
import type { CanonRange } from '../../app/docTitle';
import type { UiLang } from '../../app/i18n';
import type { DocJson, DossierCheck } from '../../ipc/api';
import { findPassageSpans } from '../notes/autolink';
import { dossiersAt, type Dossier } from '../slides/dossiers';
import type { StudyDoc } from '../study/model';
import type { SermonDoc } from '../sermon/model';

/** Ranges sent per check at most (Rust refuses more than 2,000; it checks 200 distinct ones). */
export const CHECK_MAX_RANGES = 2000;
/** Dossier badges per passage chip. */
export const BADGES_PER_CHIP = 3;

/** Distinct ranges in document order, at most [`CHECK_MAX_RANGES`]. */
export function distinctRanges(ranges: readonly CanonRange[]): CanonRange[] {
  const seen = new Set<string>();
  const out: CanonRange[] = [];
  for (const r of ranges) {
    if (!(r.canonFrom > 0 && r.canonTo > 0)) continue;
    const key = `${r.canonFrom}-${r.canonTo}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ canonFrom: r.canonFrom, canonTo: r.canonTo });
    if (out.length >= CHECK_MAX_RANGES) break;
  }
  return out;
}

/** Passages named in free text (the note editor's automatic links; Polish reference lists too). */
export function textRanges(text: string, lang: UiLang): CanonRange[] {
  if (!text || !/\d/.test(text)) return [];
  const spans = findPassageSpans(text, lang === 'en' ? 'en' : 'de').map((s) => ({ canonFrom: s.canonFrom, canonTo: s.canonTo }));
  if (lang !== 'pl') return spans;
  const pl = parsePolishReferences(text).map((r) => ({ canonFrom: r.canonFrom, canonTo: r.canonTo }));
  return pl.length > spans.length ? pl : spans;
}

interface JsonNode {
  type?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: JsonNode[];
}

/** Passages of a note document: passage links (automatic and manual) and embedded Bible passages. */
export function noteRanges(doc: DocJson | null | undefined): CanonRange[] {
  const out: CanonRange[] = [];
  const walk = (n: JsonNode | undefined) => {
    if (!n || out.length >= CHECK_MAX_RANGES) return;
    for (const m of n.marks ?? []) {
      if (m.type === 'passageLink') out.push({ canonFrom: Number(m.attrs?.from), canonTo: Number(m.attrs?.to) });
    }
    if (n.type === 'verseEmbed') {
      const a = n.attrs?.anchor as { type?: string; canonFrom?: number; canonTo?: number } | null | undefined;
      if (a?.type === 'bible') out.push({ canonFrom: Number(a.canonFrom), canonTo: Number(a.canonTo) });
    }
    if (n.type === 'wikiLink' && n.attrs?.target === 'ref') out.push({ canonFrom: Number(n.attrs.from), canonTo: Number(n.attrs.to) });
    n.content?.forEach(walk);
  };
  walk(doc as JsonNode);
  return distinctRanges(out);
}

/** Passages of a study: the study passage and the passages named in its texts. */
export function studyRanges(doc: StudyDoc): CanonRange[] {
  const texts = [doc.intro, ...doc.sections.flatMap((s) => s.questions.flatMap((q) => [q.text, q.answer])), ...doc.quotes.map((q) => q.note)];
  return distinctRanges([doc.passage, ...texts.flatMap((t) => textRanges(t, doc.lang))]);
}

/** Passages of a sermon: the sermon text, the passage chips of every item and passages in item texts. */
export function sermonRanges(doc: SermonDoc): CanonRange[] {
  const items = doc.items.flatMap((i) => [...i.refs, ...textRanges(i.text, doc.lang)]);
  return distinctRanges([...(doc.passage ? [doc.passage] : []), ...items]);
}

/** Dossiers at a passage chip (bundled index: link text only), at most [`BADGES_PER_CHIP`]. */
export function chipDossiers(range: CanonRange, lang: string): Dossier[] {
  if (!(range.canonFrom > 0)) return [];
  return dossiersAt(range.canonFrom, range.canonTo, lang).slice(0, BADGES_PER_CHIP);
}

/** Numbers of the summary line ("3 of 12 cited passages are disputed"). */
export function checkSummary(r: Pick<DossierCheck, 'checked' | 'disputed' | 'entries'>): { disputed: number; checked: number } {
  return { disputed: r.entries.length, checked: Math.max(r.checked, r.entries.length) };
}
