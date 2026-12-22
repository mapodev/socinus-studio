/** The "On air" dock's view of the Live Studio's state (package S9): checked fields, places, labels. */
import { describe, expect, it } from 'vitest';
import { translate } from '../../app/i18n';
import { CLOSED, dockView, entryLabel, kindKey } from './model';
import './texts';

const g = (docId: string, title: string) => ({ docId, cueId: 'c', title, plannedS: 60 });
const state = {
  phase: 'live',
  ack: 4,
  onAir: 'b',
  next: 'c',
  entries: [
    { id: 'a', kind: 'point', label: 'I Introduction', group: g('sermon:1', 'Easter sermon') },
    { id: 'b', kind: 'verse', label: 'Joh 3,16 (LUT1912)', group: g('sermon:1', 'Easter sermon') },
    { id: 'c', kind: 'slide', label: 'Folie 2', group: g('deck:x', 'Deck') },
    { id: 'd', kind: 'text', label: 'Welcome', group: null },
  ],
};

describe('dockView', () => {
  it('is closed without a state', () => {
    expect(dockView(null)).toBe(CLOSED);
    expect(dockView('nonsense')).toBe(CLOSED);
  });

  it('names program, preview and the place of every entry, with document headings', () => {
    const v = dockView(state);
    expect(v.open).toBe(true);
    expect(v.phase).toBe('live');
    expect(v.onAir?.id).toBe('b');
    expect(v.next?.id).toBe('c');
    expect(v.position).toBe(2);
    expect(v.rows.map((r) => [r.entry.id, r.state, r.heading])).toEqual([
      ['a', 'past', 'Easter sermon'],
      ['b', 'onAir', null],
      ['c', 'next', 'Deck'],
      ['d', 'ahead', null],
    ]);
  });

  it('counts from the next entry when nothing is on air, and from nothing at all', () => {
    expect(dockView({ ...state, onAir: null }).rows.map((r) => r.state)).toEqual(['past', 'past', 'next', 'ahead']);
    expect(dockView({ ...state, onAir: null }).position).toBe(3);
    const none = dockView({ ...state, onAir: null, next: null });
    expect(none.rows.every((r) => r.state === 'ahead')).toBe(true);
    expect(none.position).toBe(0);
  });

  it('checks what comes from another window', () => {
    const v = dockView({ phase: '<b>x</b>', onAir: 5, next: 'zz', entries: [null, 3, { id: '' }, { id: 'ok', kind: 'verse', label: 7, group: { docId: 1 } }, { id: 'ok2', kind: 'text', label: '<img src=x>', group: { docId: 'n:1', title: 9 } }] });
    expect(v.phase).toBe('off');
    expect(v.onAir).toBeNull();
    expect(v.next).toBeNull();
    expect(v.rows.map((r) => r.entry)).toEqual([
      { id: 'ok', kind: 'verse', label: '', group: null },
      { id: 'ok2', kind: 'text', label: '<img src=x>', group: { docId: 'n:1', cueId: '', title: '', plannedS: null } },
    ]);
    expect(v.rows[1]!.heading).toBeNull();
  });
});

describe('labels', () => {
  const t = (k: string, v?: Record<string, string | number>) => translate('en', k, v);

  it('names entries for the confirmation line', () => {
    expect(entryLabel({ id: 'v', kind: 'verse', ranges: [[43003016, 43003018]], edition: 'KJV' }, 'en', t)).toBe('John 3:16-18 (KJV)');
    expect(entryLabel({ id: 's', kind: 'slide', deckId: 'd', index: 4 }, 'en', t)).toBe('Slide 5');
    expect(entryLabel({ id: 't', kind: 'text', title: '', text: `Long ${'word '.repeat(30)}`, source: '' }, 'en', t)).toMatch(/^Long word .*…$/);
    expect(entryLabel({ id: 'q', kind: 'quote', workId: 1, blockId: 2, start: null, end: null, author: 'Socinus', work: 'De Christo' }, 'en', t)).toBe('Socinus, De Christo');
    expect(entryLabel({ id: 'p', kind: 'plan', plan: 'M', day: 3, readings: [[1001001, 1001002]] }, 'en', t)).toBe('Reading plan');
  });

  it('has a text for every kind, and "entry" for unknown ones', () => {
    for (const kind of ['verse', 'quiz', 'point', 'outline', 'text', 'quote', 'word', 'compare', 'person', 'timeline', 'picture', 'dossier', 'plan', 'slide', 'future']) {
      for (const lang of ['de', 'en', 'pl'] as const) expect(translate(lang, kindKey(kind))).not.toBe(kindKey(kind));
    }
    expect(kindKey('future')).toBe('onair.kind.other');
  });
});
