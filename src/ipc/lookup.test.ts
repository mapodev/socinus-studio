import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

const { cachedVerses } = await import('./lookup');

describe('cached verse lookups', () => {
  beforeEach(() => invoke.mockReset());

  it('asks the backend once per edition and spans, also while in flight', async () => {
    invoke.mockResolvedValue([]);
    const a = cachedVerses('RNT1630', [[43001001, 43001005]]);
    const b = cachedVerses('RNT1630', [[43001001, 43001005]]);
    await Promise.all([a, b]);
    await cachedVerses('RNT1630', [[43001001, 43001005]]);
    expect(invoke).toHaveBeenCalledTimes(1);
    await cachedVerses('LUT1912', [[43001001, 43001005]]);
    await cachedVerses('RNT1630', [[43001001, 43001006]]);
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it('forgets failed lookups', async () => {
    invoke.mockRejectedValueOnce(new Error('[read-pause:1]')).mockResolvedValue([]);
    await expect(cachedVerses('RNT1630', [[45008028, 45008028]])).rejects.toThrow();
    await cachedVerses('RNT1630', [[45008028, 45008028]]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
