// @vitest-environment happy-dom
/** `useUserData` options: coalesced reloads after bursts of changes, none while hidden. */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserDataArea } from '../ipc/api';

const events = vi.hoisted(() => ({ fire: (_area: UserDataArea) => undefined as void }));
vi.mock('../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../ipc/api')>()),
  inTauri: () => true,
  listenUserDataChanged: async (cb: (area: UserDataArea) => void) => {
    events.fire = cb;
    return () => undefined;
  },
}));

const { useUserData } = await import('./userData');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('useUserData options', () => {
  it('reloads at once after a quiet spell, then coalesces the rest of a burst', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => 1);
    renderHook(() => useUserData(load, ['documents'], [], { delayMs: 1000 }));
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    act(() => events.fire('documents'));
    await flush();
    expect(load).toHaveBeenCalledTimes(2); // single action: immediate
    for (let i = 0; i < 3; i++) {
      act(() => events.fire('documents'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
    }
    expect(load).toHaveBeenCalledTimes(2); // typing: waits for the pause
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('only marks hidden data stale and reloads it when shown', async () => {
    const load = vi.fn(async () => 1);
    const { rerender } = renderHook(({ visible }) => useUserData(load, ['bookmarks'], [], { visible }), { initialProps: { visible: false } });
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    act(() => events.fire('bookmarks'));
    act(() => events.fire('bookmarks'));
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    rerender({ visible: true });
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    rerender({ visible: false });
    rerender({ visible: true });
    await flush();
    expect(load).toHaveBeenCalledTimes(2); // nothing changed meanwhile
  });
});
