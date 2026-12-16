import { describe, expect, it } from 'vitest';
import { PREACHING_MAX_MARKS } from '../../ipc/api';
import { MIN_SESSION_S, SessionRecorder, spanOf, spansOf } from './recorder';
import { parseSpans } from './passages';

const T0 = 1_000_000;
const JOHN_3_16 = 43_003_016;

describe('SessionRecorder', () => {
  it('records passages and titles with their offset in whole seconds', () => {
    const r = new SessionRecorder(T0);
    r.mark(T0, { range: [JOHN_3_16, JOHN_3_16] });
    r.mark(T0 + 61_900, { label: '  Die   Liebe ' });
    expect(r.marks).toEqual([
      { offsetS: 0, range: [JOHN_3_16, JOHN_3_16], label: '' },
      { offsetS: 61, range: null, label: 'Die Liebe' },
    ]);
  });

  it('drops a mark equal to the one before, nothing and empty titles', () => {
    const r = new SessionRecorder(T0);
    r.mark(T0, { range: [JOHN_3_16, JOHN_3_16] });
    r.mark(T0 + 5000, { range: [JOHN_3_16, JOHN_3_16] });
    r.mark(T0 + 6000, null);
    r.mark(T0 + 7000, { label: '   ' });
    r.mark(T0 + 8000, { range: [JOHN_3_16, JOHN_3_16 + 1] });
    r.mark(T0 + 9000, { range: [JOHN_3_16, JOHN_3_16] });
    expect(r.marks.map((m) => m.offsetS)).toEqual([0, 8, 9]);
  });

  it('never counts back before the start and keeps at most the Rust limit of marks', () => {
    const r = new SessionRecorder(T0);
    r.mark(T0 - 5000, { label: 'early' });
    expect(r.marks[0]!.offsetS).toBe(0);
    for (let i = 0; i < PREACHING_MAX_MARKS + 10; i++) r.mark(T0 + i * 1000, { label: `s${i}` });
    expect(r.marks).toHaveLength(PREACHING_MAX_MARKS);
  });

  it('cuts long titles to the stored length', () => {
    const r = new SessionRecorder(T0);
    r.mark(T0, { label: 'y'.repeat(400) });
    expect(r.marks[0]!.label).toHaveLength(200);
  });

  it('finishes into a preaching log entry; short or empty sessions are not logged', () => {
    const r = new SessionRecorder(T0);
    expect(r.finish(T0 + 600_000, 'stream', 'Stream')).toBeNull();
    r.mark(T0 + 1000, { range: [JOHN_3_16, JOHN_3_16] });
    expect(r.finish(T0 + (MIN_SESSION_S - 1) * 1000, 'stream', 'Stream')).toBeNull();
    expect(r.finish(T0 + 600_000, 'stream', ' Stream 16.12.2026 ')).toEqual({
      heldAt: T0,
      durationS: 600,
      kind: 'stream',
      title: 'Stream 16.12.2026',
      place: '',
      passages: [],
      marks: [{ offsetS: 1, range: [JOHN_3_16, JOHN_3_16], label: '' }],
    });
  });
});

describe('spans', () => {
  it('spanOf: min … max of canon ids', () => {
    expect(spanOf([JOHN_3_16 + 2, JOHN_3_16])).toEqual([JOHN_3_16, JOHN_3_16 + 2]);
    expect(spanOf([])).toBeNull();
    expect(spanOf([0, -1])).toBeNull();
  });

  it('spansOf: runs of consecutive verses in order, duplicates dropped', () => {
    expect(spansOf([JOHN_3_16, JOHN_3_16 + 1, JOHN_3_16 + 1, JOHN_3_16 + 2, 45_008_028, JOHN_3_16])).toEqual([
      [JOHN_3_16, JOHN_3_16 + 2],
      [45_008_028, 45_008_028],
    ]);
  });
});

describe('parseSpans', () => {
  it('reads German, English and Polish passages; whole chapters end in verse 999', () => {
    expect(parseSpans('Röm 8; Joh 3,16', 'de')).toEqual([
      [45_008_000, 45_008_999],
      [JOHN_3_16, JOHN_3_16],
    ]);
    expect(parseSpans('Rom 8:28-30', 'en')).toEqual([[45_008_028, 45_008_030]]);
    expect(parseSpans('Rz 8', 'pl')).toEqual([[45_008_000, 45_008_999]]);
    expect(parseSpans('J 3,16', 'pl')).toEqual([[JOHN_3_16, JOHN_3_16]]);
  });

  it('is empty for no passage', () => {
    expect(parseSpans('', 'de')).toEqual([]);
    expect(parseSpans('Hallo Welt', 'de')).toEqual([]);
  });
});
