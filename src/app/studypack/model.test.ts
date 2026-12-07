import { describe, expect, it } from 'vitest';
import type { PackCatalog, PackEntry } from '../../ipc/links';
import { bySection, choiceKey, choicesFor, defaultChoice, emptyPicked, selectionOf, selectionSize, statusCounts } from './model';

const entry = (section: PackEntry['section'], uid: string, status: PackEntry['status']): PackEntry => ({ section, uid, status, title: uid, updatedAt: 0 });

describe('study pack import choices', () => {
  const entries = [entry('document', 'aaaaaaaa1', 'new'), entry('note', 'bbbbbbbb2', 'conflict'), entry('deck', 'cccccccc3', 'same'), entry('highlight', 'dddddddd4', 'duplicate')];

  it('defaults: add new items, keep mine on conflicts, link duplicates', () => {
    expect(entries.map(defaultChoice)).toEqual(['add', 'mine', 'skip', 'add']);
  });

  it('user picks override the defaults per entry', () => {
    const c = choicesFor(entries, { [choiceKey(entries[1]!)]: 'theirs', [choiceKey(entries[0]!)]: 'skip' });
    expect(c).toEqual({ 'document:aaaaaaaa1': 'skip', 'note:bbbbbbbb2': 'theirs', 'deck:cccccccc3': 'skip', 'highlight:dddddddd4': 'add' });
  });

  it('groups by section in dialog order and counts statuses', () => {
    expect(bySection(entries).map(([s]) => s)).toEqual(['document', 'deck', 'note', 'highlight']);
    expect(statusCounts(entries)).toEqual({ new: 1, same: 1, duplicate: 1, conflict: 1 });
  });
});

describe('study pack export selection', () => {
  const catalog: PackCatalog = {
    documents: [{ id: 1, title: 'A', kind: 'note', updatedAt: 0 }, { id: 2, title: 'B', kind: 'sermon', updatedAt: 0 }],
    notes: [{ id: 7, anchor: { type: 'bible', version: null, canonFrom: 43003016, canonTo: 43003016 }, text: 'x' }],
    highlights: [],
    collections: [{ id: 3, name: 'L', itemCount: 2 }],
    decks: [{ id: 'deck-1', title: 'D', updatedAt: 0, slideCount: 3 }],
  };

  it('keeps only picked ids that still exist', () => {
    const picked = emptyPicked();
    picked.document = new Set(['2', '99']);
    picked.deck = new Set(['deck-1']);
    picked.note = new Set(['7']);
    const sel = selectionOf(catalog, picked, '  Hauskreis ');
    expect(sel).toEqual({ title: 'Hauskreis', documents: [2], notes: [7], highlights: [], collections: [], decks: ['deck-1'] });
    expect(selectionSize(sel)).toBe(3);
  });
});
