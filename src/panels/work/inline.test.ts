import { describe, expect, it } from 'vitest';
import { buildRuns, countFootnotes, splitHebrew, type TextRun } from './inline';

const texts = (runs: ReturnType<typeof buildRuns>) => runs.filter((r): r is TextRun => r.kind === 'text');

describe('buildRuns', () => {
  it('nests italic and bold without gaps', () => {
    const runs = texts(
      buildRuns('eins zwei drei', [
        { kind: 'kursiv', start: 0, end: 9 },
        { kind: 'fett', start: 5, end: 9 },
      ]),
    );
    expect(runs.map((r) => [r.text, r.italic, r.bold])).toEqual([
      ['eins ', true, false],
      ['zwei', true, true],
      [' drei', false, false],
    ]);
    expect(runs.map((r) => r.text).join('')).toBe('eins zwei drei');
  });

  it('places zero-width footnote numbers and keeps counting within the section', () => {
    const runs = buildRuns(
      'Satz eins. Satz zwei.',
      [
        { kind: 'fussnote', start: 10, end: 10 },
        { kind: 'fussnote', start: 21, end: 21 },
      ],
      [],
      4,
    );
    expect(runs.map((r) => (r.kind === 'footnote' ? `[${r.number}/${r.ordinal}]` : r.text)).join('')).toBe(
      'Satz eins.[4/0] Satz zwei.[5/1]',
    );
  });

  it('clamps marks beyond the end of the text', () => {
    const runs = texts(buildRuns('abc', [{ kind: 'kursiv', start: 1, end: 9 }]));
    expect(runs.map((r) => [r.text, r.italic])).toEqual([
      ['a', false],
      ['bc', true],
    ]);
  });

  it('turns Bible references into runs and takes overlapping ones once', () => {
    const ref = { start: 6, end: 13, canonFrom: 43001001, canonTo: 43001001 };
    const runs = texts(buildRuns('Siehe Joh 1,1 dazu.', [], [ref, { start: 10, end: 13, canonFrom: 1, canonTo: 1 }]));
    expect(runs.map((r) => [r.text, r.ref?.canonFrom ?? null])).toEqual([
      ['Siehe ', null],
      ['Joh 1,1', 43001001],
      [' dazu.', null],
    ]);
  });

  it('carries glossary keys, small caps and links', () => {
    const runs = texts(
      buildRuns('Agape und Link', [
        { kind: 'glossar', start: 0, end: 5, key: 'agape' },
        { kind: 'kapitaelchen', start: 6, end: 9 },
        { kind: 'link', start: 10, end: 14, href: 'https://socinianism.com' },
      ]),
    );
    expect(runs[0]?.glossaryKey).toBe('agape');
    expect(runs.find((r) => r.text === 'und')?.smallCaps).toBe(true);
    expect(runs.at(-1)?.href).toBe('https://socinianism.com');
  });

  it('detects Hebrew without a mark and strips teamim', () => {
    const runs = texts(buildRuns('Wort בְּרֵאשִׁ֖ית hier', []));
    const he = runs.find((r) => r.hebrew);
    expect(he?.text.startsWith('⁨')).toBe(true);
    expect(he?.text).not.toMatch(/֖/);
    expect(runs.filter((r) => !r.hebrew).map((r) => r.text)).toEqual(['Wort ', ' hier']);
  });
});

describe('splitHebrew / countFootnotes', () => {
  it('keeps edge punctuation outside the Hebrew run', () => {
    expect(splitHebrew('(אב גד), x')).toEqual([
      { text: '(', hebrew: false },
      { text: 'אב גד', hebrew: true },
      { text: '), x', hebrew: false },
    ]);
  });

  it('counts footnote marks', () => {
    expect(countFootnotes([{ kind: 'fussnote', start: 1, end: 1 }, { kind: 'kursiv', start: 0, end: 1 }])).toBe(1);
  });
});
