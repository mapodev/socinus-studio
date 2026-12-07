/**
 * Lexicon definitions (`strong.def_*`, `strong_pl.def_pl`) as styled runs with clickable links.
 *
 * The definitions carry a small HTML subset (`<b>`, `<i>`, `<p>`, `<br>`, newlines). Everything else
 * stays literal text, so nothing from the data ever becomes markup. Links: Bible references in the
 * STEPBible style (`parseLexiconReferences`; Greek entries count Kingdoms after the Septuagint) and
 * Strong numbers (`G25`, `H157`).
 */
import { parseLexiconReferences } from '../../core/bibleref';
import type { Testament } from '../../ipc/api';

export type RunLink =
  | { kind: 'passage'; canonFrom: number; canonTo: number }
  | { kind: 'strong'; testament: Testament; number: number };

export interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
  link?: RunLink;
}

/** A line break is a run with the text `\n`. */
export const BREAK = '\n';

interface Styled {
  text: string;
  bold: boolean;
  italic: boolean;
}

const TAG = /<(\/?)(b|i|p|br)\s*\/?>/gi;

/** Splits the HTML subset into styled text; `<p>` and `<br>` become line breaks. */
export function styledText(html: string): Styled[] {
  const out: Styled[] = [];
  let bold = 0;
  let italic = 0;
  let pos = 0;
  const push = (text: string) => {
    if (text) out.push({ text, bold: bold > 0, italic: italic > 0 });
  };
  for (const m of html.matchAll(TAG)) {
    push(html.slice(pos, m.index));
    pos = m.index + m[0].length;
    const closing = m[1] === '/';
    const tag = m[2]!.toLowerCase();
    if (tag === 'b') bold = Math.max(0, bold + (closing ? -1 : 1));
    else if (tag === 'i') italic = Math.max(0, italic + (closing ? -1 : 1));
    else if (tag === 'br' || (tag === 'p' && closing)) push(BREAK);
  }
  push(html.slice(pos));
  return out;
}

const STRONG_REF = /(?<![\p{L}\p{N}])([GH])(\d{1,5})(?![\p{L}\p{N}])/gu;

interface Span {
  start: number;
  end: number;
  link: RunLink;
}

/** Links found in the plain text of a definition, sorted and without overlaps. */
export function findLinks(plain: string, testament: Testament): Span[] {
  const spans: Span[] = [];
  for (const ref of parseLexiconReferences(plain, { kingdoms: testament === 'NT' ? 'lxx' : 'hebrew' })) {
    spans.push({ start: ref.start, end: ref.end, link: { kind: 'passage', canonFrom: ref.canonFrom, canonTo: ref.canonTo } });
  }
  for (const m of plain.matchAll(STRONG_REF)) {
    const number = Number(m[2]);
    if (number > 0) {
      spans.push({
        start: m.index,
        end: m.index + m[0].length,
        link: { kind: 'strong', testament: m[1] === 'H' ? 'OT' : 'NT', number },
      });
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Span[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (!last || s.start >= last.end) out.push(s);
  }
  return out;
}

/** Definition → runs: styles from the markup, links from the plain text. */
export function definitionRuns(html: string, testament: Testament): Run[] {
  const styled = styledText(html.replace(/\r\n?/g, '\n'));
  const plain = styled.map((s) => s.text).join('');
  const links = findLinks(plain, testament);
  const runs: Run[] = [];
  let offset = 0;
  let li = 0;
  for (const s of styled) {
    const end = offset + s.text.length;
    let cursor = offset;
    while (cursor < end) {
      while (li < links.length && links[li]!.end <= cursor) li += 1;
      const link = links[li];
      if (link && link.start <= cursor) {
        const stop = Math.min(end, link.end);
        runs.push({ text: plain.slice(cursor, stop), bold: s.bold, italic: s.italic, link: link.link });
        cursor = stop;
      } else {
        const stop = Math.min(end, link ? link.start : end);
        runs.push({ text: plain.slice(cursor, stop), bold: s.bold, italic: s.italic });
        cursor = stop;
      }
    }
    offset = end;
  }
  return runs;
}
