/** Shared pieces of the witness and construction panels: verse jumps, legend, attribution, edition hook. */
import { useEffect, useState } from 'react';
import { api, inTauri, type VersionInfo } from '../../ipc/api';
import type { WitnessClass } from '../../ipc/textcrit';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { useT, type UiLang } from '../../app/i18n';
import { openPanel } from '../../app/workspaceApi';
import { bookName } from '../../core/bibleref';
import { STEPBIBLE_ATTRIBUTION, witnessClassName } from './model';

/** Shows a verse in the reader of the panel's link group (group A without one). */
export function openVerse(canonId: number, group: LinkGroup | null): void {
  const book = Math.floor(canonId / 1_000_000);
  const chapter = Math.floor((canonId % 1_000_000) / 1000);
  const verse = canonId % 1000;
  useLinks.getState().setPassage(group ?? 'A', { book, chapter, verse: verse || undefined });
  if (!group) openPanel('reader', {}, { reuse: true });
}

export function ntBookName(book: number, lang: UiLang): string {
  return bookName(book, lang === 'en' ? 'en' : 'de') ?? String(book);
}

export const NT_BOOKS: readonly number[] = Array.from({ length: 27 }, (_, i) => 40 + i);

const LEGEND: { cls: WitnessClass; key: string }[] = [
  { cls: 'tr', key: 'tc.class.tr' },
  { cls: 'na', key: 'tc.class.na' },
  { cls: 'diff', key: 'tc.class.diff' },
];

/** Legend of the witness marks; `minor` adds the faint style. */
export function WitnessLegend({ minor = true }: { minor?: boolean }) {
  const t = useT();
  return (
    <div className="tc-legend" aria-label={t('tc.legend')}>
      {LEGEND.map((l) => (
        <span key={l.cls} className="tc-legend-item">
          <span className={`tc-swatch ${witnessClassName(l.cls, true)}`}>αβγ</span>
          {t(l.key)}
        </span>
      ))}
      {minor && (
        <span className="tc-legend-item">
          <span className={`tc-swatch ${witnessClassName('tr', false)}`}>αβγ</span>
          {t('tc.minor')}
        </span>
      )}
    </div>
  );
}

export function Attribution() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  return (
    <p className="tc-attribution">
      <strong>{t('tc.attribution')}: </strong>
      {STEPBIBLE_ATTRIBUTION[lang]}
    </p>
  );
}

/**
 * Hook for the readable Greek editions (Scrivener 1894, Nestle 1904 …) that another package adds to
 * `bibles.szdb`: the first installed edition whose code matches one of the candidates.
 */
const EDITION_CANDIDATES: Record<'tr' | 'na', readonly string[]> = {
  tr: ['TR1894', 'SCR1894', 'SCRIVENER1894', 'TR1550', 'STE1550', 'ELZ1633'],
  na: ['NES1904', 'NESTLE1904', 'WH1881', 'SBLGNT'],
};

export function useSourceEditions(): Partial<Record<'tr' | 'na', VersionInfo>> {
  const [found, setFound] = useState<Partial<Record<'tr' | 'na', VersionInfo>>>({});
  useEffect(() => {
    if (!inTauri()) return;
    api
      .listVersions()
      .then((vs) => {
        const pick = (kind: 'tr' | 'na') => EDITION_CANDIDATES[kind].map((c) => vs.find((v) => v.code.toUpperCase() === c)).find(Boolean);
        setFound({ tr: pick('tr'), na: pick('na') });
      })
      .catch(() => setFound({}));
  }, []);
  return found;
}

export function openEdition(code: string, canonId: number, group: LinkGroup | null): void {
  openVerse(canonId, group);
  openPanel('reader', { version: code, group: group ?? 'A' });
}
