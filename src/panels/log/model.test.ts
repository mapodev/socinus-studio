import { describe, expect, it } from 'vitest';
import type { LogEntry } from '../../ipc/log';
import { ALL_LEVELS, clickSelection, countLevels, filterEntries, mergeEntries, shortTarget, sourceOf } from './model';

const e = (seq: number, level: LogEntry['level'] = 'info', message = `m${seq}`, target = 'studio_lib::commands::search'): LogEntry => ({
  seq,
  rev: seq,
  time: 0,
  level,
  target,
  message,
  repeat: 1,
});

describe('mergeEntries', () => {
  it('appends new entries, replaces a repeated one and keeps at most `keep`', () => {
    const list = [e(1), e(2)];
    const merged = mergeEntries(list, [{ ...e(2), repeat: 3, rev: 5 }, e(3)]);
    expect(merged.map((x) => [x.seq, x.repeat])).toEqual([[1, 1], [2, 3], [3, 1]]);
    expect(list[1]!.repeat).toBe(1);
    const many = mergeEntries([], Array.from({ length: 30 }, (_, i) => e(i)), 10);
    expect(many.map((x) => x.seq)).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
    expect(mergeEntries(list, [])).toBe(list);
  });
});

describe('filterEntries', () => {
  const list = [e(1, 'error', 'Database locked'), e(2, 'warn', 'slow', 'ui:ipc'), e(3, 'info', 'started'), e(4, 'debug', 'typst')];
  it('filters by level and by text in message or origin, any case', () => {
    expect(filterEntries(list, ALL_LEVELS, '').length).toBe(4);
    expect(filterEntries(list, { ...ALL_LEVELS, info: false, debug: false }, '').map((x) => x.seq)).toEqual([1, 2]);
    expect(filterEntries(list, ALL_LEVELS, 'database').map((x) => x.seq)).toEqual([1]);
    expect(filterEntries(list, ALL_LEVELS, ' UI:IPC ').map((x) => x.seq)).toEqual([2]);
  });
  it('counts levels', () => {
    expect(countLevels(list)).toEqual({ error: 1, warn: 1, info: 1, debug: 1 });
  });
});

describe('origins', () => {
  it('tells window, crash and program apart', () => {
    expect(sourceOf('ui')).toBe('ui');
    expect(sourceOf('ui:react')).toBe('ui');
    expect(sourceOf('panic')).toBe('panic');
    expect(sourceOf('studio_lib::user::undo')).toBe('app');
    expect(sourceOf('tauri::manager')).toBe('app');
    expect(shortTarget('studio_lib::user::undo')).toBe('undo');
    expect(shortTarget('ui:ipc')).toBe('ipc');
  });
});

describe('clickSelection', () => {
  const shown = [e(1), e(2), e(3), e(4)];
  it('selects one, toggles with the modifier and spans a range with shift', () => {
    let s = clickSelection(new Set(), shown, 2, null, 'single');
    expect([...s]).toEqual([2]);
    s = clickSelection(s, shown, 4, 2, 'toggle');
    expect([...s].sort()).toEqual([2, 4]);
    s = clickSelection(s, shown, 2, 4, 'toggle');
    expect([...s]).toEqual([4]);
    s = clickSelection(s, shown, 1, 4, 'range');
    expect([...s].sort()).toEqual([1, 2, 3, 4]);
    // A click on the only selected line clears the selection.
    expect(clickSelection(new Set([3]), shown, 3, 3, 'single').size).toBe(0);
    // A range without an anchor is a single click.
    expect([...clickSelection(new Set(), shown, 3, null, 'range')]).toEqual([3]);
  });
});
