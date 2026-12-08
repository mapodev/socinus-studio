import { describe, expect, it } from 'vitest';
import { definitionRuns, findLinks, styledText } from './lexiconMarkup';

describe('styledText', () => {
  it('keeps only b/i/p/br as markup', () => {
    expect(styledText('<b>love</b>, <i>esteem</i><br>x<script>y</script>')).toEqual([
      { text: 'love', bold: true, italic: false },
      { text: ', ', bold: false, italic: false },
      { text: 'esteem', bold: false, italic: true },
      { text: '\n', bold: false, italic: false },
      { text: 'x<script>y</script>', bold: false, italic: false },
    ]);
  });

  it('nests bold inside italic', () => {
    expect(styledText('<i>a <b>b</b></i>')).toEqual([
      { text: 'a ', bold: false, italic: true },
      { text: 'b', bold: true, italic: true },
    ]);
  });
});

describe('findLinks', () => {
  it('finds STEPBible references and Strong numbers', () => {
    const text = '(a) to one another, Jhn.13:35; do Boga, 1Jn.2:5. od G25; vgl. H157';
    const links = findLinks(text, 'NT');
    expect(links.map((l) => text.slice(l.start, l.end))).toEqual(['Jhn.13:35', '1Jn.2:5', 'G25', 'H157']);
    expect(links[0]?.link).toEqual({ kind: 'passage', canonFrom: 43013035, canonTo: 43013035 });
    expect(links[2]?.link).toEqual({ kind: 'strong', testament: 'NT', number: 25 });
    expect(links[3]?.link).toEqual({ kind: 'strong', testament: 'OT', number: 157 });
  });

  it('reads 1Ki as 1 Samuel in Greek entries (Septuagint numbering)', () => {
    const [nt] = findLinks('1Ki.21:1', 'NT');
    const [ot] = findLinks('1Ki.21:1', 'OT');
    expect(nt?.link).toMatchObject({ canonFrom: 9021001 });
    expect(ot?.link).toMatchObject({ canonFrom: 11021001 });
  });

  it('does not link words that only look like numbers', () => {
    expect(findLinks('GH25 AG26 G0', 'NT')).toEqual([]);
  });
});

describe('definitionRuns', () => {
  it('splits styled runs at link boundaries', () => {
    const runs = definitionRuns('<b>Miłość Boża</b>: do ludzi, Rom.5:8; <i>see G25</i>', 'NT');
    expect(runs.map((r) => [r.text, r.bold, r.italic, r.link?.kind ?? null])).toEqual([
      ['Miłość Boża', true, false, null],
      [': do ludzi, ', false, false, null],
      ['Rom.5:8', false, false, 'passage'],
      ['; ', false, false, null],
      ['see ', false, true, null],
      ['G25', false, true, 'strong'],
    ]);
  });

  it('keeps the whole text', () => {
    const html = 'a <b>b</b>\nc, Mat.10:11 d';
    expect(definitionRuns(html, 'NT').map((r) => r.text).join('')).toBe('a b\nc, Mat.10:11 d');
  });
});
