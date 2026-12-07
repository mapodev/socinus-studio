/** Hebrew and script runs for the cards (model: `reader/book/inline.ts` of the Socinus Bible). */

const HEBREW_LETTER = /[א-תיִ-ﭏ]/u;
const LETTER = /\p{L}/u;
const NEUTRAL = /^[\p{Z}\p{P}\s]$/u;
/** Teamim (cantillation marks) are dropped on the card; pointing stays. */
const TEAMIM = /[֑-֯]/gu;

export function isHebrewChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (code >= 0x0590 && code <= 0x05ff) || (code >= 0xfb1d && code <= 0xfb4f);
}

export interface Run {
  text: string;
  hebrew: boolean;
}

/** Splits text into Hebrew and other runs; punctuation at the edge of a Hebrew run does not belong to it. */
export function splitHebrew(text: string): Run[] {
  const parts: Run[] = [];
  const push = (piece: string, hebrew: boolean) => {
    if (piece.length === 0) return;
    const last = parts.at(-1);
    if (last !== undefined && last.hebrew === hebrew) last.text += piece;
    else parts.push({ text: piece, hebrew });
  };
  let index = 0;
  while (index < text.length) {
    if (!isHebrewChar(text[index] ?? '')) {
      let next = index + 1;
      while (next < text.length && !isHebrewChar(text[next] ?? '')) next += 1;
      push(text.slice(index, next), false);
      index = next;
      continue;
    }
    let end = index + 1;
    let cursor = index + 1;
    while (cursor < text.length) {
      const char = text[cursor] ?? '';
      if (isHebrewChar(char)) {
        cursor += 1;
        end = cursor;
      } else if (NEUTRAL.test(char)) {
        cursor += 1;
      } else {
        break;
      }
    }
    push(text.slice(index, end), true);
    index = end;
  }
  return parts;
}

/** Runs of a text: Greek and Latin in NFC, Hebrew without teamim. */
export function quoteRuns(text: string): Run[] {
  return splitHebrew(text.normalize('NFC')).map((run) =>
    run.hebrew ? { text: run.text.replace(TEAMIM, '').normalize('NFC'), hebrew: true } : run,
  );
}

/** Run direction: right to left if at least 60 % of the letters are Hebrew. */
export function quoteDirection(text: string): 'ltr' | 'rtl' {
  let letters = 0;
  let hebrew = 0;
  for (const char of text) {
    if (HEBREW_LETTER.test(char)) {
      hebrew += 1;
      letters += 1;
    } else if (LETTER.test(char)) {
      letters += 1;
    }
  }
  return letters > 0 && hebrew / letters >= 0.6 ? 'rtl' : 'ltr';
}
