import { describe, expect, it } from 'vitest';
import type { Anchor, QuizQuestion } from '../../ipc/api';
import { emptyBody } from './model';
import { genRequest, mergeDrafts, rangesOf, rangesOfAnchors, type GenInput } from './generator';

const draft = (id: string): QuizQuestion => ({ id, kind: 'gap', prompt: 'Denn _____ (Röm 8,28)', options: ['a', 'b'], answer: 0, range: [45008028, 45008028], verse: 'v', points: 1, note: '' });

const input = (patch: Partial<GenInput> = {}): GenInput => ({
  ranges: [[45008000, 45008999]],
  version: 'LUT1912',
  kinds: ['gap', 'book'],
  count: 10,
  lang: 'de',
  seed: 42,
  quizVersion: '',
  hasQuestions: false,
  ...patch,
});

describe('quiz generator (TS side)', () => {
  it('reads typed passages in each UI language', () => {
    expect(rangesOf('Röm 8', 'de')).toEqual([[45008000, 45008999]]);
    expect(rangesOf('John 3:16-18; Rom 8:28', 'en')).toEqual([
      [43003016, 43003018],
      [45008028, 45008028],
    ]);
    expect(rangesOf('J 3,16', 'pl')).toEqual([[43003016, 43003016]]);
    expect(rangesOf('nothing here', 'de')).toEqual([]);
  });

  it('takes the Bible passages of a verse list and leaves work passages out', () => {
    const anchors: Anchor[] = [
      { type: 'bible', canonFrom: 43003016, canonTo: 43003016 },
      { type: 'work', workSlug: 'katechismus', lang: 'de', blockId: 7, charStart: 0, charEnd: 10 },
      { type: 'bible', version: 'KJV', canonFrom: 43003016, canonTo: 43003016 },
      { type: 'bible', canonFrom: 45008000, canonTo: 45008999 },
    ];
    expect(rangesOfAnchors(anchors)).toEqual([
      [43003016, 43003016],
      [45008000, 45008999],
    ]);
  });

  it('builds the request or names the problem', () => {
    expect(genRequest(input())).toEqual({ request: { version: 'LUT1912', ranges: [[45008000, 45008999]], kinds: ['gap', 'book'], count: 10, lang: 'de', seed: 42 } });
    expect(genRequest(input({ ranges: [] }))).toEqual({ problem: 'noPassage' });
    expect(genRequest(input({ ranges: Array(21).fill([45008028, 45008028]) }))).toEqual({ problem: 'tooManyPassages' });
    expect(genRequest(input({ kinds: [] }))).toEqual({ problem: 'noKinds' });
    expect(genRequest(input({ version: '' }))).toEqual({ problem: 'noEdition' });
    expect(genRequest(input({ quizVersion: 'KJV', hasQuestions: true }))).toEqual({ problem: 'editionMismatch' });
    expect('request' in genRequest(input({ quizVersion: 'KJV', hasQuestions: false }))).toBe(true);
    const r = genRequest(input({ count: 500, kinds: ['gap', 'gap'], seed: -7.5 }));
    expect('request' in r && r.request).toMatchObject({ count: 50, kinds: ['gap'], seed: 7 });
    const low = genRequest(input({ count: 0 }));
    expect('request' in low && low.request.count).toBe(1);
  });

  it('merges drafts with fresh ids, takes the edition over and stops at 200 questions', () => {
    const body = { ...emptyBody('de', ''), questions: [{ ...draft('q1'), kind: 'choice' as const }] };
    const { body: merged, added } = mergeDrafts(body, [draft('g1'), draft('g2')], 'LUT1912');
    expect(added).toBe(2);
    expect(merged.questions.map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);
    expect(merged.version).toBe('LUT1912');
    expect(mergeDrafts({ ...body, version: 'KJV' }, [draft('g1')], 'LUT1912').body.version).toBe('KJV');
    expect(mergeDrafts(body, [], 'LUT1912').body.version).toBe('');
    const full = { ...body, questions: Array.from({ length: 199 }, (_, i) => draft(`q${i + 1}`)) };
    const capped = mergeDrafts(full, [draft('a'), draft('b'), draft('c')], 'LUT1912');
    expect(capped.added).toBe(1);
    expect(capped.body.questions).toHaveLength(200);
  });
});
