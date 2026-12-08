/**
 * Rendering differences of one passage across editions (FEATURES N02): within each language,
 * words of an edition that no other edition of that language uses are marked, so "the Word was
 * God" vs. "the Word was a god" or Luther vs. Elberfelder stand out at a glance. Pure.
 */

export interface Piece {
  text: string;
  /** A word no other edition of the same language has in this passage. */
  differs: boolean;
}

const LANG: Record<string, string> = { LUT1912: 'de', ELB1905: 'de', KJV: 'en', BSB: 'en', PLBG: 'pl' };

export function editionLang(version: string): string {
  return LANG[version] ?? version;
}

function norm(word: string): string {
  return word
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Each rendering split into pieces (words and spaces); words marked where they differ. */
export function markDifferences(renderings: readonly { version: string; text: string }[]): Piece[][] {
  const words = renderings.map((r) => new Set(r.text.split(/\s+/).map(norm).filter(Boolean)));
  return renderings.map((r, i) => {
    const others = renderings.flatMap((o, j) => (j !== i && editionLang(o.version) === editionLang(r.version) ? [words[j]!] : []));
    return r.text
      .split(/(\s+)/)
      .filter((p) => p !== '')
      .map((p) => {
        const n = norm(p);
        return { text: p, differs: n !== '' && others.length > 0 && others.every((set) => !set.has(n)) };
      });
  });
}

/** Free editions shown by default for an interface language (all from bible.szdb). */
export function defaultEditions(uiLang: string): string[] {
  if (uiLang === 'de') return ['LUT1912', 'ELB1905', 'KJV', 'BSB'];
  if (uiLang === 'pl') return ['PLBG', 'KJV', 'BSB'];
  return ['KJV', 'BSB'];
}
