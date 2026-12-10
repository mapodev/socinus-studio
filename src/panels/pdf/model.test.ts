import { describe, expect, it } from 'vitest';
import { buildData, formProblem, parseOutline, parsePassages, parseQuestions, parseStrong, type PdfForm } from './model';

const form = (over: Partial<PdfForm>): PdfForm => ({
  template: 'studyFolder',
  title: '',
  subtitle: '',
  passages: '',
  versions: ['LUT1912'],
  notes: {},
  crossRefs: true,
  workQuotes: true,
  strong: '',
  outline: '',
  questions: '',
  noteLines: 0,
  ...over,
});

describe('parsePassages', () => {
  it('reads several passages', () => {
    const pl = parsePassages('J 3,16–21; Rz 8', 'pl');
    expect(pl.map((x) => [x.from, x.to])).toEqual([
      [43003016, 43003021],
      [45008000, 45008999],
    ]);
    expect(pl[0]?.label).toMatch(/^J 3,16.21$/);
    const p = parsePassages('Joh 3,16–21; Röm 3,21–28', 'de');
    expect(p.map(({ from, to }) => [from, to])).toEqual([
      [43003016, 43003021],
      [45003021, 45003028],
    ]);
  });

  it('covers whole chapters up to verse 999', () => {
    const [ps] = parsePassages('Ps 23', 'de');
    expect(ps).toMatchObject({ from: 19023000, to: 19023999 });
  });

  it('reads English input', () => {
    const [j] = parsePassages('John 1:1-5', 'en');
    expect(j).toMatchObject({ from: 43001001, to: 43001005 });
  });

  it('returns nothing for empty or unknown input', () => {
    expect(parsePassages('', 'de')).toEqual([]);
    expect(parsePassages('Hallo Welt', 'de')).toEqual([]);
  });
});

describe('outline and questions', () => {
  it('detects levels and references', () => {
    const o = parseOutline('Der Sohn geht fort (Lk 15,12–13)\n  Das Elend\n- Er schlägt in sich Lk 15,17\n\nDer Vater', 'de');
    expect(o.map((i) => i.level)).toEqual([0, 1, 1, 0]);
    expect(o[0]!.refs).toEqual([{ from: 42015012, to: 42015013 }]);
    expect(o[2]!.text).toBe('Er schlägt in sich Lk 15,17');
  });

  it('drops numbering of questions', () => {
    expect(parseQuestions('1. Wer?\n\n- Was?\n3) Wo?')).toEqual(['Wer?', 'Was?', 'Wo?']);
  });
});

describe('parseStrong', () => {
  it('reads Greek and Hebrew numbers', () => {
    expect(parseStrong('G26')).toEqual({ testament: 'NT', number: 26 });
    expect(parseStrong('h 0430')).toEqual({ testament: 'OT', number: 430 });
    expect(parseStrong('X1')).toBeNull();
  });
});

describe('request', () => {
  it('sends references and own notes only', () => {
    const data = buildData(form({ passages: 'Joh 3,16', notes: { 0: 'Notiz', 3: 'verwaist' } }), 'de');
    expect(data.passages).toEqual([{ from: 43003016, to: 43003016 }]);
    expect(data.notes).toEqual([{ passage: 0, text: 'Notiz' }]);
  });

  it('checks the version count per template', () => {
    expect(formProblem(form({ template: 'comparison', passages: 'Joh 1,1', versions: ['KJV'] }), 'de')).toBe('pdf.problem.versions2');
    expect(formProblem(form({ template: 'wordStudy', strong: 'G26' }), 'de')).toBeNull();
    expect(formProblem(form({ passages: 'Joh 1,1' }), 'de')).toBeNull();
  });
});

describe("reader's edition", () => {
  it('sends the gloss options with a threshold suited to the testament', () => {
    const nt = buildData(form({ template: 'readerEdition', passages: 'Joh 3', versions: ['LUT1912'] }), 'de');
    expect(nt.versions).toEqual([]);
    expect(nt.reader).toEqual({ threshold: 30, placement: 'footnote', names: false });
    const ot = buildData(form({ template: 'readerEdition', passages: 'Ps 23', readerPlacement: 'margin' }), 'de');
    expect(ot.reader).toMatchObject({ threshold: 100, placement: 'margin' });
    const own = buildData(form({ template: 'readerEdition', passages: 'Joh 1–21', readerThreshold: 5000 }), 'de');
    expect(own.reader?.threshold).toBe(1000);
    expect(own.passages).toEqual([{ from: 43001000, to: 43021999 }]);
  });

  it('needs no version but one testament', () => {
    expect(formProblem(form({ template: 'readerEdition', passages: 'Joh 3', versions: [] }), 'de')).toBeNull();
    expect(formProblem(form({ template: 'readerEdition', passages: 'Ps 23; Joh 3', versions: [] }), 'de')).toBe('pdf.problem.testament');
  });
});
