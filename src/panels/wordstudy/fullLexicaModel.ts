/**
 * Pure helpers of the full-lexica section (V040 feature 5): dataset order, coverage notes and the
 * short names in tabs. Coverage figures: `v040-daten/DATEN.md` §1 (share of the Strong numbers of
 * STEP's TBESG/TBESH that a lexicon keys directly).
 */
import type { FullLexDataset, Testament } from '../../ipc/api';

/** Short tab name per dataset. */
export const DATASET_SHORT: Readonly<Record<string, string>> = {
  'abbott-smith': 'Abbott-Smith',
  lsj: 'LSJ',
  bdb: 'BDB',
  'bdb-oshb': 'BDB (OSHB)',
};

/** Coverage of the Strong range per dataset, in per cent (for the note under the tabs). */
export const COVERAGE: Readonly<Record<string, number>> = {
  'abbott-smith': 99.1,
  lsj: 100,
  bdb: 85.6,
  'bdb-oshb': 100,
};

export function datasetShort(id: string): string {
  return DATASET_SHORT[id] ?? id;
}

/** The tab shown first: the first dataset with entries (else the first at all). */
export function firstTab(datasets: readonly FullLexDataset[]): string | null {
  return (datasets.find((d) => d.entries.length > 0) ?? datasets[0])?.dataset ?? null;
}

/** Text key and values of the coverage note of a dataset. */
export function coverageNote(dataset: string, testament: Testament): { key: string; pct: string } {
  const pct = (COVERAGE[dataset] ?? 0).toLocaleString('en', { maximumFractionDigits: 1 });
  if (dataset === 'bdb-oshb') return { key: 'wordstudy.lexica.cover.oshb', pct };
  if (dataset === 'lsj') return { key: 'wordstudy.lexica.cover.lsj', pct };
  return { key: testament === 'OT' ? 'wordstudy.lexica.cover.bdb' : 'wordstudy.lexica.cover.as', pct };
}

/** `G26` / `H430` → testament and number, or null. */
export function parseStrong(label: string): { testament: Testament; number: number } | null {
  const m = /^([GH])(\d{1,5})$/.exec(label.trim());
  if (!m) return null;
  const n = Number(m[2]);
  return n > 0 ? { testament: m[1] === 'H' ? 'OT' : 'NT', number: n } : null;
}
