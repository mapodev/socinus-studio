/** Echoes in the library: panel params, bounds of a note selection, arrangement by author and on the timeline. */
import { describe, expect, it } from 'vitest';
import { SELECTION_MAX_CHARS, type Echo } from '../../ipc/echoes';
import { arrange, originKey, parseEchoParams, percent, selectionText } from './model';

const echo = (blockId: number, author: string | null, year: number | null, score: number): Echo => ({
  workId: blockId * 10,
  workTitle: `Work ${blockId}`,
  author,
  year,
  lang: 'en',
  sectionId: blockId,
  sectionTitle: null,
  blockId,
  excerpt: { text: `Excerpt ${blockId}`, highlightStart: 0, highlightEnd: 0, cutStart: false, cutEnd: false },
  score,
  sharedRefs: [],
  sharedTerms: [],
});

describe('panel params', () => {
  it('reads a paragraph, a selection or nothing', () => {
    expect(parseEchoParams({ workId: 3, blockId: 70 }).origin).toEqual({ kind: 'block', workId: 3, blockId: 70 });
    expect(parseEchoParams({ text: '  Grace alone  ', lang: 'de' }).origin).toEqual({ kind: 'text', text: 'Grace alone', lang: 'de' });
    expect(parseEchoParams({ text: 'x', lang: 'Deutsch' }).origin).toEqual({ kind: 'text', text: 'x', lang: 'en' });
    for (const bad of [{}, { workId: 3 }, { workId: '3', blockId: 4 }, { workId: 1.5, blockId: 2 }, { workId: -1, blockId: 2 }, { text: '   ' }, { text: 42 }]) {
      expect(parseEchoParams(bad).origin, JSON.stringify(bad)).toBeNull();
    }
  });

  it('defaults: whole library, other authors only, best match first', () => {
    const p = parseEchoParams({ workId: 1, blockId: 2 });
    expect(p).toMatchObject({ scope: { kind: 'all' }, sameAuthor: false, order: 'score' });
    expect(parseEchoParams({ workId: 1, blockId: 2, order: 'timeline', sameAuthor: true }).order).toBe('timeline');
    expect(parseEchoParams({ workId: 1, blockId: 2, sameAuthor: 'yes', order: 'random' })).toMatchObject({ sameAuthor: false, order: 'score' });
    // A scope is parsed like the answer panel's; a malformed one means the whole library.
    expect(parseEchoParams({ workId: 1, blockId: 2, scope: { kind: 'work', workId: 9 } }).scope).toEqual({ kind: 'work', workId: 9 });
    expect(parseEchoParams({ workId: 1, blockId: 2, scope: { kind: 'sql', where: '1=1' } }).scope).toEqual({ kind: 'all' });
  });

  it('asks again for a new source, scope or author choice, not for a new order', () => {
    const k = (raw: Record<string, unknown>) => originKey(parseEchoParams(raw));
    const base = k({ workId: 1, blockId: 2 });
    expect(k({ workId: 1, blockId: 2, order: 'timeline', linked: 'work-1' })).toBe(base);
    expect(k({ workId: 1, blockId: 3 })).not.toBe(base);
    expect(k({ workId: 1, blockId: 2, sameAuthor: true })).not.toBe(base);
    expect(k({ workId: 1, blockId: 2, scope: { kind: 'author', author: 'Crell' } })).not.toBe(base);
  });

  it('a selection never exceeds the backend bound (code points, as Rust counts)', () => {
    const long = '𝔊'.repeat(SELECTION_MAX_CHARS + 50);
    expect(Array.from(selectionText(long))).toHaveLength(SELECTION_MAX_CHARS);
    expect(selectionText('  short  ')).toBe('short');
    // Restored params with an oversized text are cut too.
    const origin = parseEchoParams({ text: 'a'.repeat(5000), lang: 'en' }).origin;
    expect(origin?.kind === 'text' && origin.text.length).toBe(SELECTION_MAX_CHARS);
  });
});

describe('arrangement', () => {
  const list = [echo(1, 'Crell', 1631, 0.7), echo(2, 'Sozzini', 1594, 0.9), echo(3, 'Crell', 1650, 0.8), echo(4, null, null, 0.6), echo(5, 'Przypkowski', 1610, 0.5)];

  it('by score: authors by their best echo, each author best first', () => {
    const [all, ...rest] = arrange(list, 'score', 1610);
    expect(rest).toEqual([]);
    expect(all!.era).toBe('all');
    expect(all!.groups.map((g) => g.author)).toEqual(['Sozzini', 'Crell', null, 'Przypkowski']);
    expect(all!.groups[1]!.echoes.map((e) => e.blockId)).toEqual([3, 1]);
    expect(all!.groups[1]!.year).toBe(1631);
  });

  it('on the timeline: before, the same year, after and undated, by year', () => {
    const eras = arrange(list, 'timeline', 1610);
    expect(eras.map((e) => e.era)).toEqual(['before', 'same', 'after', 'undated']);
    expect(eras[0]!.groups.map((g) => g.author)).toEqual(['Sozzini']);
    expect(eras[1]!.groups.map((g) => g.author)).toEqual(['Przypkowski']);
    expect(eras[2]!.groups[0]!.echoes.map((e) => e.blockId)).toEqual([1, 3]);
    expect(eras[3]!.groups[0]!.author).toBeNull();
  });

  it('a selection (no source year) has one dated section and the undated', () => {
    const eras = arrange(list, 'timeline', null);
    expect(eras.map((e) => e.era)).toEqual(['all', 'undated']);
    expect(eras[0]!.groups.map((g) => g.author)).toEqual(['Sozzini', 'Przypkowski', 'Crell']);
  });

  it('nothing to arrange gives no sections; similarity is a bounded percentage', () => {
    expect(arrange([], 'timeline', 1600)).toEqual([]);
    expect([percent(0.834), percent(1.4), percent(-0.2)]).toEqual([83, 100, 0]);
  });
});
