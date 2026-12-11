import { describe, expect, it } from 'vitest';
import type { GrammarDim, ParadigmCellDto } from '../../ipc/grammar';
import { buildTables, shapeOf } from './paradigmModel';

const cell = (count: number, feats: Record<string, string>, ...forms: [string, number][]): ParadigmCellDto => ({
  feats: Object.entries(feats) as [GrammarDim, string][],
  count,
  forms: forms.length ? forms : [[`f${count}`, count]],
  moreForms: 0,
});

describe('paradigm tables', () => {
  it('lays out Greek finite verbs, participles and infinitives', () => {
    const v = { pos: 'verb' };
    const tables = buildTables({
      testament: 'NT',
      cells: [
        cell(5, { ...v, tense: 'aorist', voice: 'active', mood: 'indicative', person: '3', number: 'singular' }),
        cell(9, { ...v, tense: 'present', voice: 'active', mood: 'indicative', person: '3', number: 'singular' }),
        cell(2, { ...v, tense: 'present', voice: 'active', mood: 'indicative', person: '1', number: 'plural' }),
        cell(4, { ...v, tense: 'present', voice: 'active', mood: 'participle', case: 'nominative', number: 'singular', gender: 'masculine' }),
        cell(3, { ...v, tense: 'aorist', voice: 'active', mood: 'infinitive' }),
      ],
    });
    expect(tables.map((t) => t.kind)).toEqual(['finite', 'participle', 'infinitive']);
    const fin = tables[0]!;
    // Columns in grammar order: the singular block before the plural block.
    expect(fin.cols.map((c) => c.key)).toEqual(['3|singular', '1|plural']);
    // Rows: present before aorist.
    expect(fin.rows.map((r) => r.key)).toEqual(['present|active|indicative', 'aorist|active|indicative']);
    expect(fin.rows[0]!.cells.map((c) => c?.count ?? null)).toEqual([9, 2]);
    expect(fin.rows[1]!.cells.map((c) => c?.count ?? null)).toEqual([5, null]);
    expect(fin.total).toBe(16);
    expect(tables[2]!.rows[0]!.cells[0]!.count).toBe(3);
  });

  it('lays out declined words by case and Hebrew verbs by stem and form', () => {
    const [noun] = buildTables({
      testament: 'NT',
      cells: [
        cell(3, { pos: 'noun', case: 'genitive', number: 'singular', gender: 'masculine' }),
        cell(7, { pos: 'noun', case: 'nominative', number: 'singular', gender: 'masculine' }, ['λόγος', 7]),
        cell(1, { pos: 'noun', case: 'nominative', number: 'plural', gender: 'masculine' }),
      ],
    });
    expect(noun!.rows.map((r) => r.feats.case)).toEqual(['nominative', 'genitive']);
    expect(noun!.cols.map((c) => c.feats.number)).toEqual(['singular', 'plural']);
    expect(noun!.rows[0]!.cells[0]!.forms).toEqual([['λόγος', 7]]);

    const ot = buildTables({
      testament: 'OT',
      cells: [
        cell(20, { pos: 'verb', stem: 'qal', form: 'perfect', person: '3', gender: 'masculine', number: 'singular' }),
        cell(2, { pos: 'verb', stem: 'niphal', form: 'perfect', person: '3', gender: 'masculine', number: 'singular' }),
        cell(4, { pos: 'verb', stem: 'qal', form: 'participle', gender: 'masculine', number: 'singular', state: 'absolute' }),
        cell(1, { pos: 'preposition' }),
      ],
    });
    expect(ot.map((t) => t.kind)).toEqual(['finite', 'participle', 'other']);
    expect(ot[0]!.rows.map((r) => r.key)).toEqual(['qal|perfect', 'niphal|perfect']);
    expect(shapeOf({ pos: 'noun', state: 'construct', number: 'plural' }, 'OT').kind).toBe('declined');
    expect(shapeOf({ pos: 'conjunction' }, 'NT').kind).toBe('other');
  });

  it('merges parsings that fall into the same cell', () => {
    const [t] = buildTables({
      testament: 'NT',
      cells: [
        cell(2, { pos: 'adjective', case: 'nominative', number: 'singular', gender: 'masculine' }, ['a', 2]),
        // Same cell but with an extra dimension outside the table.
        cell(1, { pos: 'adjective', case: 'nominative', number: 'singular', gender: 'masculine', person: '3' }, ['a', 1]),
      ],
    });
    const c = t!.rows[0]!.cells[0]!;
    expect(c.count).toBe(3);
    expect(c.forms).toEqual([['a', 3]]);
    expect(c.feats.person).toBeUndefined();
  });
});
