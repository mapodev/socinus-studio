import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Anchor, ResolvedQuote } from '../../ipc/api';
import { QUOTE_CACHE_MAX, anchorKey, clearQuoteCache, resolveCached } from './quoteCache';

const verse = (n: number): Anchor => ({ type: 'bible', version: 'NA28', canonFrom: 43_001_000 + n, canonTo: 43_001_000 + n });
const text = (s: string): ResolvedQuote => ({ parts: [{ canonId: null, text: s }], source: 'x', protected: true, error: null }) as unknown as ResolvedQuote;

beforeEach(clearQuoteCache);

describe('resolveCached', () => {
  it('resolves only anchors not shown before (no second charge of the read brake)', async () => {
    const resolve = vi.fn(async (as: Anchor[]) => as.map((a) => text(anchorKey(a))));
    const first = [verse(1), verse(2), verse(3)];
    await resolveCached(first, resolve);
    const more = [...first, verse(4)];
    const got = await resolveCached(more, resolve);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve.mock.calls[1]![0]).toEqual([verse(4)]);
    expect([...got.keys()]).toEqual(more.map(anchorKey));
    await resolveCached(more.slice(1), resolve);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('keeps no failed lookups and survives a failed call', async () => {
    const failing = vi.fn(async (as: Anchor[]) => as.map(() => ({ ...text(''), error: 'readPause' }) as ResolvedQuote));
    await resolveCached([verse(1)], failing);
    const resolve = vi.fn(async (as: Anchor[]) => as.map((a) => text(anchorKey(a))));
    expect((await resolveCached([verse(1)], resolve)).size).toBe(1);
    expect(resolve).toHaveBeenCalledTimes(1);
    const broken = vi.fn(async () => {
      throw new Error('gone');
    });
    const got = await resolveCached([verse(1), verse(9)], broken);
    expect([...got.keys()]).toEqual([anchorKey(verse(1))]);
  });

  it('is bounded', async () => {
    const resolve = vi.fn(async (as: Anchor[]) => as.map((a) => text(anchorKey(a))));
    await resolveCached(Array.from({ length: QUOTE_CACHE_MAX + 10 }, (_, i) => verse(i)), resolve);
    await resolveCached([verse(0)], resolve);
    expect(resolve).toHaveBeenCalledTimes(2);
  });
});
