import { describe, expect, it } from 'vitest';
import type { Anchor, Highlight, MarkColor, MarkStyle } from '../../ipc/api';
import { markClass, markOf, marksBy, removedMark, replacedBy, runsOf, selectionAnchors, topMark, workMarks } from './marks';
import { favouriteChapters, loadSpots, recordSpot, withSpot } from './lastRead';

const JAS = 59_001_000;

let nextId = 1;
function hl(canonFrom: number, canonTo: number, color: MarkColor = 'yellow', style: MarkStyle = 'fill', createdAt = 1, version: string | null = null): Highlight {
  return { id: nextId++, anchor: { type: 'bible', version, canonFrom, canonTo }, color, style, createdAt, updatedAt: createdAt };
}

/** The user.db highlight table in memory: what the reader does through `userApi`. */
class Store {
  rows: Highlight[] = [];
  private id = 100;
  add(anchor: Anchor, color: MarkColor, style: MarkStyle, at: number): Highlight {
    const h: Highlight = { id: this.id++, anchor, color, style, createdAt: at, updatedAt: at };
    this.rows.push(h);
    return h;
  }
  delete(id: number): void {
    this.rows = this.rows.filter((h) => h.id !== id);
  }
}

describe('highlights in the reader', () => {
  it('shows the newest mark of each style on a verse', () => {
    const old = hl(JAS + 19, JAS + 21, 'yellow', 'fill', 10);
    const newer = hl(JAS + 20, JAS + 20, 'green', 'fill', 20);
    const line = hl(JAS + 19, JAS + 27, 'blue', 'underline', 5);
    const m = markOf([JAS + 20], [old, newer, line]);
    expect(m.fill).toBe(newer);
    expect(m.underline).toBe(line);
    expect(markClass(m)).toBe('hl hl-green ul ul-blue');
    expect(markOf([JAS + 18], [old, newer, line])).toEqual({ fill: null, underline: null });
    expect(topMark(m)).toBe(newer);
  });

  it('maps marks to local verses through their canon IDs', () => {
    const verses = [19, 20, 28].map((v) => ({ key: v, canonIds: [JAS + v] }));
    const marks = marksBy(verses, [hl(JAS + 19, JAS + 27)]);
    expect([...marks.keys()]).toEqual([19, 20]);
  });

  it('turns a selection into contiguous runs within a chapter', () => {
    expect(runsOf([JAS + 21, JAS + 19, JAS + 20, JAS + 25, JAS + 26])).toEqual([
      [JAS + 19, JAS + 21],
      [JAS + 25, JAS + 26],
    ]);
    // Last verse of chapter 1 and first of chapter 2 are not one run.
    expect(runsOf([JAS + 27, JAS + 1000 + 1])).toHaveLength(2);
    expect(selectionAnchors([JAS + 19, JAS + 20])).toEqual([{ type: 'bible', version: null, canonFrom: JAS + 19, canonTo: JAS + 20 }]);
  });

  it('replaces marks of the same style inside the new range only', () => {
    const inside = hl(JAS + 20, JAS + 20, 'yellow');
    const overlapping = hl(JAS + 18, JAS + 20, 'blue');
    const underline = hl(JAS + 20, JAS + 21, 'blue', 'underline');
    const versioned = hl(JAS + 20, JAS + 20, 'teal', 'fill', 1, 'KJV');
    const replaced = replacedBy([inside, overlapping, underline, versioned], runsOf([JAS + 19, JAS + 20, JAS + 21]), 'fill');
    expect(replaced).toEqual([inside]);
  });

  it('removes a highlight with one click and restores it with Undo', () => {
    const db = new Store();
    const [anchor] = selectionAnchors([JAS + 19, JAS + 20, JAS + 21]);
    db.add(anchor!, 'violet', 'fill', 1);
    db.add(anchor!, 'green', 'underline', 2);

    // Click on verse 20: the newest mark goes first.
    const clicked = topMark(markOf([JAS + 20], db.rows))!;
    expect(clicked.style).toBe('underline');
    const undo = removedMark(clicked);
    db.delete(clicked.id);
    expect(markOf([JAS + 20], db.rows).underline).toBeNull();

    // Undo writes the same mark back.
    db.add(undo.anchor, undo.color, undo.style, 3);
    const back = markOf([JAS + 20], db.rows);
    expect(back.underline).toMatchObject({ anchor, color: 'green', style: 'underline' });
    expect(back.fill).toMatchObject({ color: 'violet' });
  });

  it('collects work highlights per block of one work and language', () => {
    const a: Highlight = { id: 1, anchor: { type: 'work', workSlug: 'crell-ethik', lang: 'de', blockId: 7, charStart: 0, charEnd: 120 }, color: 'teal', style: 'fill', createdAt: 1, updatedAt: 1 };
    const other: Highlight = { ...a, id: 2, anchor: { ...a.anchor, lang: 'en' } as Anchor };
    const marks = workMarks([a, other], 'crell-ethik', 'de');
    expect([...marks.keys()]).toEqual([7]);
    expect(marks.get(7)?.fill).toBe(a);
  });
});

describe('last-read places and favourites (L36)', () => {
  it('keeps one spot per book and leaves the object alone when nothing changes', () => {
    const a = withSpot({}, 59, 1, 19, 100);
    expect(a).toEqual({ 59: { chapter: 1, verse: 19, at: 100 } });
    expect(withSpot(a, 59, 1, 19, 200)).toBe(a);
    expect(withSpot(a, 59, 2, 1, 300)[59]).toEqual({ chapter: 2, verse: 1, at: 300 });
  });

  it('round-trips through storage', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
    recordSpot(43, 3, 16, storage);
    expect(loadSpots(storage)[43]).toMatchObject({ chapter: 3, verse: 16 });
    expect(loadSpots({ getItem: () => '{broken' })).toEqual({});
  });

  it('lists the chapters holding favourites', () => {
    expect([...favouriteChapters([{ canonFrom: 43_003_016, canonTo: 43_003_016 }, { canonFrom: 45_008_028, canonTo: 45_009_002 }])]).toEqual(['43:3', '45:8', '45:9']);
  });
});
