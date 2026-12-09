import { describe, expect, it } from 'vitest';
import type { UndoEntry } from '../../ipc/undo';
import '../../app/undo/handlers/texts';
import './texts';
import { changedStep, currentId, dayLabel, entryArea, entryLabel, historyRows, inView, jumpSteps } from './model';

const DAY = 86_400_000;
const T0 = new Date(2026, 11, 8, 12, 0).getTime();

function entry(id: number, over: Partial<UndoEntry> = {}): UndoEntry {
  return { id, scope: 'data', kind: 'db', labelKey: 'undo.layout.reset', labelArgs: {}, state: 'done', changes: 1, createdAt: T0 + id * 1000, updatedAt: T0 + id * 1000, ...over };
}

describe('scopes and areas', () => {
  it('a window sees data, settings, app and its own session', () => {
    expect(inView(entry(1), 's1')).toBe(true);
    expect(inView(entry(1, { scope: 'app' }), 's1')).toBe(true);
    expect(inView(entry(1, { scope: 'session:s1' }), 's1')).toBe(true);
    expect(inView(entry(1, { scope: 'session:s2' }), 's1')).toBe(false);
    expect(entryArea(entry(1))).toBe('data');
    expect(entryArea(entry(1, { scope: 'settings' }))).toBe('settings');
    expect(entryArea(entry(1, { scope: 'app' }))).toBe('layout');
    expect(entryArea(entry(1, { scope: 'session:s2' }))).toBe('layout');
  });
});

describe('labels', () => {
  it('fills args and formats anchors; unknown keys read as a generic change', () => {
    expect(entryLabel({ labelKey: 'undo.panel.close', labelArgs: { title: 'Bibel' } }, 'de')).toBe('Panel „Bibel“ schließen');
    expect(entryLabel({ labelKey: 'undo.module.delete', labelArgs: { title: 'KJV+' } }, 'en')).toBe('Delete Module “KJV+”');
    expect(entryLabel({ labelKey: 'undo.panel.close', labelArgs: { title: 'Rom', anchor: { type: 'bible', canonFrom: 45008028, canonTo: 45008028 } } }, 'pl')).toBe('zamknij panel „Rom”');
    expect(entryLabel({ labelKey: 'undo.nobody.knows', labelArgs: {} }, 'en')).toBe('Change');
  });

  it('days read today / yesterday / a date', () => {
    expect(dayLabel(T0, 'de', T0)).toBe('Heute');
    expect(dayLabel(T0 - DAY, 'en', T0)).toBe('Yesterday');
    expect(dayLabel(T0 - 3 * DAY, 'en', T0)).toMatch(/2026/);
  });
});

describe('rows, marker and jumps', () => {
  // Newest first: 6 undone, 5 other session, 4 info, 3, 2 (yesterday), 1 (yesterday).
  const list = [
    entry(6, { state: 'undone', scope: 'session:s1' }),
    entry(5, { scope: 'session:s2' }),
    entry(4, { kind: 'info' }),
    entry(3, { scope: 'settings' }),
    entry(2, { createdAt: T0 - DAY }),
    entry(1, { createdAt: T0 - DAY, scope: 'app' }),
  ];

  it('"Now" sits above the entry ⌘Z would undo (other sessions and info entries skipped)', () => {
    expect(currentId(list, 's1')).toBe(3);
    const rows = historyRows(list, 's1', 'all');
    expect(rows.map((r) => (r.kind === 'entry' ? r.entry.id : r.kind))).toEqual(['day', 6, 5, 4, 'now', 3, 'day', 2, 1]);
    const other = rows.find((r) => r.kind === 'entry' && r.entry.id === 5);
    expect(other).toMatchObject({ own: false, steps: null });
  });

  it('filters by area; a new day keeps its header above the marker', () => {
    expect(historyRows(list, 's1', 'data').map((r) => (r.kind === 'entry' ? r.entry.id : r.kind))).toEqual(['day', 4, 'day', 'now', 2]);
    expect(historyRows(list, 's1', 'layout').map((r) => (r.kind === 'entry' ? r.entry.id : r.kind))).toEqual(['day', 6, 5, 'day', 'now', 1]);
  });

  it('everything undone: the marker is at the bottom', () => {
    const undone = [entry(2, { state: 'undone' }), entry(1, { state: 'undone' })];
    expect(historyRows(undone, null, 'all').at(-1)).toEqual({ kind: 'now' });
    expect(historyRows([], null, 'all')).toEqual([]);
  });

  it('a jump undoes the newer done entries of this view, or redoes up to an undone one', () => {
    const view = [entry(7, { state: 'undone' }), entry(6, { state: 'undone' }), ...[5, 4, 3, 2, 1].map((i) => entry(i)), entry(0, { scope: 'session:other' })];
    expect(jumpSteps(view, view[2]!, 's1')).toBe(0);
    // Clicking entry 1 undoes the four newer done entries 5 … 2.
    expect(jumpSteps(view, view[6]!, 's1')).toBe(4);
    expect(jumpSteps(view, view[1]!, 's1')).toBe(1);
    expect(jumpSteps(view, view[0]!, 's1')).toBe(2);
    expect(jumpSteps(view, view[7]!, 's1')).toBeNull();
    expect(jumpSteps([entry(1, { kind: 'info' })], entry(1, { kind: 'info' }), null)).toBeNull();
  });

  it('announces what the last step did', () => {
    const before = [entry(2), entry(1)];
    expect(changedStep(before, [entry(2, { state: 'undone', updatedAt: T0 + 9e6 }), entry(1)])).toMatchObject({ entry: { id: 2 }, direction: 'undo' });
    expect(changedStep([entry(2, { state: 'undone' })], [entry(2)])).toMatchObject({ direction: 'redo' });
    expect(changedStep(before, before)).toBeNull();
  });
});
