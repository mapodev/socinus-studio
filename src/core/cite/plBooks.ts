/**
 * Polish book abbreviations for citations (Biblia Tysiąclecia convention: "Rdz", "J", "1 Kor"),
 * indexed by canon book number 1–66. Books outside the 66 keep the German abbreviation.
 */
const PL_ABBR: readonly string[] = [
  'Rdz', 'Wj', 'Kpł', 'Lb', 'Pwt', 'Joz', 'Sdz', 'Rt', '1 Sm', '2 Sm', '1 Krl', '2 Krl', '1 Krn', '2 Krn', 'Ezd', 'Ne', 'Est',
  'Hi', 'Ps', 'Prz', 'Koh', 'Pnp', 'Iz', 'Jr', 'Lm', 'Ez', 'Dn', 'Oz', 'Jl', 'Am', 'Ab', 'Jon', 'Mi', 'Na', 'Ha', 'So', 'Ag',
  'Za', 'Ml', 'Mt', 'Mk', 'Łk', 'J', 'Dz', 'Rz', '1 Kor', '2 Kor', 'Ga', 'Ef', 'Flp', 'Kol', '1 Tes', '2 Tes', '1 Tm', '2 Tm',
  'Tt', 'Flm', 'Hbr', 'Jk', '1 P', '2 P', '1 J', '2 J', '3 J', 'Jud', 'Ap',
];

export function plBookAbbr(book: number): string | null {
  return PL_ABBR[book - 1] ?? null;
}

export const PL_BOOK_COUNT = PL_ABBR.length;
