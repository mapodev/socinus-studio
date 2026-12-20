/**
 * Commands with an argument typed into the one box: "search: grace", "new slide deck from Rom 8",
 * "share John 3:16", "guide Joh 3", "note Rom 8,28", "compare Joh 1,1", "study G26", "report G26",
 * "copy Röm 8,28-30; Joh 3,16". Prefixes in
 * DE, EN and PL; every language's prefixes work whatever the UI language is.
 */
export type IntentKind = 'search' | 'deck' | 'share' | 'guide' | 'note' | 'compare' | 'study' | 'report' | 'copy';

export interface Intent {
  kind: IntentKind;
  /** Argument after the prefix (trimmed, may be empty). */
  rest: string;
}

/** Prefixes per intent, lowercase and without diacritics (see `fold`). Longest match wins. */
export const INTENT_PREFIXES: Readonly<Record<IntentKind, readonly string[]>> = {
  search: ['search', 'find', 'suche', 'suchen', 'finde', 'szukaj', 'wyszukaj', 's', '?'],
  deck: [
    'new slide deck from', 'new slide deck', 'new deck from', 'new deck', 'slide deck from', 'slide deck', 'slides from', 'slides', 'deck',
    'neue prasentation aus', 'neue prasentation zu', 'neue prasentation', 'prasentation aus', 'prasentation', 'folien aus', 'folien zu', 'folien',
    'nowa prezentacja z', 'nowa prezentacja', 'prezentacja z', 'prezentacja', 'slajdy z', 'slajdy',
  ],
  share: ['share', 'teilen', 'teile', 'udostepnij', 'podziel sie'],
  guide: ['passage guide', 'guide', 'stellenfuhrer', 'fuhrer', 'przewodnik'],
  note: ['new note on', 'new note', 'note on', 'note', 'neue notiz zu', 'neue notiz', 'notiz zu', 'notiz', 'nowa notatka do', 'nowa notatka', 'notatka do', 'notatka'],
  compare: ['compare', 'vergleich', 'vergleiche', 'vergleichen', 'porownaj', 'porownanie'],
  study: ['word study', 'study', 'wortstudie', 'wortstudium', 'studium slowa'],
  report: ['word study report', 'report', 'wortstudienbericht', 'wortstudie bericht', 'bericht', 'raport ze studium slowa', 'raport'],
  copy: ['copy bible verses', 'copy verses', 'copy', 'bibelverse kopieren', 'verse kopieren', 'kopiere', 'kopieren', 'kopiuj wersety', 'kopiuj'],
};

/** Lowercase, without diacritics (ä → a, ł → l), single spaces. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

const TABLE: { kind: IntentKind; prefix: string }[] = (Object.entries(INTENT_PREFIXES) as [IntentKind, readonly string[]][])
  .flatMap(([kind, list]) => list.map((prefix) => ({ kind, prefix })))
  .sort((a, b) => b.prefix.length - a.prefix.length);

/**
 * Recognises a command prefix. The prefix must be followed by ":" or a space (or end the input
 * for prefixes of two or more letters, so that "share" alone offers sharing the current passage).
 * The one-letter prefix "s" needs a colon ("s: grace") to keep "Sir 1" a reference.
 */
export function parseIntent(input: string): Intent | null {
  const raw = input.trimStart();
  const folded = fold(raw);
  for (const { kind, prefix } of TABLE) {
    if (!folded.startsWith(prefix)) continue;
    const next = folded.charAt(prefix.length);
    const short = prefix.length < 2;
    if (short ? next !== ':' : !(next === '' || next === ' ' || next === ':')) continue;
    // Folding keeps lengths except for decomposed characters; map back by counting folded chars.
    const rest = sliceAfterFolded(raw, prefix.length).replace(/^\s*:?\s*/, '').trim();
    return { kind, rest };
  }
  return null;
}

/** The part of `raw` after its first `n` folded characters. */
function sliceAfterFolded(raw: string, n: number): string {
  let count = 0;
  let i = 0;
  while (i < raw.length && count < n) {
    const ch = raw[i]!;
    count += fold(ch).length;
    i += 1;
  }
  return raw.slice(i);
}
